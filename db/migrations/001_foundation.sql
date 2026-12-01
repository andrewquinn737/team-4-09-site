-- 001 Foundation: staff accounts, sessions, and the public site's core content.
-- Later phases add inquiries/CRM, drafts + version history, field entries and consent.

-- Staff users. Roles: admin (everything), editor (edit + publish), viewer (read only).
create table if not exists users (
  id            serial primary key,
  email         text not null unique,
  name          text not null,
  role          text not null default 'viewer' check (role in ('admin', 'editor', 'viewer')),
  password_hash text not null,
  is_active     boolean not null default true,
  created_at    timestamptz not null default now(),
  last_login_at timestamptz
);

-- Login sessions (connect-pg-simple's standard table).
create table if not exists sessions (
  sid    varchar primary key,
  sess   json not null,
  expire timestamp(6) not null
);
create index if not exists sessions_expire_idx on sessions (expire);

-- The pillars of focus (Our Work has one page per pillar).
create table if not exists pillars (
  id          serial primary key,
  slug        text not null unique,
  name        text not null,
  summary     text not null,
  goals       text not null default '',
  icon        text not null default 'leaf',   -- name of an inline SVG icon
  sort_order  int  not null default 0
);

-- Projects under each pillar; lat/lng place them on the impact map.
create table if not exists projects (
  id          serial primary key,
  pillar_id   int not null references pillars(id) on delete restrict,
  slug        text not null unique,
  name        text not null,
  province    text not null,
  summary     text not null,
  status      text not null default 'active' check (status in ('planned', 'active', 'completed')),
  started_on  date,
  latitude    numeric(9, 6),
  longitude   numeric(9, 6)
);

-- SRCA-run businesses (Our Businesses).
create table if not exists businesses (
  id                 serial primary key,
  slug               text not null unique,
  name               text not null,
  what_it_does       text not null,
  province           text not null,
  started_on         date,
  people_employed    int not null default 0,
  sustainability_pct int not null default 0 check (sustainability_pct between 0 and 100),
  latitude           numeric(9, 6),
  longitude          numeric(9, 6)
);

-- Board and leadership (About).
create table if not exists people (
  id          serial primary key,
  name        text not null,
  title       text not null,
  bio         text not null default '',
  group_name  text not null default 'board' check (group_name in ('board', 'leadership', 'contact')),
  email       text,
  sort_order  int not null default 0
);

-- Current partners (About, Get Involved).
create table if not exists partners (
  id          serial primary key,
  name        text not null,
  kind        text not null check (kind in ('university', 'ngo', 'business', 'government', 'funder')),
  website     text,
  since_year  int
);

-- Accountability documents (annual reports, governance).
create table if not exists documents (
  id          serial primary key,
  title       text not null,
  category    text not null check (category in ('annual_report', 'governance', 'financial')),
  year        int,
  url         text not null,
  sort_order  int not null default 0
);

-- Simple key/value site text that staff will edit later (mission, history, etc.).
create table if not exists site_text (
  key        text primary key,
  value      text not null,
  updated_at timestamptz not null default now()
);
