-- 006 Real SRCA content and photos, from the materials SRCA shared with the student team
-- (Company Profile, Founders Bio and field photos). Replaces the sample placeholders.

-- ---------------------------------------------------------------- Site text
insert into site_text (key, value) values
  ('motto', 'Rising Together, Caring Forever'),
  ('vision', 'To uplift families in the Solomon Islands by bridging the gap between need and opportunity, empowering lives of dignity, faith, and self-reliance.'),
  ('mission', 'We serve vulnerable families and communities across the Solomon Islands through education support, safe homes, clean water and humanitarian aid, one family at a time.'),
  ('history', 'Corey and Janis Lindley founded Solomon Rise & Care Association with the support of local Solomon Islander citizens, to address the humanitarian needs they saw while living in the Solomon Islands on an 18-month mission for The Church of Jesus Christ of Latter-day Saints. They continue to fund its work today. Needs are identified locally, through Church leaders, Relief Society sisters and ministering assignments, and projects employ local people, so each one provides both a livelihood and service.'),
  ('legal_status', 'Solomon Rise & Care Association is registered in the Solomon Islands under the Charitable Trust Act (CT 134 of 2026). It operates as a non-profit, with all resources directed toward humanitarian and educational support.'),
  ('where_money_goes', 'SRCA is funded primarily by the Lindley Family of the United States, supplemented by other donors and potential Church grants. We use cash-based accounting, submit monthly reports to donors and authorities, and review and approve every expenditure.'),
  ('footer_blurb', 'A Solomon Islands charitable trust serving families through education, safe homes, clean water and humanitarian aid.'),
  ('contact_address', 'Unit F, ACE Compound, Kukum Highway, Honiara, Solomon Islands'),
  ('contact_postal', 'PO Box 739, Honiara, Solomon Islands'),
  ('contact_phones', '+677 715 0132 · +677 756 6868'),
  ('contact_email', 'solomonriseandcare@gmail.com'),
  ('core_values', 'Faith in Action|Every effort is rooted in gospel-centred service.;Compassion|We listen with empathy and act with respect.;Integrity|Honesty and accountability guide all decisions.;Self-Reliance|We build capacity for families to sustain their own progress.;Family-Centred Support|Strong families are the foundation of strong communities.')
on conflict (key) do update set value = excluded.value, updated_at = now();

-- ---------------------------------------------------------------- Pillars (program areas)
update pillars set
  summary = 'Tuition, uniforms, books and mentoring so every child, from nursery to Form 7, has the chance to learn and grow.',
  goal_statement = 'To expand educational sponsorships so more children and youth can stay in school.',
  goals = 'Pay tuition fees for children and youth from nursery to Form 7; supply uniforms, books and school essentials for families in genuine need; mentor students toward academic success; support access to higher education and vocational training'
where slug = 'education';

update pillars set
  summary = 'Safe, dignified homes and clean water: housing repairs, water tanks, sinks and sanitation facilities.',
  goal_statement = 'To ensure every family has safe drinking water and a safe, clean and liveable home.',
  goals = 'Repair homes for widows, the elderly and single parents; reinforce homes against natural disasters; supply water tanks and washing sinks; promote hygiene and sanitation to prevent disease'
where slug = 'basic-needs';

update pillars set
  summary = 'Local jobs on every project, plus small business classes that build skills and self-reliance.',
  goal_statement = 'To build capacity so families can sustain their own progress.',
  goals = 'Employ local people on SRCA projects; run small business classes; support vocational training; establish sustainable funding for long-term impact'
where slug = 'job-creation';

-- ---------------------------------------------------------------- People and partners
delete from people where name like '%(sample)%';
insert into people (name, title, bio, group_name, email, sort_order)
select * from (values
  ('Corey & Janis Lindley', 'Founders', 'Corey and Janis have spent decades helping families around the world build lives of dignity and self-reliance. After serving an 18-month mission in the Solomon Islands, they founded SRCA with local Solomon Islanders and continue to fund its work. They have 8 children and 31 grandchildren.', 'leadership', null::text, 1),
  ('SRCA Office, Honiara', 'Questions, partnerships and donations', 'Unit F, ACE Compound, Kukum Highway, Honiara. Phone +677 715 0132 or +677 756 6868.', 'contact', 'solomonriseandcare@gmail.com', 1)
) as v(name, title, bio, group_name, email, sort_order)
where not exists (select 1 from people where name = 'Corey & Janis Lindley');

delete from partners where name like '%(sample)%' or name = 'Sample State University';
insert into partners (name, kind, website, since_year)
select * from (values
  ('The Lindley Family', 'funder', null::text, null::int),
  ('The Church of Jesus Christ of Latter-day Saints', 'ngo', 'https://www.churchofjesuschrist.org', null::int)
) as v(name, kind, website, since_year)
where not exists (select 1 from partners where name = 'The Lindley Family');

