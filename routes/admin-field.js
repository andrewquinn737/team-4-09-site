// Admin > Field entries: review what field staff record before it reaches the public site.
//   viewer: look   editor/admin: approve, reject, edit numbers, settle conflicts
//   admin: see field phones and turn off a lost one
// Only approved entries feed the public Impact page, pillar pages and headline numbers.
const express = require("express");
const { pool } = require("../db");
const { requireLogin, requireRole, csrf } = require("../lib/auth");
const photoStore = require("../lib/photoStore");
const { audit } = require("../lib/dbadmin");
const share = require("../lib/share");

const router = express.Router();
const page = (fn) => (req, res, next) => fn(req, res, next).catch(next);
router.use(requireLogin);

const FIELDS = ["people_served", "employees", "hours_worked", "monthly_revenue", "note"];
const ENTRY = `
  select e.id, e.client_uuid, e.entry_type, to_char(e.entry_date, 'YYYY-MM-DD') as entry_date, e.review_status, e.review_note,
         e.latitude::float8 as latitude, e.longitude::float8 as longitude, e.gps_accuracy_m::float8 as gps_accuracy_m, e.location_source,
         e.people_served, e.employees, e.hours_worked::float8 as hours_worked, e.monthly_revenue::float8 as monthly_revenue, e.note,
         e.version, e.created_at, e.updated_at, e.reviewed_at, e.posted_at, pb.name as posted_by_name,
         coalesce(pr.name, b.name) as subject, case when e.project_id is not null then 'Project' else 'Business' end as subject_kind,
         coalesce(pr.province, b.province) as province, u.name as recorded_by_name, rv.name as reviewed_by_name,
         (select count(*) from field_photos p where p.entry_uuid = e.client_uuid)::int as photos,
         (select count(*) from field_photos p where p.entry_uuid = e.client_uuid and not p.complete)::int as photos_uploading,
         (select count(*) from field_entry_conflicts c where c.entry_id = e.id and c.resolved_at is null)::int as open_conflicts
  from field_entries e
  left join projects pr on pr.id = e.project_id
  left join businesses b on b.id = e.business_id
  left join users u on u.id = e.recorded_by
  left join users rv on rv.id = e.reviewed_by
  left join users pb on pb.id = e.posted_by`;

router.get("/", page(async (req, res) => {
  const status = ["pending", "approved", "rejected", "conflicts", "all"].includes(req.query.status) ? req.query.status : "pending";
  const where = status === "all" ? "" : status === "conflicts"
    ? "where exists (select 1 from field_entry_conflicts c where c.entry_id = e.id and c.resolved_at is null)"
    : "where e.review_status = $1";
  const { rows } = await pool.query(`${ENTRY} ${where} order by e.entry_date desc, e.id desc limit 300`, where.includes("$1") ? [status] : []);
  const counts = (await pool.query(`select
      count(*) filter (where review_status = 'pending')::int as pending,
      count(*) filter (where review_status = 'approved')::int as approved,
      count(*) filter (where review_status = 'rejected')::int as rejected,
      (select count(distinct entry_id) from field_entry_conflicts where resolved_at is null)::int as conflicts,
      count(*)::int as all
    from field_entries`)).rows[0];
  res.render("admin/field-list", { title: "Field entries", entries: rows, status, counts, notice: req.query.notice || null });
}));

// Field phones (admins): who is signed in where, and turning off a lost phone.
router.get("/devices", requireRole("admin"), page(async (req, res) => {
  const { rows } = await pool.query(`
    select d.id, d.label, d.created_at, d.last_seen_at, d.expires_at, d.revoked_at, u.name, u.email
    from field_devices d join users u on u.id = d.user_id order by d.revoked_at nulls first, d.last_seen_at desc`);
  res.render("admin/field-devices", { title: "Field phones", devices: rows });
}));

