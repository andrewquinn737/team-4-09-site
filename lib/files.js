// Photos and PDFs uploaded in the admin (table site_files, migration 021).
// They're kept in the database because the web servers' disks are wiped on every deploy.
// Files are checked by their first bytes, not by the name or type the browser claims, and
// get a new random name, so an upload can never overwrite another file or run as a page.
const crypto = require("crypto");
const { pool } = require("../db");

const TYPES = {
  photo: [
    { mime: "image/jpeg", ext: "jpg", magic: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
    { mime: "image/png", ext: "png", magic: (b) => b.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
    { mime: "image/webp", ext: "webp", magic: (b) => b.slice(0, 4).toString("latin1") === "RIFF" && b.slice(8, 12).toString("latin1") === "WEBP" },
  ],
  document: [
    { mime: "application/pdf", ext: "pdf", magic: (b) => b.slice(0, 5).toString("latin1") === "%PDF-" },
  ],
};
const MAX = { photo: 4 * 1024 * 1024, document: 15 * 1000 * 1000 };

// A readable, unique file name: "water-tank-at-auki-3f9a1c.jpg".
function nameFor(original, ext) {
  const base = String(original || "").toLowerCase().replace(/\.[a-z0-9]{1,5}$/, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "upload";
  return `${base}-${crypto.randomBytes(3).toString("hex")}.${ext}`;
}

// Save an upload. Returns { name } or { error } (a sentence to show the person).
async function save(kind, buffer, originalName, userId) {
  if (!TYPES[kind]) return { error: "Unknown kind of file." };
  if (!Buffer.isBuffer(buffer) || !buffer.length) return { error: "The file was empty. Try choosing it again." };
  if (buffer.length > MAX[kind]) return { error: kind === "photo" ? "That photo is too large (over 4 MB after resizing)." : "That PDF is too large (the limit is 15 MB)." };
  const type = TYPES[kind].find((t) => t.magic(buffer));
  if (!type) return { error: kind === "photo" ? "That isn't a JPEG, PNG or WebP photo." : "That isn't a PDF." };
  const name = nameFor(originalName, type.ext);
  await pool.query(
    "insert into site_files (name, kind, mime, bytes, size_bytes, original_name, uploaded_by) values ($1, $2, $3, $4, $5, $6, $7)",
    [name, kind, type.mime, buffer, buffer.length, String(originalName || "").slice(0, 200) || null, userId || null]);
  return { name, size: buffer.length, mime: type.mime };
}

// A small in-memory cache: the same few photos are requested on every page view.
const cache = new Map();
const CACHE_BYTES = 40 * 1024 * 1024;
let cached = 0;
async function get(name) {
  if (cache.has(name)) return cache.get(name);
  const { rows } = await pool.query("select name, kind, mime, bytes, created_at from site_files where name = $1", [name]);
  const f = rows[0] || null;
  if (f && f.bytes.length < 5 * 1024 * 1024) {
    while (cached + f.bytes.length > CACHE_BYTES && cache.size) {
      const [k, v] = cache.entries().next().value;
      cache.delete(k); cached -= v ? v.bytes.length : 0;
    }
    cache.set(name, f); cached += f.bytes.length;
  }
  return f;
}
function forget(name) { const f = cache.get(name); if (f) { cached -= f.bytes.length; cache.delete(name); } }

async function remove(name) {
  forget(name);
  await pool.query("delete from site_files where name = $1", [name]);
}

module.exports = { save, get, remove, MAX };
