-- A4 functions. DEFINER only for is_admin and handle_new_user; every function has a fixed search_path.

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.profiles p
                 where p.id = (select auth.uid()) and p.role = 'admin')
$$;

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.profiles (id, email, role) values (new.id, new.email, 'user');
  return new;
end
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- A6 step 3. OR keyword arm, cosine vector arm, RRF (k = 60), lex_cov per returned section.
create or replace function public.hybrid_search(
  query_text text,
  query_embedding extensions.vector,
  k_vec int default 20,
  k_fts int default 20,
  k_out int default 12,
  doc_keys text[] default null
)
returns table (
  section_id uuid, section_key text, doc_key text, document_id uuid,
  rrf double precision, vec_rank int, fts_rank int, cosine double precision, lex_cov double precision
)
language sql stable security invoker set search_path = public, extensions
as $$
  with params as (
    select replace(plainto_tsquery('english', query_text)::text, '&', '|')::tsquery as q,
           tsvector_to_array(to_tsvector('english', query_text)) as lexemes
  ),
  cand as (
    select s.id, s.section_key, d.doc_key, s.document_id, s.tsv, s.embedding
    from public.sop_sections s
    join public.sop_documents d on d.id = s.document_id
    where s.is_active and d.status = 'active'
      and s.section_key not like '%#0'
      and (doc_keys is null or d.doc_key = any (doc_keys))
  ),
  vec as (
    select c.id,
           (row_number() over (order by c.embedding <=> query_embedding, c.id))::int as r,
           1 - (c.embedding <=> query_embedding) as cos
    from cand c
    where c.embedding is not null
    order by c.embedding <=> query_embedding, c.id
    limit k_vec
  ),
  fts as (
    select c.id,
           (row_number() over (order by ts_rank_cd(c.tsv, p.q) desc, c.id))::int as r
    from cand c, params p
    where c.tsv @@ p.q
    order by ts_rank_cd(c.tsv, p.q) desc, c.id
    limit k_fts
  ),
  merged as (
    select coalesce(v.id, f.id) as id, v.r as vr, f.r as fr
    from vec v full join fts f on f.id = v.id
  )
  select c.id, c.section_key, c.doc_key, c.document_id,
         coalesce(1.0 / (60 + m.vr), 0) + coalesce(1.0 / (60 + m.fr), 0) as rrf,
         m.vr, m.fr,
         case when c.embedding is null then null else 1 - (c.embedding <=> query_embedding) end,
         case when coalesce(array_length(p.lexemes, 1), 0) = 0 then 0
              else (select count(*) from unnest(p.lexemes) l
                    where c.tsv @@ quote_literal(l)::tsquery)::double precision
                   / array_length(p.lexemes, 1) end
  from merged m
  join cand c on c.id = m.id
  cross join params p
  order by 5 desc, c.section_key
  limit k_out
$$;

-- A5 step 5. Payload is built and hashed in TypeScript; versioning is re-derived here under a lock.
create or replace function public.apply_ingestion(payload jsonb)
returns jsonb language plpgsql security invoker set search_path = public, extensions
as $$
declare
  doc jsonb; sec jsonb; del text;
  v_prev public.sop_documents%rowtype;
  v_version int; v_doc_id uuid; v_run uuid;
  v_added int := 0; v_changed int := 0; v_removed int := 0;
