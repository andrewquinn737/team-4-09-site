// Field app (/field) for SRCA field staff: the offline web app plus its API.
//
// Kept separate from the rest of the site:
//   - Only accounts with the "field" role can sign in here, and field accounts can't use
//     /admin (see lib/auth.js and routes/admin.js).
//   - The API uses a per-phone device token (Authorization: Bearer ...), never the admin
//     site's session cookie, so an admin session can't call it and a field token can't
//     open admin pages.
//
// Sync rules (what makes "nothing lost or duplicated" true):
//   - Every entry and photo has a UUID made on the phone. Saving the same UUID again
//     updates that record, so a retried upload can never create a duplicate.
//   - Every entry has a version. An edit says which version it started from; if the
//     server has moved on, the edit is kept as a conflict instead of overwriting.
//   - Photos upload in chunks; the server remembers which arrived, so an interrupted
//     upload resumes where it stopped.
const crypto = require("crypto");
const path = require("path");
const express = require("express");
const { pool } = require("../db");
const { verifyLogin } = require("../lib/auth");
const photoStore = require("../lib/photoStore");

const router = express.Router();
const api = express.Router();
const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);
const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CHUNK_MAX = 300 * 1024;

// ---- The app itself (static files) --------------------------------------------------------
// The service worker must never be cached by the browser, or updates would never arrive.
router.get("/sw.js", (req, res) => {
  res.set("Cache-Control", "no-cache");
  res.sendFile(path.join(__dirname, "..", "field-app", "sw.js"));
});
router.use(express.static(path.join(__dirname, "..", "field-app"), { maxAge: 0 }));

// ---- API ------------------------------------------------------------------------------------
router.use("/api", api);
api.use(express.json({ limit: "1mb" }));

// Sign in: field-role accounts only. Returns a token the phone keeps for 30 days (renewed
// whenever it syncs), so staff can work for weeks without signal.
const attempts = new Map();
api.post("/login", wrap(async (req, res) => {
  const now = Date.now();
  const recent = (attempts.get(req.ip) || []).filter((t) => now - t < 15 * 60 * 1000);
  if (recent.length >= 10) return res.status(429).json({ error: "Too many attempts. Wait 15 minutes and try again." });
  recent.push(now);
  attempts.set(req.ip, recent);

  const { email = "", password = "", label = "Phone" } = req.body || {};
  const user = await verifyLogin(String(email).trim(), String(password));
  if (!user) return res.status(401).json({ error: "That email and password don't match." });
  if (user.role !== "field") return res.status(403).json({ error: "This account isn't a field staff account. Ask an admin to create one for you." });
  const token = crypto.randomBytes(32).toString("base64url");
  await pool.query("insert into field_devices (user_id, token_hash, label) values ($1, $2, $3)",
    [user.id, sha256(token), String(label).slice(0, 80) || "Phone"]);
  res.json({ token, user: { id: user.id, name: user.name, email: user.email } });
}));

// Every other API call needs a valid, unrevoked device token of an active field account.
api.use(wrap(async (req, res, next) => {
  const m = /^Bearer (\S+)$/.exec(req.get("authorization") || "");
  if (!m) return res.status(401).json({ error: "Please sign in." });
  const { rows } = await pool.query(`
    select d.id as device_id, u.id, u.name, u.email
    from field_devices d join users u on u.id = d.user_id
    where d.token_hash = $1 and d.revoked_at is null and d.expires_at > now()
      and u.is_active and u.role = 'field'`, [sha256(m[1])]);
  if (!rows[0]) return res.status(401).json({ error: "Your sign-in has expired or was turned off. Please sign in again." });
  req.field = rows[0];
  // Renew the 30 days at most once an hour.
  await pool.query(`update field_devices set last_seen_at = now(), expires_at = now() + interval '30 days'
                    where id = $1 and last_seen_at < now() - interval '1 hour'`, [rows[0].device_id]);
  next();
}));

api.post("/logout", wrap(async (req, res) => {
  await pool.query("update field_devices set revoked_at = now() where id = $1", [req.field.device_id]);
  res.json({ ok: true });
}));

