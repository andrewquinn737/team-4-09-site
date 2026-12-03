-- Where a field entry's location came from:
--   gps      = the phone's GPS on site (the normal case)
--   project  = no GPS fix, so the project's saved location was used (approximate)
--   business = same, for an SRCA business
-- Lets staff save an entry indoors or with no satellite fix, while reviewers can
-- still tell an on-site GPS reading from the fallback.
alter table field_entries add column if not exists location_source text not null default 'gps';
do $$ begin
  alter table field_entries add constraint field_entries_location_source_check
    check (location_source in ('gps', 'project', 'business'));
exception when duplicate_object then null; end $$;
