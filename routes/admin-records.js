// Friendly editors for the website's small lists: board & team, partners, gift options,
// fundraising goals and documents. Each list is described once in TABLES below (labels,
// field types, limits), and one list page plus one form page handle them all, so staff
// never have to use the raw Database screens for everyday changes.
//   viewer: look   editor/admin: add and edit   admin: delete
// Every save keeps the previous version (lib/versions.js) and goes in the activity log.
const express = require("express");
const { pool } = require("../db");
const { requireRole, csrf } = require("../lib/auth");
const { audit } = require("../lib/dbadmin");
const versions = require("../lib/versions");

const router = express.Router();
const page = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const pillarOptions = async () => Object.fromEntries((await pool.query("select id, name from pillars order by sort_order")).rows.map((r) => [r.id, r.name]));
const projectOptions = async () => Object.fromEntries((await pool.query("select id, name from projects order by name")).rows.map((r) => [r.id, r.name]));

const TABLES = {
  people: {
    title: "Board & team", one: "person", icon: "people", publicUrl: "/about", order: "group_name, sort_order, name",
    intro: "The people listed on the About page. Contact people's email addresses are shown on the site.",
    list: ["name", "title", "group_name"],
    fields: [
      { key: "name", label: "Name", required: true, max: 120 },
      { key: "title", label: "Role or title", required: true, max: 120 },
      { key: "group_name", label: "Shown under", type: "select", options: { board: "Board", leadership: "Leadership team", contact: "Contact people" }, default: "board" },
      { key: "bio", label: "Short bio", type: "textarea", max: 1200, hint: "Two or three sentences." },
      { key: "email", label: "Email", type: "email", max: 200, hint: "Optional. Only shown for contact people." },
      { key: "sort_order", label: "Order", type: "number", min: -999, max: 999, default: 0, hint: "Lower numbers show first." },
    ],
  },
  partners: {
    title: "Partners", one: "partner", icon: "users", publicUrl: "/about", order: "name",
    intro: "Organisations SRCA works with, listed on the About page.",
    list: ["name", "kind", "since_year"],
    fields: [
      { key: "name", label: "Name", required: true, max: 160 },
      { key: "kind", label: "Type", type: "select", options: { university: "University", ngo: "Non-profit / NGO", business: "Business", government: "Government", funder: "Funder" }, default: "ngo" },
      { key: "website", label: "Website", type: "url", max: 300, hint: "Optional. Starts with https://" },
      { key: "since_year", label: "Partner since (year)", type: "number", min: 1950, max: 2100 },
    ],
  },
  giving_levels: {
    title: "Gift options", one: "gift option", icon: "heart-handshake", publicUrl: "/give/donate", order: "sort_order, amount",
    intro: "The amounts offered on the Give page, each with what it helps pay for. Switch one off instead of deleting it if gifts were made with it.",
    list: ["amount", "title", "active"],
    fields: [
      { key: "amount", label: "Amount (US dollars)", type: "number", required: true, min: 1, max: 1000000 },
      { key: "title", label: "Name", required: true, max: 80, hint: "e.g. Buy school supplies" },
      { key: "description", label: "What it helps with", type: "textarea", required: true, max: 400 },
      { key: "pillar_id", label: "Pillar", type: "select", options: pillarOptions, empty: "None" },
      { key: "sort_order", label: "Order", type: "number", min: -999, max: 999, default: 0 },
      { key: "active", label: "Offer this on the Give page", type: "boolean", default: true },
    ],
  },
  campaigns: {
    title: "Fundraising goals", one: "goal", icon: "target", publicUrl: "/get-involved", order: "active desc, updated_at desc",
    intro: "The goal bar on Get Involved. Only one goal shows: the most recently changed one that's switched on and hasn't ended. Raised and Donors are counted from real paid gifts, so they can't be typed in.",
    list: ["title", "goal_amount", "raised_amount", "donor_count", "active"],
    readOnly: [
      { key: "raised_amount", label: "Raised so far", fmt: (v) => "$" + Number(v || 0).toLocaleString("en-US") },
      { key: "donor_count", label: "Donors", fmt: (v) => String(v || 0) },
    ],
    fields: [
      { key: "title", label: "Goal name", required: true, max: 120 },
      { key: "summary", label: "Short description", type: "textarea", max: 500 },
      { key: "goal_amount", label: "Target (US dollars)", type: "number", required: true, min: 1, max: 100000000 },
      { key: "project_id", label: "Project it pays for", type: "select", options: projectOptions, empty: "None" },
      { key: "ends_on", label: "Ends on", type: "date", hint: "Optional. The goal stops showing after this day." },
      { key: "milestones", label: "Steps along the way", type: "textarea", max: 2000,
        hint: "Optional. One per line: an amount, a bar, then what it pays for, e.g. \"1500 | First 3 water tanks\". The Give page shows them on the progress bar and tells donors which step their gift helps reach.",
        check: (v, body) => require("../lib/goalSteps").check(v, Number(body.goal_amount) || 0) },
      { key: "active", label: "Show this goal on the website", type: "boolean", default: false },
    ],
  },
  documents: {
    title: "Documents", one: "document", icon: "file", publicUrl: "/accountability", order: "sort_order, year desc nulls last, title",
    intro: "Reports and policies on the Accountability page. Upload a PDF or paste a link to one.",
    list: ["title", "category", "year"],
    fields: [
      { key: "title", label: "Title", required: true, max: 160 },
      { key: "category", label: "Type", type: "select", options: { annual_report: "Annual report", governance: "Governance / policy", financial: "Financial" }, default: "annual_report" },
      { key: "year", label: "Year", type: "number", min: 1990, max: 2100 },
      { key: "url", label: "The document", type: "document", required: true, max: 500 },
      { key: "sort_order", label: "Order", type: "number", min: -999, max: 999, default: 0 },
    ],
  },
};

