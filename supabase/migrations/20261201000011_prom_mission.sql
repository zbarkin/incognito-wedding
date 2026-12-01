-- Prom crews, part three: one mission. Every step the crew completes earns points, and the points
-- set the crew's ride and its discount, shared by everyone in the car.
--
-- Points are worked out from what the shop's records show (riders who really joined, bookings
-- that exist, measurements taken, Suit Up scores sent), never from what the page claims, so they
-- can't be typed in. They're recalculated every time: if a rider leaves, their points go with them.
--
-- DRAFT values (the shop sets the real ones): see mission_rules() below.
--
-- Suit Up's top 10 is one leaderboard across every crew and order, each player's best score. The
-- crew of each top-10 player earns a bonus by rank.

alter table prom_crews add column if not exists look jsonb;          -- the crew's chosen look (tux, colours)
alter table prom_crews add column if not exists look_at timestamptz;

create table suit_up_scores (
  id          bigint generated always as identity primary key,
  member_id   bigint not null references party_members(id) on delete cascade,
  event_id    bigint not null references events(id) on delete cascade,
  customer_id bigint not null references customers(id),
  score       int not null check (score between 0 and 100000),
  played_at   timestamptz not null default now()
);
create index suit_up_scores_best_idx on suit_up_scores (customer_id, score desc);
alter table suit_up_scores enable row level security;

-- The point values and ride thresholds in one place.
create or replace function mission_rules() returns jsonb language sql immutable as $$
  select jsonb_build_object(
    'start', 100, 'per_rider', 50, 'look', 100, 'booked', 150, 'per_measured', 25, 'per_player', 25,
    'top10', jsonb_build_array(300, 250, 200, 150, 150, 100, 100, 100, 100, 100),   -- 1st to 10th
    'tiers', jsonb_build_array(
      jsonb_build_object('name', 'The Bug', 'min', 0, 'off', 0),
      jsonb_build_object('name', 'Roadster', 'min', 200, 'off', 5),
      jsonb_build_object('name', 'Luxury SUV', 'min', 400, 'off', 10),
      jsonb_build_object('name', 'Limo', 'min', 600, 'off', 15),
      jsonb_build_object('name', 'Stretch Limo', 'min', 850, 'off', 20),
      jsonb_build_object('name', 'Party Bus', 'min', 1100, 'off', 25)))
$$;

-- Suit Up's leaderboard: each player's best score, across all crews. Ties go to whoever got there first.
create or replace function suit_up_board(p_limit int default 10) returns table (rank int, customer_id bigint, member_id bigint, event_id bigint, score int)
language sql stable as $$
  with best as (
    select distinct on (s.customer_id) s.customer_id, s.member_id, s.event_id, s.score, s.played_at
    from suit_up_scores s
    join prom_riders r on r.member_id = s.member_id                 -- still riding in that crew
    order by s.customer_id, s.score desc, s.played_at
  )
  select (row_number() over (order by score desc, played_at))::int, customer_id, member_id, event_id, score
  from best order by score desc, played_at limit greatest(1, least(p_limit, 50))
$$;

-- The public top 10: first names and crews only.
create or replace function suit_up_top(p_limit int default 10) returns jsonb language sql stable as $$
  select coalesce(jsonb_agg(jsonb_build_object('rank', b.rank, 'name', m.display_name, 'crew', c.crew_name, 'score', b.score,
           'bonus', coalesce((mission_rules()->'top10'->>(b.rank - 1))::int, 0)) order by b.rank), '[]')
  from suit_up_board(p_limit) b
  join party_members m on m.id = b.member_id
  join prom_crews c on c.event_id = b.event_id
$$;

-- A crew's mission: each step, what it's worth, how much is done, the total, the ride and the discount.
create or replace function crew_mission(p_event bigint) returns jsonb language plpgsql stable as $$
declare
  R         jsonb := mission_rules();
  v_riders  int;
  v_look    boolean;
  v_booked  boolean;
  v_meas    int;
  v_play    int;
  v_top     jsonb;
  v_topPts  int;
  v_total   int;
  v_tier    jsonb;
  v_next    jsonb;
  t         jsonb;
