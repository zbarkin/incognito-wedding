-- Crew names that scale to thousands of crews, can be custom, and are moderated.
--
--   * Names are unique within a prom (a school and its date), ignoring case.
--   * A generated name (from the server's word lists) is fine straight away. A custom name has
--     already passed the server's word filter, but waits for staff to approve it ('pending').
--     Until then the crew sees its own name, and public places (the Suit Up top 10) show
--     "Crew FLMN-9252" instead.
--   * Staff approve a custom name, or reject it, which gives the crew a generated name.

alter table prom_crews add column if not exists name_status text not null default 'ok'
  check (name_status in ('ok', 'pending', 'rejected'));
alter table prom_crews add column if not exists name_custom boolean not null default false;
alter table prom_crews add column if not exists name_reviewed_at timestamptz;
alter table prom_crews add column if not exists name_reviewed_by text;

-- The name to show in public: the crew's own once it's approved (or generated), otherwise its code.
create or replace function crew_public_name(c prom_crews) returns text language sql stable as $$
  select case when c.name_status = 'ok' then c.crew_name else 'Crew ' || c.crew_code end
$$;

create or replace function crew_name_taken(p_key text, p_name text, p_skip bigint default null) returns boolean language sql stable as $$
  select exists (select 1 from prom_crews where prom_key = p_key and lower(crew_name) = lower(trim(p_name)) and event_id is distinct from p_skip)
$$;

-- Starts a crew (as before), now refusing a name another crew at the same prom has, and
-- recording whether the name is custom (pending review) or generated.
create or replace function create_prom_crew(p jsonb) returns jsonb language plpgsql as $$
declare
  v_date   date := (p->>'prom_date')::date;
  v_key    text := prom_key(p->>'school', (p->>'prom_date')::date);
  v_name   text := coalesce(nullif(trim(p->>'crew_name'), ''), 'Prom crew');
  v_custom boolean := coalesce((p->>'custom')::boolean, false);
  v_cust   bigint;
  v_ev     bigint;
  v_lead   bigint;
  v_have   jsonb;
  v_r      text;
begin
  if coalesce(trim(p->>'school'), '') = '' or v_date is null then raise exception 'missing_prom' using hint = 'Add your school and the prom date.'; end if;
  if coalesce(trim(p->'leader'->>'first_name'), '') = '' or coalesce(p->'leader'->>'phone', p->'leader'->>'email', '') = '' then
    raise exception 'missing_leader' using hint = 'Add your first name and mobile.';
  end if;
  v_cust := upsert_customer(p->'leader');
  perform pg_advisory_xact_lock(hashtext('prom_rider'), v_cust::int);
  perform pg_advisory_xact_lock(hashtext('prom_name'), hashtext(v_key));
  v_have := crew_of(v_cust, v_key);
  if v_have is not null then
    raise exception 'already_in_crew' using hint = 'You’re already riding with ' || (v_have->>'crew') || ' for this prom. Leave that crew first to start your own.';
  end if;
  if crew_name_taken(v_key, v_name) then
    raise exception 'name_taken' using hint = v_name || ' is already taken at this prom. Shuffle for a new one, or try another name.';
  end if;

  insert into events (event_kind, title, event_date, venue) values ('prom', v_name, v_date, nullif(trim(p->>'venue'), '')) returning id into v_ev;
  insert into prom_crews (event_id, school, crew_name, date_dress_color, prom_key, crew_code, logo, venue, name_custom, name_status)
  values (v_ev, trim(p->>'school'), v_name, p->>'dress', v_key, new_crew_code(v_name), nullif(p->>'logo', ''), nullif(trim(p->>'venue'), ''),
          v_custom, case when v_custom then 'pending' else 'ok' end);
  insert into party_members (event_id, customer_id, display_name, party_role, invite_code, member_status, joined_at)
  values (v_ev, v_cust, trim(p->'leader'->>'first_name'), 'Driver', new_invite_code(), 'joined', now()) returning id into v_lead;
  insert into prom_riders (member_id, event_id, prom_key, customer_id) values (v_lead, v_ev, v_key, v_cust);

  if jsonb_typeof(p->'riders') = 'array' then
    for v_r in select trim(x) from jsonb_array_elements_text(p->'riders') x where trim(x) <> '' loop
      insert into party_members (event_id, display_name, party_role, invite_code, member_status, invited_at)
      values (v_ev, left(v_r, 40), 'Rider', new_invite_code(), 'invited', now());
    end loop;
  end if;
  return crew_json(v_ev) || jsonb_build_object('name_status', case when v_custom then 'pending' else 'ok' end);
end $$;

-- The driver renames the crew (with their own invite code). The server says whether it's custom.
create or replace function rename_crew(p_code text, p_name text, p_custom boolean) returns jsonb language plpgsql as $$
declare v_m party_members; v_key text;
begin
  select * into v_m from party_members where invite_code = p_code and party_role = 'Driver' and member_status <> 'dropped';
  if not found then raise exception 'not_driver' using hint = 'Only your crew’s driver can rename it.'; end if;
  select prom_key into v_key from prom_crews where event_id = v_m.event_id;
  perform pg_advisory_xact_lock(hashtext('prom_name'), hashtext(v_key));
  if crew_name_taken(v_key, p_name, v_m.event_id) then
    raise exception 'name_taken' using hint = trim(p_name) || ' is already taken at this prom. Try another name.';
  end if;
  update prom_crews set crew_name = trim(p_name), name_custom = p_custom, name_status = case when p_custom then 'pending' else 'ok' end,
         name_reviewed_at = null, name_reviewed_by = null
  where event_id = v_m.event_id;
  update events set title = trim(p_name) where id = v_m.event_id;
  return crew_json(v_m.event_id) || jsonb_build_object('name_status', case when p_custom then 'pending' else 'ok' end);
end $$;

-- Staff: custom names waiting for review (or every custom name).
create or replace function crew_name_queue(p_status text default 'pending') returns jsonb language sql stable as $$
  select coalesce(jsonb_agg(jsonb_build_object('event_id', c.event_id, 'crew', c.crew_name, 'code', c.crew_code, 'school', c.school,
           'prom_date', e.event_date, 'status', c.name_status, 'custom', c.name_custom, 'created_at', e.created_at,
           'driver', (select m.display_name from party_members m where m.event_id = c.event_id and m.party_role = 'Driver' limit 1),
           'size', (select count(*) from party_members m where m.event_id = c.event_id and m.member_status <> 'dropped'),
           'reviewed_by', c.name_reviewed_by, 'reviewed_at', c.name_reviewed_at)
         order by e.created_at), '[]')
  from prom_crews c join events e on e.id = c.event_id
  where c.name_custom and (p_status is null or c.name_status = p_status)
$$;

-- Staff approve a custom name, or reject it and give the crew a replacement (a generated name the server picked).
create or replace function review_crew_name(p_event bigint, p_status text, p_replacement text default null, p_by text default null) returns jsonb language plpgsql as $$
declare v_key text;
begin
  if p_status not in ('ok', 'rejected') then raise exception 'bad_status'; end if;
  select prom_key into v_key from prom_crews where event_id = p_event;
  if not found then raise exception 'not_found'; end if;
  if p_status = 'ok' then
    update prom_crews set name_status = 'ok', name_reviewed_at = now(), name_reviewed_by = left(p_by, 80) where event_id = p_event;
  else
    if coalesce(trim(p_replacement), '') = '' then raise exception 'missing_replacement'; end if;
    if crew_name_taken(v_key, p_replacement, p_event) then raise exception 'name_taken'; end if;
    update prom_crews set crew_name = trim(p_replacement), name_custom = false, name_status = 'ok',
           name_reviewed_at = now(), name_reviewed_by = left(p_by, 80) where event_id = p_event;
    update events set title = trim(p_replacement) where id = p_event;
  end if;
  return jsonb_build_object('event_id', p_event, 'crew', (select crew_name from prom_crews where event_id = p_event), 'status', 'ok');
end $$;

-- Names already used at a prom (so the generator can skip them).
create or replace function crew_names_at(p_school text, p_date date) returns jsonb language sql stable as $$
  select coalesce(jsonb_agg(lower(crew_name)), '[]') from prom_crews where prom_key = prom_key(p_school, p_date)
$$;

-- Public crew names: the top 10 shows a pending custom name as "Crew CODE".
create or replace function suit_up_top(p_limit int default 10) returns jsonb language sql stable as $$
  select coalesce(jsonb_agg(jsonb_build_object('rank', b.rank, 'name', m.display_name, 'crew', crew_public_name(c), 'score', b.score,
           'bonus', coalesce((mission_rules()->'top10'->>(b.rank - 1))::int, 0)) order by b.rank), '[]')
  from suit_up_board(p_limit) b
  join party_members m on m.id = b.member_id
  join prom_crews c on c.event_id = b.event_id
$$;

-- The crew preview shows the crew its name's status too.
create or replace function crew_preview(p_crew_code text) returns jsonb language sql stable as $$
  select jsonb_build_object('crew', c.crew_name, 'code', c.crew_code, 'logo', c.logo, 'venue', c.venue, 'school', c.school,
           'prom_date', e.event_date, 'name_status', c.name_status,
           'driver', (select m.display_name from party_members m where m.event_id = e.id and m.party_role = 'Driver' limit 1),
           'size', (select count(*) from party_members m where m.event_id = e.id and m.member_status <> 'dropped'),
           'riding', (select count(*) from prom_riders r where r.event_id = e.id),
           'riders', (select coalesce(jsonb_agg(m.display_name order by m.id), '[]') from party_members m
                      where m.event_id = e.id and m.customer_id is not null and m.member_status <> 'dropped'))
  from prom_crews c join events e on e.id = c.event_id
  where c.crew_code = upper(trim(p_crew_code))
$$;

revoke execute on function crew_public_name(prom_crews), crew_name_taken(text, text, bigint), rename_crew(text, text, boolean),
  crew_name_queue(text), review_crew_name(bigint, text, text, text), crew_names_at(text, date) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke execute on function crew_public_name(prom_crews), crew_name_taken(text, text, bigint), rename_crew(text, text, boolean), crew_name_queue(text), review_crew_name(bigint, text, text, text), crew_names_at(text, date) from anon, authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function crew_public_name(prom_crews), crew_name_taken(text, text, bigint), rename_crew(text, text, boolean), crew_name_queue(text), review_crew_name(bigint, text, text, text), crew_names_at(text, date) to service_role';
  end if;
end $$;
