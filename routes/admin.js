// Admin site for SRCA staff: login, first-time setup, dashboard and user management.
// Later phases add the CRM inbox, content editing, field-entry review and AI tools.
const express = require("express");
const { pool } = require("../db");
const { requireLogin, requireRole, hashPassword, verifyLogin, csrf, csrfOk } = require("../lib/auth");
const { RANGES, pickRange, getReport, getExportRows, toCsv, csvCell } = require("../lib/reports");
const inq = require("../lib/inquiries");
const { audit } = require("../lib/dbadmin");
const mfa = require("../lib/mfa");
const resets = require("../lib/passwordReset");
const mailer = require("../lib/mailer");

const router = express.Router();
// Staff pages are personal and carry one-time form tokens: never let a browser reuse an old copy
// (an old login page has an expired token, which used to fail with "Form expired").
router.use((req, res, next) => { res.set("Cache-Control", "no-store"); next(); });
const page = (fn) => (req, res, next) => fn(req, res, next).catch(next);

// Login rate limit: at most 10 attempts per IP per 15 minutes (kept in memory per server).
const attempts = new Map();
function loginLimit(req, res, next) {
  const now = Date.now();
  const recent = (attempts.get(req.ip) || []).filter((t) => now - t < 15 * 60 * 1000);
  if (recent.length >= 10) {
    return res.status(429).render("admin/login", { title: "Staff login", error: "Too many attempts. Wait 15 minutes and try again.", email: "", next: "" });
  }
  recent.push(now);
  attempts.set(req.ip, recent);
  next();
}

// Sidebar badges (views/partials/admin-header.ejs): new inquiries, entries waiting for review,
// failed emails. One small query per staff page; a failure just hides the badges.
router.use(async (req, res, next) => {
  const u = req.session && req.session.user;
  if (!u || u.role === "field" || req.method !== "GET") return next();
  try {
    const { rows } = await pool.query(`select
        (select count(*) from contacts where status = 'new' and not is_spam)::int as inquiries,
        (select count(distinct i.contact_id) from inquiries i join contacts c on c.id = i.contact_id where not c.is_spam
           and i.first_response_at is null and business_days_between(i.submitted_at::date, current_date) >= 5)::int as overdue,
        (select count(*) from field_entries where review_status = 'pending')::int as pending,
        (select count(*) from uni_applications a join contacts c on c.id = a.contact_id where a.status = 'new' and not c.is_spam)::int as "uniNew",
        (select count(*) from email_outbox where status = 'failed')::int as "emailsFailed",
        (select count(*) from contacts where is_spam and status <> 'closed')::int as spam`);
    res.locals.navCounts = rows[0];
  } catch (err) {
    res.locals.navCounts = {};
  }
  next();
});

const userCount = async () => (await pool.query("select count(*)::int as n from users")).rows[0].n;
const safeNext = (url) => (typeof url === "string" && url.startsWith("/admin") && !url.startsWith("//") ? url : "/admin");

// First-time setup: only available while there are no staff accounts at all.
router.get("/setup", page(async (req, res) => {
  if (await userCount()) return res.redirect("/admin/login");
  res.render("admin/setup", { title: "Set up the first admin", error: null, form: {} });
}));

router.post("/setup", csrf, page(async (req, res) => {
  if (await userCount()) return res.redirect("/admin/login");
  const { name = "", email = "", password = "", confirm = "" } = req.body;
  let error = null;
  if (!name.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) error = "Enter your name and a valid email.";
  else if (password.length < 12) error = "Use a password of at least 12 characters.";
  else if (password !== confirm) error = "The passwords don't match.";
  if (error) return res.status(400).render("admin/setup", { title: "Set up the first admin", error, form: { name, email } });
  const { rows } = await pool.query(
    "insert into users (email, name, role, password_hash) values ($1, $2, 'admin', $3) returning id, email, name, role",
    [email.trim().toLowerCase(), name.trim(), await hashPassword(password)]);
  req.session.regenerate((err) => {
    if (err) throw err;
    req.session.user = rows[0];
    if (mfa.required()) { req.session.mfaSetup = true; return res.redirect("/admin/security?setup=1"); }
    req.session.mfaChecked = true;
    res.redirect("/admin");
  });
}));

router.get("/login", page(async (req, res) => {
  if (!(await userCount())) return res.redirect("/admin/setup");
  if (req.session.user) return res.redirect("/admin");
  delete req.session.mfaPending;
  const NOTICE = { "password-changed": "Your password is changed, and you're signed out everywhere else. Sign in with the new one." };
  res.render("admin/login", { title: "Staff login", error: null, notice: NOTICE[req.query.notice] || null, email: "", next: safeNext(req.query.next) });
}));

router.post("/login", loginLimit, page(async (req, res) => {
  const { email = "", password = "" } = req.body;
  // A login page left open past the session timeout has an expired token: show the login
  // page again with a fresh one, instead of an error page.
  if (!csrfOk(req)) {
    return res.status(403).render("admin/login", { title: "Staff login", error: "This login page had expired. Please enter your password again.", email, next: safeNext(req.body.next) });
  }
  const user = await verifyLogin(email.trim(), password);
  if (!user) {
    return res.status(401).render("admin/login", { title: "Staff login", error: "That email and password don't match.", email, next: safeNext(req.body.next) });
  }
  // Field staff accounts only work in the field app (/field), never here.
  if (user.role === "field") {
    return res.status(403).render("admin/login", { title: "Staff login", error: "Field staff accounts sign in to the field app at /field.", email, next: safeNext(req.body.next) });
  }
  // Second step. Someone with a passkey or authenticator app confirms it on the next page;
  // someone with neither is signed in but can only use Sign-in security until they add one.
  // The shared judges' demo account (read-only) skips the second step.
  const methods = user.mfa_exempt ? { any: false } : await mfa.summary(user.id);
  const nextUrl = safeNext(req.body.next);
  // New session id on login, so an old (possibly stolen) id can't be reused.
  req.session.regenerate((err) => {
    if (err) return res.status(500).render("error", { title: "Error", message: "Couldn't start your session." });
    if (methods.any) {
      req.session.mfaPending = { user, next: nextUrl, at: Date.now(), tries: 0 };
      return res.redirect("/admin/login/verify");
    }
    req.session.user = user;
    if (mfa.required() && !user.mfa_exempt) {
      req.session.mfaSetup = true;
      return res.redirect("/admin/security?setup=1");
    }
    req.session.mfaChecked = true;
    res.redirect(nextUrl);
  });
}));

