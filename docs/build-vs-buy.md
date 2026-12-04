# SR&C Website: Build vs. Buy

Last updated: Dec 3, 2026

## Recommendation

We recommend **building** the CRM and site management into one SR&C system, and sending email through **Amazon SES** inside it. That costs SR&C only hosting and pennies per email, instead of $45–$125+ a month for each bought tool, and it is the only option that ties the contact form, the field app, the public results and the AI together.

| Area | Choice | Why in one line |
| --- | --- | --- |
| CRM | Build (in the SR&C admin site) | Inquiries, owners, statuses, AI triage and the University board live next to the data they need; no per-user licence for 110 staff. |
| Site management | Build (in the SR&C admin site) | Public results must come from approved field entries, which no website builder can do. |
| Email | Configure Amazon SES, sent by our app | About $0.10–$0.16 per 1,000 emails, on SR&C's own domain, with no monthly fee. |

The main cost of building is that changes to the code need a developer. We reduce that with a technical README, a runbook and an admin site where staff change pages, results and records themselves.

## How we compared

We judged each option on cost, maintainability and fit with how SR&C actually works.

What SR&C needs that shaped the choice:

- **Results from data.** Public results, the Impact map and pillar pages must be calculated from field entries that staff approve, not typed into pages.
- **An offline field app.** About 110 local staff record work on low-cost Android phones with little or no data, and it must sync into the same database.
- **A small budget.** SR&C is funded mainly by one donor family, so monthly fees matter more than one-time build effort.
- **Many users, few power users.** Several staff use the admin site; per-user pricing grows fast.
- **Privacy and consent.** Photos and stories need consent records, guardian consent for children and a way to withdraw them.

The three options for each area:

- **Build:** our own code in the SR&C system, hosted on SR&C's AWS account.
- **Configure:** a general platform set up for SR&C (HubSpot, Salesforce, WordPress, Google Workspace).
- **Buy:** a ready-made nonprofit product (Bloomerang, Little Green Light, Squarespace, Mailchimp).

## CRM

Building wins on fit and cost; the bought tools are strong donor databases but don't connect to the field app, the AI triage or the University board.

