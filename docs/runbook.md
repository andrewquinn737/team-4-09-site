# SR&C Runbook

Last updated: Dec 3, 2026

> **Note on web addresses and AWS names:** this runbook uses the class build's address, **app.4-09.is404.net**, and its AWS names (**team409**, **team409-env**, **team409-db**). When the system is handed over to SR&C, it moves to SR&C's own domain (for example srca.org) and SR&C's own AWS account, so replace these with SR&C's address and resource names.

## Start here

This runbook is for whoever looks after the SR&C system: an SR&C admin for the first checks, and a developer with AWS access for the rest. Everyday staff tasks are in the Admin Guide (`docs/admin-guide.md`); how the code is built is in the README.

**Quick health check (2 minutes):**

1. Open **app.4-09.is404.net/health** in a browser. It should show `{"status":"ok"}`.
2. In the AWS console, open **Elastic Beanstalk → team409 → team409-env**. **Health** should be **Green** (Ok).
3. Sign in to **/admin**. The **Overview** page loads, and **Email** in the menu shows no red number.
4. In **RDS → Databases**, the database **team409-db** shows **Available**.

If all four pass, the system is healthy. If one fails, find it in **When something breaks** below.

In the AWS console, check the region in the top right first; the site, database and email all live in the same region.

## Deploy, roll back and change settings

Every push to the `main` branch on GitHub deploys itself; a developer never copies files to a server by hand.

**Deploy a change:**

1. Make the change on a branch, test it, and merge it into `main` (or push straight to `main` for a small fix).
2. GitHub Actions (**Actions** tab → *deploy*) first checks that the app starts and answers `/health`. A broken app stops here and never reaches AWS.
3. It then uploads a new version to Elastic Beanstalk and waits for the environment to turn Green. The site may show a 502 or 504 error for a minute or two while the new version starts.
4. Run the quick health check.

**Database changes.** Add a new numbered file to `db/migrations/` (for example `030_add_field.sql`). The app runs any new migration files automatically when it starts, in number order, and records which ones ran. Never edit a migration that has already run; add a new one.

**Roll back a bad deploy.** In **Elastic Beanstalk → team409 → Application versions**, tick the previous version and click **Deploy**. Then fix the problem in GitHub, because the next push to `main` deploys again. A migration is not undone by a rollback; if a migration caused the problem, write a new migration that reverses it.

**Change a setting.** In **Elastic Beanstalk → team409-env → Configuration → Updates, monitoring and logging → Environment properties**, edit the value and click **Apply**. The servers restart (about 2 minutes). The full list of settings and what they do is in the README. The database password lives in AWS Secrets Manager, never in GitHub.

## When something breaks

Most problems are one of the eight below; find the symptom, check the likely cause, then follow the fix.

| Symptom | Likely cause | What to do |
| --- | --- | --- |
| Site shows **502** or **504** | A deploy or restart is in progress, or the app crashed while starting | Wait 2–3 minutes. If it stays down, open **Elastic Beanstalk → team409-env → Logs → Request logs → Last 100 lines** and look for the error. A failed migration says *Migrations failed*. Roll back to the previous version if needed. |
| Beanstalk health **Red** or **Degraded** | A server failed its `/health` check, or the database is unreachable | Check **RDS** shows *Available*. In Beanstalk, **Actions → Restart app server(s)**. If it started after a settings change, undo that change. |
| Emails stay **queued** | Email sending isn't set up (`MAIL_FROM` is empty) or is paused (`MAIL_SEND=off`) | Set `MAIL_FROM` to a verified SR&C address in the environment properties. Follow `docs/email-setup.md` to verify the domain in Amazon SES and add SPF, DKIM and DMARC. |
| Emails show **failed** | The address bounced, or SES is still in its sandbox (it only sends to verified addresses) | Read the error on **Email** in the admin site. Fix the address, or request SES production access in the AWS console. Admins can retry failed emails from the Email page. Each email is tried up to 5 times. |
| A field phone **won't sync** | No signal; the phone was turned off by an admin; or it's been signed out for more than 30 days | Entries stay safe on the phone and sync on their own when it's back online. If it asks to sign in, sign in again. Photos resume where they stopped; one bad photo doesn't block the rest. |
| AI buttons missing or showing an **error** | No API key, the key was revoked, or Anthropic is busy | Open **AI assistant** in the admin site; it says what's wrong. Paste a new key from console.anthropic.com if needed. Staff can do every task by hand meanwhile. |
| **Donations** fail or don't show | Stripe isn't connected, or the webhook secret is wrong | Check **Donations** in the admin site and the Stripe dashboard (Developers → Webhooks). Follow `docs/payments-setup.md`. |
| Staff **can't sign in** | Wrong password, lost second step, or *Too many attempts* | See *Signing in* in the Admin Guide. An admin can send a **Password reset link** or **Reset** someone's second step in **Staff users**. |