// ---- Second step of signing in ---------------------------------------------------------
const PENDING_MS = 10 * 60 * 1000;
const MAX_TRIES = 8;
// The half-signed-in person (password correct, second step not done yet), or null if too old.
function pending(req) {
  const p = req.session.mfaPending;
  if (!p || Date.now() - p.at > PENDING_MS || p.tries >= MAX_TRIES) return null;
  return p;
}
const origin = (req) => `${req.protocol}://${req.get("host")}`;
function finishLogin(req, res, p, how) {
  req.session.regenerate((err) => {
    if (err) return res.status(500).render("error", { title: "Error", message: "Couldn't start your session." });
    req.session.user = p.user;
    req.session.mfaChecked = true;
    req.session.save(() => {
      if (how === "json") return res.json({ ok: true, redirect: p.next });
      res.redirect(p.next);
    });
  });
}
const verifyPage = async (req, res, p, error, status = 200) => {
  const methods = await mfa.summary(p.user.id);
  res.status(status).render("admin/login-verify", {
    title: "Confirm it's you", error, methods, name: p.user.name.split(" ")[0],
    show: req.query.use || (methods.passkeys ? "passkey" : "totp"),
  });
};
const expired = (res) => res.status(401).render("admin/login", { title: "Staff login", error: "That sign-in took too long or had too many wrong codes. Please enter your password again.", email: "", next: "/admin" });

router.get("/login/verify", page(async (req, res) => {
  const p = pending(req);
  if (!p) { delete req.session.mfaPending; return req.session.user ? res.redirect("/admin") : expired(res); }
  await verifyPage(req, res, p, null);
}));

router.post("/login/verify", page(async (req, res) => {
  const p = pending(req);
  if (!p) { delete req.session.mfaPending; return expired(res); }
  if (!csrfOk(req)) return verifyPage(req, res, p, "This page had expired. Please try again.", 403);
  p.tries += 1;
  const code = String(req.body.code || "").trim();
  const ok = req.body.method === "recovery" ? await mfa.useRecoveryCode(p.user.id, code) : await mfa.verifyTotp(p.user.id, code);
  if (ok) {
    if (req.body.method === "recovery") p.next = "/admin/security?recovery=used";
    return finishLogin(req, res, p, "html");
  }
  req.query.use = req.body.method === "recovery" ? "recovery" : "totp";
  const left = MAX_TRIES - p.tries;
  await verifyPage(req, res, p, req.body.method === "recovery"
    ? "That recovery code isn't right, or it has already been used."
    : `That code isn't right. Check the time on your phone is set automatically, then try the newest code.${left <= 3 ? ` ${left} tries left.` : ""}`, 401);
}));

// Passkey: the browser asks for a challenge, then sends back the signed answer.
const json = express.json({ limit: "64kb" });
router.post("/login/verify/passkey-options", json, page(async (req, res) => {
  const p = pending(req);
  if (!p || !csrfOk(req)) return res.status(401).json({ error: "Your sign-in expired. Reload the page and start again." });
  const options = await mfa.authenticationOptions(p.user.id, origin(req));
  req.session.mfaChallenge = options.challenge;
  res.json(options);
}));
router.post("/login/verify/passkey", json, page(async (req, res) => {
  const p = pending(req);
  const challenge = req.session.mfaChallenge;
  delete req.session.mfaChallenge;
  if (!p || !csrfOk(req) || !challenge) return res.status(401).json({ error: "Your sign-in expired. Reload the page and start again." });
  p.tries += 1;
  let ok = false;
  try { ok = await mfa.verifyPasskey(p.user.id, req.body.response, challenge, origin(req)); } catch (err) { ok = false; }
  if (!ok) return res.status(401).json({ error: "That passkey didn't work. Try again, or use another way below." });
  finishLogin(req, res, p, "json");
}));

router.post("/logout", csrf, (req, res) => {
  req.session.destroy(() => res.redirect("/admin/login"));
});

