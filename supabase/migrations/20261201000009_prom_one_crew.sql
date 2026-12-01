-- Prom crews: start one, invite riders by text, and make sure each person rides in one crew only.
--
-- A prom is a school plus its prom date (the "prom key"). A person (a customer, matched by mobile
-- or email) can hold one seat per prom key. The unique index on prom_riders refuses a second seat
-- outright, even when two invite links are opened at the same moment. Leaving a crew frees the
-- seat so they can join another. The crew's size sets its ride and its collective discount (worked
-- out in the page and, at checkout, by the shop); nobody gets a personal reward for recruiting.

create or replace function prom_key(p_school text, p_date date) returns text language sql immutable as $$
  select lower(regexp_replace(trim(coalesce(p_school, '')), '\s+', ' ', 'g')) || '|' || coalesce(p_date::text, '')
$$;

alter table prom_crews add column if not exists prom_key text;
update prom_crews c set prom_key = prom_key(c.school, e.event_date) from events e where e.id = c.event_id and c.prom_key is null;

create table prom_riders (
  member_id   bigint primary key references party_members(id) on delete cascade,
  event_id    bigint not null references events(id) on delete cascade,
  prom_key    text not null,
  customer_id bigint not null references customers(id),
  joined_at   timestamptz not null default now(),
  constraint prom_riders_one_crew unique (prom_key, customer_id)
);
create index prom_riders_event_idx on prom_riders (event_id);
alter table prom_riders enable row level security;

create or replace function new_invite_code() returns text language sql volatile as $$
  select substr(replace(gen_random_uuid()::text, '-', ''), 1, 10)
$$;

-- The crew a person already rides in for this prom, if any.
create or replace function crew_of(p_customer bigint, p_key text) returns jsonb language sql stable as $$
  select jsonb_build_object('event_id', r.event_id, 'crew', c.crew_name)
  from prom_riders r join prom_crews c on c.event_id = r.event_id
  where r.customer_id = p_customer and r.prom_key = p_key
$$;

create or replace function crew_json(p_event bigint) returns jsonb language sql stable as $$
  select jsonb_build_object(
    'event_id', e.id, 'crew', c.crew_name, 'school', c.school, 'prom_date', e.event_date, 'dress', c.date_dress_color,
    'size', (select count(*) from party_members m where m.event_id = e.id and m.member_status <> 'dropped'),
    'riding', (select count(*) from prom_riders r where r.event_id = e.id),
    'members', (select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'name', m.display_name, 'role', m.party_role,
                  'joined', m.customer_id is not null, 'code', m.invite_code) order by m.id), '[]')
                from party_members m where m.event_id = e.id and m.member_status <> 'dropped'))
  from events e join prom_crews c on c.event_id = e.id where e.id = p_event
$$;

-- Starts a crew. p: leader {first_name, last_name?, phone, email?}, school, prom_date, crew_name,
-- dress, riders: [first names]. The leader takes the driver's seat straight away.
create or replace function create_prom_crew(p jsonb) returns jsonb language plpgsql as $$
declare
  v_date  date := (p->>'prom_date')::date;
  v_key   text := prom_key(p->>'school', (p->>'prom_date')::date);
  v_cust  bigint;
  v_ev    bigint;
  v_lead  bigint;
  v_have  jsonb;
  v_name  text;
