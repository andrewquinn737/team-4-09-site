// Admin > Social: Facebook and Instagram statistics (read-only).
//   any staff role: view   editor/admin: refresh now   admin: connect and disconnect
const express = require("express");
const { requireLogin, requireRole, csrf } = require("../lib/auth");
const social = require("../lib/social");
const { pool } = require("../db");
const { audit } = require("../lib/dbadmin");

const router = express.Router();
const page = (fn) => (req, res, next) => fn(req, res, next).catch(next);
router.use(requireLogin);

const RANGES = { 7: "Last 7 days", 28: "Last 28 days", 90: "Last 90 days" };
// Approved field results not yet posted on social media (last 60 days), newest first.
async function readyToPost() {
  const { rows } = await pool.query(`
    select fe.id, coalesce(pr.name, b.name) as project, fe.entry_date, fe.people_served, fe.employees,
           (select count(*) from field_photos x where x.entry_uuid = fe.client_uuid and x.complete)::int as photos
    from field_entries fe left join projects pr on pr.id = fe.project_id left join businesses b on b.id = fe.business_id
    where fe.review_status = 'approved' and fe.posted_at is null and fe.entry_date > current_date - 60
    order by fe.entry_date desc, fe.id desc limit 8`);
  return rows;
}

const back = (msg) => `/admin/social?notice=${encodeURIComponent(msg)}`;

router.get("/", page(async (req, res) => {
  const days = RANGES[req.query.days] ? Number(req.query.days) : 28;
  const [data, ready] = await Promise.all([social.dashboard(days), readyToPost()]);
  res.render("admin/social", {
    title: "Social media", days, ranges: RANGES, ...data, ready,
    notice: req.query.notice || null, error: req.query.error || null,
    pages: null, siteUrl: `${req.protocol}://${req.get("host")}`,
  });
}));

// Step 1 of connecting: exchange the token and list the Pages this person manages.
router.post("/connect", requireRole("admin"), csrf, page(async (req, res) => {
  const appId = String(req.body.app_id || "").trim();
  const appSecret = String(req.body.app_secret || "").trim();
  const userToken = String(req.body.user_token || "").trim();
  if (!/^\d{5,25}$/.test(appId) || !appSecret || !userToken) {
    return res.redirect(`/admin/social?error=${encodeURIComponent("Fill in all three boxes: the App ID is a long number.")}`);
  }
  let pages;
  try {
    pages = await social.listPages({ appId, appSecret, userToken });
  } catch (err) {
    return res.redirect(`/admin/social?error=${encodeURIComponent("Meta said: " + err.message)}`);
  }
  if (!pages.length) {
    return res.redirect(`/admin/social?error=${encodeURIComponent("That token can't see any Facebook Pages. In Graph API Explorer, make sure you picked the SRCA Page and ticked every permission in the guide.")}`);
  }
  // Held in the (server-side) session only until a Page is chosen.
  req.session.socialPending = { appId, appSecret, pages, at: Date.now() };
  if (pages.length === 1) return finish(req, res, pages[0].id);
  res.render("admin/social", {
    title: "Social media", connected: false, pages: pages.map((p) => ({ id: p.id, name: p.name, instagram: p.instagram })),
    notice: null, error: null, days: 28, ranges: RANGES, siteUrl: `${req.protocol}://${req.get("host")}`,
    visits: {}, inquiryCounts: {}, inquiries: [], platforms: {}, recent: [], top: [], since: "", ready: [],
  });
}));

// Step 2: the chosen Page.
router.post("/connect/page", requireRole("admin"), csrf, page(async (req, res) => finish(req, res, String(req.body.page_id || ""))));

async function finish(req, res, pageId) {
  const pending = req.session.socialPending;
  delete req.session.socialPending;
  if (!pending || Date.now() - pending.at > 15 * 60 * 1000) return res.redirect(`/admin/social?error=${encodeURIComponent("That took too long. Please start again.")}`);
  const chosen = pending.pages.find((p) => p.id === pageId);
  if (!chosen) return res.redirect(`/admin/social?error=${encodeURIComponent("Choose one of the Pages listed.")}`);
  let result;
  try {
    result = await social.connect(chosen, pending, req.session.user.id);
  } catch (err) {
    return res.redirect(`/admin/social?error=${encodeURIComponent("Meta said: " + err.message)}`);
  }
  await audit(req, "connect", "social_accounts", chosen.id, { page: chosen.name, instagram: chosen.instagram ? chosen.instagram.username : null });
  const msg = `Connected ${chosen.name}${chosen.instagram ? " and @" + chosen.instagram.username : " (no Instagram account is linked to this Page yet)"}.`;
  res.redirect(result.ok ? back(msg) : back(msg + " Some numbers could not be fetched yet: " + result.errors.join("; ")));
}

router.post("/sync", requireRole("editor"), csrf, page(async (req, res) => {
  const r = await social.sync({ backfillDays: 3 });
  if (r.skipped) return res.redirect(back("A refresh is already running. Check back in a minute."));
  res.redirect(r.ok ? back("Updated from Facebook and Instagram.") : `/admin/social?error=${encodeURIComponent(r.errors.join("; "))}`);
}));

router.post("/disconnect", requireRole("admin"), csrf, page(async (req, res) => {
  await social.disconnect();
  await audit(req, "disconnect", "social_accounts", "all", {});
  res.redirect(back("Disconnected. Past numbers are kept; reconnect any time."));
}));

module.exports = router;