begin
  perform pg_advisory_xact_lock(hashtext('hp_apply_ingestion'));

  for doc in select * from jsonb_array_elements(coalesce(payload->'documents', '[]'::jsonb)) loop
    select * into v_prev from public.sop_documents
      where doc_key = doc->>'doc_key' order by version desc limit 1 for update;

    if found and v_prev.status = 'active' and v_prev.content_hash = doc->>'content_hash' then
      continue;  -- unchanged; TypeScript should not send it, but be idempotent anyway
    end if;

    v_version := coalesce(v_prev.version, 0) + 1;
    if found then v_changed := v_changed + 1; else v_added := v_added + 1; end if;

    if found and v_prev.status = 'active' then
      update public.sop_documents set status = 'superseded', superseded_at = now() where id = v_prev.id;
      update public.sop_sections set is_active = false where document_id = v_prev.id;
    end if;

    insert into public.sop_documents (doc_key, number, title, owner, applies_to, last_reviewed, metadata,
      source_filename, version, content_hash, raw_markdown, status, created_by)
    values (doc->>'doc_key', (doc->>'number')::int, doc->>'title', doc->>'owner', doc->>'applies_to',
      (doc->>'last_reviewed')::date, coalesce(doc->'metadata', '{}'::jsonb), doc->>'source_filename',
      v_version, doc->>'content_hash', doc->>'raw_markdown', 'active', (payload->>'admin_id')::uuid)
    returning id into v_doc_id;

    for sec in select * from jsonb_array_elements(doc->'sections') loop
      if sec->'embedding' is null or jsonb_typeof(sec->'embedding') not in ('array', 'string') then
        raise exception 'section % has no embedding', sec->>'section_key';
      end if;
      insert into public.sop_sections (document_id, section_key, part, parent_key, depth, ordinal, numbering,
        heading, heading_path, content_md, content_hash, embed_hash, embed_text, template_ids, xrefs,
        token_count, embedding, is_active)
      values (v_doc_id, sec->>'section_key', coalesce((sec->>'part')::int, 1), sec->>'parent_key',
        (sec->>'depth')::int, (sec->>'ordinal')::int, sec->>'numbering', sec->>'heading',
        array(select jsonb_array_elements_text(sec->'heading_path')), sec->>'content_md',
        sec->>'content_hash', sec->>'embed_hash', sec->>'embed_text',
        array(select jsonb_array_elements_text(coalesce(sec->'template_ids', '[]'::jsonb))),
        coalesce(sec->'xrefs', '[]'::jsonb), coalesce((sec->>'token_count')::int, 0),
        (sec->>'embedding')::extensions.vector, true);
    end loop;
  end loop;

  for del in select * from jsonb_array_elements_text(coalesce(payload->'deletes', '[]'::jsonb)) loop
    update public.sop_sections s set is_active = false
      from public.sop_documents d
      where s.document_id = d.id and d.doc_key = del and d.status = 'active';
    update public.sop_documents set status = 'deleted', superseded_at = now()
      where doc_key = del and status = 'active';
    if found then v_removed := v_removed + 1; end if;
  end loop;

  insert into public.ingestion_runs (admin_id, source, status, summary)
  values ((payload->>'admin_id')::uuid, coalesce(payload->>'source', 'folder'),
          case when v_added + v_changed + v_removed = 0 then 'no_changes' else 'applied' end,
          coalesce(payload->'summary', '{}'::jsonb)
            || jsonb_build_object('added', v_added, 'changed', v_changed, 'removed', v_removed))
  returning id into v_run;

  return jsonb_build_object('run_id', v_run, 'added', v_added, 'changed', v_changed, 'removed', v_removed);
end
$$;

-- A3 request flow. Called only with the secret key; user id comes from requireUser, never the body.
create or replace function public.start_turn(p_user_id uuid, p_session_id uuid, p_question text)
returns table (session_id uuid, message_id uuid)
language plpgsql security invoker set search_path = public
as $$
declare v_session uuid; v_message uuid;
begin
  if p_user_id is null then raise exception 'user required'; end if;
  if p_session_id is null then
    insert into public.chat_sessions (user_id, title)
    values (p_user_id, left(regexp_replace(p_question, '\s+', ' ', 'g'), 80))
    returning id into v_session;
  else
    select s.id into v_session from public.chat_sessions s
      where s.id = p_session_id and s.user_id = p_user_id;
    if v_session is null then
      raise exception 'session_not_found' using errcode = 'P0002';
    end if;
  end if;
  insert into public.messages (session_id, user_id, role, content)
  values (v_session, p_user_id, 'user', p_question)
  returning id into v_message;
  return query select v_session, v_message;
end
$$;

create or replace function public.finish_turn(payload jsonb)
returns uuid language plpgsql security invoker set search_path = public
as $$
declare
  v_user uuid := (payload->>'user_id')::uuid;
  v_session uuid := (payload->>'session_id')::uuid;
  v_msg uuid; c jsonb; l jsonb;
begin
  if not exists (select 1 from public.chat_sessions s where s.id = v_session and s.user_id = v_user) then
    raise exception 'session_not_found' using errcode = 'P0002';
  end if;
  if not exists (select 1 from public.messages m
                 where m.id = (payload->>'user_message_id')::uuid and m.session_id = v_session
                   and m.user_id = v_user and m.role = 'user') then
    raise exception 'user_message_not_found' using errcode = 'P0002';
  end if;

  insert into public.messages (session_id, user_id, role, content, status, answer)
  values (v_session, v_user, 'assistant', payload->>'content', payload->>'status', payload->'answer')
  returning id into v_msg;

  for c in select * from jsonb_array_elements(coalesce(payload->'citations', '[]'::jsonb)) loop
    insert into public.citations (message_id, user_id, section_id, section_key, kind, quote_fragments,
      verification, ordinal)
    values (v_msg, v_user, (c->>'section_id')::uuid, c->>'section_key', c->>'kind',
      array(select jsonb_array_elements_text(c->'quote_fragments')),
      coalesce(c->'verification', '{}'::jsonb), (c->>'ordinal')::int);
  end loop;

  for l in select * from jsonb_array_elements(coalesce(payload->'llm_calls', '[]'::jsonb)) loop
    insert into public.llm_calls (message_id, user_id, purpose, tier, model, prompt_tokens,
      completion_tokens, latency_ms, retrieval)
    values (v_msg, v_user, l->>'purpose', (l->>'tier')::int, l->>'model', (l->>'prompt_tokens')::int,
      (l->>'completion_tokens')::int, (l->>'latency_ms')::int, l->'retrieval');
  end loop;

  update public.chat_sessions set updated_at = now() where id = v_session;
  return v_msg;
