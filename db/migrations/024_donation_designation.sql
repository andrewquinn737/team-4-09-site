-- NULL preserves the distinction for older gifts with no recorded donor preference.
alter table donations add column if not exists designation text
  check (designation in ('where-needed-most', 'education', 'basic-needs', 'job-creation'));
