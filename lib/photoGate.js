// Withdrawn photos, and photos showing children without a guardian's recorded consent, must not
// be reachable by their direct address either (/img/photos/<file>, and the link-preview copies
// in /img/og/). The site's built-in photos are plain files in public/, served by express.static
// before any route runs, so app.js asks this gate first: a blocked file skips the static
// handler and reaches routes/public.js, which shows it only to signed-in staff.
const { pool } = require("../db");

let cache = { at: 0, files: new Set() };
async function hidden() {
  if (Date.now() - cache.at > 30 * 1000) {
    try {
      const { rows } = await pool.query("select file from photos where status <> 'published' or (shows_children and not guardian_consent)");
      cache = { at: Date.now(), files: new Set(rows.map((r) => r.file)) };
    } catch (err) {
      cache.at = Date.now(); // database down: keep the last list rather than retrying every request
    }
  }
  return cache.files;
}
const bust = () => { cache.at = 0; };

// The link-preview images are copies of these photos (keep in step with OG_SOURCE in routes/public.js).
let ogSource = {};
const setOgSources = (map) => { ogSource = map; };

// The photo file a path would serve, or null when the path isn't a photo.
function fileOf(path) {
  const m = /^\/img\/photos\/([^/]+)$/.exec(path);
  if (m) { try { return decodeURIComponent(m[1]); } catch (err) { return m[1]; } }
  return ogSource[path] || null;
}

async function blocked(path) {
  const file = fileOf(path);
  return Boolean(file) && (await hidden()).has(file);
}

module.exports = { blocked, bust, setOgSources, hidden };
