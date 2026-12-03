// Admin > University projects: post problems for the public University Project Board, and
// review the teams that apply, scoring each with the same rubric (lib/uniboard.js).
//   viewer: look   editor/admin: write problems, score and decide   admin: delete a problem
const express = require("express");
const { pool } = require("../db");
const { requireRole, csrf } = require("../lib/auth");
const { audit } = require("../lib/dbadmin");
const board = require("../lib/uniboard");

const router = express.Router();
const page = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const FIELDS = ["title", "slug", "pillar_id", "summary", "problem", "deliverables", "skills", "timeframe", "location", "support_note", "status", "sort_order"];

router.get("/", page(async (req, res) => {
  const show = board.APP_STATUSES.some((s) => s[0] === req.query.status) ? req.query.status : "";
  const [problems, apps, counts] = await Promise.all([
    pool.query(`select u.id, u.title, u.slug, u.status, u.updated_at, p.name as pillar_name,
        (select count(*)::int from uni_applications a where a.problem_id = u.id) as applications,
        (select count(*)::int from uni_applications a where a.problem_id = u.id and a.status = 'new') as new_apps
      from uni_problems u left join pillars p on p.id = u.pillar_id
      order by case u.status when 'open' then 0 when 'draft' then 1 when 'in_progress' then 2 else 3 end, u.sort_order, u.updated_at desc`),
    pool.query(`select a.id, a.university, a.program, a.team_size, a.status, a.score_total, a.created_at, c.name, c.id as contact_id,
        u.title as problem_title from uni_applications a join contacts c on c.id = a.contact_id left join uni_problems u on u.id = a.problem_id
      where ($1 = '' or a.status = $1) and not c.is_spam
      order by (a.status = 'new') desc, a.score_total desc nulls last, a.created_at desc limit 200`, [show]),
    pool.query(`select a.status, count(*)::int as n from uni_applications a join contacts c on c.id = a.contact_id where not c.is_spam group by a.status`),
  ]);
  res.render("admin/university", {
    title: "University projects", problems: problems.rows, apps: apps.rows, show, board,
    counts: Object.fromEntries(counts.rows.map((r) => [r.status, r.n])), notice: req.query.notice || null,
  });
}));

// ---- Problems -------------------------------------------------------------------------------
const pillars = async () => (await pool.query("select id, name from pillars order by sort_order")).rows;

router.get("/problems/new", requireRole("editor"), page(async (req, res) => {
  res.render("admin/uni-problem-form", { title: "New problem", pr: { status: "draft", sort_order: 0 }, pillars: await pillars(), errors: {}, board, notice: null, apps: [] });
}));

router.get("/problems/:id(\\d+)", page(async (req, res, next) => {
  const pr = (await pool.query("select * from uni_problems where id = $1", [req.params.id])).rows[0];
  if (!pr) return next();
  const apps = (await pool.query(`select a.id, a.university, a.status, a.score_total, c.name from uni_applications a
    join contacts c on c.id = a.contact_id where a.problem_id = $1 order by a.created_at desc`, [pr.id])).rows;
  res.render("admin/uni-problem-form", { title: pr.title, pr, pillars: await pillars(), errors: {}, board, notice: req.query.notice || null, apps });
}));

function readProblem(b) {
  const s = (k, max) => String(b[k] ?? "").replace(/\r\n?/g, "\n").trim().slice(0, max);
  const v = {
    title: s("title", 140).replace(/\s+/g, " "), summary: s("summary", 400), problem: s("problem", 10000), deliverables: s("deliverables", 5000),
    skills: s("skills", 300), timeframe: s("timeframe", 200), location: s("location", 200), support_note: s("support_note", 500),
    pillar_id: /^\d+$/.test(b.pillar_id || "") ? Number(b.pillar_id) : null,
    status: board.STATUSES.some((x) => x[0] === b.status) ? b.status : "draft",
    sort_order: Number.isInteger(Number(b.sort_order)) ? Math.max(-999, Math.min(999, Number(b.sort_order))) : 0,
  };
  v.slug = board.slugify(s("slug", 80) || v.title);
  const e = {};
  if (v.title.length < 3) e.title = "Give the problem a short title.";
  if (!v.summary) e.summary = "Write one or two sentences for the problem's card.";
  if (!v.slug) e.slug = "Use letters and numbers for the address.";
  if (v.status === "open" && v.problem.length < 40) e.problem = "Describe the problem (a short paragraph at least) before opening it for applications.";
  return { v, e };
}

