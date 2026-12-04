// Admin > Activity log: the audit log written out as plain sentences.
// The audit_log table stays the complete, unedited record (Admin > Database > audit_log);
// this only changes how it reads: "Test admin withdrew a photo" with the changes listed as
// "Status: published → withdrawn", instead of raw JSON.
const { pool } = require("../db");

// What each table is called in everyday words (singular).
const THINGS = {
  users: "staff account", contacts: "contact", contact_notes: "contact note", contact_people: "contact person",
  campaigns: "fundraising goal", giving_levels: "gift option", donations: "donation", updates: "story",
  pages: "page", site_text: "website text", photos: "photo", people: "team member", partners: "partner",
  documents: "document", projects: "project", businesses: "business", pillars: "pillar",
  field_entries: "field entry", field_entry_revisions: "proposed field edit", field_devices: "field phone",
  field_photos: "field photo", app_secrets: "connection", email_outbox: "email", social_accounts: "social account",
  social_posts: "social post", impact_reports: "report", schema_migrations: "database update",
  contact_replies: "reply", inquiries: "inquiry", newsletters: "newsletter", site_styles: "website color",
  site_files: "uploaded file", uni_problems: "university problem", uni_applications: "university application",
  uni_milestones: "university milestone", ai_triage_reviews: "AI suggestion review", ai_accuracy_runs: "AI accuracy check",
};
// Plurals that don't just add "s" (used for the "What" filter).
const PLURALS = { "field entry": "field entries", inquiry: "inquiries", business: "businesses", "proposed field edit": "proposed field edits",
  "website text": "website text", "database update": "database updates", reply: "replies", "AI accuracy check": "AI accuracy checks" };
const thing = (t) => THINGS[t] || String(t || "record").replace(/_/g, " ");
const things = (t) => { const one = thing(t); return PLURALS[one] || (/(s|x|ch|sh)$/.test(one) ? one + "es" : /[^aeiou]y$/.test(one) ? one.slice(0, -1) + "ies" : one + "s"); };

// The verb for each action, by table where the generic one reads oddly.
function verb(action, table, details) {
  if (table === "app_secrets") return { connect: "connected", disconnect: "disconnected" }[action] || action;
  if (table === "uni_milestones" && action === "approve") return "released funding for";
  if (table === "uni_milestones" && action === "update" && details && details.report) return "logged the progress report for";
  if (table === "contact_replies" && action === "send") return "sent";
  if (table === "uni_applications" && action === "update") return "reviewed";
  if (table === "site_files" && action === "upload") return "uploaded";
  if (table === "photos" && details && details.changes && details.changes.status) {
    const to = details.changes.status.to;
    if (to === "withdrawn") return "withdrew";
    if (to === "published") return "published";
  }
  return {
    create: "added", update: "changed", delete: "deleted", query: "ran a database query on", export: "exported",
    approve: "approved", reject: "rejected", resolve: "settled the edits on", revoke: "turned off",
    connect: "connected", disconnect: "disconnected", publish: "published", unpublish: "unpublished", restore: "restored an earlier version of",
    send: "sent", upload: "uploaded", ai: "ran the AI assistant on", add_authenticator: "added an authenticator app to", remove_authenticator: "removed the authenticator app from",
    add_passkey: "added a passkey to", remove_passkey: "removed a passkey from", new_recovery_codes: "made new recovery codes for",
  }[action] || String(action).replace(/_/g, " ");
}

// "&#34;" and friends came from text that was escaped before it was stored; show it plainly.
const unescape = (s) => String(s)
  .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
  .replace(/&quot;/g, '"').replace(/&#x27;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

const label = (k) => { const s = String(k).replace(/[._]/g, " ").trim(); return s.charAt(0).toUpperCase() + s.slice(1); };

function value(v) {
  if (v === null || v === undefined || v === "") return "(empty)";
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (Array.isArray(v)) return v.length ? v.map(value).join(", ") : "(none)";
  if (typeof v === "object") return Object.entries(v).map(([k, x]) => `${label(k)}: ${value(x)}`).join("; ");
  const s = unescape(v);
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s)) return s.slice(0, 16).replace("T", " ");
  return s.length > 300 ? s.slice(0, 300) + "…" : s;
}

