-- 005 Match the team's mockups: SRCA = Solomon Rise & Care Association, with three
-- pillars (Education, Basic Needs, Job Creation) and a "Recent updates" feed.

-- Pillars get a subtitle, a one-sentence goal (the "Our goal" box) and a color theme.
alter table pillars add column if not exists subtitle text;
alter table pillars add column if not exists goal_statement text;
alter table pillars add column if not exists theme text not null default 'teal';
do $$ begin
  alter table pillars add constraint pillars_theme_check check (theme in ('teal', 'coral', 'green'));
exception when duplicate_object then null; end $$;

update pillars set name = 'Education', subtitle = null, icon = 'book', theme = 'teal', sort_order = 1,
  summary = 'Supporting learning opportunities for children and young people in our partner communities.',
  goal_statement = 'To expand access to quality, inclusive learning opportunities for all.',
  goals = 'Raise school attendance in partner communities; train local teachers every year; open solar-powered learning centers'
where slug = 'education';

update pillars set slug = 'basic-needs', name = 'Basic Needs', subtitle = 'Water and Shelter', icon = 'home', theme = 'coral', sort_order = 2,
  summary = 'Helping households meet essential needs, including food, clean water and safe shelter.',
  goal_statement = 'To help more communities access clean water and safe, appropriate shelter.',
  goals = 'Bring safe drinking water to partner villages; repair and strengthen homes and community buildings; train village committees to maintain what is built'
where slug = 'health-water';

update pillars set slug = 'job-creation', name = 'Job Creation', subtitle = 'Local Businesses, Skills and Employment', icon = 'users', theme = 'green', sort_order = 3,
  summary = 'Creating and supporting livelihood opportunities that strengthen community resilience.',
  goal_statement = 'To increase access to skills, business support and decent employment in our communities.',
  goals = 'Launch community-owned businesses that become self-sustaining; train young people in trades; grow household income'
where slug = 'livelihoods';

-- The sample Environment pillar isn't in the mockups: remove it and its sample projects.
delete from field_entries where project_id in (
  select pr.id from projects pr join pillars p on p.id = pr.pillar_id where p.slug = 'environment');
delete from projects where pillar_id in (select id from pillars where slug = 'environment');
delete from pillars where slug = 'environment';

-- Organization name and the mockups' wording.
insert into site_text (key, value) values
  ('org_name', 'Solomon Rise & Care Association'),
  ('tagline', 'Local opportunity. Stronger communities.'),
  ('mission', 'We work with communities across the Solomon Islands to improve education, meet basic needs, and create local jobs that help people and communities thrive.'),
  ('footer_tagline', 'People. Opportunity. Stronger Solomon Islands.'),
  ('footer_blurb', 'A community-focused nonprofit working with people across the Solomon Islands.')
on conflict (key) do update set value = excluded.value, updated_at = now();

-- Recent updates: short news items for Home and Our Work. (Full stories with photo
-- consent arrive with site management.) "art" picks an illustration until real
-- photos with recorded consent are uploaded.
create table if not exists updates (
  id           serial primary key,
  title        text not null,
  summary      text not null,
  pillar_id    int references pillars(id) on delete set null,
  art          text not null default 'education' check (art in ('education', 'basic-needs', 'job-creation', 'islands')),
  published_on date not null default current_date
);

insert into updates (title, summary, pillar_id, art, published_on)
select v.title, v.summary, p.id, v.art, v.published_on::date
from (values
  ('Community and school team up on classroom upgrade', 'Students, parents and local volunteers worked together to improve a classroom at a partner school in Auki.', 'education', 'education', '2026-11-24'),
  ('Training brings new opportunities', 'A youth training program in Honiara is building practical skills for work and small business.', 'job-creation', 'job-creation', '2026-11-18'),
  ('Improving water access in the community', 'Work is progressing with community partners to improve access to safe water in Makira.', 'basic-needs', 'basic-needs', '2026-11-09')
) as v(title, summary, pillar_slug, art, published_on)
left join pillars p on p.slug = v.pillar_slug
where not exists (select 1 from updates);
