// Public site for donors, funders and partners.
// Every page reads its content from the database, so staff can change it without a developer.
const express = require("express");
const { randomUUID } = require("node:crypto");
const { pool } = require("../db");
const photoGate = require("../lib/photoGate");
const path = require("path");
const fs = require("fs");
const { csrf, sessionSecret } = require("../lib/auth");
const inq = require("../lib/inquiries");
const share = require("../lib/share");
const mailer = require("../lib/mailer");
const { presets, designations, defaultDesignation, selection } = require("../lib/donation-selection");
const payments = require("../lib/payments");
const siteTextLib = require("../lib/siteText");
const social = require("../lib/social");

const router = express.Router();

const CONTACT_CELEBRATIONS = {
  volunteer: "Let’s make a difference!",
  business: "Let’s work together!",
  funder: "Let’s work together!",
  university: "Thank you for getting in touch!",
};

// Site text (mission, history...) as { key: value }, shared by many pages.
async function siteText() {
  const { rows } = await pool.query("select key, value from site_text");
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}

// Wrap async handlers so a database error shows the error page instead of hanging.
const page = (fn) => (req, res, next) => fn(req, res, next).catch(next);

// Cache the site text and the links used by the pillar pages for a minute.
let chrome = { at: 0, pillars: [], text: {} };
router.use(page(async (req, res, next) => {
  if (Date.now() - chrome.at > 60 * 1000) {
    const [pillars, text, nav, hidden, styles] = await Promise.all([
      pool.query("select id, slug, name, icon, subtitle from pillars order by sort_order"),
      siteText(),
      // Pages built in Admin > Pages & stories that should appear in the header or footer.
      pool.query(`select slug, coalesce(nullif(nav_label, ''), title) as label, nav from pages
                  where status = 'published' and nav <> 'none' order by sort_order, title`).catch(() => ({ rows: [] })),
      // Photos the site must not show: children without a guardian's consent, or withdrawn.
      pool.query("select file from photos where status <> 'published' or (shows_children and not guardian_consent)"),
      pool.query("select scope, selector, bg, fg, extract(epoch from updated_at)::bigint as at from site_styles order by scope, selector").catch(() => ({ rows: [] })),
    ]);
    chrome = { at: Date.now(), pillars: pillars.rows, text, nav: nav.rows, hidden: new Set(hidden.rows.map((r) => r.file)),
               styles: styles.rows, stylesAt: styles.rows.length ? Math.max(...styles.rows.map((r) => Number(r.at))) + "-" + styles.rows.length : null };
  }
  res.locals.navPillars = chrome.pillars;
  res.locals.site = chrome.text;
  // t("page.key", "default wording"): any wording on the public pages, editable in Admin > Site.
  const text = chrome.text;
  // A value saved as hidden hides its element; **bold** and [links] work (lib/siteText.js finish()).
  res.locals.t = (key, fallback) => (Object.prototype.hasOwnProperty.call(text, key) ? siteTextLib.mark(text[key]) : fallback);
  // Visual editor: Admin > Pages & stories shows the site in a frame at ?edit=1, where each
  // editable piece of wording can be clicked (public/js/visual-frame.js).
  const role = req.session && req.session.user && req.session.user.role;
  const editing = req.method === "GET" && req.query.edit === "1" && ["viewer", "editor", "admin"].includes(role);
  // Database text and shared site text, printed with e(table, row, col) and ts(key); in edit
  // mode they're marked so they can be clicked too. `shown` = the part of the value displayed.
  res.locals.e = (table, row, col, shown) => {
    const val = shown !== undefined ? shown : row && row[col];
    if (!editing || !row || row.id == null || val == null || val === "" || !(siteTextLib.DB_EDIT[table] && siteTextLib.DB_EDIT[table].cols[col])) return val;
    return siteTextLib.editMark(`db.${table}.${row.id}.${col}`, String(val), false);
  };
  res.locals.ts = (key, shown) => {
    const val = shown !== undefined ? shown : text[key];
    if (!editing || val == null || val === "" || siteTextLib.SHARED_NO_EDIT.has(key)) return val;
    return siteTextLib.editMark(`shared.${key}`, String(val), false);
  };
  if (editing) {
    const keys = siteTextLib.editableKeys();
    res.locals.t = (key, fallback) => {
      const has = Object.prototype.hasOwnProperty.call(text, key);
      // Shared rows written as t("key", "default") (no page prefix), e.g. the home stories heading.
      if (!key.includes(".")) {
        const val = has ? text[key] : fallback;
        return key === "core_values" || siteTextLib.SHARED_NO_EDIT.has(key) || !val ? val : siteTextLib.editMark(`shared.${key}`, val, false);
      }
      if (!keys.has(key)) return has ? siteTextLib.mark(text[key]) : fallback;
      const hidden = has && text[key] === "";
      return siteTextLib.editMark(key, hidden || !has ? fallback : siteTextLib.mark(text[key]), hidden);
    };
    const csp = String(res.getHeader("Content-Security-Policy") || "");
    if (csp) res.setHeader("Content-Security-Policy", csp.replace("frame-ancestors 'none'", "frame-ancestors 'self'"));
    res.setHeader("X-Frame-Options", "SAMEORIGIN");
    res.setHeader("Cache-Control", "no-store");
  }
  res.locals.customNav = chrome.nav || [];
  // photo("file.jpg", "fallback.jpg"): the file, or the fallback when it can't be shown.
  const hiddenPhotos = chrome.hidden || new Set();
  res.locals.photo = (file, fallback) => (hiddenPhotos.has(file) ? fallback : file);
  // Link previews (Facebook, messages) must follow the same rule: drop a preview image whose
  // source photo was withdrawn or shows children without consent; the default one is used.
  const render = res.render.bind(res);
  res.render = (view, locals, cb) => {
    const og = locals && locals.ogImage;
    if (og) {
      const source = OG_SOURCE[og] || (og.startsWith("/img/photos/") ? og.slice(12) : null);
      if (source && hiddenPhotos.has(source)) locals = { ...locals, ogImage: null };
    }
    if (typeof locals === "function") { cb = locals; locals = {}; }
    if (cb) return render(view, locals, cb);
    return render(view, locals, (err, html) => {
      if (err) return req.next(err);
      html = siteTextLib.finish(html, { edit: editing });
      // Colors chosen in the visual editor: the page's path on <html> so rules can target one page.
      html = html.replace("<html lang=\"en\">", `<html lang="en" data-path="${pagePath(req.path)}">`);
      if (chrome.stylesAt) html = html.replace("</head>", `<link rel="stylesheet" href="/site-styles.css?v=${chrome.stylesAt}"></head>`);
      if (editing) html = html.replace("</body>", `<link rel="stylesheet" href="/css/visual-frame.css?v=${req.app.locals.v}"><script src="/js/visual-frame.js?v=${req.app.locals.v}"></script></body>`);
      res.send(html);
    });
  };
  next();
}));
// ---- Colors from the visual editor ------------------------------------------------------------
const pagePath = (p) => (String(p || "/").replace(/\/+$/, "") || "/").replace(/[^A-Za-z0-9/_.-]/g, "");
// Only simple selectors are stored (tags, #ids, .classes, :nth-of-type(n), >), checked on save too.
const SAFE_SELECTOR = /^(?:[a-z][a-z0-9]*|[#.][A-Za-z_][A-Za-z0-9_-]*|:nth-of-type\(\d{1,3}\)|\s*>\s*|\s)+$/;
function stylesCss(rows) {
  const TEXT = ":is(h1,h2,h3,h4,h5,h6,p,li,span,strong,em,small,figcaption,label,dt,dd,blockquote,.eyebrow,a:not(.btn)):not(.btn):not(.btn *)";
  return rows.filter((r) => SAFE_SELECTOR.test(r.selector) && (r.scope === "*" || /^\/[A-Za-z0-9/_.-]*$/.test(r.scope))).map((r) => {
    const sel = (r.scope === "*" ? "" : `html[data-path="${r.scope}"] `) + r.selector;
    const out = [];
    if (r.bg) out.push(`${sel} { background-color: ${r.bg} !important; background-image: none !important; }`);
    if (r.fg) out.push(`${sel}, ${sel} ${TEXT} { color: ${r.fg} !important; }`);
    return out.join("\n");
  }).join("\n");
}
router.get("/site-styles.css", (req, res) => {
  res.type("text/css").set("Cache-Control", "public, max-age=31536000, immutable").send(stylesCss(chrome.styles || []));
});
router.SAFE_SELECTOR = SAFE_SELECTOR;
router.pagePath = pagePath;

// The photo each 1200x630 link-preview crop in public/img/og was cut from.
const OG_SOURCE = {
  "/img/og/office-team.jpg": "about-office-team.jpg",
  "/img/og/field-officers.jpg": "about-field-officers.jpg",
  "/img/og/business-class.jpg": "g-business-class.jpg",
  "/img/og/wash-station.jpg": "g-wash-station.jpg",
  "/img/og/bathroom.jpg": "g-new-bathroom.jpg",
  "/img/og/water-tanks.jpg": "g-water-tank-team.jpg",
  "/img/og/home-repair.jpg": "g-home-construction.jpg",
};
// Admin > Site calls this after a save so the change shows at once instead of within a minute.
router.refresh = () => { chrome.at = 0; photoGate.bust(); };
photoGate.setOgSources(OG_SOURCE);

// Photos and PDFs uploaded in the admin (lib/files.js). Built-in files in public/ are served
// first by express.static; these routes only run when no such file exists. A withdrawn
// uploaded photo, or one showing children without consent, is only shown to signed-in staff.
router.get("/img/photos/:name([a-z0-9][a-z0-9._-]+)", page(async (req, res, next) => {
  const f = await require("../lib/files").get(req.params.name);
  const staff = req.session && req.session.user && req.session.user.role !== "field";
  if (!f || f.kind !== "photo") {
    // A built-in photo the gate held back (withdrawn, or children without consent): staff only.
    const disk = path.join(__dirname, "..", "public", "img", "photos", req.params.name);
    if (staff && fs.existsSync(disk)) { res.set("Cache-Control", "private, no-store"); return res.sendFile(disk); }
    return next();
  }
  if (!staff && res.locals.photo(f.name, null) === null) return next();
  res.set({ "Content-Type": f.mime, "Cache-Control": staff ? "private, no-store" : "public, max-age=604800" });
  res.end(f.bytes);
}));
router.get("/img/og/:name([a-z0-9][a-z0-9._-]+)", (req, res, next) => {
  // A link-preview copy of a held-back photo: staff only (the gate skipped the static file).
  const disk = path.join(__dirname, "..", "public", "img", "og", req.params.name);
  const staff = req.session && req.session.user && req.session.user.role !== "field";
  if (staff && fs.existsSync(disk)) { res.set("Cache-Control", "private, no-store"); return res.sendFile(disk); }
  next();
});
router.get("/files/:name([a-z0-9][a-z0-9._-]+\\.pdf)", page(async (req, res, next) => {
  const f = await require("../lib/files").get(req.params.name);
  if (!f || f.kind !== "document") return next();
  res.set({ "Content-Type": f.mime, "Cache-Control": "public, max-age=86400", "Content-Disposition": `inline; filename="${f.name}"` });
  res.end(f.bytes);
}));

// Inquiry types offered on Get Involved; each path ends at the contact form with the type set.
const INQUIRY_PATHS = [
  { type: "university", title: "Universities", cta: "See the project board", href: "/university-projects", icon: "cap", body: "Bring a student team to a real problem on our University Project Board, with funding released at milestones." },
  { type: "business", title: "Businesses", cta: "Start as a business", icon: "briefcase", body: "Partner on a community business, offer expertise or mentoring, or donate equipment and services." },
  { type: "funder", title: "Sponsor a project", cta: "Talk about a project", icon: "heart", body: "Foundations, families, and congregations can fund a whole water system, home repair, or school term, and get reports from that exact project." },
];

// Headline numbers for Home, from approved field entries (projects with results,
// people served) and SRCA businesses (local jobs), with the date of the newest entry.
async function headline() {
  const { rows } = await pool.query(`select
      (select count(distinct fe.project_id) from field_entries fe where fe.review_status = 'approved')::int as projects,
      (select coalesce(sum(fe.people_served), 0) from field_entries fe where fe.review_status = 'approved')::int as people_served,
      (select coalesce(sum(people_employed), 0) from businesses)::int as jobs,
      (select max(entry_date) from field_entries where review_status = 'approved') as as_of`);
  return rows[0];
}

// Photos for Home's "Success stories" collage and "Our team" section. Only photos whose
// consent is recorded and still published are used, so a withdrawn photo disappears from
// Home too. The preferred photos come first; if one is withdrawn, another takes its place.
const STORY_PHOTOS = ["g-water-tank-team.jpg", "g-home-after.jpg", "g-business-class.jpg"];
const TEAM_PHOTOS = ["about-office-team.jpg", "about-field-officers.jpg"];
const publishedPhotos = (preferred, placement, count) => pool.query(
  `select file, alt_text from photos
   where status = 'published' and placement = $2 and (not shows_children or guardian_consent)
   order by array_position($1::text[], file) nulls last, sort_order
   limit $3`, [preferred, placement, count]);

// Stories the public may see: published, dated today or earlier. A story's photo is left out
// (its illustration shows instead) when that photo is withdrawn or shows children without consent.
const STORY_LIVE = "u.status = 'published' and u.published_on <= current_date";
const STORY_PHOTO = `case when sp.id is null or (sp.status = 'published' and (not sp.shows_children or sp.guardian_consent))
  then u.photo end as photo`;
async function newsUpdates(limit, pillarId = null) {
  const { rows } = await pool.query(`select u.id, u.title, u.summary, u.art, u.photo_alt, ${STORY_PHOTO}, p.name as pillar_name, p.slug as pillar_slug
    from updates u left join pillars p on p.id = u.pillar_id left join photos sp on sp.file = u.photo
    where ${STORY_LIVE} and ($2::int is null or u.pillar_id = $2)
    order by u.published_on desc, u.id desc limit $1`, [limit, pillarId]);
  // Story pages are keyed by title, so look up all live titles to link each card correctly.
  const slugs = new Set((await publishedStories()).map((s) => s.slug));
  return rows.map((u) => ({ ...u, storyUrl: slugs.has(slugify(u.title)) ? `/stories/${slugify(u.title)}` : null }));
}

router.get("/", page(async (req, res) => {
  const [text, pillars, stats, storyPhotos, teamPhotos] = await Promise.all([
    siteText(),
    pool.query("select id, slug, name, subtitle, summary, goal_statement, icon, theme from pillars order by sort_order"),
    headline(),
    publishedPhotos(STORY_PHOTOS, "gallery", 3),
    publishedPhotos(TEAM_PHOTOS, "about", 2),
  ]);
  const latestStory = (await newsUpdates(1))[0] || null;
  res.render("home", { title: null, text, pillars: pillars.rows, stats, storyPhotos: storyPhotos.rows, teamPhotos: teamPhotos.rows, latestStory });
}));

router.get("/about", page(async (req, res) => {
  const [text, people, partners, photos] = await Promise.all([
    siteText(),
    pool.query("select id, name, title, bio, group_name, email from people order by group_name, sort_order"),
    pool.query("select id, name, kind, website, since_year from partners order by name"),
    pool.query("select id, file, alt_text, caption from photos where placement = 'about' and status = 'published' and (not shows_children or guardian_consent) order by sort_order"),
  ]);
  res.render("about", { title: "About", ogImage: "/img/og/office-team.jpg", text, people: people.rows, partners: partners.rows, photos: photos.rows });
}));

router.get("/staff", page(async (req, res) => {
  const { rows } = await pool.query(`select id, file, alt_text, caption from photos
    where file = 'about-founders.jpg' and placement = 'about' and status = 'published'
      and (not shows_children or guardian_consent) limit 1`);
  res.render("staff", {
    title: "Meet the team",
    ogImage: rows[0] ? `/img/photos/${rows[0].file}` : null,
    founderPhoto: rows[0] || null,
  });
}));

router.get("/our-work", page(async (req, res) => {
  const [pillars, projects, updates] = await Promise.all([
    pool.query(`select p.id, p.slug, p.name, p.subtitle, p.summary, p.goal_statement, p.icon, p.theme, count(pr.id)::int as project_count
                from pillars p left join projects pr on pr.pillar_id = p.id
                group by p.id order by p.sort_order`),
    pool.query(`select pr.id, pr.name, pr.province, p.slug as pillar_slug from projects pr join pillars p on p.id = pr.pillar_id
                where pr.status <> 'planned' order by pr.started_on desc nulls last limit 5`),
    newsUpdates(3),
  ]);
  res.render("work", { title: "Our work", ogImage: "/img/og/where-we-work.jpg", pillars: pillars.rows, projects: projects.rows, updates });
}));

router.get("/our-work/:slug", page(async (req, res, next) => {
  const { rows } = await pool.query("select * from pillars where slug = $1", [req.params.slug]);
  if (!rows[0]) return next();
  const pillar = rows[0];
  const [projects, results, photos, stories] = await Promise.all([
    pool.query(`select pr.id, pr.name, pr.province, pr.summary, pr.status, pr.started_on, photo.client_uuid as photo
                from projects pr
                left join lateral (
                  select ph.client_uuid
                  from field_entries fe join field_photos ph on ph.entry_uuid = fe.client_uuid
                  where fe.project_id = pr.id and fe.review_status = 'approved'
                    and ph.complete and nullif(btrim(ph.storage_key), '') is not null
                  order by fe.entry_date desc, fe.id desc, ph.id
                  limit 1
                ) photo on true
                where pr.pillar_id = $1 order by pr.status, pr.name`, [pillar.id]),
    recentResults(5, pillar.id),
    // Only published photos; a withdrawn photo disappears from the site immediately.
    pool.query("select id, file, alt_text, caption from photos where pillar_id = $1 and status = 'published' and placement = 'gallery' and (not shows_children or guardian_consent) order by sort_order", [pillar.id]),
    newsUpdates(6, pillar.id), // published stories for this pillar (the story editor says they show here)
  ]);
  res.render("pillar", { title: pillar.name, ogImage: PILLAR_OG[pillar.slug], pageDescription: pillar.summary, pillar, projects: projects.rows, results, photos: photos.rows, stories });
}));

// Link-preview photo for each pillar page (no children until guardian consent is confirmed).
const PILLAR_OG = { "basic-needs": "/img/og/bathroom.jpg", "job-creation": "/img/og/business-class.jpg" };
// 1200x630 link-preview crops (public/img/og) for the story photos, which are small.
const STORY_OG = { "update-water-tank.jpg": "/img/og/water-tanks.jpg", "update-home-repair.jpg": "/img/og/home-repair.jpg", "update-business-class.jpg": "/img/og/business-class.jpg" };

// ---- Stories: one shareable page per news story (the "updates" table) ----------------------
const slugify = (s) => String(s).toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
async function publishedStories() {
  const { rows } = await pool.query(`select u.id, u.title, u.summary, u.body, u.photo_alt, ${STORY_PHOTO}, u.published_on,
      p.slug as pillar_slug, p.name as pillar, p.icon as pillar_icon, p.summary as pillar_summary
    from updates u left join pillars p on p.id = u.pillar_id left join photos sp on sp.file = u.photo
    where ${STORY_LIVE}
    order by u.published_on desc, u.id desc`);

  // Each slug belongs to the newest published article with that title.
  const seen = new Set();
  return rows.flatMap((row) => {
    const slug = slugify(row.title);
    if (!slug || seen.has(slug)) return [];
    seen.add(slug);
    return [{ ...row, slug }];
  });
}

function relatedStories(stories, article) {
  const others = stories.filter((story) => story !== article);
  const samePillar = (story) => article.pillar_slug && story.pillar_slug === article.pillar_slug;
  return [...others.filter(samePillar), ...others.filter((story) => !samePillar(story))].slice(0, 3);
}

// Staff preview of any story, including drafts and scheduled ones (Admin > Stories > Preview).
router.get("/stories/preview/:id(\\d+)", page(async (req, res, next) => {
  const u = req.session && req.session.user;
  if (!u || u.role === "field") return next();
  // The photo follows the public rule too, so the preview shows exactly what visitors will see.
  const { rows } = await pool.query(`select u.id, u.title, u.summary, u.body, u.photo_alt, ${STORY_PHOTO}, u.published_on, u.status,
      u.published_on > current_date as scheduled, p.slug as pillar_slug, p.name as pillar, p.icon as pillar_icon, p.summary as pillar_summary
    from updates u left join pillars p on p.id = u.pillar_id left join photos sp on sp.file = u.photo where u.id = $1`, [req.params.id]);
  const story = rows[0];
  if (!story) return next();
  story.slug = slugify(story.title);
  if (story.status === "published" && !story.scheduled && (await publishedStories()).some((s) => s.id === story.id)) return res.redirect(`/stories/${story.slug}`);
  res.set("Cache-Control", "no-store");
  res.render("story", { title: story.title, story, more: [], preview: true, pageDescription: story.summary, ogType: "article" });
}));

router.get("/stories/:slug", page(async (req, res, next) => {
  const stories = await publishedStories();
  const story = stories.find((r) => r.slug === req.params.slug);
  if (!story) return next();
  res.render("story", {
    title: story.title, story, more: relatedStories(stories, story),
    pageDescription: story.summary, ogImage: STORY_OG[story.photo] || (story.photo ? `/img/photos/${story.photo}` : null), ogType: "article",
  });
}));

// Map data for the Impact page (written by Kevin for the original Impact Map page).
// The map is fed by APPROVED field entries only (brief: "fed by approved field app
// entries"). A project or business appears once it has at least one approved entry;
// pending and rejected entries never reach the public site.
// Pins use the project/business location, not the GPS of each visit, so no
// family's home is pinned. Pillars drive the filters, so new pillars just work.
async function mapData() {
  const [pillars, projects, businesses] = await Promise.all([
    pool.query("select slug, name from pillars order by sort_order, name"),
    pool.query(`select pr.id, pr.name, pr.province, pr.summary, pr.status, pr.started_on,
                       pr.latitude, pr.longitude, p.name as pillar, p.slug as pillar_slug,
                       agg.people_served, agg.last_update, latest.note as latest_note
                from projects pr
                join pillars p on p.id = pr.pillar_id
                join lateral (
                  select count(*) as n, coalesce(sum(fe.people_served), 0)::int as people_served,
                         max(fe.entry_date) as last_update
                  from field_entries fe
                  where fe.project_id = pr.id and fe.review_status = 'approved'
                ) agg on agg.n > 0
                left join lateral (
                  select fe.note from field_entries fe
                  where fe.project_id = pr.id and fe.review_status = 'approved' and fe.note is not null
                  order by fe.entry_date desc, fe.id desc limit 1
                ) latest on true
                where pr.latitude is not null and pr.longitude is not null
                order by p.sort_order, pr.name`),
    pool.query(`select b.id, b.name, b.province, b.what_it_does, b.people_employed, b.sustainability_pct,
                       b.started_on, b.latitude, b.longitude,
                       agg.last_update, latest.note as latest_note
                from businesses b
                join lateral (
                  select count(*) as n, max(fe.entry_date) as last_update
                  from field_entries fe
                  where fe.business_id = b.id and fe.review_status = 'approved'
                ) agg on agg.n > 0
                left join lateral (
                  select fe.note from field_entries fe
                  where fe.business_id = b.id and fe.review_status = 'approved' and fe.note is not null
                  order by fe.entry_date desc, fe.id desc limit 1
                ) latest on true
                where b.latitude is not null and b.longitude is not null
                order by b.name`),
  ]);
  // "As of" = the newest approved entry shown, not today's date.
  const dates = projects.rows.concat(businesses.rows).map((r) => r.last_update).filter(Boolean);
  const asOf = dates.length ? new Date(Math.max(...dates.map((d) => new Date(d).getTime()))) : null;
  return { pillars: pillars.rows, projects: projects.rows, businesses: businesses.rows, asOf };
}

// Latest approved results for the "Recent Project Results" table.
// Projects and SRCA businesses both appear; businesses have no pillar. Each row includes
// the first finished photo (if any), served by /impact/photo/:uuid.
async function recentResults(limit = 6, pillarId = null) {
  const { rows } = await pool.query(`
    with ranked_entries as (
      select fe.*, row_number() over (
        partition by case when $2::int is not null then fe.project_id end
        order by fe.entry_date desc, fe.id desc
      ) as result_rank
      from field_entries fe
      left join projects pr on pr.id = fe.project_id
      where fe.review_status = 'approved' and ($2::int is null or pr.pillar_id = $2)
    )
    select fe.id, fe.project_id, fe.business_id,
           coalesce(pr.name, b.name) as project, coalesce(pr.province, b.province) as province,
           fe.note, fe.entry_type, fe.people_served, fe.employees, fe.monthly_revenue::float8 as monthly_revenue,
           fe.entry_date, p.slug as pillar_slug, p.name as pillar, p.theme as pillar_theme,
           ph.client_uuid as photo, ph.n as photo_count
    from ranked_entries fe
    left join projects pr on pr.id = fe.project_id
    left join pillars p on p.id = pr.pillar_id
    left join businesses b on b.id = fe.business_id
    left join lateral (
      select (array_agg(x.client_uuid order by x.id))[1] as client_uuid, count(*)::int as n
      from field_photos x where x.entry_uuid = fe.client_uuid and x.complete
    ) ph on true
    where ($1::int is null or fe.result_rank <= $1) -- null = no limit: the Impact page shows them all
    order by fe.entry_date desc, fe.id desc`, [limit, pillarId]);
  return rows;
}

// Photos from APPROVED field entries only. Consent was recorded for every person shown
// when the photo was taken (children need a guardian's consent), and a photo disappears
// here as soon as its entry is no longer approved.
router.get("/impact/photo/:uuid", page(async (req, res, next) => {
  if (!/^[0-9a-f-]{36}$/i.test(req.params.uuid)) return next();
  const { rows } = await pool.query(`
    select p.storage_key, p.mime from field_photos p join field_entries e on e.client_uuid = p.entry_uuid
    where p.client_uuid = $1::uuid and p.complete and e.review_status = 'approved'`, [req.params.uuid]);
  if (!rows[0]) return next();
  const data = await require("../lib/photoStore").get(rows[0].storage_key);
  if (!data) return next();
  res.set({ "Content-Type": rows[0].mime, "Cache-Control": "public, max-age=3600" }).send(data);
}));

router.get("/impact", page(async (req, res) => {
  const [map, results] = await Promise.all([
    mapData(),
    recentResults(null), // The Impact page filters and reveals all approved results client-side.
  ]);
  res.render("impact", { title: "Our impact", ...map, results, stats: await headline() });
}));

// The map now lives on the Impact page.
router.get("/impact-map", (req, res) => res.redirect(301, "/impact#projects-map"));

router.get("/our-businesses", page(async (req, res) => {
  const { rows } = await pool.query("select * from businesses order by started_on");
  res.render("businesses", { title: "Our businesses", ogImage: "/img/og/business-class.jpg", businesses: rows });
}));

router.get("/accountability", page(async (req, res) => {
  const [text, docs] = await Promise.all([
    siteText(),
    pool.query("select id, title, category, year, url from documents order by sort_order"),
  ]);
  res.render("accountability", { title: "Accountability", ogImage: "/img/og/field-officers.jpg", text, documents: docs.rows });
}));

// ---- Get Involved and giving --------------------------------------------------------------
async function activeCampaign() {
  const { rows } = await pool.query(`select c.*, pr.name as project from campaigns c left join projects pr on pr.id = c.project_id
    where c.active and (c.ends_on is null or c.ends_on >= current_date) order by c.updated_at desc limit 1`);
  return rows[0] || null;
}

// The giving range on the contact form that matches a gift amount.
const rangeFor = (amount) => (amount < 100 ? "under_100" : amount < 500 ? "100_499" : amount < 1000 ? "500_999"
  : amount < 5000 ? "1000_4999" : amount < 25000 ? "5000_24999" : "25000_plus");

// Get Involved: ways to partner, the current goal, and giving.
// University Project Board (routes/university.js).
router.use("/university-projects", require("./university"));

router.get("/get-involved", page(async (req, res) => {
  const [campaign, text] = await Promise.all([activeCampaign(), siteText()]);
  res.render("get-involved", {
    title: "Get involved", ogImage: "/img/og/wash-station.jpg", paths: INQUIRY_PATHS,
    campaign, text, presets, designations,
    values: { amount: "75", custom: "", frequency: "one_time", designation: defaultDesignation },
    errors: {}, min: payments.MIN_DOLLARS, max: payments.MAX_DOLLARS,
    pageDescription: "Partner with SR&C or give to fund clean water, safe homes, schooling, and local jobs in the Solomon Islands. See exactly what every gift achieves.",
  });
}));

// The old Give page is now the giving section of Get Involved. Links already out there
// (Facebook posts and the Page button, emails, printed material) keep working.
router.get("/give", (req, res) => {
  const q = req.originalUrl.indexOf("?");
  res.redirect(301, "/get-involved" + (q >= 0 ? req.originalUrl.slice(q) : "") + "#give");
});

// ---- Online giving: choose a gift here, pay on Stripe's secure page (lib/payments.js) -------
const donationDemoMode = process.env.DONATION_DEMO_MODE === "true";

function renderDonate(res, opts, values, errors, status = 200) {
  res.status(status).render("donate", {
    title: "Give online", goalLink: false, ...opts, values, errors, presets, designations,
    goalSteps: require("../lib/goalSteps").forCampaign(opts.campaign),
    online: payments.configured(), testMode: payments.testMode(), demoMode: donationDemoMode,
    min: payments.MIN_DOLLARS, max: payments.MAX_DOLLARS,
    pageDescription: "Give online to Solomon Rise & Care: once or monthly, by card, Apple Pay, or Google Pay.",
    ogImage: "/img/og/wash-station.jpg",
  });
}

router.get("/give/donate", page(async (req, res) => {
  const campaign = await activeCampaign();
  const toGoal = campaign && req.query.campaign === String(campaign.id);
  const values = selection({
    amount: "75", frequency: "one_time", designation: defaultDesignation, ...req.query,
  });
  // Old gift-option links still prefill the amount without selecting a designation.
  if (!req.query.amount && typeof req.query.level === "string" && /^\d{1,10}$/.test(req.query.level)) {
    const { rows } = await pool.query("select amount from giving_levels where id::bigint = $1 and active", [req.query.level]);
    if (rows[0]) {
      const amount = String(Number(rows[0].amount));
      values.amount = presets.includes(amount) ? amount : "other";
      if (values.amount === "other") values.custom = amount;
    }
  }
  const { errors } = validateSelection(values);
  if (values.amount === "other" && !values.custom && req.query.custom === undefined) delete errors.amount;
  res.set("Cache-Control", "no-store");
  // The current goal is shown with its progress, and a gift counts toward it unless the donor
  // unticks that (or the link says campaign=none).
  renderDonate(res, { campaign, goalLink: toGoal, canceled: req.query.canceled === "1" }, {
    ...values, campaign: campaign && req.query.campaign !== "none" ? String(campaign.id) : "", cover: "yes",
  }, errors, Object.keys(errors).length ? 400 : 200);
}));

// At most 8 payment pages per visitor per 10 minutes (slows down stolen-card testing).
const checkoutTries = new Map();
function checkoutLimit(req) {
  const now = Date.now();
  const recent = (checkoutTries.get(req.ip) || []).filter((t) => now - t < 10 * 60 * 1000);
  if (recent.length >= 8) return false;
  recent.push(now);
  checkoutTries.set(req.ip, recent);
  return true;
}

function donationValues(b) {
  return {
    ...selection(b), campaign: String(b.campaign || ""),
    cover: b.cover === "yes" ? "yes" : "",
    name: String(b.name || "").trim(), email: String(b.email || "").trim(), newsletter: b.newsletter === "yes" ? "yes" : "",
  };
}

function donationDollars(values) {
  if (values.amount !== "other" && !presets.includes(values.amount)) return null;
  const raw = values.amount === "other" ? values.custom : values.amount;
  if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(raw)) return null;
  const dollars = Number(raw.replace(/[$,]/g, ""));
  if (dollars < payments.MIN_DOLLARS || dollars > payments.MAX_DOLLARS) {
    return null;
  }
  return dollars;
}

const donationAmountError = `Choose an amount from $${payments.MIN_DOLLARS} to $${payments.MAX_DOLLARS.toLocaleString("en-US")}. For a larger gift, please contact us.`;

function validateSelection(values) {
  const errors = {};
  const dollars = donationDollars(values);
  if (dollars === null) errors.amount = donationAmountError;
  if (!["one_time", "monthly"].includes(values.frequency)) errors.frequency = "Choose a donation frequency.";
  if (!Object.hasOwn(designations, values.designation)) errors.designation = "Choose a designation preference.";
  return { errors, amountCents: dollars === null ? null : Math.round(dollars * 100) };
}

router.post("/give/donate/demo", csrf, page(async (req, res, next) => {
  if (!donationDemoMode) return next();
  const values = donationValues(req.body);
  const { errors, amountCents } = validateSelection(values);
  // Same checks as a real gift, so a stray or empty submit doesn't record a demo gift.
  if (!values.name || values.name.length > 120) errors.name = "Enter your name.";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email) || values.email.length > 200) errors.email = "Enter a valid email so we can send your receipt.";
  const campaign = await activeCampaign();
  if (Object.keys(errors).length) return renderDonate(res, { campaign }, values, errors, 400);

  const id = randomUUID();
  req.session.demoDonationId = id;
  // Record the practice gift so staff see it under Admin > Donations (marked "demo"). It's
  // test mode (livemode false), so it never counts toward goals or real totals, makes no
  // contact and sends no email.
  if (checkoutLimit(req)) {
    const campaignId = campaign && values.campaign === String(campaign.id) ? campaign.id : null;
    await pool.query(`insert into donations (amount_cents, fee_cover_cents, frequency, status, donor_name, donor_email, newsletter,
        designation, campaign_id, checkout_session_id, payment_intent_id, livemode, paid_at, referral_source)
      values ($1, $2, $3, 'paid', $4, $5, false, $6, $7, $8, 'demo', false, now(), $9)`,
      [amountCents, values.cover ? payments.feeCover(amountCents) : 0, values.frequency, values.name.slice(0, 120), values.email,
       values.designation, campaignId, `demo_${id}`,
       social.SOURCES.includes(req.session && req.session.ref) ? req.session.ref : null]);
  }
  return req.session.save((err) => {
    if (err) return next(err);
    res.redirect(303, `/give/thanks?demo=${id}`);
  });
}));

