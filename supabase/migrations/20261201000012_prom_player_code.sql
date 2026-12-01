-- The joiner's own player code (their seat's invite code), so the Suit Up game can send their
-- score for their crew. Only the seat held by the person who just joined is returned.
create or replace function rider_code(p_event bigint, c jsonb) returns text language sql stable as $$
  select m.invite_code
  from prom_riders r join party_members m on m.id = r.member_id
  where r.event_id = p_event
    and r.customer_id = (
      select id from customers
      where (nullif(lower(trim(c->>'email')), '') is not null and lower(email) = lower(trim(c->>'email')))
         or (nullif(trim(c->>'phone'), '') is not null and phone = trim(c->>'phone'))
      order by id limit 1)
  limit 1
$$;

revoke execute on function rider_code(bigint, jsonb) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke execute on function rider_code(bigint, jsonb) from anon, authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function rider_code(bigint, jsonb) to service_role';
  end if;
end $$;
