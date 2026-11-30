-- Scheduling: opening hours, closed days, staff shifts and skills, rooms, appointment types,
-- appointments and who's coming, and the functions that find open times and book them.
--
-- The rules live here, in the database, so every way in (the website, the staff screens, a sync
-- from BridalLive) follows the same ones:
--   * a slot is inside opening hours and the staff member's shift, on a day the shop is open
--   * the staff member has the skill for that kind of visit (alterations go to the tailor)
--   * a room of the right kind is free, if the visit needs one
--   * nobody, and no room, is double-booked: two exclusion constraints refuse overlapping
--     bookings outright, even when two people book the same minute
--   * group visits get longer with each extra person; buffers keep turnaround time free

create table shop_settings (
  key   text primary key,
  value text not null
);
insert into shop_settings (key, value) values ('timezone', 'America/New_York');

create or replace function shop_tz() returns text language sql stable as $$
  select coalesce((select value from shop_settings where key = 'timezone'), 'America/New_York')
$$;

create table shop_hours (
  weekday int primary key check (weekday between 0 and 6),   -- 0 = Sunday, as Postgres counts
  opens   time not null,
  closes  time not null check (closes > opens)
);

create table closed_days (
  closed_on date primary key,
  reason    text
);

create table rooms (
  id        bigint generated always as identity primary key,
  key       text not null unique,
  name      text not null,
  room_kind text not null check (room_kind in ('measuring', 'fitting', 'tailor', 'counter')),
  active    boolean not null default true
);

create table appointment_types (
  kind               text primary key,              -- consult, group_measure, fitting, alteration_check, pickup, return, private_shopping
  label              text not null,
  minutes            int not null check (minutes > 0),
  per_person_minutes int not null default 0,        -- added for each person after the first
  buffer_minutes     int not null default 0,        -- kept free after the visit
  room_kind          text check (room_kind in ('measuring', 'fitting', 'tailor', 'counter')),
  max_people         int not null default 1,
  book_online        boolean not null default true,
  min_notice_hours   int not null default 12,
  max_days_ahead     int not null default 365,
  deposit_amount     numeric(8,2),                  -- charge to hold the slot, if any
  active             boolean not null default true
);

create table staff_skills (
  staff_id  bigint not null references staff(id) on delete cascade,
  appt_kind text not null references appointment_types(kind) on delete cascade,
  primary key (staff_id, appt_kind)
);

create table staff_shifts (
  staff_id bigint not null references staff(id) on delete cascade,
  weekday  int not null check (weekday between 0 and 6),
  starts   time not null,
  ends     time not null check (ends > starts),
  primary key (staff_id, weekday, starts)
);

create table staff_time_off (
  id       bigint generated always as identity primary key,
  staff_id bigint not null references staff(id) on delete cascade,
  period   tstzrange not null,
  reason   text
);

create table appointments (
  id              bigint generated always as identity primary key,
  appt_kind       text not null references appointment_types(kind),
  event_id        bigint references events(id),
  customer_id     bigint references customers(id),
  staff_id        bigint references staff(id),
  room_id         bigint references rooms(id),
  starts_at       timestamptz not null,
  minutes         int not null check (minutes > 0),
  busy            tstzrange not null,               -- starts_at to the end plus buffer; set by trigger
  party_size      int not null default 1 check (party_size >= 1),
  appt_status     text not null default 'booked' check (appt_status in ('held', 'booked', 'checked_in', 'done', 'cancelled', 'no_show', 'expired')),
  hold_expires_at timestamptz,                      -- a 'held' slot (e.g. for unbooked groomsmen) frees up after this
  walk_in         boolean not null default false,
  walk_in_reason  text,
  booked_via      text not null default 'web' check (booked_via in ('web', 'staff', 'phone', 'walk_in', 'bridallive')),
  source          text not null default 'local' check (source in ('local', 'bridallive')),
  guest_name      text,
  guest_phone     text,
  notes           text,
  prep_notes      text,
  outcome_note    text,
  reminded_at     timestamptz,
  checked_in_at   timestamptz,
  cancelled_at    timestamptz,
  cancel_reason   text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint appointments_staff_no_overlap exclude using gist (staff_id with =, busy with &&)
    where (appt_status in ('held', 'booked', 'checked_in') and staff_id is not null),
  constraint appointments_room_no_overlap exclude using gist (room_id with =, busy with &&)
    where (appt_status in ('held', 'booked', 'checked_in') and room_id is not null)
);
create index appointments_starts_idx on appointments (starts_at);
create index appointments_event_idx on appointments (event_id);

