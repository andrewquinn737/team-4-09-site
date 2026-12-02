-- 010 Social media: SRCA's Facebook Page and Instagram account, read through Meta's
-- Graph API (statistics only, nothing is posted). The access key itself lives encrypted in
-- app_secrets, which staff can't read through Admin > Database or the SQL box.

-- The connected accounts (one row per platform).
create table if not exists social_accounts (
  platform      text primary key check (platform in ('facebook', 'instagram')),
  external_id   text not null,               -- Meta's id for the Page / Instagram account
  name          text not null,
  username      text,                         -- Instagram @handle
  url           text,                         -- link to the public profile
  picture_url   text,
  connected_at  timestamptz not null default now(),
  connected_by  int references users(id) on delete set null,
  last_sync_at  timestamptz,
  last_error    text                          -- why the last sync failed, shown to staff
);

-- One number per platform, day and metric (followers, reach, views, engagement, ...).
-- Saved every day, so SRCA keeps a history longer than Meta itself keeps.
create table if not exists social_daily (
  platform  text not null check (platform in ('facebook', 'instagram')),
  day       date not null,
  metric    text not null,
  value     bigint not null,
  primary key (platform, day, metric)
);

-- Recent posts with their latest counts, for "recent" and "top" posts.
create table if not exists social_posts (
  platform    text not null check (platform in ('facebook', 'instagram')),
  post_id     text not null,
  posted_at   timestamptz not null,
  caption     text,
  permalink   text,
  image_url   text,
  likes       int not null default 0,
  comments    int not null default 0,
  shares      int not null default 0,
  updated_at  timestamptz not null default now(),
  primary key (platform, post_id)
);
create index if not exists social_posts_recent_idx on social_posts (posted_at desc);

-- Visits to the website that came from Facebook or Instagram (counted once per visit).
create table if not exists social_visits (
  day     date not null,
  source  text not null check (source in ('facebook', 'instagram')),
  visits  int not null default 0,
  primary key (day, source)
);

-- Which inquiries came from social media: the proof that posts bring in sponsors.
alter table inquiries add column if not exists referral_source text
  check (referral_source in ('facebook', 'instagram'));

-- Connecting and disconnecting the accounts is recorded in the audit log.
alter table audit_log drop constraint if exists audit_log_action_check;
alter table audit_log add constraint audit_log_action_check
  check (action in ('create', 'update', 'delete', 'query', 'export', 'approve', 'reject', 'resolve', 'revoke', 'connect', 'disconnect'));
