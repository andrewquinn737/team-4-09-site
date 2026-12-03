// Admin > AI assistant: switch the AI drafting on by pasting an Anthropic API key (checked
// before it's saved, stored encrypted), or switch it off. Shows what the AI is used for.
//   any staff: see whether it's on   admin: add, replace or remove the key
const express = require("express");
const { pool } = require("../db");
const { requireLogin, requireRole, csrf } = require("../lib/auth");
const { audit } = require("../lib/dbadmin");
const ai = require("../lib/ai");
const inq = require("../lib/inquiries");
const SAMPLES = require("../lib/aiSamples");

const router = express.Router();
const page = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
router.use(requireLogin);

router.get("/", page(async (req, res) => {
  const [status, used, stats, run] = await Promise.all([
    ai.status(),
    pool.query(`select count(*) filter (where created_at > now() - interval '30 days')::int as month, count(*)::int as total
      from audit_log where action = 'ai'`),
    inq.reviewStats(),
    pool.query(`select r.*, u.name as run_by_name from ai_accuracy_runs r left join users u on u.id = r.run_by order by r.run_at desc limit 1`),
  ]);
  res.render("admin/ai", { title: "AI assistant", status, used: used.rows[0], stats, run: run.rows[0] || null, samples: SAMPLES,
    typeLabel: (k) => inq.labelOf(inq.TYPES, k), notice: req.query.notice || null, error: req.query.error || null });
}));

// ---- Accuracy test ------------------------------------------------------------------------
// Runs the AI triage on the 32 sample inquiries in lib/aiSamples.js (made up, with known
// answers) and scores type, pillar, likely value and spam. Runs in the background (32 AI calls
// take about half a minute) and saves the result in ai_accuracy_runs; the page shows the latest.
const FIELDS = { type: "suggested_type", pillar: "suggested_pillar", value: "likely_value", spam: "likely_spam" };
async function runAccuracyTest(runId) {
  const ctx = { ...(await inq.triageContext()), staff: [] };   // owner can't be scored: there's no "right" owner for a sample
  const results = new Array(SAMPLES.length);
  let next = 0;
  const worker = async () => {
    while (next < SAMPLES.length) {
      const k = next++, s = SAMPLES[k];
      try {
        const t = await ai.triage({ ...s, organization: s.organization || "" }, ctx);
        const got = {}; for (const f in FIELDS) got[f] = t[FIELDS[f]];
        results[k] = { id: s.id, expected: s.expected, got, summary: t.summary };
      } catch (err) { results[k] = { id: s.id, expected: s.expected, error: err.message }; }
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  await pool.query("update ai_accuracy_runs set status = 'done', results = $2 where id = $1", [runId, JSON.stringify(results)]);
}

router.post("/accuracy-test", requireRole("admin"), csrf, page(async (req, res) => {
  const go = (msg, err) => res.redirect(303, `/admin/ai?${err ? "error" : "notice"}=${encodeURIComponent(msg)}#accuracy`);
  if (!(await ai.status()).on) return go("Switch the AI on first (add an API key below).", true);
  const busy = await pool.query("select 1 from ai_accuracy_runs where status = 'running' and run_at > now() - interval '5 minutes'");
  if (busy.rowCount) return go("A test is already running. Refresh this page in a minute.");
  const { rows } = await pool.query("insert into ai_accuracy_runs (run_by, model, total) values ($1, $2, $3) returning id",
    [req.session.user.id, ai.MODEL, SAMPLES.length]);
  await audit(req, "ai", "ai_accuracy_runs", rows[0].id, { task: "accuracy test", samples: SAMPLES.length });
  setImmediate(() => runAccuracyTest(rows[0].id).catch(async (err) => {
    console.error("ai accuracy test:", err.message);
    await pool.query("update ai_accuracy_runs set status = 'failed' where id = $1", [rows[0].id]).catch(() => {});
  }));
  go(`Test started: the AI is sorting ${SAMPLES.length} sample inquiries. Refresh this page in about a minute to see the results.`);
}));

router.post("/key", requireRole("admin"), csrf, page(async (req, res) => {
  const key = String(req.body.key || "").trim();
  const go = (msg, err) => res.redirect(`/admin/ai?${err ? "error" : "notice"}=${encodeURIComponent(msg)}`);
  if (!/^sk-ant-[A-Za-z0-9_-]{20,}$/.test(key)) return go("That doesn't look like an Anthropic API key. It starts with sk-ant- (copy it from console.anthropic.com > API keys).", true);
  const problem = await ai.checkKey(key);
  if (problem) return go(problem, true);
  await ai.saveKey(key);
  await audit(req, "connect", "app_secrets", "anthropic_api_key", { ends_with: key.slice(-4) });
  go("Key checked and saved. The AI buttons are now on for editors and admins.");
}));

router.post("/key/delete", requireRole("admin"), csrf, page(async (req, res) => {
  await ai.removeKey();
  await audit(req, "disconnect", "app_secrets", "anthropic_api_key", {});
  res.redirect(`/admin/ai?notice=${encodeURIComponent("Key removed. The AI buttons are off.")}`);
}));

module.exports = router;
