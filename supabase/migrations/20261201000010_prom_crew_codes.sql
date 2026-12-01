-- Prom crews, part two: a crew code anyone can join with, a logo, and the prom's venue.
--
-- The crew code (e.g. FLMG-4827) is what a driver shares in a group chat. Whoever enters it takes a
-- seat in that crew, unless they already ride in another crew for the same prom (the one-crew rule
-- from the previous migration still holds). Personal invite links keep working alongside it.

alter table prom_crews add column if not exists crew_code text;
alter table prom_crews add column if not exists logo text;
alter table prom_crews add column if not exists venue text;
create unique index if not exists prom_crews_code_idx on prom_crews (crew_code);

-- Four letters from the crew's name and four digits, e.g. "Crew Flamingo" -> FLMG-4827.
create or replace function new_crew_code(p_name text) returns text language plpgsql volatile as $$
declare v_letters text; v_code text; v_try int := 0;
begin
  v_letters := upper(regexp_replace(regexp_replace(coalesce(p_name, ''), '^\s*crew\s+', '', 'i'), '[^A-Za-z]', '', 'g'));
  v_letters := left(substr(v_letters, 1, 1) || regexp_replace(substr(v_letters, 2), '[AEIOU]', '', 'g') || 'XXXX', 4);
  loop
    v_code := v_letters || '-' || lpad((floor(random() * 9000) + 1000)::int::text, 4, '0');
    exit when not exists (select 1 from prom_crews where crew_code = v_code);
    v_try := v_try + 1;
    if v_try > 20 then v_code := v_letters || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 6); exit; end if;
  end loop;
  return v_code;
end $$;

update prom_crews set crew_code = new_crew_code(crew_name) where crew_code is null;

create or replace function crew_json(p_event bigint) returns jsonb language sql stable as $$
  select jsonb_build_object(
    'event_id', e.id, 'crew', c.crew_name, 'code', c.crew_code, 'logo', c.logo, 'venue', c.venue,
    'school', c.school, 'prom_date', e.event_date, 'dress', c.date_dress_color,
    'size', (select count(*) from party_members m where m.event_id = e.id and m.member_status <> 'dropped'),
    'riding', (select count(*) from prom_riders r where r.event_id = e.id),
    'members', (select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'name', m.display_name, 'role', m.party_role,
                  'joined', m.customer_id is not null, 'code', m.invite_code) order by m.id), '[]')
                from party_members m where m.event_id = e.id and m.member_status <> 'dropped'))
  from events e join prom_crews c on c.event_id = e.id where e.id = p_event
$$;

-- What anyone with the crew code may see before joining: no phone numbers, no links, first names only.
create or replace function crew_preview(p_crew_code text) returns jsonb language sql stable as $$
  select jsonb_build_object('crew', c.crew_name, 'code', c.crew_code, 'logo', c.logo, 'venue', c.venue, 'school', c.school,
           'prom_date', e.event_date,
           'driver', (select m.display_name from party_members m where m.event_id = e.id and m.party_role = 'Driver' limit 1),
           'size', (select count(*) from party_members m where m.event_id = e.id and m.member_status <> 'dropped'),
           'riding', (select count(*) from prom_riders r where r.event_id = e.id),
           'riders', (select coalesce(jsonb_agg(m.display_name order by m.id), '[]') from party_members m
                      where m.event_id = e.id and m.customer_id is not null and m.member_status <> 'dropped'))
  from prom_crews c join events e on e.id = c.event_id
  where c.crew_code = upper(trim(p_crew_code))
$$;

