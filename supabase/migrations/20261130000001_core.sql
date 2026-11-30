-- Incognito Menswear: core records. People, weddings and proms, looks, inventory, orders,
-- rentals by date, warehouse orders, payments, pickups and returns.
--
-- Written for Supabase (Postgres 17). Every table has row-level security switched on with no
-- policies, so only the server (service role) can read or write. The browser never talks to
-- the database directly; it goes through the shop's server API.
--
-- Values that come from a fixed list are text with a check, so a new value is a one-line
-- migration rather than an enum rewrite.

create extension if not exists btree_gist;   -- lets one constraint mix "same piece" (=) and "dates overlap" (&&)

create or replace function touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;

-- People ----------------------------------------------------------------------------------

create table customers (
  id                   bigint generated always as identity primary key,
  first_name           text not null,
  last_name            text not null default '',
  phone                text,                                  -- E.164, e.g. +15855550142
  email                text,
  contact_pref         text not null default 'text' check (contact_pref in ('text', 'email', 'call')),
  customer_since       int,                                   -- year, carried over from the old system
  last_visit           date,
  fit_prefs            text,                                  -- "Likes a slimmer fit, no pleats"
  guardian_customer_id bigint references customers(id),      -- parent who is reached and/or pays
  guardian_pays        boolean not null default false,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);
create unique index customers_email_key on customers (lower(email)) where email is not null;
create index customers_phone_idx on customers (phone);
create index customers_name_idx on customers (lower(last_name), lower(first_name));

create table customer_tags (
  customer_id bigint not null references customers(id) on delete cascade,
  tag         text not null,
  primary key (customer_id, tag)
);

create table staff (
  id         bigint generated always as identity primary key,
  key        text not null unique,                            -- 'marco'
  name       text not null,                                   -- 'Marco T.'
  initials   text not null,
  role       text not null,                                   -- 'Front counter', 'Fittings', 'Tailor'
  active     boolean not null default true,
  created_at timestamptz not null default now()
);

-- One row per measuring session; a customer keeps their history.
create table measurements (
  id                bigint generated always as identity primary key,
  customer_id       bigint not null references customers(id) on delete cascade,
  taken_on          date not null default current_date,
  taken_where       text not null check (taken_where in ('in_store', 'online', 'email', 'imported')),
  measured_by       text not null check (measured_by in ('staff', 'self', 'friend', 'tailor')),
  staff_id          bigint references staff(id),
  height_in         numeric(4,1),                             -- total inches: 6'1" = 73
  weight_lb         numeric(5,1),
  chest             numeric(4,2),
  overarm           numeric(4,2),
  neck              numeric(4,2),
  sleeve            numeric(4,2),
  waist             numeric(4,2),
  hip               numeric(4,2),
  outseam           numeric(4,2),
  inseam            numeric(4,2),
  known_jacket_size text,                                     -- '42L', if they know it
  fit_pref          text check (fit_pref in ('slim', 'classic', 'relaxed')),
  shoe_size         numeric(3,1),
  shoe_width        text check (shoe_width in ('D', 'E', 'EE')),
  needs_shoes       boolean,
  notes             text,
  confirmed_by      bigint references staff(id),              -- staff checked the numbers
  confirmed_at      timestamptz,
  created_at        timestamptz not null default now()
);
create index measurements_customer_idx on measurements (customer_id, taken_on desc);

-- Automatic checks ("overarm looks small for the chest") that staff confirm or fix.
create table measurement_flags (
  id             bigint generated always as identity primary key,
  measurement_id bigint not null references measurements(id) on delete cascade,
  field_name     text not null,
  message        text not null,
  resolved_by    bigint references staff(id),
  resolved_at    timestamptz
);

-- Weddings, proms and single rentals -------------------------------------------------------

