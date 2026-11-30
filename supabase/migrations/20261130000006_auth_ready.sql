-- Ready for logins. The database runs on plain Postgres today (Neon) and on Supabase later.
-- When it reaches Supabase, Supabase Auth owns the accounts (auth.users), and this migration's
-- second half switches on the rules for who can see what. On plain Postgres that half is skipped,
-- because there is no auth schema; the server is the only way in, as it is now.
--
-- Who sees what, once people log in:
--   * a customer sees their own record, measurements, orders, payments and bookings
--   * a party member sees their wedding, its look and the other members' names, roles and
--     progress, but not anyone else's measurements ("Daniel sees that you're done, not your numbers")
--   * the party lead (the groom, or whoever registered) can manage the party: add and remove members
--   * a guardian sees what the person they look after sees (a ring bearer's parent)
--   * staff use the server, which has full access; they don't log in through these rules

alter table customers add column if not exists auth_user_id uuid unique;   -- Supabase auth.users.id, once they have an account
alter table party_members add column if not exists can_manage boolean not null default false;   -- the lead, or anyone the lead makes an organiser

-- Single-use links: invite links to a party, and log-in links before Supabase Auth takes over.
-- Only a hash of the token is kept, so a database copy can't be used to log in.
create table if not exists access_links (
  id          bigint generated always as identity primary key,
  token_hash  text not null unique,                     -- sha-256 of the token in the link
  purpose     text not null check (purpose in ('party_invite', 'login', 'measurements', 'deposit')),
  customer_id bigint references customers(id) on delete cascade,
  member_id   bigint references party_members(id) on delete cascade,
  expires_at  timestamptz not null,
  used_at     timestamptz,
  created_at  timestamptz not null default now()
);
alter table access_links enable row level security;

-- Supabase only: tie accounts to customers and switch on the rules -----------------------------
do $supabase$
begin
  if not exists (select 1 from pg_namespace where nspname = 'auth')
     or not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'auth' and p.proname = 'uid') then
    raise notice 'No Supabase Auth here: login rules skipped (the server is the only way in).';
    return;
  end if;

  execute $sql$ alter table customers add constraint customers_auth_user_fk foreign key (auth_user_id) references auth.users(id) on delete set null $sql$;

  -- The customer behind the logged-in account, and the customers they act for (as a guardian).
  execute $sql$
    create or replace function me() returns bigint language sql stable security definer set search_path = public as $f$
      select id from customers where auth_user_id = auth.uid()
    $f$ $sql$;
  execute $sql$
    create or replace function my_people() returns setof bigint language sql stable security definer set search_path = public as $f$
      select id from customers where auth_user_id = auth.uid()
      union select id from customers where guardian_customer_id = (select id from customers where auth_user_id = auth.uid())
    $f$ $sql$;
  execute $sql$
    create or replace function my_events() returns setof bigint language sql stable security definer set search_path = public as $f$
      select pm.event_id from party_members pm where pm.customer_id in (select my_people())
      union select e.id from events e where e.lead_customer_id in (select my_people())
    $f$ $sql$;
  execute $sql$
    create or replace function i_manage(p_event bigint) returns boolean language sql stable security definer set search_path = public as $f$
      select exists (select 1 from events e where e.id = p_event and e.lead_customer_id = me())
          or exists (select 1 from party_members pm where pm.event_id = p_event and pm.customer_id = me() and pm.can_manage)
    $f$ $sql$;
  execute 'grant execute on function me(), my_people(), my_events(), i_manage(bigint) to authenticated';

  execute $sql$ create policy own_record on customers for select to authenticated using (id in (select my_people())) $sql$;
  execute $sql$ create policy own_record_update on customers for update to authenticated using (id = me()) with check (id = me()) $sql$;
  execute $sql$ create policy own_measurements on measurements for select to authenticated using (customer_id in (select my_people())) $sql$;
  execute $sql$ create policy add_own_measurements on measurements for insert to authenticated with check (customer_id in (select my_people()) and measured_by in ('self', 'friend', 'tailor')) $sql$;
  execute $sql$ create policy my_events on events for select to authenticated using (id in (select my_events())) $sql$;
  execute $sql$ create policy my_looks on looks for select to authenticated using (event_id in (select my_events())) $sql$;
  execute $sql$ create policy my_party on party_members for select to authenticated using (event_id in (select my_events())) $sql$;
  execute $sql$ create policy manage_party on party_members for all to authenticated using (i_manage(event_id)) with check (i_manage(event_id)) $sql$;
  execute $sql$ create policy my_prom_crew on prom_crews for select to authenticated using (event_id in (select my_events())) $sql$;
  execute $sql$ create policy my_points on points_entries for select to authenticated using (event_id in (select my_events())) $sql$;
  execute $sql$ create policy my_orders on orders for select to authenticated using (customer_id in (select my_people()) or event_id in (select my_events())) $sql$;
  execute $sql$ create policy my_order_lines on order_lines for select to authenticated
    using (order_id in (select id from orders where customer_id in (select my_people()))
           or party_member_id in (select id from party_members where customer_id in (select my_people()))) $sql$;
  execute $sql$ create policy my_payments on payments for select to authenticated
    using (payer_customer_id in (select my_people()) or party_member_id in (select id from party_members where customer_id in (select my_people()))) $sql$;
  execute $sql$ create policy my_bookings on appointments for select to authenticated using (customer_id in (select my_people()) or event_id in (select my_events())) $sql$;
  execute $sql$ create policy shop_hours_public on shop_hours for select to anon, authenticated using (true) $sql$;
  execute $sql$ create policy closed_days_public on closed_days for select to anon, authenticated using (true) $sql$;
  execute $sql$ create policy visit_types_public on appointment_types for select to anon, authenticated using (active and book_online) $sql$;

  execute 'grant select on customers, measurements, events, looks, prom_crews, points_entries, orders, order_lines, payments, appointments, shop_hours, closed_days, appointment_types to authenticated';
  -- Party members see each other's names, roles and progress only: never another member's
  -- private invite code (it opens their page) or their customer link.
  execute 'grant select (id, event_id, look_id, display_name, party_role, out_of_town, home_city, member_status, joined_at, can_manage) on party_members to authenticated';
  execute 'grant update (first_name, last_name, phone, email, contact_pref, fit_prefs) on customers to authenticated';
  execute 'grant insert on measurements to authenticated';
  execute 'grant insert (event_id, display_name, party_role, out_of_town, home_city, age, relation_note, look_id), update (display_name, party_role, out_of_town, home_city, age, relation_note, look_id, member_status), delete on party_members to authenticated';
  execute 'grant select on shop_hours, closed_days, appointment_types to anon';
end
$supabase$;
