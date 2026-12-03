# Team 4-09 Web App

Deployed on AWS Elastic Beanstalk (us-east-1) with PostgreSQL on Amazon RDS.

## Infrastructure as code

`infra/vpc.yaml` is a CloudFormation template that builds the foundational network:
VPC `10.40.0.0/16` across two Availability Zones, public subnets (load balancer + app
instances), private subnets (database), Internet Gateway, route tables, three security
groups (load balancer → app → database) and the RDS DB subnet group.

To recreate it: AWS Console → CloudFormation → Create stack → Upload `infra/vpc.yaml`.

## Live site

https://app.4-09.is404.net (Elastic Beanstalk environment `team409-env`, us-east-1)

## How changes go live

1. Work on a feature branch and open a pull request into `main`.
2. Merge the pull request.
3. GitHub Actions (`.github/workflows/deploy.yml`) zips the app, uploads it as a new
   Beanstalk application version and deploys it to `team409-env`, then checks that the
   environment is Green and https://app.4-09.is404.net/health answers.

AWS access for the workflow uses GitHub OIDC and the IAM role `team409-github-deploy`,
which only this repo's `main` branch can assume and which can only deploy this app.
No AWS keys are stored in GitHub. Watch deploys in the repo's **Actions** tab.

## The SRCA site

**Public pages:** Home, About, Our Work (one page per pillar), Impact Map, Our Businesses,
Accountability, Get Involved (donor / university / business paths) and Contact.
**Admin** (`/admin`): staff login with roles (admin, editor, viewer), dashboard, and staff
user management (admins only).

Content marked "(sample)" is placeholder data from `db/migrations/002_sample_content.sql`
until SRCA provides real content.

### First admin account

After the first deploy, open https://app.4-09.is404.net/admin. While no staff accounts
exist it shows **Create the first admin**; whoever fills it in becomes the admin, and the
page then disappears. Do this right after deploying.

### Database migrations

SQL files in `db/migrations/` run in order when the app starts (`db/migrate.js`), once
each, tracked in the `schema_migrations` table. Add a new numbered file to change the
schema; never edit one that has already run.

### Project layout

```
app.js              Express setup, security headers, startup (migrations, sessions)
db.js               PostgreSQL pool (credentials from Beanstalk / Secrets Manager)
db/migrate.js       Runs db/migrations/*.sql in order
lib/auth.js         Sessions, login, roles, CSRF protection
lib/icons.js        Inline SVG icons
routes/public.js    Public pages
routes/admin.js     Admin pages
views/              EJS templates (partials/ = shared header and footer)
public/             CSS, JS, logo and favicon
```

### Run it locally

Needs Node.js 22 and a PostgreSQL database:

```bash
npm install
DB_HOST=localhost DB_PORT=5432 DB_NAME=srca DB_USER=postgres DB_PASSWORD=... DB_SSL=disable npm run dev
```

Then open http://localhost:8080.

`npm run dev` enables demo donations at `/give/donate`. Demo submissions skip
payment processing and leave fundraising totals unchanged.

## Field app (`/field`)

An offline-first web app (installable PWA) for SRCA field staff in the Solomon Islands to
record project visits, people served, business metrics (employees, hours, monthly revenue),
stories, photos with per-person consent, GPS location and a short note.

- **Separate from the rest of the site.** Only accounts with the `field` role can sign in
  (admins create them on Staff users), and field accounts can't use `/admin`. The field API
  uses a per-phone token (`Authorization: Bearer`), not the admin session cookie.
- **Offline.** Entries and photos are saved in the phone's IndexedDB first. A service worker
  keeps the app on the phone so it opens with no signal. Sync runs when the connection
  returns, when the app opens, every 2 minutes, and via Background Sync on Android.
- **Nothing duplicated.** Entries and photos get UUIDs on the phone; the server upserts by
  UUID, so retried uploads never create a second record.
- **Resumable photos.** Photos are shrunk on the phone (max 1600 px; redrawing also strips
  GPS from the file), then uploaded in 256 KB chunks. The server tracks which chunks
  arrived, so an interrupted upload resumes. Finished photos go to S3
  (`FIELD_PHOTO_BUCKET`); without a bucket, local development stores them in `.field-photos/`.
- **Shared entries and proposed edits.** Every field staff member sees every entry (the
  newest 500 are kept on the phone) and can edit any of them offline. An edit is saved
  straight onto the entry only when nobody else is involved (the recorder, editing the
  latest version of an unapproved entry with no edits waiting). Otherwise it's stored as a
  proposed edit (`field_entry_revisions`) with who, which phone, when it was saved on the
  phone and when it arrived. In Admin → Field entries an editor sees all proposed edits
  side by side, field by field, and picks which values to keep. Each entry keeps a full
  edit history.
- **Review.** New and edited entries are `pending` until an editor approves them in
  Admin → Field entries. Only approved entries feed the public Impact page, pillar pages
  and headline numbers.

Code: `field-app/` (the phone app), `routes/field.js` (its API), `routes/admin-field.js`
(review pages), `lib/photoStore.js` (S3), migration `008_field_app.sql`.

**Acceptance test (passed locally):** with the server unreachable, 10 entries with photos
were recorded and the app was reopened; after reconnecting, exactly 10 entries and 10
complete photos (with consent records) appeared in the admin site, none duplicated.

## App endpoints

- `/health` load balancer health check
- `/api/db-check` PostgreSQL round trip
