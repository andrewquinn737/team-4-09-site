// Admin > AI assistant: switch the AI drafting on by pasting an Anthropic API key (checked
// before it's saved, stored encrypted), or switch it off. Shows what the AI is used for.
//   any staff: see whether it's on   admin: add, replace or remove the key
const express = require("express");
const { pool } = require("../db");
const { requireLogin, requireRole, csrf } = require("../lib/auth");
const { audit } = require("../lib/dbadmin");
const ai = require("../lib/ai");

const router = express.Router();
const page = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
router.use(requireLogin);

router.get("/", page(async (req, res) => {
  const [status, used] = await Promise.all([
    ai.status(),
    pool.query(`select count(*) filter (where created_at > now() - interval '30 days')::int as month, count(*)::int as total
      from audit_log where action = 'ai'`),
  ]);
  res.render("admin/ai", { title: "AI assistant", status, used: used.rows[0], notice: req.query.notice || null, error: req.query.error || null });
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