If the problem isn't here, the Request logs and the **Activity log** in the admin site usually show what changed and when.

## Data tasks

RDS backs up the database every day on its own; the tasks here are checking those backups, restoring one, and looking at data without changing it.

**Check backups.** In **RDS → Databases → team409-db → Maintenance & backups**, **Automated backups** should be *Enabled* with a retention period of at least 7 days. The latest restore time should be within the last few minutes.

**Restore a backup** (test once before launch, then once a year):

1. In **RDS → Databases**, select **team409-db**, then **Actions → Restore to point in time**.
2. Pick a time, name the new instance (for example `team409-db-restore-test`), and keep it in the same private subnets and security group.
3. When it shows *Available*, connect to it and check a few tables, for example the latest inquiries and field entries.
4. For a real recovery, point the app at the restored database by changing `DB_HOST` in the environment properties. For a test, delete the restored instance afterwards so it doesn't keep costing money.

**Before a risky change**, take a manual snapshot: **Actions → Take snapshot**. Manual snapshots stay until you delete them.

**Look at data safely.** Use **Database** in the admin site: browse any table, or run one read-only query in the SQL box. It can't change anything, hides passwords and secrets, stops after 5 seconds, and every query is recorded in the Activity log. Only connect to the database directly (with AWS Session Manager and `psql`) when the admin site can't do the job, and only run `select` queries there.

**Export data.** Admins can export inquiries and donations to CSV from their pages in the admin site; each export is logged.

## Security tasks

Act the same day for any of these; each takes a few minutes and needs no code changes.

**Someone leaves SR&C:**

1. In **Staff users**, untick **Active** and click **Save**.
2. In **Field entries → Field phones**, click **Turn off** on each of their phones.
3. If they had AWS, Stripe, Anthropic or GitHub access, remove them there too.
4. If they knew a shared password or key, change it (see below).

**A field phone is lost or stolen.** Turn it off in **Field entries → Field phones** right away. Entries that hadn't synced yet are lost with the phone; everything already synced is safe.

**A key or password may have leaked:**

- **Anthropic API key:** delete it at console.anthropic.com, make a new one, and paste it in **AI assistant**.
- **Stripe keys:** roll them in the Stripe dashboard (Developers → API keys) and update them in **Donations**.
- **Database password:** rotate it in **AWS Secrets Manager**, then restart the app servers in Elastic Beanstalk.
- **A staff password:** send them a **Password reset link**; if their second step may be compromised too, **Reset** it.

Then check the **Activity log** for anything done with the leaked access, and the **Email** list for messages you didn't send. The threat model (`docs/threat-model.md`) lists the protections already in place.

## Routine checks

A few minutes on a regular schedule catches most problems before anyone outside SR&C notices them.

| How often | Check | Where |
| --- | --- | --- |
| Weekly | Inquiries with a **No reply for 5 business days** flag | Inquiries |
| Weekly | Field entries waiting for approval | Field entries |
| Weekly | Failed emails (red number on Email) | Email |
| Weekly | Anything in **Possible spam** that is a real person | Possible spam |
| Monthly | The AWS bill against the budget (about $75–$130) | AWS Billing |
| Monthly | Exports, deletions and sign-ins that don't look right | Activity log |
| Monthly | Field phones that haven't been seen in a month; turn off any that are lost | Field entries → Field phones |
| Monthly | AI accuracy: how often staff change its suggestions | AI assistant |
| Every 3 months | Staff users list: everyone listed still works at SR&C and has the right role | Staff users |
| Yearly | Test-restore a database backup | RDS (see Data tasks) |
| Yearly | Renew the domain name and check the payment cards on AWS, Stripe and Anthropic | Registrar, AWS, Stripe, Anthropic |
