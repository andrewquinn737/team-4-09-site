-- Online gifts through Stripe Checkout (card, Apple Pay, Google Pay). Card details never reach
-- this server: donors pay on Stripe's page, and Stripe tells us the result (webhook).
-- One row per payment: a monthly gift adds a new row (parent_id = the first gift) every month.
create table if not exists donations (
  id                    serial primary key,
  amount_cents          int not null check (amount_cents >= 100),        -- the gift itself
  fee_cover_cents       int not null default 0 check (fee_cover_cents >= 0), -- extra the donor added for card fees
  currency              text not null default 'usd',
  frequency             text not null check (frequency in ('one_time', 'monthly')),
  status                text not null default 'pending'
                        check (status in ('pending', 'paid', 'failed', 'refunded', 'canceled')),
  donor_name            text not null check (length(donor_name) between 1 and 120),
  donor_email           text not null check (donor_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  donor_country         text,
  newsletter            boolean not null default false,
  giving_level_id       int references giving_levels(id) on delete set null,
  campaign_id           int references campaigns(id) on delete set null,
  contact_id            int references contacts(id) on delete set null,
  parent_id             int references donations(id) on delete set null,
  checkout_session_id   text unique,
  payment_intent_id     text,
  subscription_id       text,
  invoice_id            text unique,
  subscription_ended_at timestamptz,
  livemode              boolean,
  referral_source       text,
  created_at            timestamptz not null default now(),
  paid_at               timestamptz,
  updated_at            timestamptz not null default now()
);
create index if not exists donations_status_idx on donations (status, paid_at desc);
create index if not exists donations_subscription_idx on donations (subscription_id);
create index if not exists donations_payment_intent_idx on donations (payment_intent_id);

-- Stripe can send the same event more than once; each is handled once.
create table if not exists stripe_events (
  id          text primary key,
  type        text not null,
  received_at timestamptz not null default now()
);

alter table email_outbox drop constraint if exists email_outbox_kind_check;
alter table email_outbox add constraint email_outbox_kind_check
  check (kind in ('auto_reply', 'staff_notice', 'newsletter', 'test', 'donation_receipt'));

grant select on donations, stripe_events to srca_readonly;
