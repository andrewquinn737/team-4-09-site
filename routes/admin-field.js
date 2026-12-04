// Admin > Field entries: review what field staff record before it reaches the public site.
//   viewer: look   editor/admin: approve, reject, edit numbers, choose between proposed edits
//   admin: see field phones and turn off a lost one
// Only approved entries feed the public Impact page, pillar pages and headline numbers.
const express = require("express");
const { pool } = require("../db");
const { requireLogin, requireRole, csrf } = require("../lib/auth");
const photoStore = require("../lib/photoStore");
const { audit } = require("../lib/dbadmin");
const share = require("../lib/share");
const FE = require("../lib/fieldEntry");

const router = express.Router();
const page = (fn) => (req, res, next) => fn(req, res, next).catch(next);
router.use(requireLogin);

const FIELDS = ["people_served", "employees", "hours_worked", "monthly_revenue", "note"];
const ENTRY = `
  select e.id, e.client_uuid, e.entry_type, to_char(e.entry_date, 'YYYY-MM-DD') as entry_date, e.review_status, e.review_note,
         e.latitude::float8 as latitude, e.longitude::float8 as longitude, e.gps_accuracy_m::float8 as gps_accuracy_m, e.location_source,
         e.people_served, e.employees, e.hours_worked::float8 as hours_worked, e.monthly_revenue::float8 as monthly_revenue, e.note,
         e.project_id, e.business_id, e.version, e.created_at, e.updated_at, e.reviewed_at, e.posted_at, pb.name as posted_by_name,
         coalesce(pr.name, b.name) as subject, case when e.project_id is not null then 'Project' else 'Business' end as subject_kind,
         coalesce(pr.province, b.province) as province, u.name as recorded_by_name, rv.name as reviewed_by_name,
         (select count(*) from field_photos p where p.entry_uuid = e.client_uuid)::int as photos,
         (select count(*) from field_photos p where p.entry_uuid = e.client_uuid and not p.complete)::int as photos_uploading,
         (select count(*) from field_entry_revisions r where r.entry_id = e.id and r.status = 'pending')::int as open_edits,
         ub.name as updated_by_name
  from field_entries e
  left join projects pr on pr.id = e.project_id
  left join businesses b on b.id = e.business_id
  left join users u on u.id = e.recorded_by
  left join users rv on rv.id = e.reviewed_by
  left join users pb on pb.id = e.posted_by
  left join users ub on ub.id = e.updated_by`;

router.get("/", page(async (req, res) => {
  const asked = req.query.status === "conflicts" ? "edits" : req.query.status; // old links
  const status = ["pending", "approved", "rejected", "edits", "all"].includes(asked) ? asked : "all";
  const where = status === "all" ? "" : status === "edits"
    ? "where exists (select 1 from field_entry_revisions r where r.entry_id = e.id and r.status = 'pending')"
    : "where e.review_status = $1";
  const { rows } = await pool.query(`${ENTRY} ${where} order by e.entry_date desc, e.id desc limit 300`, where.includes("$1") ? [status] : []);
  const counts = (await pool.query(`select
      count(*) filter (where review_status = 'pending')::int as pending,
      count(*) filter (where review_status = 'approved')::int as approved,
      count(*) filter (where review_status = 'rejected')::int as rejected,
      (select count(distinct entry_id) from field_entry_revisions where status = 'pending')::int as edits,
      count(*)::int as all
    from field_entries`)).rows[0];
  res.render("admin/field-list", { title: "Field entries", entries: rows, status, counts, notice: req.query.notice || null });
}));

