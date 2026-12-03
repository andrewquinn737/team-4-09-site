// Admin > Database: browse, add, edit and delete rows in every table, plus a read-only
// SQL box. Works from any browser; no AWS login needed (the website talks to the
// private database for you).
//   viewer: browse and search   editor: + add and edit   admin: + delete and SQL box
// Every change and every SQL query is written to audit_log.
const express = require("express");
const { requireLogin, requireRole, csrf } = require("../lib/auth");
const db = require("../lib/dbadmin");

const router = express.Router();
const page = (fn) => (req, res, next) => fn(req, res, next).catch(next);

router.use(requireLogin);

// Table list.
router.get("/", page(async (req, res) => {
  res.render("admin/db-index", { title: "Database", tables: await db.listTables() });
}));

// ---- ERD: diagram of every table and relationship, built from the live catalog --------
router.get("/erd", page(async (req, res) => {
  const { svg, tables, relationships, schema } = await require("../lib/erd").buildSvg();
  res.render("admin/db-erd", { title: "Database diagram (ERD)", svg, tables, relationships, schema, isHidden: require("../lib/dbadmin").isHidden });
}));
router.get("/erd.css", (req, res) => {
  res.type("text/css").set("Cache-Control", "private, max-age=300").send(require("../lib/erd").ERD_CSS);
});

// ---- SQL box (admins only, read-only) -------------------------------------------------
router.get("/sql", requireRole("admin"), (req, res) => {
  res.render("admin/db-sql", { title: "SQL query", sql: "select * from projects limit 20", result: null, error: null });
});

router.post("/sql", requireRole("admin"), csrf, page(async (req, res) => {
  const sql = String(req.body.sql || "").trim().slice(0, 10000);
  let result = null;
  let error = null;
  if (sql) {
    try {
      result = await db.runReadOnly(sql);
    } catch (err) {
      error = err.code === "25006" ? "The SQL box is read-only: it can't change data." :
        err.code === "42501" ? "That table or column isn't available to the read-only SQL box." :
        err.code === "57014" ? "The query took longer than 5 seconds and was stopped." :
        /multiple commands/.test(err.message) ? "Run one statement at a time (no semicolons between statements)." : err.message;
    }
    await db.audit(req, "query", null, null, { sql, ok: !error, rows: result ? result.total : 0 });
  }
  res.render("admin/db-sql", { title: "SQL query", sql, result, error });
}));

// ---- One table ---------------------------------------------------------------------------
const canEdit = (user, desc) => !desc.readOnly && ["admin", "editor"].includes(user.role);
const canDelete = (user, desc) => !desc.readOnly && user.role === "admin";

async function load(req, res, next) {
  const desc = await db.describe(req.params.table);
  if (!desc) return res.status(404).render("error", { title: "No such table", message: "That table doesn't exist or isn't available here." });
  req.desc = desc;
  next();
}

router.get("/t/:table", page(load), page(async (req, res) => {
  const search = String(req.query.q || "").slice(0, 200);
  const pageNum = Math.max(1, parseInt(req.query.page, 10) || 1);
  const data = await db.listRows(req.desc, { search, page: pageNum });
  res.render("admin/db-table", {
    title: req.desc.table, desc: req.desc, ...data, search, pageNum, show: db.show,
    canEdit: canEdit(req.session.user, req.desc), canDelete: canDelete(req.session.user, req.desc),
    notice: req.query.notice || null,
  });
}));

function renderForm(res, desc, { row = {}, pk = null, errors = [] } = {}) {
  res.status(errors.length ? 400 : 200).render("admin/db-form", { title: (pk ? "Edit " : "Add to ") + desc.table, desc, row, pk, errors, formValue: db.formValue });
}

router.get("/t/:table/new", requireRole("editor"), page(load), (req, res) => {
  if (req.desc.readOnly) return res.redirect(`/admin/db/t/${req.desc.table}`);
  renderForm(res, req.desc);
});

router.post("/t/:table/new", requireRole("editor"), csrf, page(load), page(async (req, res) => {
  if (req.desc.readOnly) return res.redirect(`/admin/db/t/${req.desc.table}`);
  const { values, errors } = db.readForm(req.desc, req.body, true);
  if (errors.length) return renderForm(res, req.desc, { row: rawRow(req), errors });
  try {
    const id = await db.insertRow(req.desc, values);
    await db.audit(req, "create", req.desc.table, id, { values });
    require("./public").refresh(); // the public site shows the change at once
    res.redirect(`/admin/db/t/${req.desc.table}?notice=${encodeURIComponent(`Added row ${id}.`)}`);
  } catch (err) {
    renderForm(res, req.desc, { row: rawRow(req), errors: [db.dbError(err)] });
  }
}));

router.get("/t/:table/edit", requireRole("editor"), page(load), page(async (req, res, next) => {
  if (req.desc.readOnly) return res.redirect(`/admin/db/t/${req.desc.table}`);
  const row = await db.getRow(req.desc, req.query.pk);
  if (!row) return next();
  renderForm(res, req.desc, { row, pk: req.query.pk });
}));

router.post("/t/:table/edit", requireRole("editor"), csrf, page(load), page(async (req, res) => {
  if (req.desc.readOnly) return res.redirect(`/admin/db/t/${req.desc.table}`);
  const pk = req.body.pk;
  const { values, errors } = db.readForm(req.desc, req.body, false);
  if (errors.length) return renderForm(res, req.desc, { row: rawRow(req), pk, errors });
  try {
    const before = await db.getRow(req.desc, pk);
    await db.updateRow(req.desc, pk, values);
    // Record only what changed, with before and after values.
    // Compare in the same text form the edit form uses, so an unchanged date or number
    // isn't logged as a change.
    const changes = {};
    for (const [k, v] of Object.entries(values)) {
      const col = req.desc.columns.find((c) => c.name === k);
      const old = before ? before[k] : null;
      const newValue = v === null ? null : col.kind === "json" ? JSON.parse(v) : v;
      if (db.formValue(col, old) !== db.formValue(col, newValue)) changes[k] = { from: old, to: newValue };
    }
    await db.audit(req, "update", req.desc.table, pk, { changes });
    require("./public").refresh(); // the public site shows the change at once
    res.redirect(`/admin/db/t/${req.desc.table}?notice=${encodeURIComponent(`Saved row ${pk}.`)}`);
  } catch (err) {
    renderForm(res, req.desc, { row: rawRow(req), pk, errors: [db.dbError(err)] });
  }
}));

router.post("/t/:table/delete", requireRole("admin"), csrf, page(load), page(async (req, res) => {
  if (req.desc.readOnly) return res.redirect(`/admin/db/t/${req.desc.table}`);
  const pk = req.body.pk;
  let notice;
  try {
    const before = await db.getRow(req.desc, pk);
    await db.deleteRow(req.desc, pk);
    await db.audit(req, "delete", req.desc.table, pk, { deleted: before });
    require("./public").refresh(); // the public site shows the change at once
    notice = `Deleted row ${pk}.`;
  } catch (err) {
    notice = db.dbError(err);
  }
  res.redirect(`/admin/db/t/${req.desc.table}?notice=${encodeURIComponent(notice)}`);
}));

// When a form has errors, show back exactly what was typed.
function rawRow(req) {
  const row = {};
  for (const c of req.desc.columns) {
    const v = req.body[`f_${c.name}`];
    row[c.name] = c.kind === "boolean" ? v === "on" : (v === undefined ? null : v);
  }
  row.__raw = true;
  return row;
}

module.exports = router;
