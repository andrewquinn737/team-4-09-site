-- 002 Sample content so every public page has something to show.
-- PLACEHOLDER: names, numbers and projects below are realistic examples, not SRCA's
-- real data. Staff replace them through the admin site (Phase 3) or SRCA provides them.

insert into site_text (key, value) values
  ('mission', 'SRCA partners with communities across the Solomon Islands to build lasting local capacity in education, health, livelihoods and the environment, and to grow community-owned businesses that sustain that work.'),
  ('tagline', 'Community-led change across the Solomon Islands'),
  ('history', 'SRCA began as a small group of Solomon Islanders and friends abroad who wanted to support community projects led by the people who live with the results. Over time it grew into a registered nonprofit that works alongside village committees, schools and local businesses in several provinces.'),
  ('legal_status', 'SRCA is a registered 501(c)(3) nonprofit organization in the United States (sample EIN 00-0000000), working with registered community partners in the Solomon Islands. Donations are tax-deductible to the extent allowed by law.'),
  ('where_money_goes', 'Most of every dollar goes directly to field programs and community businesses, with the rest covering administration and fundraising. Annual reports below break down spending by pillar.')
on conflict (key) do nothing;

insert into pillars (slug, name, summary, goals, icon, sort_order) values
  ('education', 'Education', 'Keeping children learning through school supplies, teacher training and community learning centers.',
   'Raise primary-school attendance in partner villages; train local teachers each year; open community learning centers with solar power.', 'book', 1),
  ('health-water', 'Health & Water', 'Clean water systems, sanitation and basic health training run by village committees.',
   'Bring safe drinking water to partner villages; train village health volunteers; reduce waterborne illness.', 'drop', 2),
  ('livelihoods', 'Livelihoods', 'Community businesses and skills training that create local jobs and income.',
   'Launch community-owned businesses that become self-sustaining; train young people in trades; grow household income.', 'tools', 3),
  ('environment', 'Environment', 'Protecting reefs, forests and gardens that communities depend on.',
   'Support community-managed marine areas; replant mangroves; promote climate-resilient gardening.', 'leaf', 4)
on conflict (slug) do nothing;

insert into projects (pillar_id, slug, name, province, summary, status, started_on, latitude, longitude)
select p.id, v.slug, v.name, v.province, v.summary, v.status, v.started_on::date, v.lat, v.lng
from (values
  ('education', 'auki-learning-center', 'Auki Community Learning Center', 'Malaita', 'A solar-powered learning center with books and tablets loaded with offline lessons.', 'active', '2024-03-01', -8.767600, 160.703400),
  ('education', 'gizo-teacher-training', 'Gizo Teacher Training', 'Western', 'Week-long training for primary teachers on literacy and numeracy.', 'active', '2023-08-15', -8.103000, 156.841900),
  ('health-water', 'kirakira-water', 'Kirakira Village Water System', 'Makira-Ulawa', 'Gravity-fed water supply with village-run maintenance committee.', 'completed', '2022-05-10', -10.454400, 161.920000),
  ('health-water', 'buala-health-volunteers', 'Buala Health Volunteers', 'Isabel', 'Training village volunteers in first aid, hygiene and maternal health basics.', 'active', '2024-01-20', -8.145000, 159.592000),
  ('livelihoods', 'honiara-youth-trades', 'Honiara Youth Trades Program', 'Guadalcanal', 'Carpentry, solar installation and small-engine repair for young adults.', 'active', '2023-02-01', -9.445600, 159.972900),
  ('environment', 'tulagi-mangroves', 'Tulagi Mangrove Replanting', 'Central', 'Community replanting of mangroves to protect the coastline and fish nurseries.', 'active', '2024-06-05', -9.103000, 160.150000),
  ('environment', 'choiseul-reef', 'Choiseul Community Reef Area', 'Choiseul', 'Supporting a locally managed marine area with village rangers.', 'planned', null, -6.714000, 156.397000)
) as v(pillar_slug, slug, name, province, summary, status, started_on, lat, lng)
join pillars p on p.slug = v.pillar_slug
on conflict (slug) do nothing;

insert into businesses (slug, name, what_it_does, province, started_on, people_employed, sustainability_pct, latitude, longitude) values
  ('malaita-coconut-oil', 'Malaita Virgin Coconut Oil', 'Presses virgin coconut oil from village coconuts and sells it in Honiara and overseas.', 'Malaita', '2022-09-01', 12, 70, -8.900000, 160.850000),
  ('gizo-solar-services', 'Gizo Solar Services', 'Installs and repairs small solar systems for homes, schools and clinics.', 'Western', '2023-04-15', 6, 45, -8.110000, 156.850000),
  ('guadalcanal-seedlings', 'Guadalcanal Garden Seedlings', 'Grows and sells vegetable seedlings and climate-resilient crop varieties.', 'Guadalcanal', '2024-02-01', 8, 25, -9.520000, 160.100000)
on conflict (slug) do nothing;

insert into people (name, title, bio, group_name, email, sort_order)
select * from (values
  ('Board Chair (sample)', 'Chair of the Board', 'Leads the board and oversees governance and annual audits.', 'board', null::text, 1),
  ('Board Treasurer (sample)', 'Treasurer', 'Oversees finances, budgets and the annual financial statements.', 'board', null::text, 2),
  ('Board Secretary (sample)', 'Secretary', 'Keeps board records and governance documents up to date.', 'board', null::text, 3),
  ('Executive Director (sample)', 'Executive Director', 'Leads SRCA staff in the US and coordinates with field teams.', 'leadership', null::text, 1),
  ('Field Coordinator (sample)', 'Solomon Islands Field Coordinator', 'Based in Honiara; works with village committees and field staff.', 'leadership', null::text, 2),
  ('Partnerships Contact (sample)', 'Partnerships & Donor Relations', 'Your first point of contact for donations, partnerships and university projects.', 'contact', 'partners@example.org', 1)
) as v(name, title, bio, group_name, email, sort_order)
where not exists (select 1 from people);

insert into partners (name, kind, website, since_year)
select * from (values
  ('Sample State University', 'university', null::text, 2023),
  ('Pacific Water Partners (sample)', 'ngo', null::text, 2022),
  ('Island Solar Co. (sample)', 'business', null::text, 2023),
  ('Ministry of Education (sample)', 'government', null::text, 2024)
) as v(name, kind, website, since_year)
where not exists (select 1 from partners);

insert into documents (title, category, year, url, sort_order)
select * from (values
  ('Annual Report 2025 (sample)', 'annual_report', 2025, '#', 1),
  ('Annual Report 2024 (sample)', 'annual_report', 2024, '#', 2),
  ('Bylaws (sample)', 'governance', null::int, '#', 3),
  ('Conflict of Interest Policy (sample)', 'governance', null::int, '#', 4),
  ('Audited Financial Statements 2025 (sample)', 'financial', 2025, '#', 5)
) as v(title, category, year, url, sort_order)
where not exists (select 1 from documents);