create table appointment_attendees (
  appointment_id  bigint not null references appointments(id) on delete cascade,
  party_member_id bigint not null references party_members(id) on delete cascade,
  primary key (appointment_id, party_member_id)
);

create or replace function appointments_set_busy() returns trigger language plpgsql as $$
declare v_buf int;
begin
  select buffer_minutes into v_buf from appointment_types where kind = new.appt_kind;
  new.busy := tstzrange(new.starts_at, new.starts_at + make_interval(mins => new.minutes + coalesce(v_buf, 0)), '[)');
  new.updated_at := now();
  return new;
end $$;
create trigger appointments_busy before insert or update of starts_at, minutes, appt_kind on appointments
  for each row execute function appointments_set_busy();
create trigger appointments_touch before update on appointments for each row execute function touch_updated_at();

alter table messages add constraint messages_appointment_fk foreign key (appointment_id) references appointments(id);

-- Length of a visit for a party of p_party people.
create or replace function appt_minutes(p_kind text, p_party int) returns int language sql stable as $$
  select t.minutes + t.per_person_minutes * greatest(coalesce(p_party, 1) - 1, 0)
  from appointment_types t where t.kind = p_kind
$$;

-- Lapsed holds stop blocking the calendar.
create or replace function release_expired_holds() returns int language sql as $$
  with r as (update appointments set appt_status = 'expired'
             where appt_status = 'held' and hold_expires_at < now() returning 1)
  select count(*)::int from r
$$;

-- Every bookable start time for a kind of visit between two dates, one row per time, with the
-- staff member and room it would get and how many staff could take it. p_step is the spacing of
-- start times in minutes. Pass p_staff_id to ask for one person.
create or replace function available_slots(
  p_kind text, p_from date, p_to date, p_party int default 1, p_step int default 15, p_staff_id bigint default null)
returns table (starts_at timestamptz, ends_at timestamptz, staff_id bigint, room_id bigint, options int)
language sql stable as $$
  with t as (select * from appointment_types where kind = p_kind and active),
  dur as (select appt_minutes(p_kind, p_party) as mins, (select buffer_minutes from t) as buf),
  days as (
    select d::date as d from generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') g(d)
    where not exists (select 1 from closed_days c where c.closed_on = d::date)),
  windows as (
    select dy.d, s.id as staff_id, greatest(h.opens, sh.starts) as w_start, least(h.closes, sh.ends) as w_end
    from days dy
    join shop_hours h on h.weekday = extract(dow from dy.d)::int
    join staff s on s.active and (p_staff_id is null or s.id = p_staff_id)
    join staff_skills k on k.staff_id = s.id and k.appt_kind = p_kind
    join staff_shifts sh on sh.staff_id = s.id and sh.weekday = h.weekday),
  cands as (
    select w.staff_id, (g.x at time zone shop_tz()) as st
    from windows w cross join dur
    cross join lateral generate_series(w.d + w.w_start, w.d + w.w_end - make_interval(mins => dur.mins), make_interval(mins => p_step)) g(x)
    where w.w_end > w.w_start),
  free as (
    select c.st, c.st + make_interval(mins => dur.mins) as en, c.staff_id,
           tstzrange(c.st, c.st + make_interval(mins => dur.mins + coalesce(dur.buf, 0)), '[)') as need
    from cands c cross join dur cross join t
    where p_party <= t.max_people
      and c.st >= now() + make_interval(hours => t.min_notice_hours)
      and c.st <= now() + make_interval(days => t.max_days_ahead)
      and not exists (
        select 1 from appointments a
        where a.staff_id = c.staff_id and a.appt_status in ('held', 'booked', 'checked_in')
          and not (a.appt_status = 'held' and a.hold_expires_at < now())
          and a.busy && tstzrange(c.st, c.st + make_interval(mins => dur.mins + coalesce(dur.buf, 0)), '[)'))
      and not exists (
        select 1 from staff_time_off o
        where o.staff_id = c.staff_id
          and o.period && tstzrange(c.st, c.st + make_interval(mins => dur.mins), '[)'))),
  roomed as (
    select f.*, (
      select r.id from rooms r
      where t.room_kind is not null and r.active and r.room_kind = t.room_kind
        and not exists (
          select 1 from appointments a
          where a.room_id = r.id and a.appt_status in ('held', 'booked', 'checked_in')
            and not (a.appt_status = 'held' and a.hold_expires_at < now())
            and a.busy && f.need)
      order by r.id limit 1) as room_id,
      (select count(*) from appointments a2 where a2.staff_id = f.staff_id
         and a2.appt_status in ('booked', 'checked_in') and a2.busy && tstzrange(date_trunc('day', f.st), date_trunc('day', f.st) + interval '1 day')) as load
    from free f cross join t),
  ok as (select r.* from roomed r cross join t where t.room_kind is null or r.room_id is not null)
  select distinct on (ok.st) ok.st, ok.en, ok.staff_id, ok.room_id, (count(*) over (partition by ok.st))::int
  from ok
  order by ok.st, ok.load, ok.staff_id