router.post("/give/donate", csrf, page(async (req, res) => {
  const opts = { campaign: await activeCampaign() };
  const values = donationValues(req.body);
  if (donationDemoMode) {
    return renderDonate(res, opts, values, { form: "Secure payment is unavailable in demo mode. Use Simulate successful donation to continue." }, 400);
  }

  const { errors, amountCents } = validateSelection(values);
  if (!values.name || values.name.length > 120) errors.name = "Enter your name.";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email) || values.email.length > 200) {
    errors.email = "Enter a valid email so we can send your receipt.";
  }
  if (req.body.demo === "1") {
    errors.form = "Demo mode has ended. Please review the form before submitting again.";
  } else if (!payments.configured()) {
    errors.form = "Online card payments are still being set up, so nothing was charged. Contact us about your gift, and we’ll explain how to give.";
  }
  if (!Object.keys(errors).length && !checkoutLimit(req)) errors.form = "Too many attempts. Please wait a few minutes and try again.";
  if (Object.keys(errors).length) return renderDonate(res, opts, values, errors, 400);

  const campaign = opts.campaign && values.campaign === String(opts.campaign.id) ? opts.campaign : null;
  try {
    const url = await payments.startCheckout({
      amountCents, feeCoverCents: values.cover ? payments.feeCover(amountCents) : 0, frequency: values.frequency,
      name: values.name, email: values.email, newsletter: !!values.newsletter,
      designation: values.designation, campaignId: campaign ? campaign.id : null,
      campaignTitle: campaign?.title,
      referral: social.SOURCES.includes(req.session && req.session.ref) ? req.session.ref : null,
    }, { siteUrl: res.locals.siteUrl });
    res.redirect(303, url);
  } catch (err) {
    console.error("Stripe checkout failed:", err.message);
    renderDonate(res, opts, values, { form: "We couldn’t open the payment page just now. Nothing was charged. Please try again in a minute." }, 502);
  }
}));

