// Admin > Pages & stories > Stories: write a story, add or upload its photo (with consent),
// keep it as a draft and preview it, publish it, and see or restore earlier versions.
//   viewer: read   editor/admin: write, publish   admin: delete
// A published story shows on Our Work, on its pillar's page, and (the newest) on Home,
// and has its own shareable page at /stories/<title>.
const express = require("express");
const { pool } = require("../db");
const { requireRole, csrf } = require("../lib/auth");
const { audit } = require("../lib/dbadmin");
const versions = require("../lib/versions");
const photos = require("../lib/photos");
const { richText } = require("../lib/siteText");

const router = express.Router();
const page = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const ART = { education: "Education", "basic-needs": "Basic needs", "job-creation": "Job creation", islands: "Islands (general)" };
const FIELDS = ["title", "summary", "body", "pillar_id", "art", "published_on", "photo", "photo_alt", "status"];
const slugify = (s) => String(s).toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

const usablePhotos = async () => (await pool.query(
  `select file, alt_text, caption from photos where status = 'published' and (not shows_children or guardian_consent)
   order by (placement = 'update') desc, sort_order, file`)).rows;

async function load(id) {
  const { rows } = await pool.query(`select u.*, to_char(u.published_on, 'YYYY-MM-DD') as published_on,
      p.name as pillar_name, p.slug as pillar_slug, cu.name as updated_by_name
    from updates u left join pillars p on p.id = u.pillar_id left join users cu on cu.id = u.updated_by where u.id = $1`, [id]);
  return rows[0] || null;
}

async function render(res, story, { errors = {}, notice = null, status = 200, upload = null } = {}) {
  const [pillars, list, history, photoRow] = await Promise.all([
    pool.query("select id, name from pillars order by sort_order"),
    usablePhotos(),
    story.id ? versions.list("story", story.id) : [],
    story.photo ? pool.query("select status, shows_children, guardian_consent from photos where file = $1", [story.photo]) : { rows: [] },
  ]);
  const p = photoRow.rows[0];
  const photoHidden = story.photo && p && !photos.showable(p);
  res.status(status).render("admin/story-form", {
    title: story.id ? story.title : "New story", story, errors, notice, pillars: pillars.rows, photos: list, ART,
    history, photoHidden, slug: slugify(story.title || ""), bodyHtml: richText(story.body || ""), upload,
  });
}

router.get("/new", requireRole("editor"), page(async (req, res) => {
  await render(res, { title: "", summary: "", body: "", pillar_id: null, art: "islands", published_on: new Date().toISOString().slice(0, 10), photo: null, photo_alt: "", status: "draft" });
}));

router.get("/:id(\\d+)", page(async (req, res, next) => {
  const story = await load(req.params.id);
  if (!story) return next();
  await render(res, story, { notice: req.query.notice || null });
}));

// Read and check the form. Returns { values, newPhoto, errors }.
async function readForm(body) {
  const errors = {};
  const s = (k, max) => String(body[k] || "").replace(/\r\n?/g, "\n").trim().slice(0, max);
  const values = {
    title: s("title", 140), summary: s("summary", 320), body: s("body", 20000),
    pillar_id: /^\d+$/.test(body.pillar_id || "") ? Number(body.pillar_id) : null,
    art: ART[body.art] ? body.art : "islands",
    published_on: /^\d{4}-\d{2}-\d{2}$/.test(body.published_on || "") ? body.published_on : null,
    photo: s("photo", 200) || null, photo_alt: s("photo_alt", 300) || null,
    status: body.status === "published" ? "published" : "draft",
  };
  if (!values.title) errors.title = "Give the story a title.";
  if (!values.summary) errors.summary = "Write one or two sentences for the story cards and link previews.";
  if (!values.published_on || isNaN(Date.parse(values.published_on))) errors.published_on = "Choose the story's date.";
  if (values.pillar_id && !(await pool.query("select 1 from pillars where id = $1", [values.pillar_id])).rowCount) values.pillar_id = null;
  if (values.photo && !(await usablePhotos()).some((p) => p.file === values.photo)) {
    // Keep a photo the story already had even if it was hidden since; anything else must be usable.
    const had = body.id && (await pool.query("select 1 from updates where id = $1 and photo = $2", [body.id, values.photo])).rowCount;
    if (!had) errors.photo = "Choose a photo from the list.";
  }
  const np = photos.read(body);
  if (np.error) errors.np = np.error;
  return { values, newPhoto: np.values, errors };
}

