-- Functions the server's sync worker calls. Keeping them in the database means the worker is
-- the same whether the database is Supabase (called over its API) or the local one.

create or replace function link_external(p_system text, p_entity text, p_local text, p_external text, p_data jsonb default null)
returns void language sql as $$
  insert into external_refs (system, entity, local_id, external_id, data, synced_at)
  values (p_system, p_entity, p_local, p_external, p_data, now())
  on conflict (system, entity, local_id) do update
    set external_id = excluded.external_id, data = coalesce(excluded.data, external_refs.data), synced_at = now();
$$;

create or replace function external_id_of(p_system text, p_entity text, p_local text) returns text language sql stable as $$
  select external_id from external_refs where system = p_system and entity = p_entity and local_id = p_local
$$;

create or replace function local_id_of(p_system text, p_entity text, p_external text) returns text language sql stable as $$
  select local_id from external_refs where system = p_system and entity = p_entity and external_id = p_external
$$;

-- Everything needed to send one booking to another system, with that system's ids filled in.
create or replace function appointment_for_push(p_id bigint, p_system text default 'bridallive') returns jsonb language sql stable as $$
  select appointment_json(a.id) || jsonb_build_object(
    'customer', case when c.id is null then null else jsonb_build_object(
      'id', c.id, 'first_name', c.first_name, 'last_name', c.last_name, 'email', c.email, 'phone', c.phone,
      'external_id', external_id_of(p_system, 'customer', c.id::text)) end,
    'guest_name', a.guest_name, 'guest_phone', a.guest_phone, 'notes', a.notes,
    'starts_local', to_char(a.starts_at at time zone shop_tz(), 'YYYY-MM-DD"T"HH24:MI:SS'),
    'external_id', external_id_of(p_system, 'appointment', a.id::text),
    'external_type_id', external_id_of(p_system, 'appointment_type', a.appt_kind),
    'external_staff_id', case when a.staff_id is null then null else external_id_of(p_system, 'staff', a.staff_id::text) end,
    'external_room_id', case when a.room_id is null then null else external_id_of(p_system, 'room', a.room_id::text) end,
    'event', case when e.id is null then null else jsonb_build_object('id', e.id, 'title', e.title, 'event_date', e.event_date) end)
  from appointments a
  left join customers c on c.id = a.customer_id
  left join events e on e.id = a.event_id
  where a.id = p_id
$$;

-- Brings in a booking made in BridalLive (at the counter, or on BridalLive's own booking page) so
-- it blocks the same time here. p: external_id, kind (ours) or external_type_id, starts_at,
-- minutes, external_staff_id, external_room_id, status, customer {first_name, last_name, email,
-- phone}, notes. If it clashes with a booking already here, it's kept without a staff member or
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
begin
  if v_local is not null and exists (select 1 from appointments where id = v_local and source = 'local') then
    return jsonb_build_object('id', v_local, 'action', 'ours');                 -- our own booking echoed back
  end if;
  if p ? 'customer' and jsonb_typeof(p->'customer') = 'object' then v_cust := upsert_customer(p->'customer'); end if;
  if not exists (select 1 from appointment_types where kind = v_kind) then v_kind := 'consult'; end if;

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

-- A booking message, ready to send: who to, which channel, and the text with its blanks filled in.
create or replace function render_booking_message(p_appointment_id bigint, p_template text) returns jsonb language sql stable as $$
  select jsonb_build_object(
    'template', m.template_key, 'subject', m.subject,
    'customer_id', c.id, 'phone', c.phone, 'email', c.email,
    'channel', case when c.contact_pref = 'email' or c.phone is null then 'email' else 'text' end,
    'body', replace(replace(replace(replace(replace(m.body,
      '{first}', c.first_name),
      '{what}', lower(t.label)),
      '{when}', to_char(a.starts_at at time zone shop_tz(), 'FMDay, FMMonth FMDD "at" FMHH12:MI AM')),
      '{staff}', coalesce(split_part(s.name, ' ', 1), 'our team')),
      '{address}', coalesce((select value from shop_settings where key = 'address'), '')))
  from appointments a
  join appointment_types t on t.kind = a.appt_kind
  join customers c on c.id = a.customer_id
  left join staff s on s.id = a.staff_id
  join message_templates m on m.template_key = p_template
  where a.id = p_appointment_id
$$;

create or replace function log_message(p jsonb) returns bigint language plpgsql as $$
declare v_id bigint;
begin
  insert into messages (appointment_id, template_key, channel, subject, body, automatic, sent_at)
  values ((p->>'appointment_id')::bigint, p->>'template', p->>'channel', p->>'subject', p->>'body', true,
          case when (p->>'sent')::boolean then now() end)
  returning id into v_id;
  if (p->>'customer_id') is not null then
    insert into message_recipients (message_id, customer_id, delivered_at, error)
    values (v_id, (p->>'customer_id')::bigint, case when (p->>'sent')::boolean then now() end, p->>'error');
  end if;
  return v_id;
end $$;

create or replace function start_sync_run(p_job text) returns bigint language sql as $$
  insert into sync_runs (job) values (p_job) returning id
$$;
create or replace function finish_sync_run(p_id bigint, p_ok boolean, p_summary jsonb) returns void language sql as $$
  update sync_runs set finished_at = now(), ok = p_ok, summary = p_summary where id = p_id
$$;

-- Our visit types, rooms and staff, for matching them to BridalLive's.
create or replace function sync_catalog() returns jsonb language sql stable as $$
  select jsonb_build_object(
    'types', (select coalesce(jsonb_agg(jsonb_build_object('kind', kind, 'label', label, 'minutes', minutes)), '[]') from appointment_types),
    'rooms', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'key', key, 'name', name)), '[]') from rooms),
    'staff', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'key', key, 'name', name)), '[]') from staff))
$$;

-- Bookable kinds of visit, for the website.
create or replace function bookable_types() returns jsonb language sql stable as $$
  select coalesce(jsonb_agg(jsonb_build_object('kind', kind, 'label', label, 'minutes', minutes,
    'per_person_minutes', per_person_minutes, 'max_people', max_people, 'deposit', deposit_amount) order by minutes, kind), '[]')
  from appointment_types where active and book_online
$$;

-- These are new since the lockdown migration: only the server may run them.
revoke execute on all functions in schema public from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke execute on all functions in schema public from anon, authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on all functions in schema public to service_role';
  end if;
end $$;