// Projects and businesses to choose from; the phone keeps a copy for offline use.
api.get("/catalog", wrap(async (req, res) => {
  const [projects, businesses] = await Promise.all([
    pool.query(`select pr.id, pr.name, pr.province, p.name as pillar,
                       pr.latitude::float8 as latitude, pr.longitude::float8 as longitude
                from projects pr join pillars p on p.id = pr.pillar_id
                where pr.status <> 'completed' order by p.sort_order, pr.name`),
    pool.query("select id, name, province, latitude::float8 as latitude, longitude::float8 as longitude from businesses order by name"),
  ]);
  res.json({ projects: projects.rows, businesses: businesses.rows, at: new Date().toISOString() });
}));

// ---- Entries ------------------------------------------------------------------------------
const TYPES = ["visit", "people_served", "business_metrics", "story"];
const FIELDS = ["project_id", "business_id", "entry_type", "entry_date", "latitude", "longitude", "gps_accuracy_m",
  "people_served", "employees", "hours_worked", "monthly_revenue", "note", "location_source"];

// Validate and normalize one entry's data. Returns { data } or { error }.
function clean(d = {}) {
  const num = (v) => (v === null || v === undefined || v === "" ? null : Number(v));
  const out = {
    project_id: num(d.project_id), business_id: num(d.business_id),
    entry_type: String(d.entry_type || ""), entry_date: String(d.entry_date || ""),
    latitude: num(d.latitude), longitude: num(d.longitude), gps_accuracy_m: num(d.gps_accuracy_m),
    people_served: num(d.people_served), employees: num(d.employees),
    hours_worked: num(d.hours_worked), monthly_revenue: num(d.monthly_revenue),
    note: d.note ? String(d.note).trim().slice(0, 2000) || null : null,
  };
  // No GPS fix on site: the phone sends "site" and the server fills in the project's (or
  // business's) saved location in fillSiteLocation(). Older app versions send nothing = GPS.
  const site = ["site", "project", "business"].includes(d.location_source);
  out.location_source = !site ? "gps" : out.project_id !== null ? "project" : "business";
  if ((out.project_id === null) === (out.business_id === null)) return { error: "Choose one project or one business." };
  if (!TYPES.includes(out.entry_type)) return { error: "Choose an entry type." };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(out.entry_date)) return { error: "The date is missing." };
  if (out.location_source === "gps" && !(out.latitude !== null && out.longitude !== null && out.latitude >= -90 && out.latitude <= 90 && out.longitude >= -180 && out.longitude <= 180)) return { error: "The GPS location is missing." };
  for (const k of ["gps_accuracy_m", "people_served", "employees", "hours_worked", "monthly_revenue"]) {
    if (out[k] !== null && !(Number.isFinite(out[k]) && out[k] >= 0)) return { error: `${k.replace("_", " ")} must be zero or more.` };
  }
  for (const k of ["people_served", "employees"]) if (out[k] !== null) out[k] = Math.round(out[k]);
  return { data: out };
}

// No GPS fix on site: use the saved location of the chosen project or business. Looked up here,
// not taken from the phone, so the stored point is always the real project location.
// Returns an error message, or null when the data is ready to save.
async function fillSiteLocation(db, data) {
  if (data.location_source === "gps") return null;
  const table = data.location_source === "project" ? "projects" : "businesses";
  const { rows } = await db.query(`select latitude::float8 as lat, longitude::float8 as lng from ${table} where id = $1`,
    [data.project_id ?? data.business_id]);
  if (!rows[0] || rows[0].lat == null || rows[0].lng == null) {
    return "This project has no saved location, so this entry needs a GPS reading. Open it, move outdoors and save again.";
  }
  data.latitude = rows[0].lat; data.longitude = rows[0].lng; data.gps_accuracy_m = null;
  return null;
}

// The same fields read back from the database, in the same shape as clean() returns.
const ENTRY_SELECT = `id, client_uuid, version, review_status, review_note, recorded_by,
  project_id, business_id, entry_type, to_char(entry_date, 'YYYY-MM-DD') as entry_date,
  latitude::float8 as latitude, longitude::float8 as longitude, gps_accuracy_m::float8 as gps_accuracy_m,
  people_served, employees, hours_worked::float8 as hours_worked, monthly_revenue::float8 as monthly_revenue, note, location_source`;
const pick = (row) => Object.fromEntries(FIELDS.map((k) => [k, row[k] ?? null]));
const same = (a, b) => FIELDS.every((k) => (a[k] ?? null) === (b[k] ?? null) || Number(a[k]) === Number(b[k]) && a[k] !== null && b[k] !== null);