router.get("/give/thanks", page(async (req, res) => {
  res.set("Cache-Control", "no-store");
  if (req.query.demo !== undefined) {
    const id = req.query.demo;
    if (!donationDemoMode || typeof id !== "string" || id !== req.session.demoDonationId) {
      return res.redirect(303, "/give/donate");
    }
    return res.render("donate-thanks", {
      title: "Thank you", d: null, demo: true,
      celebration: { id: "demo-donation-" + id, variant: "donation", message: "Thank you!" },
    });
  }
  const text = await siteText();
  const id = String(req.query.session_id || "");
  const d = /^cs_[A-Za-z0-9_]+$/.test(id) ? await payments.confirmSession(id, { orgEmail: text.contact_email, siteUrl: res.locals.siteUrl }) : null;
  res.render("donate-thanks", {
    title: "Thank you", d, demo: false, dollars: payments.dollars,
    celebration: d?.status === "paid"
      ? { id: `donation-${d.id}`, variant: "donation", message: "Thank you!" }
      : null,
  });
}));

// Stripe's report of each payment. Signed with the webhook secret (Admin > Donations); needs the raw body.
router.post("/give/stripe-webhook", express.raw({ type: "*/*", limit: "1mb" }), async (req, res) => {
  const raw = Buffer.isBuffer(req.body) ? req.body.toString("utf8") : "";
  if (!payments.verifySignature(raw, req.get("stripe-signature"), payments.webhookSecret())) {
    return res.status(400).send("Bad signature");
  }
  try {
    const event = JSON.parse(raw);
    const text = await siteText();
    const result = await payments.handleEvent(event, { orgEmail: text.contact_email, siteUrl: res.locals.siteUrl });
    res.json({ received: true, result });
  } catch (err) {
    console.error("Stripe webhook failed:", err.message);
    res.status(500).send("Error"); // Stripe retries for up to 3 days
  }
});

