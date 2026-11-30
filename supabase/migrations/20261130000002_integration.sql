-- Integration with BridalLive (and anything else later: Square, Stripe, Twilio), plus messages
-- and staff tasks.
--
-- external_refs: which BridalLive record each of our records matches, both ways.
-- outbox:        work to send out (push a booking to BridalLive, send a text). A change and its
--                outbox row are written in the same transaction, so nothing is lost if BridalLive
--                is down: the worker retries with backoff until it gets through.
-- sync_state:    where each pull from BridalLive left off.

create table external_refs (
  system      text not null,                   -- 'bridallive'
  entity      text not null,                   -- 'appointment', 'customer', 'appointment_type', 'staff', 'room', 'item', 'order'
  local_id    text not null,
  external_id text not null,
  data        jsonb,                           -- the last copy we saw, for debugging
  synced_at   timestamptz not null default now(),
  primary key (system, entity, local_id),
  unique (system, entity, external_id)
);

create table outbox (
  id              bigint generated always as identity primary key,
  topic           text not null,               -- 'appointment.created', 'appointment.cancelled', 'message.send'
  payload         jsonb not null default '{}',
  dedupe_key      text unique,                 -- the same work is only queued once
  status          text not null default 'pending' check (status in ('pending', 'processing', 'done', 'failed', 'dead', 'skipped')),
  attempts        int not null default 0,
  next_attempt_at timestamptz not null default now(),
  locked_until    timestamptz,
  last_error      text,
  created_at      timestamptz not null default now(),
  done_at         timestamptz
);
create index outbox_due_idx on outbox (next_attempt_at) where status in ('pending', 'failed', 'processing');

create or replace function enqueue(p_topic text, p_payload jsonb, p_dedupe text default null)
returns bigint language plpgsql as $$
declare v_id bigint;
begin
  insert into outbox (topic, payload, dedupe_key) values (p_topic, p_payload, p_dedupe)
  on conflict (dedupe_key) do nothing
  returning id into v_id;
  return v_id;
end $$;

-- Hands out up to p_limit due jobs. Two workers running at once never get the same job, and a
-- job whose worker died is handed out again once its lock runs out.
create or replace function claim_outbox(p_limit int default 20, p_lock_seconds int default 120)
returns setof outbox language sql as $$
  update outbox o set status = 'processing', attempts = o.attempts + 1,
         locked_until = now() + make_interval(secs => p_lock_seconds)
  where o.id in (
    select id from outbox
    where (status in ('pending', 'failed') and next_attempt_at <= now())
       or (status = 'processing' and locked_until < now())
    order by id
    for update skip locked
    limit p_limit)
  returning o.*;
$$;

-- Marks a job done, or schedules a retry: 1, 2, 4, 8... minutes, at most 6 hours apart, and
-- gives up ('dead', for a person to look at) after 10 tries.
create or replace function finish_outbox(p_id bigint, p_ok boolean, p_error text default null, p_skip boolean default false)
returns void language plpgsql as $$
begin
  if p_ok or p_skip then
    update outbox set status = case when p_skip then 'skipped' else 'done' end, done_at = now(), locked_until = null, last_error = p_error where id = p_id;
  else
    update outbox set
      status = case when attempts >= 10 then 'dead' else 'failed' end,
      next_attempt_at = now() + least(make_interval(mins => power(2, greatest(attempts - 1, 0))::int), interval '6 hours'),
      locked_until = null, last_error = left(p_error, 2000)
    where id = p_id;
  end if;
end $$;

create table sync_state (
  key        text primary key,                 -- 'bridallive.appointments'
  value      jsonb not null default '{}',
  updated_at timestamptz not null default now()
);

create table sync_runs (
  id          bigint generated always as identity primary key,
  job         text not null,
  started_at  timestamptz not null default now(),
  finished_at timestamptz,
  ok          boolean,
  summary     jsonb
);

-- Messages ------------------------------------------------------------------------------------

create table message_templates (
  template_key text primary key,               -- measure, deposit, fitting, pickup, returns, booking_confirm, booking_reminder
  label        text not null,
  subject      text,
  body         text not null                   -- placeholders: {first} {link} {when} {what} {staff} {address}
);

create table messages (
  id               bigint generated always as identity primary key,
  event_id         bigint references events(id),
  appointment_id   bigint,                     -- set when the message is about a booking (no FK: scheduling comes later)
  template_key     text references message_templates(template_key),
  channel          text not null check (channel in ('text', 'email', 'both')),
  subject          text,
  body             text not null,
  sent_by_staff_id bigint references staff(id),
  automatic        boolean not null default false,
  created_at       timestamptz not null default now(),
  sent_at          timestamptz
);

create table message_recipients (
  message_id   bigint not null references messages(id) on delete cascade,
  customer_id  bigint not null references customers(id),
  delivered_at timestamptz,
  opened_at    timestamptz,
  error        text,
  primary key (message_id, customer_id)
);

create table inbound_messages (
  id          bigint generated always as identity primary key,
  customer_id bigint references customers(id),
  event_id    bigint references events(id),
  channel     text not null check (channel in ('text', 'email')),
  from_addr   text not null,
  received_at timestamptz not null default now(),
  body        text not null,
  replied_at  timestamptz,
  reply_body  text
);

create table tasks (
  id         bigint generated always as identity primary key,
  title      text not null,
  detail     text,
  due_on     date,
  link       text,
  staff_id   bigint references staff(id),
  event_id   bigint references events(id),
  done_at    timestamptz,
  created_at timestamptz not null default now()
);

do $$ declare t text; begin
  foreach t in array array['external_refs','outbox','sync_state','sync_runs','message_templates','messages',
    'message_recipients','inbound_messages','tasks'] loop
    execute format('alter table %I enable row level security', t);
  end loop;
end $$;
