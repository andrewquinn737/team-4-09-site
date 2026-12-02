# Data Flow Diagram

This diagram shows the main information exchanges in the website.

```mermaid
flowchart LR
    Visitor[Public visitor]
    Staff[Staff member]
    Website((1. Website))
    Data[(D1. PostgreSQL)]
    Maps[OpenStreetMap]

    Visitor -->|Page requests| Website
    Website -->|Pages and public content| Visitor

    Staff -->|Login and admin requests| Website
    Website -->|Admin pages and login result| Staff

    Website -->|Read or update content, users, sessions| Data
    Data -->|Requested records| Website

    Visitor -->|Map tile request from browser| Maps
    Maps -->|Map tiles| Visitor
```

## What the flows represent

- Public pages read site content, projects, updates, and approved results from PostgreSQL.
- Staff login checks a password against the user record and stores the login session in PostgreSQL. Admin requests use that session to decide what the staff member can access.
- The browser gets map tiles directly from OpenStreetMap. The website provides the impact data shown on its map.

This is a high-level diagram. It groups the public and admin features into one website process to keep the main data flows easy to follow.
