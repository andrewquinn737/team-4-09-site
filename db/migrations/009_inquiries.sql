-- 009 Inquiries and a lite CRM (brief: "Lite CRM" + "Inquiry form").
-- One CONTACT per email address (repeat submitters are matched by email, case-insensitive);
-- each form submission is an INQUIRY on that contact. Multi-select answers (pillars,
-- kinds of support) get their own linking tables instead of comma lists (3NF).
-- Status and owner live on the contact, the relationship staff move through:
--   New -> Contacted -> In conversation -> Partner/Donor -> Closed

create table if not exists contacts (
  id               serial primary key,
  email            text not null check (email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  name             text not null,
  phone            text,
  organization     text,
  org_role         text,
  country          text not null,
  us_state         text,
  status           text not null default 'new'
                   check (status in ('new', 'contacted', 'in_conversation', 'partner_donor', 'closed')),
  owner_id         int references users(id) on delete set null,
  newsletter       boolean not null default false,
  consent_at       timestamptz not null,          -- when they agreed to be contacted
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  last_inquiry_at  timestamptz not null default now()
);
create unique index if not exists contacts_email_lower_idx on contacts (lower(email));
create index if not exists contacts_status_idx on contacts (status);
create index if not exists contacts_owner_idx on contacts (owner_id);

create table if not exists inquiries (
  id                 serial primary key,
  contact_id         int not null references contacts(id) on delete cascade,
  inquiry_type       text not null check (inquiry_type in ('donor', 'funder', 'university', 'business', 'volunteer', 'other')),
  giving_range       text check (giving_range in ('under_100', '100_499', '500_999', '1000_4999', '5000_24999', '25000_plus')),
  university_program text,
  message            text not null check (length(message) between 1 and 5000),
  source_page        text,
  ip_hash            text,                        -- hashed, never the raw address; used only for rate limiting
  submitted_at       timestamptz not null default now(),
  first_response_at  timestamptz                  -- set the first time staff act on the contact
);
create index if not exists inquiries_contact_idx on inquiries (contact_id);
create index if not exists inquiries_ip_time_idx on inquiries (ip_hash, submitted_at);
create index if not exists inquiries_unanswered_idx on inquiries (submitted_at) where first_response_at is null;

create table if not exists inquiry_pillars (
  inquiry_id int not null references inquiries(id) on delete cascade,
  pillar_id  int not null references pillars(id) on delete cascade,
  primary key (inquiry_id, pillar_id)
);

create table if not exists inquiry_support (
  inquiry_id   int not null references inquiries(id) on delete cascade,
  support_type text not null check (support_type in ('funding', 'student_projects', 'mentoring', 'expertise', 'in_kind')),
  primary key (inquiry_id, support_type)
);

-- Staff notes on a contact.
create table if not exists contact_notes (
  id         serial primary key,
  contact_id int not null references contacts(id) on delete cascade,
  author_id  int references users(id) on delete set null,
  body       text not null check (length(body) between 1 and 5000),
  created_at timestamptz not null default now()
);
create index if not exists contact_notes_contact_idx on contact_notes (contact_id, created_at desc);

-- Additional people at the same organization (brief: "add ... additional contacts").
create table if not exists contact_people (
  id         serial primary key,
  contact_id int not null references contacts(id) on delete cascade,
  name       text not null,
  email      text,
  phone      text,
  role       text,
  created_at timestamptz not null default now()
);

-- Emails the system owes people: the auto-reply to the submitter and the notice to the
-- assigned staff member. They wait here until an email service (e.g. Amazon SES with
-- SPF/DKIM/DMARC on SRCA's domain) sends them, so nothing is lost before that exists.
create table if not exists email_outbox (
  id         serial primary key,
  kind       text not null check (kind in ('auto_reply', 'staff_notice')),
  to_email   text not null,
  subject    text not null,
  body       text not null,
  inquiry_id int references inquiries(id) on delete set null,
  status     text not null default 'queued' check (status in ('queued', 'sent', 'failed')),
  created_at timestamptz not null default now(),
  sent_at    timestamptz
);
create index if not exists email_outbox_status_idx on email_outbox (status, created_at);

-- Business days between two dates (Mon-Fri), for the "no reply in 5 business days" flag.
create or replace function business_days_between(d1 date, d2 date) returns int
language sql immutable as $$
  select count(*)::int from generate_series(d1 + 1, d2, interval '1 day') as g(day)
  where extract(isodow from g.day) < 6
$$;

grant select on contacts, inquiries, inquiry_pillars, inquiry_support, contact_notes, contact_people, email_outbox to srca_readonly;