// ---- Forgot password ----------------------------------------------------------------------
// Ask for a link by email. The answer is the same whether or not the email has an account,
// and the email is sent in the background, so the page can't be used to find staff emails.
const resetAsks = new Map();
router.get("/forgot", (req, res) => {
  res.render("admin/forgot", { title: "Forgot password", sent: false, error: null, email: "", emailOn: mailer.configured() });
});
router.post("/forgot", page(async (req, res) => {
  const email = String(req.body.email || "").trim().toLowerCase().slice(0, 200);
  const view = (opts) => res.render("admin/forgot", { title: "Forgot password", sent: false, error: null, email, emailOn: mailer.configured(), ...opts });
  if (!csrfOk(req)) return view({ error: "This page had expired. Please try again." });
  if (!mailer.configured()) return view({});
  const now = Date.now();
  const recent = (resetAsks.get(req.ip) || []).filter((t) => now - t < 15 * 60 * 1000);
  if (recent.length >= 5) return res.status(429).render("admin/forgot", { title: "Forgot password", sent: false, email, emailOn: true, error: "Too many requests. Wait 15 minutes and try again." });
  recent.push(now);
  resetAsks.set(req.ip, recent);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return view({ error: "Enter the email you sign in with." });

  const siteUrl = res.locals.siteUrl;
  const ip = req.ip;
  (async () => {
    const u = (await pool.query("select id, name, email, role from users where lower(email) = $1 and is_active", [email])).rows[0];
    if (!u || (await resets.recentCount(u.id)) >= 3) return;
    const token = await resets.create(u.id, { ip, hours: 1 });
    await mailer.sendNow({ kind: "password_reset", to: u.email, subject: "Reset your SR&C password",
      body: `Hi ${u.name},\n\nSomeone (hopefully you) asked to reset the password for your SR&C ${u.role === "field" ? "field app" : "admin"} account.\n\n`
        + `Set a new password here (the link works once, for 1 hour):\n${siteUrl}/admin/reset/${token}\n\n`
        + `If you didn't ask for this, ignore this email; your password stays the same.\n\nSolomon Rise & Care Association` });
  })().catch((err) => console.error("password reset email:", err.message));
  view({ sent: true });
}));

// The link from the email (or from an admin): choose a new password.
router.get("/reset/:token", page(async (req, res) => {
  res.set("Referrer-Policy", "no-referrer");
  const r = await resets.find(req.params.token);
  res.render("admin/reset", { title: "Choose a new password", ok: !!r, who: r, error: null, token: req.params.token });
}));
router.post("/reset/:token", page(async (req, res) => {
  res.set("Referrer-Policy", "no-referrer");
  const token = req.params.token;
  const password = String(req.body.password || "");
  const confirm = String(req.body.confirm || "");
  const r = await resets.find(token);
  const again = (error) => res.status(400).render("admin/reset", { title: "Choose a new password", ok: !!r, who: r, error, token });
  if (!r) return again(null);
  if (!csrfOk(req)) return again("This page had expired. Please type the new password again.");
  if (password.length < 12) return again("Use a password of at least 12 characters.");
  if (password.length > 200) return again("That password is too long.");
  if (password !== confirm) return again("The two passwords don't match.");
  if (password.toLowerCase() === r.email.toLowerCase()) return again("Don't use your email as your password.");
  const done = await resets.complete(token, password);
  if (!done) return again(null);
  await pool.query("insert into audit_log (user_id, user_email, action, table_name, row_id, details) values ($1, $2, 'update', 'users', $3, $4)",
    [done.user_id, done.email, String(done.user_id), JSON.stringify({ password: "changed with a reset link" })]).catch(() => {});
  req.session.regenerate(() => {
    if (done.role === "field") return res.render("admin/reset", { title: "Password changed", ok: true, who: done, error: null, token: null, changed: true });
    res.redirect("/admin/login?notice=password-changed");
  });
}));

// Every other admin page: sessions from before two-step sign-in must sign in again, and
// someone who still has to add a second step can only use Sign-in security (and log out).
router.use((req, res, next) => {
  const s = req.session;
  if (!s || !s.user || s.user.role === "field") return next();
  if (s.mfaSetup) {
    if (!mfa.required()) { delete s.mfaSetup; s.mfaChecked = true; return next(); }
    if (req.path === "/security" || req.path.startsWith("/security/")) return next();
    return res.redirect("/admin/security?setup=1");
  }
  if (!s.mfaChecked && mfa.required() && !s.user.mfa_exempt) {
    return s.regenerate(() => res.redirect(`/admin/login?next=${encodeURIComponent(req.originalUrl)}`));
  }
  next();
});
router.use("/security", require("./admin-security"));

// Overview: what needs attention, plus a few key numbers. Every section is in the sidebar.
router.get("/", requireLogin, page(async (req, res) => {
  const payments = require("../lib/payments");
  const live = payments.configured() && !payments.testMode(); // count test gifts only while testing
  const { rows } = await pool.query(`select
      (select count(*) from contacts where status = 'new' and not is_spam)::int as new_contacts,
      (select count(distinct i.contact_id) from inquiries i join contacts c on c.id = i.contact_id where not c.is_spam
         and i.first_response_at is null and business_days_between(i.submitted_at::date, current_date) >= 5)::int as overdue_inquiries,
      (select count(*) from field_entries where review_status = 'pending')::int as pending,
      (select count(*) from email_outbox where status = 'failed')::int as emails_failed,
      (select count(*) from email_outbox where status = 'queued')::int as emails_queued,
      (select count(*) from contacts where newsletter and newsletter_confirmed_at is not null and unsubscribed_at is null and not is_spam)::int as subscribers,
      (select coalesce(sum(amount_cents), 0) from donations where status = 'paid' and livemode is not distinct from $1
         and paid_at >= date_trunc('month', now()))::bigint as gifts_month_cents,
      (select count(distinct subscription_id) from donations where status = 'paid' and livemode is not distinct from $1
         and subscription_id is not null and subscription_ended_at is null)::int as monthly_donors,
      (select count(*) from inquiries where submitted_at > now() - interval '28 days')::int as inquiries_28,
      (select count(*) from field_entries where review_status = 'approved' and entry_date > current_date - 28)::int as results_28,
      (select count(*) from campaigns where active)::int as campaigns,
      (select count(*) from social_accounts)::int as social_accounts,
      (select coalesce(sum(amount_cents), 0) from donations where status = 'paid' and livemode is not distinct from $1)::bigint as gifts_total_cents,
      (select count(distinct lower(donor_email)) from donations where status = 'paid' and livemode is not distinct from $1)::int as donors_total,
      (select coalesce(sum(people_served), 0) from field_entries where review_status = 'approved')::int as people_reached,
      (select count(*) from field_entries where review_status = 'approved')::int as results_total,
      (select count(distinct entry_id) from field_entry_revisions where status = 'pending')::int as entries_with_edits,
      (select count(*) from field_entries e where e.review_status = 'pending'
         or exists (select 1 from field_entry_revisions r where r.entry_id = e.id and r.status = 'pending'))::int as awaiting`, [live]);
  res.render("admin/dashboard", {
    title: "Overview", stats: rows[0], mailOn: require("../lib/mailer").configured(),
    payOn: payments.configured(), payTest: payments.testMode(),
  });
}));

