# Conceptual ERD

This connected view groups the site's records under the organization they describe. The `ORGANIZATION` entity and its links are **conceptual additions**: the current database does not have an organization table or most of these foreign keys. Existing foreign-key relationships are shown as solid lines; proposed conceptual relationships are shown as dotted lines.

```mermaid
erDiagram
    ORGANIZATION ||..o{ USERS : employs
    ORGANIZATION ||..o{ PILLARS : defines
    ORGANIZATION ||..o{ BUSINESSES : operates
    ORGANIZATION ||..o{ PEOPLE : lists
    ORGANIZATION ||..o{ PARTNERS : works_with
    ORGANIZATION ||..o{ DOCUMENTS : publishes
    ORGANIZATION ||..o{ SITE_TEXT : describes
    ORGANIZATION ||..o{ UPDATES : publishes
    ORGANIZATION ||..o{ APP_SECRETS : configures
    ORGANIZATION ||..o{ SESSIONS : hosts
    PILLARS ||--o{ PROJECTS : contains
    PILLARS o|--o{ UPDATES : categorizes
    PROJECTS o|--o{ FIELD_ENTRIES : reports_on
    BUSINESSES o|--o{ FIELD_ENTRIES : reports_on
    USERS o|--o{ FIELD_ENTRIES : records
    USERS o|--o{ FIELD_ENTRIES : reviews
    USERS o|..o{ SESSIONS : signs_in

    ORGANIZATION {
        int id PK "proposed"
        text name "proposed"
    }

    USERS {
        int id PK
        text email UK
        text name
        text role
        text password_hash
        boolean is_active
        timestamptz created_at
        timestamptz last_login_at
    }

    SESSIONS {
        varchar sid PK
        json sess
        timestamp expire
    }

    PILLARS {
        int id PK
        text slug UK
        text name
        text subtitle
        text summary
        text goals
        text goal_statement
        text icon
        text theme
        int sort_order
    }

    PROJECTS {
        int id PK
        int pillar_id FK
        text slug UK
        text name
        text province
        text summary
        text status
        date started_on
        numeric latitude
        numeric longitude
    }

    BUSINESSES {
        int id PK
        text slug UK
        text name
        text what_it_does
        text province
        date started_on
        int people_employed
        int sustainability_pct
        numeric latitude
        numeric longitude
    }

    FIELD_ENTRIES {
        int id PK
        int project_id FK
        int business_id FK
        text entry_type
        date entry_date
        numeric latitude
        numeric longitude
        int people_served
        int employees
        numeric hours_worked
        numeric monthly_revenue
        text note
        int recorded_by FK
        uuid client_uuid UK
        text review_status
        int reviewed_by FK
        timestamptz reviewed_at
        timestamptz created_at
    }

    UPDATES {
        int id PK
        text title
        text summary
        int pillar_id FK
        text art
        date published_on
    }

    PEOPLE {
        int id PK
        text name
        text title
        text bio
        text group_name
        text email
        int sort_order
    }

    PARTNERS {
        int id PK
        text name
        text kind
        text website
        int since_year
    }

    DOCUMENTS {
        int id PK
        text title
        text category
        int year
        text url
        int sort_order
    }

    SITE_TEXT {
        text key PK
        text value
        timestamptz updated_at
    }

    APP_SECRETS {
        text name PK
        text value
        timestamptz created_at
    }
```

`SCHEMA_MIGRATIONS` is a migration-tool bookkeeping table created at startup. It is left out of this conceptual business ERD because it tracks applied SQL files rather than organization or site data.

## Relationship notes

- Solid lines are relationships enforced by foreign keys in the current database.
- Dotted lines show reasonable conceptual relationships to SRCA, represented by a proposed `ORGANIZATION` hub. To enforce these, the schema would need an organization table and foreign-key columns.
- A pillar can contain many projects; each project belongs to exactly one pillar.
- A pillar can categorize zero or many updates; an update may have no pillar (`pillar_id` is nullable and uses `ON DELETE SET NULL`).
- A field entry belongs to exactly one project **or** one business. The database enforces this XOR rule: exactly one of `project_id` and `business_id` must be set.
- Each field entry can optionally reference a staff user who recorded it and a staff user who reviewed it. Deleting either user preserves the entry and clears that reference.
- Projects and businesses can have many field entries. Deletion is restricted while an entry references them.
- `sessions` has no declared user foreign key; it stores session data as JSON. The dotted user-to-session link is conceptual.

## Field-entry relationship detail

The two optional foreign keys on `FIELD_ENTRIES` are mutually exclusive. The current database enforces this shape:

```text
FIELD_ENTRIES -> PROJECTS   (when project_id is set)
             OR BUSINESSES (when business_id is set)
```
