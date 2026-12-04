// Admin > Pages & stories > Site editor: which wording each public page shows, and where.
//
// Every fixed piece of wording in the public templates is written as
//   <%= t("page.key", "Default wording") %>
// t() shows the site_text row with that key when there is one, else the default. This
// module reads the templates once at startup and lists those calls page by page, in the
// order they appear, grouped into the page's sections, so the editor can show a form of
// "everything on this page". Saving a value equal to the default (or empty) removes the
// row, so the template's wording shows again.
const fs = require("fs");
const path = require("path");

const VIEWS = path.join(__dirname, "..", "views");

// The editor's list of built-in pages, in sidebar order.
const PAGES = [
  { id: "home", file: "home.ejs", label: "Home", url: "/" },
  { id: "about", file: "about.ejs", label: "About", url: "/about" },
  { id: "staff", file: "staff.ejs", label: "Meet the team", url: "/staff" },
  { id: "work", file: "work.ejs", label: "Our work", url: "/our-work" },
  { id: "pillar", file: "pillar.ejs", label: "Pillar pages (Education, Basic Needs, and Job Creation)", url: "/our-work/education", note: "The same layout is used by all three pillar pages; each pillar's own name and summary are under Database > Pillars." },
  { id: "impact", file: "impact.ejs", label: "Impact", url: "/impact" },
  { id: "businesses", file: "businesses.ejs", label: "Our businesses", url: "/our-businesses" },
  { id: "accountability", file: "accountability.ejs", label: "Accountability", url: "/accountability" },
  { id: "involved", file: "get-involved.ejs", label: "Get involved", url: "/get-involved" },
  { id: "contact", file: "contact.ejs", label: "Contact", url: "/contact" },
  { id: "contact_thanks", file: "contact-thanks.ejs", label: "Contact: message sent", url: "/contact/thanks" },
  { id: "donate", file: "donate.ejs", label: "Give online", url: "/give/donate" },
  { id: "donate_thanks", file: "donate-thanks.ejs", label: "Give: thank you", url: "/give/thanks" },
  { id: "privacy", file: "privacy.ejs", label: "Privacy policy", url: "/privacy" },
  { id: "university", file: "university.ejs", label: "University project board", url: "/university-projects" },
  { id: "university_problem", file: "university-problem.ejs", label: "University project brief and application form", url: "/university-projects" },
  { id: "header", file: "partials/header.ejs", label: "Site header (every page)", url: "/" },
  { id: "back", file: "partials/back-link.ejs", label: "Back link (several pages)", url: "/our-work/education" },
  { id: "footer", file: "partials/footer.ejs", label: "Site footer (every page)", url: "/" },
  { id: "cta", file: "partials/page-cta.ejs", label: "Closing banner (bottom of most pages)", url: "/about#page-cta-heading" },
];

// Shared site_text rows (written as text.KEY in the templates) and how to fill them in.
const SHARED_HINTS = {
  core_values: "One value per part, written as Name|Description, with parts separated by ;",
  program_stats: "Headline numbers on Home (first three) and Impact (all), written as Number|Label, separated by ;",
  program_stats_source: "Where the headline numbers come from, shown under them",
  country_facts: "Why the Solomon Islands (About): Number|Label, separated by ;",
  business_pilots: "Our businesses, What's next: Name|Stage|Description, separated by ;",
  contact_phones: "Separate several numbers with ·",
};

const CALL = /\bt\(\s*"((?:[^"\\]|\\.)*)"\s*,\s*("(?:[^"\\]|\\.)*")\s*\)/g;
const SHARED = /\b(?:text|site)\.([a-z_]+)\b/g;
const HERO = { "hero-eyebrow": "Top banner: small label", "hero-title": "Top banner: title", "hero-lead": "Top banner: intro", "hero-badge": "Top banner: badge" };

