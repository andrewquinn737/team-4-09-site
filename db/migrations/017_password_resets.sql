-- Forgot password: one-time links to set a new password.
-- Only a SHA-256 hash of each link's secret is stored, so nobody reading the database
-- (including the admin SQL box) can use a link. Links expire and work once.
create table if not exists password_resets (
  id           serial primary key,
  user_id      int not null references users(id) on delete cascade,
  token_hash   text not null unique,
  created_at   timestamptz not null default now(),
  expires_at   timestamptz not null,
  used_at      timestamptz,
  requested_ip text,
  made_by      int references users(id) on delete set null  -- an admin who made the link for someone, or null (asked by email)
);
create index if not exists password_resets_user_idx on password_resets (user_id);
revoke all on password_resets from srca_readonly;

-- The email log records that a reset email went out (never the link itself).
alter table email_outbox drop constraint if exists email_outbox_kind_check;
alter table email_outbox add constraint email_outbox_kind_check
  check (kind in ('auto_reply', 'staff_notice', 'newsletter', 'test', 'donation_receipt', 'password_reset'));
