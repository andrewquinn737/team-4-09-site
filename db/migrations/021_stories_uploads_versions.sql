-- Story editor, file uploads and version history.
--
-- site_files: photos and PDFs uploaded in the admin. They live in the database, not on the
-- web server's disk, because Elastic Beanstalk replaces servers (and wipes their disks) on
-- every deploy. Photos are resized in the browser first (at most 1600px, about 300 KB), and
-- PDFs are capped at 15 MB, so this stays small. They're served at the same addresses as the
-- built-in files: /img/photos/<name> for photos and /files/<name> for documents.
create table if not exists site_files (
  id           serial primary key,
  name         text not null unique check (name ~ '^[a-z0-9][a-z0-9._-]{2,120}$'),
  kind         text not null check (kind in ('photo', 'document')),
  mime         text not null check (mime in ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')),
  bytes        bytea not null,
  size_bytes   int not null check (size_bytes between 1 and 15000000),
  original_name text,
  uploaded_by  int references users(id) on delete set null,
  created_at   timestamptz not null default now()
);

-- Stories: a full story text, drafts, and who changed them.
alter table updates add column if not exists body text not null default '';
alter table updates add column if not exists photo_alt text;
alter table updates add column if not exists status text not null default 'published';
do $$ begin
  alter table updates add constraint updates_status_check check (status in ('draft', 'published'));
exception when duplicate_object then null; end $$;
alter table updates add column if not exists created_by int references users(id) on delete set null;
alter table updates add column if not exists updated_by int references users(id) on delete set null;
alter table updates add column if not exists updated_at timestamptz not null default now();

-- Photos: who uploaded one (null for the photos that came with the site).
alter table photos add column if not exists uploaded_by int references users(id) on delete set null;

-- Earlier versions of edited content (stories, pages, website text, gift options, people...),
-- so a change can be looked at and put back. One row per save, holding what it was BEFORE.
create table if not exists content_versions (
  id        serial primary key,
  kind      text not null,                 -- 'story', 'page', 'site_text', 'record:people', ...
  ref       text not null,                 -- the story/page id, or the website page key
  data      jsonb not null,
  saved_by  int references users(id) on delete set null,
  saved_at  timestamptz not null default now(),
  note      text
);
create index if not exists content_versions_ref_idx on content_versions (kind, ref, id desc);

-- New audit actions: publishing and restoring.
alter table audit_log drop constraint if exists audit_log_action_check;
alter table audit_log add constraint audit_log_action_check
  check (action in ('create', 'update', 'delete', 'query', 'export', 'approve', 'reject', 'resolve', 'revoke',
                    'connect', 'disconnect', 'add_passkey', 'remove_passkey', 'add_authenticator', 'remove_authenticator',
                    'new_recovery_codes', 'reset_2fa', 'publish', 'unpublish', 'restore', 'upload', 'send', 'ai'));
