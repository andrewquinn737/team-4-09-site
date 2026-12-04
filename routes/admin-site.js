// Admin > Pages & stories: edit any wording on the public site, and build new pages.
//   viewer: look   editor/admin: edit wording, add and edit pages   admin: delete pages
//
// Built-in pages: every piece of fixed wording is a t("page.key", "default") call in its
// template (see lib/siteText.js). Saving writes a site_text row only for wording that
// differs from the default, so "Use the original" just deletes the row.
//
// New pages: stored in the pages table as a list of blocks and shown at /<slug> by the
// catch-all route at the end of routes/public.js. The block editor works without any
// JavaScript: moving, adding and removing blocks are submit buttons that save the page.
const express = require("express");
const { pool } = require("../db");
const { requireRole, csrf } = require("../lib/auth");
const { audit } = require("../lib/dbadmin");
const { registry, SHARED_HINTS } = require("../lib/siteText");
const publicSite = require("./public");
const versions = require("../lib/versions");
const ai = require("../lib/ai");
const { editableKeys, DB_EDIT, SHARED_NO_EDIT } = require("../lib/siteText");

const jsonBody = express.json({ limit: "200kb" });
// The visual editor opens public pages only; these are parts of other pages or need a form sent first.
const VISUAL_SKIP = ["header", "footer", "cta", "university_problem", "contact_thanks", "donate_thanks"];
const safePath = (u) => { const s = String(u || "/"); return /^\/(?!\/)[^\s]*$/.test(s) && !/^\/(admin|field)(\/|$|\?)/.test(s) ? s : "/"; };

const router = express.Router();
const page = (fn) => (req, res, next) => fn(req, res, next).catch(next);
const squash = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
const label = (k) => k.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

// ---- The hub -------------------------------------------------------------------------------
router.get("/", page(async (req, res) => {
  const reg = registry();
  const [stories, text, pages] = await Promise.all([
    pool.query(`select u.id, u.title, u.summary, u.status, u.published_on > current_date as scheduled, to_char(u.published_on, 'YYYY-MM-DD') as published_on, p.name as pillar
                from updates u left join pillars p on p.id = u.pillar_id order by u.published_on desc, u.id desc`),
    pool.query("select key, value, updated_at from site_text order by key"),
    pool.query(`select pg.id, pg.slug, pg.title, pg.status, pg.nav, pg.updated_at, u.name as updated_by
                from pages pg left join users u on u.id = pg.updated_by order by pg.sort_order, pg.title`),
  ]);
  const have = new Map(text.rows.map((r) => [r.key, r]));
  const builtIn = reg.pages.map((p) => {
    const changed = p.fields.filter((f) => !f.shared && have.has(f.key));
    const last = changed.map((f) => have.get(f.key).updated_at).sort((a, b) => b - a)[0] || null;
    return { id: p.id, label: p.label, url: p.url, fields: p.fields.filter((f) => !f.shared || have.has(f.key)).length, changed: changed.length, last };
  });
  // Shared text = site_text rows that aren't one page's own wording (no "page." prefix).
  const shared = text.rows.filter((t) => !t.key.includes(".") && !t.key.startsWith("give_"));
  res.render("admin/content", {
    title: "Pages & stories", stories: stories.rows, text: shared, builtIn, pages: pages.rows,
    notice: req.query.notice || null,
    // The visual editor at the top: which pages it can open, and the one it starts on.
    vPages: reg.pages.filter((p) => !VISUAL_SKIP.includes(p.id)), vStart: safePath(req.query.url),
    aiOn: (await ai.status()).on,
  });
}));

// ---- One built-in page's wording -------------------------------------------------------------
async function loadBuiltIn(id) {
  const p = registry().byId[id];
  if (!p) return null;
  const keys = p.fields.map((f) => f.key);
  const { rows } = await pool.query("select key, value, updated_at from site_text where key = any($1)", [keys]);
  const have = new Map(rows.map((r) => [r.key, r]));
  const sections = p.sections.map((s) => ({
    ...s,
    fields: s.fields.filter((f) => !f.shared || have.has(f.key)).map((f) => ({
      ...f,
      value: have.has(f.key) ? (have.get(f.key).value || f.fallback) : f.fallback,
      hidden: !f.shared && have.has(f.key) && have.get(f.key).value === "",
      changed: !f.shared && have.has(f.key),
      hint: f.shared ? SHARED_HINTS[f.key] || "Shared: also used on other pages." : null,
      name: f.shared ? label(f.key) : null,
    })),
  })).filter((s) => s.fields.length);
  return { page: p, sections };
}

router.get("/page/:id", page(async (req, res, next) => {
  const data = await loadBuiltIn(req.params.id);
  if (!data) return next();
  res.render("admin/site-page", { title: `Edit ${data.page.label}`, ...data, history: await textHistory(data.page), notice: req.query.notice || null });
}));