// Save a batch of entries made or edited on the phone. One result per entry.
api.post("/entries/sync", wrap(async (req, res) => {
  const items = Array.isArray(req.body?.entries) ? req.body.entries.slice(0, 100) : [];
  const results = [];
  for (const item of items) {
    const uuid = String(item.client_uuid || "");
    if (!UUID_RE.test(uuid)) { results.push({ client_uuid: uuid, status: "error", error: "Bad entry id." }); continue; }
    const { data, error } = clean(item.data);
    if (error) { results.push({ client_uuid: uuid, status: "error", error }); continue; }
    const client = await pool.connect();
    try {
      await client.query("begin");
      const locError = await fillSiteLocation(client, data);
      if (locError) {
        await client.query("rollback");
        results.push({ client_uuid: uuid, status: "error", error: locError });
        continue;
      }
      const cur = (await client.query(`select ${ENTRY_SELECT} from field_entries where client_uuid = $1 for update`, [uuid])).rows[0];
      let result;
      if (!cur) {
        const ins = await client.query(`
          insert into field_entries (client_uuid, ${FIELDS.join(", ")}, recorded_by, updated_by, device_id)
          values ($1, ${FIELDS.map((_, i) => `$${i + 2}`).join(", ")}, $${FIELDS.length + 2}, $${FIELDS.length + 2}, $${FIELDS.length + 3})
          returning version, review_status`, [uuid, ...FIELDS.map((k) => data[k]), req.field.id, req.field.device_id]);
        result = { status: "created", ...ins.rows[0] };
      } else if (cur.recorded_by !== req.field.id) {
        result = { status: "error", error: "This entry belongs to someone else." };
      } else if (same(pick(cur), data)) {
        // Already saved (for example, a retried upload): nothing to do.
        result = { status: "unchanged", version: cur.version, review_status: cur.review_status };
      } else if (Number(item.base_version) === cur.version) {
        // Edited from the latest version: save it. Edits go back for review.
        const upd = await client.query(`
          update field_entries set ${FIELDS.map((k, i) => `${k} = $${i + 2}`).join(", ")},
            version = version + 1, review_status = 'pending', review_note = null, reviewed_by = null, reviewed_at = null,
            updated_at = now(), updated_by = $${FIELDS.length + 2}, device_id = $${FIELDS.length + 3}
          where client_uuid = $1 returning version, review_status`,
          [uuid, ...FIELDS.map((k) => data[k]), req.field.id, req.field.device_id]);
        result = { status: "updated", ...upd.rows[0] };
      } else {
        // Someone else changed it since this phone last saw it: keep both, don't overwrite.
        const existing = await client.query(
          "select id from field_entry_conflicts where entry_id = $1 and resolved_at is null and incoming_data = $2::jsonb",
          [cur.id, JSON.stringify(data)]);
        const conflictId = existing.rows[0]?.id || (await client.query(`
          insert into field_entry_conflicts (entry_id, base_version, server_version, server_data, incoming_data, submitted_by, device_id)
          values ($1, $2, $3, $4, $5, $6, $7) returning id`,
          [cur.id, Number(item.base_version) || 0, cur.version, JSON.stringify(pick(cur)), JSON.stringify(data), req.field.id, req.field.device_id])).rows[0].id;
        result = { status: "conflict", conflict_id: conflictId, version: cur.version, review_status: cur.review_status };
      }
      await client.query("commit");
      results.push({ client_uuid: uuid, ...result });
    } catch (err) {
      await client.query("rollback").catch(() => {});
      console.error("field sync:", err.message);
      results.push({ client_uuid: uuid, status: "error", error: "The server couldn't save this entry. It will try again." });
    } finally {
      client.release();
    }
  }
  res.json({ results });
}));

// Server-side status of this person's entries (review status, version, open conflicts).
api.get("/entries", wrap(async (req, res) => {
  const { rows } = await pool.query(`
    select e.client_uuid, e.version, e.review_status, e.review_note,
           c.id as conflict_id, c.server_data, c.incoming_data
    from field_entries e
    left join lateral (select * from field_entry_conflicts c where c.entry_id = e.id and c.resolved_at is null
                       order by c.id desc limit 1) c on true
    where e.recorded_by = $1
    order by e.updated_at desc limit 500`, [req.field.id]);
  res.json({ entries: rows });
}));

