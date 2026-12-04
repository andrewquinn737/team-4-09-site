-- A shared, read-only account for the judges at the final presentation.
-- Its email and password are printed on a slide, so it is a viewer (it can look, never change),
-- it skips two-step sign-in, and it can't add a passkey or authenticator app (which would lock
-- the other judges out). To turn it off afterwards: Admin > Users > deactivate "Judges (demo)".
alter table users add column if not exists mfa_exempt boolean not null default false;

insert into users (email, name, role, password_hash, mfa_exempt)
values ('judges@srca.demo', 'Judges (demo)', 'viewer',
        '$2a$12$bg4Q5cXxPoIG8wv6xHFUceaD5GjY9DVSpuMq4ezylRvbahzsD9ABa', true)
on conflict (email) do update
  set role = 'viewer', password_hash = excluded.password_hash, mfa_exempt = true, is_active = true;