router.post("/devices/:id/revoke", requireRole("admin"), csrf, page(async (req, res) => {
  await pool.query("update field_devices set revoked_at = now() where id = $1 and revoked_at is null", [req.params.id]);
  await audit(req, "revoke", "field_devices", req.params.id, {});
  res.redirect("/admin/field/devices");
}));

// A finished photo, streamed to logged-in staff only (never public).
router.get("/photo/:uuid", page(async (req, res, next) => {
  const p = (await pool.query("select storage_key, mime from field_photos where client_uuid::text = $1 and complete", [req.params.uuid])).rows[0];
  if (!p) return next();
  const data = await photoStore.get(p.storage_key);
  if (!data) return next();
  res.set({ "Content-Type": p.mime, "Cache-Control": "private, max-age=3600" });
  // ?download=1 saves it, for posting to Facebook/Instagram.
  if (req.query.download) res.attachment(`srca-${req.params.uuid.slice(0, 8)}.${p.mime === "image/png" ? "png" : "jpg"}`);
  res.send(data);
}));

router.get("/:id(\\d+)", page(async (req, res, next) => {
  const e = (await pool.query(`${ENTRY} where e.id = $1`, [req.params.id])).rows[0];
  if (!e) return next();
  const [photos, conflicts] = await Promise.all([
    pool.query(`select p.id, p.client_uuid, p.complete, p.size_bytes, p.shows_children,
                  coalesce(json_agg(json_build_object('name', c.person_name, 'minor', c.is_minor, 'guardian', c.guardian_name,
                    'guardian_consent', c.guardian_consent, 'at', c.recorded_at) order by c.id) filter (where c.id is not null), '[]') as consents
                from field_photos p left join photo_consents c on c.field_photo_id = p.id
                where p.entry_uuid = $1 group by p.id order by p.id`, [e.client_uuid]),
    pool.query(`select c.*, u.name as submitted_by_name from field_entry_conflicts c left join users u on u.id = c.submitted_by
                where c.entry_id = $1 and c.resolved_at is null order by c.id`, [e.id]),
  ]);
  // Approved entries get ready-to-post Facebook/Instagram drafts.
  let draft = null;
  if (e.review_status === "approved") {
    const pub = await share.approvedEntry(e.id);
    const links = share.links(res.locals.siteUrl, e.id);
    draft = { links, captions: share.captions(pub, links), photos: pub.photos };
  }
  res.render("admin/field-entry", { title: "Field entry", e, photos: photos.rows, conflicts: conflicts.rows, draft, notice: req.query.notice || null });
}));

// Approve or reject. Rejections need a short reason, which the field worker sees.
router.post("/:id(\\d+)/review", requireRole("editor"), csrf, page(async (req, res) => {
  const decision = req.body.decision === "approve" ? "approved" : req.body.decision === "reject" ? "rejected" : null;
  const note = String(req.body.review_note || "").trim().slice(0, 500) || null;
  if (!decision) return res.redirect(`/admin/field/${req.params.id}`);
  if (decision === "rejected" && !note) return res.redirect(`/admin/field/${req.params.id}?notice=${encodeURIComponent("Add a short reason when rejecting, so the field worker knows what to fix.")}`);
  const open = (await pool.query("select count(*)::int as n from field_entry_conflicts where entry_id = $1 and resolved_at is null", [req.params.id])).rows[0].n;
  if (open && decision === "approved") return res.redirect(`/admin/field/${req.params.id}?notice=${encodeURIComponent("Settle the conflict first, then approve.")}`);
  await pool.query(`update field_entries set review_status = $2, review_note = $3, reviewed_by = $4, reviewed_at = now() where id = $1`,
    [req.params.id, decision, decision === "rejected" ? note : null, req.session.user.id]);
  await audit(req, decision === "approved" ? "approve" : "reject", "field_entries", req.params.id, { note });
  if (decision === "approved") return res.redirect(`/admin/field/${req.params.id}?notice=${encodeURIComponent("Approved. It's on the public site now, and ready to post below.")}#post`);
  res.redirect(`/admin/field?notice=${encodeURIComponent(`Entry ${req.params.id} ${decision}.`)}`);
}));