// Choose between the two versions of a conflict: "server" keeps what's saved,
// "incoming" or "merged" saves the given data as a new version.
api.post("/conflicts/:id/resolve", wrap(async (req, res) => {
  const choice = req.body?.choice;
  if (!["server", "incoming", "merged"].includes(choice)) return res.status(400).json({ error: "Pick a version." });
  const client = await pool.connect();
  try {
    await client.query("begin");
    const c = (await client.query(`
      select c.*, e.client_uuid, e.recorded_by from field_entry_conflicts c join field_entries e on e.id = c.entry_id
      where c.id = $1 and c.resolved_at is null for update of c`, [req.params.id])).rows[0];
    if (!c || c.recorded_by !== req.field.id) { await client.query("rollback"); return res.status(404).json({ error: "That conflict is already resolved." }); }
    let version;
    if (choice === "server") {
      version = (await client.query("select version from field_entries where id = $1", [c.entry_id])).rows[0].version;
    } else {
      const { data, error } = clean(choice === "incoming" ? c.incoming_data : req.body.data);
      if (error) { await client.query("rollback"); return res.status(400).json({ error }); }
      const locError = await fillSiteLocation(client, data);
      if (locError) { await client.query("rollback"); return res.status(400).json({ error: locError }); }
      version = (await client.query(`
        update field_entries set ${FIELDS.map((k, i) => `${k} = $${i + 2}`).join(", ")},
          version = version + 1, review_status = 'pending', updated_at = now(), updated_by = $${FIELDS.length + 2}
        where id = $1 returning version`, [c.entry_id, ...FIELDS.map((k) => data[k]), req.field.id])).rows[0].version;
    }
    await client.query("update field_entry_conflicts set resolved_at = now(), resolved_by = $2, resolution = $3 where id = $1",
      [c.id, req.field.id, choice]);
    await client.query("insert into audit_log (user_id, user_email, action, table_name, row_id, details) values ($1, $2, 'resolve', 'field_entries', $3, $4)",
      [req.field.id, req.field.email, String(c.entry_id), JSON.stringify({ conflict: c.id, choice, via: "field app" })]);
    await client.query("commit");
    res.json({ ok: true, version });
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}));

// ---- Photos (resumable) ---------------------------------------------------------------------
// Start (or resume) a photo upload. Records consent for each person shown. Returns which
// chunks the server already has, so the phone sends only the missing ones.
api.post("/photos/init", wrap(async (req, res) => {
  const b = req.body || {};
  const uuid = String(b.client_uuid || "");
  const entryUuid = String(b.entry_uuid || "");
  if (!UUID_RE.test(uuid) || !UUID_RE.test(entryUuid)) return res.status(400).json({ error: "Bad photo id." });
  const entry = (await pool.query("select recorded_by from field_entries where client_uuid = $1", [entryUuid])).rows[0];
  if (!entry) return res.status(409).json({ error: "Upload the entry before its photos." });
  if (entry.recorded_by !== req.field.id) return res.status(403).json({ error: "This entry belongs to someone else." });

  const consents = Array.isArray(b.consents) ? b.consents.slice(0, 50) : [];
  for (const c of consents) {
    if (!c.person_name || !String(c.person_name).trim()) return res.status(400).json({ error: "Each person in the photo needs a name." });
    if (c.consent_given !== true) return res.status(400).json({ error: "Every person shown must give consent." });
    if (c.is_minor && (!c.guardian_name || c.guardian_consent !== true)) return res.status(400).json({ error: "Children need a guardian's name and consent." });
  }
  const size = Number(b.size_bytes);
  const chunks = Number(b.chunk_count);
  if (!(size > 0 && size <= 5000000 && chunks >= 1 && chunks <= 200 && Math.ceil(size / CHUNK_MAX) <= chunks)) return res.status(400).json({ error: "Bad photo size." });

  const client = await pool.connect();
  try {
    await client.query("begin");
    const ins = await client.query(`
      insert into field_photos (client_uuid, entry_uuid, mime, size_bytes, chunk_count, shows_children)
      values ($1, $2, $3, $4, $5, $6) on conflict (client_uuid) do nothing returning id`,
      [uuid, entryUuid, b.mime || "image/jpeg", size, chunks, consents.some((c) => c.is_minor)]);
    if (ins.rows[0]) {
      for (const c of consents) {
        await client.query(`insert into photo_consents (field_photo_id, person_name, consent_given, is_minor, guardian_name, guardian_consent)
                            values ($1, $2, true, $3, $4, $5)`,
          [ins.rows[0].id, String(c.person_name).trim().slice(0, 120), Boolean(c.is_minor),
            c.is_minor ? String(c.guardian_name).trim().slice(0, 120) : null, Boolean(c.is_minor && c.guardian_consent)]);
      }
    }
    await client.query("commit");
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  res.json(await photoStatus(uuid));
}));

async function photoStatus(uuid) {
  const p = (await pool.query("select id, complete, chunk_count from field_photos where client_uuid = $1", [uuid])).rows[0];
  if (!p) return { exists: false };
  if (p.complete) return { exists: true, complete: true, received: [] };
  const got = (await pool.query("select idx from field_photo_chunks where photo_id = $1 order by idx", [p.id])).rows.map((r) => r.idx);
  return { exists: true, complete: false, received: got, chunk_count: p.chunk_count };
}

api.get("/photos/:uuid", wrap(async (req, res) => res.json(await photoStatus(req.params.uuid))));

// Receive one chunk. When the last one arrives, assemble the photo, store it, and
// delete the chunks. Sending a chunk twice is harmless.
api.put("/photos/:uuid/chunks/:idx", express.raw({ type: "*/*", limit: CHUNK_MAX }), wrap(async (req, res) => {
  const uuid = req.params.uuid;
  const idx = Number(req.params.idx);
  if (!UUID_RE.test(uuid) || !Number.isInteger(idx) || idx < 0) return res.status(400).json({ error: "Bad chunk." });
  const p = (await pool.query(`select p.id, p.complete, p.chunk_count, p.size_bytes, p.mime, p.entry_uuid, e.recorded_by
    from field_photos p join field_entries e on e.client_uuid = p.entry_uuid where p.client_uuid = $1`, [uuid])).rows[0];
  if (!p) return res.status(404).json({ error: "Start the upload first." });
  if (p.recorded_by !== req.field.id) return res.status(403).json({ error: "This photo belongs to someone else." });
  if (p.complete) return res.json({ complete: true });
  if (idx >= p.chunk_count || !Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: "Bad chunk." });
  await pool.query("insert into field_photo_chunks (photo_id, idx, data) values ($1, $2, $3) on conflict do nothing", [p.id, idx, req.body]);

  const have = Number((await pool.query("select count(*) from field_photo_chunks where photo_id = $1", [p.id])).rows[0].count);
  if (have < p.chunk_count) return res.json({ complete: false, received: have });

  // All chunks are here. Assemble once (row lock), check the size, store, clean up.
  const client = await pool.connect();
  try {
    await client.query("begin");
    const locked = (await client.query("select complete from field_photos where id = $1 for update", [p.id])).rows[0];
    if (!locked.complete) {
      const parts = (await client.query("select data from field_photo_chunks where photo_id = $1 order by idx", [p.id])).rows.map((r) => r.data);
      const buffer = Buffer.concat(parts);
      if (buffer.length !== p.size_bytes) {
        await client.query("delete from field_photo_chunks where photo_id = $1", [p.id]); // start over cleanly
        await client.query("commit");
        return res.status(422).json({ error: "The photo arrived damaged. It will upload again.", restart: true });
      }
      const key = `field/${p.entry_uuid}/${uuid}.${p.mime === "image/png" ? "png" : p.mime === "image/webp" ? "webp" : "jpg"}`;
      await photoStore.put(key, buffer, p.mime);
      await client.query("update field_photos set complete = true, storage_key = $2, completed_at = now() where id = $1", [p.id, key]);
      await client.query("delete from field_photo_chunks where photo_id = $1", [p.id]);
    }
    await client.query("commit");
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  res.json({ complete: true });
}));

// API errors are JSON, not HTML pages.
api.use((err, req, res, next) => {
  console.error("field api:", err);
  res.status(err.status || 500).json({ error: err.type === "entity.too.large" ? "That upload is too large." : "Something went wrong on the server. It will try again." });
});

module.exports = router;
