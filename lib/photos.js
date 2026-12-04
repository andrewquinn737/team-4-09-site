// Turning an uploaded photo plus the consent questions into a row in the photos table.
// Used by every photo picker in the admin (stories, pages, the photo library).
// The rule the whole site follows: a photo showing children is only published when a parent
// or guardian's consent is recorded. Saying "no consent yet" still saves the photo, but it
// stays hidden from the public site until consent is recorded.
const { pool } = require("../db");

const PLACEMENTS = { gallery: "Pillar page gallery", update: "Stories", about: "About page", banner: "Page banner", card: "Card", hero: "Home banner" };

// Read the consent fields a picker sends (prefix "np_"). Returns { values } or { error }.
function read(body, prefix = "np_") {
  const v = (k) => String(body[prefix + k] || "").trim();
  const file = v("file");
  if (!file) return { values: null };
  if (!/^[a-z0-9][a-z0-9._-]+\.(jpg|png|webp)$/.test(file)) return { error: "That upload didn't finish. Choose the photo again." };
  const alt = v("alt").slice(0, 300);
  if (!alt) return { error: "Describe the new photo in a few words (for people who can't see it)." };
  // "none": no one who can be recognized; "no" (older forms) or "adults": adults only; "yes": children.
  const children = v("children") === "adults" ? "no" : v("children");
  if (!["yes", "no", "none"].includes(children)) return { error: "Say whether the new photo shows people, and whether any are under 18." };
  const consentBy = v("consent_by").slice(0, 200);
  const guardian = children === "yes" && v("guardian") === "on";
  if (children === "yes" && guardian && !consentBy) return { error: "Write who gave the guardian consent (name and relationship)." };
  if (children === "no" && !consentBy) return { error: "Write who agreed to the photo being published (the people in it, or who asked them)." };
  return {
    values: {
      file, alt_text: alt, caption: v("caption").slice(0, 300) || null,
      shows_children: children === "yes", guardian_consent: guardian, shows_people: children !== "none",
      consent_given_by: consentBy || null, consent_recorded_on: consentBy ? new Date().toISOString().slice(0, 10) : null,
      consent_note: v("consent_note").slice(0, 500) || null,
    },
  };
}

async function create(values, { placement = "gallery", pillarId = null, userId = null } = {}, db = pool) {
  const { rows } = await db.query(
    `insert into photos (file, alt_text, caption, pillar_id, placement, shows_children, guardian_consent, consent_given_by,
                         consent_recorded_on, consent_note, status, uploaded_by, sort_order, shows_people)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'published', $11, 100, $12)
     on conflict (file) do nothing returning id`,
    [values.file, values.alt_text, values.caption, pillarId, placement, values.shows_children, values.guardian_consent,
     values.consent_given_by, values.consent_recorded_on, values.consent_note, userId, values.shows_people !== false]);
  return rows[0] ? rows[0].id : null;
}

// True when the public may see it (published, and children only with guardian consent).
const showable = (p) => p && p.status === "published" && (!p.shows_children || p.guardian_consent);

// The upload answers to show again when a form comes back with an error, so the person
// doesn't have to upload the photo a second time.
function keep(body, prefix = "np_") {
  const out = {};
  for (const k of ["file", "alt", "caption", "children", "guardian", "consent_by", "consent_note"]) out[k] = String(body[prefix + k] || "").slice(0, 500);
  return /^[a-z0-9][a-z0-9._-]+\.(jpg|png|webp)$/.test(out.file) ? out : null;
}

module.exports = { read, create, keep, showable, PLACEMENTS };