create table events (
  id                bigint generated always as identity primary key,
  party_number      text unique,                              -- 'IC-27-0123'
  event_kind        text not null check (event_kind in ('wedding', 'prom', 'gala', 'single')),
  title             text not null,                            -- 'Okafor & Whitman'
  event_date        date,
  ceremony_time     time,
  venue             text,
  city              text,
  expected_size     int check (expected_size between 1 and 60),
  heard_from        text,
  notes             text,
  lead_customer_id  bigint references customers(id),
  lead_role         text,                                     -- Groom, Bride, Partner, Parent, Wedding planner, Other
  partner_name      text,
  assigned_staff_id bigint references staff(id),
  stage             text not null default 'registered' check (stage in
                      ('draft', 'registered', 'consultation', 'look_set', 'measurements', 'order', 'fittings', 'pickup', 'return', 'closed', 'cancelled')),
  registered_on     date,
  consult_on        date,
  measure_due       date,
  order_by          date,
  fitting_from      date,
  fitting_to        date,
  pickup_on         date,
  return_on         date,
  text_invites      boolean not null default true,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index events_date_idx on events (event_date);

create table prom_crews (
  event_id         bigint primary key references events(id) on delete cascade,
  school           text not null,
  crew_name        text not null,
  date_dress_color text,
  points_total     int not null default 0
);

create table looks (
  id             bigint generated always as identity primary key,
  event_id       bigint not null references events(id) on delete cascade,
  look_name      text not null,                               -- 'Groomsmen & fathers', 'Groom'
  garment        text not null check (garment in ('tux', 'suit')),
  color          text not null,
  lapel          text check (lapel in ('peak', 'shawl', 'notch')),
  neckwear       text check (neckwear in ('bow', 'long')),
  layer          text check (layer in ('vest', 'cummerbund', 'none')),
  tie_color      text,
  vest_color     text,
  shirt_style    text,
  pocket_square  boolean not null default false,
  shoes_included boolean not null default true
);

create table party_members (
  id                      bigint generated always as identity primary key,
  event_id                bigint not null references events(id) on delete cascade,
  customer_id             bigint references customers(id),    -- filled once we know who they are
  look_id                 bigint references looks(id),
  display_name            text not null,
  party_role              text not null,                      -- Groom, Best man, Groomsman, Usher, Father of the groom, ...
  out_of_town             boolean not null default false,
  home_city               text,
  age                     int,
  relation_note           text,
  reach_through_member_id bigint references party_members(id),
  invite_code             text unique,                        -- the private link: incognitomenswear.com/p/{code}
  invited_at              timestamptz,
  opened_at               timestamptz,
  joined_at               timestamptz,
  member_status           text not null default 'invited' check (member_status in
                            ('added', 'invited', 'joined', 'measured', 'paid', 'fitted', 'picked_up', 'returned', 'dropped')),
  created_at              timestamptz not null default now()
);
create index party_members_event_idx on party_members (event_id);

create table points_entries (
  id        bigint generated always as identity primary key,
  event_id  bigint not null references events(id) on delete cascade,
  member_id bigint references party_members(id),
  goal      text not null,
  points    int not null,
  earned_at timestamptz not null default now(),
  unique (event_id, member_id, goal)
);

-- Inventory ---------------------------------------------------------------------------------

create table vendors (
  id          bigint generated always as identity primary key,
  vendor_name text not null,
  vendor_kind text not null check (vendor_kind in ('maker', 'rental_warehouse', 'other'))
);

create table suit_styles (
  id           bigint generated always as identity primary key,
  name         text not null,
  web_handle   text unique,                                   -- matches docs/shop/catalog.json
  category     text not null,                                 -- tux, suit, dinner_jacket, pants, vest, shirt, tie, shoes, accessory
  line         text,                                          -- Hampton, Madison
  color        text,
  color_family text,
  fabric       text,
  lapel        text,
  description  text,
  vendor_id    bigint references vendors(id),
  rent_price   numeric(8,2),
  sale_price   numeric(8,2),
  cost         numeric(8,2),
  on_website   boolean not null default false,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create table style_images (
  id         bigint generated always as identity primary key,
  style_id   bigint not null references suit_styles(id) on delete cascade,
  src        text not null,
  image_kind text not null default 'photo' check (image_kind in ('photo', 'swatch', 'render'))
);

-- One row per barcoded piece the shop owns.
create table inventory_units (
  barcode             text primary key,
  style_id            bigint not null references suit_styles(id),
  size_label          text not null,                          -- '40R', '34x32', '15.5/34', '10.5D'
  chest               int,
  coat_length         text check (coat_length in ('XS', 'S', 'R', 'L', 'XL')),
  waist               int,
  inseam              int,
  neck                numeric(3,1),
  sleeve              int,
  vest_size           text,
  shoe_size           numeric(3,1),
  shoe_width          text,
  current_condition   text not null default 'good' check (current_condition in ('new', 'good', 'worn', 'needs_repair', 'retired')),
  unit_status         text not null default 'available' check (unit_status in
                        ('available', 'held', 'in_alterations', 'out', 'returned', 'cleaning', 'sold', 'lost', 'retired')),
  rack_location       text,
  rentable            boolean not null default true,
  sellable            boolean not null default false,
  sale_price_override numeric(8,2),
  acquired_on         date,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
create index inventory_units_style_size_idx on inventory_units (style_id, size_label);

-- Things sold by count, not by piece: ties, socks, pocket squares.
create table sale_stock (
  sku         text primary key,
  style_id    bigint not null references suit_styles(id),
  size_label  text not null default '',
  qty_on_hand int not null default 0 check (qty_on_hand >= 0)
);

-- Orders --------------------------------------------------------------------------------------

create table orders (
  id            bigint generated always as identity primary key,
  order_number  text unique,
  order_kind    text not null check (order_kind in ('wedding_rental', 'prom_rental', 'single_rental', 'retail', 'web')),
  sales_channel text not null default 'counter' check (sales_channel in ('counter', 'web', 'phone')),
  customer_id   bigint references customers(id),
  event_id      bigint references events(id),
  staff_id      bigint references staff(id),
  order_status  text not null default 'open' check (order_status in ('draft', 'open', 'placed', 'ready', 'picked_up', 'returned', 'closed', 'cancelled')),
  order_by      date,
  pickup_on     date,
  return_due    date,
  deposit_due   numeric(8,2),
  notes         text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index orders_event_idx on orders (event_id);

-- One row per piece per person: Andre's coat, Andre's pants...
create table order_lines (
  id              bigint generated always as identity primary key,
  order_id        bigint not null references orders(id) on delete cascade,
  party_member_id bigint references party_members(id),
  style_id        bigint references suit_styles(id),
  piece           text not null check (piece in ('coat', 'pants', 'shirt', 'vest', 'cummerbund', 'tie', 'pocket_square', 'studs', 'shoes', 'suit', 'other', 'fee')),
  size_requested  text,
  line_kind       text not null check (line_kind in ('rent', 'sale', 'fee')),
  sourced_from    text not null default 'own' check (sourced_from in ('own', 'warehouse')),
  price           numeric(8,2) not null default 0,
  line_status     text not null default 'open' check (line_status in ('open', 'held', 'ordered', 'received', 'altering', 'ready', 'out', 'returned', 'cancelled')),
  created_at      timestamptz not null default now()
);
create index order_lines_order_idx on order_lines (order_id);

-- A barcoded piece promised to an order line for a stretch of dates, buffers included.
-- The exclusion constraint is the guarantee: the database refuses two live holds on one piece
-- whose dates overlap, even if two staff members book at the same moment.
create table rental_holds (
  id            bigint generated always as identity primary key,
  order_line_id bigint not null references order_lines(id) on delete cascade,
  barcode       text not null references inventory_units(barcode),
  hold_period   daterange not null,
  hold_status   text not null default 'held' check (hold_status in ('held', 'out', 'returned', 'released')),
  created_at    timestamptz not null default now(),
  constraint rental_holds_no_overlap exclude using gist
    (barcode with =, hold_period with &&) where (hold_status in ('held', 'out'))
);

create table vendor_orders (
  id              bigint generated always as identity primary key,
  order_id        bigint not null references orders(id) on delete cascade,
  vendor_id       bigint not null references vendors(id),
  confirmation_no text,                                       -- 'RW-48213'
  vendor_stage    text not null default 'waiting' check (vendor_stage in ('waiting', 'ready', 'placed', 'shipped', 'received', 'checked_in', 'shipped_back')),
  placed_on       date,
  ships_on        date,
  arrives_on      date,
  tracking        text,
  ships_back_on   date
);

create table alterations (
  id              bigint generated always as identity primary key,
  order_line_id   bigint not null references order_lines(id) on delete cascade,
  tailor_staff_id bigint references staff(id),
  work            text not null,
  due_on          date,
  done_at         timestamptz
);

create table payments (
  id                bigint generated always as identity primary key,
  order_id          bigint references orders(id),
  party_member_id   bigint references party_members(id),
  payer_customer_id bigint references customers(id),
  payment_kind      text not null check (payment_kind in ('deposit', 'balance', 'fee', 'refund', 'appointment_deposit')),
  amount            numeric(8,2) not null,
  provider          text not null default 'bridallive',       -- bridallive, stripe, square, cash, mock
  link_sent_at      timestamptz,
  link_opened_at    timestamptz,
  paid_at           timestamptz,
  created_at        timestamptz not null default now()
);

create table handoffs (
  id               bigint generated always as identity primary key,
  order_id         bigint not null references orders(id) on delete cascade,
  party_member_id  bigint references party_members(id),
  bag_location     text,                                      -- 'Hook A-03'
  handoff_status   text not null default 'not_ready' check (handoff_status in ('not_ready', 'staged', 'picked_up')),
  not_ready_reason text,
  picked_at        timestamptz,
  staff_id         bigint references staff(id),
  collected_by     text,                                      -- someone else picking up; null = the person themselves
  id_checked       boolean not null default false,
  tried_on         boolean not null default false
);

create table return_checks (
  id                  bigint generated always as identity primary key,
  order_id            bigint not null references orders(id) on delete cascade,
  party_member_id     bigint references party_members(id),
  due_at              timestamptz,
  checked_at          timestamptz,
  staff_id            bigint references staff(id),
  flagged_to_staff_id bigint references staff(id),
  note                text,
  last_called_at      timestamptz,
  last_texted_at      timestamptz
);

create table condition_log (
  id              bigint generated always as identity primary key,
  barcode         text not null references inventory_units(barcode),
  return_check_id bigint references return_checks(id),
  logged_on       date not null default current_date,
  grade           text not null check (grade in ('good', 'needs_cleaning', 'damaged', 'missing')),
  note            text,
  staff_id        bigint references staff(id)
);

create table staff_notes (
  id          bigint generated always as identity primary key,
  customer_id bigint references customers(id) on delete cascade,
  event_id    bigint references events(id) on delete cascade,
  staff_id    bigint references staff(id),
  written_at  timestamptz not null default now(),
  body        text not null,
  check (customer_id is not null or event_id is not null)
);

create trigger customers_touch before update on customers for each row execute function touch_updated_at();
create trigger events_touch before update on events for each row execute function touch_updated_at();
create trigger suit_styles_touch before update on suit_styles for each row execute function touch_updated_at();
create trigger inventory_units_touch before update on inventory_units for each row execute function touch_updated_at();
create trigger orders_touch before update on orders for each row execute function touch_updated_at();

do $$ declare t text; begin
  foreach t in array array['customers','customer_tags','staff','measurements','measurement_flags','events','prom_crews','looks',
    'party_members','points_entries','vendors','suit_styles','style_images','inventory_units','sale_stock','orders','order_lines',
    'rental_holds','vendor_orders','alterations','payments','handoffs','return_checks','condition_log','staff_notes'] loop
    execute format('alter table %I enable row level security', t);
  end loop;
end $$;
