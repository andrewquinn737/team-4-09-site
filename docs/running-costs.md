# SR&C Website: Running Costs

Last updated: Dec 3, 2026

## Summary

Running the SR&C website, admin site and field app in AWS's **Sydney region (ap-southeast-2)** costs about **$75–$130 a month**, plus card fees on each online donation. About 85% of that is AWS hosting; the AI and email add less than $16 a month together.

We recommend Sydney because the Solomon Islands' only international internet cable, the Coral Sea Cable, runs from Honiara to Sydney, so pages and field-app syncs reach staff in Honiara and the provinces fastest from there. Sydney costs about $15–$25 a month more than AWS's cheapest US region, which is where the team built and runs it today; moving it is a one-time migration at handoff.

There are no per-user fees, so adding staff accounts or field phones costs nothing. SR&C has not yet set a monthly budget; this estimate is meant to help them set one. AWS hosting is the number to confirm against the first month's AWS bill, since it depends on the server sizes chosen.

## Every paid service

The load balancer, app servers and database make up most of the bill; everything else is under $5 a month each. Prices are for AWS's Sydney region (ap-southeast-2), which runs about 10–50% above its US regions depending on the service.

| Service | What it does for SR&C | Price (Sydney) | Monthly cost (USD) |
| --- | --- | --- | --- |
| [Application Load Balancer](https://aws.amazon.com/elasticloadbalancing/pricing/?z=3) | Receives all web traffic over HTTPS and spreads it across servers in two availability zones | Hourly charge + capacity units, slightly above the [US rate of $0.0225 per hour](https://www.cloudzero.com/blog/aws-alb-pricing/) | About $20–$26 |
| [EC2 app servers](https://www.doit.com/compute/spot/ap-southeast-2/t3.large) (Elastic Beanstalk) | Run the website, admin site and field app API; 1 server normally, 2 when busy | t3.small at $0.0264 per hour, plus a small disk | $20–$40 |
| [RDS PostgreSQL](https://www.bytebase.com/dbcost/rds/instance/db.t4g.micro/) | The database: contacts, field entries, pages, users | db.t4g.micro at about $18 a month, plus 20 GB storage | $21–$23 |
| [Public IPv4 addresses](https://aws.amazon.com/blogs/aws/new-aws-public-ipv4-address-charge-public-ip-insights) | Internet addresses for the load balancer and servers | $0.005 per address per hour, same in every region | $11–$15 |
| CloudWatch logs and S3 storage | Server logs, field photos and deploy files | Pay per GB | $1–$5 |
| [Secrets Manager](https://aws.amazon.com/secrets-manager/pricing/) | Keeps the database password safe | $0.40 per secret | $0.40–$0.80 |
| [Route 53](https://aws.amazon.com/route53/pricing/) | DNS for SR&C's web address | $0.50 per hosted zone + queries (global service) | About $0.50 |
| Domain name | SR&C's own web address (for example srca.org) | About $15 a year | About $1.25 |
| [Amazon SES](https://aws.amazon.com/ses/pricing/) | Sends auto-replies, staff notices, receipts and newsletters | $0.10–$0.16 per 1,000 emails | Under $1 |
| **AWS and domain subtotal** | | | **$75–$113** |
| Claude API (Anthropic) | Inquiry triage, reply drafts, donor update drafts, page edits | Pay per use, about 2–3 cents per draft | Under $1 today; $5–$15 at 200 inquiries a month |
| [Stripe](https://support.stripe.com/questions/fee-discount-for-non-profit-organizations) | Online card donations | [2.9% + 30¢ per gift; 2.2% + 30¢ for eligible US nonprofits](https://givebutter.com/blog/stripe-for-nonprofits) | No monthly fee; about $3.20 on a $100 gift |
| [Google Workspace for Nonprofits](https://www.google.com/nonprofits/workspace/compare/?hl=fa) (optional) | Staff email inboxes on SR&C's domain | $0 per user | $0 |
| **Total** | | | **About $75–$130, plus Stripe fees** |

The AI estimate comes from the AI assistant page in the admin site, which tracks real use. Stripe's 2.2% rate needs proof of nonprofit status that Stripe accepts; SR&C should ask Stripe whether its Solomon Islands registration, or a US partner, qualifies.

## Assumptions behind the numbers

The estimate assumes a small charity's traffic; the low end is a quiet month on one server, the high end a busy month on two.

- **Region:** AWS ap-southeast-2 (Sydney), closest to the Solomon Islands by cable; on-demand prices, no free tier. The load balancer figure is estimated from the US rate plus Sydney's usual premium; confirm it with the AWS Pricing Calculator.
- **Servers:** Elastic Beanstalk runs 1 t3.small app server and adds a second when busy; one load balancer across two availability zones.
- **Database:** one db.t4g.micro PostgreSQL instance in a single zone with 20 GB of storage. Automated daily backups up to the database's size cost nothing extra. A standby copy in a second zone would add about $18.
- **Traffic:** a few thousand visits a month. Pages are under 1 MB and photos are shrunk, so data sent out stays inside AWS's free 100 GB a month.
- **Inquiries and email:** about 200 inquiries a month, each with an auto-reply and a staff notice, plus a monthly newsletter to about 500 people: roughly 1,000 emails.
- **AI:** each inquiry is sorted once and about half get a drafted reply; a few donor updates and page edits a month.
- **Field photos:** about 200 photos a month at up to 250 KB each, about 50 MB a month in S3.
- **Not included:** developer time, and Stripe fees, which depend on how much SR&C raises.

## How to keep costs down

Six steps keep the bill low and predictable without changing how the site works.

1. **Set an AWS budget alert.** In AWS Billing → Budgets, set a monthly budget (for example $130) that emails an admin at 80% and 100%.
2. **Commit for a year once usage is steady.** A 1-year reservation cuts the Sydney database from [about $18 to $14 a month](https://www.bytebase.com/dbcost/rds/instance/db.t4g.micro/), with similar savings on the app servers.
3. **Keep one server most of the time.** Leave Elastic Beanstalk's minimum at 1 server; it adds a second only when traffic needs it.
4. **Watch AI use.** The AI assistant page in the admin site shows usage. Removing the API key there switches the AI off at any time; staff then do triage and replies by hand.
5. **Ask Stripe for the nonprofit rate.** Email Stripe with SR&C's registration to see if it qualifies for 2.2% + 30¢ instead of 2.9% + 30¢.
6. **Use free nonprofit programs.** Google Workspace for Nonprofits gives staff inboxes at no cost.

## Accounts SR&C must own

Every account and the domain must be registered to SR&C, with an SR&C email address and payment method, before the team hands over; none should stay in a student's name.

| Account | Used for | Who should hold the login |
| --- | --- | --- |
| AWS account | Hosting, database, email sending, backups | SR&C admin (root login locked away; staff use named IAM users) |
| Domain registrar | SR&C's web address | SR&C admin |
| Anthropic (Claude API) | AI features | SR&C admin; the API key is pasted in Admin → AI assistant |
| Stripe | Online donations and payouts to SR&C's bank | SR&C finance lead |
| GitHub repository | The website's code and its history | SR&C, with the current developer added as a collaborator |
| Google for Nonprofits (optional) | Staff email inboxes | SR&C admin |

At handoff, the team transfers the GitHub repository to SR&C and removes its own access to AWS, Stripe and Anthropic once SR&C confirms it can sign in.
