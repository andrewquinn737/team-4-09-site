// Admin site for SRCA staff: login, first-time setup, dashboard and user management.
// Later phases add the CRM inbox, content editing, field-entry review and AI tools.
const express = require("express");
const { pool } = require("../db");
const { requireLogin, requireRole, hashPassword, verifyLogin, csrf } = require("../lib/auth");
const { RANGES, pickRange, getReport, getExportRows, toCsv } = require("../lib/reports");

const router = express.Router();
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
    res.redirect("/admin");
  });
}));

router.get("/login", page(async (req, res) => {
  if (!(await userCount())) return res.redirect("/admin/setup");
  if (req.session.user) return res.redirect("/admin");
  res.render("admin/login", { title: "Staff login", error: null, email: "", next: safeNext(req.query.next) });
}));

router.post("/login", loginLimit, csrf, page(async (req, res) => {
  const { email = "", password = "" } = req.body;
  const user = await verifyLogin(email.trim(), password);
  if (!user) {
    return res.status(401).render("admin/login", { title: "Staff login", error: "That email and password don't match.", email, next: safeNext(req.body.next) });
  }
  // Field staff accounts only work in the field app (/field), never here.
  if (user.role === "field") {
    return res.status(403).render("admin/login", { title: "Staff login", error: "Field staff accounts sign in to the field app at /field.", email, next: safeNext(req.body.next) });
  }
  // New session id on login, so an old (possibly stolen) id can't be reused.
  req.session.regenerate((err) => {
    if (err) return res.status(500).render("error", { title: "Error", message: "Couldn't start your session." });
    req.session.user = user;
    res.redirect(safeNext(req.body.next));
  });
}));

router.post("/logout", csrf, (req, res) => {
  req.session.destroy(() => res.redirect("/admin/login"));
});

// Dashboard: tiles for each admin area (from the team's sketches).
router.get("/", requireLogin, page(async (req, res) => {
  const { rows } = await pool.query(`select
      (select count(*) from projects)::int as projects,
      (select count(*) from businesses)::int as businesses,
      (select count(*) from partners)::int as partners,
      (select count(*) from users)::int as users,
      (select coalesce(sum(people_served), 0) from field_entries where review_status = 'approved')::int as people_served,
      (select count(*) from field_entries where review_status = 'pending')::int as pending`);
  res.render("admin/dashboard", { title: "Dashboard", stats: rows[0] });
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

// ---- Users (admins only) ------------------------------------------------------------
router.get("/users", requireRole("admin"), page(async (req, res) => {
  const { rows } = await pool.query("select id, email, name, role, is_active, last_login_at from users order by name");
  res.render("admin/users", { title: "Staff users", users: rows, error: null, form: {} });
}));

router.post("/users", requireRole("admin"), csrf, page(async (req, res) => {
  const { name = "", email = "", role = "viewer", password = "" } = req.body;
  const list = async () => (await pool.query("select id, email, name, role, is_active, last_login_at from users order by name")).rows;
  let error = null;
  if (!name.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) error = "Enter a name and a valid email.";
  else if (!["admin", "editor", "viewer", "field"].includes(role)) error = "Pick a role.";
  else if (password.length < 12) error = "Temporary password must be at least 12 characters.";
  if (!error) {
    try {
      await pool.query("insert into users (email, name, role, password_hash) values ($1, $2, $3, $4)",
        [email.trim().toLowerCase(), name.trim(), role, await hashPassword(password)]);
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

router.post("/users/:id/delete", requireRole("admin"), csrf, page(async (req, res) => {
  const id = Number(req.params.id);
  if (id !== req.session.user.id) await pool.query("delete from users where id = $1", [id]);
  res.redirect("/admin/users");
}));

// Admin > Database (browse/edit every table, read-only SQL, audit log): routes/admin-db.js
router.use("/db", require("./admin-db"));
// Admin > Field entries (review queue, conflicts, field phones): routes/admin-field.js
router.use("/field", require("./admin-field"));

module.exports = router;