// Earlier versions of a page's wording, each with what was different from now.
async function textHistory(p) {
  const [list, cur] = await Promise.all([
    versions.list("site_text", p.id, 15),
    pool.query("select key, value from site_text where key = any($1)", [p.fields.map((f) => f.key)]),
  ]);
  const now = new Map(cur.rows.map((r) => [r.key, r.value]));
  const show = (f, v) => (v === undefined ? f.fallback || "" : v === "" ? "(hidden)" : v);
  return list.map((h) => {
    const diffs = [];
    for (const f of p.fields) {
      const was = h.data[f.key], is = now.get(f.key);
      if (f.shared && was === undefined) continue;
      if (String(show(f, was)) !== String(show(f, is))) diffs.push({ label: f.shared ? label(f.key) : f.kind, was: String(show(f, was)).slice(0, 160) });
    }
    return { ...h, diffs };
  });
}

router.post("/page/:id/restore/:vid(\\d+)", requireRole("editor"), csrf, page(async (req, res, next) => {
  const p = registry().byId[req.params.id];
  const v = p && await versions.get("site_text", p.id, req.params.vid);
  if (!v) return next();
  const keys = p.fields.map((f) => f.key);
  const cur = (await pool.query("select key, value from site_text where key = any($1)", [keys])).rows;
  await versions.save("site_text", p.id, Object.fromEntries(cur.map((r) => [r.key, r.value])), req.session.user.id,
    `Before restoring the version from ${new Date(v.saved_at).toISOString().slice(0, 16).replace("T", " ")}`);
  const have = new Set(cur.map((r) => r.key));
  for (const f of p.fields) {
    const want = v.data[f.key];
    if (f.shared) {
      if (want !== undefined && have.has(f.key)) await pool.query("update site_text set value = $2, updated_at = now() where key = $1 and value <> $2", [f.key, want]);
    } else if (want === undefined) {
      if (have.has(f.key)) await pool.query("delete from site_text where key = $1", [f.key]);
    } else {
      await pool.query(`insert into site_text (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value, updated_at = now()`, [f.key, want]);
    }
  }
  await audit(req, "restore", "site_text", p.id, { page: p.label, version: v.id });
  publicSite.refresh();
  res.redirect(`/admin/content/page/${p.id}?notice=${encodeURIComponent("Restored that version. The wording before it is in the history if you need it back.")}`);
}));

router.post("/page/:id", requireRole("editor"), csrf, page(async (req, res, next) => {
  const p = registry().byId[req.params.id];
  if (!p) return next();
  const { rows } = await pool.query("select key, value from site_text where key = any($1)", [p.fields.map((f) => f.key)]);
  const reset = String(req.body.reset || "");
  // Core values come as rows of Name + Description; stored as "Name|Description;…".
  if ("cv_name" in req.body) {
    const arr = (v) => (Array.isArray(v) ? v : [v]).map((x) => String(x ?? "").replace(/[|;]/g, ",").trim());
    const names = arr(req.body.cv_name), bodies = arr(req.body.cv_body);
    const joined = names.map((nm, i) => (nm ? `${nm}|${bodies[i] || ""}` : null)).filter(Boolean).join(";");
    if (joined) req.body["f:core_values"] = joined;
  }
  const edits = new Map();
  for (const f of p.fields) {
    const name = "f:" + f.key;
    if (!(name in req.body) && f.key !== reset) continue;
    edits.set(f.key, { value: f.key === reset ? "" : req.body[name], hide: f.key !== reset && req.body["h:" + f.key] === "1" });
  }
  const changed = await writeText(req, p, rows, edits, reset ? "Before putting back an original" : null);
  if (changed.length) await audit(req, "update", "site_text", p.id, { page: p.label, changed });
  publicSite.refresh();
  const msg = reset ? "Put back the original wording." : changed.length ? `Saved ${changed.length} change${changed.length === 1 ? "" : "s"}. It shows on the site now.` : "Nothing changed.";
  res.redirect(`/admin/content/page/${p.id}?notice=${encodeURIComponent(msg)}${reset ? "#" + encodeURIComponent("f:" + reset) : ""}`);
}));

// Saves wording for one built-in page. `rows` = its current site_text rows; `edits` = Map of
// key -> { value, hide }. An empty value or the template's own wording removes the row (so the
// default shows); hide saves an empty value, which removes that text's element. The page's
// wording before the first change is kept as a version. Returns the changed keys.
async function writeText(req, p, rows, edits, note) {
  const have = new Map(rows.map((r) => [r.key, r.value]));
  const changed = [];
  // Keep what the page's wording was before this save (Earlier versions, below the form).
  const snapshot = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  let snapped = false;
  const snap = async () => { if (!snapped) { snapped = true; await versions.save("site_text", p.id, snapshot, req.session.user.id, note || null); } };
  for (const f of p.fields) {
    if (!edits.has(f.key)) continue;
    const e = edits.get(f.key);
    const value = String(e.value ?? "").replace(/\r\n?/g, "\n").trim().slice(0, 5000);
    // "Hide on the site": saved as an empty value, which removes that text's element.
    if (!f.shared && e.hide) {
      if (have.get(f.key) !== "") {
        await snap();
        await pool.query(`insert into site_text (key, value) values ($1, '')
                          on conflict (key) do update set value = '', updated_at = now()`, [f.key]);
        changed.push(f.key);
      }
      continue;
    }
    if (f.shared) {
      // Shared rows always exist (the pages expect them), so they're only ever updated.
      if (!have.has(f.key) || !value || value === have.get(f.key)) continue;
      await snap();
      await pool.query("update site_text set value = $2, updated_at = now() where key = $1", [f.key, value]);
      changed.push(f.key);
      continue;
    }
    const isDefault = !value || squash(value) === squash(f.fallback);
    if (isDefault) {
      if (have.has(f.key)) { await snap(); await pool.query("delete from site_text where key = $1", [f.key]); changed.push(f.key); }
    } else if (value !== have.get(f.key)) {
      await snap();
      await pool.query(`insert into site_text (key, value) values ($1, $2)
                        on conflict (key) do update set value = excluded.value, updated_at = now()`, [f.key, value]);
      changed.push(f.key);
    }
  }
  return changed;
}

