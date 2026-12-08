-- Customer accounts: "Order status" on the website.
--
-- Someone signs in (a code by email or text, Google, or Apple: Supabase Auth runs all of them),
-- the server checks the sign-in with Supabase and then calls the functions here with the
-- account's id. The browser never calls them.
--
--   account_link          ties a signed-in account to the customer record with the same verified
--                         email or phone, or starts a new customer record
--   account_status        everything that person may see: their orders with what's paid and owed,
--                         where each order is, their weddings and proms, and their coming visits
--   account_save_address  where to ship
--
-- A party member sees their own pieces on a shared wedding order, never anyone else's sizes.

-- Where to ship. One default address per customer for now.
create table if not exists customer_addresses (
  id          bigint generated always as identity primary key,
  customer_id bigint not null references customers(id) on delete cascade,
  recipient   text not null,
  line1       text not null,
  line2       text,
  city        text not null,
  region      text not null,                       -- state
  postal_code text not null,
  country     text not null default 'US',
  is_default  boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists customer_addresses_customer_idx on customer_addresses (customer_id);
alter table customer_addresses enable row level security;

-- Orders that go out by post instead of being picked up.
alter table orders add column if not exists fulfillment text not null default 'pickup' check (fulfillment in ('pickup', 'ship'));
alter table orders add column if not exists ship_to_address_id bigint references customer_addresses(id);
alter table orders add column if not exists carrier text;                 -- 'UPS', 'USPS', 'FedEx'
alter table orders add column if not exists tracking_number text;
alter table orders add column if not exists shipped_at timestamptz;
alter table orders add column if not exists delivered_at timestamptz;

-- The customer behind an account. p_email and p_phone must already be verified by the sign-in
-- (the server only passes verified ones), because a match hands over that customer's orders.
create or replace function account_link(p_auth_user uuid, p_email text default null, p_phone text default null,
                                        p_first_name text default null, p_last_name text default null)
returns bigint language plpgsql as $$
declare
  v_id bigint;
  v_email text := nullif(lower(trim(coalesce(p_email, ''))), '');
  v_phone text := nullif(trim(coalesce(p_phone, '')), '');
begin
  if p_auth_user is null then raise exception 'no_account' using hint = 'Please sign in again.'; end if;
  select id into v_id from customers where auth_user_id = p_auth_user;
  if v_id is not null then return v_id; end if;

  if v_email is not null then
    update customers set auth_user_id = p_auth_user, updated_at = now()
      where lower(email) = v_email and auth_user_id is null returning id into v_id;
    if v_id is null and exists (select 1 from customers where lower(email) = v_email) then
      raise exception 'account_conflict' using hint = 'That email is already tied to another sign-in. Call the shop and we’ll sort it out.';
    end if;
  end if;
  -- A phone number can be shared (a parent's mobile), so it only matches when exactly one
  -- customer without an account has it.
  if v_id is null and v_phone is not null
     and (select count(*) from customers where phone = v_phone and auth_user_id is null) = 1 then
    update customers set auth_user_id = p_auth_user, updated_at = now()
      where phone = v_phone and auth_user_id is null returning id into v_id;
  end if;
  if v_id is null then
    insert into customers (first_name, last_name, email, phone, contact_pref, auth_user_id)
      values (coalesce(nullif(trim(p_first_name), ''), ''), coalesce(nullif(trim(p_last_name), ''), ''), v_email, v_phone,
              case when v_email is null then 'text' else 'email' end, p_auth_user)
      returning id into v_id;
  end if;
  return v_id;
end $$;

create or replace function account_status(p_auth_user uuid) returns jsonb language sql stable as $$
  with me as (select * from customers where auth_user_id = p_auth_user),
  people as (select id from me union select c.id from customers c join me on c.guardian_customer_id = me.id),
  my_members as (select pm.* from party_members pm where pm.customer_id in (select id from people) and pm.member_status <> 'dropped'),
  my_orders as (
    select o.* from orders o
    where o.order_status not in ('draft', 'cancelled')
      and (o.customer_id in (select id from people)
           or exists (select 1 from order_lines l where l.order_id = o.id and l.party_member_id in (select id from my_members)))
  ),
  -- On a shared wedding order, only this person's own pieces (and pieces not tied to anyone).
  my_lines as (
    select l.* from order_lines l join my_orders o on o.id = l.order_id
    where l.line_status <> 'cancelled'
      and (l.party_member_id in (select id from my_members)
           or (l.party_member_id is null and o.customer_id in (select id from people)))
  ),
  my_payments as (
    select p.* from payments p
    where p.order_id in (select id from my_orders) and p.paid_at is not null
      and (p.payer_customer_id in (select id from people) or p.party_member_id in (select id from my_members))
  )
  select jsonb_build_object(
    'customer', (select jsonb_build_object('first_name', first_name, 'last_name', last_name, 'email', email, 'phone', phone) from me),
    'address', (select jsonb_build_object('recipient', a.recipient, 'line1', a.line1, 'line2', a.line2, 'city', a.city,
                                          'region', a.region, 'postal_code', a.postal_code, 'country', a.country)
                from customer_addresses a join me on me.id = a.customer_id where a.is_default order by a.updated_at desc limit 1),
    'orders', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', o.id, 'number', o.order_number, 'kind', o.order_kind, 'status', o.order_status,
        'placed_on', o.created_at::date, 'order_by', o.order_by, 'pickup_on', o.pickup_on, 'return_due', o.return_due,
        'event', (select e.title from events e where e.id = o.event_id),
        'fulfillment', o.fulfillment, 'carrier', o.carrier, 'tracking_number', o.tracking_number,
        'shipped_on', o.shipped_at::date, 'delivered_on', o.delivered_at::date,
        'lines', coalesce((select jsonb_agg(jsonb_build_object('piece', l.piece, 'size', l.size_requested, 'kind', l.line_kind,
                                     'status', l.line_status, 'price', l.price) order by l.id)
                           from my_lines l where l.order_id = o.id), '[]'::jsonb),
        'total', coalesce((select sum(l.price) from my_lines l where l.order_id = o.id), 0),
        'paid', coalesce((select sum(case when p.payment_kind = 'refund' then -p.amount else p.amount end)
                          from my_payments p where p.order_id = o.id), 0),
        'bag', (select h.handoff_status from handoffs h where h.order_id = o.id
                 and (h.party_member_id in (select id from my_members) or h.party_member_id is null)
                order by (h.party_member_id is null), h.id limit 1),
        'warehouse', (select jsonb_build_object('stage', v.vendor_stage, 'arrives_on', v.arrives_on)
                      from vendor_orders v where v.order_id = o.id order by v.id desc limit 1)
      ) order by o.created_at desc)
      from my_orders o), '[]'::jsonb),
    'events', coalesce((
      select jsonb_agg(jsonb_build_object(
        'title', e.title, 'kind', e.event_kind, 'date', e.event_date, 'stage', e.stage,
        'measure_due', e.measure_due, 'pickup_on', e.pickup_on, 'return_on', e.return_on,
        'role', m.party_role, 'my_status', m.member_status, 'lead', e.lead_customer_id in (select id from people)
      ) order by e.event_date nulls last)
      from my_members m join events e on e.id = m.event_id where e.stage not in ('closed', 'cancelled')), '[]'::jsonb),
    'visits', coalesce((
      select jsonb_agg(jsonb_build_object('label', t.label, 'starts_at', a.starts_at, 'minutes', a.minutes) order by a.starts_at)
      from appointments a join appointment_types t on t.kind = a.appt_kind
      where a.customer_id in (select id from people) and a.appt_status in ('held', 'booked') and a.starts_at > now() - interval '2 hours'), '[]'::jsonb)
  )