// Mark an approved entry as posted on social media (or undo), so the ready-to-post list stays short.
router.post("/:id(\\d+)/posted", requireRole("editor"), csrf, page(async (req, res) => {
  const posted = req.body.posted === "1";
  await pool.query(`update field_entries set posted_at = case when $2 then now() else null end,
      posted_by = case when $2 then $3::int else null end where id = $1 and review_status = 'approved'`,
    [req.params.id, posted, req.session.user.id]);
  await audit(req, "update", "field_entries", req.params.id, { posted });
  const back = req.body.back === "social" ? "/admin/social" : `/admin/field/${req.params.id}`;
  res.redirect(`${back}?notice=${encodeURIComponent(posted ? "Marked as posted." : "Moved back to ready to post.")}`);
}));

// Correct the numbers or note. This makes a new version, so a field worker's offline edit
// made from the old version becomes a conflict instead of silently overwriting this.
router.post("/:id(\\d+)/edit", requireRole("editor"), csrf, page(async (req, res) => {
  const values = FIELDS.map((k) => {
    const v = String(req.body[k] ?? "").trim();
    if (k === "note") return v || null;
    return v === "" ? null : Number(v);
  });
  if (values.slice(0, 4).some((v) => v !== null && !(Number.isFinite(v) && v >= 0))) {
    return res.redirect(`/admin/field/${req.params.id}?notice=${encodeURIComponent("Numbers must be zero or more.")}`);
  }
  const before = (await pool.query(`select ${FIELDS.join(", ")} from field_entries where id = $1`, [req.params.id])).rows[0];
  await pool.query(`update field_entries set ${FIELDS.map((k, i) => `${k} = $${i + 2}`).join(", ")},
      version = version + 1, updated_at = now(), updated_by = $${FIELDS.length + 2} where id = $1`,
    [req.params.id, ...values, req.session.user.id]);
  await audit(req, "update", "field_entries", req.params.id, { before, after: Object.fromEntries(FIELDS.map((k, i) => [k, values[i]])) });
  res.redirect(`/admin/field/${req.params.id}?notice=${encodeURIComponent("Saved.")}`);
}));

// Settle a conflict from the admin site: keep the saved version or the field worker's.
router.post("/conflicts/:cid(\\d+)/resolve", requireRole("editor"), csrf, page(async (req, res) => {
  const choice = req.body.choice === "incoming" ? "incoming" : "server";
  const client = await pool.connect();
  let entryId;
  try {
    await client.query("begin");
    const c = (await client.query("select * from field_entry_conflicts where id = $1 and resolved_at is null for update", [req.params.cid])).rows[0];
    if (!c) { await client.query("rollback"); return res.redirect("/admin/field?status=conflicts"); }
    entryId = c.entry_id;
    if (choice === "incoming") {
      const d = c.incoming_data;
      const cols = ["project_id", "business_id", "entry_type", "entry_date", "latitude", "longitude", "gps_accuracy_m", "location_source", ...FIELDS];
      await client.query(`update field_entries set ${cols.map((k, i) => `${k} = $${i + 2}`).join(", ")},
          version = version + 1, review_status = 'pending', updated_at = now(), updated_by = $${cols.length + 2} where id = $1`,
        [c.entry_id, ...cols.map((k) => d[k] ?? null), req.session.user.id]);
    }
    await client.query("update field_entry_conflicts set resolved_at = now(), resolved_by = $2, resolution = $3 where id = $1",
      [c.id, req.session.user.id, choice]);
    await client.query("commit");
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  await audit(req, "resolve", "field_entries", entryId, { conflict: Number(req.params.cid), choice, via: "admin site" });
  res.redirect(`/admin/field/${entryId}?notice=${encodeURIComponent("Conflict settled.")}`);
}));

module.exports = router;