// ---- Pages & stories: edit any wording on the public site, build new pages, and the
// news stories. All in routes/admin-site.js.
router.use("/content", requireLogin, require("./admin-site"));
// Friendly editors: board & team, partners, gift options, goals, documents: routes/admin-records.js
router.use("/records", requireLogin, require("./admin-records"));
// Photo library with consent records: routes/admin-photos.js
router.use("/photos", requireLogin, require("./admin-photos"));
// Story editor (draft, preview, publish, versions): routes/admin-stories.js
router.use("/stories", requireLogin, require("./admin-stories"));
// Photo and PDF uploads (JSON endpoints used by the pickers): routes/admin-files.js
router.use("/files", requireRole("editor"), require("./admin-files"));

// ---- Give page: gift options, goals and the Give page's own wording -----------------------
// (Online gifts themselves are under Donations: routes/admin-donations.js.)
// Retired keys from before online giving: the donate page replaced the external link.
const RETIRED_GIVE_KEYS = ["give_online_url", "give_online_label"];
router.get("/give", requireLogin, page(async (req, res) => {
  const [levels, campaigns, text, totals] = await Promise.all([
    pool.query(`select g.id, g.amount, g.title, g.description, g.active, p.name as pillar,
                  (select count(*) from donations d where d.giving_level_id = g.id and d.status = 'paid')::int as gifts
                from giving_levels g left join pillars p on p.id = g.pillar_id order by g.sort_order, g.amount`),
    pool.query("select id, title, goal_amount, raised_amount, donor_count, active, ends_on from campaigns order by active desc, updated_at desc"),
    pool.query("select key, value, updated_at from site_text where key like 'give\\_%' order by key"),
    pool.query("select count(*)::int as n from giving_levels where active"),
  ]);
  res.render("admin/give", {
    title: "Giving", levels: levels.rows, campaigns: campaigns.rows,
    text: text.rows.filter((t) => !RETIRED_GIVE_KEYS.includes(t.key)), online: require("../lib/payments").configured(),
  });
}));

// ---- Reports (any staff role can view; only admins can export) -------------------------
router.get("/reports", requireLogin, page(async (req, res) => {
  const range = pickRange(req.query.range);
  const report = await getReport(range);
  res.render("admin/reports", { title: "Reports", range, ranges: RANGES, ...report });
}));

// CSV of approved field entries. Admin only, because exports are the easiest way for
// data to leave the system (brief: "export to CSV (admins only)").
router.get("/reports/export.csv", requireRole("admin"), page(async (req, res) => {
  const range = pickRange(req.query.range);
  const rows = await getExportRows(range);
  const stamp = new Date().toISOString().slice(0, 10);
  console.log(`export: ${req.session.user.email} downloaded ${rows.length} field entries (range=${range})`);
  res.set("Content-Type", "text/csv; charset=utf-8");
  res.set("Content-Disposition", `attachment; filename="srca-field-entries-${range}-${stamp}.csv"`);
  res.set("Cache-Control", "no-store");
  res.send(toCsv(rows));
}));

// ---- Inquiries / lite CRM (brief: "Lite CRM") ------------------------------------------
// Viewers can read; editors and admins can change status, owner, notes and people;
// only admins can export or delete. Every change goes into the audit log.
// Owners must be able to act on a contact (reply, change status), so viewers aren't offered.
// The current owner stays in the list even if their role changed, so saving doesn't clear it.
const staffList = async (keepId = null) => (await pool.query(
  "select id, name from users where (is_active and role in ('admin', 'editor')) or id = $1 order by name", [keepId])).rows;
const contactId = (req) => (/^\d+$/.test(req.params.id) ? Number(req.params.id) : null);

router.get("/inquiries", requireRole("viewer"), page(async (req, res) => {
  const filters = { type: req.query.type, status: req.query.status, pillar: req.query.pillar, owner: req.query.owner, overdue: req.query.overdue, spam: req.query.spam };
  const [contacts, summary, staff, pillars] = await Promise.all([
    inq.listContacts(filters), inq.counts(), staffList(),
    pool.query("select id, name from pillars order by sort_order"),
  ]);
  res.render("admin/inquiries", { title: "Inquiries", contacts, summary, staff, pillars: pillars.rows, filters, inq, notice: req.query.notice || null });
}));

