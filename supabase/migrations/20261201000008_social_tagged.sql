-- Photos Incognito is tagged in on Instagram (and, later, other networks), for the Tagged bar on
-- the prom page and anywhere else the site shows them.
--
-- The sync pulls tagged posts in as 'pending'. Nothing shows on the site until a member of staff
-- approves it: anyone can tag the shop, and many of these posts show teenagers at prom, so a
-- person decides what goes up. Staff can also hide a post later. A post that disappears from
-- Instagram (deleted, or the tag removed) stops showing on the next sync.

create table social_posts (
  id            bigint generated always as identity primary key,
  network       text not null default 'instagram' check (network in ('instagram', 'facebook')),
  external_id   text not null,
  media_type    text,                          -- IMAGE, VIDEO, CAROUSEL_ALBUM
  media_url     text,                          -- the network's own image address; refreshed on each sync
  thumb_url     text,                          -- for videos, the still frame
  permalink     text,
  username      text,                          -- who posted it
  caption       text,
  posted_at     timestamptz,
  status        text not null default 'pending' check (status in ('pending', 'approved', 'hidden')),
  reviewed_at   timestamptz,
  reviewed_by   text,
  alt           text,                          -- a description staff can write for screen readers
  first_seen    timestamptz not null default now(),
  last_seen     timestamptz not null default now(),
  gone          boolean not null default false,  -- no longer tagged (or deleted) at the last sync
  unique (network, external_id)
);
create index social_posts_show_idx on social_posts (status, gone, posted_at desc);
alter table social_posts enable row level security;

-- Brings in one tagged post from the sync, keeping its review status. p: external_id, network,
-- media_type, media_url, thumb_url, permalink, username, caption, posted_at.
create or replace function upsert_social_post(p jsonb) returns jsonb language sql as $$
  insert into social_posts (network, external_id, media_type, media_url, thumb_url, permalink, username, caption, posted_at)
  values (coalesce(p->>'network', 'instagram'), p->>'external_id', p->>'media_type', p->>'media_url', p->>'thumb_url',
          p->>'permalink', p->>'username', left(p->>'caption', 2000), (p->>'posted_at')::timestamptz)
  on conflict (network, external_id) do update set
    media_type = excluded.media_type, media_url = excluded.media_url, thumb_url = excluded.thumb_url,
    permalink = excluded.permalink, username = excluded.username, caption = excluded.caption,
    posted_at = coalesce(excluded.posted_at, social_posts.posted_at), last_seen = now(), gone = false
  returning jsonb_build_object('id', id, 'status', status, 'new', xmax = 0)
$$;

-- After a full pull: anything not seen in it is no longer tagged (or was deleted), so it stops showing.
create or replace function mark_social_gone(p_network text, p_seen jsonb) returns int language sql as $$
  with g as (update social_posts set gone = true
             where network = p_network and not gone
               and not (external_id = any(array(select jsonb_array_elements_text(p_seen)))) returning 1)
  select count(*)::int from g
$$;

-- What the site shows: approved posts that are still up, newest first.
create or replace function public_social_posts(p_limit int default 24) returns jsonb language sql stable as $$
  select coalesce(jsonb_agg(x order by x->>'posted_at' desc nulls last), '[]'::jsonb) from (
    select jsonb_build_object('id', id, 'network', network, 'image', coalesce(thumb_url, media_url), 'permalink', permalink,
             'username', username, 'alt', coalesce(alt, 'A photo @' || coalesce(username, 'a customer') || ' tagged Incognito in'),
             'posted_at', posted_at) x
    from social_posts
    where status = 'approved' and not gone and coalesce(thumb_url, media_url) is not null
    order by posted_at desc nulls last
    limit greatest(1, least(p_limit, 60))
  ) s
$$;

-- For the staff review screen: everything still up, pending first.
create or replace function social_review_queue(p_status text default null) returns jsonb language sql stable as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'network', network, 'image', coalesce(thumb_url, media_url),
           'permalink', permalink, 'username', username, 'caption', caption, 'posted_at', posted_at, 'status', status,
           'alt', alt, 'reviewed_at', reviewed_at, 'reviewed_by', reviewed_by)
         order by (status = 'pending') desc, posted_at desc nulls last), '[]'::jsonb)
  from social_posts
  where not gone and (p_status is null or status = p_status)
$$;

-- Staff approve or hide a post (and can give it a description).
create or replace function review_social_post(p_id bigint, p_status text, p_by text default null, p_alt text default null) returns jsonb language plpgsql as $$
declare r social_posts;
begin
  if p_status not in ('approved', 'hidden', 'pending') then raise exception 'bad_status'; end if;
  update social_posts set status = p_status, reviewed_at = now(), reviewed_by = left(p_by, 80),
         alt = coalesce(nullif(trim(p_alt), ''), alt)
  where id = p_id returning * into r;
  if not found then raise exception 'not_found'; end if;
  return jsonb_build_object('id', r.id, 'status', r.status);
end $$;

-- Only the server may run these.
revoke execute on function upsert_social_post(jsonb), mark_social_gone(text, jsonb), public_social_posts(int),
  social_review_queue(text), review_social_post(bigint, text, text, text) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke execute on function upsert_social_post(jsonb), mark_social_gone(text, jsonb), public_social_posts(int), social_review_queue(text), review_social_post(bigint, text, text, text) from anon, authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function upsert_social_post(jsonb), mark_social_gone(text, jsonb), public_social_posts(int), social_review_queue(text), review_social_post(bigint, text, text, text) to service_role';
  end if;
end $$;