end
$$;

-- A10 rate limiting: fixed windows, atomic increment.
create or replace function public.rate_limit_hit(p_key text, p_limit int, p_window_seconds int)
returns table (allowed boolean, retry_after int)
language plpgsql security invoker set search_path = public
as $$
declare v_start timestamptz; v_count int;
begin
  v_start := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);
  insert into public.rate_limits as r (key, window_start, count) values (p_key, v_start, 1)
  on conflict (key, window_start) do update set count = r.count + 1
  returning r.count into v_count;
  if random() < 0.02 then
    delete from public.rate_limits where window_start < now() - interval '1 day';
  end if;
  return query select v_count <= p_limit,
    greatest(1, ceil(extract(epoch from (v_start + make_interval(secs => p_window_seconds) - now())))::int);
end
$$;

-- A4 / Appendix C5 plus correction 1.1-C3. Empty result = no violations.
create or replace function public.audit_privileges()
returns table (object text, problem text)
language sql stable security invoker set search_path = public, pg_catalog
as $$
  with tbl as (
    select c.oid, c.relname, c.relrowsecurity from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p')
  ),
  fn as (
    select p.oid, p.proname, p.prosecdef, p.proconfig, p.proowner, p.proacl
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
  )
  select relname, 'rls disabled' from tbl where not relrowsecurity
  union all
  select relname, 'anon has ' || priv from tbl,
    unnest(array['SELECT','INSERT','UPDATE','DELETE']) priv
    where has_table_privilege('anon', tbl.oid, priv)
  union all
  select relname, 'authenticated has table-level ' || priv from tbl,
    unnest(array['INSERT','UPDATE','DELETE']) priv
    where has_table_privilege('authenticated', tbl.oid, priv)
      and not (relname = 'chat_sessions' and priv = 'DELETE')
  union all
  select tbl.relname || '.' || a.attname, 'authenticated has column UPDATE'
    from tbl join pg_attribute a on a.attrelid = tbl.oid and a.attnum > 0 and not a.attisdropped
    where has_column_privilege('authenticated', tbl.oid, a.attnum, 'UPDATE')
      and not (tbl.relname = 'chat_sessions' and a.attname = 'title')
  union all
  select proname, 'PUBLIC can execute' from fn
    where exists (select 1 from aclexplode(coalesce(fn.proacl, acldefault('f', fn.proowner))) x
                  where x.grantee = 0 and x.privilege_type = 'EXECUTE')
  union all
  select proname, 'anon can execute' from fn where has_function_privilege('anon', fn.oid, 'EXECUTE')
  union all
  select proname, 'authenticated can execute' from fn
    where has_function_privilege('authenticated', fn.oid, 'EXECUTE')
      and proname not in ('is_admin', 'hybrid_search')
  union all
  select proname, 'unexpected SECURITY DEFINER' from fn
    where prosecdef and proname not in ('is_admin', 'handle_new_user')
  union all
  select proname, 'no fixed search_path' from fn
    where proconfig is null or not exists (select 1 from unnest(proconfig) c where c like 'search_path=%')
  -- 1.1-C3: what authenticated needs to call hybrid_search through PostgREST.
  union all
  select 'hybrid_search', 'authenticated cannot execute' from fn
    where proname = 'hybrid_search' and not has_function_privilege('authenticated', fn.oid, 'EXECUTE')
  union all
  select 'schema extensions', 'authenticated lacks USAGE'
    from pg_namespace n where n.nspname = 'extensions'
      and not has_schema_privilege('authenticated', n.oid, 'USAGE')
  union all
  select 'type extensions.vector', 'authenticated lacks USAGE'
    from pg_type t join pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'extensions' and t.typname = 'vector'
      and not has_type_privilege('authenticated', t.oid, 'USAGE')
  union all
  select 'extensions.' || p.proname, 'authenticated cannot execute pgvector support function'
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'extensions' and p.proname in ('vector_in', 'cosine_distance')
      and not has_function_privilege('authenticated', p.oid, 'EXECUTE')
  union all
  select 'extension vector', 'not installed in schema extensions'
    where not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                      where n.nspname = 'extensions' and t.typname = 'vector')
$$;
