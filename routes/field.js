// Field app (/field) for SRCA field staff: the offline web app plus its API.
//
// Kept separate from the rest of the site:
//   - Only accounts with the "field" role can sign in here with a password, and field accounts
//     can't use /admin (see lib/auth.js and routes/admin.js). Admins open it from the admin
//     site instead ("Open the field app"), which hands this app a one-time code (below).
//   - The API uses a per-phone device token (Authorization: Bearer ...), never the admin
//     site's session cookie, so an admin session can't call it and a field token can't
//     open admin pages.
//
// Sync rules (what makes "nothing lost or duplicated" true):
//   - Every entry and photo has a UUID made on the phone. Saving the same UUID again
//     updates that record, so a retried upload can never create a duplicate.
//   - Every entry has a version. An edit says which version it started from. When other
//     people are involved, the edit is kept as a proposed edit instead of overwriting, and
//     a reviewer on the admin site chooses between everyone's edits.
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
  if (!user) return res.status(401).json({ error: "That username and password don't match." });
  if (user.role !== "field") return res.status(403).json({ error: "This account isn't a field staff account. Ask an admin to create one for you." });
  const token = crypto.randomBytes(32).toString("base64url");
  await pool.query("insert into field_devices (user_id, token_hash, label) values ($1, $2, $3)",
    [user.id, sha256(token), String(label).slice(0, 80) || "Phone"]);
  res.json({ token, user: { id: user.id, name: user.name, email: user.email } });
}));

// Admin hand-off: the admin site made a one-time code (POST /admin/field-app) that's good for
// 2 minutes; swap it for a normal 30-day device token. Only active admins.
api.post("/handoff", wrap(async (req, res) => {
  const code = String((req.body && req.body.code) || "");
  if (!/^[A-Za-z0-9_-]{40,60}$/.test(code)) return res.status(400).json({ error: "That link has expired. Open the field app again from the admin site." });
  const token = crypto.randomBytes(32).toString("base64url");
  const { rows } = await pool.query(`update field_devices d set token_hash = $2, handoff = false, expires_at = now() + interval '30 days', last_seen_at = now()
    from users u where u.id = d.user_id and d.token_hash = $1 and d.handoff and d.revoked_at is null and d.expires_at > now()
      and u.is_active and u.role = 'admin'
    returning u.id, u.name, u.email`, [sha256(code), sha256(token)]);
  if (!rows[0]) return res.status(401).json({ error: "That link has expired. Open the field app again from the admin site." });
  res.json({ token, user: rows[0] });
}));

// Every other API call needs a valid, unrevoked device token of an active field account
// (or an admin who opened the app from the admin site).
api.use(wrap(async (req, res, next) => {
  const m = /^Bearer (\S+)$/.exec(req.get("authorization") || "");
  if (!m) return res.status(401).json({ error: "Please sign in." });
  const { rows } = await pool.query(`
    select d.id as device_id, u.id, u.name, u.email
    from field_devices d join users u on u.id = d.user_id
    where d.token_hash = $1 and d.revoked_at is null and d.expires_at > now()
      and not d.handoff and u.is_active and u.role in ('field', 'admin')`, [sha256(m[1])]);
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
    // Sample projects and businesses (029) stay pickable for demos, labeled so no one mistakes them.
    pool.query(`select pr.id, pr.name || case when pr.is_sample then ' (sample)' else '' end as name, pr.province, p.name as pillar,
                       pr.latitude::float8 as latitude, pr.longitude::float8 as longitude
                from projects pr join pillars p on p.id = pr.pillar_id
                where pr.status <> 'completed' order by p.sort_order, pr.name`),
    pool.query("select id, name || case when is_sample then ' (sample)' else '' end as name, province, latitude::float8 as latitude, longitude::float8 as longitude from businesses order by is_sample, name"),
  ]);
  res.json({ projects: projects.rows, businesses: businesses.rows, at: new Date().toISOString() });
}));

// ---- Entries ------------------------------------------------------------------------------
// Everyone on the field team sees every entry and can edit any of them, offline too.
// An edit is saved straight onto the entry only when nobody else is involved: it's the
// person who recorded it, they started from the latest version, it isn't approved yet,
// and nobody has a proposed edit waiting. Otherwise it's kept as a proposed edit (see
// db/migrations/016), and a reviewer on the admin site chooses which values to use.
const { FIELDS, clean, normalize, select: entryColumns, pick, diff, same, fillSiteLocation } = require("../lib/fieldEntry");
const isoOrNull = (v) => { const d = v ? new Date(v) : null; return d && !Number.isNaN(d.getTime()) ? d.toISOString() : null; };