// What kind of wording a call is, from the HTML element it sits in.
function kindAt(src, pos, key) {
  const tail = key.split(".").pop().replace(/-\d+$/, "");
  if (HERO[tail]) return { kind: HERO[tail], hero: true };
  if (/^cta-|^(eyebrow|title|text|label)$/.test(tail) && key.startsWith("cta.")) return { kind: { eyebrow: "Small label", title: "Heading", text: "Paragraph", label: "Button" }[tail] || "Text" };
  const before = src.slice(Math.max(0, pos - 600), pos).replace(/<%[\s\S]*?%>/g, "");
  const tags = [...before.matchAll(/<([a-zA-Z][a-zA-Z0-9]*)\b([^>]*)>/g)];
  const last = tags[tags.length - 1];
  if (!last) return { kind: "Text" };
  const tag = last[1].toLowerCase(), attrs = last[2];
  if (/class="[^"]*\beyebrow\b/.test(attrs)) return { kind: "Small label", eyebrow: true };
  if (tag === "h1") return { kind: "Page title", heading: true };
  if (tag === "h2") return { kind: "Section heading", heading: true };
  if (tag === "h3" || tag === "h4") return { kind: "Heading" };
  if (tag === "p" && /\blead\b/.test(attrs)) return { kind: "Intro" };
  if (tag === "p" || tag === "figcaption") return { kind: "Paragraph" };
  if (tag === "a" || tag === "button") return { kind: "Button or link" };
  if (tag === "li") return { kind: "List item" };
  if (tag === "label" || tag === "legend") return { kind: "Form label" };
  if (tag === "option") return { kind: "Choice" };
  return { kind: "Text" };
}

let cache = null;
function registry() {
  if (cache && process.env.NODE_ENV === "production") return cache;
  const donationSelection = fs.readFileSync(path.join(VIEWS, "partials/donation-selection.ejs"), "utf8");
  const pages = PAGES.map((p) => {
    const src = fs.readFileSync(path.join(VIEWS, p.file), "utf8")
      .replace('<%- include("partials/donation-selection") %>', () => donationSelection);
    const found = [];
    for (const m of src.matchAll(CALL)) {
      let fallback;
      try { fallback = JSON.parse(m[2]); } catch { continue; }
      const key = JSON.parse(`"${m[1]}"`);
      // A key without a page prefix is a shared site_text row (mission, contact details...).
      if (!key.includes(".")) found.push({ pos: m.index, key, fallback, shared: true, kind: "Shared text" });
      else found.push({ pos: m.index, key, fallback, ...kindAt(src, m.index, m[1]) });
    }
    for (const m of src.matchAll(SHARED)) found.push({ pos: m.index, key: m[1], shared: true, kind: "Shared text" });
    if (p.id === "footer") for (const m of src.matchAll(/\bs\.([a-z_]+)\b/g)) found.push({ pos: m.index, key: m[1], shared: true, kind: "Shared text" });
    // Wording passed to the top banner (the page-hero include), and text read in the
    // template's opening script block (before any HTML), which goes last.
    const heroAt = src.indexOf('include("partials/page-hero"');
    const heroEnd = heroAt < 0 ? -1 : src.indexOf("})", heroAt);
    const firstInclude = src.indexOf("include(");
    for (const f of found) {
      if (heroAt >= 0 && f.pos > heroAt && f.pos < heroEnd) {
        const prop = src.slice(Math.max(heroAt, f.pos - 40), f.pos).match(/hero(Eyebrow|Title|Lead|Badge)\s*:\s*$/);
        f.hero = true;
        if (prop) f.kind = HERO["hero-" + prop[1].toLowerCase()];
      } else if (f.shared && firstInclude > 0 && f.pos < firstInclude) {
        f.pos += 1e9;
      }
    }
    found.sort((a, b) => (b.hero - a.hero) || a.pos - b.pos);

    // One entry per key (the same wording can appear twice, e.g. a button in two places).
    const seen = new Set();
    const fields = found.filter((f) => (seen.has(f.key) ? false : seen.add(f.key)));

    // Sections: the top banner, then a new section at each small label or section heading
    // (a small label followed by its heading stays one section).
    const sections = [];
    let cur = null;
    for (const f of fields) {
      const startsNew = !cur || (f.hero && !cur.hero) || (!f.hero && cur.hero)
        || ((f.eyebrow || f.heading) && !(f.heading && cur.fields.length === 1 && cur.fields[0].eyebrow));
      const extra = f.pos >= 1e9;
      if (startsNew || (extra && !cur.extra)) { cur = { hero: Boolean(f.hero), extra, title: extra ? "More text on this page" : null, fields: [] }; sections.push(cur); }
      cur.fields.push(f);
      if (!cur.title && (f.heading || f.kind === "Top banner: title") && f.fallback) cur.title = f.fallback;
    }
    sections.forEach((s, i) => {
      if (s.hero) s.title = "Top banner";
      if (!s.title) s.title = s.fields.find((f) => f.fallback)?.fallback || (s.fields.every((f) => f.shared) ? "More text on this page" : `Section ${i + 1}`);
      if (s.title.length > 60) s.title = s.title.slice(0, 57) + "…";
    });
    return { ...p, fields, sections };
  });
  cache = { pages, byId: Object.fromEntries(pages.map((p) => [p.id, p])) };
  return cache;
}

