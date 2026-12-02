-- M2 hardening: entailment reasons are free text, so they live in a PRIVATE server-only table instead of citations.verification and
-- llm_calls.retrieval (both are readable by their owner through PostgREST under A4's grants, which are unchanged).
-- Nothing is granted to anon or authenticated; RLS is on with no policy, so even a later accidental grant exposes no row.
create table public.verification_reasons (
  id uuid primary key default gen_random_uuid(),
  message_id uuid not null references public.messages (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  tier int not null check (tier in (1, 2)),
  attempt int not null check (attempt in (1, 2)),
  claim_id text not null,
  verdict text not null check (verdict in ('supported', 'partial', 'unsupported')),
  answers_ask boolean not null,
  kept boolean not null,
  missing boolean not null default false,
  reason text not null,
  created_at timestamptz not null default now()
);
create index verification_reasons_message on public.verification_reasons (message_id);

alter table public.verification_reasons enable row level security;
revoke all on public.verification_reasons from public, anon, authenticated;
grant select, insert, update, delete on public.verification_reasons to service_role;

-- finish_turn: also inserts the private reasons (same transaction as the message, citations and llm_calls).
create or replace function public.finish_turn(payload jsonb)
returns uuid language plpgsql security invoker set search_path = public
as $$
declare
  v_user uuid := (payload->>'user_id')::uuid;
  v_session uuid := (payload->>'session_id')::uuid;
  v_msg uuid; c jsonb; l jsonb; r jsonb;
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

  -- Verifier reasons are free text kept PRIVATE: no grant, no policy for authenticated (verification_reasons is server-only).
  for r in select * from jsonb_array_elements(coalesce(payload->'verification_reasons', '[]'::jsonb)) loop
    insert into public.verification_reasons (message_id, user_id, tier, attempt, claim_id, verdict, answers_ask, kept, missing, reason)
    values (v_msg, v_user, (r->>'tier')::int, (r->>'attempt')::int, r->>'claim_id', r->>'verdict',
      (r->>'answers_ask')::boolean, (r->>'kept')::boolean, coalesce((r->>'missing')::boolean, false), r->>'reason');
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

-- audit_privileges: also fails if authenticated can read a private table.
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
  -- Private server-only tables: authenticated must hold no privilege of any kind on them (table or column level).
  union all
  select relname, 'authenticated has table-level SELECT on a private table' from tbl
    where relname in ('rate_limits', 'verification_reasons') and has_table_privilege('authenticated', tbl.oid, 'SELECT')
  union all
  select tbl.relname || '.' || a.attname, 'authenticated has column SELECT on a private table'
    from tbl join pg_attribute a on a.attrelid = tbl.oid and a.attnum > 0 and not a.attisdropped
    where tbl.relname in ('rate_limits', 'verification_reasons') and has_column_privilege('authenticated', tbl.oid, a.attnum, 'SELECT')
$$;
