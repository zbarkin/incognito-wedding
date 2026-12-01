-- The crew preview also carries the whole look (a preset's name, or every colour of a look the
-- driver built on the look page), so the crew page can draw it.
create or replace function crew_preview(p_crew_code text) returns jsonb language sql stable as $$
  select jsonb_build_object('crew', c.crew_name, 'code', c.crew_code, 'logo', c.logo, 'venue', c.venue, 'school', c.school,
           'prom_date', e.event_date, 'name_status', c.name_status, 'look', c.look->>'name', 'look_spec', c.look,
           'driver', (select m.display_name from party_members m where m.event_id = e.id and m.party_role = 'Driver' limit 1),
           'size', (select count(*) from party_members m where m.event_id = e.id and m.member_status <> 'dropped'),
           'riding', (select count(*) from prom_riders r where r.event_id = e.id),
           'riders', (select coalesce(jsonb_agg(m.display_name order by m.id), '[]') from party_members m
                      where m.event_id = e.id and m.customer_id is not null and m.member_status <> 'dropped'))
  from prom_crews c join events e on e.id = c.event_id
  where c.crew_code = upper(trim(p_crew_code))
$$;