$$;

create or replace function account_save_address(p_auth_user uuid, p_recipient text, p_line1 text, p_line2 text,
                                                p_city text, p_region text, p_postal_code text)
returns jsonb language plpgsql as $$
declare v_customer bigint; v_id bigint;
begin
  select id into v_customer from customers where auth_user_id = p_auth_user;
  if v_customer is null then raise exception 'no_account' using hint = 'Please sign in again.'; end if;
  if coalesce(trim(p_recipient), '') = '' or coalesce(trim(p_line1), '') = '' or coalesce(trim(p_city), '') = ''
     or coalesce(trim(p_region), '') = '' or coalesce(trim(p_postal_code), '') !~ '^\d{5}(-\d{4})?$' then
    raise exception 'bad_address' using hint = 'Please fill in the name, street, city, state and a 5-digit ZIP code.';
  end if;
  select id into v_id from customer_addresses where customer_id = v_customer and is_default order by updated_at desc limit 1;
  if v_id is null then
    insert into customer_addresses (customer_id, recipient, line1, line2, city, region, postal_code)
      values (v_customer, trim(p_recipient), trim(p_line1), nullif(trim(coalesce(p_line2, '')), ''), trim(p_city), upper(trim(p_region)), trim(p_postal_code))
      returning id into v_id;
  else
    update customer_addresses set recipient = trim(p_recipient), line1 = trim(p_line1), line2 = nullif(trim(coalesce(p_line2, '')), ''),
      city = trim(p_city), region = upper(trim(p_region)), postal_code = trim(p_postal_code), updated_at = now() where id = v_id;
  end if;
  return (select jsonb_build_object('recipient', recipient, 'line1', line1, 'line2', line2, 'city', city, 'region', region,
                                    'postal_code', postal_code, 'country', country) from customer_addresses where id = v_id);
end $$;

-- Server only, like every other function here.
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke execute on function account_link(uuid, text, text, text, text), account_status(uuid), account_save_address(uuid, text, text, text, text, text, text) from anon, authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function account_link(uuid, text, text, text, text), account_status(uuid), account_save_address(uuid, text, text, text, text, text, text) to service_role';
  end if;
end $$;
