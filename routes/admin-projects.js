// Admin > Projects: SRCA's projects and businesses, with a map to set where each one is.
//   viewer: look   editor/admin: add, edit   admin: delete (only when nothing points at it)
// The public Impact map, pillar pages and the field app's project list all read from here.
const express = require("express");
const { pool } = require("../db");
const { requireRole, csrf } = require("../lib/auth");
const { audit } = require("../lib/dbadmin");

const router = express.Router();
const page = (fn) => (req, res, next) => fn(req, res, next).catch(next);
const STATUSES = ["planned", "active", "completed"];
const slugify = (s) => String(s || "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "")
  .replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);

router.get("/", page(async (req, res) => {
  const [projects, businesses] = await Promise.all([
    pool.query(`select pr.id, pr.name, pr.province, pr.status, pr.is_sample, pr.latitude is not null as mapped, p.name as pillar, p.theme,
                  (select count(*) from field_entries e where e.project_id = pr.id)::int as entries,
                  (select count(*) from field_entries e where e.project_id = pr.id and e.review_status = 'approved')::int as approved
                from projects pr join pillars p on p.id = pr.pillar_id order by p.sort_order, pr.status = 'completed', pr.name`),
    pool.query(`select b.id, b.name, b.province, b.people_employed, b.is_sample, b.latitude is not null as mapped,
                  (select count(*) from field_entries e where e.business_id = b.id)::int as entries
                from businesses b order by b.name`),
  ]);
  res.render("admin/projects", { title: "Projects", projects: projects.rows, businesses: businesses.rows, notice: req.query.notice || null });
}));

// ---- One project or business ----------------------------------------------------------------
const KINDS = {
  project: {
    table: "projects", label: "project",
    load: (id) => pool.query("select *, latitude::float8 as lat, longitude::float8 as lng, to_char(started_on, 'YYYY-MM-DD') as started from projects where id = $1", [id]),
    entries: "project_id",
  },
  business: {
    table: "businesses", label: "business",
    load: (id) => pool.query("select *, latitude::float8 as lat, longitude::float8 as lng, to_char(started_on, 'YYYY-MM-DD') as started from businesses where id = $1", [id]),
    entries: "business_id",
  },
};

async function renderForm(res, kind, item, { errors = {}, status = 200 } = {}) {
  const [pillars, entries] = await Promise.all([
    pool.query("select id, name from pillars order by sort_order"),
    item.id ? pool.query(`select e.id, to_char(e.entry_date, 'YYYY-MM-DD') as entry_date, e.entry_type, e.review_status, e.people_served,
                            e.employees, e.monthly_revenue::float8 as monthly_revenue, e.note, u.name as recorded_by
                          from field_entries e left join users u on u.id = e.recorded_by
                          where e.${KINDS[kind].entries} = $1 order by e.entry_date desc, e.id desc limit 50`, [item.id]) : { rows: [] },
  ]);
  res.status(status).render("admin/project-form", { title: item.id ? item.name : `New ${KINDS[kind].label}`, kind, item, errors,
    pillars: pillars.rows, entries: entries.rows, STATUSES, notice: res.req.query.notice || null });
}

function readForm(kind, b) {
  const errors = {};
  const num = (v) => (String(v ?? "").trim() === "" ? null : Number(v));
  const item = {
    name: String(b.name || "").trim().slice(0, 120),
    slug: slugify(b.slug || b.name),
    province: String(b.province || "").trim().slice(0, 80),
    started_on: /^\d{4}-\d{2}-\d{2}$/.test(b.started_on || "") ? b.started_on : null,
    lat: num(b.latitude), lng: num(b.longitude),
  };
  if (!item.name) errors.name = "Give it a name.";
  if (!item.slug) errors.slug = "The web address needs letters or numbers.";
  if (!item.province) errors.province = "Which province is it in?";
  if ((item.lat === null) !== (item.lng === null)) errors.location = "Set both latitude and longitude, or neither.";
  else if (item.lat !== null && !(item.lat >= -90 && item.lat <= 90 && item.lng >= -180 && item.lng <= 180)) errors.location = "That location isn't on the map.";
  if (kind === "project") {
    item.pillar_id = Number(b.pillar_id) || null;
    item.status = STATUSES.includes(b.status) ? b.status : "active";
    item.summary = String(b.summary || "").trim().slice(0, 2000);
    if (!item.pillar_id) errors.pillar_id = "Choose a pillar.";
    if (!item.summary) errors.summary = "Write a short summary; it shows on the public site.";
  } else {
    item.what_it_does = String(b.what_it_does || "").trim().slice(0, 2000);
    item.people_employed = Math.max(0, Math.round(num(b.people_employed) || 0));
    item.sustainability_pct = Math.min(100, Math.max(0, Math.round(num(b.sustainability_pct) || 0)));
    if (!item.what_it_does) errors.what_it_does = "Say what the business does.";
  }
  return { item, errors };
}

