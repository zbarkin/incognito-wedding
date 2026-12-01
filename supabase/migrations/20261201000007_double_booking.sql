-- Closes the ways a double booking could still get through. The exclusion constraints in the
-- scheduling migration already refuse one staff member or one room in two bookings at once.
-- This adds:
--   * the same request sent twice (a double click on Confirm, a phone retrying on bad signal)
--     gives back the first booking instead of making a second one
--   * one customer can't hold two visits that overlap, and nobody in a wedding party can be
--     booked into two overlapping visits
--   * a BridalLive counter booking with no staff member on it is given a free one, so it blocks
--     a real person's time here. Before, it blocked nothing and the website could book over it.
--     If nobody is free, it's flagged for the shop like any other clash.
--   * moving a booking onto a time someone grabbed that instant answers "slot_taken" cleanly

create or replace function book_appointment(p jsonb) returns jsonb language plpgsql as $$
declare
  v_kind    text := p->>'kind';
  v_start   timestamptz := (p->>'starts_at')::timestamptz;
  v_party   int := greatest(coalesce((p->>'party_size')::int, 1), 1);
  v_status  text := coalesce(nullif(p->>'status', ''), 'booked');
  v_t       appointment_types;
  v_cust    bigint := (p->>'customer_id')::bigint;
  v_slot    record;
  v_id      bigint;
  v_tries   int := 0;
  v_day     date;
  v_span    tstzrange;
  v_members bigint[];
begin
  select * into v_t from appointment_types where kind = v_kind and active;
  if not found then raise exception 'unknown_kind' using hint = 'No such kind of visit: ' || coalesce(v_kind, '(none)'); end if;
  if v_start is null then raise exception 'missing_time'; end if;
  if v_party > v_t.max_people then raise exception 'too_many_people' using hint = 'At most ' || v_t.max_people || ' people for ' || v_t.label; end if;
  if v_status not in ('booked', 'held') then raise exception 'bad_status'; end if;
  perform release_expired_holds();

  if v_cust is null and p ? 'customer' then v_cust := upsert_customer(p->'customer'); end if;
  v_day := (v_start at time zone shop_tz())::date;
  v_span := tstzrange(v_start, v_start + make_interval(mins => appt_minutes(v_kind, v_party)), '[)');
  if jsonb_typeof(p->'attendee_member_ids') = 'array' then
    select array_agg(distinct x::bigint) into v_members from jsonb_array_elements_text(p->'attendee_member_ids') x;
  end if;

  if v_cust is not null then
    -- One booking at a time per customer, so two copies of the same request can't both get in.
    perform pg_advisory_xact_lock(hashtext('book_appointment'), v_cust::int);
    -- The same visit asked for again: hand back the one already made.
    select id into v_id from appointments
    where customer_id = v_cust and appt_kind = v_kind and starts_at = v_start and appt_status in ('booked', 'checked_in')
    order by id limit 1;
    if found then return appointment_json(v_id); end if;
    if exists (select 1 from appointments a where a.customer_id = v_cust
                 and a.appt_status in ('booked', 'checked_in')
                 and tstzrange(a.starts_at, a.starts_at + make_interval(mins => a.minutes), '[)') && v_span) then
      raise exception 'already_booked' using hint = 'You already have a visit booked at that time. Pick another time, or call the shop to change it.';
    end if;
  end if;

  if v_members is not null and exists (
       select 1 from appointment_attendees aa join appointments a on a.id = aa.appointment_id
       where aa.party_member_id = any(v_members) and a.appt_status in ('booked', 'checked_in')
         and tstzrange(a.starts_at, a.starts_at + make_interval(mins => a.minutes), '[)') && v_span) then
    raise exception 'already_booked' using hint = 'Someone in the party is already booked at that time. Pick another time.';
  end if;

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

  if v_members is not null then
    insert into appointment_attendees (appointment_id, party_member_id)
    select v_id, m from unnest(v_members) m
    on conflict do nothing;
  end if;

  perform enqueue('appointment.created', jsonb_build_object('appointment_id', v_id), 'appointment.created:' || v_id);
  if v_status = 'booked' and v_cust is not null then
    perform enqueue('message.booking_confirm', jsonb_build_object('appointment_id', v_id), 'booking_confirm:' || v_id);
  end if;
  return appointment_json(v_id);
