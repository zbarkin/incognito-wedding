-- Only the shop's server may call the database functions. Supabase normally lets the public
-- API roles (anon, authenticated) run any function in the public schema; take that away. Tables
-- are already closed to them by row-level security with no policies.
revoke execute on all functions in schema public from public;
alter default privileges in schema public revoke execute on functions from public;

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke execute on all functions in schema public from anon, authenticated';
    execute 'alter default privileges in schema public revoke execute on functions from anon, authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on all functions in schema public to service_role';
  end if;
end $$;
