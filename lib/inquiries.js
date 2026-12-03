// Inquiry form + lite CRM: the rules and queries shared by the public form (routes/public.js)
// and the admin pages (routes/admin.js). Field list follows the brief's "Inquiry form" table.
const crypto = require("crypto");
const { pool } = require("../db");

// ---- Choices (keys are what the database stores; labels are what people see) ----------
const TYPES = [
  ["donor", "Individual donor"], ["funder", "Foundation or institutional funder"],
  ["university", "University or student team"], ["business", "Business"],
  ["volunteer", "Volunteer or mentor"], ["other", "Something else"],
];
const SUPPORT = [
  ["funding", "Funding"], ["student_projects", "Student projects"], ["mentoring", "Mentoring"],
  ["expertise", "Expertise"], ["in_kind", "In-kind (equipment, services)"],
];
const GIVING = [
  ["under_100", "Under $100"], ["100_499", "$100–$499"], ["500_999", "$500–$999"],
  ["1000_4999", "$1,000–$4,999"], ["5000_24999", "$5,000–$24,999"], ["25000_plus", "$25,000 or more"],
];
const STATUSES = [
  ["new", "New"], ["contacted", "Contacted"], ["in_conversation", "In conversation"],
  ["partner_donor", "Partner/Donor"], ["closed", "Closed"],
];
// Most donors and partners are in the US (brief), so US states get their own list.
const COUNTRIES = ["United States", "Solomon Islands", "Australia", "New Zealand", "Papua New Guinea",
  "Fiji", "Vanuatu", "Canada", "United Kingdom", "Philippines", "Japan", "Other"];
const US_STATES = ["Alabama", "Alaska", "Arizona", "Arkansas", "California", "Colorado", "Connecticut",
  "Delaware", "District of Columbia", "Florida", "Georgia", "Hawaii", "Idaho", "Illinois", "Indiana", "Iowa",
  "Kansas", "Kentucky", "Louisiana", "Maine", "Maryland", "Massachusetts", "Michigan", "Minnesota",
  "Mississippi", "Missouri", "Montana", "Nebraska", "Nevada", "New Hampshire", "New Jersey", "New Mexico",
  "New York", "North Carolina", "North Dakota", "Ohio", "Oklahoma", "Oregon", "Pennsylvania", "Rhode Island",
  "South Carolina", "South Dakota", "Tennessee", "Texas", "Utah", "Vermont", "Virginia", "Washington",
  "West Virginia", "Wisconsin", "Wyoming"];

const keys = (list) => list.map((x) => x[0]);
const labelOf = (list, key) => (list.find((x) => x[0] === key) || [null, key])[1];
// Who needs which conditional fields (brief: org "if not an individual"; giving range
// "donors and funders only"; university and program "universities only").
const NEEDS_ORG = ["funder", "university", "business"];
const SHOWS_GIVING = ["donor", "funder"];
const SHOWS_UNIVERSITY = ["university"];

// ---- Spam protection -------------------------------------------------------------------
const RATE_LIMIT = { max: 5, minutes: 60 };   // at most 5 inquiries per network per hour
const MIN_FILL_MS = 3000;                     // humans take longer than 3 seconds to fill it in

// The IP address is never stored; a keyed hash is enough to count submissions per network.
const hashIp = (ip, secret) => crypto.createHmac("sha256", String(secret || "srca")).update(String(ip || "")).digest("hex").slice(0, 32);

// ---- Validation --------------------------------------------------------------------------
const arr = (v) => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
const clean = (v, max = 200) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);