begin
  if coalesce(trim(p->>'school'), '') = '' or v_date is null then raise exception 'missing_prom' using hint = 'Add your school and the prom date.'; end if;
  if coalesce(trim(p->'leader'->>'first_name'), '') = '' or coalesce(p->'leader'->>'phone', p->'leader'->>'email', '') = '' then
    raise exception 'missing_leader' using hint = 'Add your first name and mobile.';
  end if;
  v_cust := upsert_customer(p->'leader');
  perform pg_advisory_xact_lock(hashtext('prom_rider'), v_cust::int);
  v_have := crew_of(v_cust, v_key);
  if v_have is not null then
    raise exception 'already_in_crew' using hint = 'You’re already riding with ' || (v_have->>'crew') || ' for this prom. Leave that crew first to start your own.';
  end if;

  insert into events (event_kind, title, event_date) values ('prom', coalesce(nullif(trim(p->>'crew_name'), ''), 'Prom crew'), v_date) returning id into v_ev;
  insert into prom_crews (event_id, school, crew_name, date_dress_color, prom_key)
  values (v_ev, trim(p->>'school'), coalesce(nullif(trim(p->>'crew_name'), ''), 'Prom crew'), p->>'dress', v_key);
  insert into party_members (event_id, customer_id, display_name, party_role, invite_code, member_status, joined_at)
  values (v_ev, v_cust, trim(p->'leader'->>'first_name'), 'Driver', new_invite_code(), 'joined', now()) returning id into v_lead;
  insert into prom_riders (member_id, event_id, prom_key, customer_id) values (v_lead, v_ev, v_key, v_cust);

  if jsonb_typeof(p->'riders') = 'array' then
    for v_name in select trim(x) from jsonb_array_elements_text(p->'riders') x where trim(x) <> '' loop
      insert into party_members (event_id, display_name, party_role, invite_code, member_status, invited_at)
      values (v_ev, left(v_name, 40), 'Rider', new_invite_code(), 'invited', now());
    end loop;
  end if;
  return crew_json(v_ev);
end $$;

-- A rider opens their invite link and says who they are. c: {first_name, phone, email?}.
create or replace function join_prom_crew(p_code text, c jsonb) returns jsonb language plpgsql as $$
declare
  v_m    party_members;
  v_key  text;
  v_cust bigint;
  v_have jsonb;
begin
  select m.* into v_m from party_members m join events e on e.id = m.event_id
  where m.invite_code = p_code and e.event_kind = 'prom' and m.member_status <> 'dropped';
  if not found then raise exception 'bad_invite' using hint = 'That invite link isn’t valid any more. Ask your driver for a new one.'; end if;
  select prom_key into v_key from prom_crews where event_id = v_m.event_id;
  v_cust := upsert_customer(c);
  perform pg_advisory_xact_lock(hashtext('prom_rider'), v_cust::int);

  if v_m.customer_id is not null then
    if v_m.customer_id = v_cust then return crew_json(v_m.event_id); end if;          -- opened their own link again
    raise exception 'seat_taken' using hint = 'Someone has already joined with this link.';
  end if;
  v_have := crew_of(v_cust, v_key);
  if v_have is not null then
    raise exception 'already_in_crew' using hint = 'You’re already riding with ' || (v_have->>'crew') || ' for this prom. You can only be in one crew.';
  end if;
  begin
    insert into prom_riders (member_id, event_id, prom_key, customer_id) values (v_m.id, v_m.event_id, v_key, v_cust);
  exception when unique_violation then
    raise exception 'already_in_crew' using hint = 'You’re already in a crew for this prom. You can only be in one crew.';
  end;
  update party_members set customer_id = v_cust, member_status = 'joined', joined_at = now(),
         display_name = coalesce(nullif(trim(c->>'first_name'), ''), display_name)
  where id = v_m.id;
  return crew_json(v_m.event_id);
end $$;

-- Leaving frees the seat for another crew. The driver can't leave their own crew (they cancel it with the shop).
create or replace function leave_prom_crew(p_code text) returns jsonb language plpgsql as $$
declare v_m party_members;
begin
  select * into v_m from party_members where invite_code = p_code and member_status <> 'dropped';
  if not found then raise exception 'bad_invite'; end if;
  if v_m.party_role = 'Driver' then raise exception 'driver_cannot_leave' using hint = 'Drivers can’t leave their own crew. Call the shop to hand it over.'; end if;
  delete from prom_riders where member_id = v_m.id;
  update party_members set member_status = 'dropped' where id = v_m.id;
  return crew_json(v_m.event_id);
end $$;

-- Only the server may run these.
revoke execute on function prom_key(text, date), new_invite_code(), crew_of(bigint, text), crew_json(bigint),
  create_prom_crew(jsonb), join_prom_crew(text, jsonb), leave_prom_crew(text) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke execute on function prom_key(text, date), new_invite_code(), crew_of(bigint, text), crew_json(bigint), create_prom_crew(jsonb), join_prom_crew(text, jsonb), leave_prom_crew(text) from anon, authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function prom_key(text, date), new_invite_code(), crew_of(bigint, text), crew_json(bigint), create_prom_crew(jsonb), join_prom_crew(text, jsonb), leave_prom_crew(text) to service_role';
  end if;
end $$;
