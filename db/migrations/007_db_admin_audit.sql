-- 007 Database admin: an audit log, and a read-only role for the SQL box.

-- Audit log: who changed, deleted, exported or queried what, and when.
-- Rows are only ever added; the admin pages never offer edit or delete for this table.
create table if not exists audit_log (
  id          bigserial primary key,
  user_id     int references users(id) on delete set null,
  user_email  text not null,              -- kept even if the user is later deleted
  action      text not null check (action in ('create', 'update', 'delete', 'query', 'export')),
  table_name  text,
  row_id      text,
  details     jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now()
);
create index if not exists audit_log_created_idx on audit_log (created_at desc);

-- Read-only role for the admin SQL box. Queries run as this role inside a READ ONLY
-- transaction, so even a crafted query can't change data, read staff password
-- hashes, session data or app secrets.
do $$ begin
  create role srca_readonly nologin;
exception when duplicate_object then null; end $$;

grant usage on schema public to srca_readonly;
grant select on pillars, projects, businesses, people, partners, documents, site_text,
                field_entries, updates, photos, audit_log, schema_migrations to srca_readonly;
-- Staff users, without password hashes.
grant select (id, email, name, role, is_active, created_at, last_login_at) on users to srca_readonly;
-- Tables added later are readable too (sessions and app_secrets already exist, so they stay hidden).
alter default privileges in schema public grant select on tables to srca_readonly;

-- The app's database login must be able to switch to the read-only role.
do $$ begin
  execute format('grant srca_readonly to %I', current_user);
exception when others then
  raise notice 'Could not grant srca_readonly to %: %', current_user, sqlerrm;
end $$;
