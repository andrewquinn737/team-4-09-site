-- 003 App secrets shared by every server (for example the session signing key, when
-- Beanstalk doesn't provide SESSION_SECRET). Only the app's database login can read it.
create table if not exists app_secrets (
  name       text primary key,
  value      text not null,
  created_at timestamptz not null default now()
);
