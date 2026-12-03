-- 023 University Project Board.
-- Staff post open problems from the field (uni_problems). University and student teams read
-- them on /university-projects and apply (uni_applications). Each application is also saved as
-- a university inquiry in the CRM, so replies, notes and owners work as usual. Staff score
-- applications with a fixed rubric (lib/uniboard.js); scores are stored per criterion.

create table if not exists uni_problems (
  id            serial primary key,
  slug          text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(slug) <= 80),
  title         text not null check (length(title) between 3 and 140),
  pillar_id     int references pillars(id) on delete set null,
  summary       text not null check (length(summary) between 1 and 400),
  problem       text not null default '',
  deliverables  text not null default '',
  skills        text not null default '',
  timeframe     text not null default '',
  location      text not null default '',
  support_note  text not null default '',
  status        text not null default 'draft' check (status in ('draft', 'open', 'in_progress', 'closed')),
  sort_order    int not null default 0,
  created_by    int references users(id) on delete set null,
  updated_by    int references users(id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create table if not exists uni_applications (
  id            serial primary key,
  problem_id    int references uni_problems(id) on delete set null,
  contact_id    int not null references contacts(id) on delete cascade,
  inquiry_id    int references inquiries(id) on delete set null,
  university    text not null check (length(university) between 1 and 200),
  program       text not null check (length(program) between 1 and 200),
  team_size     int check (team_size between 1 and 50),
  supervisor    text,
  approach      text not null check (length(approach) between 1 and 5000),
  timeline      text,
  skills        text,
  status        text not null default 'new' check (status in ('new', 'shortlisted', 'accepted', 'declined', 'withdrawn')),
  scores        jsonb not null default '{}',
  score_total   int,
  score_note    text,
  reviewed_by   int references users(id) on delete set null,
  reviewed_at   timestamptz,
  created_at    timestamptz not null default now()
);
create index if not exists uni_applications_problem_idx on uni_applications (problem_id, created_at desc);
create index if not exists uni_applications_status_idx on uni_applications (status);
