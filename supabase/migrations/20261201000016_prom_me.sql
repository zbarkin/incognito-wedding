-- The person on the crew page: their own seat, looked up by their private player code (only they have it).
-- First name, role, the last four digits of their mobile, whether they're measured, their best Suit Up
-- time, and the crew's date's-dress colour. Nothing about the other riders.
create or replace function prom_me(p_code text) returns jsonb language sql stable as $$
  select jsonb_build_object(
           'name', m.display_name, 'role', m.party_role, 'status', m.member_status,
           'phone_last4', right(regexp_replace(coalesce(cu.phone, ''), '\D', '', 'g'), 4),
           'measured', exists (select 1 from measurements x where x.customer_id = m.customer_id),
           'best_score', (select max(s.score) from suit_up_scores s where s.member_id = m.id),
           'booked', exists (select 1 from appointments a where a.event_id = m.event_id and a.appt_status in ('booked', 'checked_in', 'done')),
           'dress', c.date_dress_color, 'crew_code', c.crew_code)
  from party_members m
  join prom_crews c on c.event_id = m.event_id
  left join customers cu on cu.id = m.customer_id
  where m.invite_code = p_code and m.member_status <> 'dropped' and m.customer_id is not null
$$;

revoke execute on function prom_me(text) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke execute on function prom_me(text) from anon, authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function prom_me(text) to service_role';
  end if;
end $$;