// Field phones (admins): who is signed in where, and turning off a lost phone.
router.get("/devices", requireRole("admin"), page(async (req, res) => {
  const { rows } = await pool.query(`
    select d.id, d.label, d.created_at, d.last_seen_at, d.expires_at, d.revoked_at, u.name, u.email
    from field_devices d join users u on u.id = d.user_id where not d.handoff order by d.revoked_at nulls first, d.last_seen_at desc`);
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

// Show a value the way people read it (project names, entry type names, money).
async function namesFor() {
  const [pr, bz] = await Promise.all([pool.query("select id, name from projects"), pool.query("select id, name from businesses")]);
  return { project_id: new Map(pr.rows.map((r) => [r.id, r.name])), business_id: new Map(bz.rows.map((r) => [r.id, r.name])) };
}
const TYPE_NAMES = { visit: "Project visit", people_served: "People served", business_metrics: "Business metrics", story: "Story" };
function show(names, k, v) {
  if (v === null || v === undefined || v === "") return "—";
  if (names[k]) return names[k].get(Number(v)) || `#${v}`;
  if (k === "entry_type") return TYPE_NAMES[v] || v;
  if (k === "monthly_revenue") return `SBD ${Number(v).toLocaleString("en-US")}`;
  if (k === "location_source") return v === "gps" ? "Phone GPS on site" : v === "project" ? "Project's saved location" : "Business's saved location";
  return String(v);
}

router.get("/:id(\\d+)", page(async (req, res, next) => {
  const e = (await pool.query(`${ENTRY} where e.id = $1`, [req.params.id])).rows[0];
  if (!e) return next();
  const [photos, revisions, current, names] = await Promise.all([
    pool.query(`select p.id, p.client_uuid, p.complete, p.size_bytes, p.shows_children, up.name as uploaded_by_name,
                  coalesce(json_agg(json_build_object('name', c.person_name, 'minor', c.is_minor, 'guardian', c.guardian_name,
                    'guardian_consent', c.guardian_consent, 'at', c.recorded_at) order by c.id) filter (where c.id is not null), '[]') as consents
                from field_photos p left join photo_consents c on c.field_photo_id = p.id left join users up on up.id = p.uploaded_by
                where p.entry_uuid = $1 group by p.id, up.name order by p.id`, [e.client_uuid]),
    pool.query(`select r.*, u.name as submitted_by_name, d.label as device_label, dc.name as decided_by_name
                from field_entry_revisions r left join users u on u.id = r.submitted_by
                left join field_devices d on d.id = r.device_id left join users dc on dc.id = r.decided_by
                where r.entry_id = $1 order by r.id`, [e.id]),
    pool.query(`select ${FE.select("e")} from field_entries e where e.id = $1`, [e.id]),
    namesFor(),
  ]);
  const now = FE.pick(current.rows[0]);
  // Proposed edits waiting for a decision, oldest first. For each: what they changed, and
  // whether the entry has moved on since they started (someone else changed the same field).
  const pending = revisions.rows.filter((r) => r.status === "pending").map((r) => {
    const data = FE.normalize(r.data);
    const base = r.base_data ? FE.normalize(r.base_data) : null;
    const changed = (r.changed && r.changed.length ? r.changed : FE.diff(data, base || now)).filter((k) => FE.FIELDS.includes(k));
    return { ...r, data, changed, stale: r.base_version < e.version,
      clash: base ? changed.filter((k) => !FE.eq(base[k], now[k])) : [] };
  });
  const rows = FE.FIELDS.filter((k) => pending.some((r) => r.changed.includes(k)));
  const fmt = (k, v) => show(names, k, v);
  const history = revisions.rows.slice().reverse().map((r) => ({ ...r, changedLabels: (r.changed || []).map((k) => FE.LABELS[k] || k),
    appliedLabels: r.applied_fields ? r.applied_fields.map((k) => FE.LABELS[k] || k) : null }));
  let draft = null;
  if (e.review_status === "approved") {
    const pub = await share.approvedEntry(e.id);
    const links = share.links(res.locals.siteUrl, e.id);
    draft = { links, captions: share.captions(pub, links), photos: pub.photos };
  }
  const [projectList, businessList, warnings] = await Promise.all([
    pool.query("select id, name, province, status from projects order by name"),
    pool.query("select id, name, province from businesses order by name"),
    unusualNumbers(e).catch(() => []),
  ]);
  res.render("admin/field-entry", { title: "Field entry", e, photos: photos.rows, pending, rows, now, fmt, labels: FE.LABELS, warnings,
    projectList: projectList.rows, businessList: businessList.rows, editOpen: req.query.from === "edit",
    history, draft, notice: req.query.notice || null });
}));

// Numbers worth a second look before approving: far above what this project or business
// has reported before, very large with no history, or a typed placeholder like 9999.
const CHECKS = {
  people_served: { label: "People served", floor: 50, cap: 1000 },
  employees: { label: "Employees", floor: 20, cap: 200 },
  hours_worked: { label: "Hours worked", floor: 200, cap: 2000 },
  monthly_revenue: { label: "Monthly revenue", floor: 5000, cap: 200000 },
};
async function unusualNumbers(e) {
  const keys = Object.keys(CHECKS).filter((k) => e[k] != null && Number(e[k]) > 0);
  if (!keys.length) return [];
  const own = e.project_id ? ["project_id", e.project_id] : ["business_id", e.business_id];
  const { rows: [past] } = await pool.query(`select count(*)::int as n,
      ${keys.map((k) => `max(${k})::float as ${k}_max, percentile_cont(0.5) within group (order by ${k})::float as ${k}_mid`).join(", ")}
    from field_entries where ${own[0]} = $1 and review_status = 'approved' and id <> $2`, [own[1], e.id]);
  const out = [];
  for (const k of keys) {
    const c = CHECKS[k], n = Number(e[k]), max = past[`${k}_max`], mid = past[`${k}_mid`];
    const where = e.project_id ? "this project" : "this business";
    if (/^(\d)\1{3,}(\.0+)?$/.test(String(n))) out.push(`${c.label} is ${n.toLocaleString("en-US")}, which looks like a placeholder. Check with the field worker.`);
    else if (max != null && n > Math.max(c.floor, 3 * max)) out.push(`${c.label} is ${n.toLocaleString("en-US")}: more than 3 times the highest approved for ${where} (${Math.round(max).toLocaleString("en-US")}; usually about ${Math.round(mid).toLocaleString("en-US")}).`);
    else if (max == null && n > c.cap) out.push(`${c.label} is ${n.toLocaleString("en-US")}, which is very high for a first report from ${where}.`);
  }
  return out;
}

// Use values from proposed edits. picks: { field: revisionId }. close: the proposals this
// decision settles; each is marked used (all or some of its values) or not used.
async function decide(req, entryId, { version, picks, close }) {
  let details;
  const client = await pool.connect();
  try {
    await client.query("begin");
    const cur = (await client.query(`select e.version, ${FE.select("e")} from field_entries e where e.id = $1 for update`, [entryId])).rows[0];
    if (!cur) { await client.query("rollback"); return "That entry no longer exists."; }
    if (Number(version) !== cur.version) { await client.query("rollback"); return "Someone changed this entry while you were looking. Check the edits again, then choose."; }
    const open = (await client.query("select * from field_entry_revisions where entry_id = $1 and status = 'pending' and id = any($2::int[]) for update",
      [entryId, close])).rows;
    if (!open.length) { await client.query("rollback"); return "Those edits were already decided."; }
    const byId = new Map(open.map((r) => [r.id, r]));
    const merged = FE.pick(cur);
    const used = new Map();
    for (const [k, rid] of Object.entries(picks)) {
      const r = byId.get(Number(rid));
      if (!r || !FE.FIELDS.includes(k)) continue;
      merged[k] = FE.normalize(r.data)[k];
      used.set(r.id, (used.get(r.id) || []).concat(k));
    }
    const changedNow = FE.diff(merged, FE.pick(cur));
    if (changedNow.length) {
      const { data, error } = FE.clean(merged);
      if (error) { await client.query("rollback"); return `That combination can't be saved: ${error}`; }
      const locError = await FE.fillSiteLocation(client, data);
      if (locError) { await client.query("rollback"); return `That combination can't be saved: ${locError}`; }
      await client.query(`update field_entries set ${FE.FIELDS.map((k, i) => `${k} = $${i + 2}`).join(", ")},
          version = version + 1, updated_at = now(), updated_by = $${FE.FIELDS.length + 2} where id = $1`,
        [entryId, ...FE.FIELDS.map((k) => data[k]), req.session.user.id]);
    }
    for (const r of open) {
      const fields = used.get(r.id) || [];
      const all = fields.length && (r.changed || []).every((k) => fields.includes(k));
      await client.query(`update field_entry_revisions set status = $2, applied_fields = $3, decided_by = $4, decided_at = now() where id = $1`,
        [r.id, fields.length ? "applied" : "dismissed", fields.length && !all ? fields : null, req.session.user.id]);
    }
    await client.query("commit");
    details = { changed: changedNow, used: Object.fromEntries(used), dismissed: open.filter((r) => !used.has(r.id)).map((r) => r.id) };
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  await audit(req, "resolve", "field_entries", entryId, details); // after release: audit needs its own connection
  return null;
}
const back = (res, id, msg, hash = "") => res.redirect(`/admin/field/${id}?notice=${encodeURIComponent(msg)}${hash}`);

// The comparison form: for each field, keep the current value or take one proposal's.
router.post("/:id(\\d+)/edits/decide", requireRole("editor"), csrf, page(async (req, res) => {
  const close = [].concat(req.body.rev || []).map(Number).filter(Boolean);
  const picks = {};
  for (const k of FE.FIELDS) { const v = req.body[`f_${k}`]; if (v && v !== "current") picks[k] = Number(v); }
  const err = await decide(req, req.params.id, { version: req.body.version, picks, close });
  back(res, req.params.id, err || (Object.keys(picks).length ? "Saved your choices. The edits are settled." : "Kept the current version. The proposed edits are marked as not used."), err ? "#edits" : "");
}));

// One proposal: use everything it changed, or set it aside.
router.post("/:id(\\d+)/edits/:rid(\\d+)/:act(apply|dismiss)", requireRole("editor"), csrf, page(async (req, res) => {
  const r = (await pool.query("select changed from field_entry_revisions where id = $1 and entry_id = $2", [req.params.rid, req.params.id])).rows[0];
  if (!r) return back(res, req.params.id, "That edit no longer exists.");
  const picks = req.params.act === "apply" ? Object.fromEntries((r.changed || []).map((k) => [k, Number(req.params.rid)])) : {};
  const err = await decide(req, req.params.id, { version: req.body.version, picks, close: [Number(req.params.rid)] });
  back(res, req.params.id, err || (req.params.act === "apply" ? "Used that edit." : "Set that edit aside."), "#edits");
}));

// Approve or reject. Rejections need a short reason, which the field worker sees.
// Approve several waiting entries at once (Field entries list). Only entries still waiting for
// review with no proposed edits to choose between; anything else is skipped and reported.
router.post("/approve-selected", requireRole("editor"), csrf, page(async (req, res) => {
  const ids = [].concat(req.body.ids || []).map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 300);
  if (!ids.length) return res.redirect(`/admin/field?status=pending&notice=${encodeURIComponent("Tick the entries to approve first.")}`);
  const { rows } = await pool.query(`update field_entries e set review_status = 'approved', review_note = null, reviewed_by = $2, reviewed_at = now()
      where e.id = any($1) and e.review_status = 'pending'
        and not exists (select 1 from field_entry_revisions r where r.entry_id = e.id and r.status = 'pending')
      returning e.id`, [ids, req.session.user.id]);
  for (const r of rows) await audit(req, "approve", "field_entries", r.id, { bulk: true });
  if (rows.length) require("./public").refresh();
  const skipped = ids.length - rows.length;
  const msg = `Approved ${rows.length} entr${rows.length === 1 ? "y" : "ies"}. They're on the public site now.`
    + (skipped ? ` ${skipped} skipped: already reviewed, or with proposed edits to choose between first.` : "");
  res.redirect(`/admin/field?status=pending&notice=${encodeURIComponent(msg)}`);
}));

router.post("/:id(\\d+)/review", requireRole("editor"), csrf, page(async (req, res) => {
  const decision = req.body.decision === "approve" ? "approved" : req.body.decision === "reject" ? "rejected" : null;
  const note = String(req.body.review_note || "").trim().slice(0, 500) || null;
  if (!decision) return res.redirect(`/admin/field/${req.params.id}`);
  if (decision === "rejected" && !note) return res.redirect(`/admin/field/${req.params.id}?notice=${encodeURIComponent("Add a short reason when rejecting, so the field worker knows what to fix.")}`);
  const open = (await pool.query("select count(*)::int as n from field_entry_revisions where entry_id = $1 and status = 'pending'", [req.params.id])).rows[0].n;
  if (open && decision === "approved") return res.redirect(`/admin/field/${req.params.id}?notice=${encodeURIComponent("Choose between the proposed edits first, then approve.")}#edits`);
  await pool.query(`update field_entries set review_status = $2, review_note = $3, reviewed_by = $4, reviewed_at = now() where id = $1`,
    [req.params.id, decision, decision === "rejected" ? note : null, req.session.user.id]);
  let closed = 0;
  if (decision === "rejected" && open) {
    // A rejected entry has nothing left to choose between: set its proposed edits aside too,
    // so they stop showing as waiting.
    closed = (await pool.query(`update field_entry_revisions set status = 'dismissed', decided_by = $2, decided_at = now(),
        decision_note = 'Entry rejected' where entry_id = $1 and status = 'pending'`, [req.params.id, req.session.user.id])).rowCount;
  }
  await audit(req, decision === "approved" ? "approve" : "reject", "field_entries", req.params.id, closed ? { note, edits_set_aside: closed } : { note });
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
// Edit any part of an entry: what it's about, type, date, place, numbers and note. This makes
// a new version (recorded in the edit history), so a field worker's offline edit made from
// the old version arrives as a proposed edit instead of silently overwriting this.
router.post("/:id(\\d+)/edit", requireRole("editor"), csrf, page(async (req, res) => {
  const back = (msg) => res.redirect(`/admin/field/${req.params.id}?from=edit&notice=${encodeURIComponent(msg)}#edit`);
  const row = (await pool.query(`select e.version, ${FE.select("e")} from field_entries e where e.id = $1`, [req.params.id])).rows[0];
  if (!row) return res.redirect("/admin/field");
  if (req.body.version && Number(req.body.version) !== row.version) return back("Someone changed this entry while you were editing. Check it, then edit again.");
  const was = FE.pick(row);
  const b = req.body;
  const what = String(b.what || "");
  const input = {
    ...was,
    project_id: what.startsWith("p") ? what.slice(1) : null,
    business_id: what.startsWith("b") ? what.slice(1) : null,
    entry_type: b.entry_type, entry_date: b.entry_date,
    people_served: b.people_served, employees: b.employees, hours_worked: b.hours_worked, monthly_revenue: b.monthly_revenue,
    note: b.note,
  };
  if (b.location === "site") {
    input.location_source = "site";
  } else {
    input.location_source = "gps";
    input.latitude = b.latitude; input.longitude = b.longitude;
    const moved = !FE.eq(FE.normalize({ latitude: b.latitude }).latitude, was.latitude) || !FE.eq(FE.normalize({ longitude: b.longitude }).longitude, was.longitude);
    input.gps_accuracy_m = !moved && was.location_source === "gps" ? was.gps_accuracy_m : null;
  }
  const { data, error } = FE.clean(input);
  if (error) return back(error);
  const locError = await FE.fillSiteLocation(pool, data);
  if (locError) return back(locError);
  if (data.entry_type === "business_metrics" && data.business_id === null) return back("Business numbers can only be recorded for a business.");
  if (data.entry_type === "people_served" && data.project_id === null) return back("People served is recorded for projects, not businesses.");
  const changed = FE.diff(data, was);
  if (!changed.length) return back("Nothing changed.");
  await pool.query(`update field_entries set ${FE.FIELDS.map((k, i) => `${k} = $${i + 2}`).join(", ")},
      version = version + 1, updated_at = now(), updated_by = $${FE.FIELDS.length + 2} where id = $1`,
    [req.params.id, ...FE.FIELDS.map((k) => data[k]), req.session.user.id]);
  await pool.query(`insert into field_entry_revisions (entry_id, kind, base_version, base_data, data, changed, submitted_by, edited_at, status, decided_by, decided_at)
                    values ($1, 'admin_edit', $2, $3, $4, $5, $6, now(), 'applied', $6, now())`,
    [req.params.id, row.version, JSON.stringify(was), JSON.stringify(data), changed, req.session.user.id]);
  await audit(req, "update", "field_entries", req.params.id, { changed, before: Object.fromEntries(changed.map((k) => [k, was[k]])), after: Object.fromEntries(changed.map((k) => [k, data[k]])) });
  res.redirect(`/admin/field/${req.params.id}?notice=${encodeURIComponent("Saved. " + changed.map((k) => FE.LABELS[k]).join(", ") + " changed.")}`);
}));

module.exports = router;
