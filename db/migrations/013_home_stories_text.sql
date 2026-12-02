-- 013 Home page "Success stories" text, editable by staff in Admin > Site content.
-- "on conflict do nothing" keeps any wording staff have already changed.
insert into site_text (key, value) values
  ('home_stories_heading', 'Real change, one community at a time.'),
  ('home_stories_text', 'From installing water systems and repairing family homes to training teachers in Gizo and teaching small-business skills in Honiara, our local teams are changing lives across the Solomon Islands.')
on conflict (key) do nothing;
