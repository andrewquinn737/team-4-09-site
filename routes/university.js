// Public University Project Board (/university-projects): open problems from SRCA's field
// work, each with a page and an application form for university and student teams.
// An application is saved as a university inquiry in the CRM (lib/inquiries.js saveInquiry,
// so it gets the same spam checks, thank-you email and staff notice) plus a row in
// uni_applications that staff score in Admin > University projects.
const express = require("express");
const { pool } = require("../db");
const { csrf, sessionSecret } = require("../lib/auth");
const inq = require("../lib/inquiries");
const board = require("../lib/uniboard");
const social = require("../lib/social");

const router = express.Router();
const page = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const LIVE = "status in ('open', 'in_progress')";

async function problems() {
  const { rows } = await pool.query(`select u.*, p.name as pillar_name, p.slug as pillar_slug from uni_problems u
    left join pillars p on p.id = u.pillar_id where u.${LIVE} order by (u.status = 'open') desc, u.sort_order, u.updated_at desc`);
  return rows;
}

// The newest approved milestones with an achievement line, for the board's "What teams achieved".
async function achievements() {
  const { rows } = await pool.query(`select m.title, m.public_summary as achieved, to_char(m.released_at, 'Mon YYYY') as done_on, u.title as problem_title, u.slug
    from uni_milestones m join uni_applications a on a.id = m.application_id join uni_problems u on u.id = a.problem_id
    where m.status = 'released' and m.public_summary is not null and a.status = 'accepted' and u.${LIVE}
    order by m.released_at desc limit 4`);
  return rows;
}

router.get("/", page(async (req, res) => {
  res.render("university", {
    title: "University project board", list: await problems(), achieved: await achievements(), ogImage: null,
    pageDescription: "Real problems from SR&C’s work in the Solomon Islands for university and student teams to take on.",
  });
}));

async function findProblem(req, slug) {
  const staff = req.session && req.session.user && req.session.user.role !== "field";
  const { rows } = await pool.query(`select u.*, p.name as pillar_name, p.slug as pillar_slug from uni_problems u
    left join pillars p on p.id = u.pillar_id where u.slug = $1`, [slug]);
  const pr = rows[0];
  if (!pr || (!staff && !["open", "in_progress"].includes(pr.status))) return null;
  // Progress of the accepted team(s): each milestone, its funding, and once an admin has
  // approved it (released the funding), what the team achieved. Never who applied or the
  // internal progress report.
  pr.milestones = (await pool.query(`select m.title, m.amount, m.status = 'released' as done,
        case when m.status = 'released' then m.public_summary end as achieved,
        to_char(m.due_on, 'Mon YYYY') as due, to_char(m.released_at, 'Mon YYYY') as done_on
      from uni_milestones m join uni_applications a on a.id = m.application_id
      where a.problem_id = $1 and a.status = 'accepted' order by m.due_on nulls last, m.id`, [pr.id])).rows;
  return pr;
}

function renderProblem(res, pr, { values = {}, errors = {}, formError = "", status = 200 } = {}) {
  res.status(status).render("university-problem", {
    title: pr.title, pr, values, errors, formError, board, COUNTRIES: inq.COUNTRIES, US_STATES: inq.US_STATES,
    started: Date.now() - (Object.keys(errors).length || formError ? inq.MIN_FILL_MS : 0),
    pageDescription: pr.summary.slice(0, 200),
  });
}

router.get("/:slug", page(async (req, res, next) => {
  const pr = await findProblem(req, req.params.slug);
  if (!pr) return next();
  renderProblem(res, pr);
}));