$$;

-- Days in a range with at least one open slot, and how many: for a month calendar.
create or replace function available_days(p_kind text, p_from date, p_to date, p_party int default 1)
returns table (day date, slots int) language sql stable as $$
  select (s.starts_at at time zone shop_tz())::date, count(*)::int
  from available_slots(p_kind, p_from, p_to, p_party, 30) s
  group by 1 order by 1
$$;

-- Find a customer by email, then phone; create them if new. Fills in blanks, never overwrites.
create or replace function upsert_customer(c jsonb) returns bigint language plpgsql as $$
declare v_id bigint; v_email text := nullif(lower(trim(c->>'email')), ''); v_phone text := nullif(trim(c->>'phone'), '');
begin
  if v_email is not null then select id into v_id from customers where lower(email) = v_email; end if;
  if v_id is null and v_phone is not null then select id into v_id from customers where phone = v_phone order by id limit 1; end if;
  if v_id is null then
    insert into customers (first_name, last_name, email, phone, contact_pref)
    values (coalesce(nullif(trim(c->>'first_name'), ''), 'Guest'), coalesce(trim(c->>'last_name'), ''), v_email, v_phone,
            coalesce(nullif(c->>'contact_pref', ''), 'text'))
    returning id into v_id;
  else
    update customers set email = coalesce(email, v_email), phone = coalesce(phone, v_phone) where id = v_id;
  end if;
  return v_id;
end $$;

create or replace function appointment_json(p_id bigint) returns jsonb language sql stable as $$
  select jsonb_build_object(
    'id', a.id, 'kind', a.appt_kind, 'label', t.label, 'status', a.appt_status,
    'starts_at', a.starts_at, 'ends_at', a.starts_at + make_interval(mins => a.minutes), 'minutes', a.minutes,
    'party_size', a.party_size, 'event_id', a.event_id, 'customer_id', a.customer_id,
    'staff', case when s.id is null then null else jsonb_build_object('id', s.id, 'name', s.name) end,
    'room', case when r.id is null then null else jsonb_build_object('id', r.id, 'name', r.name) end,
    'attendees', coalesce((select jsonb_agg(aa.party_member_id) from appointment_attendees aa where aa.appointment_id = a.id), '[]'::jsonb),
    'source', a.source, 'booked_via', a.booked_via)
  from appointments a join appointment_types t on t.kind = a.appt_kind
  left join staff s on s.id = a.staff_id left join rooms r on r.id = a.room_id
  where a.id = p_id
$$;

-- Books a visit. p is JSON:
--   kind, starts_at (ISO time), party_size, customer_id or customer {first_name, last_name, email, phone},
--   event_id, attendee_member_ids [..], staff_id (optional), status ('booked' or 'held'), hold_minutes,
--   via ('web', 'staff', 'phone', 'walk_in'), notes
-- Picks the staff member and room, writes the booking and queues the BridalLive push and the
-- confirmation text in the same transaction. Raises 'slot_taken' when the time is gone.
create or replace function book_appointment(p jsonb) returns jsonb language plpgsql as $$
declare
  v_kind   text := p->>'kind';
  v_start  timestamptz := (p->>'starts_at')::timestamptz;
  v_party  int := greatest(coalesce((p->>'party_size')::int, 1), 1);
  v_status text := coalesce(nullif(p->>'status', ''), 'booked');
  v_t      appointment_types;
  v_cust   bigint := (p->>'customer_id')::bigint;
  v_slot   record;
  v_id     bigint;
  v_tries  int := 0;
  v_day    date;