// ---- Shareable result pages: one per approved field entry --------------------------------
router.get("/impact/updates/:id", page(async (req, res, next) => {
  const fieldUpdate = await share.approvedEntry(req.params.id);
  if (!fieldUpdate) return next();
  const stories = await publishedStories();
  const location = [fieldUpdate.project, fieldUpdate.province].filter(Boolean).join(", ");
  res.render("update", {
    title: share.title(fieldUpdate), fieldUpdate, more: relatedStories(stories, fieldUpdate),
    headlineText: share.headline(fieldUpdate),
    pageDescription: (fieldUpdate.note || `An update from ${location}.`).slice(0, 200),
    ogImage: fieldUpdate.photos.length ? `/impact/photo/${fieldUpdate.photos[0]}` : null,
    ogType: "article",
  });
}));

// ---- Unsubscribe from newsletters (link in every newsletter; no login needed) ------------
// GET shows a button; POST unsubscribes. Mail apps' one-click unsubscribe also POSTs here.
router.get("/unsubscribe/:id/:token", page(async (req, res, next) => {
  if (!(await mailer.checkUnsubscribe(req.params.id, req.params.token))) return next();
  res.render("unsubscribe", { title: "Unsubscribe", done: false, action: req.originalUrl });
}));
router.post("/unsubscribe/:id/:token", page(async (req, res, next) => {
  if (!(await mailer.checkUnsubscribe(req.params.id, req.params.token))) return next();
  await pool.query("update contacts set newsletter = false, newsletter_confirmed_at = null, unsubscribed_at = coalesce(unsubscribed_at, now()), updated_at = now() where id = $1", [Number(req.params.id)]);
  if (req.body["List-Unsubscribe"] === "One-Click") return res.status(200).send("Unsubscribed");
  res.render("unsubscribe", { title: "Unsubscribed", done: true, action: null });
}));

