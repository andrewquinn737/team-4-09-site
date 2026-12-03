# Turning on online giving (Stripe)

The website's **Give online** page (`/give/donate`) is built and live. Donors choose:
- an amount (the Give page options, or any amount from $5 to $25,000),
- once or monthly,
- whether to add the card fee.

Then they pay on Stripe's secure page by card, Apple Pay or Google Pay. Card numbers never reach SRCA's server.

After a payment, the website:
- records the gift (**Admin → Donations**),
- adds the donor to **Admin → Inquiries** as a donor,
- counts it toward the goal shown on the Give page,
- emails the donor a thank-you and SRCA staff a notice.

Until the keys below are added, the page shows "Online giving opens soon" and charges nothing.

## INTEX demo donations

Set the server environment property `DONATION_DEMO_MODE=true` to let visitors
submit the donation form and see the confirmation and celebration. The demo works
without Stripe keys and takes precedence over configured keys. It requests no card
details and keeps only a confirmation ID in the visitor's session. It creates no
donation records, fundraising totals, or financial reporting entries and sends no emails.

Remove the property or set it to `false` to restore the regular donation flow.

## 1. Create the Stripe account (about 10 minutes, no bank needed)

1. Sign up at **dashboard.stripe.com/register** with SRCA's email.
2. The account starts in **test mode**. Test payments work right away: card `4242 4242 4242 4242`, any future date, any CVC. No real money moves.

> **Which country?** A Stripe account belongs to a business in a Stripe-supported country,
> and payouts go to a bank account in that country. **Solomon Islands is not a supported
> country.** SRCA is funded mainly by the Lindley family in the US, so the usual route is to
> open the account under a US organization that receives gifts for SRCA (with a US bank
> account), or under a related entity in Australia or New Zealand. Decide this before step 4.
> If the US organization is a registered 501(c)(3), Stripe offers discounted nonprofit fees
> (ask Stripe support).

## 2. Connect the website (test mode)

1. Stripe → **Developers → API keys**. Copy the **Secret key** (`sk_test_…`).
2. Stripe → **Developers → Webhooks → Add endpoint**:
   - URL: `https://app.4-09.is404.net/give/stripe-webhook`
   - Events:
     - `checkout.session.completed`
     - `checkout.session.async_payment_succeeded`
     - `checkout.session.async_payment_failed`
     - `checkout.session.expired`
     - `invoice.paid`
     - `customer.subscription.deleted`
     - `charge.refunded`
   - After saving, copy its **Signing secret** (`whsec_…`).
3. Elastic Beanstalk → team409-env → **Configuration → Updates, monitoring and logging →
   Environment properties**, add:

| Name | Value |
|---|---|
| `STRIPE_SECRET_KEY` | `sk_test_…` |
| `STRIPE_WEBHOOK_SECRET` | `whsec_…` |

4. Apply. Then make a test gift on `/give/donate`. It shows up in **Admin → Donations** marked *test*.

## 3. Recommended Stripe settings

- **Settings → Public details / Branding:** SRCA's name, logo and colors, so the payment page looks like SRCA.
- **Settings → Customer emails:** turn on **Successful payments** so Stripe emails a receipt. The website also sends its own thank-you.
- **Settings → Billing → Customer portal:** optional. It lets monthly donors manage their own gift. For now they reply to their receipt email, and staff change or cancel it in Stripe.

## 4. Taking real gifts (later)

1. In Stripe, **Activate payments**: organization details, a representative, and the **bank account for payouts**.
2. Switch the dashboard to **live mode**. Copy the live **Secret key** (`sk_live_…`), and add the same webhook endpoint and events in live mode to get its live `whsec_…`.
3. Replace both environment properties with the live values and apply.

Test gifts stay in the records but are left out of every total once live keys are in.

## Good to know

- **Refunds and stopping monthly gifts:** do these in the Stripe dashboard. Admin → Donations updates automatically through the webhook.
- **Fees:** the "cover the card fee" option adds Stripe's standard 2.9% + 30¢. If SRCA gets a different rate, change `feeCover` in `lib/payments.js` and `public/js/donate.js`.
- **Receipts:** the thank-you email does **not** claim the gift is tax-deductible. Add that wording only if the receiving organization is entitled to say so.
- **Stolen-card testing:** each visitor can open at most 8 payment pages per 10 minutes. Stripe Radar screens payments too.
