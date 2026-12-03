-- 025 AI triage review: staff accept or change each AI suggestion, and every decision is logged
-- so SRCA can see how often the AI is right (the brief: "Staff can override, and overrides are
-- logged to measure accuracy").
--
-- ai_triage (jsonb on inquiries, from 022) now also holds suggested_type, suggested_pillar,
-- likely_value and suggested_owner_id. One row here per inquiry per field once staff decide:
--   accepted = true   staff took the AI's suggestion
--   accepted = false  staff chose something else (an override); staff_value says what
--   how = 'card'      decided on the AI suggestions card
--   how = 'manual'    staff set it another way (e.g. picked an owner in the normal form, or
--                     pressed "Not spam" on a message the AI flagged)
create table if not exists ai_triage_reviews (
  id          serial primary key,
  inquiry_id  integer not null references inquiries(id) on delete cascade,
  field       text not null check (field in ('type', 'pillar', 'value', 'owner', 'spam')),
  ai_value    text,
  staff_value text,
  accepted    boolean not null,
  how         text not null default 'card' check (how in ('card', 'manual')),
  reviewed_by integer references users(id) on delete set null,
  reviewed_at timestamptz not null default now(),
  unique (inquiry_id, field)
);
create index if not exists ai_triage_reviews_field_idx on ai_triage_reviews (field, reviewed_at desc);

-- Staff's own rating of how valuable an inquiry is likely to be (set from the AI card).
alter table inquiries add column if not exists value_rating text;
do $$ begin
  alter table inquiries add constraint inquiries_value_rating_check check (value_rating in ('low', 'medium', 'high'));
exception when duplicate_object then null; end $$;

-- Results of the built-in accuracy test (Admin > AI assistant): the AI triages a fixed set of
-- realistic sample inquiries with known answers, and the score per field is kept here.
create table if not exists ai_accuracy_runs (
  id         serial primary key,
  run_by     integer references users(id) on delete set null,
  run_at     timestamptz not null default now(),
  model      text,
  total      integer not null,
  status     text not null default 'running' check (status in ('running', 'done', 'failed')),
  results    jsonb not null default '[]'   -- [{ id, expected: {...}, got: {...}, error }]
);
