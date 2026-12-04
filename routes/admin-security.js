// Admin > Sign-in security: each staff member manages their own second step.
//   Passkeys (fingerprint, face, device PIN or a security key), an authenticator app,
//   and one-time recovery codes for when the phone or key is lost.
const express = require("express");
const { requireLogin, csrf, csrfOk } = require("../lib/auth");
const { audit } = require("../lib/dbadmin");
const mfa = require("../lib/mfa");

const router = express.Router();
const page = (fn) => (req, res, next) => fn(req, res, next).catch(next);
const json = express.json({ limit: "64kb" });
const origin = (req) => `${req.protocol}://${req.get("host")}`;
router.use(requireLogin);
// The shared judges' demo account can't add or remove sign-in methods (it would lock the others out).
router.use((req, res, next) => {
  if (req.method === "POST" && req.session.user?.mfa_exempt) {
    return res.status(403).render("error", { title: "Not available", message: "The demo account can't change sign-in security." });
  }
  next();
});

// After a method is added: the setup requirement is met, and recovery codes are made the
// first time (shown once on the next page load).
async function methodAdded(req) {
  const s = await mfa.summary(req.session.user.id);
  if (!s.recovery_total) req.session.newCodes = await mfa.newRecoveryCodes(req.session.user.id);
  if (req.session.mfaSetup) { delete req.session.mfaSetup; req.session.mfaChecked = true; }
}
// After a method is removed: with none left, the person must add one again.
async function methodRemoved(req) {
  const s = await mfa.summary(req.session.user.id);
  if (!s.any) {
    await mfa.resetAll(req.session.user.id); // drop leftover recovery codes too
    if (mfa.required()) req.session.mfaSetup = true;
  }
}

router.get("/", page(async (req, res) => {
  const id = req.session.user.id;
  const newCodes = req.session.newCodes || null;
  delete req.session.newCodes;
  let totpSetup = null;
  if (req.session.totpSetup) totpSetup = req.session.totpSetup;
  res.render("admin/security", {
    title: "Sign-in security",
    methods: await mfa.summary(id),
    passkeys: await mfa.passkeysOf(id),
    totpSetup, newCodes,
    setup: !!req.session.mfaSetup,
    required: mfa.required(),
    msg: req.query.msg || (req.query.recovery === "used" ? "recovery-used" : null),
    error: req.query.error || null,
  });
}));

// ---- Passkeys ----
router.post("/passkey/options", json, page(async (req, res) => {
  if (!csrfOk(req)) return res.status(403).json({ error: "This page had expired. Reload it and try again." });
  const options = await mfa.registrationOptions(req.session.user, origin(req));
  req.session.regChallenge = options.challenge;
  res.json(options);
}));
router.post("/passkey", json, page(async (req, res) => {
  const challenge = req.session.regChallenge;
  delete req.session.regChallenge;
  if (!csrfOk(req) || !challenge) return res.status(403).json({ error: "This page had expired. Reload it and try again." });
  let ok = false;
  try { ok = await mfa.saveRegistration(req.session.user.id, req.body.response, challenge, origin(req), req.body.name); } catch (err) { ok = false; }
  if (!ok) return res.status(400).json({ error: "That passkey couldn't be saved. Try again." });
  await methodAdded(req);
  await audit(req, "add_passkey", "users", req.session.user.id, { name: String(req.body.name || "").slice(0, 60) });
  req.session.save(() => res.json({ ok: true, redirect: "/admin/security?msg=passkey-added" }));
}));
router.post("/passkey/:id/delete", csrf, page(async (req, res) => {
  const { pool } = require("../db");
  const { rowCount } = await pool.query("delete from user_passkeys where id = $1 and user_id = $2", [Number(req.params.id), req.session.user.id]);
  if (rowCount) {
    await methodRemoved(req);
    await audit(req, "remove_passkey", "users", req.session.user.id);
  }
  res.redirect(303, "/admin/security?msg=passkey-removed");
}));

// ---- Authenticator app ----
router.post("/totp/start", csrf, page(async (req, res) => {
  req.session.totpSetup = await mfa.newTotp(req.session.user);
  res.redirect(303, "/admin/security#app");
}));
router.post("/totp/cancel", csrf, (req, res) => {
  delete req.session.totpSetup;
  res.redirect(303, "/admin/security");
});
router.post("/totp/confirm", csrf, page(async (req, res) => {
  const t = req.session.totpSetup;
  if (!t) return res.redirect(303, "/admin/security");
  if (!(await mfa.enableTotp(req.session.user.id, t.secret, req.body.code))) {
    return res.redirect(303, "/admin/security?error=totp-code#app");
  }
  delete req.session.totpSetup;
  await methodAdded(req);
  await audit(req, "add_authenticator", "users", req.session.user.id);
  res.redirect(303, "/admin/security?msg=totp-added");
}));
router.post("/totp/delete", csrf, page(async (req, res) => {
  await mfa.removeTotp(req.session.user.id);
  await methodRemoved(req);
  await audit(req, "remove_authenticator", "users", req.session.user.id);
  res.redirect(303, "/admin/security?msg=totp-removed");
}));

// ---- Recovery codes ----
router.post("/recovery", csrf, page(async (req, res) => {
  if (!(await mfa.summary(req.session.user.id)).any) return res.redirect(303, "/admin/security");
  req.session.newCodes = await mfa.newRecoveryCodes(req.session.user.id);
  await audit(req, "new_recovery_codes", "users", req.session.user.id);
  res.redirect(303, "/admin/security#codes");
}));

module.exports = router;
