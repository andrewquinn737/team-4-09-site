// University Project Board: the scoring rubric and the shared rules for problems and
// applications (routes/university.js for the public board, routes/admin-university.js).
const STATUSES = [["draft", "Draft (staff only)"], ["open", "Open for applications"], ["in_progress", "A team is working on it"], ["closed", "Closed"]];
const APP_STATUSES = [["new", "New"], ["shortlisted", "Shortlisted"], ["accepted", "Accepted"], ["declined", "Declined"], ["withdrawn", "Withdrawn"]];

// Each criterion is scored 1 (weak) to 5 (strong); the total is out of 25.
const RUBRIC = [
  { key: "fit", label: "Understands the problem", help: "They describe the problem in their own words and their idea answers what we asked for, not a different project." },
  { key: "skills", label: "Right skills", help: "The team (and supervisor) have the skills this problem needs, or a clear way to get them." },
  { key: "plan", label: "Realistic plan", help: "The approach and timeline can be done in their time, mostly from a distance, with clear check-ins." },
  { key: "local", label: "Local ownership", help: "What they make can be run, repaired and paid for by local people after the students leave." },
  { key: "commitment", label: "Commitment and support", help: "A faculty supervisor, enough hours, and a named person who will communicate with SRCA." },
];
const MAX_TOTAL = RUBRIC.length * 5;

// Funding is released at milestones, each one after the team's progress report is in.
const MILESTONE_STATUSES = [["planned", "Waiting for report"], ["report_in", "Report in"], ["released", "Funding released"]];

const slugify = (s) => String(s || "").toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80).replace(/-+$/, "");
const labelOf = (list, k) => (list.find((x) => x[0] === k) || [k, k])[1];

// Read the rubric form: { scores, total } (total null until every criterion has a score).
function readScores(body) {
  const scores = {};
  for (const r of RUBRIC) {
    const n = Number(body["score_" + r.key]);
    if (Number.isInteger(n) && n >= 1 && n <= 5) scores[r.key] = n;
  }
  const done = RUBRIC.every((r) => scores[r.key]);
  return { scores, total: done ? RUBRIC.reduce((s, r) => s + scores[r.key], 0) : null };
}

module.exports = { STATUSES, APP_STATUSES, MILESTONE_STATUSES, RUBRIC, MAX_TOTAL, slugify, labelOf, readScores };
