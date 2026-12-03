// Small encrypted settings kept in app_secrets (AES-256-GCM, key derived from the session
// secret), for keys staff paste into the admin, such as the Stripe keys under Donations.
const crypto = require("crypto");
const { pool } = require("../db");
const { sessionSecret } = require("./auth");

let keyPromise;
const key = () => (keyPromise ||= sessionSecret().then((s) => crypto.createHash("sha256").update("settings:" + s).digest()));

async function encrypt(text) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", await key(), iv);
  const data = Buffer.concat([c.update(text, "utf8"), c.final()]);
  return ["v1", iv.toString("base64"), c.getAuthTag().toString("base64"), data.toString("base64")].join(".");
}
async function decrypt(blob) {
  const [, iv, tag, data] = String(blob).split(".");
  const d = crypto.createDecipheriv("aes-256-gcm", await key(), Buffer.from(iv, "base64"));
  d.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([d.update(Buffer.from(data, "base64")), d.final()]).toString("utf8");
}

async function put(name, value) {
  await pool.query(`insert into app_secrets (name, value) values ($1, $2)
    on conflict (name) do update set value = excluded.value, created_at = now()`, [name, await encrypt(value)]);
}
async function get(names) {
  const { rows } = await pool.query("select name, value from app_secrets where name = any($1)", [names]);
  const out = {};
  for (const r of rows) {
    try { out[r.name] = await decrypt(r.value); } catch { /* unreadable (session secret changed): treat as missing */ }
  }
  return out;
}
async function remove(names) {
  await pool.query("delete from app_secrets where name = any($1)", [names]);
}

module.exports = { put, get, remove };
