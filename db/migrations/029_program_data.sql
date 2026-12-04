-- 029 SR&C's real program data (SR&C program data, November 2026: the deck "Solomon Rise &
-- Care - BYU IS Students"), replacing the sample numbers seeded in 002 and 004.
--
-- Every value below lives in site_text, so staff can change it in Admin > Site content.
-- Rows are only inserted when missing (or when they still hold the old seeded wording),
-- so nothing a staff member has already edited is overwritten.

-- ---------------------------------------------------------------- Sample rows
-- The projects and businesses from 002 are made-up examples. They stay in the database for
-- the field app and admin demos, labeled "(sample)" there, but never reach the public site,
-- and neither do any field entries filed against them.
alter table projects add column if not exists is_sample boolean not null default false;
alter table businesses add column if not exists is_sample boolean not null default false;

update projects set is_sample = true where slug in (
  'auki-learning-center', 'gizo-teacher-training', 'kirakira-water', 'buala-health-volunteers',
  'honiara-youth-trades', 'tulagi-mangroves', 'choiseul-reef');
update businesses set is_sample = true where slug in (
  'malaita-coconut-oil', 'gizo-solar-services', 'guadalcanal-seedlings');

-- ---------------------------------------------------------------- Shared text
insert into site_text (key, value) values
  -- Headline numbers on Home (first three) and Impact (all), as "Number|Label;Number|Label".
  ('program_stats', '977|Children and youth kept in school this year;105|WASH stations built at members'' homes, serving 450+ people;110|Local employees;65|Widows and single mothers receiving food support;600+|Microloans provided to start small businesses'),
  ('program_stats_source', 'SR&C program data, November 2026.'),

  -- "Why the Solomon Islands" on About.
  ('country_facts', 'About 840K|People, about 75% rural, across nearly 1,000 islands;About $2,300|GDP per person, among the lowest in the Pacific;156th|Of 193 countries on the UN Human Development Index;61%|Live below $3.65 a day (last household survey);17%|Connected to the power grid;About 29%|Use the internet'),
  ('country_summary', 'The Solomon Islands is one of 44 countries the UN lists as "Least Developed". Over three quarters of workers live off subsistence farming and fishing.'),
  ('country_history', 'A British protectorate from 1893, the islands saw the Guadalcanal campaign of World War II in 1942–43 and became independent in 1978. "The Tensions" of 1998–2003 were followed by the RAMSI regional assistance mission from 2003 to 2017, and riots hit Honiara in 2021.'),
  ('country_sources', 'Sources: World Bank Country Diagnostic (2024), UNDP Human Development Report 2022, IMF, ITU (2024), UN DESA.'),

  -- Our businesses: SR&C-owned business pilots, as "Name|Stage|Description;...".
  ('business_pilots', 'Café and shave ice shop|6-month pilot|Led by the SR&C women''s team. We''re looking for a location such as Pematina Plaza or the port.;Farming and gardens|6-month pilot|Chickens, pigs and crops for local markets. Demand for poultry is high, and one supplier imports all the day-old chicks.;HER Project with World Vision|In discussion|Women would make and sell reusable sanitary pads, paired with menstrual health education for girls in Makira Province.')
on conflict (key) do nothing;

-- Funding: the deck says SR&C is funded mainly by Orchard Charities. Only replace the
-- 006 wording if no one has edited it since.
update site_text set value = 'SR&C is funded mainly by Orchard Charities to date, and plans to grow its donor base and generate its own revenue over time. We use cash-based accounting, submit monthly reports to donors and authorities, and review and approve every expenditure.', updated_at = now()
where key = 'where_money_goes'
  and value = 'SRCA is funded primarily by the Lindley Family of the United States, supplemented by other donors and potential Church grants. We use cash-based accounting, submit monthly reports to donors and authorities, and review and approve every expenditure.';

insert into partners (name, kind, website, since_year)
select 'Orchard Charities', 'funder', null, null
where not exists (select 1 from partners where name = 'Orchard Charities');

-- ---------------------------------------------------------------- Page wording
-- Keys are the t("…") keys in the templates, so these show in the site editor.
insert into site_text (key, value) values
  -- About: who SR&C serves and how needs are found.
  ('about.story-local-work', 'SR&C serves members of The Church of Jesus Christ of Latter-day Saints in the Solomon Islands, and others in the community when Church leaders direct. Local Church leaders, Relief Society sisters and ministering visits identify the families most in need, and a local team based in Honiara carries out the work.'),

  -- Education
  ('pillar.edu-school-fees-and-the-cost', 'In the Solomon Islands, families pay school fees. Without help, many children can''t attend school at all.'),
  ('pillar.edu-srca-supports-learners-from-nursery', 'This year SR&C is keeping 977 children and youth in school by paying their fees from nursery through Form 7, the local equivalent of K–12. SR&C is an authorized provider of Church P-13 education funds, and also gives uniforms, books, supplies and mentoring to students from families with no income.'),
  ('pillar.edu-srca-helps-families-cover-tuition', 'SR&C pays school fees from nursery through Form 7 and is an authorized provider of Church P-13 education funds. Families with no income also receive uniforms, books and supplies, and mentors encourage students'' academic and spiritual growth.'),
  ('pillar.edu-takeaway', '977 children and youth in school this year'),

  -- Basic needs
  ('pillar.needs-srca-repairs-homes-for-widows', 'SR&C fixes and rebuilds homes for widows, the elderly and single parents, brings safe water and sanitation to members'' homes, and gives food to 65 widows and single mothers who have no way to earn a living and no family to help.'),
  ('pillar.needs-a-family-s-home-with', 'SR&C fixes and rebuilds homes for widows, the elderly and single parents, and reinforces homes against cyclones and other disasters. Local SR&C crews do the building, so this work also creates jobs.'),
  ('pillar.needs-local-crews-install-water-tanks', 'Each WASH station is built at a member''s home and includes a water tank, toilet, shower and sink, giving families safe water and sanitation close to home. Local SR&C crews build them.'),
  ('pillar.needs-safe-water-closer-to-home', '105 WASH stations serving 450+ people'),

  -- Job creation
  ('pillar.jobs-srca-hires-local-people-on', 'SR&C employs 110 local people. Jobs are scarce: about 9,000 young Solomon Islanders enter the job market each year, but only about 2,100 formal jobs are created (World Bank, Solomon Islands Economic Update, June 2026).'),
  ('pillar.jobs-hands-on-work-and-small', 'SR&C has provided more than 600 microloans to start small businesses, and learned from them: most borrowers had never held a job, and business money often went to family needs. So the new model is a job first, then a business.'),
  ('pillar.jobs-community-members-learn-practical-skills', 'Microloans went to members who had taken the Church''s Starting and Growing a Business class, but most of the businesses didn''t succeed. Now SR&C is piloting its own businesses, so people gain work experience before they start their own.'),
  ('pillar.jobs-takeaway', '600+ microloans provided'),

  -- Our businesses
  ('businesses.hero-title', 'A job first, then a business.'),
  ('businesses.hero-lead', 'After more than 600 microloans, SR&C learned that most borrowers had never held a job. Now SR&C is starting its own businesses, so people gain work experience first.')
on conflict (key) do nothing;
