// Staff authentication and authorization.
//   - Sessions are stored in PostgreSQL (connect-pg-simple), so any server behind the
//     load balancer can serve a logged-in user.
//   - Passwords are hashed with bcrypt.
//   - requireRole() enforces the three roles: admin > editor > viewer.
//   - csrf() protects every form that changes data.
// Multi-factor login is added in Phase 7.
const crypto = require("crypto");
const session = require("express-session");
const PgSession = require("connect-pg-simple")(session);
const bcrypt = require("bcryptjs");
const { pool } = require("../db");

const ROLE_RANK = { viewer: 1, editor: 2, admin: 3 };

// The key that signs session cookies must be the same on every server behind the load
// balancer. Use SESSION_SECRET from Beanstalk (Secrets Manager) if it's set; otherwise
// create one random key, store it in the database, and have every server read it.
async function sessionSecret() {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  if (!pool) return crypto.randomBytes(32).toString("hex");
  await pool.query("insert into app_secrets (name, value) values ('session_secret', $1) on conflict (name) do nothing",
    [crypto.randomBytes(32).toString("hex")]);
  return (await pool.query("select value from app_secrets where name = 'session_secret'")).rows[0].value;
}

function sessions(secret) {
  return session({
    store: pool ? new PgSession({ pool, tableName: "sessions" }) : undefined,
    secret,
    name: "srca.sid",
    resave: false,
    saveUninitialized: false,
    rolling: true,
    cookie: {
      httpOnly: true,
      sameSite: "lax",
      secure: "auto", // HTTPS-only cookie whenever the visitor came in over HTTPS
      maxAge: 8 * 60 * 60 * 1000, // 8 hours of inactivity
    },
  });
}

// Puts the signed-in user (if any) and a CSRF token where every view can see them.
function loadUser(req, res, next) {
  res.locals.user = req.session?.user || null;
  if (req.session && !req.session.csrf) req.session.csrf = crypto.randomBytes(24).toString("hex");
  res.locals.csrf = req.session?.csrf || "";
  next();
}

// Reject form posts that don't carry this session's token (stops cross-site forgery).
function csrfOk(req) {
  // Forms send _csrf; the admin's upload script sends the same token in a header (other
  // sites can't set custom headers on a cross-site request, so this is just as safe).
  const sent = String(req.body?._csrf || req.get?.("x-csrf-token") || "");
  const expected = req.session?.csrf || "";
  return sent.length === expected.length && sent.length > 0 &&
    crypto.timingSafeEqual(Buffer.from(sent), Buffer.from(expected));
}
function csrf(req, res, next) {
  if (req.method !== "POST" || csrfOk(req)) return next();
  res.status(403).render("error", {
    title: "Form expired",
    message: "This page was open too long. Go back, refresh the page and try again.",
    formExpired: true,
  });
}

function requireLogin(req, res, next) {
  // A field staff account can never use the admin site, even with a session.
  if (req.session?.user?.role === "field") return res.status(403).render("error", { title: "Not allowed", message: "Field staff accounts use the field app at /field." });
  if (req.session?.user) return next();
  res.redirect(`/admin/login?next=${encodeURIComponent(req.originalUrl)}`);
}

function requireRole(minRole) {
  return (req, res, next) => {
    const user = req.session?.user;
    if (!user) return res.redirect(`/admin/login?next=${encodeURIComponent(req.originalUrl)}`);
    if ((ROLE_RANK[user.role] || 0) >= ROLE_RANK[minRole]) return next();
    res.status(403).render("error", { title: "Not allowed", message: `This page needs the ${minRole} role.` });
  };
}

async function hashPassword(password) {
  return bcrypt.hash(password, 12);
}

// Returns the user on a correct email + password, otherwise null.
// Compares against a dummy hash when the email is unknown so timing doesn't reveal it.
async function verifyLogin(email, password) {
  const { rows } = await pool.query(
    "select id, email, name, role, password_hash, is_active, mfa_exempt from users where lower(email) = lower($1)", [email]);
  const user = rows[0];
  const ok = await bcrypt.compare(password, user?.password_hash || "$2a$12$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvali");
  if (!user || !ok || !user.is_active) return null;
  await pool.query("update users set last_login_at = now() where id = $1", [user.id]);
  return { id: user.id, email: user.email, name: user.name, role: user.role, mfa_exempt: !!user.mfa_exempt };
}

module.exports = { sessionSecret, sessions, loadUser, csrf, csrfOk, requireLogin, requireRole, hashPassword, verifyLogin, ROLE_RANK };
