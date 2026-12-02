-- 011 Turning attention into sponsors: the Give page, shareable result pages,
-- ready-to-post drafts for social media, and real email sending (Amazon SES).

-- ---------------------------------------------------------------- Give page
-- What a gift does, shown as cards on /give. Staff edit them in Admin > Database.
create table if not exists giving_levels (
  id          serial primary key,
  amount      int not null check (amount > 0),        -- US dollars
  title       text not null,
  description text not null,
  pillar_id   int references pillars(id) on delete set null,
  sort_order  int not null default 0,
  active      boolean not null default true
);

-- A fundraising goal with a progress bar on /give and the Home page. Only "active"
-- campaigns are shown. Staff update the raised amount as gifts arrive.
create table if not exists campaigns (
  id            serial primary key,
  title         text not null,
  summary       text,
  goal_amount   int not null check (goal_amount > 0),  -- US dollars
  raised_amount int not null default 0 check (raised_amount >= 0),
  donor_count   int not null default 0 check (donor_count >= 0),
  project_id    int references projects(id) on delete set null,
  ends_on       date,
  active        boolean not null default false,
  updated_at    timestamptz not null default now()
);

-- Starting giving levels. The wording says what a gift helps with, not exact costs;
-- SRCA should adjust the amounts and text to match its real budgets.
insert into giving_levels (amount, title, description, pillar_id, sort_order)
select v.amount, v.title, v.description, p.id, v.sort_order
from (values
  (25,  'School essentials',    'Helps a student with books, uniform items and school supplies.', 'education',    1),
  (75,  'Clean water at home',  'Goes toward a water tank or washing sink for a family.',          'basic-needs',  2),
  (150, 'A safer home',         'Helps repair a home for a widow, an elder or a single parent.',   'basic-needs',  3),
  (300, 'Local jobs',           'Pays local workers on a project and funds small business classes.', 'job-creation', 4)
) as v(amount, title, description, slug, sort_order)
join pillars p on p.slug = v.slug
where not exists (select 1 from giving_levels);

-- A draft campaign, hidden until staff set a real goal and switch it on.
insert into campaigns (title, summary, goal_amount, active)
select 'Water tanks for families', 'Every tank gives a family safe water at home and employs local builders.', 5000, false
where not exists (select 1 from campaigns);

-- How people give. Empty until SRCA decides; the page adapts to whatever is filled in.
--   give_online_url   a donation link (PayPal, Zeffy, Givebutter, a US partner charity...)
--   give_bank_details bank transfer details for people giving from the Solomon Islands
insert into site_text (key, value) values
  ('give_online_url', ''),
  ('give_online_label', 'Give online'),
  ('give_bank_details', ''),
  -- SRCA's Facebook Page (public link; change it here once the Page has a @username).
  ('facebook_url', 'https://www.facebook.com/profile.php?id=61597154520811'),
  ('give_intro', 'Every gift goes to work in Solomon Islands communities, led by local people. We report what it achieves with photos, places and numbers.')
on conflict (key) do nothing;

-- ---------------------------------------------------------------- Ready-to-post drafts
-- Approved field entries make the best social media posts. Staff mark one as posted
-- once it is on Facebook/Instagram, so the "ready to post" list stays short.
alter table field_entries add column if not exists posted_at timestamptz;
alter table field_entries add column if not exists posted_by int references users(id) on delete set null;

-- ---------------------------------------------------------------- Email (Amazon SES)
-- The outbox already queues the inquiry auto-reply and staff notice (migration 009).
-- lib/mailer.js now sends them. Newsletters go to contacts who ticked the box.
alter table email_outbox add column if not exists attempts int not null default 0;
alter table email_outbox add column if not exists last_error text;
alter table email_outbox add column if not exists contact_id int references contacts(id) on delete cascade;
alter table email_outbox add column if not exists unsubscribe_url text;
alter table email_outbox drop constraint if exists email_outbox_kind_check;
alter table email_outbox add constraint email_outbox_kind_check
  check (kind in ('auto_reply', 'staff_notice', 'newsletter', 'test'));

-- Each newsletter sent from Admin > Email (the emails themselves are in email_outbox).
create table if not exists newsletters (
  id          serial primary key,
  subject     text not null,
  body        text not null,
  recipients  int not null default 0,
  sent_by     int references users(id) on delete set null,
  created_at  timestamptz not null default now()
);
alter table email_outbox add column if not exists newsletter_id int references newsletters(id) on delete set null;

alter table contacts add column if not exists unsubscribed_at timestamptz;

grant select on giving_levels, campaigns, newsletters to srca_readonly;
