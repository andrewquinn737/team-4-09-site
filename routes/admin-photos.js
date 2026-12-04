// Admin > Photos: every photo the public site can use, with its consent record.
// Upload new photos (with the consent questions), record a guardian's consent, withdraw a
// photo (it disappears from every page and link preview within a minute), and see where
// each photo is used.
//   viewer: look   editor/admin: upload, edit, withdraw   admin: delete an unused upload
const express = require("express");
const { pool } = require("../db");
const { requireRole, csrf } = require("../lib/auth");
const { audit } = require("../lib/dbadmin");
const photos = require("../lib/photos");
const versions = require("../lib/versions");
const files = require("../lib/files");

const router = express.Router();
const page = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const EDITABLE = ["alt_text", "caption", "pillar_id", "placement", "sort_order", "shows_children", "guardian_consent",
  "consent_given_by", "consent_recorded_on", "consent_note", "status", "shows_people"];

// Where a photo appears: stories, built pages (banner or blocks), built-in page placements.
async function usage(file) {
  const [stories, pages] = await Promise.all([
    pool.query("select id, title, status from updates where photo = $1 order by published_on desc", [file]),
    pool.query("select id, title, status from pages where hero_photo = $1 or blocks::text like $2 order by title", [file, `%"${file}"%`]),
  ]);
  return { stories: stories.rows, pages: pages.rows };
}

router.get("/", page(async (req, res) => {
  const show = ["all", "consent", "withdrawn", "uploaded"].includes(req.query.show) ? req.query.show : "all";
  const where = {
    all: "", consent: "where p.shows_children and not p.guardian_consent", withdrawn: "where p.status = 'withdrawn'",
    uploaded: "where p.uploaded_by is not null",
  }[show];
  const [list, counts, pillars] = await Promise.all([
    pool.query(`select p.*, pi.name as pillar_name, u.name as uploaded_by_name from photos p
      left join pillars pi on pi.id = p.pillar_id left join users u on u.id = p.uploaded_by ${where}
      order by (p.shows_children and not p.guardian_consent) desc, p.status, p.created_at desc, p.file`),
    pool.query(`select count(*)::int as all, count(*) filter (where shows_children and not guardian_consent)::int as consent,
      count(*) filter (where status = 'withdrawn')::int as withdrawn, count(*) filter (where uploaded_by is not null)::int as uploaded from photos`),
    pool.query("select id, name from pillars order by sort_order"),
  ]);
  res.render("admin/photos", {
    title: "Photos", photos: list.rows, counts: counts.rows[0], show, pillars: pillars.rows, PLACEMENTS: photos.PLACEMENTS,
    showable: photos.showable, notice: req.query.notice || null, error: null, upload: null,
  });
}));

// Upload a new photo from the library page.
router.post("/new", requireRole("editor"), csrf, page(async (req, res) => {
  const np = photos.read(req.body);
  const placement = photos.PLACEMENTS[req.body.placement] ? req.body.placement : "gallery";
  const pillarId = /^\d+$/.test(req.body.pillar_id || "") ? Number(req.body.pillar_id) : null;
  if (np.error || !np.values) {
    const msg = np.error || "Choose a photo file first.";
    return res.redirect(`/admin/photos?notice=${encodeURIComponent(msg)}`);
  }
  const id = await photos.create(np.values, { placement, pillarId, userId: req.session.user.id });
  await audit(req, "create", "photos", id, { file: np.values.file, shows_children: np.values.shows_children, guardian_consent: np.values.guardian_consent });
  require("./public").refresh();
  const hidden = np.values.shows_children && !np.values.guardian_consent;
  res.redirect(`/admin/photos/${id}?notice=${encodeURIComponent(hidden ? "Saved. It shows children without recorded consent, so it stays hidden from the public until consent is recorded below." : "Saved. It can now be chosen for stories and pages.")}`);
}));

router.get("/:id(\\d+)", page(async (req, res, next) => {
  const p = (await pool.query(`select p.*, to_char(p.consent_recorded_on, 'YYYY-MM-DD') as consent_recorded_on, u.name as uploaded_by_name
    from photos p left join users u on u.id = p.uploaded_by where p.id = $1`, [req.params.id])).rows[0];
  if (!p) return next();
  const [pillars, used, history] = await Promise.all([
    pool.query("select id, name from pillars order by sort_order"), usage(p.file), versions.list("record:photos", p.id, 10),
  ]);
  res.render("admin/photo-form", { title: "Photo", p, pillars: pillars.rows, used, history, PLACEMENTS: photos.PLACEMENTS,
    showable: photos.showable(p), errors: {}, notice: req.query.notice || null });
}));

