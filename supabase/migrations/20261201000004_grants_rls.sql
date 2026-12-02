-- Appendix C3 + C4. Re-run the revoke/grant block whenever objects are added.
revoke all on all tables    in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke all on all functions in schema public from public, anon, authenticated;

grant usage on schema public to authenticated, service_role;

grant select on public.profiles, public.sop_documents, public.sop_sections,
                public.messages, public.citations, public.llm_calls, public.ingestion_runs
  to authenticated;
grant select, delete on public.chat_sessions to authenticated;
grant update (title)  on public.chat_sessions to authenticated;

grant select, insert, update, delete on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;

grant execute on function public.is_admin() to authenticated, service_role;
grant execute on function public.hybrid_search(text, extensions.vector, integer, integer, integer, text[])
  to authenticated, service_role;
grant execute on function public.apply_ingestion(jsonb)                 to service_role;
grant execute on function public.start_turn(uuid, uuid, text)           to service_role;
grant execute on function public.finish_turn(jsonb)                     to service_role;
grant execute on function public.rate_limit_hit(text, integer, integer) to service_role;
grant execute on function public.audit_privileges()                     to service_role;

alter table public.profiles       enable row level security;
alter table public.sop_documents  enable row level security;
alter table public.sop_sections   enable row level security;
alter table public.chat_sessions  enable row level security;
alter table public.messages       enable row level security;
alter table public.citations      enable row level security;
alter table public.llm_calls      enable row level security;
alter table public.rate_limits    enable row level security;
alter table public.ingestion_runs enable row level security;

create policy profiles_select on public.profiles for select to authenticated
  using (id = (select auth.uid()) or (select public.is_admin()));

create policy sop_documents_select on public.sop_documents for select to authenticated
  using (status = 'active'
         or (select public.is_admin())
         or exists (select 1 from public.citations c
                    join public.sop_sections s on s.id = c.section_id
                    where s.document_id = sop_documents.id
                      and c.user_id = (select auth.uid())));

create policy sop_sections_select on public.sop_sections for select to authenticated
  using (is_active
         or (select public.is_admin())
         or exists (select 1 from public.citations c
                    where c.section_id = sop_sections.id
                      and c.user_id = (select auth.uid())));

create policy chat_sessions_select on public.chat_sessions for select to authenticated
  using (user_id = (select auth.uid()));
create policy chat_sessions_update on public.chat_sessions for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy chat_sessions_delete on public.chat_sessions for delete to authenticated
  using (user_id = (select auth.uid()));

create policy messages_select on public.messages for select to authenticated
  using (user_id = (select auth.uid()));
create policy citations_select on public.citations for select to authenticated
  using (user_id = (select auth.uid()));
create policy llm_calls_select on public.llm_calls for select to authenticated
  using (user_id = (select auth.uid()) or (select public.is_admin()));
create policy ingestion_runs_select on public.ingestion_runs for select to authenticated
  using ((select public.is_admin()));
-- rate_limits: RLS on, no policy, no grant. No insert policy exists for authenticated anywhere.
