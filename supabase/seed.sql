-- Starting setup for the shop, taken from the demo. Edit to match the real shop before going live.
-- Safe to run once on a fresh database.

insert into shop_hours (weekday, opens, closes) values
  (0, '12:00', '17:00'),   -- Sunday
  (1, '12:00', '19:00'),   -- Monday
  (3, '12:00', '19:00'),   -- Wednesday   (Tuesday closed)
  (4, '12:00', '19:00'),   -- Thursday
  (5, '10:00', '17:00'),   -- Friday
  (6, '10:00', '17:00');   -- Saturday

insert into closed_days (closed_on, reason) values
  ('2026-11-26', 'Thanksgiving'),
  ('2026-12-25', 'Christmas'),
  ('2027-01-01', 'New Year''s Day');

insert into staff (key, name, initials, role) values
  ('marco', 'Marco T.', 'MT', 'Front counter'),
  ('jess',  'Jess R.',  'JR', 'Fittings and measuring'),
  ('lou',   'Lou',      'LO', 'Tailor');

insert into rooms (key, name, room_kind) values
  ('measuring', 'Measuring room', 'measuring'),
  ('fitting-1', 'Fitting room 1', 'fitting'),
  ('fitting-2', 'Fitting room 2', 'fitting'),
  ('tailor',    'Tailor''s bench', 'tailor'),
  ('counter',   'Front counter',  'counter');

insert into appointment_types (kind, label, minutes, per_person_minutes, buffer_minutes, room_kind, max_people, book_online, min_notice_hours) values
  ('consult',          'Wedding consultation', 45,  0, 15, 'fitting',   6,  true,  12),
  ('group_measure',    'Group measuring',      30, 10, 10, 'measuring', 8,  true,  12),
  ('fitting',          'Fitting',              30,  0, 10, 'fitting',   2,  true,  12),
  ('alteration_check', 'Alteration check',     30,  0,  0, 'tailor',    1,  false, 24),
  ('pickup',           'Pickup',               15,  5,  0, 'counter',   8,  true,  4),
  ('return',           'Return',               15,  5,  0, 'counter',   8,  false, 1),
  ('private_shopping', 'Private shopping',     60,  0, 15, 'fitting',   4,  true,  24);

-- Who does what: consultations, measuring and fittings to Jess or Marco; alterations to Lou;
-- pickups and returns at the counter with Marco.
insert into staff_skills (staff_id, appt_kind)
select s.id, k from staff s, unnest(case s.key
  when 'marco' then array['consult', 'group_measure', 'fitting', 'pickup', 'return', 'private_shopping']
  when 'jess'  then array['consult', 'group_measure', 'fitting', 'private_shopping']
  when 'lou'   then array['alteration_check', 'fitting'] end) k;

-- Shifts: Marco works whenever the shop is open; Jess afternoons and Saturdays; Lou 2 to 7 on weekdays he's in.
insert into staff_shifts (staff_id, weekday, starts, ends)
select s.id, h.weekday, h.opens, h.closes from staff s, shop_hours h where s.key = 'marco';
insert into staff_shifts (staff_id, weekday, starts, ends)
select s.id, w, '13:00', '19:00' from staff s, unnest(array[1, 3, 4]) w where s.key = 'jess';
insert into staff_shifts (staff_id, weekday, starts, ends)
select s.id, 6, '10:00', '17:00' from staff s where s.key = 'jess';
insert into staff_shifts (staff_id, weekday, starts, ends)
select s.id, w, '14:00', '19:00' from staff s, unnest(array[1, 3, 4]) w where s.key = 'lou';

insert into message_templates (template_key, label, subject, body) values
  ('booking_confirm',  'Booking confirmed', 'You''re booked at Incognito',
   'Hi {first}, you''re booked for {what} on {when} with {staff}. Incognito Menswear, {address}. Reply here to change it.'),
  ('booking_reminder', 'Booking reminder',  'See you tomorrow',
   'Hi {first}, a reminder: {what} tomorrow, {when}, with {staff}. {address}. Reply here if you need to move it.'),
  ('measure',  'Measurements', 'Your measurements', 'Hi {first}, please send your measurements here: {link}'),
  ('deposit',  'Deposit',      'Your deposit',      'Hi {first}, your deposit link: {link}'),
  ('fitting',  'Fitting',      'Book your fitting', 'Hi {first}, time to book your fitting: {link}'),
  ('pickup',   'Pickup',       'Ready for pickup',  'Hi {first}, your outfit is ready to pick up {when}.'),
  ('returns',  'Return',       'Return reminder',   'Hi {first}, please bring everything back by {when}.');

insert into shop_settings (key, value) values
  ('address', '1823 Penfield Rd, Penfield, NY 14526'),
  ('phone', '(585) 586-7846')
on conflict (key) do nothing;
