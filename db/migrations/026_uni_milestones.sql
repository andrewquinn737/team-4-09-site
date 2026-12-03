-- University Project Board: funding released at milestones, with a progress report at each.
-- When a team is accepted, staff agree milestones with them (what's due, by when, and how much
-- funding comes with it). The team sends a progress report at each milestone; staff paste it
-- in, and an admin releases that milestone's funding. Nothing is released without a report.
create table if not exists uni_milestones (
  id                  serial primary key,
  application_id      int not null references uni_applications(id) on delete cascade,
  title               text not null check (length(title) between 3 and 140),
  due_on              date,
  amount              numeric(10, 2) not null default 0 check (amount >= 0 and amount <= 1000000),
  status              text not null default 'planned' check (status in ('planned', 'report_in', 'released')),
  report              text check (report is null or length(report) <= 10000),
  report_received_at  timestamptz,
  report_logged_by    int references users(id) on delete set null,
  released_at         timestamptz,
  released_by         int references users(id) on delete set null,
  created_by          int references users(id) on delete set null,
  created_at          timestamptz not null default now(),
  -- A released milestone always has its report and who released it.
  check (status <> 'released' or (report is not null and released_at is not null)),
  check (status = 'planned' or report is not null)
);
create index if not exists uni_milestones_app_idx on uni_milestones (application_id, due_on nulls last, id);
