// Public site for donors, funders and partners.
// Every page reads its content from the database, so staff can change it without a developer.
const express = require("express");
const { pool } = require("../db");

const router = express.Router();

// Site text (mission, history...) as { key: value }, shared by many pages.
async function siteText() {
  const { rows } = await pool.query("select key, value from site_text");
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}

// Wrap async handlers so a database error shows the error page instead of hanging.
const page = (fn) => (req, res, next) => fn(req, res, next).catch(next);

// Inquiry types offered on Get Involved; each path ends at the contact form with the type set.
const INQUIRY_PATHS = [
  { type: "donor", title: "Donors", icon: "heart", body: "Give once or monthly and see exactly what your gift supports in our results and annual reports." },
  { type: "university", title: "Universities", icon: "cap", body: "Bring a student team to a real problem on our University Project Board, with funding released at milestones." },
  { type: "business", title: "Businesses", icon: "briefcase", body: "Partner on a community business, offer expertise or mentoring, or donate equipment and services." },
];

router.get("/", page(async (req, res) => {
  const [text, pillars, counts] = await Promise.all([
    siteText(),
    pool.query("select slug, name, summary, icon from pillars order by sort_order"),
    pool.query(`select
        (select count(*) from projects where status <> 'planned')::int as projects,
        (select count(distinct province) from projects)::int as provinces,
        (select coalesce(sum(people_employed), 0) from businesses)::int as jobs,
        (select count(*) from businesses)::int as businesses`),
  ]);
  res.render("home", { title: null, text, pillars: pillars.rows, counts: counts.rows[0] });
}));

router.get("/about", page(async (req, res) => {
  const [text, people, partners] = await Promise.all([
    siteText(),
    pool.query("select name, title, bio, group_name, email from people order by group_name, sort_order"),
    pool.query("select name, kind, website, since_year from partners order by name"),
  ]);
  res.render("about", { title: "About", text, people: people.rows, partners: partners.rows });
}));

router.get("/our-work", page(async (req, res) => {
  const { rows } = await pool.query(`
    select p.slug, p.name, p.summary, p.icon, count(pr.id)::int as project_count
    from pillars p left join projects pr on pr.pillar_id = p.id
    group by p.id order by p.sort_order`);
  res.render("work", { title: "Our Work", pillars: rows });
}));

router.get("/our-work/:slug", page(async (req, res, next) => {
  const { rows } = await pool.query("select * from pillars where slug = $1", [req.params.slug]);
  if (!rows[0]) return next();
  const projects = await pool.query(
    "select name, province, summary, status, started_on from projects where pillar_id = $1 order by status, name", [rows[0].id]);
  res.render("pillar", { title: rows[0].name, pillar: rows[0], projects: projects.rows });
}));

router.get("/impact-map", page(async (req, res) => {
  // Pillars drive the filter buttons and pin colors, so new pillars added in the
  // admin site show up on the map without code changes.
  const [pillars, projects, businesses] = await Promise.all([
    pool.query("select slug, name from pillars order by sort_order, name"),
    pool.query(`select pr.id, pr.name, pr.province, pr.summary, pr.status, pr.started_on,
                       pr.latitude, pr.longitude, p.name as pillar, p.slug as pillar_slug
                from projects pr join pillars p on p.id = pr.pillar_id
                where pr.latitude is not null and pr.longitude is not null
                order by p.sort_order, pr.name`),
    pool.query(`select id, name, province, what_it_does, people_employed, sustainability_pct, started_on,
                       latitude, longitude
                from businesses where latitude is not null and longitude is not null order by name`),
  ]);
  res.render("impact-map", {
    title: "Impact Map",
    pillars: pillars.rows,
    projects: projects.rows,
    businesses: businesses.rows,
    asOf: new Date(),
  });
}));

router.get("/our-businesses", page(async (req, res) => {
  const { rows } = await pool.query("select * from businesses order by started_on");
  res.render("businesses", { title: "Our Businesses", businesses: rows });
}));

router.get("/accountability", page(async (req, res) => {
  const [text, docs] = await Promise.all([
    siteText(),
    pool.query("select title, category, year, url from documents order by sort_order"),
  ]);
  res.render("accountability", { title: "Accountability", text, documents: docs.rows });
}));

router.get("/get-involved", (req, res) => {
  res.render("get-involved", { title: "Get Involved", paths: INQUIRY_PATHS });
});

router.get("/contact", page(async (req, res) => {
  const { rows } = await pool.query("select name, title, email from people where group_name = 'contact' order by sort_order");
  // ?type=donor (from Get Involved) pre-selects the inquiry type. The form itself arrives in Phase 2.
  const type = INQUIRY_PATHS.some((p) => p.type === req.query.type) ? req.query.type : "";
  res.render("contact", { title: "Contact", contacts: rows, type });
}));

module.exports = router;
