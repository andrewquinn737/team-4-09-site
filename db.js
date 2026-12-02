// PostgreSQL connection (Amazon RDS).
//
// Connection details come from Elastic Beanstalk environment properties:
//   DB_HOST, DB_PORT, DB_NAME  plain values (the RDS endpoint, 5432, appdb)
//   DB_USER, DB_PASSWORD       pulled from AWS Secrets Manager by Beanstalk
// A secret can be a plain string or the JSON that RDS stores
// ({"username": "...", "password": "..."}); both work here.
const fs = require("fs");
const path = require("path");
const { Pool } = require("pg");

// If a value is the JSON form of a secret, take the field we need from it.
function fromSecret(value, field) {
  if (!value) return value;
  try {
    const parsed = JSON.parse(value);
    if (parsed && typeof parsed === "object" && parsed[field]) return parsed[field];
  } catch {
    // Not JSON: it's already the plain value.
  }
  return value;
}

// RDS requires encrypted connections. The prebuild hook downloads Amazon's RDS
// certificate bundle to rds-ca.pem so we can verify we're talking to the real database.
function sslOptions() {
  if (process.env.DB_SSL === "disable") return false; // local development database only
  const caPath = path.join(__dirname, "rds-ca.pem");
  if (fs.existsSync(caPath)) return { ca: fs.readFileSync(caPath, "utf8"), rejectUnauthorized: true };
  // Local development without the bundle: still encrypted, just not verified.
  return { rejectUnauthorized: false };
}

const configured = Boolean(process.env.DB_HOST);

const pool = configured
  ? new Pool({
      host: process.env.DB_HOST,
      port: Number(process.env.DB_PORT || 5432),
      database: process.env.DB_NAME || "appdb",
      user: fromSecret(process.env.DB_USER, "username"),
      password: fromSecret(process.env.DB_PASSWORD, "password"),
      ssl: sslOptions(),
      max: Number(process.env.DB_POOL_MAX || 5), // small pool: a db.t4g.micro allows ~80 connections
      connectionTimeoutMillis: 5000,
    })
  : null;

// A dropped idle connection (for example during RDS maintenance) emits an "error" event.
// Without a handler Node crashes the whole app, and visitors see 502 errors while it
// restarts. Log it instead; the pool opens a fresh connection on the next query.
if (pool) pool.on("error", (err) => console.error("PostgreSQL idle connection error:", err.message));

module.exports = { pool, configured };