begin
  if not exists (select 1 from prom_crews where event_id = p_event) then return null; end if;
  select greatest(count(*) - 1, 0) into v_riders from prom_riders where event_id = p_event;            -- not counting the driver
  select look is not null into v_look from prom_crews where event_id = p_event;
  select exists (select 1 from appointments a where a.event_id = p_event and a.appt_status in ('booked', 'checked_in', 'done')) into v_booked;
  select count(distinct r.customer_id) into v_meas from prom_riders r join measurements m on m.customer_id = r.customer_id where r.event_id = p_event;
  select count(distinct s.customer_id) into v_play from suit_up_scores s join prom_riders r on r.member_id = s.member_id where r.event_id = p_event;
  select coalesce(jsonb_agg(jsonb_build_object('rank', b.rank, 'name', m.display_name, 'bonus', coalesce((R->'top10'->>(b.rank - 1))::int, 0)) order by b.rank), '[]'),
         coalesce(sum(coalesce((R->'top10'->>(b.rank - 1))::int, 0)), 0)
    into v_top, v_topPts
  from suit_up_board(10) b join party_members m on m.id = b.member_id where b.event_id = p_event;

  v_total := (R->>'start')::int + v_riders * (R->>'per_rider')::int + (case when v_look then (R->>'look')::int else 0 end)
           + (case when v_booked then (R->>'booked')::int else 0 end) + v_meas * (R->>'per_measured')::int
           + v_play * (R->>'per_player')::int + v_topPts;
  for t in select * from jsonb_array_elements(R->'tiers') loop
    if v_total >= (t->>'min')::int then v_tier := t; elsif v_next is null then v_next := t; end if;
  end loop;
  return jsonb_build_object(
    'points', v_total, 'tier', v_tier, 'next', v_next,
    'steps', jsonb_build_array(
      jsonb_build_object('id', 'start', 'label', 'Crew started', 'done', true, 'points', (R->>'start')::int),
      jsonb_build_object('id', 'riders', 'label', 'Riders in the car', 'count', v_riders, 'each', (R->>'per_rider')::int, 'points', v_riders * (R->>'per_rider')::int),
      jsonb_build_object('id', 'look', 'label', 'Pick your look', 'done', v_look, 'points', case when v_look then (R->>'look')::int else 0 end, 'worth', (R->>'look')::int),
      jsonb_build_object('id', 'booked', 'label', 'Book the group measuring', 'done', v_booked, 'points', case when v_booked then (R->>'booked')::int else 0 end, 'worth', (R->>'booked')::int),
      jsonb_build_object('id', 'measured', 'label', 'Riders measured', 'count', v_meas, 'each', (R->>'per_measured')::int, 'points', v_meas * (R->>'per_measured')::int),
      jsonb_build_object('id', 'played', 'label', 'Riders who played Suit Up', 'count', v_play, 'each', (R->>'per_player')::int, 'points', v_play * (R->>'per_player')::int),
      jsonb_build_object('id', 'top10', 'label', 'Suit Up top 10', 'players', v_top, 'points', v_topPts)),
    'rules', R);
end $$;

-- The driver picks the crew's look (with their own invite code, which only they have).
create or replace function set_crew_look(p_code text, p_look jsonb) returns jsonb language plpgsql as $$
declare v_m party_members;
begin
  select * into v_m from party_members where invite_code = p_code and party_role = 'Driver' and member_status <> 'dropped';
  if not found then raise exception 'not_driver' using hint = 'Only your crew’s driver can set the look.'; end if;
  update prom_crews set look = p_look, look_at = now() where event_id = v_m.event_id;
  return crew_mission(v_m.event_id);
end $$;

-- A Suit Up score, sent with the player's invite code. Only riders who have joined a crew count.
create or replace function record_suit_up(p_code text, p_score int) returns jsonb language plpgsql as $$
declare v_m party_members; v_rank int;
begin
  select * into v_m from party_members where invite_code = p_code and member_status <> 'dropped' and customer_id is not null;
  if not found then raise exception 'not_rider' using hint = 'Join your crew first, then your Suit Up score counts.'; end if;
  if p_score is null or p_score < 0 or p_score > 100000 then raise exception 'bad_score'; end if;
  insert into suit_up_scores (member_id, event_id, customer_id, score) values (v_m.id, v_m.event_id, v_m.customer_id, p_score);
  select b.rank into v_rank from suit_up_board(50) b where b.customer_id = v_m.customer_id;
  return jsonb_build_object('rank', v_rank, 'mission', crew_mission(v_m.event_id));
end $$;

-- The mission for a crew code (what the page shows).
create or replace function crew_mission_by_code(p_crew_code text) returns jsonb language sql stable as $$
  select crew_mission(event_id) from prom_crews where crew_code = upper(trim(p_crew_code))
$$;

revoke execute on function mission_rules(), suit_up_board(int), suit_up_top(int), crew_mission(bigint), set_crew_look(text, jsonb),
  record_suit_up(text, int), crew_mission_by_code(text) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke execute on function mission_rules(), suit_up_board(int), suit_up_top(int), crew_mission(bigint), set_crew_look(text, jsonb), record_suit_up(text, int), crew_mission_by_code(text) from anon, authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function mission_rules(), suit_up_board(int), suit_up_top(int), crew_mission(bigint), set_crew_look(text, jsonb), record_suit_up(text, int), crew_mission_by_code(text) to service_role';
  end if;
end $$;