// ---- Visual editor: the public site in a frame; click wording to change it, or ask the AI -------

router.get("/visual", (req, res) => res.redirect(`/admin/content?url=${encodeURIComponent(safePath(req.query.url))}#site`));

// Current wording of the given keys, for the edit box and the AI. Three kinds of key:
//   page.key            a page's own wording (site_text, default in the template)
//   shared.key          a shared site_text row (mission, contact details...), used on several pages
//   db.table.id.column  text from a database record (pillar, story, project...), see DB_EDIT
// Returns [{ key, kind, value, hidden, changed, fallback, page, canHide, canReset, hint, admin }].
const parseDb = (k) => { const m = /^db\.([a-z_]+)\.(\d+)\.([a-z_]+)$/.exec(k); return m && DB_EDIT[m[1]] && DB_EDIT[m[1]].cols[m[3]] ? { table: m[1], id: Number(m[2]), col: m[3] } : null; };
const parseShared = (k) => { const m = /^shared\.([a-z0-9_]+)$/.exec(k); return m && !SHARED_NO_EDIT.has(m[1]) ? m[1] : null; };
async function describe(keys) {
  const map = editableKeys();
  const all = [...new Set(keys)].slice(0, 400);
  const pageKeys = all.filter((k) => map.has(k));
  const sharedKeys = all.map(parseShared).filter(Boolean);
  const { rows } = await pool.query("select key, value from site_text where key = any($1)", [[...pageKeys, ...sharedKeys]]);
  const have = new Map(rows.map((r) => [r.key, r.value]));
  const out = [];
  for (const k of all) {
    if (map.has(k)) {
      const { page: p, field: f } = map.get(k);
      const hidden = have.get(k) === "";
      out.push({ key: k, kind: f.kind, fallback: f.fallback, value: have.has(k) && !hidden ? have.get(k) : f.fallback, hidden, changed: have.has(k),
                 page: p.label, canHide: true, canReset: true });
    } else if (parseShared(k)) {
      const name = parseShared(k);
      out.push({ key: k, kind: "Shared text: " + label(name), value: have.get(name) || "", hidden: false, changed: false, fallback: "",
                 page: "Used on several pages: changing it changes it everywhere", hint: SHARED_HINTS[name] || null, canHide: false, canReset: false });
    } else if (parseDb(k)) {
      const d = parseDb(k), t = DB_EDIT[d.table];
      const r = await pool.query(`select ${d.col} as v from ${d.table} where id = $1`, [d.id]); // table/column come from DB_EDIT, never the request
      if (!r.rows.length) continue;
      out.push({ key: k, kind: `${t.label}: ${t.cols[d.col]}`, value: r.rows[0].v || "", hidden: false, changed: false, fallback: "",
                 page: `From the database (${t.label.toLowerCase()} record), so it changes everywhere it's shown`, admin: t.admin(d.id), canHide: false, canReset: false });
    }
  }
  return out;
}

router.post("/visual/field", jsonBody, csrf, page(async (req, res) => {
  const [f] = await describe([String(req.body.key || "")]);
  if (!f) return res.status(404).json({ error: "That text can't be edited here. Try the list editor." });
  res.json(f);
}));

// Save one or more changes: { changes: [{ key, value, hide, reset }], via: "ai" | undefined }.
router.post("/visual/save", requireRole("editor"), jsonBody, csrf, page(async (req, res) => {
  const map = editableKeys();
  const list = (Array.isArray(req.body.changes) ? req.body.changes : []).slice(0, 60).filter((c) => c && typeof c.key === "string");
  const via = req.body.via === "ai" ? "AI assistant" : "Visual editor";
  const byPage = new Map();
  let total = 0;
  const errors = [];
  for (const c of list) {
    const value = String(c.value ?? "").replace(/\r\n?/g, "\n").trim().slice(0, 5000);
    if (map.has(c.key)) {
      const { page: p } = map.get(c.key);
      if (!byPage.has(p.id)) byPage.set(p.id, { p, edits: new Map() });
      byPage.get(p.id).edits.set(c.key, { value: c.reset ? "" : value, hide: !c.reset && Boolean(c.hide) });
    } else if (parseShared(c.key)) {
      const name = parseShared(c.key);
      if (!value) { errors.push("Shared text can't be empty."); continue; }
      const old = await pool.query("select value from site_text where key = $1", [name]);
      if (old.rows.length && old.rows[0].value === value) continue;
      await pool.query(`insert into site_text (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value, updated_at = now()`, [name, value]);
      await audit(req, "update", "site_text", name, { changed: [name], was: old.rows.length ? old.rows[0].value : null, via });
      total++;
    } else if (parseDb(c.key)) {
      const d = parseDb(c.key);
      if (!value && d.col === "name" || !value && d.col === "title") { errors.push("A name or title can't be empty."); continue; }
      const old = await pool.query(`select ${d.col} as v from ${d.table} where id = $1`, [d.id]);
      if (!old.rows.length || (old.rows[0].v || "") === value) continue;
      await pool.query(`update ${d.table} set ${d.col} = $2 where id = $1`, [d.id, value || null]);
      await audit(req, "update", d.table, d.id, { column: d.col, was: old.rows[0].v, via });
      total++;
    }
  }
  for (const { p, edits } of byPage.values()) {
    const { rows } = await pool.query("select key, value from site_text where key = any($1)", [p.fields.map((f) => f.key)]);
    const changed = await writeText(req, p, rows, edits, `Before a change in the ${via.toLowerCase()}`);
    if (changed.length) await audit(req, "update", "site_text", p.id, { page: p.label, changed, via });
    total += changed.length;
  }
  if (!total && errors.length) return res.status(400).json({ error: errors[0] });
  publicSite.refresh();
  res.json({ ok: true, changed: total, fields: await describe(list.map((c) => c.key)) });
}));

