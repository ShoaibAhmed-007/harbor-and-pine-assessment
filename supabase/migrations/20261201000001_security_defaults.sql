-- A4 / Appendix C1. Runs before any application object is created.
create extension if not exists vector with schema extensions;

-- Nothing created later by this role is exposed implicitly.
alter default privileges for role postgres revoke execute on functions from public;  -- global default
alter default privileges for role postgres in schema public revoke all on tables    from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on functions from anon, authenticated;

-- Correction 1.1-C3: hybrid_search takes an extensions.vector argument and uses the <=> operator.
-- PostgREST casts the RPC argument to extensions.vector as the calling role, and operator lookup
-- skips schemas the caller has no USAGE on, so callers need USAGE on schema extensions.
-- This grants no data access (the schema holds only extension objects).
grant usage on schema extensions to authenticated, service_role;