end $$;

-- Moves a booking to a new time, keeping it where it was if the new time is taken.
create or replace function reschedule_appointment(p_id bigint, p_starts_at timestamptz) returns jsonb language plpgsql as $$
declare v_a appointments; v_slot record; v_day date;
begin
  select * into v_a from appointments where id = p_id for update;
  if not found or v_a.appt_status not in ('booked', 'held') then raise exception 'not_movable'; end if;
  update appointments set appt_status = 'cancelled' where id = p_id;     -- free its own slot while we look
  v_day := (p_starts_at at time zone shop_tz())::date;
  select * into v_slot from available_slots(v_a.appt_kind, v_day, v_day, v_a.party_size, 5) s where s.starts_at = p_starts_at;
  if not found then raise exception 'slot_taken' using hint = 'That time isn''t open. The booking stays where it was.'; end if;
  begin
    update appointments set starts_at = p_starts_at, staff_id = v_slot.staff_id, room_id = v_slot.room_id,
           appt_status = v_a.appt_status, reminded_at = null where id = p_id;
  exception when exclusion_violation then
    raise exception 'slot_taken' using hint = 'That time was just booked. The booking stays where it was.';
  end;
  perform enqueue('appointment.updated', jsonb_build_object('appointment_id', p_id, 'at', now()));
  return appointment_json(p_id);
end $$;

-- The staff member to give a BridalLive booking that arrived without one: someone free for the
-- whole visit, preferring staff trained for that kind of visit and on shift then. Null if
-- everyone is busy. p_skip is the booking itself, when it's already here.
create or replace function free_staff_for(p_kind text, p_span tstzrange, p_skip bigint default null) returns bigint
language sql stable as $$
  select s.id from staff s
  where s.active
    and not exists (select 1 from appointments a
                    where a.staff_id = s.id and a.id is distinct from p_skip
                      and a.appt_status in ('held', 'booked', 'checked_in')
                      and not (a.appt_status = 'held' and a.hold_expires_at < now())
                      and a.busy && p_span)
  order by
    exists (select 1 from staff_skills k where k.staff_id = s.id and k.appt_kind = p_kind) desc,
    exists (select 1 from staff_shifts sh
            where sh.staff_id = s.id and sh.weekday = extract(dow from lower(p_span) at time zone shop_tz())::int
              and sh.starts <= (lower(p_span) at time zone shop_tz())::time
              and sh.ends >= (upper(p_span) at time zone shop_tz())::time) desc,
    s.id
  limit 1
$$;

-- The same for a room, for kinds of visit that need one.
create or replace function free_room_for(p_kind text, p_span tstzrange, p_skip bigint default null) returns bigint
language sql stable as $$
  select r.id from rooms r join appointment_types t on t.kind = p_kind and t.room_kind = r.room_kind
  where r.active
    and not exists (select 1 from appointments a
                    where a.room_id = r.id and a.id is distinct from p_skip
                      and a.appt_status in ('held', 'booked', 'checked_in')
                      and not (a.appt_status = 'held' and a.hold_expires_at < now())
                      and a.busy && p_span)
  order by r.id
  limit 1
$$;

