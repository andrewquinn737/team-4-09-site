// Forgot password: one-time links to set a new password (db/migrations/017).
//   - The link carries a random secret; only its SHA-256 hash is stored.
//   - A link works once, expires (1 hour by email, 24 hours when an admin makes one),
//     and making a new link cancels the person's older ones.
//   - Setting the new password signs that person out everywhere. Two-step sign-in still
//     applies afterwards, so an email account alone can't get someone into the admin site.
const crypto = require("crypto");
const { pool } = require("../db");
const { hashPassword } = require("./auth");

const sha256 = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");
const TOKEN_RE = /^[A-Za-z0-9_-]{40,60}$/;

async function create(userId, { ip = null, madeBy = null, hours = 1 } = {}) {
  const token = crypto.randomBytes(32).toString("base64url");
  await pool.query("update password_resets set used_at = now() where user_id = $1 and used_at is null", [userId]);
  await pool.query(`insert into password_resets (user_id, token_hash, expires_at, requested_ip, made_by)
                    values ($1, $2, now() + make_interval(hours => $3), $4, $5)`, [userId, sha256(token), hours, ip, madeBy]);
  return token;
}

// The account a link belongs to, or null if the link is wrong, used or expired.
async function find(token) {
  if (!TOKEN_RE.test(String(token || ""))) return null;
  const { rows } = await pool.query(`
    select r.id, r.expires_at, u.id as user_id, u.email, u.name, u.role
    from password_resets r join users u on u.id = r.user_id
    where r.token_hash = $1 and r.used_at is null and r.expires_at > now() and u.is_active`, [sha256(token)]);
  return rows[0] || null;
}

// How many links this email asked for in the last hour (to slow down abuse).
async function recentCount(userId) {
  const { rows } = await pool.query(`select count(*)::int as n from password_resets
    where user_id = $1 and made_by is null and created_at > now() - interval '1 hour'`, [userId]);
  return rows[0].n;
}

// Set the new password. Returns the user, or null if the link stopped working meanwhile.
async function complete(token, password) {
  if (!TOKEN_RE.test(String(token || ""))) return null;
  const hash = await hashPassword(password);
  const client = await pool.connect();
  try {
    await client.query("begin");
    const r = (await client.query(`
      select r.id, u.id as user_id, u.email, u.name, u.role from password_resets r join users u on u.id = r.user_id
      where r.token_hash = $1 and r.used_at is null and r.expires_at > now() and u.is_active for update of r`, [sha256(token)])).rows[0];
    if (!r) { await client.query("rollback"); return null; }
    await client.query("update users set password_hash = $2 where id = $1", [r.user_id, hash]);
    await client.query("update password_resets set used_at = now() where user_id = $1 and used_at is null", [r.user_id]);
    // Sign them out everywhere: a stolen session shouldn't survive a password change.
    await client.query("delete from sessions where (sess::jsonb -> 'user' ->> 'id') = $1::text", [String(r.user_id)]);
    await client.query("update field_devices set revoked_at = now() where user_id = $1 and revoked_at is null", [r.user_id]);
    await client.query("commit");
    return r;
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { create, find, recentCount, complete };