// CSV of every inquiry with its contact. Admin only (brief), logged in the audit log.
router.get("/inquiries/export.csv", requireRole("admin"), page(async (req, res) => {
  const rows = await inq.exportRows();
  await audit(req, "export", "inquiries", null, { rows: rows.length });
  const headers = ["contact_id", "name", "email", "phone", "organization", "org_role", "country", "us_state", "status", "owner",
    "newsletter", "inquiry_id", "inquiry_type", "pillars", "support", "giving_range", "university_program", "message", "submitted_at", "first_response_at"];
  const csv = [headers.join(",")].concat(rows.map((r) => headers.map((h) => csvCell(r[h])).join(","))).join("\r\n") + "\r\n";
  res.set("Content-Type", "text/csv; charset=utf-8");
  res.set("Content-Disposition", `attachment; filename="srca-inquiries-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.set("Cache-Control", "no-store");
  res.send(csv);
}));

router.get("/inquiries/:id", requireRole("viewer"), page(async (req, res, next) => {
  const id = contactId(req);
  const data = id && await inq.getContact(id);
  if (!data) return next();
  const ai = require("../lib/ai");
  const latest = data.inquiries[0];
  const [aiReviews, pillarList] = await Promise.all([
    latest ? inq.reviewsFor(latest.id) : [],
    pool.query("select slug, name from pillars order by sort_order").then((r) => r.rows),
  ]);
  res.render("admin/inquiry", { title: data.contact.name, ...data, staff: await staffList(data.contact.owner_id), inq, aiReviews, pillarList, saved: req.query.saved || "", why: String(req.query.why || "").slice(0, 300),
    mailOn: mailer.configured(), aiOn: (await ai.status()).on, replyDraft: (req.session.replyDrafts || {})[data.contact.id] || null });
}));

// ---- Reply to a contact by email (logged in contact_replies, sent through the email queue) ----
router.post("/inquiries/:id/reply", requireRole("editor"), csrf, page(async (req, res, next) => {
  const id = contactId(req);
  const c = id && (await pool.query("select id, email, name, status from contacts where id = $1", [id])).rows[0];
  if (!c) return next();
  const subject = String(req.body.subject || "").replace(/\s+/g, " ").trim().slice(0, 200);
  const body = String(req.body.body || "").replace(/\r\n?/g, "\n").trim().slice(0, 10000);
  const drafts = (req.session.replyDrafts = req.session.replyDrafts || {});
  drafts[id] = { subject, body, ai: req.body.ai_drafted === "1" };
  if (!subject || !body) return res.redirect(303, `/admin/inquiries/${id}?saved=reply-empty#reply`);
  if (/\[[^\]\n]{2,80}\]/.test(body) && req.body.placeholders_ok !== "1") return res.redirect(303, `/admin/inquiries/${id}?saved=reply-placeholders#reply`);
  const client = await pool.connect();
  let replyId;
  try {
    await client.query("begin");
    const email = (await client.query(`insert into email_outbox (kind, to_email, subject, body, contact_id) values ('staff_reply', $1, $2, $3, $4) returning id`,
      [c.email, subject, body, c.id])).rows[0].id;
    replyId = (await client.query(`insert into contact_replies (contact_id, user_id, to_email, subject, body, email_id, ai_drafted)
      values ($1, $2, $3, $4, $5, $6, $7) returning id`, [c.id, req.session.user.id, c.email, subject, body, email, req.body.ai_drafted === "1"])).rows[0].id;
    await client.query("update inquiries set first_response_at = now() where contact_id = $1 and first_response_at is null", [c.id]);
    await client.query("update contacts set status = case when status = 'new' then 'contacted' else status end, is_spam = false, updated_at = now() where id = $1", [c.id]);
    await client.query("commit");
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  delete drafts[id];
  await audit(req, "send", "contact_replies", replyId, { contact_id: c.id, to: c.email, subject, ai_drafted: req.body.ai_drafted === "1" });
  if (mailer.configured()) mailer.sendQueued(20).catch((err) => console.error("mailer:", err.message));
  res.redirect(303, `/admin/inquiries/${id}?saved=${mailer.configured() ? "reply-sent" : "reply-queued"}#replies`);
}));

// AI: draft a reply (returns JSON for the reply form; nothing is sent or saved).
router.post("/inquiries/:id/ai-draft", requireRole("editor"), json, csrf, page(async (req, res, next) => {
  const id = contactId(req);
  const data = id && await inq.getContact(id);
  if (!data) return next();
  const ai = require("../lib/ai");
  try {
    const draft = await ai.draftReply({ contact: data.contact, inquiries: data.inquiries, notes: data.notes, replies: data.replies,
      staffName: req.session.user.name, guidance: String((req.body && req.body.guidance) || "").slice(0, 1000) });
    await audit(req, "ai", "contacts", id, { task: "draft_reply" });
    res.json(draft);
  } catch (err) {
    if (!(err instanceof ai.AiError)) throw err;
    res.status(503).json({ error: err.message });
  }
}));

// AI: summarize and check the newest message again.
router.post("/inquiries/:id/ai-triage", requireRole("editor"), csrf, page(async (req, res, next) => {
  const id = contactId(req);
  const i = id && (await pool.query("select id from inquiries where contact_id = $1 order by submitted_at desc limit 1", [id])).rows[0];
  if (!i) return next();
  const r = await inq.triageInquiry(i.id, { force: true });
  if (r && r.error) return res.redirect(303, `/admin/inquiries/${id}?saved=ai-error&why=${encodeURIComponent(r.error)}`);
  await audit(req, "ai", "inquiries", i.id, { task: "triage" });
  res.redirect(303, `/admin/inquiries/${id}?saved=ai-triaged`);
}));

// Accept or change one AI suggestion on the contact's newest message (type, pillar, value, owner).
// Accept applies the AI's value; Change applies the one staff picked. Both are logged (025).
router.post("/inquiries/:id/ai-review", requireRole("editor"), csrf, page(async (req, res, next) => {
  const id = contactId(req);
  const field = ["type", "pillar", "value", "owner"].includes(req.body.field) ? req.body.field : null;
  const i = id && field && (await pool.query("select id, ai_triage from inquiries where contact_id = $1 order by submitted_at desc limit 1", [id])).rows[0];
  if (!i) return next();
  const ai = inq.aiValue(i.ai_triage, field);
  const value = req.body.decision === "accept" ? ai : String(req.body.value || "");
  const back = (q) => res.redirect(303, `/admin/inquiries/${id}?${q}#ai-suggestions`);
  if (field === "owner") {
    const ownerId = /^\d+$/.test(value || "") ? Number(value) : null;
    const before = (await pool.query("select owner_id from contacts where id = $1", [id])).rows[0];
    if (!ownerId || !(await staffList(before.owner_id)).some((u) => u.id === ownerId)) return back(`saved=ai-error&why=${encodeURIComponent("Only editors and admins can own contacts.")}`);
    if (ownerId !== before.owner_id) {
      await pool.query("update contacts set owner_id = $2, updated_at = now() where id = $1", [id, ownerId]);
      await audit(req, "update", "contacts", id, { from: { owner_id: before.owner_id }, to: { owner_id: ownerId }, via: "ai suggestion" });
      await notifyOwner(req, res, id, ownerId);
    }
  }
  const r = await inq.reviewSuggestion({ inquiryId: i.id, field, staffValue: value, userId: req.session.user.id });
  if (r.error) return back(`saved=ai-error&why=${encodeURIComponent(r.error)}`);
  await inq.markResponded(id);
  await audit(req, "update", "ai_triage_reviews", i.id, { field, ai_value: ai, staff_value: value, accepted: r.accepted });
  back(`saved=${r.accepted ? "ai-accepted" : "ai-changed"}`);
}));

// Spam or not: moves the contact out of (or into) the inbox.
router.post("/inquiries/:id/spam", requireRole("editor"), csrf, page(async (req, res, next) => {
  const id = contactId(req);
  if (!id) return next();
  const isSpam = req.body.spam === "1";
  const { rowCount } = await pool.query("update contacts set is_spam = $2, updated_at = now() where id = $1", [id, isSpam]);
  if (!rowCount) return next();
  await audit(req, "update", "contacts", id, { is_spam: isSpam });
  await inq.logManual(id, "spam", isSpam ? "spam" : "not_spam", req.session.user.id);
  // A real message wrongly flagged never got its auto-reply, and staff were never told.
  // Send those now (skipped if someone has already replied to them).
  let restored = [];
  if (!isSpam) {
    const orgEmail = ((await pool.query("select value from site_text where key = 'contact_email'")).rows[0] || {}).value || null;
    restored = await inq.restoreEmails(id, { orgEmail, siteUrl: res.locals.siteUrl });
  }
  res.redirect(303, isSpam ? `/admin/inquiries?notice=${encodeURIComponent("Moved to Possible spam.")}` : `/admin/inquiries/${id}?saved=${restored.length ? "not-spam-sent" : "not-spam"}`);
}));

// Tell a contact's new owner by email (sent by the email queue; a no-op until email is set up).
async function notifyOwner(req, res, id, ownerId) {
  const { rows } = await pool.query(`select u.email, u.name as owner, c.name, c.organization, c.email as contact_email,
      (select i.inquiry_type from inquiries i where i.contact_id = c.id order by i.submitted_at desc limit 1) as type,
      (select i.message from inquiries i where i.contact_id = c.id order by i.submitted_at desc limit 1) as message
    from users u, contacts c where u.id = $1 and c.id = $2`, [ownerId, id]);
  const r = rows[0];
  if (r && r.email) {
    const link = `${res.locals.siteUrl}/admin/inquiries/${id}`;
    const who = r.name + (r.organization ? ` (${r.organization})` : "");
    const body = `Hi ${String(r.owner || "").split(" ")[0]},\n\n${req.session.user.name || "A teammate"} assigned you an inquiry from ${who}${r.type ? `, a ${r.type} inquiry` : ""}.\n\n`
      + (r.message ? `Their message:\n${String(r.message).slice(0, 1500)}\n\n` : "")
      + `Open it to reply: ${link}\n\nPlease reply within 5 business days.`;
    await pool.query(`insert into email_outbox (kind, to_email, subject, body) values ('staff_notice', $1, $2, $3)`,
      [r.email, `Assigned to you: inquiry from ${who}`.slice(0, 200), body]);
  }
}

router.post("/inquiries/:id/update", requireRole("editor"), csrf, page(async (req, res, next) => {
  const id = contactId(req);
  if (!id) return next();
  const status = inq.keys(inq.STATUSES).includes(req.body.status) ? req.body.status : null;
  const ownerId = /^\d+$/.test(req.body.owner_id || "") ? Number(req.body.owner_id) : null;
  const before = (await pool.query("select status, owner_id from contacts where id = $1", [id])).rows[0];
  if (ownerId && !(await staffList(before && before.owner_id)).some((u) => u.id === ownerId)) return res.status(400).render("error", { title: "Not saved", message: "Only editors and admins can own contacts." });
  if (!before || !status) return next();
  await pool.query("update contacts set status = $2, owner_id = $3, updated_at = now() where id = $1", [id, status, ownerId]);
  if (status !== "new") await inq.markResponded(id);   // moving it along counts as responding
  await audit(req, "update", "contacts", id, { from: before, to: { status, owner_id: ownerId } });
  if (ownerId && ownerId !== before.owner_id) {
    await notifyOwner(req, res, id, ownerId);
    await inq.logManual(id, "owner", String(ownerId), req.session.user.id);   // counts toward AI accuracy if the AI suggested an owner
  }
  res.redirect(303, `/admin/inquiries/${id}?saved=status`);
}));

router.post("/inquiries/:id/notes", requireRole("editor"), csrf, page(async (req, res, next) => {
  const id = contactId(req);
  const body = String(req.body.body || "").trim().slice(0, 5000);
  if (!id) return next();
  if (body) {
    const { rows } = await pool.query("insert into contact_notes (contact_id, author_id, body) values ($1, $2, $3) returning id", [id, req.session.user.id, body]);
    await inq.markResponded(id);
    await audit(req, "create", "contact_notes", rows[0].id, { contact_id: id });
  }
  res.redirect(303, `/admin/inquiries/${id}?saved=note`);
}));

router.post("/inquiries/:id/people", requireRole("editor"), csrf, page(async (req, res, next) => {
  const id = contactId(req);
  const clean = (v, n) => String(v || "").trim().slice(0, n);
  const name = clean(req.body.name, 120);
  if (!id) return next();
  if (name) {
    const { rows } = await pool.query("insert into contact_people (contact_id, name, email, phone, role) values ($1, $2, nullif($3, ''), nullif($4, ''), nullif($5, '')) returning id",
      [id, name, clean(req.body.email, 200), clean(req.body.phone, 40), clean(req.body.role, 120)]);
    await audit(req, "create", "contact_people", rows[0].id, { contact_id: id });
  }
  res.redirect(303, `/admin/inquiries/${id}?saved=person`);
}));

router.post("/inquiries/:id/people/:personId/delete", requireRole("editor"), csrf, page(async (req, res, next) => {
  const id = contactId(req), pid = /^\d+$/.test(req.params.personId) ? Number(req.params.personId) : null;
  if (!id || !pid) return next();
  await pool.query("delete from contact_people where id = $1 and contact_id = $2", [pid, id]);
  await audit(req, "delete", "contact_people", pid, { contact_id: id });
  res.redirect(303, `/admin/inquiries/${id}?saved=person-removed`);
}));

// Delete a contact and all their inquiries (e.g. a privacy request). Admin only, must confirm.
router.post("/inquiries/:id/delete", requireRole("admin"), csrf, page(async (req, res, next) => {
  const id = contactId(req);
  if (!id) return next();
  if (req.body.confirm !== "delete") return res.redirect(303, `/admin/inquiries/${id}?saved=confirm-needed`);
  const { rows } = await pool.query("delete from contacts where id = $1 returning email", [id]);
  if (rows[0]) await audit(req, "delete", "contacts", id, { email: rows[0].email });
  res.redirect(303, "/admin/inquiries");
}));

// ---- Users (admins only) ------------------------------------------------------------
router.get("/users", requireRole("admin"), page(async (req, res) => {
  const { rows } = await pool.query(`select id, email, name, role, is_active, last_login_at,
       totp_enabled_at is not null as has_totp,
       (select count(*) from user_passkeys p where p.user_id = users.id)::int as passkeys
     from users order by name`);
  const resetLink = req.session.resetLink || null;
  delete req.session.resetLink; // shown once
  const userNotice = req.session.userNotice || null;
  delete req.session.userNotice;
  res.render("admin/users", { title: "Staff users", users: rows, error: null, form: {}, query: req.query, resetLink, userNotice });
}));

router.post("/users", requireRole("admin"), csrf, page(async (req, res) => {
  const { name = "", email = "", role = "viewer", password = "" } = req.body;
  const list = async () => (await pool.query(`select id, email, name, role, is_active, last_login_at,
       totp_enabled_at is not null as has_totp,
       (select count(*) from user_passkeys p where p.user_id = users.id)::int as passkeys
     from users order by name`)).rows;
  let error = null;
  if (!name.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) error = "Enter a name and a valid email.";
  else if (!["admin", "editor", "viewer", "field"].includes(role)) error = "Pick a role.";
  else if (password && password.length < 12) error = "A temporary password must be at least 12 characters (or leave it empty to get a set-up link).";
  if (!error) {
    try {
      // No password typed: a random one nobody knows, plus a one-time link (3 days) for the
      // new person to choose their own, emailed to them when email is set up.
      const { rows } = await pool.query("insert into users (email, name, role, password_hash) values ($1, $2, $3, $4) returning id",
        [email.trim().toLowerCase(), name.trim(), role, await hashPassword(password || require("crypto").randomBytes(24).toString("base64url"))]);
      await audit(req, "create", "users", rows[0].id, { role, setup: password ? "temporary password" : "set-up link" });
      if (!password) {
        const token = await resets.create(rows[0].id, { ip: req.ip, madeBy: req.session.user.id, hours: 72 });
        const url = `${res.locals.siteUrl}/admin/reset/${token}`;
        let emailed = false;
        if (mailer.configured()) {
          const where = role === "field" ? `Then sign in to the field app on your phone: ${res.locals.siteUrl}/field` : `Then sign in at ${res.locals.siteUrl}/admin`;
          await mailer.sendNow({ kind: "password_reset", to: email.trim().toLowerCase(), subject: "Your SRCA account: choose a password",
            body: `Hi ${name.trim().split(" ")[0]},\n\n${req.session.user.name || "An SRCA admin"} added you to the SRCA website. Choose your password here (the link works once, for 3 days):\n\n${url}\n\n${where}` })
            .then(() => { emailed = true; }, (e) => console.error("welcome email failed:", e.message));
        }
        req.session.resetLink = { name: name.trim(), url, welcome: true, emailed, hours: 72 };
        return res.redirect("/admin/users#reset-link");
      }
      return res.redirect("/admin/users");
    } catch (err) {
      error = err.code === "23505" ? "A user with that email already exists." : "Couldn't add that user.";
    }
  }
  res.status(400).render("admin/users", { title: "Staff users", users: await list(), error, form: { name, email, role } });
}));

router.post("/users/:id/update", requireRole("admin"), csrf, page(async (req, res) => {
  const id = Number(req.params.id);
  const { role, is_active } = req.body;
  // An admin can't demote or deactivate themselves (so there's always a way back in).
  if (id === req.session.user.id) return res.redirect("/admin/users");
  if (["admin", "editor", "viewer", "field"].includes(role)) {
    await pool.query("update users set role = $1, is_active = $2 where id = $3", [role, is_active === "on", id]);
  }
  res.redirect("/admin/users");
}));

// Lost phone or passkey: clear someone's second step. They add a new one at their next sign-in.
// Make a one-time "set a new password" link for someone (works without email being set up).
// Shown once to the admin to pass on in person or by message; valid for 24 hours.
router.post("/users/:id/reset-link", requireRole("admin"), csrf, page(async (req, res) => {
  const u = (await pool.query("select id, name, email from users where id = $1 and is_active", [req.params.id])).rows[0];
  if (!u) return res.redirect("/admin/users");
  const token = await resets.create(u.id, { ip: req.ip, madeBy: req.session.user.id, hours: 24 });
  await audit(req, "update", "users", u.id, { password_reset_link: "made by an admin" });
  req.session.resetLink = { name: u.name, url: `${res.locals.siteUrl}/admin/reset/${token}` };
  res.redirect("/admin/users#reset-link");
}));

router.post("/users/:id/reset-2fa", requireRole("admin"), csrf, page(async (req, res) => {
  const id = Number(req.params.id);
  if (id && id !== req.session.user.id) {
    await mfa.resetAll(id);
    await audit(req, "reset_2fa", "users", id);
  }
  res.redirect("/admin/users?reset=1");
}));

router.post("/users/:id/delete", requireRole("admin"), csrf, page(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id === req.session.user.id) return res.redirect("/admin/users");
  const { rows: [u] } = await pool.query(`select name,
      (select count(*) from field_entries where recorded_by = $1 or reviewed_by = $1 or updated_by = $1 or posted_by = $1)::int as entries,
      (select count(*) from contacts where owner_id = $1)::int as contacts
    from users where id = $1`, [id]);
  if (!u) return res.redirect("/admin/users");
  // Staff with history keep their name on it: turn the account off instead of deleting it.
  if (u.entries || u.contacts) {
    const what = [u.entries && `${u.entries} field entr${u.entries === 1 ? "y" : "ies"}`, u.contacts && `${u.contacts} contact${u.contacts === 1 ? "" : "s"} they own`].filter(Boolean).join(" and ");
    req.session.userNotice = `${u.name} can't be deleted because they're named on ${what}. Untick Active and save instead: they can't sign in any more, and the records keep their name.`;
    return res.redirect("/admin/users");
  }
  const client = await pool.connect();
  try {
    await client.query("begin");
    // Their field phones go with the account; unlink entries from those phones first.
    await client.query("update field_entries set device_id = null where device_id in (select id from field_devices where user_id = $1)", [id]);
    await client.query("delete from users where id = $1", [id]);
    await client.query("commit");
    await audit(req, "delete", "users", id, { name: u.name });
    req.session.userNotice = `Deleted ${u.name}.`;
  } catch (err) {
    await client.query("rollback").catch(() => {});
    req.session.userNotice = `${u.name} couldn't be deleted (${err.code === "23503" ? "other records still point to them" : "database error"}). Untick Active and save to turn the account off instead.`;
  } finally {
    client.release();
  }
  res.redirect("/admin/users");
}));