begin
  select * into v_t from appointment_types where kind = v_kind and active;
  if not found then raise exception 'unknown_kind' using hint = 'No such kind of visit: ' || coalesce(v_kind, '(none)'); end if;
  if v_start is null then raise exception 'missing_time'; end if;
  if v_party > v_t.max_people then raise exception 'too_many_people' using hint = 'At most ' || v_t.max_people || ' people for ' || v_t.label; end if;
  if v_status not in ('booked', 'held') then raise exception 'bad_status'; end if;
  perform release_expired_holds();

  if v_cust is null and p ? 'customer' then v_cust := upsert_customer(p->'customer'); end if;
  v_day := (v_start at time zone shop_tz())::date;

  loop
    select * into v_slot from available_slots(v_kind, v_day, v_day, v_party, 5, (p->>'staff_id')::bigint) s
    where s.starts_at = v_start;
    if not found then raise exception 'slot_taken' using hint = 'That time isn''t open any more. Please pick another.'; end if;
    begin
      insert into appointments (appt_kind, event_id, customer_id, staff_id, room_id, starts_at, minutes, party_size,
                                appt_status, hold_expires_at, booked_via, notes, guest_name, guest_phone)
      values (v_kind, (p->>'event_id')::bigint, v_cust, v_slot.staff_id, v_slot.room_id, v_start, appt_minutes(v_kind, v_party), v_party,
              v_status,
              case when v_status = 'held' then now() + make_interval(mins => coalesce((p->>'hold_minutes')::int, 2880)) end,
              coalesce(nullif(p->>'via', ''), 'web'), p->>'notes', p->>'guest_name', p->>'guest_phone')
      returning id into v_id;
      exit;
    exception when exclusion_violation then
      -- Someone took that staff member or room this instant: try the next one free at that time.
      v_tries := v_tries + 1;
      if v_tries >= 4 then raise exception 'slot_taken' using hint = 'That time was just booked. Please pick another.'; end if;
    end;
  end loop;

  if jsonb_typeof(p->'attendee_member_ids') = 'array' then
    insert into appointment_attendees (appointment_id, party_member_id)
    select v_id, x::bigint from jsonb_array_elements_text(p->'attendee_member_ids') x
    on conflict do nothing;
  end if;

  perform enqueue('appointment.created', jsonb_build_object('appointment_id', v_id), 'appointment.created:' || v_id);
  if v_status = 'booked' and v_cust is not null then
    perform enqueue('message.booking_confirm', jsonb_build_object('appointment_id', v_id), 'booking_confirm:' || v_id);
  end if;
  return appointment_json(v_id);
end $$;

-- Moves a booking to a new time, keeping it if the new time is taken (the whole change rolls back).
create or replace function reschedule_appointment(p_id bigint, p_starts_at timestamptz) returns jsonb language plpgsql as $$
declare v_a appointments; v_slot record; v_day date;
begin
  select * into v_a from appointments where id = p_id for update;
  if not found or v_a.appt_status not in ('booked', 'held') then raise exception 'not_movable'; end if;
  update appointments set appt_status = 'cancelled' where id = p_id;     -- free its own slot while we look
  v_day := (p_starts_at at time zone shop_tz())::date;
  select * into v_slot from available_slots(v_a.appt_kind, v_day, v_day, v_a.party_size, 5) s where s.starts_at = p_starts_at;
  if not found then raise exception 'slot_taken' using hint = 'That time isn''t open. The booking stays where it was.'; end if;
  update appointments set starts_at = p_starts_at, staff_id = v_slot.staff_id, room_id = v_slot.room_id,
         appt_status = v_a.appt_status, reminded_at = null where id = p_id;
  perform enqueue('appointment.updated', jsonb_build_object('appointment_id', p_id, 'at', now()));
  return appointment_json(p_id);
end $$;

create or replace function cancel_appointment(p_id bigint, p_reason text default null) returns jsonb language plpgsql as $$
begin
  update appointments set appt_status = 'cancelled', cancelled_at = now(), cancel_reason = p_reason
  where id = p_id and appt_status in ('held', 'booked', 'checked_in');
  if not found then raise exception 'not_cancellable'; end if;
  perform enqueue('appointment.cancelled', jsonb_build_object('appointment_id', p_id), 'appointment.cancelled:' || p_id);
  return appointment_json(p_id);
end $$;

-- Queues tomorrow's reminder texts (visits starting 20 to 28 hours from now). Safe to run often.
create or replace function queue_reminders() returns int language plpgsql as $$
declare n int;
begin
  with due as (
    update appointments set reminded_at = now()
    where appt_status = 'booked' and reminded_at is null and customer_id is not null
      and starts_at between now() + interval '20 hours' and now() + interval '28 hours'
    returning id)
  select count(*) into n from (select enqueue('message.booking_reminder', jsonb_build_object('appointment_id', id), 'reminder:' || id) from due) q;
  return n;
end $$;

do $$ declare t text; begin
  foreach t in array array['shop_settings','shop_hours','closed_days','rooms','appointment_types','staff_skills',
    'staff_shifts','staff_time_off','appointments','appointment_attendees'] loop
    execute format('alter table %I enable row level security', t);
  end loop;
end $$;