function load(req, res, next) {
  const t = TABLES[req.params.table];
  if (!t) return next("route");
  req.t = { ...t, name: req.params.table };
  res.locals.recordTables = TABLES;
  next();
}

async function withOptions(t) {
  const fields = [];
  for (const f of t.fields) fields.push(typeof f.options === "function" ? { ...f, options: await f.options() } : f);
  return fields;
}

function display(f, v) {
  if (v === null || v === undefined || v === "") return "—";
  if (f && f.type === "boolean") return v ? "Yes" : "No";
  if (f && f.options && typeof f.options === "object") return f.options[v] || v;
  if (f && f.fmt) return f.fmt(v);
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === "number" && /amount/.test(f && f.key || "")) return "$" + v.toLocaleString("en-US");
  return String(v);
}

// Check the form against the field list. Returns { values, errors }.
function read(fields, body) {
  const values = {}, errors = {};
  for (const f of fields) {
    const raw = String(body[f.key] ?? "").trim();
    let v = raw;
    if (f.type === "boolean") v = body[f.key] === "on";
    else if (f.type === "number") {
      if (raw === "") v = f.default !== undefined ? f.default : null;
      else if (!/^-?\d+$/.test(raw) || Number(raw) < f.min || Number(raw) > f.max) { errors[f.key] = `Enter a whole number from ${f.min.toLocaleString("en-US")} to ${f.max.toLocaleString("en-US")}.`; continue; }
      else v = Number(raw);
    } else if (f.type === "select") {
      if (raw === "" && f.empty) v = null;
      else if (!Object.prototype.hasOwnProperty.call(f.options, raw)) { errors[f.key] = "Choose one from the list."; continue; }
      else v = /^\d+$/.test(raw) && f.empty ? Number(raw) : raw;
    } else if (f.type === "date") {
      if (raw && !/^\d{4}-\d{2}-\d{2}$/.test(raw)) { errors[f.key] = "Choose a date."; continue; }
      v = raw || null;
    } else if (f.type === "email") {
      if (raw && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw)) { errors[f.key] = "That doesn't look like an email address."; continue; }
      v = raw || null;
    } else if (f.type === "url") {
      if (raw && !/^https?:\/\/[^\s]+$/i.test(raw)) { errors[f.key] = "Paste the full address, starting with https://"; continue; }
      v = raw || null;
    } else if (f.type === "document") {
      const up = String(body[f.key + "_upload"] || "");
      if (/^[a-z0-9][a-z0-9._-]+\.pdf$/.test(up)) v = `/files/${up}`;
      else if (raw && !/^(https?:\/\/[^\s]+|\/(files|docs|img)\/[^\s]+)$/i.test(raw)) { errors[f.key] = "Upload a PDF, or paste a link starting with https://"; continue; }
      else v = raw || null;
    } else {
      v = raw.replace(/\r\n?/g, "\n").slice(0, f.max || 500) || null;
    }
    // A field's own check, given the whole form (e.g. goal steps must be within the target).
    if (f.check && v != null) { const msg = f.check(v, body); if (msg) { errors[f.key] = msg; continue; } }
    if (f.required && (v === null || v === "")) { errors[f.key] = `${f.label} is needed.`; continue; }
    values[f.key] = v;
  }
  return { values, errors };
}

router.get("/", (req, res) => res.redirect("/admin/content"));

router.get("/:table", load, page(async (req, res) => {
  const t = req.t;
  const fields = await withOptions(t);
  const { rows } = await pool.query(`select * from ${t.name} order by ${t.order}`); // table/order come from TABLES, never the request
  const cols = t.list.map((k) => fields.find((f) => f.key === k) || (t.readOnly || []).find((f) => f.key === k) || { key: k, label: k });
  res.render("admin/records", { title: t.title, tbl: t, rows, cols, display, notice: req.query.notice || null });
}));

async function renderForm(res, t, row, { errors = {}, status = 200, notice = null } = {}) {
  const fields = await withOptions(t);
  const history = row.id ? await versions.list(`record:${t.name}`, row.id, 10) : [];
  res.status(status).render("admin/record-form", { title: (row.id ? "Edit " : "Add ") + t.one, tbl: t, row, fields, errors, history, display, notice });
}

