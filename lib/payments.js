// Online gifts through Stripe Checkout. The donor chooses an amount on /give/donate, then pays
// on Stripe's own page (card, Apple Pay, Google Pay), so card details never reach this server.
// Stripe reports the result to /give/stripe-webhook, and the thank-you page checks it too.
//
// Turned on by an admin pasting SRCA's Stripe keys in Admin > Donations (kept encrypted in
// app_secrets), or by environment variables, which win when set (see docs/payments-setup.md):
//   STRIPE_SECRET_KEY      sk_test_... (test mode, no bank needed) or sk_live_... (real gifts)
//   STRIPE_WEBHOOK_SECRET  whsec_... from the webhook endpoint in the Stripe dashboard
// Until then the donate page shows the payment form as a preview: its button plays the
// thank-you animation and says online giving opens soon, and nothing is sent or charged.
const crypto = require("crypto");
const { designations, presets } = require("./donation-selection");
const { pool } = require("../db");

const API = (process.env.STRIPE_API_BASE || "https://api.stripe.com").replace(/\/$/, ""); // override for local tests
const secrets = require("./secrets");
const SECRET_NAMES = ["stripe_secret_key", "stripe_webhook_secret"];
// Keys saved in the admin, re-read at most once a minute so every server picks up a change.
let stored = { key: "", webhook: "", at: 0 };
async function refresh(force = false) {
  if (!pool || (!force && Date.now() - stored.at < 60 * 1000)) return;
  try {
    const s = await secrets.get(SECRET_NAMES);
    stored = { key: (s.stripe_secret_key || "").trim(), webhook: (s.stripe_webhook_secret || "").trim(), at: Date.now() };
  } catch (err) {
    console.error("payments: couldn't read the Stripe keys:", err.message);
    stored.at = Date.now();
  }
}
const fromEnv = () => Boolean((process.env.STRIPE_SECRET_KEY || "").trim());
const key = () => (process.env.STRIPE_SECRET_KEY || "").trim() || stored.key;
const webhookSecret = () => (process.env.STRIPE_WEBHOOK_SECRET || "").trim() || stored.webhook;
const configured = () => /^(sk|rk)_(test|live)_\S+$/.test(key());
const testMode = () => /^(sk|rk)_test_/.test(key());

const MIN_DOLLARS = 5;
const MAX_DOLLARS = 25000;

// Extra that covers Stripe's standard card fee (2.9% + 30c), so SRCA receives the full gift.
function feeCover(amountCents) {
  return Math.ceil((amountCents + 30) / (1 - 0.029)) - amountCents;
}

// Stripe's API takes form-encoded nested fields: line_items[0][price_data][currency]=usd
function encode(obj, prefix, out = []) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const name = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === "object") encode(v, name, out);
    else out.push(`${encodeURIComponent(name)}=${encodeURIComponent(String(v))}`);
  }
  return out.join("&");
}

