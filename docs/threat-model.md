# SR&C Website: Threat Model

Last updated: Dec 3, 2026

## Summary

The biggest risks to SR&C are a stolen staff login, a leak of donor or beneficiary data, and false information reaching donors. The site's controls cover each of these today; the remaining risks are mostly about people and process, not code.

The system has three parts on AWS: a public website for donors and partners, an admin site for staff, and an offline field app for staff in the Solomon Islands. It stores contact details for donors and partners, field results and photos about the families SR&C serves, and staff accounts. It handles no card numbers: Stripe takes payments on its own pages.

SR&C serves vulnerable families (widows, single mothers, children) who are mostly members of The Church of Jesus Christ of Latter-day Saints. Protecting their privacy and dignity comes first, so beneficiary data and photos are treated as the most sensitive data in the system.

## What we protect

Beneficiary data and staff access matter most; public content matters least because it is already public.

| Asset | Where it lives | Sensitivity | Why it matters |
| --- | --- | --- | --- |
| Photos and stories of families, including children | S3 bucket (field photos), PostgreSQL (consent records) | Highest | Vulnerable people; a leak harms their dignity and safety. Children need a guardian's consent. |
| Field entries (visits, people served, notes, GPS) | PostgreSQL on RDS | High | Locations and notes can identify families and homes. |
| Staff accounts and sign-in factors | PostgreSQL (bcrypt hashes, authenticator secrets, passkeys) | High | A stolen login can change the site, read the CRM or export it. |
| Donor and partner contacts (CRM) | PostgreSQL | High | Names, emails, phone numbers, giving ranges and notes. |
| Keys and passwords (database, Stripe, Anthropic, email) | AWS Secrets Manager, Beanstalk settings, encrypted app settings | High | Anyone holding them can reach data or spend money. |
| Donations | Stripe (cards never touch our servers) | Medium | Gift records and receipts; card data stays with Stripe. |
| Public pages, results and the University board | PostgreSQL, S3 | Medium | Defacement or false numbers damage donor trust. |
| Availability of the site and field sync | AWS Elastic Beanstalk, RDS | Medium | Donors can't give and field staff can't sync while it's down. |

## Who could cause harm

SR&C is a small charity, so the realistic threats are opportunistic attackers and honest mistakes, not targeted nation-state attacks.

| Who | What they want | How likely |
| --- | --- | --- |
| Spammers and bots | Push ads or links through the contact form; flood the inbox | Very likely, daily |
| Phishers and password guessers | Take over a staff account to read the CRM, send fake emails or redirect donations | Likely |
| Someone who finds or steals a field phone | Read field entries and photos, or send false data | Likely: phones are shared and travel to remote areas |
| A staff member making a mistake | Publishes the wrong photo, deletes a record, exports the CRM to the wrong place | Likely, the most common cause of harm |
| A former staff member or volunteer | Still has access after leaving | Possible |
| Someone manipulating the AI | Hides instructions in a contact-form message to make the AI mislabel or leak data | Possible |
| An opportunistic attacker scanning the internet | Finds a weak server, open port or leaked key | Possible |

## Threats and how the site handles them

Every high-impact threat has at least two layers of protection; the weakest spots are lost phones and staff mistakes.

| Threat | Likelihood | Impact | How the site handles it | Remaining risk |
| --- | --- | --- | --- | --- |
| Stolen or guessed staff password | Likely | High | Passwords hashed with bcrypt. A second step is required for every staff sign-in: authenticator app, passkey, or one of 10 one-time recovery codes. Sign-in is limited to 10 attempts per network every 15 minutes. Sessions end after 8 hours of inactivity. | Low. A phished password alone can't get in. |
| Staff member sees or changes more than their job needs | Possible | High | Three roles: viewer (read only), editor (edit and publish), admin (users, exports, releasing funds, deleting). Field accounts can't open the admin site at all. | Low |
| Former staff keep access | Possible | High | Admins deactivate accounts and revoke field phones from the admin site; the activity log shows what each person did. | Medium: depends on SR&C removing people when they leave. |
| Lost or stolen field phone | Likely | Medium | The phone holds a device token, never a password; it expires after 30 days and an admin can revoke it at once. Photos are stripped of hidden GPS data on the phone. Nothing reaches the public site until staff approve it. | Medium: unsynced entries on the phone can be read until the token is revoked. |
| False or wrong data published to donors | Likely | High | Field entries land in a review queue; only approved entries feed public results, the Impact map and pillar pages. Pages use drafts, publishing by an editor or admin, and version history to roll back. | Low |
| Photo of a person shown without consent | Possible | High | Each photo and story records who consented and when; children need a guardian's consent. Withdrawing consent takes the item off the public site. | Low |
| Data leak through an export or the database tools | Possible | High | CSV exports are admins only and every export is logged. The SQL box is read-only, hides password hashes, secrets and sessions, and stops after 5 seconds. | Low |
| Contact-form spam and floods | Very likely | Low | Spam score (links, SEO phrases, hidden honeypot field, forms filled in under 3 seconds), 5 messages per network per hour, and a Possible spam list staff can review instead of deleting. | Low |
| Attacks on the website (script injection, clickjacking, forged forms) | Possible | High | HTTPS only with HSTS, a strict content security policy, no framing of the site, a token on every staff form, cookies marked HttpOnly and SameSite, and database queries with parameters (no string-built SQL). | Low |
| Leaked keys or database password | Possible | High | The database login comes from AWS Secrets Manager; keys pasted in the admin are encrypted (AES-256-GCM); nothing secret is in GitHub. | Low |
| Direct attack on the database or servers | Possible | High | The database is in a private subnet with no public address, encrypted at rest, and only reachable from the app servers. Field photos are encrypted in S3. Servers sit behind a load balancer across availability zones. | Low |
| Prompt injection through a contact-form message | Possible | Medium | The AI only suggests labels and drafts; a person approves everything before it leaves SR&C, and nothing is sent automatically. The accuracy test includes a prompt-injection sample. The AI never receives photos. | Low |
| Donation fraud or fake payment notices | Possible | Medium | Stripe hosts the card form; payment notices are only trusted when Stripe's signature checks out. | Low |
| Data loss from a mistake or failure | Possible | High | RDS keeps automated daily backups; page edits keep version history; the activity log shows who deleted what. | Medium until a restore has been tested. |

## Remaining risks and what SR&C should do

Five steps close most of the remaining risk; none needs a developer.

1. **Remove access the day someone leaves.** Deactivate their staff account and revoke their field phones in the admin site.
2. **Revoke a lost phone right away.** Admin → Field entries → Field phones → Turn off. Teach field staff to report a lost phone the same day.
3. **Test a restore before launch.** Restore last night's RDS backup to a test database once, then once a year.
4. **Turn on email sending from SR&C's own domain.** Set up SPF, DKIM and DMARC (see `docs/email-setup.md`) so fake emails claiming to be SR&C are rejected and real ones aren't marked as spam.
5. **Review the activity log monthly.** Look for exports, deletions and sign-ins that don't look right.

Known limits:

- The sign-in limit is kept in each server's memory, so with two servers running it allows up to 20 attempts per 15 minutes. The second sign-in step still blocks a guessed password.
- Entries waiting to sync on a field phone are stored on the phone until they upload. A phone lock screen protects them; SR&C should require one on every field phone.