// ---- Colors (site_styles, served by routes/public.js as /site-styles.css) ----------------------
const HEX = /^#[0-9a-fA-F]{6}$/;
router.post("/visual/style", jsonBody, csrf, page(async (req, res) => {
  const scope = req.body.scope === "*" ? "*" : publicSite.pagePath(req.body.scope);
  const selector = String(req.body.selector || "").slice(0, 300);
  if (!publicSite.SAFE_SELECTOR.test(selector)) return res.status(400).json({ error: "That part of the page can't be colored." });
  const { rows } = await pool.query("select bg, fg from site_styles where scope = $1 and selector = $2", [scope, selector]);
  res.json(rows[0] || { bg: null, fg: null });
}));
router.post("/visual/style/save", requireRole("editor"), jsonBody, csrf, page(async (req, res) => {
  const scope = req.body.scope === "*" ? "*" : publicSite.pagePath(req.body.scope);
  const selector = String(req.body.selector || "").slice(0, 300);
  if (!publicSite.SAFE_SELECTOR.test(selector)) return res.status(400).json({ error: "That part of the page can't be colored." });
  const bg = HEX.test(req.body.bg || "") ? req.body.bg : null;
  const fg = HEX.test(req.body.fg || "") ? req.body.fg : null;
  const old = (await pool.query("select bg, fg from site_styles where scope = $1 and selector = $2", [scope, selector])).rows[0] || null;
  if (!bg && !fg) {
    await pool.query("delete from site_styles where scope = $1 and selector = $2", [scope, selector]);
  } else {
    await pool.query(`insert into site_styles (scope, selector, label, bg, fg, updated_by) values ($1, $2, $3, $4, $5, $6)
      on conflict (scope, selector) do update set label = excluded.label, bg = excluded.bg, fg = excluded.fg, updated_by = excluded.updated_by, updated_at = now()`,
      [scope, selector, String(req.body.label || "").slice(0, 120) || null, bg, fg, req.session.user.id]);
  }
  await audit(req, "update", "site_styles", `${scope} ${selector}`.slice(0, 200), { bg, fg, was: old });
  publicSite.refresh();
  res.json({ ok: true, bg, fg });
}));

// Facts the AI may use, all from SRCA's own records (it must not invent figures or dates).
async function aiFacts() {
  const [text, pillars, projects, biz, levels] = await Promise.all([
    pool.query("select key, value from site_text where key = any($1)", [["org_name", "motto", "tagline", "mission", "vision", "history", "core_values",
      "legal_status", "where_money_goes", "contact_address", "contact_email", "contact_phones", "contact_postal"]]),
    pool.query("select name, summary, goal_statement from pillars order by sort_order, id"),
    pool.query("select p.name, p.province, p.summary, p.status, pl.name as pillar from projects p left join pillars pl on pl.id = p.pillar_id order by p.name limit 40"),
    pool.query("select name, province, what_it_does, people_employed from businesses order by name limit 30"),
    pool.query("select amount, title, description from giving_levels where active order by sort_order, amount"),
  ]);
  const one = (s, n = 400) => String(s || "").replace(/\s+/g, " ").trim().slice(0, n);
  const lines = text.rows.filter((r) => r.value).map((r) => `${r.key}: ${one(r.value, 900)}`);
  lines.push("", "Program areas (pillars):", ...pillars.rows.map((r) => `- ${r.name}: ${one(r.summary)}${r.goal_statement ? " Goal: " + one(r.goal_statement, 200) : ""}`));
  if (projects.rows.length) lines.push("", "Projects:", ...projects.rows.map((r) => `- ${r.name} (${r.province}${r.pillar ? ", " + r.pillar : ""}, ${r.status}): ${one(r.summary, 250)}`));
  if (biz.rows.length) lines.push("", "Businesses:", ...biz.rows.map((r) => `- ${r.name} (${r.province}), ${r.people_employed} employed: ${one(r.what_it_does, 200)}`));
  if (levels.rows.length) lines.push("", "Giving levels (US$):", ...levels.rows.map((r) => `- $${r.amount} ${r.title}: ${one(r.description, 200)}`));
  lines.push("", "Impact figures are shown only from approved field reports; don't state any impact numbers that aren't listed here.");
  return lines.join("\n");
}

