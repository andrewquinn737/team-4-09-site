-- 004 Field entries: what field staff record in the Solomon Islands (field app).
-- Entries land as 'pending'. Only entries an editor or admin approves feed the public
-- site (impact map and results), so nothing reaches donors without review.
--
-- Fields follow the brief's draft list. Pillar is not stored here: it comes from the
-- project (projects.pillar_id), so it can't disagree with the project (3NF).
-- Photos and per-person consent belong in their own table (one entry can have
-- many photos), added with the field app.
-- gen_random_uuid() is built into PostgreSQL 13+ (RDS default), so no extension is needed.


create table if not exists field_entries (
  id              serial primary key,
  -- Each entry is about exactly one project OR one SRCA business.
  project_id      int references projects(id) on delete restrict,
  business_id     int references businesses(id) on delete restrict,
  entry_type      text not null check (entry_type in ('visit', 'people_served', 'business_metrics', 'story')),
  entry_date      date not null,
  -- GPS captured automatically by the phone (works offline). The public map shows
  -- the project's location instead, so no family's home is ever pinned.
  latitude        numeric(9, 6) not null check (latitude between -90 and 90),
  longitude       numeric(9, 6) not null check (longitude between -180 and 180),
  -- Metrics (which ones are filled depends on entry_type).
  people_served   int check (people_served >= 0),
  employees       int check (employees >= 0),
  hours_worked    numeric(8, 1) check (hours_worked >= 0),
  monthly_revenue numeric(12, 2) check (monthly_revenue >= 0),
  note            text,
  -- Captured automatically from the logged-in staff member. Nullable only so the
  -- sample rows below can load before any staff account exists.
  recorded_by     int references users(id) on delete set null,
  -- Created on the phone when the entry is saved offline. If a sync is retried,
  -- the same entry can't be inserted twice (brief's "nothing duplicated" test).
  client_uuid     uuid not null unique default gen_random_uuid(),
  review_status   text not null default 'pending' check (review_status in ('pending', 'approved', 'rejected')),
  reviewed_by     int references users(id) on delete set null,
  reviewed_at     timestamptz,
  created_at      timestamptz not null default now(),
  check ((project_id is null) <> (business_id is null))
);

create index if not exists field_entries_project_status_idx on field_entries (project_id, review_status);
create index if not exists field_entries_business_status_idx on field_entries (business_id, review_status);

-- SAMPLE entries (placeholder data, like 002) so the impact map has approved results
-- to show. Coordinates sit near each project or business.
insert into field_entries (project_id, entry_type, entry_date, latitude, longitude, people_served, note, review_status, reviewed_at)
select pr.id, v.entry_type, v.entry_date::date, pr.latitude + 0.002, pr.longitude + 0.002, v.people_served, v.note, v.review_status,
       case when v.review_status = 'pending' then null else now() end
from (values
  ('auki-learning-center',        'people_served', '2026-11-20', 140, 'Evening classes now run four nights a week; 140 students used the center this month.', 'approved'),
  ('auki-learning-center',        'visit',         '2026-10-15',  95, 'Solar panels serviced; 20 new tablets loaded with offline lessons.', 'approved'),
  ('gizo-teacher-training',       'people_served', '2026-11-08',  32, 'Second training week finished with 32 teachers from 9 schools.', 'approved'),
  ('buala-health-volunteers',     'visit',         '2026-11-14',  60, 'Volunteers ran hand-washing sessions in three villages.', 'approved'),
  ('kirakira-water',              'people_served', '2026-10-28', 410, 'Water system handed over to the village committee; 410 residents now have safe water.', 'approved'),
  ('honiara-youth-trades',        'people_served', '2026-11-22',  48, '48 young people enrolled in carpentry and small-engine repair.', 'approved'),
  ('tulagi-mangroves',            'visit',         '2026-11-26',  35, 'Volunteers planted 1,200 mangrove seedlings.', 'pending'),
  ('choiseul-reef',               'visit',         '2026-11-27',  20, 'Community meeting about the proposed reef area.', 'rejected')
) as v(slug, entry_type, entry_date, people_served, note, review_status)
join projects pr on pr.slug = v.slug
where pr.latitude is not null
  and not exists (select 1 from field_entries);

insert into field_entries (business_id, entry_type, entry_date, latitude, longitude, employees, hours_worked, monthly_revenue, note, review_status, reviewed_at)
select b.id, 'business_metrics', v.entry_date::date, b.latitude + 0.002, b.longitude + 0.002, v.employees, v.hours, v.revenue, v.note, 'approved', now()
from (values
  ('malaita-coconut-oil',   '2026-11-18', 12, 1900, 4200.00, 'First overseas order shipped to Brisbane.'),
  ('gizo-solar-services',   '2026-11-10',  6,  880, 2100.00, 'Installed systems at two clinics this month.'),
  ('guadalcanal-seedlings', '2026-11-05',  8, 1100, 1300.00, 'Sold 3,000 seedlings at the Honiara market.')
) as v(slug, entry_date, employees, hours, revenue, note)
join businesses b on b.slug = v.slug
where b.latitude is not null
  and not exists (select 1 from field_entries where business_id is not null);
