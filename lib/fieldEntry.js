// One field entry's data: the fields, how to check them, and how to compare two versions.
// Shared by the field app API (routes/field.js) and the admin review (routes/admin-field.js).
const TYPES = ["visit", "people_served", "business_metrics", "story"];
const FIELDS = ["project_id", "business_id", "entry_type", "entry_date", "latitude", "longitude", "gps_accuracy_m",
  "people_served", "employees", "hours_worked", "monthly_revenue", "note", "location_source"];
const LABELS = {
  project_id: "Project", business_id: "Business", entry_type: "Type", entry_date: "Date", latitude: "Latitude", longitude: "Longitude",
  gps_accuracy_m: "GPS accuracy (m)", people_served: "People served", employees: "Employees", hours_worked: "Hours worked",
  monthly_revenue: "Monthly revenue (SBD)", note: "Note", location_source: "Location from",
};

// Put any entry-shaped object into the standard shape, without judging it.
function normalize(d = {}) {
  const num = (v) => (v === null || v === undefined || v === "" ? null : Number(v));
  return {
    project_id: num(d.project_id), business_id: num(d.business_id),
    entry_type: String(d.entry_type || ""), entry_date: String(d.entry_date || ""),
    latitude: num(d.latitude), longitude: num(d.longitude), gps_accuracy_m: num(d.gps_accuracy_m),
    people_served: num(d.people_served), employees: num(d.employees),
    hours_worked: num(d.hours_worked), monthly_revenue: num(d.monthly_revenue),
    note: d.note ? String(d.note).trim().slice(0, 2000) || null : null,
    // No GPS fix on site: the phone sends "site" and the server fills in the project's (or
    // business's) saved location (fillSiteLocation). Older app versions send nothing = GPS.
    location_source: !["site", "project", "business"].includes(d.location_source) ? "gps"
      : num(d.project_id) !== null ? "project" : "business",
  };
}

// Validate and normalize one entry's data. Returns { data } or { error }.
function clean(d = {}) {
  const out = normalize(d);
  if ((out.project_id === null) === (out.business_id === null)) return { error: "Choose one project or one business." };
  if (!TYPES.includes(out.entry_type)) return { error: "Choose an entry type." };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(out.entry_date)) return { error: "The date is missing." };
  if (out.location_source === "gps" && !(out.latitude !== null && out.longitude !== null && out.latitude >= -90 && out.latitude <= 90 && out.longitude >= -180 && out.longitude <= 180)) return { error: "The GPS location is missing." };
  for (const k of ["gps_accuracy_m", "people_served", "employees", "hours_worked", "monthly_revenue"]) {
    if (out[k] !== null && !(Number.isFinite(out[k]) && out[k] >= 0)) return { error: `${k.replace("_", " ")} must be zero or more.` };
  }
  for (const k of ["people_served", "employees"]) if (out[k] !== null) out[k] = Math.round(out[k]);
  return { data: out };
}

// The entry columns read back from the database, cast to match clean()'s shape. `e` is the table alias.
const select = (e = "e") => `${e}.project_id, ${e}.business_id, ${e}.entry_type, to_char(${e}.entry_date, 'YYYY-MM-DD') as entry_date,
  ${e}.latitude::float8 as latitude, ${e}.longitude::float8 as longitude, ${e}.gps_accuracy_m::float8 as gps_accuracy_m,
  ${e}.people_served, ${e}.employees, ${e}.hours_worked::float8 as hours_worked, ${e}.monthly_revenue::float8 as monthly_revenue, ${e}.note, ${e}.location_source`;

const pick = (row) => normalize(Object.fromEntries(FIELDS.map((k) => [k, row ? row[k] ?? null : null])));
const eq = (a, b) => (a ?? null) === (b ?? null) || (a !== null && a !== undefined && b !== null && b !== undefined && Number(a) === Number(b) && a !== "" && b !== "");
// The fields that differ between two versions.
const diff = (a, b) => FIELDS.filter((k) => !eq(a?.[k], b?.[k]));
const same = (a, b) => diff(a, b).length === 0;

// No GPS fix on site: use the saved location of the chosen project or business. Looked up here,
// not taken from the phone, so the stored point is always the real project location.
// Returns an error message, or null when the data is ready to save.
async function fillSiteLocation(db, data) {
  if (data.location_source === "gps") return null;
  const table = data.location_source === "project" ? "projects" : "businesses";
  const { rows } = await db.query(`select latitude::float8 as lat, longitude::float8 as lng from ${table} where id = $1`,
    [data.project_id ?? data.business_id]);
  if (!rows[0] || rows[0].lat == null || rows[0].lng == null) {
    return "This project has no saved location, so this entry needs a GPS reading. Open it, move outdoors and save again.";
  }
  data.latitude = rows[0].lat; data.longitude = rows[0].lng; data.gps_accuracy_m = null;
  return null;
}

module.exports = { fillSiteLocation, TYPES, FIELDS, LABELS, normalize, clean, select, pick, eq, diff, same };
