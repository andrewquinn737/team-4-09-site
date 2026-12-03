// Database admin helpers: describe tables from PostgreSQL's own catalog, turn form input
// into typed values, write the audit log, and run read-only SQL.
// Table and column names only ever come from the catalog (never from the request), and
// values are always passed as query parameters, so this can't be used for SQL injection.
const { pool } = require("../db");

// Never shown: login sessions and the stored secret key.
const HIDDEN = new Set(["sessions", "app_secrets", "field_photo_chunks", "user_passkeys", "user_recovery_codes", "stripe_events", "password_resets"]);
// Shown but never changed here: staff accounts (use Staff users), the migration
// history, and the audit log (it must stay complete and unedited).
const READ_ONLY = new Set(["users", "schema_migrations", "audit_log", "field_devices", "donations"]);
// Never shown, even read-only.
// Shown on the edit form but never typed in: worked out by the database (migration 020).
const COMPUTED_COLUMNS = { campaigns: new Set(["raised_amount", "donor_count", "updated_at"]) };
const HIDDEN_COLUMNS = { users: new Set(["password_hash", "totp_secret", "totp_last_step"]), field_devices: new Set(["token_hash"]) };

const q = (name) => '"' + String(name).replace(/"/g, '""') + '"'; // quote an identifier from the catalog

async function listTables() {
  const { rows } = await pool.query(`
    select c.relname as name, c.reltuples::bigint as estimate
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r'
    order by c.relname`);
  const tables = rows.filter((r) => !HIDDEN.has(r.name));
  // Exact counts (tables here are small).
  for (const t of tables) {
    t.count = Number((await pool.query(`select count(*) from public.${q(t.name)}`)).rows[0].count);
    t.readOnly = READ_ONLY.has(t.name);
  }
  return tables;
}

// Columns, types and primary key for one table, or null if it isn't a visible table.
async function describe(table) {
  if (HIDDEN.has(table)) return null;
  const exists = await pool.query(
    "select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' and c.relname = $1", [table]);
  if (!exists.rowCount) return null;
  const { rows } = await pool.query(`
    select a.attname as name,
           format_type(a.atttypid, a.atttypmod) as pg_type,
           t.typcategory as category,
           not a.attnotnull as nullable,
           pg_get_expr(d.adbin, d.adrelid) as default_expr,
           a.attidentity <> '' as identity,
           a.attgenerated <> '' as generated,
           coalesce(i.indisprimary, false) as pk
    from pg_attribute a
    join pg_type t on t.oid = a.atttypid
    left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
    left join pg_index i on i.indrelid = a.attrelid and i.indisprimary and a.attnum = any(i.indkey)
    where a.attrelid = ('public.' || quote_ident($1))::regclass and a.attnum > 0 and not a.attisdropped
    order by a.attnum`, [table]);
  const hidden = HIDDEN_COLUMNS[table] || new Set();
  const columns = rows.filter((c) => !hidden.has(c.name)).map((c) => ({
    ...c,
    kind: kindOf(c),
    // Filled in by the database: identity/serial ids and generated columns.
    auto: c.identity || c.generated || (c.pk && /nextval\(/.test(c.default_expr || "")) || !!(COMPUTED_COLUMNS[table] && COMPUTED_COLUMNS[table].has(c.name)),
  }));
  const pk = columns.filter((c) => c.pk);
  return { table, columns, pk: pk.length === 1 ? pk[0] : null, readOnly: READ_ONLY.has(table) || pk.length !== 1 };
}

function kindOf(c) {
  if (c.category === "A") return "array";
  if (c.pg_type === "boolean") return "boolean";
  if (/^(json|jsonb)$/.test(c.pg_type)) return "json";
  if (c.category === "N") return "number";
  if (c.pg_type === "date") return "date";
  if (/^timestamp/.test(c.pg_type)) return "timestamp";
  return "text";
}

// Display a value in a table cell.
function show(value) {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toISOString().replace("T", " ").replace(/\.\d{3}Z$/, " UTC");
  if (Array.isArray(value)) return value.join(", ");
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

// Value to put in a form input.
function formValue(col, value) {
  if (value === null || value === undefined) return "";
  if (col.kind === "array") return value.join("\n");
  if (col.kind === "json") return JSON.stringify(value, null, 2);
  if (col.kind === "date" && value instanceof Date) return value.toISOString().slice(0, 10);
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

// Form body -> { values: {column: typedValue}, errors: [] }. Blank means NULL; on create,
// a blank column with a default is left out so the database fills it in.
function readForm(desc, body, creating) {
  const values = {};
  const errors = [];
  for (const col of desc.columns) {
    if (col.auto) continue;
    let raw = body[`f_${col.name}`];
    let v;
    if (col.kind === "boolean") {
      v = raw === "on";
    } else {
      raw = raw === undefined ? "" : String(raw);
      if (raw.trim() === "") {
        if (creating && col.default_expr) continue;
        if (!col.nullable) { errors.push(`${col.name} is required.`); continue; }
        v = null;
      } else if (col.kind === "array") {
        v = raw.split("\n").map((s) => s.trim()).filter(Boolean);
      } else if (col.kind === "json") {
        try { v = JSON.stringify(JSON.parse(raw)); } catch { errors.push(`${col.name} must be valid JSON.`); continue; }
      } else if (col.kind === "number") {
        if (!/^-?\d+(\.\d+)?$/.test(raw.trim())) { errors.push(`${col.name} must be a number.`); continue; }
        v = raw.trim();
      } else {
        v = raw;
      }
    }
    values[col.name] = v;
  }
  return { values, errors };
}

async function insertRow(desc, values) {
  const cols = Object.keys(values);
  const byName = Object.fromEntries(desc.columns.map((c) => [c.name, c]));
  const sql = cols.length
    ? `insert into public.${q(desc.table)} (${cols.map(q).join(", ")}) values (${cols.map((c, i) => `$${i + 1}::${byName[c].pg_type}`).join(", ")}) returning ${q(desc.pk.name)} as pk`
    : `insert into public.${q(desc.table)} default values returning ${q(desc.pk.name)} as pk`;
  return (await pool.query(sql, cols.map((c) => values[c]))).rows[0].pk;
}

async function updateRow(desc, pkValue, values) {
  const cols = Object.keys(values);
  if (!cols.length) return;
  const byName = Object.fromEntries(desc.columns.map((c) => [c.name, c]));
  const sets = cols.map((c, i) => `${q(c)} = $${i + 1}::${byName[c].pg_type}`).join(", ");
  const r = await pool.query(
    `update public.${q(desc.table)} set ${sets} where ${q(desc.pk.name)} = $${cols.length + 1}::${desc.pk.pg_type}`,
    [...cols.map((c) => values[c]), pkValue]);
  if (!r.rowCount) throw new Error("That row no longer exists.");
}

async function deleteRow(desc, pkValue) {
  const r = await pool.query(`delete from public.${q(desc.table)} where ${q(desc.pk.name)} = $1::${desc.pk.pg_type}`, [pkValue]);
  if (!r.rowCount) throw new Error("That row no longer exists.");
}

async function getRow(desc, pkValue) {
  const cols = desc.columns.map((c) => q(c.name)).join(", ");
  const r = await pool.query(`select ${cols} from public.${q(desc.table)} where ${q(desc.pk.name)} = $1::${desc.pk.pg_type}`, [pkValue]);
  return r.rows[0] || null;
}

// One page of rows, optionally filtered by a search over the text-like columns.
async function listRows(desc, { search = "", page = 1, perPage = 50 } = {}) {
  const cols = desc.columns.map((c) => q(c.name)).join(", ");
  const params = [];
  let where = "";
  if (search) {
    params.push(`%${search}%`);
    where = "where " + desc.columns.map((c) => `${q(c.name)}::text ilike $1`).join(" or ");
  }
  const order = desc.pk ? `order by ${q(desc.pk.name)} desc` : "";
  const total = Number((await pool.query(`select count(*) from public.${q(desc.table)} ${where}`, params)).rows[0].count);
  params.push(perPage, (page - 1) * perPage);
  const rows = (await pool.query(
    `select ${cols} from public.${q(desc.table)} ${where} ${order} limit $${params.length - 1} offset $${params.length}`, params)).rows;
  return { rows, total, pages: Math.max(1, Math.ceil(total / perPage)) };
}

// Friendly text for common database errors.
function dbError(err) {
  if (err.code === "23503" || err.code === "23001") return "This row is linked to other records, so it can't be removed or changed that way. Update or remove the linked records first.";
  if (err.code === "23505") return "Another row already has that value, and it must be unique.";
  if (err.code === "23514") return `A value isn't allowed by the table's rules (${err.constraint || "check"}).`;
  if (err.code === "22P02" || err.code === "22007" || err.code === "22008") return `A value has the wrong format: ${err.message}`;
  return err.message;
}

async function audit(req, action, table, rowId, details = {}) {
  const u = req.session.user;
  await pool.query(
    "insert into audit_log (user_id, user_email, action, table_name, row_id, details) values ($1, $2, $3, $4, $5, $6)",
    [u.id, u.email, action, table, rowId == null ? null : String(rowId), JSON.stringify(details)]);
}

// Run an admin's SQL as the read-only role, in a READ ONLY transaction, 5-second timeout,
// at most 500 rows, and ONE statement only. queryMode "extended" matters: with an empty
// parameter list the pg library otherwise uses the simple protocol, which runs
// "commit; drop table x" as two statements, escaping the read-only transaction and role.
// The extended protocol rejects anything with more than one statement.
async function runReadOnly(sql) {
  const client = await pool.connect();
  const started = Date.now();
  try {
    await client.query("begin read only");
    await client.query("set local statement_timeout = '5s'");
    await client.query("set local role srca_readonly");
    const result = await client.query({ text: sql, values: [], rowMode: "array", queryMode: "extended" });
    if (Array.isArray(result)) throw new Error("Run one statement at a time.");
    return {
      fields: (result.fields || []).map((f) => f.name),
      rows: (result.rows || []).slice(0, 500),
      total: (result.rows || []).length,
      ms: Date.now() - started,
      command: result.command,
    };
  } finally {
    await client.query("rollback").catch(() => {});
    client.release();
  }
}

const isHidden = (table) => HIDDEN.has(table);
module.exports = { isHidden, listTables, describe, show, formValue, readForm, insertRow, updateRow, deleteRow, getRow, listRows, dbError, audit, runReadOnly };