// ---- A small, safe text format for custom pages ---------------------------------------------
//   blank line = new paragraph    ## Heading    - list item    **bold**    [link text](https://…)
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
function inline(s) {
  return esc(s)
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (all, text, url) => {
      const u = url.replace(/&amp;/g, "&");
      if (!/^(https?:\/\/|\/(?!\/)|mailto:|tel:|#)/i.test(u)) return all;
      const ext = /^https?:/i.test(u);
      return `<a href="${esc(u)}"${ext ? ' rel="noopener" target="_blank"' : ""}>${text}</a>`;
    });
}
function richText(src) {
  const blocks = String(src || "").replace(/\r\n?/g, "\n").trim().split(/\n\s*\n/);
  return blocks.filter((b) => b.trim()).map((b) => {
    const lines = b.split("\n");
    if (lines.every((l) => /^\s*[-*]\s+/.test(l))) return "<ul>" + lines.map((l) => `<li>${inline(l.replace(/^\s*[-*]\s+/, ""))}</li>`).join("") + "</ul>";
    if (/^##\s+/.test(lines[0]) && lines.length === 1) return `<h3>${inline(lines[0].replace(/^##\s+/, ""))}</h3>`;
    return `<p>${lines.map(inline).join("<br>")}</p>`;
  }).join("\n");
}

// ---- Page wording: hidden text, **bold** and [links] -----------------------------------------
// Templates print wording with <%= t(...) %>, which escapes it. So t() marks wording instead,
// and finish() fixes up the finished page:
//   - wording saved as "hidden" (an empty value): the element around it (a paragraph, heading,
//     button, list item...) is removed, and its parent too if that leaves it empty.
//   - wording with **bold** or [text](link): turned into real bold and links, except inside a
//     tag's attribute or the <title>, where the marks are just removed.
const HIDE = "\uE000", OPEN = "\uE001", CLOSE = "\uE002", GONE = "\uE003";
function mark(value) {
  if (value === "") return HIDE;
  return /\*\*|\]\(/.test(value) ? OPEN + value + CLOSE : value;
}
const plain = (s) => s.replace(/\*\*(.+?)\*\*/g, "$1").replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, "$1");
// `s` is already HTML-escaped by the template.
const richInline = (s) => s
  .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
  .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (all, text, url) => {
    const u = url.replace(/&amp;/g, "&").replace(/&#39;/g, "'");
    if (!/^(https?:\/\/|\/(?!\/)|mailto:|tel:|#)/i.test(u) || /["<>]/.test(u)) return text;
    const ext = /^https?:/i.test(u);
    return `<a href="${esc(u)}"${ext ? ' rel="noopener" target="_blank"' : ""}>${text}</a>`;
  });
const EMPTY_EL = new RegExp(`<(p|h[1-6]|li|a|span|small|strong|em|label|figcaption|button|dt|dd|blockquote|div|ul|ol|section)\\b[^>]*>((?:\\s|<svg\\b[\\s\\S]*?<\\/svg>)*)[${HIDE}${GONE}]((?:\\s|<svg\\b[\\s\\S]*?<\\/svg>|[${GONE}])*)<\\/\\1>`, "g");
// ---- Visual editor (Admin > Pages & stories): /page?edit=1 shown to signed-in staff --------
// In edit mode t() wraps each editable piece of wording as EDIT_A key EDIT_B shown EDIT_C, and
// finish() turns it into <span class="srca-edit" data-k="key"> (or just the text inside a tag's
// attribute, the <title>, an <option> or a <textarea>). Hidden wording is shown, dimmed, so it
// can be switched back on.
const EDIT_A = "\uE004", EDIT_B = "\uE005", EDIT_C = "\uE006";
const editMark = (key, shown, hidden) => EDIT_A + key + (hidden ? "!" : "") + EDIT_B + shown + EDIT_C;
// Database text the visual editor can change in place (templates print it with e(table, row, col)):
// table -> label, the columns staff may edit, and where the whole record is edited.
const DB_EDIT = {
  pillars: { label: "Pillar", cols: { name: "Name", summary: "Summary", subtitle: "Subtitle", goal_statement: "Goal statement", goals: "Goals (separate with ;)" }, admin: (id) => `/admin/db/t/pillars/edit?pk=${id}` },
  projects: { label: "Project", cols: { name: "Name", summary: "Summary", province: "Province" }, admin: (id) => `/admin/db/t/projects/edit?pk=${id}` },
  businesses: { label: "Business", cols: { name: "Name", what_it_does: "What it does", province: "Province" }, admin: (id) => `/admin/db/t/businesses/edit?pk=${id}` },
  people: { label: "Person", cols: { name: "Name", title: "Role", bio: "Bio" }, admin: (id) => `/admin/records/people/${id}` },
  partners: { label: "Partner", cols: { name: "Name" }, admin: (id) => `/admin/records/partners/${id}` },
  documents: { label: "Document", cols: { title: "Title" }, admin: (id) => `/admin/records/documents/${id}` },
  updates: { label: "Story", cols: { title: "Title", summary: "Summary" }, admin: (id) => `/admin/stories/${id}` },
  photos: { label: "Photo", cols: { caption: "Caption" }, admin: (id) => `/admin/photos/${id}` },
  giving_levels: { label: "Gift option", cols: { title: "Title", description: "Description" }, admin: (id) => `/admin/records/giving_levels/${id}` },
  campaigns: { label: "Fundraising goal", cols: { title: "Title", summary: "Summary" }, admin: (id) => `/admin/records/campaigns/${id}` },
  uni_problems: { label: "University problem", cols: { title: "Title", summary: "Summary" }, admin: (id) => `/admin/university/problems/${id}` },
  field_entries: { label: "Field update", cols: { note: "Note" }, admin: (id) => `/admin/db/t/field_entries/edit?pk=${id}` },
};
// Shared rows the visual editor must not offer (read as data, not shown as wording).
const SHARED_NO_EDIT = new Set(["give_bank_details", "program_stats", "country_facts", "business_pilots"]);

// Keys the visual editor may change: each page's own wording ("page.key"). Shared rows are
// marked "shared.KEY" and database text "db.TABLE.ID.COLUMN" (see describe in routes/admin-site.js).
let editable = null;
function editableKeys() {
  if (!editable || process.env.NODE_ENV !== "production") {
    editable = new Map();
    for (const p of registry().pages) for (const f of p.fields) if (!f.shared && f.key.includes(".") && !editable.has(f.key)) editable.set(f.key, { page: p, field: f });
  }
  return editable;
}
function lastOpen(all, at, tag) { return all.lastIndexOf("<" + tag, at) > all.lastIndexOf("</" + tag, at); }
function finish(html, { edit = false } = {}) {
  if (edit && html.indexOf(EDIT_A) >= 0) {
    html = html.replace(new RegExp(`${EDIT_A}([a-z0-9_.-]+)(!?)${EDIT_B}([\\s\\S]*?)${EDIT_C}`, "g"), (m, key, hidden, inner, at, all) => {
      const inTag = all.lastIndexOf("<", at) > all.lastIndexOf(">", at);
      if (inTag || lastOpen(all, at, "title") || lastOpen(all, at, "option") || lastOpen(all, at, "textarea") || lastOpen(all, at, "script")) return inner;
      return `<span class="srca-edit${hidden ? " srca-edit-hidden" : ""}" data-k="${key}"${hidden ? " data-hidden=\"1\"" : ""}>${inner}</span>`;
    });
  }
  if (html.indexOf(OPEN) >= 0) {
    html = html.replace(new RegExp(`${OPEN}([\\s\\S]*?)${CLOSE}`, "g"), (m, inner, at, all) => {
      const inTag = all.lastIndexOf("<", at) > all.lastIndexOf(">", at);
      const inTitle = all.lastIndexOf("<title", at) > all.lastIndexOf("</title", at);
      return inTag || inTitle ? plain(inner) : richInline(inner);
    });
  }
  if (html.indexOf(HIDE) >= 0) {
    for (let i = 0; i < 4; i++) {
      const next = html.replace(EMPTY_EL, GONE);
      if (next === html) break;
      html = next;
    }
    html = html.split(HIDE).join("").split(GONE).join("");
  }
  if (edit) html = html.replace(/\uE004[a-z0-9_.-]*!?\uE005|[\uE004-\uE006]/g, "");
  return html;
}

module.exports = { registry, PAGES, SHARED_HINTS, richText, esc, mark, finish, editMark, editableKeys, DB_EDIT, SHARED_NO_EDIT };
