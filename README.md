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
DB_HOST=localhost DB_PORT=5432 DB_NAME=srca DB_USER=postgres DB_PASSWORD=... DB_SSL=disable npm start
```

Then open http://localhost:8080.

## App endpoints

- `/health` load balancer health check
- `/api/db-check` PostgreSQL round trip
