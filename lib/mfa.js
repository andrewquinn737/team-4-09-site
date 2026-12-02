// Two-step sign-in for staff (routes/admin-security.js and the login in routes/admin.js).
//   Passkeys: WebAuthn through @simplewebauthn/server. The device checks a fingerprint, face or
//             PIN; we only ever store its public key.
//   Authenticator app: standard 6-digit TOTP codes (RFC 6238: SHA-1, 30 seconds), shown as a QR
//             code once; the secret is stored encrypted.
//   Recovery codes: 10 one-time codes, stored as hashes.
const crypto = require("crypto");
const QRCode = require("qrcode");
const wa = require("@simplewebauthn/server");
const { pool } = require("../db");
const { sessionSecret } = require("./auth");

const ISSUER = "SRCA Admin";

// ---- Encryption for the authenticator secret (same approach as lib/social.js) ------------
let keyPromise = null;
const key = () => (keyPromise ||= sessionSecret().then((s) => crypto.createHash("sha256").update("mfa:" + s).digest()));
async function encrypt(text) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", await key(), iv);
  const data = Buffer.concat([c.update(text, "utf8"), c.final()]);
  return ["v1", iv.toString("base64"), c.getAuthTag().toString("base64"), data.toString("base64")].join(":");
}
async function decrypt(stored) {
  const [v, iv, tag, data] = String(stored).split(":");
  if (v !== "v1") throw new Error("Unknown secret format");
  const d = crypto.createDecipheriv("aes-256-gcm", await key(), Buffer.from(iv, "base64"));
  d.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([d.update(Buffer.from(data, "base64")), d.final()]).toString("utf8");
}

// ---- TOTP --------------------------------------------------------------------------------
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function base32Encode(buf) {
  let bits = 0, value = 0, out = "";
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
function base32Decode(str) {
  const clean = String(str).toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0, value = 0; const out = [];
  for (const ch of clean) {
    value = (value << 5) | B32.indexOf(ch); bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
function hotp(secret, counter) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac("sha1", secret).update(msg).digest();
  const o = h[h.length - 1] & 15;
  const n = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1e6).padStart(6, "0");
}
const stepNow = () => Math.floor(Date.now() / 1000 / 30);
// The step that matches the code (allowing one step of clock drift either way), or null.
function matchStep(secretB32, code, lastStep) {
  const c = String(code || "").replace(/\s+/g, "");
  if (!/^\d{6}$/.test(c)) return null;
  const secret = base32Decode(secretB32);
  const now = stepNow();
  for (const s of [now, now - 1, now + 1]) {
    if (lastStep != null && s <= Number(lastStep)) continue; // each code works once
    const expected = hotp(secret, s);
    if (crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(c))) return s;
  }
  return null;
}

// A new secret plus what the setup page shows: QR code (SVG data URL) and the typed key.
async function newTotp(user) {
  const secret = base32Encode(crypto.randomBytes(20));
  const label = encodeURIComponent(`${ISSUER}:${user.email}`);
  const url = `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(ISSUER)}&algorithm=SHA1&digits=6&period=30`;
  const svg = await QRCode.toString(url, { type: "svg", margin: 1, width: 220, errorCorrectionLevel: "M" });
  return { secret, qr: "data:image/svg+xml;base64," + Buffer.from(svg).toString("base64"), grouped: secret.match(/.{1,4}/g).join(" ") };
}

async function enableTotp(userId, secretB32, code) {
  const step = matchStep(secretB32, code, null);
  if (step == null) return false;
  await pool.query("update users set totp_secret = $2, totp_enabled_at = now(), totp_last_step = $3 where id = $1",
    [userId, await encrypt(secretB32), step]);
  return true;
}

async function verifyTotp(userId, code) {
  const { rows } = await pool.query("select totp_secret, totp_last_step from users where id = $1 and totp_enabled_at is not null", [userId]);
  if (!rows[0] || !rows[0].totp_secret) return false;
  const step = matchStep(await decrypt(rows[0].totp_secret), code, rows[0].totp_last_step);
  if (step == null) return false;
  // Record the step so the same code can't be used again (also between two servers).
  const upd = await pool.query("update users set totp_last_step = $2 where id = $1 and (totp_last_step is null or totp_last_step < $2)", [userId, step]);
  return upd.rowCount === 1;
}

const removeTotp = (userId) => pool.query("update users set totp_secret = null, totp_enabled_at = null, totp_last_step = null where id = $1", [userId]);

