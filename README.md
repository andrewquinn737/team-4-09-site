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

1. Work on a feature branch and open a pull request into `main` (or commit small fixes to
   `main` directly).
2. Merge into `main`.
3. GitHub Actions (`.github/workflows/deploy.yml`) runs on every push to `main`: it zips the
   app, uploads it as a new Beanstalk application version and deploys it to `team409-env`,
   then checks that the environment is Green and https://app.4-09.is404.net/health answers.
   The site shows a 502/504 for a minute or two while the new version starts.

AWS access for the workflow uses GitHub OIDC and the IAM role `team409-github-deploy`,
which only this repo's `main` branch can assume and which can only deploy this app.
No AWS keys are stored in GitHub. Watch deploys in the repo's **Actions** tab.

## The SRCA site

**Public pages:** Home (mission, pillars, headline results with an "as of" date), About,
Board and leadership (`/staff`), Our Work (one page per pillar), Impact map, Our
Businesses, Accountability, Get Involved (donor / university / business paths, each
ending at the inquiry form with the type filled in), University Project Board, Give
(Stripe), Contact and Privacy. Every result shown publicly is calculated from **approved**
field entries, never typed into a page.

**Admin** (`/admin`), roles admin > editor > viewer:

| Area | What it does | Code |
|---|---|---|
| Sign-in | Password plus a second step (authenticator app, passkey or recovery code); `MFA_REQUIRED=off` only for local work | `lib/auth.js`, `lib/mfa.js`, `routes/admin-security.js` |
| Inquiries (lite CRM) | Contacts, messages, notes, extra contacts, owner, statuses New → Contacted → In conversation → Partner/Donor → Closed, filters, CSV export (admins), repeat senders matched by email, 5-business-day "no reply" flag, spam score and rate limit | `lib/inquiries.js`, `lib/spam.js`, `routes/admin.js` |
| Field entries | Review queue (approve / reject), proposed edits side by side, devices | `routes/admin-field.js` |
| University projects | Problems for the public board, applications scored with a rubric, milestones with progress reports and funding released by an admin | `lib/uniboard.js`, `routes/admin-university.js`, `routes/university.js` |
| Pages, stories, photos | Edit public text and pages in a visual editor, drafts and publishing, version history (newest 50 per item), photo library with consent (children need a guardian), withdraw an item to take it off the site | `routes/admin-site.js`, `routes/admin-stories.js`, `routes/admin-photos.js`, `lib/versions.js`, `lib/photos.js` |
| Records | Projects, businesses, board and team, partners, documents | `routes/admin-projects.js`, `routes/admin-records.js`, `routes/admin-files.js` |
| Database | Browse and edit any table, read-only SQL box, ERD | `routes/admin-db.js`, `lib/dbadmin.js`, `lib/erd.js` |
| Donations | Stripe gifts, receipts, CSV export (admins) | `lib/payments.js`, `routes/admin-donations.js` |
| Email | Outbox, newsletter with AI draft | `lib/mailer.js`, `routes/admin-email.js` |
| AI assistant | API key, what it does, accuracy stats and test | `lib/ai.js`, `routes/admin-ai.js` |
| Activity log | Who created, changed, approved, exported or queried what | `lib/activity.js` |

### AI features

Uses Anthropic's Claude API (`lib/ai.js`, model `claude-opus-5-5`). The key comes from
`ANTHROPIC_API_KEY` or is pasted (encrypted) in Admin → AI assistant. A person approves
every output before it reaches anyone outside SRCA:

- **Inquiry triage:** each new message gets a summary and suggested type, pillar, likely
  value, owner and a spam flag. Staff press Accept or Change; every decision is logged in
  `ai_triage_reviews` (migration 025) and shown as accuracy on the AI page.
- **Draft replies** for staff to edit and send; nothing is sent automatically.
- **Donor updates** drafted from approved field entries and published stories; every
  figure is followed by a link to its source entry's public page (`/impact/updates/:id`).
- **Accuracy test:** 32 realistic sample inquiries with expected answers (`lib/aiSamples.js`),
  run from the AI page.