// Admin > Activity log: the audit log in plain sentences (the raw table stays under Database).
router.get("/activity", requireRole("viewer"), page(async (req, res) => {
  const userId = /^\d+$/.test(req.query.who || "") ? Number(req.query.who) : null;
  const table = /^[a-z_]{1,63}$/.test(req.query.area || "") ? req.query.area : null;
  const pageNum = Math.min(1000, Math.max(1, parseInt(req.query.page, 10) || 1));
  const data = await require("../lib/activity").list({ userId, table, page: pageNum });
  res.render("admin/activity", { title: "Activity log", ...data, userId, table, pageNum });
}));

// Admin > Database (browse/edit every table, read-only SQL, audit log): routes/admin-db.js
router.use("/db", require("./admin-db"));
// Admin > Field entries (review queue, conflicts, field phones): routes/admin-field.js
router.use("/field", require("./admin-field"));
router.use("/social", require("./admin-social"));
router.use("/email", require("./admin-email"));
router.use("/ai", require("./admin-ai"));
router.use("/university", requireLogin, require("./admin-university"));

// Open the field app as an admin: make a one-time code (2 minutes) and send the browser to
// /field, which swaps it for its own device token (routes/field.js /api/handoff). The device
// shows under Field entries > Devices like a phone and can be turned off there.
router.post("/field-app", requireRole("admin"), csrf, page(async (req, res) => {
  const crypto = require("crypto");
  const code = crypto.randomBytes(32).toString("base64url");
  const { rows } = await pool.query(`insert into field_devices (user_id, token_hash, label, expires_at, handoff)
    values ($1, $2, $3, now() + interval '2 minutes', true) returning id`,
    [req.session.user.id, crypto.createHash("sha256").update(code).digest("hex"), "Admin browser"]);
  await audit(req, "connect", "field_devices", rows[0].id, { via: "admin" });
  res.redirect(303, `/field/#handoff=${code}`);
}));
router.use("/donations", require("./admin-donations"));
// Admin > Projects (projects and businesses, with a map picker): routes/admin-projects.js
router.use("/projects", requireLogin, require("./admin-projects"));

module.exports = router;
