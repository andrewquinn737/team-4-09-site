-- Admin > Pages & stories > New page: pages staff build themselves from blocks (text,
-- photo and text, cards, quote, button banner), shown at /<slug> on the public site.
-- A draft is visible only to signed-in staff. A published page can be added to the
-- header menu or the footer's Explore list.
create table if not exists pages (
  id           serial primary key,
  slug         text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  title        text not null,
  description  text not null default '',          -- for search results and link previews
  eyebrow      text not null default '',          -- small label above the title
  lead         text not null default '',          -- one or two sentences under the title
  hero_photo   text,                              -- a file in /img/photos (consent-checked when chosen)
  theme        text not null default 'blue' check (theme in ('blue', 'green', 'sun', 'coral', 'navy', 'sand')),
  status       text not null default 'draft' check (status in ('draft', 'published')),
  nav          text not null default 'none' check (nav in ('none', 'header', 'footer')),
  nav_label    text,
  sort_order   int not null default 0,
  blocks       jsonb not null default '[]',
  show_cta     boolean not null default true,     -- the "Get involved" banner at the bottom
  created_by   int references users(id) on delete set null,
  updated_by   int references users(id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
