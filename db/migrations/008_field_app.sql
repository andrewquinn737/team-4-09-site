-- 008 Field app: offline recording by field staff, resumable photo uploads with
-- per-person consent, conflict handling, and device logins.

-- Field staff get their own role. They can only use the field app (/field), never /admin.
alter table users drop constraint if exists users_role_check;
alter table users add constraint users_role_check check (role in ('admin', 'editor', 'viewer', 'field'));

-- Entries: versions for conflict detection, GPS accuracy, rejection reason, who edited last.
alter table field_entries add column if not exists version int not null default 1;
alter table field_entries add column if not exists updated_at timestamptz not null default now();
alter table field_entries add column if not exists updated_by int references users(id) on delete set null;
alter table field_entries add column if not exists device_id int;
alter table field_entries add column if not exists gps_accuracy_m numeric(8, 1) check (gps_accuracy_m >= 0);
alter table field_entries add column if not exists review_note text;

-- A phone signed in to the field app. The phone keeps a random token; only its SHA-256
-- hash is stored, so a database leak can't be used to sign in. Admins can revoke a lost phone.
create table if not exists field_devices (
  id            serial primary key,
  user_id       int not null references users(id) on delete cascade,
  token_hash    text not null unique,
  label         text not null default 'Phone',
  created_at    timestamptz not null default now(),
  last_seen_at  timestamptz not null default now(),
  expires_at    timestamptz not null default now() + interval '30 days',
  revoked_at    timestamptz
);
do $$ begin
  alter table field_entries add constraint field_entries_device_fk foreign key (device_id) references field_devices(id) on delete set null;
exception when duplicate_object then null; end $$;

-- Photos taken in the field. Uploaded in chunks; when every chunk has arrived the photo
-- is assembled and stored (S3 in production), and the chunks are deleted.
create table if not exists field_photos (
  id              serial primary key,
  client_uuid     uuid not null unique,              -- made on the phone: retries never duplicate
  entry_uuid      uuid not null references field_entries(client_uuid) on delete cascade,
  mime            text not null default 'image/jpeg' check (mime in ('image/jpeg', 'image/png', 'image/webp')),
  size_bytes      int not null check (size_bytes between 1 and 5000000),
  chunk_count     int not null check (chunk_count between 1 and 200),
  complete        boolean not null default false,
  storage_key     text,                              -- where the finished photo lives
  shows_children  boolean not null default false,
  created_at      timestamptz not null default now(),
  completed_at    timestamptz
);
create index if not exists field_photos_entry_idx on field_photos (entry_uuid);

create table if not exists field_photo_chunks (
  photo_id  int not null references field_photos(id) on delete cascade,
  idx       int not null check (idx >= 0),
  data      bytea not null,
  primary key (photo_id, idx)
);

-- Consent for each person shown in a photo. Children need a guardian's consent.
create table if not exists photo_consents (
  id                serial primary key,
  field_photo_id    int not null references field_photos(id) on delete cascade,
  person_name       text not null,
  consent_given     boolean not null,
  is_minor          boolean not null default false,
  guardian_name     text,
  guardian_consent  boolean not null default false,
  recorded_at       timestamptz not null default now(),
  check (not is_minor or (guardian_name is not null and guardian_consent))
);
create index if not exists photo_consents_photo_idx on photo_consents (field_photo_id);

-- When two people edit the same entry before syncing, the second edit doesn't overwrite
-- the first: both versions are kept here until someone chooses.
create table if not exists field_entry_conflicts (
  id               serial primary key,
  entry_id         int not null references field_entries(id) on delete cascade,
  base_version     int not null,          -- the version the incoming edit started from
  server_version   int not null,          -- the version already on the server
  server_data      jsonb not null,
  incoming_data    jsonb not null,
  submitted_by     int references users(id) on delete set null,
  device_id        int references field_devices(id) on delete set null,
  created_at       timestamptz not null default now(),
  resolved_at      timestamptz,
  resolved_by      int references users(id) on delete set null,
  resolution       text check (resolution in ('server', 'incoming', 'merged'))
);
create index if not exists field_entry_conflicts_open_idx on field_entry_conflicts (entry_id) where resolved_at is null;

-- The admin SQL box may read the field tables, except device tokens and raw photo chunks.
grant select on field_photos, photo_consents, field_entry_conflicts to srca_readonly;
revoke select on field_devices, field_photo_chunks from srca_readonly;
grant select (id, user_id, label, created_at, last_seen_at, expires_at, revoked_at) on field_devices to srca_readonly;

-- The audit log records field reviews and conflict choices too.
alter table audit_log drop constraint if exists audit_log_action_check;
alter table audit_log add constraint audit_log_action_check
  check (action in ('create', 'update', 'delete', 'query', 'export', 'approve', 'reject', 'resolve', 'revoke'));