// Returns { values, errors }. errors maps a field name to a message (empty = valid).
// pillarIds: the pillar ids that exist, so a forged id can't be saved.
function validate(body, pillarIds) {
  const values = {
    inquiry_type: clean(body.inquiry_type, 20),
    name: clean(body.name, 120),
    email: clean(body.email, 200).toLowerCase(),
    phone: clean(body.phone, 40),
    organization: clean(body.organization, 160),
    org_role: clean(body.org_role, 120),
    country: clean(body.country, 60),
    us_state: clean(body.us_state, 60),
    pillars: [...new Set(arr(body.pillars).map(Number).filter((n) => pillarIds.includes(n)))],
    support: [...new Set(arr(body.support).filter((s) => keys(SUPPORT).includes(s)))],
    giving_range: clean(body.giving_range, 20),
    university_program: clean(body.university_program, 200),
    message: String(body.message ?? "").trim().slice(0, 5000),
    newsletter: body.newsletter === "yes",
    consent: body.consent === "yes",
    source_page: clean(body.source_page, 300),
  };
  const e = {};
  if (!keys(TYPES).includes(values.inquiry_type)) e.inquiry_type = "Choose what best describes you.";
  if (!values.name) e.name = "Enter your name.";
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(values.email)) e.email = "Enter a valid email address, like name@example.com.";
  if (NEEDS_ORG.includes(values.inquiry_type) && !values.organization) e.organization = "Enter your organization's name.";
  if (!COUNTRIES.includes(values.country)) e.country = "Choose your country.";
  if (values.country === "United States" && !US_STATES.includes(values.us_state)) e.us_state = "Choose your state.";
  if (values.country !== "United States") values.us_state = "";
  if (!values.pillars.length) e.pillars = "Choose at least one area you're interested in.";
  if (!values.support.length) e.support = "Choose at least one way you'd like to help.";
  if (SHOWS_GIVING.includes(values.inquiry_type)) {
    if (values.giving_range && !keys(GIVING).includes(values.giving_range)) e.giving_range = "Choose a giving range.";
  } else values.giving_range = "";
  if (SHOWS_UNIVERSITY.includes(values.inquiry_type)) {
    if (!values.university_program) e.university_program = "Enter your university and program.";
  } else values.university_program = "";
  if (!values.message) e.message = "Tell us a little about what you have in mind.";
  if (!values.consent) e.consent = "Please agree so we can reply to you.";
  return { values, errors: e };
}

// Bot checks. Returns a reason string if this looks like spam, else null.
// "website" is a hidden honeypot field people never see; "started" is when the form loaded.
function spamReason(body, now = Date.now()) {
  if (clean(body.website)) return "honeypot";
  const started = Number(body.started);
  if (!started || now - started < MIN_FILL_MS) return "too_fast";
  return null;
}

async function isRateLimited(ipHash) {
  const { rows } = await pool.query(
    `select count(*)::int as n from inquiries where ip_hash = $1 and submitted_at > now() - ($2::int * interval '1 minute')`,
    [ipHash, RATE_LIMIT.minutes]);
  return rows[0].n >= RATE_LIMIT.max;
}

// ---- Saving ------------------------------------------------------------------------------
// One transaction: find-or-create the contact by email, add the inquiry and its choices,
// and queue the auto-reply + staff notice. Returns { contactId, inquiryId, repeat }.
// The two emails a new inquiry sends. Shared with "Not spam" (restoreEmails), which sends the
// ones a spam flag held back, so both paths use the same wording.
const autoReplyEmail = (name) => ({
  subject: "We received your message - Solomon Rise & Care",
  body: `Hi ${String(name || "").split(" ")[0]},\n\nThank you for contacting Solomon Rise & Care Association. A member of our team will reply within 5 business days.\n\nIf you didn't send a message on our website, you can ignore this email.\n\nSolomon Rise & Care Association`,
});
const staffNoticeEmail = ({ name, email, type, repeat, contactId, siteUrl }) => ({
  subject: `New ${labelOf(TYPES, type).toLowerCase()} inquiry from ${name}`,
  body: `${name} <${email}> sent a ${labelOf(TYPES, type).toLowerCase()} inquiry${repeat ? " (they have contacted us before)" : ""}.\n\nOpen it in the admin site: ${siteUrl}/admin/inquiries/${contactId}`,
});