// A built page's content in the shape the AI and readPage use.
const PAGE_KEYS = ["title", "eyebrow", "lead", "description", "hero_photo", "theme"];
const asCustom = (pg) => ({ ...Object.fromEntries(PAGE_KEYS.map((k) => [k, pg[k] || ""])),
  blocks: (pg.blocks || []).map((b) => ({ ...b })) });
// AI/visual-editor page content -> the form fields readPage expects, keeping the given settings.
function pageBody(content, keep) {
  const body = { ...keep };
  PAGE_KEYS.forEach((k) => { body[k] = content[k] ?? ""; });
  (Array.isArray(content.blocks) ? content.blocks : []).slice(0, 40).forEach((b, i) => {
    if (!b || !BLOCKS[b.type]) return;
    body[`b${i}_type`] = b.type; body[`b${i}_bg`] = b.bg;
    BLOCKS[b.type].fields.forEach((f) => { body[`b${i}_${f}`] = b[f] ?? ""; });
  });
  return body;
}

// Ask the AI for changes to the page in the frame: wording, colors, a built page's sections,
// or a new draft page. It only proposes them; staff apply what they want.
router.post("/visual/ai", requireRole("editor"), jsonBody, csrf, page(async (req, res) => {
  const instruction = String(req.body.instruction || "").trim();
  if (!instruction) return res.status(400).json({ error: "Write what you'd like changed." });
  const fields = await describe(Array.isArray(req.body.keys) ? req.body.keys.map(String) : []);
  const history = (Array.isArray(req.body.history) ? req.body.history : []).filter((h) => h && typeof h.text === "string");
  const path = publicSite.pagePath(safePath(req.body.path).split(/[?#]/)[0]);
  // Areas the frame says can be colored, with what's saved for each now.
  const raw = (Array.isArray(req.body.areas) ? req.body.areas : []).slice(0, 40)
    .filter((x) => x && typeof x.selector === "string" && publicSite.SAFE_SELECTOR.test(x.selector.slice(0, 300)));
  const saved = raw.length ? (await pool.query("select scope, selector, bg, fg from site_styles where scope = any($1)", [["*", path]])).rows : [];
  const areas = raw.map((x, i) => {
    const scope = x.everyPage ? "*" : path;
    const s = saved.find((r) => r.scope === scope && r.selector === x.selector);
    const hex = (v) => (HEX.test(v || "") ? v.toUpperCase() : null);
    return { id: "a" + (i + 1), selector: x.selector.slice(0, 300), scope, everyPage: Boolean(x.everyPage), label: String(x.label || "Section").slice(0, 80),
             bg: hex(x.bg), fg: hex(x.fg), savedBg: s ? s.bg : null, savedFg: s ? s.fg : null };
  });
  const slug = /^\/([a-z0-9]+(?:-[a-z0-9]+)*)$/.exec(path);
  const custom = slug ? (await pool.query("select * from pages where slug = $1", [slug[1]])).rows[0] || null : null;
  const [photos, facts] = await Promise.all([usablePhotos(), aiFacts()]);
  try {
    const out = await ai.editPage({ instruction, fields, page: String(req.body.title || "").slice(0, 200), history, areas,
      custom: custom ? asCustom(custom) : null, photos: photos.rows, facts });
    const now = new Map(fields.map((f) => [f.key, f]));
    const changes = out.changes
      .filter((c) => { const f = now.get(c.key); return c.hide ? !f.hidden : (f.hidden || squash(c.value) !== squash(f.value)); })
      .map((c) => ({ ...c, kind: now.get(c.key).kind, was: now.get(c.key).hidden ? "(hidden)" : now.get(c.key).value }));
    // Check proposed pages the same way the page builder does, so applying can't fail later.
    const files = new Set(photos.rows.map((x) => x.file));
    const tidy = (content, keep) => { const pg = readPage(pageBody(content, keep), files); return { pg, errors: check(pg) }; };
    let pageUpdate = null, newPage = null;
    if (out.pageUpdate && custom) {
      const { pg } = tidy(out.pageUpdate, { slug: custom.slug });
      pageUpdate = { id: custom.id, slug: custom.slug, ...asCustom(pg), was: (custom.blocks || []).length };
    }
    if (out.newPage) {
      const { pg } = tidy(out.newPage, {});
      if (pg.title) newPage = { ...asCustom(pg), slug: await freeSlug(pg.slug || slugify(pg.title)) };
    }
    const any = changes.length + out.styles.length + (pageUpdate ? 1 : 0) + (newPage ? 1 : 0);
    res.json({ reply: out.reply || (any ? "Here's what I'd change." : "I didn't find anything to change."), changes, styles: out.styles, pageUpdate, newPage });
  } catch (err) {
    if (err instanceof ai.AiError) return res.status(400).json({ error: err.message });
    throw err;
  }
}));

// An address no page or built-in route uses: "volunteer", then "volunteer-2"...
async function freeSlug(base) {
  base = slugify(base) || "new-page";
  const { rows } = await pool.query("select slug from pages where slug = $1 or slug like $2", [base, base + "-%"]);
  const used = new Set(rows.map((r) => r.slug));
  for (let i = 1; i < 200; i++) {
    const s = i === 1 ? base : `${base}-${i}`;
    if (!used.has(s) && !RESERVED.has(s)) return s;
  }
  return `${base}-${Date.now()}`;
}

// Apply what the AI proposed (and staff ticked) beyond wording:
//   { styles: [{ selector, scope, label, bg, fg }], pageUpdate: { id, ...content }, newPage: { ...content } }
router.post("/visual/apply", requireRole("editor"), jsonBody, csrf, page(async (req, res) => {
  const done = [];
  const styles = (Array.isArray(req.body.styles) ? req.body.styles : []).slice(0, 30);
  for (const x of styles) {
    const selector = String(x && x.selector || "").slice(0, 300);
    if (!publicSite.SAFE_SELECTOR.test(selector)) continue;
    const scope = x.scope === "*" ? "*" : publicSite.pagePath(x.scope);
    const bg = HEX.test(x.bg || "") ? x.bg : null;
    const fg = HEX.test(x.fg || "") ? x.fg : null;
    const old = (await pool.query("select bg, fg from site_styles where scope = $1 and selector = $2", [scope, selector])).rows[0] || null;
    if (!bg && !fg) await pool.query("delete from site_styles where scope = $1 and selector = $2", [scope, selector]);
    else await pool.query(`insert into site_styles (scope, selector, label, bg, fg, updated_by) values ($1, $2, $3, $4, $5, $6)
      on conflict (scope, selector) do update set label = excluded.label, bg = excluded.bg, fg = excluded.fg, updated_by = excluded.updated_by, updated_at = now()`,
      [scope, selector, String(x.label || "").slice(0, 120) || null, bg, fg, req.session.user.id]);
    await audit(req, "update", "site_styles", `${scope} ${selector}`.slice(0, 200), { bg, fg, was: old, via: "AI assistant" });
    done.push("colors");
  }
  const files = new Set((await usablePhotos()).rows.map((x) => x.file));
  const cols = ["slug", "title", "description", "eyebrow", "lead", "hero_photo", "theme", "status", "nav", "nav_label", "sort_order", "show_cta"];
  let pageId = null, slug = null;
  const u = req.body.pageUpdate;
  if (u && Number.isInteger(Number(u.id))) {
    const before = (await pool.query("select * from pages where id = $1", [Number(u.id)])).rows[0];
    if (!before) return res.status(404).json({ error: "That page no longer exists." });
    const keep = { slug: before.slug, status: before.status, nav: before.nav, nav_label: before.nav_label || "", sort_order: before.sort_order, show_cta: before.show_cta ? "on" : "" };
    const pg = readPage(pageBody(u, keep), files);
    const errors = check(pg);
    if (Object.keys(errors).length) return res.status(400).json({ error: Object.values(errors)[0] });
    const old = {}; cols.forEach((c) => { old[c] = before[c]; }); old.blocks = before.blocks;
    await versions.save("page", before.id, old, req.session.user.id, "Before a change by the AI assistant");
    await pool.query(`update pages set ${cols.map((c, i) => `${c} = $${i + 2}`).join(", ")}, blocks = $${cols.length + 2}::jsonb,
                      updated_by = $${cols.length + 3}, updated_at = now() where id = $1`,
      [before.id, ...cols.map((c) => pg[c]), JSON.stringify(pg.blocks), req.session.user.id]);
    await audit(req, "update", "pages", before.id, { slug: pg.slug, via: "AI assistant" });
    pageId = before.id; slug = pg.slug; done.push("page");
  }
  const n = req.body.newPage;
  if (n && typeof n === "object") {
    const pg = readPage(pageBody(n, { status: "draft", nav: "none", show_cta: "on" }), files);
    pg.slug = await freeSlug(n.slug || pg.slug || pg.title);
    const errors = check(pg);
    if (Object.keys(errors).length) return res.status(400).json({ error: Object.values(errors)[0] });
    pageId = (await pool.query(`insert into pages (${cols.join(", ")}, blocks, created_by, updated_by)
        values (${cols.map((_, i) => `$${i + 1}`).join(", ")}, $${cols.length + 1}::jsonb, $${cols.length + 2}, $${cols.length + 2}) returning id`,
      [...cols.map((c) => pg[c]), JSON.stringify(pg.blocks), req.session.user.id])).rows[0].id;
    await audit(req, "create", "pages", pageId, { slug: pg.slug, status: "draft", via: "AI assistant" });
    slug = pg.slug; done.push("new page");
  }
  if (!done.length) return res.status(400).json({ error: "Nothing to apply." });
  publicSite.refresh();
  res.json({ ok: true, done, pageId, slug });
}));

// ---- New pages built from blocks ---------------------------------------------------------------
const BLOCKS = {
  text: { label: "Text", fields: ["heading", "body"] },
  image_text: { label: "Photo and text", fields: ["heading", "body", "photo", "side"] },
  cards: { label: "Cards", fields: ["heading", "intro", "items"] },
  quote: { label: "Quote", fields: ["quote", "name"] },
  photo: { label: "Wide photo", fields: ["photo", "caption"] },
  button: { label: "Button banner", fields: ["heading", "body", "label", "href"] },
};
const THEMES = { blue: "Blue", green: "Green", sun: "Yellow", coral: "Coral", navy: "Navy", sand: "Sand" };
const NAVS = { none: "No menu", header: "Header menu", footer: "Footer (Explore list)" };
// Web addresses the site already uses, so a new page can't hide one.
const RESERVED = new Set(["admin", "field", "give", "impact", "impact-map", "our-work", "about", "staff", "contact", "stories", "get-involved",
  "our-businesses", "accountability", "unsubscribe", "img", "css", "js", "vendor", "fonts", "health", "healthz", "sitemap.xml",
  "robots.txt", "favicon.ico", "privacy", "login", "logout", "api", "static", "public", "uploads", "home", "index"]);
const slugify = (s) => String(s || "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "")
  .replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
const okHref = (h) => /^(\/(?!\/)|https?:\/\/|mailto:|tel:|#)/i.test(h);

// Photos allowed on new pages: published, and never one showing children without a
// guardian's recorded consent.
const usablePhotos = () => pool.query(`select file, alt_text, caption from photos
  where status = 'published' and (not shows_children or guardian_consent) order by sort_order, file`);

function readPage(body, photoFiles) {
  const str = (v, n) => String(v ?? "").replace(/\r\n?/g, "\n").trim().slice(0, n);
  const pg = {
    title: str(body.title, 140),
    slug: slugify(body.slug || body.title),
    description: str(body.description, 300),
    eyebrow: str(body.eyebrow, 80),
    lead: str(body.lead, 500),
    hero_photo: photoFiles.has(body.hero_photo) ? body.hero_photo : null,
    theme: THEMES[body.theme] ? body.theme : "blue",
    status: body.status === "published" ? "published" : "draft",
    nav: NAVS[body.nav] ? body.nav : "none",
    nav_label: str(body.nav_label, 40) || null,
    sort_order: Math.max(-999, Math.min(999, parseInt(body.sort_order, 10) || 0)),
    show_cta: body.show_cta === "on",
    blocks: [],
  };
  const idx = Object.keys(body).map((k) => k.match(/^b(\d+)_type$/)).filter(Boolean).map((m) => Number(m[1])).sort((a, b) => a - b);
  for (const i of idx) {
    const type = body[`b${i}_type`];
    if (!BLOCKS[type]) continue;
    const b = { type, bg: body[`b${i}_bg`] === "sand" ? "sand" : "white" };
    for (const f of BLOCKS[type].fields) b[f] = str(body[`b${i}_${f}`], f === "body" || f === "items" ? 8000 : 500);
    if ("photo" in b && !photoFiles.has(b.photo)) b.photo = "";
    if ("side" in b) b.side = b.side === "left" ? "left" : "right";
    pg.blocks.push(b);
  }
  return pg;
}

function check(pg) {
  const errors = {};
  if (!pg.title) errors.title = "Give the page a title.";
  if (!pg.slug) errors.slug = "The web address needs letters or numbers.";
  else if (RESERVED.has(pg.slug)) errors.slug = "The site already uses this address. Choose another.";
  pg.blocks.forEach((b, i) => {
    if (b.type === "button" && b.href && !okHref(b.href)) errors[`b${i}`] = "The button link must start with / (a page on this site) or https://";
    if (b.type === "button" && b.label && !b.href) errors[`b${i}`] = "Add where the button goes.";
  });
  return errors;
}

async function renderBuilder(res, pg, { errors = {}, status = 200, notice = null } = {}) {
  const [photos, history] = await Promise.all([usablePhotos(), pg.id ? versions.list("page", pg.id, 15) : []]);
  res.status(status).render("admin/site-builder", {
    title: pg.id ? `Edit ${pg.title || "page"}` : "New page", pg, errors, photos: photos.rows, BLOCKS, THEMES, NAVS, notice, history,
  });
}

router.get("/pages/new", requireRole("editor"), page(async (req, res) => {
  renderBuilder(res, { title: "", slug: "", description: "", eyebrow: "", lead: "", hero_photo: null, theme: "blue", status: "draft",
    nav: "none", nav_label: "", sort_order: 0, show_cta: true, blocks: [{ type: "text", bg: "white", heading: "", body: "" }] });
}));

router.get("/pages/:id(\\d+)", page(async (req, res, next) => {
  const pg = (await pool.query("select * from pages where id = $1", [req.params.id])).rows[0];
  if (!pg) return next();
  renderBuilder(res, pg, { notice: req.query.notice || null });
}));

// One handler for new and existing pages; every button saves.
async function savePage(req, res, next) {
  const id = req.params.id ? Number(req.params.id) : null;
  let before = null;
  if (id) {
    before = (await pool.query("select * from pages where id = $1", [id])).rows[0];
    if (!before) return next();
  }
  const photoFiles = new Set((await usablePhotos()).rows.map((p) => p.file));
  const pg = readPage(req.body, photoFiles);
  if (id) pg.id = id;

  // Block buttons: add, move up/down, remove.
  const op = String(req.body.op || "save");
  let jump = "";
  const [verb, arg] = op.split(":");
  const n = Number(arg);
  if (verb === "add" && BLOCKS[req.body.add_type]) {
    const b = { type: req.body.add_type, bg: "white" };
    BLOCKS[b.type].fields.forEach((f) => { b[f] = f === "side" ? "right" : ""; });
    pg.blocks.push(b);
    jump = `#block-${pg.blocks.length - 1}`;
  } else if (verb === "up" && n > 0 && n < pg.blocks.length) {
    [pg.blocks[n - 1], pg.blocks[n]] = [pg.blocks[n], pg.blocks[n - 1]]; jump = `#block-${n - 1}`;
  } else if (verb === "down" && n >= 0 && n < pg.blocks.length - 1) {
    [pg.blocks[n + 1], pg.blocks[n]] = [pg.blocks[n], pg.blocks[n + 1]]; jump = `#block-${n + 1}`;
  } else if (verb === "del" && n >= 0 && n < pg.blocks.length) {
    pg.blocks.splice(n, 1); jump = "#blocks";
  }

  const errors = check(pg);
  if (Object.keys(errors).length) return renderBuilder(res, pg, { errors, status: 400 });
  const cols = ["slug", "title", "description", "eyebrow", "lead", "hero_photo", "theme", "status", "nav", "nav_label", "sort_order", "show_cta"];
  const vals = cols.map((c) => pg[c]);
  let pageId = id;
  if (before) {
    const old = {}; cols.forEach((c) => { old[c] = before[c]; }); old.blocks = before.blocks;
    const now = {}; cols.forEach((c) => { now[c] = pg[c]; }); now.blocks = pg.blocks;
    if (JSON.stringify(old) !== JSON.stringify(now)) await versions.save("page", id, old, req.session.user.id);
  }
  try {
    if (id) {
      await pool.query(`update pages set ${cols.map((c, i) => `${c} = $${i + 2}`).join(", ")}, blocks = $${cols.length + 2}::jsonb,
                        updated_by = $${cols.length + 3}, updated_at = now() where id = $1`,
        [id, ...vals, JSON.stringify(pg.blocks), req.session.user.id]);
    } else {
      pageId = (await pool.query(`insert into pages (${cols.join(", ")}, blocks, created_by, updated_by)
                                  values (${cols.map((_, i) => `$${i + 1}`).join(", ")}, $${cols.length + 1}::jsonb, $${cols.length + 2}, $${cols.length + 2}) returning id`,
        [...vals, JSON.stringify(pg.blocks), req.session.user.id])).rows[0].id;
    }
  } catch (err) {
    if (err.code !== "23505") throw err;
    return renderBuilder(res, pg, { errors: { slug: "Another page already uses this address." }, status: 400 });
  }
  await audit(req, id ? "update" : "create", "pages", pageId, { slug: pg.slug, status: pg.status, op: verb });
  publicSite.refresh();
  const msg = verb === "save" ? (pg.status === "published" ? "Saved. The page is live." : "Saved as a draft. Only signed-in staff can see it.") : "Saved.";
  res.redirect(`/admin/content/pages/${pageId}?notice=${encodeURIComponent(msg)}${jump}`);
}
router.post("/pages/new", requireRole("editor"), csrf, page(savePage));
router.post("/pages/:id(\\d+)", requireRole("editor"), csrf, page(savePage));

router.post("/pages/:id(\\d+)/restore/:vid(\\d+)", requireRole("editor"), csrf, page(async (req, res, next) => {
  const id = Number(req.params.id);
  const [cur, v] = await Promise.all([pool.query("select * from pages where id = $1", [id]), versions.get("page", id, req.params.vid)]);
  const before = cur.rows[0];
  if (!before || !v) return next();
  const cols = ["slug", "title", "description", "eyebrow", "lead", "hero_photo", "theme", "status", "nav", "nav_label", "sort_order", "show_cta"];
  const old = {}; cols.forEach((c) => { old[c] = before[c]; }); old.blocks = before.blocks;
  await versions.save("page", id, old, req.session.user.id, `Before restoring the version from ${new Date(v.saved_at).toISOString().slice(0, 16).replace("T", " ")}`);
  const d = v.data;
  try {
    await pool.query(`update pages set ${cols.map((c, i) => `${c} = $${i + 2}`).join(", ")}, blocks = $${cols.length + 2}::jsonb,
                      updated_by = $${cols.length + 3}, updated_at = now() where id = $1`,
      [id, ...cols.map((c) => d[c] ?? before[c]), JSON.stringify(d.blocks || []), req.session.user.id]);
  } catch (err) {
    if (err.code !== "23505") throw err;
    return res.redirect(`/admin/content/pages/${id}?notice=${encodeURIComponent("Couldn't restore: another page now uses that version's address.")}`);
  }
  await audit(req, "restore", "pages", id, { slug: d.slug, version: v.id });
  publicSite.refresh();
  res.redirect(`/admin/content/pages/${id}?notice=${encodeURIComponent("Restored that version. The one before it is in the history if you need it back.")}`);
}));

router.post("/pages/:id(\\d+)/delete", requireRole("admin"), csrf, page(async (req, res, next) => {
  const pg = (await pool.query("delete from pages where id = $1 returning slug, title", [req.params.id])).rows[0];
  if (!pg) return next();
  await audit(req, "delete", "pages", req.params.id, { slug: pg.slug, title: pg.title });
  publicSite.refresh();
  res.redirect(`/admin/content?notice=${encodeURIComponent(`Deleted the page "${pg.title}".`)}#pages`);
}));

module.exports = router;
