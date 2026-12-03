// Admin > Donations: online gifts made through Stripe (lib/payments.js).
//   any staff role: view   admin: export CSV
const express = require("express");
const { pool } = require("../db");
const { requireLogin, requireRole, csrf } = require("../lib/auth");
const { designations } = require("../lib/donation-selection");
const payments = require("../lib/payments");
const { csvCell } = require("../lib/reports");
const { audit } = require("../lib/dbadmin");

const router = express.Router();
const page = (fn) => (req, res, next) => fn(req, res, next).catch(next);
router.use(requireLogin);

const STATUSES = ["paid", "pending", "failed", "refunded", "canceled"];

router.get("/", page(async (req, res) => {
  const status = STATUSES.includes(req.query.status) ? req.query.status : "";
  // Test-mode gifts are kept apart from real ones in every total.
  const live = payments.configured() && !payments.testMode();
  const [totals, list] = await Promise.all([
    pool.query(`select
        coalesce(sum(amount_cents) filter (where paid_at >= date_trunc('month', now())), 0)::bigint as month_cents,
        coalesce(sum(amount_cents) filter (where paid_at >= date_trunc('year', now())), 0)::bigint as year_cents,
        coalesce(sum(amount_cents), 0)::bigint as all_cents,
        count(*)::int as gifts,
        count(distinct lower(donor_email))::int as donors,
        count(distinct subscription_id) filter (where subscription_id is not null and subscription_ended_at is null)::int as monthly_donors
      from donations where status = 'paid' and livemode is not distinct from $1`, [live]),
    pool.query(`select d.*, g.title as level, c.title as campaign
      from donations d left join giving_levels g on g.id = d.giving_level_id left join campaigns c on c.id = d.campaign_id
      where ($1 = '' or d.status = $1) order by d.created_at desc, d.id desc limit 200`, [status]),
  ]);
  res.render("admin/donations", {
    title: "Donations", totals: totals.rows[0], list: list.rows, designations, status, statuses: STATUSES,
    ...payments.status(), dollars: payments.dollars,
    notice: req.query.notice || null, stripeError: req.query.error || null,
  });
}));

// ---- Connect Stripe (admins): paste the keys, the site checks them with Stripe -------------
router.post("/stripe", requireRole("admin"), csrf, page(async (req, res) => {
  try {
    const acct = await payments.connect({ secretKey: req.body.secret_key, webhook: req.body.webhook_secret });
    await audit(req, "connect", "app_secrets", "stripe", { account: acct.name, live: acct.live });
    const msg = `Connected to Stripe (${acct.name}). ${acct.live ? "Real gifts can now be made on the website." : "Test mode: use card 4242 4242 4242 4242; no real money moves."}`
      + (acct.live && !acct.chargesEnabled ? " Stripe hasn't finished checking the account yet, so it may refuse payments until it does." : "");
    res.redirect(`/admin/donations?notice=${encodeURIComponent(msg)}`);
  } catch (err) {
    res.redirect(`/admin/donations?error=${encodeURIComponent(err.message)}#stripe`);
  }
}));
router.post("/stripe/disconnect", requireRole("admin"), csrf, page(async (req, res) => {
  await payments.disconnect();
  await audit(req, "disconnect", "app_secrets", "stripe", {});
  res.redirect(`/admin/donations?notice=${encodeURIComponent("Disconnected from Stripe. The Give online page is back to the preview.")}`);
}));

router.get("/export.csv", requireRole("admin"), page(async (req, res) => {
  const { rows } = await pool.query(`select d.id, d.paid_at, d.status, d.frequency, round(d.amount_cents / 100.0, 2) as gift_usd,
      round(d.fee_cover_cents / 100.0, 2) as fee_cover_usd, d.donor_name, d.donor_email, d.donor_country, g.title as gift_option,
      c.title as goal, d.designation as designation_preference, d.parent_id as first_gift_id, d.livemode as real_money, d.referral_source, d.created_at
    from donations d left join giving_levels g on g.id = d.giving_level_id left join campaigns c on c.id = d.campaign_id
    order by d.created_at desc`);
  await audit(req, "export", "donations", null, { rows: rows.length });
  res.set("Content-Type", "text/csv; charset=utf-8");
  res.set("Content-Disposition", `attachment; filename="srca-donations-${new Date().toISOString().slice(0, 10)}.csv"`);
  const cols = rows.length ? Object.keys(rows[0]) : ["id"];
  res.send([cols.join(","), ...rows.map((r) => cols.map((c) => csvCell(r[c] instanceof Date ? r[c].toISOString() : r[c])).join(","))].join("\r\n") + "\r\n");
}));

module.exports = router;
