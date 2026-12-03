-- 022 CRM replies, spam flags, AI triage and newsletter double opt-in.
--  * Staff can reply to a contact from the admin; each reply is logged (contact_replies)
--    and sent through the email queue as kind 'staff_reply'.
--  * Each inquiry gets a spam score (lib/spam.js) and, when the AI assistant is switched on,
--    an AI summary (ai_triage). A contact whose first message looked like spam is marked
--    spam so it stays out of the inbox counts until someone says it isn't.
--  * Newsletter sign-ups must click a confirmation link first (newsletter_confirmed_at).
--    People already subscribed before this change count as confirmed.

alter table inquiries add column if not exists spam_score   int not null default 0;
alter table inquiries add column if not exists spam_reasons text[] not null default '{}';
alter table inquiries add column if not exists ai_triage    jsonb;
alter table inquiries add column if not exists ai_triaged_at timestamptz;

alter table contacts add column if not exists is_spam boolean not null default false;
alter table contacts add column if not exists newsletter_confirmed_at timestamptz;
update contacts set newsletter_confirmed_at = coalesce(newsletter_confirmed_at, updated_at)
  where newsletter and unsubscribed_at is null and newsletter_confirmed_at is null;

create table if not exists contact_replies (
  id          serial primary key,
  contact_id  int not null references contacts(id) on delete cascade,
  user_id     int references users(id) on delete set null,
  to_email    text not null,
  subject     text not null,
  body        text not null,
  email_id    int references email_outbox(id) on delete set null,
  ai_drafted  boolean not null default false,
  created_at  timestamptz not null default now()
);
create index if not exists contact_replies_contact_idx on contact_replies (contact_id, created_at desc);

alter table email_outbox drop constraint if exists email_outbox_kind_check;
alter table email_outbox add constraint email_outbox_kind_check
  check (kind in ('auto_reply', 'staff_notice', 'newsletter', 'test', 'donation_receipt', 'password_reset', 'staff_reply', 'newsletter_confirm'));
create index if not exists email_outbox_kind_to_idx on email_outbox (kind, lower(to_email), created_at desc);

-- Admins can open the field app from the admin site: a one-time hand-off code (a field_devices
-- row with handoff = true that expires in 2 minutes) is swapped for a normal device token.
alter table field_devices add column if not exists handoff boolean not null default false;