// ---- Recovery codes -------------------------------------------------------------------------
const hashCode = (c) => crypto.createHash("sha256").update(String(c).toLowerCase().replace(/[^a-z0-9]/g, "")).digest("hex");
async function newRecoveryCodes(userId) {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789"; // no look-alikes (0/o, 1/l/i)
  const codes = Array.from({ length: 10 }, () => {
    const bytes = crypto.randomBytes(10);
    const raw = Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
    return `${raw.slice(0, 5)}-${raw.slice(5)}`;
  });
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("delete from user_recovery_codes where user_id = $1", [userId]);
    for (const c of codes) await client.query("insert into user_recovery_codes (user_id, code_hash) values ($1, $2)", [userId, hashCode(c)]);
    await client.query("commit");
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  return codes;
}
async function useRecoveryCode(userId, code) {
  const { rowCount } = await pool.query(
    "update user_recovery_codes set used_at = now() where id = (select id from user_recovery_codes where user_id = $1 and code_hash = $2 and used_at is null limit 1)",
    [userId, hashCode(code)]);
  return rowCount === 1;
}

// ---- Passkeys -------------------------------------------------------------------------------
// The relying party is this website: its host name, and the exact origin the page was served
// from (taken from the request, so it is right on localhost, the load balancer and the domain).
function rp(origin) {
  const u = new URL(origin);
  return { rpID: u.hostname, origin: u.origin, rpName: ISSUER };
}
const passkeysOf = async (userId) =>
  (await pool.query("select id, credential_id, public_key, counter, transports, device_type, backed_up, name, created_at, last_used_at from user_passkeys where user_id = $1 order by created_at", [userId])).rows;

async function registrationOptions(user, origin) {
  const r = rp(origin);
  const existing = await passkeysOf(user.id);
  return wa.generateRegistrationOptions({
    rpName: r.rpName, rpID: r.rpID,
    userName: user.email, userDisplayName: user.name,
    userID: new TextEncoder().encode(`srca-staff-${user.id}`),
    attestationType: "none",
    excludeCredentials: existing.map((p) => ({ id: p.credential_id, transports: p.transports })),
    authenticatorSelection: { residentKey: "preferred", userVerification: "preferred" },
  });
}

async function saveRegistration(userId, response, expectedChallenge, origin, name) {
  const r = rp(origin);
  const v = await wa.verifyRegistrationResponse({ response, expectedChallenge, expectedOrigin: r.origin, expectedRPID: r.rpID });
  if (!v.verified) return false;
  const info = v.registrationInfo;
  await pool.query(
    `insert into user_passkeys (user_id, credential_id, public_key, counter, transports, device_type, backed_up, name)
     values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [userId, info.credential.id, Buffer.from(info.credential.publicKey), info.credential.counter || 0,
     info.credential.transports || response.response?.transports || [], info.credentialDeviceType, !!info.credentialBackedUp,
     String(name || "").trim().slice(0, 60) || "Passkey"]);
  return true;
}

async function authenticationOptions(userId, origin) {
  const keys = await passkeysOf(userId);
  return wa.generateAuthenticationOptions({
    rpID: rp(origin).rpID,
    allowCredentials: keys.map((p) => ({ id: p.credential_id, transports: p.transports })),
    userVerification: "preferred",
  });
}

async function verifyPasskey(userId, response, expectedChallenge, origin) {
  const r = rp(origin);
  const key = (await passkeysOf(userId)).find((p) => p.credential_id === response?.id);
  if (!key) return false;
  const v = await wa.verifyAuthenticationResponse({
    response, expectedChallenge, expectedOrigin: r.origin, expectedRPID: r.rpID,
    credential: { id: key.credential_id, publicKey: new Uint8Array(key.public_key), counter: Number(key.counter), transports: key.transports },
  });
  if (!v.verified) return false;
  await pool.query("update user_passkeys set counter = $2, last_used_at = now() where id = $1", [key.id, v.authenticationInfo.newCounter]);
  return true;
}

// ---- What a user has set up --------------------------------------------------------------
async function summary(userId) {
  const { rows } = await pool.query(`select
      (select count(*) from user_passkeys where user_id = $1)::int as passkeys,
      (select totp_enabled_at is not null from users where id = $1) as totp,
      (select count(*) from user_recovery_codes where user_id = $1 and used_at is null)::int as recovery_left,
      (select count(*) from user_recovery_codes where user_id = $1)::int as recovery_total`, [userId]);
  const s = rows[0];
  s.totp = !!s.totp;
  s.any = s.passkeys > 0 || s.totp;
  return s;
}

// Admins can clear another person's two-step sign-in (lost phone); they set it up again next login.
async function resetAll(userId) {
  await pool.query("delete from user_passkeys where user_id = $1", [userId]);
  await pool.query("delete from user_recovery_codes where user_id = $1", [userId]);
  await removeTotp(userId);
}

// Two-step sign-in is required for every staff account unless MFA_REQUIRED=off (emergencies).
const required = () => String(process.env.MFA_REQUIRED || "on").toLowerCase() !== "off";

module.exports = {
  newTotp, enableTotp, verifyTotp, removeTotp, newRecoveryCodes, useRecoveryCode,
  registrationOptions, saveRegistration, authenticationOptions, verifyPasskey, passkeysOf,
  summary, resetAll, required,
  _test: { base32Encode, base32Decode, hotp, matchStep },
};
