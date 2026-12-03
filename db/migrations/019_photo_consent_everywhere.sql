-- Photos used directly by the page templates (pillar banners and cards) are now recorded
-- here too, so the consent check covers every photo on the public site. Both show
-- children, and SRCA hasn't confirmed guardian consent, so the site hides them and shows
-- a photo without children instead until consent is recorded (Admin > Database > Photos).
insert into photos (file, alt_text, caption, pillar_id, placement, shows_children, consent_given_by, consent_recorded_on, guardian_consent, consent_note, sort_order)
select v.file, v.alt_text, v.caption, p.id, v.placement, true, 'SRCA (supplied to the student team for the website)', date '2026-12-01', false,
       'Shows children: confirm guardian consent with SRCA before showing.', 0
from (values
  ('banner-education.jpg', 'SRCA visitors with a large group of students in green school uniforms', 'Education banner', 'education', 'banner'),
  ('pillar-education.jpg', 'Students in green uniforms in a classroom with their teacher', 'Education card', 'education', 'card')
) as v(file, alt_text, caption, pillar_slug, placement)
left join pillars p on p.slug = v.pillar_slug
on conflict (file) do nothing;