async function saveProblem(req, res, next) {
  const id = req.params.id ? Number(req.params.id) : null;
  const before = id ? (await pool.query("select * from uni_problems where id = $1", [id])).rows[0] : null;
  if (id && !before) return next();
  const { v, e } = readProblem(req.body);
  const again = async (errors) => res.status(400).render("admin/uni-problem-form", { title: id ? before.title : "New problem", pr: { ...(before || {}), ...v, id },
    pillars: await pillars(), errors, board, notice: null, apps: [] });
  if (Object.keys(e).length) return again(e);
  let newId = id;
  try {
    if (id) {
      await pool.query(`update uni_problems set ${FIELDS.map((f, i) => `${f} = $${i + 2}`).join(", ")}, updated_by = $${FIELDS.length + 2}, updated_at = now() where id = $1`,
        [id, ...FIELDS.map((f) => v[f]), req.session.user.id]);
    } else {
      newId = (await pool.query(`insert into uni_problems (${FIELDS.join(", ")}, created_by, updated_by)
        values (${FIELDS.map((_, i) => `$${i + 1}`).join(", ")}, $${FIELDS.length + 1}, $${FIELDS.length + 1}) returning id`,
        [...FIELDS.map((f) => v[f]), req.session.user.id])).rows[0].id;
    }
  } catch (err) {
    if (err.code !== "23505") throw err;
    return again({ slug: "Another problem already uses this address. Change it a little." });
  }
  const changed = before ? FIELDS.filter((f) => String(before[f] ?? "") !== String(v[f] ?? "")) : FIELDS;
  const action = before && before.status !== "open" && v.status === "open" ? "publish" : before && before.status === "open" && v.status !== "open" ? "unpublish" : before ? "update" : "create";
  await audit(req, action, "uni_problems", newId, { title: v.title, changed: before ? changed : undefined });
  const msg = v.status === "open" ? "Saved. It's on the University Project Board and taking applications."
    : v.status === "in_progress" ? "Saved. It shows on the board as in progress (no new applications)."
    : v.status === "closed" ? "Saved. It's closed and no longer on the board." : "Saved as a draft. Only staff can see it (use Preview).";
  res.redirect(`/admin/university/problems/${newId}?notice=${encodeURIComponent(msg)}`);
}
router.post("/problems/new", requireRole("editor"), csrf, page(saveProblem));
router.post("/problems/:id(\\d+)", requireRole("editor"), csrf, page(saveProblem));

router.post("/problems/:id(\\d+)/delete", requireRole("admin"), csrf, page(async (req, res, next) => {
  const pr = (await pool.query("select id, title, (select count(*)::int from uni_applications a where a.problem_id = $1) as n from uni_problems where id = $1", [req.params.id])).rows[0];
  if (!pr) return next();
  if (pr.n) return res.redirect(`/admin/university/problems/${pr.id}?notice=${encodeURIComponent("Teams have applied to this problem, so it can't be deleted. Set it to Closed instead.")}`);
  await pool.query("delete from uni_problems where id = $1", [pr.id]);
  await audit(req, "delete", "uni_problems", pr.id, { title: pr.title });
  res.redirect(`/admin/university?notice=${encodeURIComponent(`Deleted "${pr.title}".`)}`);
}));

// ---- Applications ---------------------------------------------------------------------------
async function loadApp(id) {
  const { rows } = await pool.query(`select a.*, c.name, c.email, c.country, c.us_state, c.is_spam, u.title as problem_title, u.slug as problem_slug,
      u.id as problem_id, r.name as reviewer from uni_applications a join contacts c on c.id = a.contact_id
      left join uni_problems u on u.id = a.problem_id left join users r on r.id = a.reviewed_by where a.id = $1`, [id]);
  return rows[0] || null;
}

router.get("/applications/:id(\\d+)", page(async (req, res, next) => {
  const a = await loadApp(req.params.id);
  if (!a) return next();
  res.render("admin/uni-application", { title: `${a.name}: application`, a, board, notice: req.query.notice || null });
}));

router.post("/applications/:id(\\d+)", requireRole("editor"), csrf, page(async (req, res, next) => {
  const a = await loadApp(req.params.id);
  if (!a) return next();
  const { scores, total } = board.readScores(req.body);
  const status = board.APP_STATUSES.some((x) => x[0] === req.body.status) ? req.body.status : a.status;
  const note = String(req.body.score_note || "").replace(/\r\n?/g, "\n").trim().slice(0, 3000) || null;
  await pool.query(`update uni_applications set scores = $2, score_total = $3, score_note = $4, status = $5, reviewed_by = $6, reviewed_at = now() where id = $1`,
    [a.id, JSON.stringify(scores), total, note, status, req.session.user.id]);
  // Moving an application along counts as responding to the inquiry (clears the 5-day flag).
  if (status !== "new") await pool.query("update inquiries set first_response_at = coalesce(first_response_at, now()) where id = $1", [a.inquiry_id]);
  await audit(req, "update", "uni_applications", a.id, { scores, total, status: status !== a.status ? { from: a.status, to: status } : undefined });
  const msg = total === null ? "Saved. Score every part of the rubric to get a total." : `Saved. Score ${total} of ${board.MAX_TOTAL}.`;
  res.redirect(`/admin/university/applications/${a.id}?notice=${encodeURIComponent(msg)}`);
}));

module.exports = router;