router.get("/:table/new", load, requireRole("editor"), page(async (req, res) => {
  const row = {};
  req.t.fields.forEach((f) => { if (f.default !== undefined) row[f.key] = f.default; });
  await renderForm(res, req.t, row);
}));

router.get("/:table/:id(\\d+)", load, page(async (req, res, next) => {
  const row = (await pool.query(`select * from ${req.t.name} where id = $1`, [req.params.id])).rows[0];
  if (!row) return next();
  await renderForm(res, req.t, row, { notice: req.query.notice || null });
}));

async function save(req, res, id) {
  const t = req.t;
  const fields = await withOptions(t);
  const before = id ? (await pool.query(`select * from ${t.name} where id = $1`, [id])).rows[0] : null;
  if (id && !before) return res.redirect(`/admin/records/${t.name}`);
  const { values, errors } = read(fields, req.body);
  if (Object.keys(errors).length) return renderForm(res, t, { ...(before || {}), ...values, id }, { errors, status: 400 });
  const keys = Object.keys(values);
  let rowId = id;
  try {
    if (before) {
      const old = {}; keys.forEach((k) => { old[k] = before[k]; });
      await versions.save(`record:${t.name}`, id, old, req.session.user.id);
      await pool.query(`update ${t.name} set ${keys.map((k, i) => `${k} = $${i + 2}`).join(", ")} where id = $1`, [id, ...keys.map((k) => values[k])]);
    } else {
      rowId = (await pool.query(`insert into ${t.name} (${keys.join(", ")}) values (${keys.map((k, i) => `$${i + 1}`).join(", ")}) returning id`,
        keys.map((k) => values[k]))).rows[0].id;
    }
  } catch (err) {
    const msg = err.code === "23505" ? "Another one already has that name." : err.code === "23514" ? "One of the values isn't allowed. Check the numbers." : null;
    if (!msg) throw err;
    return renderForm(res, t, { ...(before || {}), ...values, id }, { errors: { _: msg }, status: 400 });
  }
  const changes = {};
  if (before) keys.forEach((k) => { const a = before[k] instanceof Date ? before[k].toISOString().slice(0, 10) : before[k]; if (String(a ?? "") !== String(values[k] ?? "")) changes[k] = { from: a, to: values[k] }; });
  await audit(req, before ? "update" : "create", t.name, rowId, before ? { name: values.title || values.name, changes } : { name: values.title || values.name, values });
  require("./public").refresh();
  res.redirect(`/admin/records/${t.name}?notice=${encodeURIComponent(`Saved ${t.one} "${values.title || values.name}".`)}`);
}

router.post("/:table/new", load, requireRole("editor"), csrf, page((req, res) => save(req, res, null)));
router.post("/:table/:id(\\d+)", load, requireRole("editor"), csrf, page((req, res) => save(req, res, Number(req.params.id))));

router.post("/:table/:id(\\d+)/restore/:vid(\\d+)", load, requireRole("editor"), csrf, page(async (req, res, next) => {
  const t = req.t;
  const [row, v] = await Promise.all([
    pool.query(`select * from ${t.name} where id = $1`, [req.params.id]).then((r) => r.rows[0]),
    versions.get(`record:${t.name}`, req.params.id, req.params.vid),
  ]);
  if (!row || !v) return next();
  const keys = t.fields.map((f) => f.key).filter((k) => k in v.data);
  const old = {}; keys.forEach((k) => { old[k] = row[k]; });
  await versions.save(`record:${t.name}`, row.id, old, req.session.user.id, "Before restoring an earlier version");
  await pool.query(`update ${t.name} set ${keys.map((k, i) => `${k} = $${i + 2}`).join(", ")} where id = $1`, [row.id, ...keys.map((k) => v.data[k])]);
  await audit(req, "restore", t.name, row.id, { name: v.data.title || v.data.name, version: v.id });
  require("./public").refresh();
  res.redirect(`/admin/records/${t.name}/${row.id}?notice=${encodeURIComponent("Restored that version.")}`);
}));

router.post("/:table/:id(\\d+)/delete", load, requireRole("admin"), csrf, page(async (req, res, next) => {
  const t = req.t;
  const row = (await pool.query(`select * from ${t.name} where id = $1`, [req.params.id])).rows[0];
  if (!row) return next();
  try {
    await pool.query(`delete from ${t.name} where id = $1`, [row.id]);
  } catch (err) {
    if (err.code !== "23503") throw err;
    return res.redirect(`/admin/records/${t.name}/${row.id}?notice=${encodeURIComponent("Gifts or other records point to this, so it can't be deleted. Switch it off instead.")}`);
  }
  const old = {}; t.fields.forEach((f) => { old[f.key] = row[f.key]; });
  await versions.save(`record:${t.name}`, row.id, old, req.session.user.id, "Deleted");
  await audit(req, "delete", t.name, row.id, { name: row.title || row.name });
  require("./public").refresh();
  res.redirect(`/admin/records/${t.name}?notice=${encodeURIComponent(`Deleted "${row.title || row.name}".`)}`);
}));

module.exports = router;
module.exports.TABLES = TABLES;