async function stripe(method, path, params, idempotencyKey, useKey) {
  const headers = { Authorization: `Bearer ${useKey || key()}` };
  let body;
  if (params) { headers["Content-Type"] = "application/x-www-form-urlencoded"; body = encode(params); }
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  const res = await fetch(API + path, { method, headers, body, signal: AbortSignal.timeout(15000) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error?.message || `Stripe returned ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

// Saves the gift as "pending" and opens a Stripe Checkout page for it. Returns the page's URL.
async function startCheckout(g, { siteUrl }) {
  const total = g.amountCents + g.feeCoverCents;
  const { rows } = await pool.query(
    `insert into donations (amount_cents, fee_cover_cents, frequency, donor_name, donor_email, newsletter, designation, campaign_id, referral_source)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id`,
    [g.amountCents, g.feeCoverCents, g.frequency, g.name, g.email, g.newsletter, g.designation, g.campaignId, g.referral]);
  const id = rows[0].id;
  const monthly = g.frequency === "monthly";
  const label = `${monthly ? "Monthly gift" : "Gift"} to Solomon Rise & Care${g.campaignTitle ? `: ${g.campaignTitle}` : ""}`;
  const meta = { donation_id: id, designation: g.designation };
  const amount = String(g.amountCents / 100);
  const cancel = new URLSearchParams({ canceled: "1", frequency: g.frequency, designation: g.designation });
  cancel.set("amount", presets.includes(amount) ? amount : "other");
  if (!presets.includes(amount)) cancel.set("custom", amount);
  if (g.campaignId) cancel.set("campaign", g.campaignId);
  const params = {
    mode: monthly ? "subscription" : "payment",
    customer_email: g.email,
    client_reference_id: id,
    success_url: `${siteUrl}/give/thanks?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${siteUrl}/give/donate?${cancel}`,
    billing_address_collection: "auto",
    line_items: [{
      quantity: 1,
      price_data: {
        currency: "usd",
        unit_amount: total,
        product_data: { name: label.slice(0, 250), description: `Designation preference: ${designations[g.designation].label}` },
        recurring: monthly ? { interval: "month" } : undefined,
      },
    }],
    metadata: meta,
  };
  if (monthly) params.subscription_data = { metadata: meta, description: label.slice(0, 500) };
  else Object.assign(params, { submit_type: "donate", payment_intent_data: { metadata: meta, description: label.slice(0, 1000) } });
  try {
    const session = await stripe("POST", "/v1/checkout/sessions", params, `donation-${id}`);
    await pool.query("update donations set checkout_session_id = $2, livemode = $3, updated_at = now() where id = $1",
      [id, session.id, !!session.livemode]);
    return session.url;
  } catch (err) {
    await pool.query("update donations set status = 'failed', updated_at = now() where id = $1", [id]);
    throw err;
  }
}

// ---- Webhook ------------------------------------------------------------------------------
// Stripe signs each event: header "t=<time>,v1=<hmac>", HMAC-SHA256 of "<time>.<raw body>".
function verifySignature(raw, header, secret, toleranceSec = 300) {
  if (!secret || !header) return false;
  const parts = String(header).split(",").map((p) => p.split("="));
  const t = parts.find(([k]) => k === "t")?.[1];
  const sigs = parts.filter(([k]) => k === "v1").map(([, v]) => v);
  if (!t || !sigs.length || Math.abs(Date.now() / 1000 - Number(t)) > toleranceSec) return false;
  const expected = crypto.createHmac("sha256", secret).update(`${t}.${raw}`).digest("hex");
  return sigs.some((s) => s.length === expected.length && crypto.timingSafeEqual(Buffer.from(s), Buffer.from(expected)));
}

const dollars = (cents) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;

// Marks a gift paid (once), records the donor as a contact, counts it toward its goal and
// queues the thank-you email and the staff notice.
async function markPaid(donationId, info, orgEmail, siteUrl) {
  await require("./mailer").warm();
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `update donations set status = 'paid', paid_at = now(), updated_at = now(),
         payment_intent_id = coalesce($2, payment_intent_id), subscription_id = coalesce($3, subscription_id),
         donor_country = coalesce($4, donor_country), livemode = coalesce($5, livemode)
       where id = $1 and status in ('pending', 'failed', 'canceled') returning *`,
      [donationId, info.paymentIntent || null, info.subscription || null, info.country || null, info.livemode ?? null]);
    const d = rows[0];
    if (!d) { await client.query("rollback"); return null; } // already handled
    await afterPaid(client, d, { first: true, orgEmail, siteUrl });
    await client.query("commit");
    return d;
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function afterPaid(client, d, { first, orgEmail, siteUrl }) {
  const c = await client.query(
    `insert into contacts (email, name, country, status, newsletter, consent_at)
     values ($1, $2, $3, 'partner_donor', $4, now())
     on conflict ((lower(email))) do update set
       status = case when contacts.status in ('new', 'contacted', 'in_conversation') then 'partner_donor' else contacts.status end,
       newsletter = contacts.newsletter or excluded.newsletter,
       updated_at = now()
     returning id, newsletter_confirmed_at, unsubscribed_at`,
    [d.donor_email, d.donor_name, d.donor_country || "Unknown", d.newsletter]);
  const contactId = c.rows[0].id;
  // Updates by email start only after they confirm by email (double opt-in).
  if (first && d.newsletter && (!c.rows[0].newsletter_confirmed_at || c.rows[0].unsubscribed_at)) {
    await require("./mailer").queueConfirm(client, { contactId, email: d.donor_email, name: d.donor_name, siteUrl });
  }
  await client.query("update donations set contact_id = $2 where id = $1", [d.id, contactId]);
  const what = `${dollars(d.amount_cents)}${d.frequency === "monthly" ? (first ? " monthly gift (first payment)" : " monthly gift") : " gift"}`;
  await client.query("insert into contact_notes (contact_id, body) values ($1, $2)",
    [contactId, `Gave ${what} online${d.livemode === false ? " (TEST MODE, not real money)" : ""}. Donation #${d.id}.`]);
  // The goal's raised/donors totals update themselves from paid donations (migration 020).
  const test = d.livemode === false ? "[TEST] " : "";
  await client.query(`insert into email_outbox (kind, to_email, subject, body, contact_id) values ('donation_receipt', $1, $2, $3, $4)`,
    [d.donor_email, `${test}Thank you for your gift - Solomon Rise & Care`,
     `Hi ${d.donor_name},\n\nThank you for your ${what} to Solomon Rise & Care Association.` +
     `${d.fee_cover_cents ? ` You also added ${dollars(d.fee_cover_cents)} to cover card fees, so all of your gift goes to the work.` : ""}\n\n` +
     `Your gift pays for materials and local wages on projects led by Solomon Islanders: clean water, safe homes, schooling and local jobs. We'll share what it achieves, with photos from the field.\n\n` +
     (d.frequency === "monthly" ? `Your monthly gift continues each month until you ask us to stop. Just reply to this email to change or cancel it.\n\n` : "") +
     `Gift record: #${d.id}, ${dollars(d.amount_cents + d.fee_cover_cents)} charged on ${new Date().toLocaleDateString("en-US", { day: "numeric", month: "long", year: "numeric" })}. Stripe, our payment processor, also emails you a payment receipt.\n\n` +
     `See the results: ${siteUrl}/impact\n\nRising Together, Caring Forever.\nSolomon Rise & Care Association, Honiara, Solomon Islands`,
     contactId]);
  if (orgEmail) {
    await client.query(`insert into email_outbox (kind, to_email, subject, body, contact_id) values ('staff_notice', $1, $2, $3, $4)`,
      [orgEmail, `${test}New online gift: ${what} from ${d.donor_name}`,
       `${d.donor_name} <${d.donor_email}> gave ${what} online.\n\nDetails: ${siteUrl}/admin/donations\nDonor record: ${siteUrl}/admin/inquiries/${contactId}`,
       contactId]);
  }
}

// A monthly gift's later payments: a new paid row linked to the first gift.
async function recordRenewal(invoice, orgEmail, siteUrl) {
  const subscription = invoice.subscription || invoice.parent?.subscription_details?.subscription;
  if (!subscription || invoice.billing_reason === "subscription_create" || !invoice.amount_paid) return null;
  const client = await pool.connect();
  try {
    await client.query("begin");
    const first = (await client.query(
      "select * from donations where subscription_id = $1 and parent_id is null order by id limit 1", [subscription])).rows[0];
    if (!first) { await client.query("rollback"); return null; }
    const feeShare = first.fee_cover_cents;
    const amount = Math.max(100, invoice.amount_paid - feeShare);
    const ins = await client.query(
      `insert into donations (amount_cents, fee_cover_cents, frequency, status, donor_name, donor_email, donor_country, newsletter,
         giving_level_id, campaign_id, parent_id, subscription_id, invoice_id, livemode, payment_intent_id, paid_at, designation)
       values ($1, $2, 'monthly', 'paid', $3, $4, $5, false, $6, $7, $8, $9, $10, $11, $12, now(), $13)
       on conflict (invoice_id) do nothing returning *`,
      [amount, invoice.amount_paid - amount, first.donor_name, first.donor_email, first.donor_country,
       first.giving_level_id, first.campaign_id, first.id, subscription, invoice.id, !!invoice.livemode,
       typeof invoice.payment_intent === "string" ? invoice.payment_intent : null, first.designation]);
    if (!ins.rows[0]) { await client.query("rollback"); return null; }
    await afterPaid(client, ins.rows[0], { first: false, orgEmail, siteUrl });
    await client.query("commit");
    return ins.rows[0];
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// Handles one verified Stripe event. Returns a short description for the logs.
async function handleEvent(event, ctx) {
  const fresh = await pool.query("insert into stripe_events (id, type) values ($1, $2) on conflict do nothing returning id", [event.id, event.type]);
  if (!fresh.rows[0]) return "duplicate";
  try {
    return await applyEvent(event, ctx);
  } catch (err) {
    // Forget the event so Stripe's automatic retry is handled again.
    await pool.query("delete from stripe_events where id = $1", [event.id]).catch(() => {});
    throw err;
  }
}

async function applyEvent(event, { orgEmail, siteUrl }) {
  const o = event.data?.object || {};
  const donationId = Number(o.metadata?.donation_id || o.client_reference_id) || null;
  switch (event.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded":
      if (donationId && o.payment_status === "paid") {
        await markPaid(donationId, { paymentIntent: o.payment_intent, subscription: o.subscription, country: o.customer_details?.address?.country, livemode: o.livemode }, orgEmail, siteUrl);
        return "paid";
      }
      return "waiting for payment";
    case "checkout.session.async_payment_failed":
      if (donationId) await pool.query("update donations set status = 'failed', updated_at = now() where id = $1 and status = 'pending'", [donationId]);
      return "failed";
    case "checkout.session.expired":
      if (donationId) await pool.query("update donations set status = 'canceled', updated_at = now() where id = $1 and status = 'pending'", [donationId]);
      return "expired";
    case "invoice.paid":
      return (await recordRenewal(o, orgEmail, siteUrl)) ? "renewal" : "ignored";
    case "customer.subscription.deleted":
      await pool.query("update donations set subscription_ended_at = now(), updated_at = now() where subscription_id = $1 and subscription_ended_at is null", [o.id]);
      return "monthly gift ended";
    case "charge.refunded": {
      if (!o.refunded) return "partial refund (not changed)";
      const { rows } = await pool.query(
        `update donations set status = 'refunded', updated_at = now() where status = 'paid' and payment_intent_id = $1 returning id`,
        [o.payment_intent]);
      // Goal totals drop by themselves when a gift is refunded (migration 020).
      return rows.length ? "refunded" : "refund for unknown payment";
    }
    default:
      return "ignored";
  }
}

// The thank-you page: if the webhook hasn't arrived yet (or isn't set up), ask Stripe directly.
async function confirmSession(sessionId, ctx) {
  const { rows } = await pool.query("select * from donations where checkout_session_id = $1", [sessionId]);
  let d = rows[0];
  if (d && d.status === "pending" && configured()) {
    try {
      const s = await stripe("GET", `/v1/checkout/sessions/${encodeURIComponent(sessionId)}`);
      if (s.payment_status === "paid") {
        await markPaid(d.id, { paymentIntent: s.payment_intent, subscription: s.subscription, country: s.customer_details?.address?.country, livemode: s.livemode }, ctx.orgEmail, ctx.siteUrl);
        d = (await pool.query("select * from donations where id = $1", [d.id])).rows[0];
      }
    } catch (err) {
      console.error("Couldn't check the Stripe payment:", err.message);
    }
  }
  return d || null;
}

// ---- Admin > Donations: connect / disconnect Stripe ------------------------------------------
const KEY_FORMAT = /^(sk|rk)_(test|live)_[A-Za-z0-9]+$/;
// Checks the key with Stripe, then saves both keys encrypted. Returns the Stripe account's name.
async function connect({ secretKey, webhook }) {
  secretKey = String(secretKey || "").trim();
  webhook = String(webhook || "").trim();
  if (!KEY_FORMAT.test(secretKey)) throw new Error("That doesn't look like a Stripe secret key. It starts with sk_test_ or sk_live_.");
  if (webhook && !/^whsec_[A-Za-z0-9]+$/.test(webhook)) throw new Error("The webhook signing secret starts with whsec_.");
  let account;
  try {
    account = await stripe("GET", "/v1/account", null, null, secretKey);
  } catch (err) {
    throw new Error(err.status === 401 ? "Stripe didn't accept that key. Copy the Secret key again from Developers → API keys." : `Couldn't reach Stripe: ${err.message}`);
  }
  await secrets.put("stripe_secret_key", secretKey);
  if (webhook) await secrets.put("stripe_webhook_secret", webhook);
  await refresh(true);
  return { name: account.settings?.dashboard?.display_name || account.business_profile?.name || account.email || account.id,
    live: secretKey.includes("_live_"), chargesEnabled: account.charges_enabled !== false };
}
async function disconnect() {
  await secrets.remove(SECRET_NAMES);
  await refresh(true);
}
const status = () => ({ online: configured(), testMode: testMode(), webhook: Boolean(webhookSecret()), fromEnv: fromEnv() });

module.exports = { refresh, connect, disconnect, status, webhookSecret, configured, testMode, feeCover, startCheckout, verifySignature, handleEvent, confirmSession, dollars, MIN_DOLLARS, MAX_DOLLARS };