-- ---------------------------------------------------------------- Photos with consent
-- Every photo records where it came from and who gave consent, and can be withdrawn
-- (status = 'withdrawn' removes it from the public site). Photos showing children need
-- a guardian's consent: guardian_consent stays false until SRCA confirms it, so the
-- admin site can list exactly which photos still need it before launch.
create table if not exists photos (
  id                    serial primary key,
  file                  text not null unique,          -- under /img/photos/
  alt_text              text not null,                 -- describes the photo for screen readers
  caption               text,
  pillar_id             int references pillars(id) on delete set null,
  placement             text not null default 'gallery' check (placement in ('gallery', 'about', 'banner', 'card', 'hero', 'update')),
  shows_children        boolean not null default false,
  consent_given_by      text,                          -- who gave consent
  consent_recorded_on   date,                          -- when
  guardian_consent      boolean not null default false,
  status                text not null default 'published' check (status in ('published', 'withdrawn')),
  consent_note          text,
  sort_order            int not null default 0,
  created_at            timestamptz not null default now()
);

-- Recorded honestly: SRCA supplied these photos for the website (Box folder "Solomon Rises
-- materials to share with students"). Guardian consent for children is NOT yet confirmed.
insert into photos (file, alt_text, caption, pillar_id, placement, shows_children, consent_given_by, consent_recorded_on, guardian_consent, consent_note, sort_order)
select v.file, v.alt_text, v.caption, p.id, v.placement, v.kids, 'SRCA (supplied to the student team for the website)', date '2026-12-01', false,
       case when v.kids then 'Shows children: confirm guardian consent with SRCA before launch.' end, v.sort_order
from (values
  ('g-education-class.jpg',    'Students in green uniforms seated in an open-air classroom', 'Classroom support in a partner community', 'education', 'gallery', true, 1),
  ('g-education-students.jpg', 'A large group of students in green uniforms with SRCA visitors', 'Students supported through educational sponsorships', 'education', 'gallery', true, 2),
  ('g-home-before.jpg',        'A damaged home with patched, rusting metal walls before repair', 'Home repair: before', 'basic-needs', 'gallery', false, 1),
  ('g-home-after.jpg',         'The same family home after repair, with bright blue walls and a new porch', 'Home repair: after', 'basic-needs', 'gallery', false, 2),
  ('g-home-construction.jpg',  'A new timber house frame going up among banana trees', 'Home construction underway', 'basic-needs', 'gallery', false, 3),
  ('g-wash-station.jpg',       'A new blue water tank and concrete washing station beside a home', 'A new WASH (water, sanitation and hygiene) station', 'basic-needs', 'gallery', false, 4),
  ('g-completed-sink.jpg',     'A completed concrete washing sink outside a home', 'A completed washing sink', 'basic-needs', 'gallery', false, 5),
  ('g-new-bathroom.jpg',       'A newly built bathroom with a toilet and shower', 'A new bathroom', 'basic-needs', 'gallery', false, 6),
  ('g-water-tank-team.jpg',    'An installation crew in front of a newly installed water tank', 'Water tank installation crew', 'basic-needs', 'gallery', false, 7),
  ('g-water-tank-family.jpg',  'A family gathered beside their new blue water tank', 'A family with their new water tank', 'basic-needs', 'gallery', true, 8),
  ('g-water-install.jpg',      'Workers laying pipe and concrete blocks for a water system', 'Installing a water system', 'basic-needs', 'gallery', false, 9),
  ('g-business-class.jpg',     'Adults around a table taking notes in a small business class', 'Small business class', 'job-creation', 'gallery', false, 1),
  ('g-project-crew.jpg',       'A local work crew in high-visibility shirts at a project site', 'Local crews are employed on every project', 'job-creation', 'gallery', false, 2),
  ('about-founders.jpg',       'Corey and Janis Lindley with a large group of community members', 'Corey & Janis Lindley with community members', null, 'about', true, 1),
  ('about-office-team.jpg',    'The SRCA office team gathered together in the Honiara office', 'Our office team in Honiara', null, 'about', false, 2),
  ('about-field-officers.jpg', 'Two SRCA field officers in uniform polo shirts', 'SRCA field officers', null, 'about', false, 3)
) as v(file, alt_text, caption, pillar_slug, placement, kids, sort_order)
left join pillars p on p.slug = v.pillar_slug
on conflict (file) do nothing;

-- ---------------------------------------------------------------- Recent updates with photos
alter table updates add column if not exists photo text;   -- under /img/photos/; falls back to the illustration
delete from updates where title in ('Community and school team up on classroom upgrade', 'Training brings new opportunities', 'Improving water access in the community');
insert into updates (title, summary, pillar_id, art, photo, published_on)
select v.title, v.summary, p.id, v.art, v.photo, v.published_on::date
from (values
  ('New water tanks installed', 'Local crews installed new water tanks and washing stations so more families have safe water close to home.', 'basic-needs', 'basic-needs', 'update-water-tank.jpg', '2026-11-24'),
  ('A family home, repaired', 'A home with failing walls was rebuilt into a safe, dignified place for the family to live.', 'basic-needs', 'basic-needs', 'update-home-repair.jpg', '2026-11-18'),
  ('Small business classes', 'Community members are learning practical skills to start and run small businesses.', 'job-creation', 'job-creation', 'update-business-class.jpg', '2026-11-09')
) as v(title, summary, pillar_slug, art, photo, published_on)
left join pillars p on p.slug = v.pillar_slug
where not exists (select 1 from updates where title = 'New water tanks installed');