function columns(kind, item) {
  const common = { slug: item.slug, name: item.name, province: item.province, started_on: item.started_on, latitude: item.lat, longitude: item.lng };
  return kind === "project"
    ? { ...common, pillar_id: item.pillar_id, status: item.status, summary: item.summary }
    : { ...common, what_it_does: item.what_it_does, people_employed: item.people_employed, sustainability_pct: item.sustainability_pct };
}

for (const kind of Object.keys(KINDS)) {
  const K = KINDS[kind];
  const base = kind === "project" ? "/admin/projects" : "/admin/projects/business";

  router.get(`/${kind === "project" ? "" : "business/"}new`, requireRole("editor"), page(async (req, res) => {
    renderForm(res, kind, kind === "project" ? { status: "active" } : { people_employed: 0, sustainability_pct: 0 });
  }));

  router.post(`/${kind === "project" ? "" : "business/"}new`, requireRole("editor"), csrf, page(async (req, res) => {
    const { item, errors } = readForm(kind, req.body);
    if (Object.keys(errors).length) return renderForm(res, kind, item, { errors, status: 400 });
    const cols = columns(kind, item);
    const keys = Object.keys(cols);
    try {
      const { rows } = await pool.query(`insert into ${K.table} (${keys.join(", ")}) values (${keys.map((_, i) => `$${i + 1}`).join(", ")}) returning id`, keys.map((k) => cols[k]));
      await audit(req, "create", K.table, rows[0].id, cols);
      res.redirect(`${base}/${rows[0].id}?notice=${encodeURIComponent("Added.")}`);
    } catch (err) {
      if (err.code !== "23505") throw err;
      renderForm(res, kind, item, { errors: { slug: "Another one already uses this web address. Change it a little." }, status: 400 });
    }
  }));

  router.get(`/${kind === "project" ? "" : "business/"}:id(\\d+)`, page(async (req, res, next) => {
    const item = (await K.load(req.params.id)).rows[0];
    if (!item) return next();
    renderForm(res, kind, item);
  }));

  router.post(`/${kind === "project" ? "" : "business/"}:id(\\d+)`, requireRole("editor"), csrf, page(async (req, res, next) => {
    const before = (await K.load(req.params.id)).rows[0];
    if (!before) return next();
    const { item, errors } = readForm(kind, req.body);
    item.id = before.id;
    if (Object.keys(errors).length) return renderForm(res, kind, item, { errors, status: 400 });
    const cols = columns(kind, item);
    const keys = Object.keys(cols);
    try {
      await pool.query(`update ${K.table} set ${keys.map((k, i) => `${k} = $${i + 2}`).join(", ")} where id = $1`, [before.id, ...keys.map((k) => cols[k])]);
    } catch (err) {
      if (err.code !== "23505") throw err;
      return renderForm(res, kind, item, { errors: { slug: "Another one already uses this web address. Change it a little." }, status: 400 });
    }
    const changed = keys.filter((k) => String(before[k] ?? "") !== String(cols[k] ?? "") && !(k === "started_on" && before.started === cols[k])
      && !(k === "latitude" && Number(before.lat) === cols[k]) && !(k === "longitude" && Number(before.lng) === cols[k]));
    await audit(req, "update", K.table, before.id, { changed });
    res.redirect(`${base}/${before.id}?notice=${encodeURIComponent(changed.length ? "Saved." : "Nothing changed.")}`);
  }));

  router.post(`/${kind === "project" ? "" : "business/"}:id(\\d+)/delete`, requireRole("admin"), csrf, page(async (req, res, next) => {
    const item = (await K.load(req.params.id)).rows[0];
    if (!item) return next();
    const used = Number((await pool.query(`select count(*) from field_entries where ${K.entries} = $1`, [item.id])).rows[0].count);
    if (used) return res.redirect(`${base}/${item.id}?notice=${encodeURIComponent(`It has ${used} field entr${used === 1 ? "y" : "ies"}, so it can't be deleted. Mark it completed instead.`)}`);
    try {
      await pool.query(`delete from ${K.table} where id = $1`, [item.id]);
    } catch (err) {
      if (err.code !== "23503") throw err;
      return res.redirect(`${base}/${item.id}?notice=${encodeURIComponent("Other records still point at it, so it can't be deleted. Mark it completed instead.")}`);
    }
    await audit(req, "delete", K.table, item.id, { name: item.name });
    res.redirect(`/admin/projects?notice=${encodeURIComponent(`Deleted ${item.name}.`)}`);
  }));
}

module.exports = router;