-- Brings in a booking made in BridalLive (at the counter, or on BridalLive's own booking page) so
-- it blocks the same time here. p: external_id, kind (ours) or external_type_id, starts_at,
-- minutes, external_staff_id, external_room_id, status, customer {first_name, last_name, email,
-- phone}, notes. A booking with no staff member (or room) on it is given a free one. If it
-- clashes with a booking already here, or nobody is free, it's kept without a staff member or
-- room and a task is raised for the shop to sort out, rather than being dropped.
create or replace function import_external_appointment(p jsonb, p_system text default 'bridallive') returns jsonb language plpgsql as $$
declare
  v_local  bigint := local_id_of(p_system, 'appointment', p->>'external_id')::bigint;
  v_kind   text := coalesce(p->>'kind', local_id_of(p_system, 'appointment_type', p->>'external_type_id'), 'consult');
  v_staff  bigint := local_id_of(p_system, 'staff', p->>'external_staff_id')::bigint;
  v_room   bigint := local_id_of(p_system, 'room', p->>'external_room_id')::bigint;
  v_status text := case lower(coalesce(p->>'status', 'booked'))
                     when 'cancelled' then 'cancelled' when 'canceled' then 'cancelled'
                     when 'checked_in' then 'checked_in' when 'completed' then 'done' when 'no_show' then 'no_show'
                     else 'booked' end;
  v_cust   bigint;
  v_clash  boolean := false;
  v_start  timestamptz := coalesce((p->>'starts_at')::timestamptz, ((p->>'starts_local')::timestamp at time zone shop_tz()));
  v_mins   int := greatest(coalesce((p->>'minutes')::int, 30), 5);
  v_buf    int;
  v_span   tstzrange;
  v_needs_room boolean;
begin
  if v_local is not null and exists (select 1 from appointments where id = v_local and source = 'local') then
    return jsonb_build_object('id', v_local, 'action', 'ours');                 -- our own booking echoed back
  end if;
  if p ? 'customer' and jsonb_typeof(p->'customer') = 'object' then v_cust := upsert_customer(p->'customer'); end if;
  if not exists (select 1 from appointment_types where kind = v_kind) then v_kind := 'consult'; end if;

  -- Give a live booking that came without a staff member (or room) a free one, so it blocks real time here.
  if v_status in ('booked', 'checked_in') then
    select buffer_minutes, room_kind is not null into v_buf, v_needs_room from appointment_types where kind = v_kind;
    v_span := tstzrange(v_start, v_start + make_interval(mins => v_mins + coalesce(v_buf, 0)), '[)');
    if v_staff is null then
      v_staff := free_staff_for(v_kind, v_span, v_local);
      if v_staff is null then v_clash := true; end if;                          -- everyone is busy then
    end if;
    if v_room is null and v_needs_room then v_room := free_room_for(v_kind, v_span, v_local); end if;
  end if;

  if not v_clash then
    begin
      if v_local is null then
        insert into appointments (appt_kind, customer_id, staff_id, room_id, starts_at, minutes, appt_status, booked_via, source, notes)
        values (v_kind, v_cust, v_staff, v_room, v_start, v_mins, v_status, 'bridallive', 'bridallive', p->>'notes')
        returning id into v_local;
        perform link_external(p_system, 'appointment', v_local::text, p->>'external_id', p);
      else
        update appointments set appt_kind = v_kind, customer_id = coalesce(v_cust, customer_id), staff_id = v_staff, room_id = v_room,
               starts_at = v_start, minutes = v_mins, appt_status = v_status, notes = coalesce(p->>'notes', notes)
        where id = v_local;
      end if;
    exception when exclusion_violation then
      v_clash := true;
    end;
  end if;

  if v_clash then
    if v_local is null then
      insert into appointments (appt_kind, customer_id, starts_at, minutes, appt_status, booked_via, source, notes)
      values (v_kind, v_cust, v_start, v_mins, v_status, 'bridallive', 'bridallive', p->>'notes')
      returning id into v_local;
      perform link_external(p_system, 'appointment', v_local::text, p->>'external_id', p);
    else
      update appointments set staff_id = null, room_id = null, starts_at = v_start, minutes = v_mins, appt_status = v_status where id = v_local;
    end if;
    insert into tasks (title, detail, due_on)
    select 'Double booking to sort out',
           'A ' || t.label || ' booked in BridalLive at ' || to_char(v_start at time zone shop_tz(), 'Dy Mon DD, HH12:MI AM')
             || ' overlaps a booking here. It''s on the calendar without a staff member or room.',
           (v_start at time zone shop_tz())::date
    from appointment_types t where t.kind = v_kind
      and not exists (select 1 from tasks where title = 'Double booking to sort out' and detail like '%' || to_char(v_start at time zone shop_tz(), 'Dy Mon DD, HH12:MI AM') || '%' and done_at is null);
  end if;
  return jsonb_build_object('id', v_local, 'action', case when v_clash then 'clash' else 'imported' end);
end $$;

-- The two new functions: only the server may run them. (The replaced ones keep their grants.)
revoke execute on function free_staff_for(text, tstzrange, bigint), free_room_for(text, tstzrange, bigint) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke execute on function free_staff_for(text, tstzrange, bigint), free_room_for(text, tstzrange, bigint) from anon, authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function free_staff_for(text, tstzrange, bigint), free_room_for(text, tstzrange, bigint) to service_role';
  end if;
end $$;
