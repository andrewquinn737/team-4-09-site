// Version history for anything edited in the admin (table content_versions, migration 021).
// Each save stores what the thing looked like BEFORE the save, so any earlier version can
// be looked at and put back. Kept: the newest 50 per item.
const { pool } = require("../db");

async function save(kind, ref, data, userId, note = null, db = pool) {
  if (!data) return;
  await db.query("insert into content_versions (kind, ref, data, saved_by, note) values ($1, $2, $3, $4, $5)",
    [kind, String(ref), JSON.stringify(data), userId || null, note]);
  await db.query(`delete from content_versions where kind = $1 and ref = $2 and id not in
    (select id from content_versions where kind = $1 and ref = $2 order by id desc limit 50)`, [kind, String(ref)]);
}

async function list(kind, ref, limit = 20) {
  const { rows } = await pool.query(`select v.id, v.saved_at, v.note, v.data, u.name as saved_by_name
    from content_versions v left join users u on u.id = v.saved_by
    where v.kind = $1 and v.ref = $2 order by v.id desc limit $3`, [kind, String(ref), limit]);
  return rows;
}

async function get(kind, ref, id) {
  const { rows } = await pool.query("select * from content_versions where kind = $1 and ref = $2 and id = $3", [kind, String(ref), id]);
  return rows[0] || null;
}

module.exports = { save, list, get };
