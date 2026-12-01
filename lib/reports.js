// Reports for the admin site. Every result number comes from APPROVED field entries,
// the same rule the public site follows, so staff and donors see the same figures.
// Kept separate from routes/admin.js so the queries are easy to find and test.
const { pool } = require("../db");

// Allowed time ranges (days). Anything else from the URL falls back to "all time",
// so user input never reaches the SQL text.
const RANGES = {
  "30": { days: 30, label: "Last 30 days" },
  "90": { days: 90, label: "Last 90 days" },
  "365": { days: 365, label: "Last 12 months" },
  "all": { days: null, label: "All time" },
};
const pickRange = (value) => (RANGES[value] ? value : "all");

// $1 = number of days, or null for all time.
const IN_RANGE = "($1::int is null or fe.entry_date >= current_date - $1::int)";

async function getReport(rangeKey) {
  const days = RANGES[rangeKey].days;
  const [kpis, business, pillars, months, businesses, attention] = await Promise.all([
    // Headline numbers. Pending is always "right now" (the review queue), not ranged.
    pool.query(`select
        coalesce(sum(fe.people_served) filter (where fe.review_status = 'approved' and ${IN_RANGE}), 0)::int as people_served,
        count(*) filter (where fe.review_status = 'approved' and ${IN_RANGE})::int as approved,
        count(*) filter (where fe.review_status = 'rejected' and ${IN_RANGE})::int as rejected,
        count(*) filter (where fe.review_status = 'pending')::int as pending,
        min(fe.entry_date) filter (where fe.review_status = 'pending') as oldest_pending
      from field_entries fe`, [days]),

    pool.query(`select count(*)::int as businesses,
        coalesce(sum(people_employed), 0)::int as jobs,
        coalesce(round(avg(sustainability_pct)), 0)::int as avg_sustainability,
        count(*) filter (where sustainability_pct >= 100)::int as self_sustaining
      from businesses`),

    // People served per pillar (every pillar listed, even with no results yet).
    pool.query(`select p.name, p.theme,
        count(distinct pr.id)::int as projects,
        count(fe.id)::int as entries,
        coalesce(sum(fe.people_served), 0)::int as people_served
      from pillars p
      left join projects pr on pr.pillar_id = p.id
      left join field_entries fe on fe.project_id = pr.id and fe.review_status = 'approved' and ${IN_RANGE}
      group by p.id, p.name, p.theme, p.sort_order
      order by p.sort_order`, [days]),

    // Trend: the last 6 calendar months, including months with nothing approved.
    pool.query(`select to_char(m.month, 'Mon YYYY') as label,
        count(fe.id)::int as entries,
        coalesce(sum(fe.people_served), 0)::int as people_served
      from generate_series(date_trunc('month', current_date) - interval '5 months',
                           date_trunc('month', current_date), interval '1 month') as m(month)
      left join field_entries fe
        on fe.review_status = 'approved' and date_trunc('month', fe.entry_date) = m.month
      group by m.month
      order by m.month`),

    // Each business with its latest approved monthly revenue.
    pool.query(`select b.name, b.province, b.people_employed, b.sustainability_pct,
        latest.monthly_revenue, latest.entry_date as last_update
      from businesses b
      left join lateral (
        select fe.monthly_revenue, fe.entry_date from field_entries fe
        where fe.business_id = b.id and fe.review_status = 'approved'
        order by fe.entry_date desc, fe.id desc limit 1
      ) latest on true
      order by b.sustainability_pct desc, b.name`),

    // Active or planned projects with no approved update in 60 days (or ever):
    // the ones staff should visit or follow up on.
    pool.query(`select pr.name, p.name as pillar, pr.status,
        max(fe.entry_date) filter (where fe.review_status = 'approved') as last_approved
      from projects pr
      join pillars p on p.id = pr.pillar_id
      left join field_entries fe on fe.project_id = pr.id
      where pr.status <> 'completed'
      group by pr.id, pr.name, p.name, pr.status
      having coalesce(max(fe.entry_date) filter (where fe.review_status = 'approved'), date '1900-01-01')
             < current_date - 60
      order by last_approved nulls first, pr.name`),
  ]);

  // Bar widths as a percent of the largest value (0–100), worked out here so the
  // view only draws them. Charts are SVG, which the security policy allows.
  const withPct = (rows, key) => {
    const max = Math.max(0, ...rows.map((r) => r[key]));
    return rows.map((r) => ({ ...r, pct: max ? Math.round((r[key] / max) * 100) : 0 }));
  };

  return {
    kpis: kpis.rows[0],
    business: business.rows[0],
    pillars: withPct(pillars.rows, "people_served"),
    months: withPct(months.rows, "people_served"),
    businesses: businesses.rows,
    attention: attention.rows,
  };
}

// Approved entries in the range, for the CSV export. Field entries hold no
// beneficiary personal information, so the export doesn't either.
async function getExportRows(rangeKey) {
  const { rows } = await pool.query(`select fe.id, fe.entry_date, fe.entry_type,
      coalesce(pr.name, b.name) as project_or_business,
      case when fe.business_id is not null then 'Business' else p.name end as pillar,
      fe.people_served, fe.employees, fe.hours_worked, fe.monthly_revenue, fe.note,
      u.name as recorded_by, fe.reviewed_at
    from field_entries fe
    left join projects pr on pr.id = fe.project_id
    left join pillars p on p.id = pr.pillar_id
    left join businesses b on b.id = fe.business_id
    left join users u on u.id = fe.recorded_by
    where fe.review_status = 'approved' and ${IN_RANGE}
    order by fe.entry_date desc, fe.id desc`, [RANGES[rangeKey].days]);
  return rows;
}

// One CSV cell. Quotes every value, doubles inner quotes, and puts an apostrophe in
// front of anything starting with = + - @ so Excel can't run it as a formula
// (CSV/formula injection: a note typed in the field app could otherwise do that).
function csvCell(value) {
  if (value === null || value === undefined) return '""';
  let s = value instanceof Date ? value.toISOString().slice(0, 10) : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return '"' + s.replace(/"/g, '""') + '"';
}

function toCsv(rows) {
  const headers = ["id", "entry_date", "entry_type", "project_or_business", "pillar", "people_served",
    "employees", "hours_worked", "monthly_revenue", "note", "recorded_by", "reviewed_at"];
  const lines = [headers.join(",")];
  for (const r of rows) lines.push(headers.map((h) => csvCell(r[h])).join(","));
  return lines.join("\r\n") + "\r\n";
}

module.exports = { RANGES, pickRange, getReport, getExportRows, toCsv, csvCell };