// ---- Confirm newsletter sign-up (double opt-in; link in the confirmation email) ------------
// GET shows a button and POST confirms, so email link scanners can't confirm on someone's behalf.
router.get("/newsletter/confirm/:id/:token", page(async (req, res, next) => {
  if (!(await mailer.checkConfirm(req.params.id, req.params.token))) return next();
  res.render("newsletter-confirm", { title: "Confirm update emails", done: false, action: req.originalUrl });
}));
router.post("/newsletter/confirm/:id/:token", page(async (req, res, next) => {
  if (!(await mailer.checkConfirm(req.params.id, req.params.token))) return next();
  await pool.query(`update contacts set newsletter = true, newsletter_confirmed_at = now(), unsubscribed_at = null, updated_at = now()
    where id = $1`, [Number(req.params.id)]);
  res.render("newsletter-confirm", { title: "You’re signed up", done: true, action: null });
}));

// ---- Contact form (brief: "Inquiry form"; saved into the lite CRM, see lib/inquiries.js) ----
// The IP hash key is the app's session secret, so hashed addresses can't be reversed.
let ipKey;
const ipHashKey = async () => ipKey || (ipKey = await sessionSecret());

async function renderContact(req, res, { values = {}, errors = {}, formError = "", status = 200 } = {}) {
  const [contacts, pillars, text] = await Promise.all([
    pool.query("select id, name, title, email from people where group_name = 'contact' order by sort_order"),
    pool.query("select id, name from pillars order by sort_order"),
    siteText(),
  ]);
  // Where the visitor came from (only paths on this site), saved as the inquiry's source page.
  let source = values.source_page || "";
  if (!source) {
    try { const ref = new URL(req.get("referer") || ""); if (ref.host === req.get("host")) source = ref.pathname + ref.search; } catch (e) { /* no referer */ }
  }
  res.status(status).render("contact", {
    title: "Contact", contacts: contacts.rows, pillars: pillars.rows, text, inq,
    values: { source_page: source || "/contact", ...values }, errors, formError,
    // After a failed submit the visitor has already spent time on the form, so don't let the
    // "too fast" bot check trip when they fix one field and resend.
    started: Date.now() - (Object.keys(errors).length || formError ? inq.MIN_FILL_MS : 0),
  });
}