It never receives photos. If the API is down or the key is removed, nothing breaks: the
suggestion and draft buttons disappear and staff work by hand. Cost is about $5–$15 a month
at 200 inquiries.

### Email

Auto-replies, staff notices, receipts and newsletters go into the `email_outbox` table and
are sent through Amazon SES every 60 seconds, **only when `MAIL_FROM` is set**. Until then
they stay queued (visible in Admin → Email). Domain setup (SPF, DKIM, DMARC) is in
`docs/email-setup.md`. Payments setup: `docs/payments-setup.md`. Social media:
`docs/social-media-setup.md`.

### Security

The threat model (`docs/threat-model.md`) lists what the site protects, who could cause harm,
how each threat is handled and what SR&C should do to keep it safe.

### Build vs. buy

`docs/build-vs-buy.md` compares building, configuring and buying for the CRM, site management
and email, and explains why SR&C should keep the system built on AWS.

### Running costs

`docs/running-costs.md` lists every paid service and its monthly cost (about $75–$130 a month
in AWS's Sydney region), the assumptions behind it, how to keep costs down, and the accounts
SR&C must own.

### Admin guide

`docs/admin-guide.md` is the step-by-step guide for SR&C staff: signing in, answering and
exporting inquiries, approving field entries, publishing updates, university projects, email,
donations, the AI assistant and managing staff accounts.

### Runbook

`docs/runbook.md` covers keeping the system running: the quick health check, deploying and
rolling back, fixing common problems, backups and restores, security tasks and routine checks.

### Environment settings (Beanstalk → Configuration → Environment properties)

| Setting | Purpose |
|---|---|
| `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_SSL` | PostgreSQL on RDS |
| `DB_USER`, `DB_PASSWORD` | Database login, pulled from AWS Secrets Manager (may arrive as the secret's JSON) |
| `DB_POOL_MAX` | Connections per instance (default 5) |
| `SESSION_SECRET` | Signs session cookies |
| `SITE_URL` | Public address used in emails and links |
| `FIELD_PHOTO_BUCKET` | S3 bucket for field photos |
| `MAIL_FROM`, `MAIL_REPLY_TO`, `SES_REGION`, `MAIL_SEND` | Email sending (off until `MAIL_FROM` is set; `MAIL_SEND=off` pauses it) |
| `ANTHROPIC_API_KEY` | Optional; the key can be pasted in the admin instead |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Online giving (or connect Stripe in Admin → Donations) |
| `MFA_REQUIRED` | Leave unset (on) in production |
| `SOCIAL_SYNC`, `DONATION_DEMO_MODE` | `off` / `true` for local testing only |

Content marked "(sample)" is placeholder data until SRCA provides real content.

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
app.js              Express setup, security headers, gzip, startup (migrations, sessions)
db.js               PostgreSQL pool (credentials from Beanstalk / Secrets Manager)
db/migrate.js       Runs db/migrations/*.sql in order
db/migrations/      Numbered SQL files: the whole schema and its history
lib/                Shared logic (auth, mfa, inquiries, ai, mailer, payments, photos, versions...)
routes/public.js    Public pages            routes/university.js  University Project Board
routes/admin*.js    Admin pages, one file per area (see the table above)
routes/field.js     Field app API
field-app/          The offline field app (PWA)
views/              EJS templates (partials/ = shared pieces)
public/             CSS, JS, images, logo and favicon
infra/vpc.yaml      CloudFormation template for the network
docs/               Setup guides (email, payments, social media)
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
- **Resumable photos.** Photos are shrunk on the phone (max 1280 px and at most about
  250 KB, so they upload quickly on slow 3G; redrawing also strips GPS from the file), then
  uploaded in 256 KB chunks. The server tracks which chunks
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
- **Location.** GPS is captured automatically; with no fix, the entry falls back to the
  project's or business's saved location and is marked that way for the reviewer.
- **Shared phones.** Several staff can sign in on one phone; each entry and photo is
  credited to the person who recorded it, and one bad photo never blocks the rest of a sync.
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
