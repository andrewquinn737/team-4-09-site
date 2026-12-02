# System Architecture

Simplified view of the app's main parts, based on `app.js`, `db.js`, and `lib/auth.js`.

```mermaid
flowchart LR
    Browser[Visitor or staff browser]
    Hosting[AWS hosting<br/>HTTPS]
    App[Website app<br/>Express routes + EJS pages]
    Database[(PostgreSQL database)]
    Map[OpenStreetMap]

    Browser -->|views pages| Hosting
    Hosting --> App
    App <-->|reads and writes| Database
    Browser -->|map tiles| Map
```

The app serves both the public site and staff admin pages. It stores content, users, and login sessions in PostgreSQL. The Impact page loads map tiles directly from OpenStreetMap.

The source describes AWS Elastic Beanstalk and RDS as the deployment target; this diagram groups those hosting details together for readability.
