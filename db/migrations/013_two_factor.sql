-- Two-step sign-in for the admin site. After the password, staff confirm with one of:
--   a passkey (fingerprint, face, device PIN or security key, through WebAuthn),
--   a 6-digit code from an authenticator app (TOTP), or
--   a one-time recovery code (if the phone or key is lost).
-- None of these tables is shown in Admin > Database or readable by srca_readonly.

-- Authenticator app: the shared secret, encrypted with a key derived from the session secret.
alter table users add column if not exists totp_secret     text;
alter table users add column if not exists totp_enabled_at timestamptz;
alter table users add column if not exists totp_last_step  bigint;  -- stops a code being used twice

create table if not exists user_passkeys (
  id            serial primary key,
  user_id       int not null references users(id) on delete cascade,
  credential_id text not null unique,          -- base64url, from the authenticator
  public_key    bytea not null,
  counter       bigint not null default 0,
  transports    text[] not null default '{}',
  device_type   text,                          -- 'singleDevice' or 'multiDevice' (synced passkey)
  backed_up     boolean not null default false,
  name          text not null check (length(name) between 1 and 60),
  created_at    timestamptz not null default now(),
  last_used_at  timestamptz
);
create index if not exists user_passkeys_user_idx on user_passkeys (user_id);

create table if not exists user_recovery_codes (
  id         serial primary key,
  user_id    int not null references users(id) on delete cascade,
  code_hash  text not null,                    -- SHA-256 of the code; codes are random, 50 bits each
  used_at    timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists user_recovery_codes_user_idx on user_recovery_codes (user_id);

-- Changes to someone's sign-in security are recorded in Admin > Database > audit log.
alter table audit_log drop constraint if exists audit_log_action_check;
alter table audit_log add constraint audit_log_action_check
  check (action in ('create', 'update', 'delete', 'query', 'export', 'approve', 'reject', 'resolve', 'revoke', 'connect', 'disconnect',
                    'add_passkey', 'remove_passkey', 'add_authenticator', 'remove_authenticator', 'new_recovery_codes', 'reset_2fa'));