| Option | Type | Cost per month | Maintainability | Fit for SR&C |
| --- | --- | --- | --- | --- |
| SR&C admin site (built) | Build | $0 extra (shares the AWS hosting) | Needs a developer for new features; staff manage records themselves | Best: inquiry form, owners, five statuses, 5-business-day flag, spam list, AI triage, CSV export and the University board in one place |
| [Little Green Light](https://www.trustradius.com/products/little-green-light/reviews/pros-and-cons) | Buy | From $45 (up to 2,500 records) | Vendor maintains it | Good donor database; separate login, no field data or AI triage |
| [Bloomerang CRM](https://bloomerang.com/benevon/) | Buy | From $125, billed annually | Vendor maintains it | Strong donor retention tools; more than SR&C needs today |
| [Salesforce Nonprofit Cloud](https://www.salesforce.com/uk/company/power-of-us/) | Configure | 10 licences free; [about $60 per extra user](https://www.salesforce.com/ca/nonprofit/pricing/) | Usually needs a paid consultant to set up and change | Very capable, but complex for a small team |
| [HubSpot](https://www.hubspot.com/nonprofits?app=1) | Configure | Free CRM; paid tiers 40% off | Easy to use; custom fields and pipelines take setup | The nonprofit discount is only for nonprofits registered in North America, Australia or New Zealand, so SR&C (registered in the Solomon Islands) pays full price for anything beyond the free tier |

If SR&C's donor list grows into the thousands and it hires a fundraiser, Little Green Light is the bought tool to revisit: it is the cheapest, and our CSV export can move contacts into it.

## Site management

Building is the only option where public results come straight from approved field entries; a website builder would turn them back into text someone types in.

| Option | Type | Cost per month | Maintainability | Fit for SR&C |
| --- | --- | --- | --- | --- |
| SR&C admin site (built) | Build | $0 extra (shares the AWS hosting) | Staff edit pages, stories, photos and business profiles in a visual editor; drafts, publishing and version history built in | Best: results, Impact map and pillar pages update from approved field entries; consent and withdrawal built in; pages kept under 1 MB for slow connections |
| [Squarespace](https://www.websitebuilderexpert.com/website-builders/squarespace/squarespace-pricing/) | Buy | $19–$99, billed annually | Easiest for non-technical staff; vendor handles updates | Weak: no link to field data, no consent records, heavier pages |
| WordPress on managed hosting ([WP Engine](https://allaboutcookies.org/wp-engine-pricing-guide), [Kinsta](https://kinsta.com/webhosting-for-nonprofits/?kaid=TZNKXFNBSZFZ)) | Configure | WP Engine from $25; Kinsta 15% off for nonprofits | Plugins need regular updates and are a common security risk | Possible with custom plugins, but that is building anyway, on a platform with more moving parts |

What we give up: Squarespace's polished templates and drag-and-drop layouts. Staff can still change text, photos and pages without a developer.

## Email

Amazon SES is the cheapest way to send the site's automatic emails from SR&C's own domain; staff inboxes are a separate, free choice.

| Option | Type | Cost per month | Maintainability | Fit for SR&C |
| --- | --- | --- | --- | --- |
| [Amazon SES](https://aws.amazon.com/ses/pricing?nc1=h_ls), sent by our app | Configure | [$0.10–$0.16 per 1,000 emails](https://www.emailsoftwareinsights.com/reviews/amazon-ses/pricing/), no monthly fee | One-time domain setup (SPF, DKIM, DMARC); then runs on its own | Best: auto-replies, staff notices, receipts and the AI-drafted newsletter all go out from the same system, with a queue that waits when sending is off |
| [Mailchimp](https://mailchimp.com/pricing/?like=1) | Buy | Free under 250 contacts; Standard from $20, [15% off for nonprofits](https://mailchimp.com/pro/) | Easy newsletter editor | Good for newsletters only; the site's automatic emails would still need SES |
| [Google Workspace for Nonprofits](https://www.google.com/nonprofits/workspace/compare/?hl=fa) | Configure | $0 per user | Google runs it | For staff inboxes (name@srca domain), not for the site's automatic emails. Worth adding alongside SES. |

At about 200 inquiries a month (an auto-reply and a staff notice each) plus a newsletter to 500 people, SR&C sends roughly 1,000 emails, which costs well under $1 a month on SES.

## Trade-offs and when to switch

Building saves money and fits SR&C best today, but SR&C takes on owning the code; here is what that means and when buying would make more sense.

What SR&C accepts by building:

- **Someone must look after the code.** New features and fixes need a developer, such as a future BYU student team through the University board. The README, runbook and threat model are written so a new developer can pick it up.
- **No vendor support line.** Problems go to the runbook first, then a developer.
- **SR&C owns the accounts.** AWS, the domain, Stripe and Anthropic accounts must be in SR&C's name, not a student's.

When SR&C should revisit buying:

- The donor list passes a few thousand people and SR&C hires a fundraiser who needs donor-retention tools → move contacts to Little Green Light with the CSV export, and keep the site and field app as they are.
- Newsletters become a big part of fundraising and staff want a drag-and-drop editor → add Mailchimp for newsletters only; keep SES for the site's automatic emails.
- No developer is available for a year or more and the site needs changes → the public pages could move to Squarespace, but results would then have to be typed in by hand.

## Conclusion

**Building on AWS is the right choice for SR&C's CRM, site management and email.** We compared building, configuring an existing tool and buying one for each area, and building wins on all three measures:

- **Cost:** the CRM and site management share SR&C's AWS hosting at no extra cost, and email through Amazon SES costs well under $1 a month. Bought tools would add $45–$125+ a month each, and Salesforce or HubSpot charge per user beyond their free tiers.
- **Maintainability:** staff update pages, results, records and contacts themselves in the admin site, with drafts, publishing and version history. Code changes need a developer, which the README, runbook and threat model are written to support.
- **Fit:** only the system we built turns approved field entries into public results and connects the contact form, CRM, field app, AI triage and University board in one place, with consent records for every photo and story.

SR&C should keep the system we built on AWS, send email through Amazon SES, and revisit buying only if one of the situations above comes up.

## Sources

Prices checked December 3, 2026: [Bloomerang pricing](https://bloomerang.com/benevon/) · [Little Green Light on TrustRadius](https://www.trustradius.com/products/little-green-light/reviews/pros-and-cons) · [Salesforce Power of Us](https://www.salesforce.com/uk/company/power-of-us/) · [Salesforce Nonprofit Cloud pricing](https://www.salesforce.com/ca/nonprofit/pricing/) · [HubSpot for Nonprofits](https://www.hubspot.com/nonprofits?app=1) · [Squarespace pricing (Website Builder Expert)](https://www.websitebuilderexpert.com/website-builders/squarespace/squarespace-pricing/) · [WP Engine pricing guide](https://allaboutcookies.org/wp-engine-pricing-guide) · [Kinsta for nonprofits](https://kinsta.com/webhosting-for-nonprofits/?kaid=TZNKXFNBSZFZ) · [Amazon SES pricing](https://aws.amazon.com/ses/pricing?nc1=h_ls) · [Mailchimp pricing](https://mailchimp.com/pricing/?like=1) · [Google Workspace for Nonprofits](https://www.google.com/nonprofits/workspace/compare/?hl=fa)