router.post("/:slug", csrf, page(async (req, res, next) => {
  const pr = await findProblem(req, req.params.slug);
  if (!pr) return next();
  if (pr.status !== "open") return renderProblem(res, pr, { formError: "This problem isn't taking applications right now.", status: 409 });
  const spam = inq.spamReason(req.body);
  if (spam) return res.redirect(303, `/university-projects/${pr.slug}/thanks`);
  const ipHash = inq.hashIp(req.ip, await sessionSecret());
  if (await inq.isRateLimited(ipHash)) return renderProblem(res, pr, { values: req.body, status: 429, formError: "We've received several messages from your network in the last hour. Please wait a little and try again." });

  const b = req.body, s = (k, max) => String(b[k] ?? "").replace(/\r\n?/g, "\n").trim().slice(0, max);
  const v = {
    name: s("name", 120).replace(/\s+/g, " "), email: s("email", 200).toLowerCase(), country: s("country", 60), us_state: s("us_state", 60),
    university: s("university", 200), program: s("program", 200), team_size: s("team_size", 3), supervisor: s("supervisor", 200),
    approach: s("approach", 5000), timeline: s("timeline", 1000), skills: s("skills", 1000), consent: b.consent === "yes",
  };
  const e = {};
  if (!v.name) e.name = "Enter your name.";
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v.email)) e.email = "Enter a valid email address, like name@university.edu.";
  if (!inq.COUNTRIES.includes(v.country)) e.country = "Choose your country.";
  if (v.country === "United States" && !inq.US_STATES.includes(v.us_state)) e.us_state = "Choose your state.";
  if (v.country !== "United States") v.us_state = "";
  if (!v.university) e.university = "Enter your university.";
  if (!v.program) e.program = "Enter your program or course.";
  const size = Number(v.team_size);
  if (v.team_size && !(Number.isInteger(size) && size >= 1 && size <= 50)) e.team_size = "Enter a number from 1 to 50.";
  if (v.approach.length < 40) e.approach = "In a few sentences, tell us how your team would approach this problem.";
  if (!v.consent) e.consent = "Please agree so we can reply to you.";
  if (Object.keys(e).length) return renderProblem(res, pr, { values: v, errors: e, status: 422 });

  const text = res.locals.site || {};
  const message = `Application for the University Project Board problem "${pr.title}".\n\n`
    + `University: ${v.university}\nProgram: ${v.program}\n${v.team_size ? `Team size: ${v.team_size}\n` : ""}${v.supervisor ? `Faculty supervisor: ${v.supervisor}\n` : ""}`
    + `\nApproach:\n${v.approach}${v.timeline ? `\n\nTimeline:\n${v.timeline}` : ""}${v.skills ? `\n\nSkills:\n${v.skills}` : ""}`;
  const saved = await inq.saveInquiry({
    inquiry_type: "university", name: v.name, email: v.email, phone: "", organization: v.university, org_role: v.program,
    country: v.country, us_state: v.us_state, pillars: pr.pillar_id ? [pr.pillar_id] : [], support: ["student_projects"],
    giving_range: "", university_program: `${v.university}, ${v.program}`.slice(0, 200), message: message.slice(0, 5000),
    newsletter: false, source_page: `/university-projects/${pr.slug}`,
  }, { ipHash, orgEmail: text.contact_email, siteUrl: res.locals.siteUrl,
       referral: social.SOURCES.includes(req.session && req.session.ref) ? req.session.ref : null });
  await pool.query(`insert into uni_applications (problem_id, contact_id, inquiry_id, university, program, team_size, supervisor, approach, timeline, skills)
    values ($1, $2, $3, $4, $5, $6, nullif($7, ''), $8, nullif($9, ''), nullif($10, ''))`,
    [pr.id, saved.contactId, saved.inquiryId, v.university, v.program, v.team_size ? size : null, v.supervisor, v.approach, v.timeline, v.skills]);
  if (!saved.spam) setImmediate(() => inq.triageInquiry(saved.inquiryId).catch((err) => console.error("ai triage:", err.message)));
  req.session.uniFirstName = v.name.split(" ")[0];
  res.redirect(303, `/university-projects/${pr.slug}/thanks`);
}));

router.get("/:slug/thanks", page(async (req, res, next) => {
  const pr = await findProblem(req, req.params.slug);
  if (!pr) return next();
  const first = req.session && req.session.uniFirstName;
  if (req.session) delete req.session.uniFirstName;
  res.render("university-thanks", { title: "Application sent", pr, first: first || "" });
}));

module.exports = router;