api.post("/entries/sync", wrap(async (req, res) => {
  const items = Array.isArray(req.body?.entries) ? req.body.entries.slice(0, 100) : [];
  const results = [];
  for (const item of items) {
    const uuid = String(item.client_uuid || "");
    if (!UUID_RE.test(uuid)) { results.push({ client_uuid: uuid, status: "error", error: "Bad entry id." }); continue; }
    const editUuid = item.edit_uuid ? String(item.edit_uuid) : null;
    if (editUuid && !UUID_RE.test(editUuid)) { results.push({ client_uuid: uuid, status: "error", error: "Bad edit id." }); continue; }
    const { data, error } = clean(item.data);
    if (error) { results.push({ client_uuid: uuid, status: "error", error }); continue; }
    const editedAt = isoOrNull(item.edited_at);
    const me = req.field.id;
    const client = await pool.connect();
    try {
      await client.query("begin");
      const locError = await fillSiteLocation(client, data);
      if (locError) {
        await client.query("rollback");
        results.push({ client_uuid: uuid, status: "error", error: locError });
        continue;
      }
      const cur = (await client.query(`select e.id, e.version, e.review_status, e.recorded_by, ${entryColumns("e")}
                                       from field_entries e where e.client_uuid = $1 for update`, [uuid])).rows[0];
      let result;
      if (!cur) {
        const ins = await client.query(`
          insert into field_entries (client_uuid, ${FIELDS.join(", ")}, recorded_by, updated_by, device_id)
          values ($1, ${FIELDS.map((_, i) => `$${i + 2}`).join(", ")}, $${FIELDS.length + 2}, $${FIELDS.length + 2}, $${FIELDS.length + 3})
          returning id, version, review_status`, [uuid, ...FIELDS.map((k) => data[k]), me, req.field.device_id]);
        await client.query(`insert into field_entry_revisions (entry_id, kind, base_version, data, submitted_by, device_id, edited_at, status, decided_at)
                            values ($1, 'create', 0, $2, $3, $4, $5, 'applied', now())`,
          [ins.rows[0].id, JSON.stringify(data), me, req.field.device_id, editedAt]);
        result = { status: "created", version: ins.rows[0].version, review_status: ins.rows[0].review_status };
      } else {
        const current = pick(cur);
        const mine = editUuid ? (await client.query("select * from field_entry_revisions where client_uuid = $1 for update", [editUuid])).rows[0] : null;
        if (mine && (mine.entry_id !== cur.id || mine.submitted_by !== me)) {
          result = { status: "error", error: "This edit belongs to someone else." };
        } else if (mine && mine.status !== "pending") {
          // Already uploaded and a reviewer has decided: just report it.
          result = { status: "proposed", revision_status: mine.status, version: cur.version, review_status: cur.review_status };
        } else if (mine) {
          // The same edit sent again (a retry, or changed again before the reply arrived): update it.
          const base = mine.base_data ? normalize(mine.base_data) : current;
          await client.query("update field_entry_revisions set data = $2, changed = $3, edited_at = coalesce($4, edited_at) where id = $1",
            [mine.id, JSON.stringify(data), diff(data, base), editedAt]);
          result = { status: "proposed", revision_status: "pending", version: cur.version, review_status: cur.review_status };
        } else if (same(current, data)) {
          // Nothing different from what's saved (for example, a retried upload).
          result = { status: "unchanged", version: cur.version, review_status: cur.review_status };
        } else {
          const baseVersion = Number(item.base_version) || 0;
          const base = item.base_data ? normalize(item.base_data) : current;
          const waiting = Number((await client.query("select count(*) from field_entry_revisions where entry_id = $1 and status = 'pending'", [cur.id])).rows[0].count);
          const direct = cur.recorded_by === me && baseVersion === cur.version && !waiting && cur.review_status !== "approved";
          if (!direct && !diff(data, base).length) {
            // They changed nothing from the version they started from; others changed it since.
            result = { status: "unchanged", version: cur.version, review_status: cur.review_status, data: current };
          } else if (direct) {
            const upd = await client.query(`
              update field_entries set ${FIELDS.map((k, i) => `${k} = $${i + 2}`).join(", ")},
                version = version + 1, review_status = 'pending', review_note = null, reviewed_by = null, reviewed_at = null,
                updated_at = now(), updated_by = $${FIELDS.length + 2}, device_id = $${FIELDS.length + 3}
              where id = $1 returning version, review_status`,
              [cur.id, ...FIELDS.map((k) => data[k]), me, req.field.device_id]);
            await client.query(`insert into field_entry_revisions (entry_id, client_uuid, kind, base_version, base_data, data, changed, submitted_by, device_id, edited_at, status, decided_at, decision_note)
                                values ($1, $2, 'edit', $3, $4, $5, $6, $7, $8, $9, 'applied', now(), 'Saved directly (no one else was editing)')`,
              [cur.id, editUuid, baseVersion, JSON.stringify(current), JSON.stringify(data), diff(data, current), me, req.field.device_id, editedAt]);
            result = { status: "updated", ...upd.rows[0] };
          } else {
            // A newer edit from the same person replaces their older one that's still waiting.
            await client.query(`update field_entry_revisions set status = 'superseded', decided_at = now()
                                where entry_id = $1 and submitted_by = $2 and status = 'pending'`, [cur.id, me]);
            const rev = await client.query(`
              insert into field_entry_revisions (entry_id, client_uuid, kind, base_version, base_data, data, changed, submitted_by, device_id, edited_at)
              values ($1, $2, 'edit', $3, $4, $5, $6, $7, $8, $9) returning id`,
              [cur.id, editUuid, baseVersion, JSON.stringify(base), JSON.stringify(data), diff(data, base), me, req.field.device_id, editedAt]);
            result = { status: "proposed", revision_id: rev.rows[0].id, revision_status: "pending", version: cur.version, review_status: cur.review_status };
          }
        }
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

// Every entry the team has recorded (the newest 500), so anyone can open and edit them
// offline. ?since=<server_time from the last call> returns only what changed since then.
api.get("/entries", wrap(async (req, res) => {
  const since = isoOrNull(req.query.since);
  const { rows } = await pool.query(`
    select * from (
      select e.client_uuid, e.version, e.review_status, e.review_note, e.recorded_by, e.created_at, ${entryColumns("e")},
             coalesce(pr.name, b.name) as subject, u.name as recorded_by_name, ub.name as updated_by_name, e.updated_at,
             (select count(*) from field_photos p where p.entry_uuid = e.client_uuid and p.complete)::int as photos,
             (select count(*) from field_entry_revisions r where r.entry_id = e.id and r.status = 'pending')::int as pending_edits,
             (select json_build_object('uuid', r.client_uuid, 'status', r.status, 'applied_fields', r.applied_fields, 'decided_at', r.decided_at)
                from field_entry_revisions r where r.entry_id = e.id and r.submitted_by = $1 and r.kind = 'edit'
                order by r.id desc limit 1) as my_edit,
             greatest(e.created_at, e.updated_at, e.reviewed_at,
               (select max(greatest(r.received_at, r.decided_at)) from field_entry_revisions r where r.entry_id = e.id),
               (select max(p.completed_at) from field_photos p where p.entry_uuid = e.client_uuid)) as changed_at
      from field_entries e
      left join projects pr on pr.id = e.project_id
      left join businesses b on b.id = e.business_id
      left join users u on u.id = e.recorded_by
      left join users ub on ub.id = e.updated_by
    ) x
    where $2::timestamptz is null or x.changed_at > $2::timestamptz - interval '2 minutes'
    order by x.changed_at desc limit 500`, [req.field.id, since]);
  const serverTime = (await pool.query("select now() as t")).rows[0].t;
  res.json({
    server_time: serverTime,
    full: !since,
    entries: rows.map((r) => ({
      client_uuid: r.client_uuid, version: r.version, review_status: r.review_status, review_note: r.review_note,
      mine: r.recorded_by === req.field.id, recorded_by_name: r.recorded_by_name, updated_by_name: r.updated_by_name,
      created_at: r.created_at, changed_at: r.changed_at, subject: r.subject, photos: r.photos,
      pending_edits: r.pending_edits, my_edit: r.my_edit, data: pick(r),
    })),
  });
}));

// ---- Photos (resumable) ---------------------------------------------------------------------
// Start (or resume) a photo upload. Records consent for each person shown. Returns which
// chunks the server already has, so the phone sends only the missing ones.
api.post("/photos/init", wrap(async (req, res) => {
  const b = req.body || {};
  const uuid = String(b.client_uuid || "");
  const entryUuid = String(b.entry_uuid || "");
  if (!UUID_RE.test(uuid) || !UUID_RE.test(entryUuid)) return res.status(400).json({ error: "Bad photo id." });
  const entry = (await pool.query("select id from field_entries where client_uuid = $1", [entryUuid])).rows[0];
  if (!entry) return res.status(409).json({ error: "Upload the entry before its photos." });
  const already = (await pool.query("select uploaded_by from field_photos where client_uuid = $1", [uuid])).rows[0];
  if (already && already.uploaded_by !== null && already.uploaded_by !== req.field.id) return res.status(403).json({ error: "This photo belongs to someone else." });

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
      insert into field_photos (client_uuid, entry_uuid, mime, size_bytes, chunk_count, shows_children, uploaded_by)
      values ($1, $2, $3, $4, $5, $6, $7) on conflict (client_uuid) do nothing returning id`,
      [uuid, entryUuid, b.mime || "image/jpeg", size, chunks, consents.some((c) => c.is_minor), req.field.id]);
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
  const p = (await pool.query(`select p.id, p.complete, p.chunk_count, p.size_bytes, p.mime, p.entry_uuid, coalesce(p.uploaded_by, e.recorded_by) as owner
    from field_photos p join field_entries e on e.client_uuid = p.entry_uuid where p.client_uuid = $1`, [uuid])).rows[0];
  if (!p) return res.status(404).json({ error: "Start the upload first." });
  if (p.owner !== req.field.id) return res.status(403).json({ error: "This photo belongs to someone else." });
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
