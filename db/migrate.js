// Runs the SQL files in db/migrations in order, once each, when the app starts.
// A table (schema_migrations) remembers which files already ran. A Postgres advisory
// lock makes sure two servers starting at the same time don't run them twice.
const fs = require("fs");
const path = require("path");
const { pool } = require("../db");

const DIR = path.join(__dirname, "migrations");
const LOCK_ID = 409409; // any fixed number shared by all servers

async function migrate() {
  if (!pool) return console.log("migrate: no database configured, skipping");
  const client = await pool.connect();
  try {
    await client.query("select pg_advisory_lock($1)", [LOCK_ID]);
    await client.query(`create table if not exists schema_migrations (
      filename text primary key, applied_at timestamptz not null default now())`);
    const done = new Set((await client.query("select filename from schema_migrations")).rows.map((r) => r.filename));
    const files = fs.readdirSync(DIR).filter((f) => f.endsWith(".sql")).sort();
    for (const file of files) {
      if (done.has(file)) continue;
      const sql = fs.readFileSync(path.join(DIR, file), "utf8");
      // Each file runs in its own transaction: all of it applies, or none of it.
      await client.query("begin");
      try {
        await client.query(sql);
        await client.query("insert into schema_migrations (filename) values ($1)", [file]);
        await client.query("commit");
        console.log(`migrate: applied ${file}`);
      } catch (err) {
        await client.query("rollback");
        throw new Error(`migration ${file} failed: ${err.message}`);
      }
    }
  } finally {
    await client.query("select pg_advisory_unlock($1)", [LOCK_ID]).catch(() => {});
    client.release();
  }
}

module.exports = { migrate };