async function saveStory(req, res, id) {
  const { values, newPhoto, errors } = await readForm({ ...req.body, id });
  const before = id ? await load(id) : null;
  if (id && !before) return res.redirect("/admin/content#stories");
  if (Object.keys(errors).length) return render(res, { ...(before || {}), ...values, id }, { errors, status: 400, upload: photos.keep(req.body) });
  const userId = req.session.user.id;
  const client = await pool.connect();
  let storyId = id;
  try {
    await client.query("begin");
    if (newPhoto) {
      await photos.create(newPhoto, { placement: "update", pillarId: values.pillar_id, userId }, client);
      values.photo = newPhoto.file;
      values.photo_alt = values.photo_alt || newPhoto.alt_text;
    }
    if (before) {
      const old = {}; FIELDS.forEach((k) => { old[k] = before[k]; });
      await versions.save("story", id, old, userId, null, client);
      await client.query(`update updates set title = $2, summary = $3, body = $4, pillar_id = $5, art = $6, published_on = $7,
          photo = $8, photo_alt = $9, status = $10, updated_by = $11, updated_at = now() where id = $1`,
        [id, values.title, values.summary, values.body, values.pillar_id, values.art, values.published_on, values.photo, values.photo_alt, values.status, userId]);
    } else {
      storyId = (await client.query(`insert into updates (title, summary, body, pillar_id, art, published_on, photo, photo_alt, status, created_by, updated_by)
          values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10) returning id`,
        [values.title, values.summary, values.body, values.pillar_id, values.art, values.published_on, values.photo, values.photo_alt, values.status, userId])).rows[0].id;
    }
    await client.query("commit");
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  const published = values.status === "published" && (!before || before.status !== "published");
  const unpublished = before && before.status === "published" && values.status !== "published";
  const changed = before ? FIELDS.filter((k) => String(before[k] ?? "") !== String(values[k] ?? "")) : FIELDS;
  await audit(req, published ? "publish" : unpublished ? "unpublish" : before ? "update" : "create", "updates", storyId,
    { title: values.title, changed: before ? changed : undefined, new_photo: newPhoto ? newPhoto.file : undefined });
  require("./public").refresh();
  let notice = values.status === "published"
    ? (published ? "Published. It's on Our Work, its pillar page and Home now." : "Saved. The live story is updated.")
    : "Saved as a draft. Only staff can see it (use Preview).";
  if (newPhoto && newPhoto.shows_children && !newPhoto.guardian_consent) notice += " The new photo shows children without recorded consent, so it stays hidden from the public until consent is recorded.";
  res.redirect(`/admin/stories/${storyId}?notice=${encodeURIComponent(notice)}`);
}

router.post("/new", requireRole("editor"), csrf, page((req, res) => saveStory(req, res, null)));
router.post("/:id(\\d+)", requireRole("editor"), csrf, page((req, res) => saveStory(req, res, Number(req.params.id))));

// Put back an earlier version (the current one is kept in the history first).
router.get("/", (req, res) => res.redirect("/admin/content#stories"));

router.post("/:id(\\d+)/restore/:vid(\\d+)", requireRole("editor"), csrf, page(async (req, res, next) => {
  const id = Number(req.params.id);
  const [story, v] = await Promise.all([load(id), versions.get("story", id, req.params.vid)]);
  if (!story || !v) return next();
  const d = v.data, old = {}; FIELDS.forEach((k) => { old[k] = story[k]; });
  await versions.save("story", id, old, req.session.user.id, `Before restoring the version from ${new Date(v.saved_at).toISOString().slice(0, 16).replace("T", " ")}`);
  await pool.query(`update updates set title = $2, summary = $3, body = $4, pillar_id = $5, art = $6, published_on = $7,
      photo = $8, photo_alt = $9, status = $10, updated_by = $11, updated_at = now() where id = $1`,
    // Restoring brings back the wording and photo, not the publish setting: a live story stays live.
    [id, d.title, d.summary, d.body || "", d.pillar_id, d.art || "islands", d.published_on, d.photo, d.photo_alt, story.status, req.session.user.id]);
  await audit(req, "restore", "updates", id, { title: d.title, version: v.id });
  require("./public").refresh();
  res.redirect(`/admin/stories/${id}?notice=${encodeURIComponent(`Restored that version. It's still ${story.status === "published" ? "published" : "a draft"}. The version before it is in the history if you need it back.`)}`);
}));

router.post("/:id(\\d+)/delete", requireRole("admin"), csrf, page(async (req, res, next) => {
  const story = await load(req.params.id);
  if (!story) return next();
  const old = {}; FIELDS.forEach((k) => { old[k] = story[k]; });
  await versions.save("story", story.id, old, req.session.user.id, "Deleted");
  await pool.query("delete from updates where id = $1", [story.id]);
  await audit(req, "delete", "updates", story.id, { title: story.title });
  require("./public").refresh();
  res.redirect(`/admin/content?notice=${encodeURIComponent(`Deleted the story "${story.title}".`)}#stories`);
}));

module.exports = router;
