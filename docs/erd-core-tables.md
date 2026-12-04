# Core data ERD

This focused diagram shows the five requested tables. It follows the database migrations; relationships to tables outside this view are explained below.

```mermaid
erDiagram
    PILLARS ||--o{ PROJECTS : "organizes"
    PROJECTS o|--o{ FIELD_ENTRIES : "has project entries"
    USERS o|--o{ FIELD_ENTRIES : "records (recorded_by)"
    USERS o|--o{ FIELD_ENTRIES : "reviews (reviewed_by)"

    USERS {
        int id PK
        text email UK
        text name
        text role "admin, editor, viewer"
        boolean is_active
        timestamp created_at
        timestamp last_login_at
    }

    PILLARS {
        int id PK
        text slug UK
        text name
        text summary
        text goals
        text icon
        int sort_order
    }

    PROJECTS {
        int id PK
        int pillar_id FK
        text slug UK
        text name
        text province
        text summary
        text status "planned, active, completed"
        date started_on
        numeric latitude
        numeric longitude
    }

    FIELD_ENTRIES {
        int id PK
        int project_id FK "nullable"
        int recorded_by FK "nullable"
        int reviewed_by FK "nullable"
        text entry_type
        date entry_date
        int people_served
        int employees
        text review_status "pending, approved, rejected"
        timestamp created_at
    }

```

## Relationship notes

- Each project belongs to one pillar; a pillar can have many projects.
- A field entry may reference a project. Its `project_id` is nullable because entries are also allowed to reference a business instead; that `business_id` relationship is outside this five-table view. Exactly one of `project_id` or `business_id` must be set.
- `recorded_by` and `reviewed_by` are optional references to users. Deleting a user clears these attribution fields rather than deleting the field entry.
