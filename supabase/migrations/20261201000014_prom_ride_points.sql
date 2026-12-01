-- Prom mission, revised: the ride comes from how many are in the car, a bigger ride is worth
-- more points, and the points set the crew's discount directly (like an RPM gauge): every 50
-- points is 1% off, up to 25%.
--
-- DRAFT values (the shop sets the real ones), all in mission_rules().

create or replace function mission_rules() returns jsonb language sql immutable as $$
  select jsonb_build_object(
    'start', 100, 'look', 100, 'booked', 150, 'per_measured', 25, 'per_player', 25,
    'top10', jsonb_build_array(300, 250, 200, 150, 150, 100, 100, 100, 100, 100),
    'points_per_percent', 50, 'max_percent', 25,
    -- Rides by people in the car (the driver counts), and what each is worth.
    'rides', jsonb_build_array(
      jsonb_build_object('name', 'The Bug', 'min', 1, 'max', 2, 'points', 50),
      jsonb_build_object('name', 'Roadster', 'min', 3, 'max', 4, 'points', 150),
      jsonb_build_object('name', 'Luxury SUV', 'min', 5, 'max', 6, 'points', 250),
      jsonb_build_object('name', 'Limo', 'min', 7, 'max', 9, 'points', 400),
      jsonb_build_object('name', 'Stretch Limo', 'min', 10, 'max', 13, 'points', 550),
      jsonb_build_object('name', 'Party Bus', 'min', 14, 'max', 999, 'points', 750)))
$$;

create or replace function crew_mission(p_event bigint) returns jsonb language plpgsql stable as $$
declare
  R         jsonb := mission_rules();
  v_size    int;
  v_look    boolean;
  v_booked  boolean;
  v_meas    int;
  v_play    int;
  v_top     jsonb;
  v_topPts  int;
  v_ride    jsonb;
  v_next    jsonb;
  v_total   int;
  v_pct     int;
  v_per     int := (R->>'points_per_percent')::int;
  v_max     int := (R->>'max_percent')::int;
  x         jsonb;
begin
  if not exists (select 1 from prom_crews where event_id = p_event) then return null; end if;
  select count(*) into v_size from prom_riders where event_id = p_event;                 -- everyone in the car, driver included
  select look is not null into v_look from prom_crews where event_id = p_event;
  select exists (select 1 from appointments a where a.event_id = p_event and a.appt_status in ('booked', 'checked_in', 'done')) into v_booked;
  select count(distinct r.customer_id) into v_meas from prom_riders r join measurements m on m.customer_id = r.customer_id where r.event_id = p_event;
  select count(distinct s.customer_id) into v_play from suit_up_scores s join prom_riders r on r.member_id = s.member_id where r.event_id = p_event;
  select coalesce(jsonb_agg(jsonb_build_object('rank', b.rank, 'name', m.display_name, 'bonus', coalesce((R->'top10'->>(b.rank - 1))::int, 0)) order by b.rank), '[]'),
         coalesce(sum(coalesce((R->'top10'->>(b.rank - 1))::int, 0)), 0)
    into v_top, v_topPts
  from suit_up_board(10) b join party_members m on m.id = b.member_id where b.event_id = p_event;

  for x in select * from jsonb_array_elements(R->'rides') loop
    if v_size >= (x->>'min')::int and v_size <= (x->>'max')::int then v_ride := x;
    elsif v_ride is not null and v_next is null then v_next := x; end if;
  end loop;
  if v_ride is null then v_ride := R->'rides'->0; v_next := R->'rides'->1; end if;

  v_total := (R->>'start')::int + (v_ride->>'points')::int + (case when v_look then (R->>'look')::int else 0 end)
           + (case when v_booked then (R->>'booked')::int else 0 end) + v_meas * (R->>'per_measured')::int
           + v_play * (R->>'per_player')::int + v_topPts;
  v_pct := least(v_max, v_total / v_per);

  return jsonb_build_object(
    'points', v_total, 'discount', v_pct, 'size', v_size,
    'next_percent_at', case when v_pct >= v_max then null else (v_pct + 1) * v_per end,
    'max_points', v_max * v_per,
    'ride', v_ride, 'next_ride', v_next,
    -- Kept for pages that read these: the ride's name with the crew's discount.
    'tier', jsonb_build_object('name', v_ride->>'name', 'off', v_pct),
    'next', case when v_next is null then null else jsonb_build_object('name', v_next->>'name', 'min', (v_next->>'min')::int, 'off', null) end,
    'steps', jsonb_build_array(
      jsonb_build_object('id', 'start', 'label', 'Crew started', 'done', true, 'points', (R->>'start')::int),
      jsonb_build_object('id', 'ride', 'label', 'Your ride', 'ride', v_ride->>'name', 'count', v_size, 'done', true, 'points', (v_ride->>'points')::int),
      jsonb_build_object('id', 'look', 'label', 'Pick your look', 'done', v_look, 'points', case when v_look then (R->>'look')::int else 0 end, 'worth', (R->>'look')::int),
      jsonb_build_object('id', 'booked', 'label', 'Book the group measuring', 'done', v_booked, 'points', case when v_booked then (R->>'booked')::int else 0 end, 'worth', (R->>'booked')::int),
      jsonb_build_object('id', 'measured', 'label', 'Riders measured', 'count', v_meas, 'each', (R->>'per_measured')::int, 'points', v_meas * (R->>'per_measured')::int),
      jsonb_build_object('id', 'played', 'label', 'Riders who played Suit Up', 'count', v_play, 'each', (R->>'per_player')::int, 'points', v_play * (R->>'per_player')::int),
      jsonb_build_object('id', 'top10', 'label', 'Suit Up top 10', 'players', v_top, 'points', v_topPts)),
    'rules', R);
end $$;