router.get("/contact", page(async (req, res) => {
  // ?type=donor (from Get Involved and the menu) pre-selects the inquiry type.
  const type = inq.keys(inq.TYPES).includes(req.query.type) ? req.query.type : "";
  const values = { inquiry_type: type };
  // ?give=<giving level id> (from the Give page) fills in the gift they chose.
  if (/^\d+$/.test(req.query.give || "")) {
    const g = (await pool.query("select amount, title, pillar_id from giving_levels where id = $1 and active", [Number(req.query.give)])).rows[0];
    if (g) {
      Object.assign(values, { inquiry_type: "donor", giving_range: rangeFor(g.amount), support: ["funding"],
        pillars: g.pillar_id ? [g.pillar_id] : [],
        message: `I'd like to give $${g.amount} (${g.title}). Please tell me the best way to send it.` });
    }
  }
  await renderContact(req, res, { values });
}));

router.post("/contact", csrf, page(async (req, res) => {
  // Bots: answer exactly like a success so they learn nothing, but save nothing.
  const spam = inq.spamReason(req.body);
  if (spam) { console.log(`inquiry: dropped a submission as spam (${spam})`); return res.redirect(303, "/contact/thanks"); }

  const ipHash = inq.hashIp(req.ip, await ipHashKey());
  if (await inq.isRateLimited(ipHash)) {
    return renderContact(req, res, { values: req.body, status: 429,
      formError: "We’ve received several messages from your network in the last hour. Please wait a little and try again, or email us directly." });
  }

  const pillarIds = (await pool.query("select id from pillars")).rows.map((r) => r.id);
  const { values, errors } = inq.validate(req.body, pillarIds);
  if (Object.keys(errors).length) return renderContact(req, res, { values, errors, status: 422 });

  const text = await siteText();
  // Credit the inquiry to Facebook/Instagram/LinkedIn when the visitor arrived from there (lib/social.js).
  const referral = social.SOURCES.includes(req.session && req.session.ref) ? req.session.ref : null;
  const saved = await inq.saveInquiry(values, { ipHash, orgEmail: text.contact_email, referral, siteUrl: res.locals.siteUrl });
  // The AI summary runs in the background (when switched on), so the visitor never waits for it.
  if (!saved.spam) setImmediate(() => inq.triageInquiry(saved.inquiryId).catch((err) => console.error("ai triage:", err.message)));
  req.session.inquiryFirstName = values.name.split(" ")[0];
  req.session.inquiryCelebration = CONTACT_CELEBRATIONS[values.inquiry_type] || "We’ll be in touch soon!";
  res.redirect(303, "/contact/thanks");   // Post/Redirect/Get: refreshing can't send it twice
}));

