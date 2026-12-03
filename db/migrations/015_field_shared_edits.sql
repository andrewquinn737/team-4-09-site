-- Field app: shared entries and proposed edits.
--
-- Every field staff member can now see and edit every entry, including offline. Several
-- people may edit the same entry before any of them has a signal, so an edit to an entry
-- that someone else is involved in is never written straight over it. It's saved here as
-- a proposed edit, with who made it, on which phone, when it was made on the phone and
-- when it reached the server. A reviewer on the admin site compares the proposals and
-- chooses which values to use.
--
-- The entry's own creation and every applied change are kept here too, so each entry
-- has a full edit history.
create table if not exists field_entry_revisions (
  id             serial primary key,
  entry_id       int not null references field_entries(id) on delete cascade,
  client_uuid    uuid unique,                -- made on the phone; a retried upload updates instead of duplicating
  kind           text not null default 'edit' check (kind in ('create', 'edit', 'admin_edit')),
  base_version   int not null default 0,     -- the entry version the person started from
  base_data      jsonb,                      -- the entry as they saw it, to work out what they changed
  data           jsonb not null,             -- the whole entry as they left it
  changed        text[] not null default '{}', -- the fields they changed (data vs base_data)
  submitted_by   int references users(id) on delete set null,
  device_id      int references field_devices(id) on delete set null,
  edited_at      timestamptz,                -- when it was saved on the phone (phone clock)
  received_at    timestamptz not null default now(),
  status         text not null default 'pending'
                 check (status in ('pending', 'applied', 'dismissed', 'superseded')),
  applied_fields text[],                     -- which of its values were used, when only some were
  decided_by     int references users(id) on delete set null,
  decided_at     timestamptz,
  decision_note  text
);
create index if not exists field_entry_revisions_entry_idx on field_entry_revisions (entry_id, id);
create index if not exists field_entry_revisions_pending_idx on field_entry_revisions (entry_id) where status = 'pending';

-- Who added each photo (anyone on the team can now add photos to any entry).
alter table field_photos add column if not exists uploaded_by int references users(id) on delete set null;

-- Open two-version conflicts from the old system become proposed edits.
insert into field_entry_revisions (entry_id, kind, base_version, base_data, data, changed, submitted_by, device_id, edited_at, received_at)
select c.entry_id, 'edit', c.base_version, null, c.incoming_data,
       array(select k from jsonb_object_keys(c.incoming_data) k where c.incoming_data -> k is distinct from c.server_data -> k),
       c.submitted_by, c.device_id, c.created_at, c.created_at
from field_entry_conflicts c where c.resolved_at is null;
update field_entry_conflicts set resolved_at = now(), resolution = 'merged' where resolved_at is null;

grant select on field_entry_revisions to srca_readonly;
