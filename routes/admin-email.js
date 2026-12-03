// Admin > Email: is sending set up, what's waiting or failed, and update emails to the
// people who ticked "send me updates" on the contact form.
//   any staff role: view   editor/admin: send queued now   admin: test, retry, newsletter
const express = require("express");
const { pool } = require("../db");
const { requireLogin, requireRole, csrf } = require("../lib/auth");
const mailer = require("../lib/mailer");
const { audit } = require("../lib/dbadmin");

const router = express.Router();
const page = (fn) => (req, res, next) => fn(req, res, next).catch(next);
router.use(requireLogin);
const go = (res, msg, err) => res.redirect(`/admin/email?${err ? "error" : "notice"}=${encodeURIComponent(msg)}`);

router.get("/", page(async (req, res) => {
  const [counts, recent, letters, subs] = await Promise.all([
    pool.query(`select count(*) filter (where status = 'queued')::int as queued, count(*) filter (where status = 'sent')::int as sent,
                       count(*) filter (where status = 'failed')::int as failed from email_outbox`),
    pool.query(`select id, kind, to_email, subject, status, attempts, last_error, created_at, sent_at
                from email_outbox order by created_at desc, id desc limit 30`),
    pool.query(`select n.id, n.subject, n.recipients, n.created_at, u.name as sent_by,
                       (select count(*) from email_outbox o where o.newsletter_id = n.id and o.status = 'sent')::int as delivered
                from newsletters n left join users u on u.id = n.sent_by order by n.created_at desc limit 10`),
    pool.query(`select count(*) filter (where newsletter_confirmed_at is not null)::int as n,
      count(*) filter (where newsletter_confirmed_at is null)::int as pending
      from contacts where newsletter and unsubscribed_at is null and not is_spam`),
  ]);
  res.render("admin/email", {
    title: "Email", configured: mailer.configured(), from: mailer.FROM, replyTo: mailer.REPLY_TO,
    counts: counts.rows[0], recent: recent.rows, letters: letters.rows, subscribers: subs.rows[0].n, pendingSubs: subs.rows[0].pending,
    aiOn: (await require("../lib/ai").status()).on,
    notice: req.query.notice || null, error: req.query.error || null, draft: req.session.newsletterDraft || {},
  });
}));

router.post("/send-now", requireRole("editor"), csrf, page(async (req, res) => {
  if (!mailer.configured()) return go(res, "Sending isn't set up yet. Follow the steps on this page first.", true);
  const r = await mailer.sendQueued();
  if (r.skipped) return go(res, "Another server is sending right now. Check back in a minute.");
  go(res, `Sent ${r.sent}${r.failed ? `, ${r.failed} failed (see the list below)` : ""}.`, r.failed > 0 && !r.sent);
}));

router.post("/retry", requireRole("admin"), csrf, page(async (req, res) => {
  const { rowCount } = await pool.query("update email_outbox set status = 'queued', attempts = 0 where status = 'failed'");
  await audit(req, "update", "email_outbox", "failed", { retried: rowCount });
  go(res, `${rowCount} email${rowCount === 1 ? "" : "s"} will be tried again.`);
}));

router.post("/test", requireRole("admin"), csrf, page(async (req, res) => {
  if (!mailer.configured()) return go(res, "Sending isn't set up yet. Follow the steps on this page first.", true);
  await pool.query(`insert into email_outbox (kind, to_email, subject, body) values ('test', $1, $2, $3)`,
    [req.session.user.email, "Test email from the SRCA website",
     `Hi ${req.session.user.name.split(" ")[0]},\n\nThis is a test from Admin > Email. If you can read this, the website can send email.\n\nSolomon Rise & Care Association`]);
  const r = await mailer.sendQueued();
  go(res, r.sent ? `Test sent to ${req.session.user.email}. Check your inbox (and spam folder).` : "The test didn't send. See the newest row below for the reason.", !r.sent);
}));