async function saveInquiry(v, { ipHash, orgEmail, referral = null, siteUrl = "" }) {
  const spam = require("./spam").score(v);
  const mailer = require("./mailer");
  await mailer.warm();
  const client = await pool.connect();
  try {
    await client.query("begin");
    const existing = await client.query("select id, owner_id, newsletter, newsletter_confirmed_at, unsubscribed_at from contacts where lower(email) = lower($1) for update", [v.email]);
    let contactId, ownerId = null;
    const repeat = existing.rows.length > 0;
    if (repeat) {
      contactId = existing.rows[0].id; ownerId = existing.rows[0].owner_id;
      // Keep their newest details; never blank out something staff already have.
      await client.query(`update contacts set name = $2, phone = coalesce(nullif($3, ''), phone),
          organization = coalesce(nullif($4, ''), organization), org_role = coalesce(nullif($5, ''), org_role),
          country = $6, us_state = nullif($7, ''), newsletter = newsletter or $8, consent_at = now(),
          last_inquiry_at = now(), updated_at = now(),
          status = case when status = 'closed' then 'new' else status end
        where id = $1`,
        [contactId, v.name, v.phone, v.organization, v.org_role, v.country, v.us_state, v.newsletter]);
    } else {
      // A brand-new contact whose first message looks like spam is kept but marked spam.
      const ins = await client.query(`insert into contacts (email, name, phone, organization, org_role, country, us_state, newsletter, consent_at, is_spam)
          values ($1, $2, nullif($3, ''), nullif($4, ''), nullif($5, ''), $6, nullif($7, ''), $8, now(), $9) returning id`,
        [v.email, v.name, v.phone, v.organization, v.org_role, v.country, v.us_state, v.newsletter, spam.spam]);
      contactId = ins.rows[0].id;
    }
    const inq = await client.query(`insert into inquiries (contact_id, inquiry_type, giving_range, university_program, message, source_page, ip_hash, referral_source, spam_score, spam_reasons)
        values ($1, $2, nullif($3, ''), nullif($4, ''), $5, nullif($6, ''), $7, $8, $9, $10) returning id`,
      [contactId, v.inquiry_type, v.giving_range, v.university_program, v.message, v.source_page, ipHash, referral, spam.score, spam.reasons]);
    const inquiryId = inq.rows[0].id;
    for (const p of v.pillars) await client.query("insert into inquiry_pillars (inquiry_id, pillar_id) values ($1, $2)", [inquiryId, p]);
    for (const s of v.support) await client.query("insert into inquiry_support (inquiry_id, support_type) values ($1, $2)", [inquiryId, s]);

    // Auto-reply to the submitter. Anyone can type any address into the form, so the reply
    // never repeats their message (that would let people send their text to a stranger from
    // SRCA's address), goes to each address at most once a day, and is skipped for spam.
    const recentReply = await client.query(`select 1 from email_outbox where kind = 'auto_reply' and lower(to_email) = lower($1)
      and created_at > now() - interval '24 hours'`, [v.email]);
    if (!spam.spam && !recentReply.rowCount) {
      const m = autoReplyEmail(v.name);
      await client.query(`insert into email_outbox (kind, to_email, subject, body, inquiry_id, contact_id) values ('auto_reply', $1, $2, $3, $4, $5)`,
        [v.email, m.subject, m.body, inquiryId, contactId]);
    }
    // Updates by email: only after they click the link in a confirmation email.
    const had = existing.rows[0];
    const confirmed = had && had.newsletter_confirmed_at && !had.unsubscribed_at && had.newsletter;
    if (v.newsletter && !spam.spam && !confirmed) await mailer.queueConfirm(client, { contactId, email: v.email, name: v.name, siteUrl });
    if (spam.spam) { await client.query("commit"); return { contactId, inquiryId, repeat, spam: true }; }
    // Notice to the contact's owner if they have one, otherwise to SRCA's main inbox.
    let to = orgEmail;
    if (ownerId) {
      const o = await client.query("select email from users where id = $1 and is_active", [ownerId]);
      if (o.rows[0]) to = o.rows[0].email;
    }
    if (to) {
      const m = staffNoticeEmail({ name: v.name, email: v.email, type: v.inquiry_type, repeat, contactId, siteUrl });
      await client.query(`insert into email_outbox (kind, to_email, subject, body, inquiry_id) values ('staff_notice', $1, $2, $3, $4)`,
        [to, m.subject, m.body, inquiryId]);
    }
    await client.query("commit");
    return { contactId, inquiryId, repeat, spam: false };
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// ---- CRM queries ---------------------------------------------------------------------
// One row per contact, newest activity first. Filters are matched against allowed values
// before reaching SQL. "overdue" = an inquiry with no staff response for 5+ business days.
async function listContacts(f = {}) {
  const where = [], params = [];
  const add = (sql, val) => { params.push(val); where.push(sql.replace("?", "$" + params.length)); };
  if (keys(TYPES).includes(f.type)) add("exists (select 1 from inquiries i where i.contact_id = c.id and i.inquiry_type = ?)", f.type);
  if (keys(STATUSES).includes(f.status)) add("c.status = ?", f.status);
  if (/^\d+$/.test(f.pillar || "")) add("exists (select 1 from inquiries i join inquiry_pillars ip on ip.inquiry_id = i.id where i.contact_id = c.id and ip.pillar_id = ?)", Number(f.pillar));
  if (f.owner === "none") where.push("c.owner_id is null");
  else if (/^\d+$/.test(f.owner || "")) add("c.owner_id = ?", Number(f.owner));
  if (f.overdue === "1") where.push("ov.overdue_since is not null");
  where.push(f.spam === "1" ? "c.is_spam" : "not c.is_spam");
  const { rows } = await pool.query(`
    select c.id, c.name, c.email, c.organization, c.status, c.last_inquiry_at, c.is_spam, u.name as owner_name,
           (select max(i.spam_score) from inquiries i where i.contact_id = c.id) as spam_score,
           (select i.ai_triage from inquiries i where i.contact_id = c.id order by i.submitted_at desc limit 1) as ai_triage,
           latest.inquiry_type, latest.submitted_at,
           (select count(*)::int from inquiries i where i.contact_id = c.id) as inquiry_count,
           (select string_agg(distinct p.name, ', ' order by p.name) from inquiries i
              join inquiry_pillars ip on ip.inquiry_id = i.id join pillars p on p.id = ip.pillar_id
              where i.contact_id = c.id) as pillars,
           ov.overdue_since
    from contacts c
    left join users u on u.id = c.owner_id
    left join lateral (select inquiry_type, submitted_at from inquiries i where i.contact_id = c.id
                       order by submitted_at desc limit 1) latest on true
    left join lateral (select min(i.submitted_at) as overdue_since from inquiries i
                       where i.contact_id = c.id and i.first_response_at is null
                         and business_days_between(i.submitted_at::date, current_date) >= 5) ov on true
    ${where.length ? "where " + where.join(" and ") : ""}
    order by (ov.overdue_since is not null) desc, c.last_inquiry_at desc
    limit 500`, params);
  return rows;
}

async function counts() {
  const { rows } = await pool.query(`select
      (select count(*)::int from contacts where status = 'new' and not is_spam) as new_contacts,
      (select count(distinct i.contact_id)::int from inquiries i join contacts c on c.id = i.contact_id
        where not c.is_spam and i.first_response_at is null and business_days_between(i.submitted_at::date, current_date) >= 5) as overdue,
      (select count(*)::int from contacts where is_spam) as spam,
      (select count(*)::int from email_outbox where status = 'queued') as queued_emails`);
  return rows[0];
}

async function getContact(id) {
  const c = await pool.query(`select c.*, u.name as owner_name from contacts c left join users u on u.id = c.owner_id where c.id = $1`, [id]);
  if (!c.rows[0]) return null;
  const [inquiries, notes, people, emails, replies] = await Promise.all([
    pool.query(`select i.*, business_days_between(i.submitted_at::date, current_date) as business_days_waiting,
        (select coalesce(string_agg(p.name, ', ' order by p.sort_order), '') from inquiry_pillars ip join pillars p on p.id = ip.pillar_id where ip.inquiry_id = i.id) as pillars,
        (select coalesce(string_agg(s.support_type, ',' order by s.support_type), '') from inquiry_support s where s.inquiry_id = i.id) as support
      from inquiries i where i.contact_id = $1 order by i.submitted_at desc`, [id]),
    pool.query(`select n.*, u.name as author_name from contact_notes n left join users u on u.id = n.author_id where n.contact_id = $1 order by n.created_at desc`, [id]),
    pool.query(`select * from contact_people where contact_id = $1 order by created_at`, [id]),
    pool.query(`select e.id, e.kind, e.to_email, e.subject, e.status, e.created_at, e.sent_at, e.last_error from email_outbox e
      where e.contact_id = $1 or e.inquiry_id in (select id from inquiries where contact_id = $1) order by e.created_at desc limit 50`, [id]),
    pool.query(`select r.*, u.name as sender_name, e.status as email_status, e.sent_at, e.last_error from contact_replies r
      left join users u on u.id = r.user_id left join email_outbox e on e.id = r.email_id where r.contact_id = $1 order by r.created_at desc`, [id]),
  ]);
  return { contact: c.rows[0], inquiries: inquiries.rows, notes: notes.rows, people: people.rows, emails: emails.rows, replies: replies.rows };
}

// Any staff action on a contact counts as the first response to its open inquiries,
// which clears the 5-business-day flag.
const markResponded = (contactId) =>
  pool.query("update inquiries set first_response_at = now() where contact_id = $1 and first_response_at is null", [contactId]);

async function exportRows() {
  const { rows } = await pool.query(`select c.id as contact_id, c.name, c.email, c.phone, c.organization, c.org_role,
      c.country, c.us_state, c.status, u.name as owner, c.newsletter, i.id as inquiry_id, i.inquiry_type,
      (select string_agg(p.name, '; ' order by p.sort_order) from inquiry_pillars ip join pillars p on p.id = ip.pillar_id where ip.inquiry_id = i.id) as pillars,
      (select string_agg(s.support_type, '; ' order by s.support_type) from inquiry_support s where s.inquiry_id = i.id) as support,
      i.giving_range, i.university_program, i.message, i.submitted_at, i.first_response_at
    from contacts c join inquiries i on i.contact_id = c.id left join users u on u.id = c.owner_id
    order by i.submitted_at desc`);
  return rows;
}

module.exports = {
  TYPES, SUPPORT, GIVING, STATUSES, COUNTRIES, US_STATES, NEEDS_ORG, SHOWS_GIVING, SHOWS_UNIVERSITY,
  RATE_LIMIT, MIN_FILL_MS, labelOf, keys, hashIp, validate, spamReason, isRateLimited, saveInquiry,
  listContacts, counts, getContact, markResponded, exportRows,
};

// ---- AI triage (lib/ai.js) -------------------------------------------------------------------
// Run after a message is saved, when the AI assistant is on. Stores the summary on the inquiry.
// If the AI is confident it's spam and the contact is brand new (this is their only message and
// nobody has replied), the contact moves to "Possible spam" and the staff email is cancelled.
// Returns { ok } or { error } (a sentence), or null when the AI is off.
async function triageInquiry(inquiryId, { force = false } = {}) {
  const ai = require("./ai");
  if (!(await ai.status()).on) return force ? { error: "The AI assistant isn't switched on yet." } : null;
  const { rows } = await pool.query(`select i.*, c.name, c.organization, c.country,
      (select string_agg(p.name, ', ') from inquiry_pillars ip join pillars p on p.id = ip.pillar_id where ip.inquiry_id = i.id) as pillars,
      (select count(*)::int from inquiries x where x.contact_id = c.id) as n,
      (select count(*)::int from contact_replies r where r.contact_id = c.id) as replies
    from inquiries i join contacts c on c.id = i.contact_id where i.id = $1`, [inquiryId]);
  const i = rows[0];
  if (!i || (i.ai_triage && !force)) return null;
  let t;
  try { t = await ai.triage(i, await triageContext()); } catch (err) { return { error: err.message }; }
  await pool.query("update inquiries set ai_triage = $2, ai_triaged_at = now() where id = $1", [i.id, t]);
  if (!force && t.likely_spam && i.n === 1 && !i.replies) {
    await pool.query("update contacts set is_spam = true where id = $1", [i.contact_id]);
    await pool.query("delete from email_outbox where inquiry_id = $1 and status = 'queued' and kind in ('staff_notice', 'auto_reply')", [i.id]);
  }
  return { ok: true, triage: t };
}
module.exports.triageInquiry = triageInquiry;

// What the AI needs to suggest a type, pillar and owner: the form's types, SRCA's pillars, and
// each editor/admin with a short tally of what they already own ("3 business, 1 donor").
async function triageContext() {
  const [pillars, staff] = await Promise.all([
    pool.query("select slug, name from pillars order by sort_order"),
    pool.query(`select u.id, u.name,
        (select string_agg(t.inquiry_type || ' ' || t.n, ', ' order by t.n desc) from (
           select li.inquiry_type, count(*)::int as n from contacts c
           cross join lateral (select inquiry_type from inquiries where contact_id = c.id order by submitted_at desc limit 1) li
           where c.owner_id = u.id and not c.is_spam group by li.inquiry_type) t) as handles
      from users u where u.is_active and u.role in ('admin', 'editor') order by u.name`),
  ]);
  return { types: TYPES, pillars: pillars.rows, staff: staff.rows };
}

// ---- Staff decisions on AI suggestions (025) -------------------------------------------------
// field: type | pillar | value | owner | spam.  The AI's value is read from the inquiry's
// ai_triage; staffValue is what staff chose. Applies the choice (except owner, which the route
// applies so the new owner is emailed) and logs it once per inquiry and field.
const AI_KEY = { type: "suggested_type", pillar: "suggested_pillar", value: "likely_value", owner: "suggested_owner_id" };
const VALUES = [["low", "Low"], ["medium", "Medium"], ["high", "High"]];

function aiValue(triage, field) {
  if (!triage) return null;
  if (field === "spam") return triage.likely_spam ? "spam" : "not_spam";
  const v = triage[AI_KEY[field]];
  return v === undefined || v === null ? null : String(v);
}

async function reviewSuggestion({ inquiryId, field, staffValue, userId, how = "card" }) {
  const { rows } = await pool.query("select id, ai_triage from inquiries where id = $1", [inquiryId]);
  const i = rows[0];
  const ai = aiValue(i && i.ai_triage, field);
  if (!i || ai === null) return { error: "There's no AI suggestion for that yet." };
  const v = String(staffValue || "");
  if (field === "type" && !TYPES.some((t) => t[0] === v)) return { error: "Pick one of the inquiry types." };
  if (field === "value" && !VALUES.some((x) => x[0] === v)) return { error: "Pick low, medium or high." };
  if (field === "pillar") {
    if (v !== "none") {
      const p = (await pool.query("select id from pillars where slug = $1", [v])).rows[0];
      if (!p) return { error: "Pick one of the pillars." };
      await pool.query("insert into inquiry_pillars (inquiry_id, pillar_id) select $1, $2 where not exists (select 1 from inquiry_pillars where inquiry_id = $1 and pillar_id = $2)", [i.id, p.id]);
    }
  }
  if (field === "type") await pool.query("update inquiries set inquiry_type = $2 where id = $1", [i.id, v]);
  if (field === "value") await pool.query("update inquiries set value_rating = $2 where id = $1", [i.id, v]);
  // Card decisions replace an earlier decision; a manual change never overwrites one staff made on the card.
  await pool.query(`insert into ai_triage_reviews (inquiry_id, field, ai_value, staff_value, accepted, how, reviewed_by)
      values ($1, $2, $3, $4, $5, $6, $7)
      on conflict (inquiry_id, field) do update set staff_value = excluded.staff_value, accepted = excluded.accepted,
        how = excluded.how, reviewed_by = excluded.reviewed_by, reviewed_at = now()
      where ai_triage_reviews.how = 'manual' or excluded.how = 'card'`,
    [i.id, field, ai, v, ai === v, how, userId || null]);
  return { ok: true, accepted: ai === v };
}

// A staff change made outside the AI card (owner in the normal form, "Not spam") still counts
// toward accuracy, but only for the contact's newest inquiry and only if the AI suggested something.
async function logManual(contactId, field, staffValue, userId) {
  const i = (await pool.query("select id, ai_triage from inquiries where contact_id = $1 order by submitted_at desc limit 1", [contactId])).rows[0];
  if (!i || aiValue(i.ai_triage, field) === null) return null;
  const done = await pool.query("select 1 from ai_triage_reviews where inquiry_id = $1 and field = $2 and how = 'card'", [i.id, field]);
  if (done.rowCount) return null;
  return reviewSuggestion({ inquiryId: i.id, field, staffValue, userId, how: "manual" });
}

const reviewsFor = async (inquiryId) =>
  (await pool.query(`select r.*, u.name as reviewer from ai_triage_reviews r left join users u on u.id = r.reviewed_by
    where r.inquiry_id = $1`, [inquiryId])).rows;

// How often staff agreed with the AI, per field (Admin > AI assistant).
async function reviewStats() {
  const [byField, recent] = await Promise.all([
    pool.query(`select field, count(*)::int as total, count(*) filter (where accepted)::int as accepted,
        count(*) filter (where how = 'manual')::int as manual
      from ai_triage_reviews group by field`),
    pool.query(`select r.field, r.ai_value, r.staff_value, r.how, r.reviewed_at, u.name as reviewer, c.id as contact_id, c.name as contact
      from ai_triage_reviews r join inquiries i on i.id = r.inquiry_id join contacts c on c.id = i.contact_id
      left join users u on u.id = r.reviewed_by where not r.accepted order by r.reviewed_at desc limit 10`),
  ]);
  return { byField: byField.rows, overrides: recent.rows };
}

// "Not spam": send the emails the spam flag held back (the auto-reply to the sender and the
// notice to the owner or SRCA's inbox) for the contact's newest message, unless staff have
// already replied to them or those emails already exist. Returns the kinds it queued.
async function restoreEmails(contactId, { orgEmail, siteUrl = "" }) {
  const { rows } = await pool.query(`select i.id, i.inquiry_type, c.name, c.email, c.owner_id,
      (select count(*)::int from inquiries x where x.contact_id = c.id) as n,
      (select count(*)::int from contact_replies r where r.contact_id = c.id) as replies,
      (select array_agg(kind) from email_outbox e where e.inquiry_id = i.id) as kinds
    from inquiries i join contacts c on c.id = i.contact_id where c.id = $1 order by i.submitted_at desc limit 1`, [contactId]);
  const r = rows[0];
  if (!r || r.replies) return [];
  const kinds = r.kinds || [], queued = [];
  if (!kinds.includes("auto_reply")) {
    const m = autoReplyEmail(r.name);
    await pool.query(`insert into email_outbox (kind, to_email, subject, body, inquiry_id, contact_id) values ('auto_reply', $1, $2, $3, $4, $5)`,
      [r.email, m.subject, m.body, r.id, contactId]);
    queued.push("auto_reply");
  }
  if (!kinds.includes("staff_notice")) {
    let to = orgEmail;
    if (r.owner_id) { const o = (await pool.query("select email from users where id = $1 and is_active", [r.owner_id])).rows[0]; if (o) to = o.email; }
    if (to) {
      const m = staffNoticeEmail({ name: r.name, email: r.email, type: r.inquiry_type, repeat: r.n > 1, contactId, siteUrl });
      await pool.query(`insert into email_outbox (kind, to_email, subject, body, inquiry_id) values ('staff_notice', $1, $2, $3, $4)`, [to, m.subject, m.body, r.id]);
      queued.push("staff_notice");
    }
  }
  return queued;
}

Object.assign(module.exports, { triageContext, aiValue, reviewSuggestion, logManual, reviewsFor, reviewStats, restoreEmails, VALUES, AI_KEY });