router.post("/:id(\\d+)", requireRole("editor"), csrf, page(async (req, res, next) => {
  const before = (await pool.query("select * from photos where id = $1", [req.params.id])).rows[0];
  if (!before) return next();
  const b = req.body, s = (k, max) => String(b[k] || "").trim().slice(0, max);
  const v = {
    alt_text: s("alt_text", 300), caption: s("caption", 300) || null,
    pillar_id: /^\d+$/.test(b.pillar_id || "") ? Number(b.pillar_id) : null,
    placement: photos.PLACEMENTS[b.placement] ? b.placement : before.placement,
    sort_order: Number.isInteger(Number(b.sort_order)) ? Math.max(-999, Math.min(999, Number(b.sort_order))) : 0,
    shows_children: b.shows_children === "yes", guardian_consent: b.shows_children === "yes" && b.guardian_consent === "on",
    shows_people: b.shows_children !== "none",
    consent_given_by: s("consent_given_by", 200) || null,
    consent_recorded_on: /^\d{4}-\d{2}-\d{2}$/.test(b.consent_recorded_on || "") ? b.consent_recorded_on : null,
    consent_note: s("consent_note", 500) || null,
    status: b.status === "withdrawn" ? "withdrawn" : "published",
  };
  const errors = {};
  if (!v.alt_text) errors.alt_text = "Describe the photo in a few words.";
  if (v.guardian_consent && !v.consent_given_by) errors.consent_given_by = "Write who gave the guardian consent (name and relationship).";
  // Every published photo of people who can be recognized needs a consent name, adults too.
  else if (v.status === "published" && v.shows_people && !v.shows_children && !v.consent_given_by) errors.consent_given_by = "Write who agreed to the photo being published (the people in it, or who asked them).";
  if (v.consent_given_by && !v.consent_recorded_on) v.consent_recorded_on = new Date().toISOString().slice(0, 10);
  if (v.guardian_consent && !v.consent_recorded_on) v.consent_recorded_on = new Date().toISOString().slice(0, 10);
  if (Object.keys(errors).length) {
    const [pillars, used] = await Promise.all([pool.query("select id, name from pillars order by sort_order"), usage(before.file)]);
    return res.status(400).render("admin/photo-form", { title: "Photo", p: { ...before, ...v }, pillars: pillars.rows, used, history: [],
      PLACEMENTS: photos.PLACEMENTS, showable: photos.showable({ ...before, ...v }), errors, notice: null });
  }
  const old = {}; EDITABLE.forEach((k) => { old[k] = before[k]; });
  await versions.save("record:photos", before.id, old, req.session.user.id);
  await pool.query(`update photos set alt_text = $2, caption = $3, pillar_id = $4, placement = $5, sort_order = $6, shows_children = $7,
      guardian_consent = $8, consent_given_by = $9, consent_recorded_on = $10, consent_note = $11, status = $12, shows_people = $13 where id = $1`,
    [before.id, v.alt_text, v.caption, v.pillar_id, v.placement, v.sort_order, v.shows_children, v.guardian_consent,
     v.consent_given_by, v.consent_recorded_on, v.consent_note, v.status, v.shows_people]);
  const changes = {};
  EDITABLE.forEach((k) => { const a = before[k] instanceof Date ? before[k].toISOString().slice(0, 10) : before[k]; if (String(a ?? "") !== String(v[k] ?? "")) changes[k] = { from: a, to: v[k] }; });
  await audit(req, "update", "photos", before.id, { name: before.file, changes });
  require("./public").refresh();
  const now = photos.showable(v);
  res.redirect(`/admin/photos/${before.id}?notice=${encodeURIComponent(now ? "Saved. The photo can be shown on the website." : "Saved. The photo is hidden from the public site (within a minute, including link previews).")}`);
}));

// Delete: only photos uploaded in the admin and not used anywhere.
router.post("/:id(\\d+)/delete", requireRole("admin"), csrf, page(async (req, res, next) => {
  const p = (await pool.query("select * from photos where id = $1", [req.params.id])).rows[0];
  if (!p) return next();
  const used = await usage(p.file);
  if (!p.uploaded_by && !(await pool.query("select 1 from site_files where name = $1", [p.file])).rowCount) {
    return res.redirect(`/admin/photos/${p.id}?notice=${encodeURIComponent("This photo came with the website, so it can't be deleted here. Withdraw it instead.")}`);
  }
  if (used.stories.length || used.pages.length) {
    return res.redirect(`/admin/photos/${p.id}?notice=${encodeURIComponent("It's still used (see below). Choose another photo there first, or withdraw it instead.")}`);
  }
  await pool.query("delete from photos where id = $1", [p.id]);
  await files.remove(p.file);
  await audit(req, "delete", "photos", p.id, { name: p.file });
  require("./public").refresh();
  res.redirect(`/admin/photos?notice=${encodeURIComponent("Deleted the photo.")}`);
}));

module.exports = router;
