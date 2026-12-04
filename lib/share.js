// Shareable results: one public page per approved field entry (/impact/updates/:id), and
// ready-to-post Facebook/Instagram captions for it in the admin site.
const { pool } = require("../db");

// One approved entry with everything its public page needs, or null.
// publicOnly: also refuse entries filed against sample projects or businesses (029).
async function approvedEntry(id, { publicOnly = false } = {}) {
  if (!/^\d+$/.test(String(id))) return null;
  const entryId = Number(id);
  // field_entries.id is a PostgreSQL serial (signed 32-bit integer).
  if (entryId < 1 || entryId > 2147483647) return null;
  const { rows } = await pool.query(`
    select fe.id, fe.entry_type, fe.entry_date, fe.note, fe.people_served, fe.employees,
           fe.hours_worked, fe.monthly_revenue::float8 as monthly_revenue, fe.client_uuid, fe.posted_at,
           coalesce(pr.name, b.name) as project, coalesce(pr.province, b.province) as province,
           pr.summary as project_summary, b.what_it_does,
           p.slug as pillar_slug, p.name as pillar, p.icon as pillar_icon, p.summary as pillar_summary,
           coalesce((select json_agg(x.client_uuid order by x.id) from field_photos x
                     where x.entry_uuid = fe.client_uuid and x.complete
                       and nullif(btrim(x.storage_key), '') is not null), '[]') as photos
    from field_entries fe
    left join projects pr on pr.id = fe.project_id
    left join pillars p on p.id = pr.pillar_id
    left join businesses b on b.id = fe.business_id
    where fe.id = $1 and fe.review_status = 'approved'
      and not ($2 and (coalesce(pr.is_sample, false) or coalesce(b.is_sample, false)))`, [entryId, publicOnly]);
  return rows[0] || null;
}

const fmt = (n) => Number(n).toLocaleString("en-US");

// The headline number of an entry, in words ("410 people served").
function headline(e) {
  if (e.people_served) return `${fmt(e.people_served)} ${e.people_served === 1 ? "person" : "people"} served`;
  if (e.employees) return `${fmt(e.employees)} local ${e.employees === 1 ? "job" : "jobs"}`;
  return null;
}

// Page title for the public page and the first line of a post.
function title(e) {
  const h = headline(e);
  return h ? `${h} at ${e.project}` : `New progress at ${e.project}`;
}

const TAGS = {
  education: ["#Education", "#SolomonIslands"],
  "basic-needs": ["#CleanWater", "#SafeHomes", "#SolomonIslands"],
  "job-creation": ["#LocalJobs", "#SelfReliance", "#SolomonIslands"],
};
const LEAD = { education: "📚", "basic-needs": "💧", "job-creation": "🛠️" };

// Two drafts: Facebook (with the link) and Instagram (links aren't clickable in captions,
// so it points to the link in the profile instead). Staff edit before posting.
function captions(e, links) {
  const lead = LEAD[e.pillar_slug] || "🌱";
  // "in Western Province", but "in Honiara" (the capital is its own territory).
  const prov = e.province && !/province|honiara|territory/i.test(e.province) ? `${e.province} Province` : e.province;
  const where = prov ? ` in ${prov}` : "";
  const first = `${lead} ${title(e)}${where}.`;
  const story = e.note ? e.note.trim() : "";
  const tags = (TAGS[e.pillar_slug] || ["#SolomonIslands"]).concat("#CommunityLed").join(" ");
  const facebook = [
    first,
    story,
    "Local Solomon Islanders lead every project, and every result is checked by our team before we share it.",
    `See the photos and help fund the next one 👉 ${links.facebook}`,
    tags,
  ].filter(Boolean).join("\n\n");
  const instagram = [
    first,
    story,
    "Local people lead every project, and every result is checked before we share it.",
    "Want to help fund the next one? Tap the link in our bio. 🙏",
    tags,
  ].filter(Boolean).join("\n\n");
  return { facebook, instagram };
}

// The page's public address with a tracking ending, so visits count in Admin > Social.
const links = (siteUrl, id) => ({
  page: `${siteUrl}/impact/updates/${id}`,
  facebook: `${siteUrl}/impact/updates/${id}?utm_source=facebook`,
  instagram: `${siteUrl}/impact/updates/${id}?utm_source=instagram`,
});

module.exports = { approvedEntry, headline, title, captions, links };