// The detail lines under a sentence: changes as "from → to", everything else as "Name: value".
function lines(details) {
  if (!details || typeof details !== "object") return [];
  const out = [];
  for (const [k, v] of Object.entries(details)) {
    if (k === "changes" && v && typeof v === "object") {
      for (const [field, c] of Object.entries(v)) {
        out.push(c && typeof c === "object" && ("from" in c || "to" in c)
          ? { name: label(field), from: value(c.from), to: value(c.to) }
          : { name: label(field), text: value(c) });
      }
    } else if ((k === "before" || k === "after") && v && typeof v === "object") {
      continue; // shown as a pair below
    } else if (k === "deleted" && v && typeof v === "object") {
      const name = v.name || v.title || v.email || v.file;
      if (name) out.push({ name: "Was", text: value(name) });
    } else if (k === "values" && v && typeof v === "object") {
      for (const [field, x] of Object.entries(v)) if (x !== null && x !== "") out.push({ name: label(field), text: value(x) });
    } else if (k === "sql") {
      out.push({ name: "Query", text: value(v), code: true });
    } else {
      out.push({ name: label(k), text: value(v) });
    }
  }
  if (details.before && details.after && typeof details.before === "object") {
    for (const field of Object.keys(details.after)) {
      const a = details.before[field], b = details.after[field];
      if (JSON.stringify(a) !== JSON.stringify(b)) out.push({ name: label(field), from: value(a), to: value(b) });
    }
  }
  return out;
}

// Admin pages where each kind of record can be opened.
function link(table, id) {
  if (!id) return null;
  const n = encodeURIComponent(id);
  return {
    contacts: `/admin/inquiries/${n}`, field_entries: `/admin/field/${n}`, projects: `/admin/projects/${n}`,
    businesses: `/admin/projects/business/${n}`, pages: `/admin/content/pages/${n}`,
    uni_applications: `/admin/university/applications/${n}`, uni_problems: `/admin/university/problems/${n}`, updates: `/admin/stories/${n}`,
  }[table] || null;
}

function describe(r) {
  const who = r.user_name || r.user_email || "Someone";
  const what = thing(r.table_name);
  const name = r.details && (r.details.name || r.details.title || r.details.page || (r.table_name === "pages" && r.details.slug ? "/" + r.details.slug : null));
  const article = /^[aeiou]/i.test(what) ? "an" : "a";
  if (r.table_name === "site_styles" && r.row_id) {
    // Row id is "<scope> <selector>": say where, not the CSS selector.
    const scope = String(r.row_id).split(" ")[0];
    return { id: r.id, at: r.created_at, who, action: r.action,
      sentence: `${who} changed the website colors ${scope === "*" ? "on every page" : `on ${scope === "/" ? "Home" : scope}`}`,
      lines: lines(r.details), href: null };
  }
  // "a reply" / "an inquiry" reads better than "#12" for records with no name.
  const subject = name ? `${what} “${unescape(name)}”` : r.row_id && !/^(stripe|home)$/.test(r.row_id) ? `${what} #${r.row_id}` : `${article} ${what}`;
  return {
    id: r.id, at: r.created_at, who, action: r.action,
    sentence: `${who} ${verb(r.action, r.table_name, r.details)} ${r.action === "query" ? "the database" : subject}`,
    lines: lines(r.details), href: link(r.table_name, r.row_id),
  };
}

async function list({ userId = null, table = null, page = 1, per = 50 } = {}) {
  const where = [], args = [];
  if (userId) { args.push(userId); where.push(`a.user_id = $${args.length}`); }
  if (table) { args.push(table); where.push(`a.table_name = $${args.length}`); }
  const w = where.length ? "where " + where.join(" and ") : "";
  args.push(per + 1, (page - 1) * per);
  const { rows } = await pool.query(
    `select a.*, u.name as user_name from audit_log a left join users u on u.id = a.user_id ${w}
     order by a.id desc limit $${args.length - 1} offset $${args.length}`, args);
  const [people, tables] = await Promise.all([
    pool.query("select distinct a.user_id as id, coalesce(u.name, a.user_email) as name from audit_log a left join users u on u.id = a.user_id where a.user_id is not null order by 2"),
    pool.query("select distinct table_name from audit_log order by 1"),
  ]);
  return {
    items: rows.slice(0, per).map(describe), more: rows.length > per,
    people: people.rows, tables: tables.rows.map((t) => ({ value: t.table_name, label: things(t.table_name) })),
  };
}

module.exports = { list, describe, thing, things };
