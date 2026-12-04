-- University Project Board: what a team achieved at each milestone, written by staff for the
-- public project page. The progress report itself stays internal; only this short summary is
-- shown, and only once an admin has approved the milestone (released its funding).
alter table uni_milestones add column if not exists public_summary text
  check (public_summary is null or length(public_summary) <= 600);