-- Starts a crew (as before, now with a code, a logo and the venue).
create or replace function create_prom_crew(p jsonb) returns jsonb language plpgsql as $$
declare
  v_date  date := (p->>'prom_date')::date;
  v_key   text := prom_key(p->>'school', (p->>'prom_date')::date);
  v_name  text := coalesce(nullif(trim(p->>'crew_name'), ''), 'Prom crew');
  v_cust  bigint;
  v_ev    bigint;
  v_lead  bigint;
  v_have  jsonb;
  v_r     text;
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

  insert into events (event_kind, title, event_date, venue) values ('prom', v_name, v_date, nullif(trim(p->>'venue'), '')) returning id into v_ev;
  insert into prom_crews (event_id, school, crew_name, date_dress_color, prom_key, crew_code, logo, venue)
  values (v_ev, trim(p->>'school'), v_name, p->>'dress', v_key, new_crew_code(v_name), nullif(p->>'logo', ''), nullif(trim(p->>'venue'), ''));
  insert into party_members (event_id, customer_id, display_name, party_role, invite_code, member_status, joined_at)
  values (v_ev, v_cust, trim(p->'leader'->>'first_name'), 'Driver', new_invite_code(), 'joined', now()) returning id into v_lead;
  insert into prom_riders (member_id, event_id, prom_key, customer_id) values (v_lead, v_ev, v_key, v_cust);

  if jsonb_typeof(p->'riders') = 'array' then
    for v_r in select trim(x) from jsonb_array_elements_text(p->'riders') x where trim(x) <> '' loop
      insert into party_members (event_id, display_name, party_role, invite_code, member_status, invited_at)
      values (v_ev, left(v_r, 40), 'Rider', new_invite_code(), 'invited', now());
    end loop;
  end if;
  return crew_json(v_ev);
end $$;

-- Joins a crew with its code. If the driver already listed someone by this first name who hasn't
-- joined yet, they take that seat; otherwise a new seat is added. c: {first_name, phone, email?}.
create or replace function join_crew_by_code(p_crew_code text, c jsonb) returns jsonb language plpgsql as $$
declare
  v_ev   bigint;
  v_key  text;
  v_cust bigint;
  v_have jsonb;
  v_mid  bigint;
  v_size int;
begin
  select event_id, prom_key into v_ev, v_key from prom_crews where crew_code = upper(trim(p_crew_code));
  if not found then raise exception 'bad_code' using hint = 'We can’t find a crew with that code. Check it with your driver.'; end if;
  v_cust := upsert_customer(c);
  perform pg_advisory_xact_lock(hashtext('prom_rider'), v_cust::int);
  if exists (select 1 from prom_riders where event_id = v_ev and customer_id = v_cust) then return crew_json(v_ev); end if;   -- already in this crew
  v_have := crew_of(v_cust, v_key);
  if v_have is not null then
    raise exception 'already_in_crew' using hint = 'You’re already riding with ' || (v_have->>'crew') || ' for this prom. You can only be in one crew.';
  end if;
  select count(*) into v_size from party_members where event_id = v_ev and member_status <> 'dropped';

  select id into v_mid from party_members
  where event_id = v_ev and customer_id is null and member_status = 'invited' and lower(display_name) = lower(trim(c->>'first_name'))
  order by id limit 1;
  if v_mid is null then
    if v_size >= 30 then raise exception 'crew_full' using hint = 'This crew is full. Ask the shop about splitting into two.'; end if;
    insert into party_members (event_id, display_name, party_role, invite_code, member_status, invited_at)
    values (v_ev, left(coalesce(nullif(trim(c->>'first_name'), ''), 'Rider'), 40), 'Rider', new_invite_code(), 'invited', now()) returning id into v_mid;
  end if;
  begin
    insert into prom_riders (member_id, event_id, prom_key, customer_id) values (v_mid, v_ev, v_key, v_cust);
  exception when unique_violation then
    raise exception 'already_in_crew' using hint = 'You’re already in a crew for this prom. You can only be in one crew.';
  end;
  update party_members set customer_id = v_cust, member_status = 'joined', joined_at = now() where id = v_mid;
  return crew_json(v_ev);
end $$;

revoke execute on function new_crew_code(text), crew_preview(text), join_crew_by_code(text, jsonb) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke execute on function new_crew_code(text), crew_preview(text), join_crew_by_code(text, jsonb) from anon, authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function new_crew_code(text), crew_preview(text), join_crew_by_code(text, jsonb) to service_role';
  end if;
end $$;