// An update email to every subscriber. The person must tick the confirm box.
router.post("/newsletter", requireRole("admin"), csrf, page(async (req, res) => {
  const subject = String(req.body.subject || "").replace(/\s+/g, " ").trim().slice(0, 150);
  const body = String(req.body.body || "").replace(/\r\n/g, "\n").trim().slice(0, 20000);
  req.session.newsletterDraft = { subject, body };
  if (!subject || !body) return go(res, "Write a subject and a message.", true);
  if (req.body.confirm !== "yes") return go(res, "Tick the box to confirm before sending to everyone.", true);
  if (!mailer.configured()) return go(res, "Sending isn't set up yet, so nothing was sent. Your draft is kept below.", true);
  const postal = (await pool.query("select value from site_text where key = 'contact_postal'")).rows[0];
  const n = await mailer.queueNewsletter({ subject, body, userId: req.session.user.id, siteUrl: res.locals.siteUrl, postal: postal && postal.value });
  delete req.session.newsletterDraft;
  await audit(req, "create", "newsletters", null, { subject, recipients: n });
  mailer.sendQueued().catch((err) => console.error("mailer:", err.message)); // start now, finishes in the background
  go(res, `Sending to ${n} subscriber${n === 1 ? "" : "s"}. It takes about a minute per 200 people.`);
}));

// AI: draft an update email from recently approved field results and published stories.
// Returns JSON for the form; nothing is sent.
router.post("/ai-draft", requireRole("admin"), express.json({ limit: "16kb" }), csrf, page(async (req, res) => {
  const ai = require("../lib/ai");
  const slug = (s) => String(s).toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const [entries, stories, totals] = await Promise.all([
    pool.query(`select fe.id, to_char(fe.entry_date, 'YYYY-MM-DD') as date, coalesce(pr.name, b.name) as project, coalesce(pr.province, b.province) as province,
        fe.entry_type, fe.people_served, fe.employees, fe.hours_worked, fe.monthly_revenue, fe.note
      from field_entries fe left join projects pr on pr.id = fe.project_id left join businesses b on b.id = fe.business_id
      where fe.review_status = 'approved' and fe.entry_date > current_date - 45 order by fe.entry_date desc limit 15`),
    pool.query(`select title, summary, to_char(published_on, 'YYYY-MM-DD') as date from updates
      where status = 'published' and published_on <= current_date and published_on > current_date - 60 order by published_on desc limit 4`),
    pool.query(`select coalesce(sum(people_served), 0)::int as people_reached_all_time, count(*)::int as approved_results
      from field_entries where review_status = 'approved'`),
  ]);
  const facts = (e) => [e.people_served != null && `${e.people_served} people served`, e.employees != null && `${e.employees} employees`,
    e.hours_worked != null && `${Number(e.hours_worked)} hours worked`, e.monthly_revenue != null && `monthly revenue SBD ${Number(e.monthly_revenue)}`,
    e.entry_type === "visit" && "site visit", e.entry_type === "story" && "story from the field"].filter(Boolean).join(", ");
  try {
    const draft = await ai.draftUpdate({
      // Each approved entry has its own public page, so every figure can link to its source.
      entries: entries.rows.map((e) => ({ ...e, facts: facts(e), note: e.note ? String(e.note).slice(0, 400) : "", url: `${res.locals.siteUrl}/impact/updates/${e.id}` })),
      impactUrl: `${res.locals.siteUrl}/impact`,
      stories: stories.rows.map((s) => ({ ...s, url: `${res.locals.siteUrl}/stories/${slug(s.title)}` })),
      totals: totals.rows[0], guidance: String((req.body && req.body.guidance) || "").slice(0, 1000),
    });
    await audit(req, "ai", "newsletters", null, { task: "draft_update", entries: entries.rows.length, stories: stories.rows.length });
    res.json(draft);
  } catch (err) {
    if (!(err instanceof ai.AiError)) throw err;
    res.status(503).json({ error: err.message });
  }
}));

module.exports = router;