router.get("/privacy", (req, res) => {
  res.render("privacy", { title: "Privacy policy", pageDescription: "How Solomon Rise & Care looks after the information you share when you contact us or give." });
});

router.get("/contact/thanks", (req, res) => {
  const firstName = req.session?.inquiryFirstName || "";
  const message = req.session?.inquiryCelebration;
  if (message) delete req.session.inquiryCelebration;
  res.set("Cache-Control", "no-store");
  res.render("contact-thanks", { title: "Thank you", firstName, celebration: message ? { message } : null });
});

// ---- Pages built in Admin > Pages & stories, at /<slug> ------------------------------------
// Last, so every page above wins. A draft shows only to signed-in staff, with a banner.
const { richText } = siteTextLib;
router.get("/:slug([a-z0-9-]+)", page(async (req, res, next) => {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(req.params.slug)) return next();
  const pg = (await pool.query("select * from pages where slug = $1", [req.params.slug])).rows[0];
  const staff = req.session?.user && req.session.user.role !== "field";
  if (!pg || (pg.status !== "published" && !staff)) return next();
  // Photos chosen in the builder, re-checked: still published, and no children without consent.
  const files = [pg.hero_photo, ...pg.blocks.map((b) => b.photo)].filter(Boolean);
  const { rows } = files.length ? await pool.query(`select file, alt_text from photos where file = any($1)
      and status = 'published' and (not shows_children or guardian_consent)`, [files]) : { rows: [] };
  const photos = Object.fromEntries(rows.map((r) => [r.file, r]));
  if (pg.status !== "published") res.set("Cache-Control", "no-store");
  res.render("custom-page", {
    title: pg.title, pageDescription: pg.description || pg.lead || null, pg, photos, richText,
    ogImage: photos[pg.hero_photo] ? `/img/photos/${pg.hero_photo}` : null,
  });
}));

module.exports = router;
