// Team 4-09 web app: Express server for AWS Elastic Beanstalk.
// Beanstalk's nginx listens on port 80 and forwards to this app on PORT (8080).
const path = require("path");
const express = require("express");
const { pool, configured } = require("./db");

const app = express();
const PORT = process.env.PORT || 8080;

// Behind the load balancer, so trust its X-Forwarded-* headers (client IP, protocol).
app.set("trust proxy", true);

// Backup HTTP -> HTTPS redirect. The load balancer already redirects port 80
// (.ebextensions/https-redirect.config); this catches anything that slips past it.
app.use((req, res, next) => {
  if (req.path !== "/health" && req.get("x-forwarded-proto") === "http") {
    return res.redirect(301, `https://${req.get("host")}${req.originalUrl}`);
  }
  next();
});

app.use(express.static(path.join(__dirname, "public")));

// Health check for the load balancer and Beanstalk (must be fast and not need the DB,
// so one slow query can't make Beanstalk think the server is down).
app.get("/health", (req, res) => res.json({ status: "ok" }));

// Database check: proves the app can reach PostgreSQL through the private subnets.
app.get("/api/db-check", async (req, res) => {
  if (!configured) return res.status(503).json({ ok: false, error: "Database settings are not configured yet." });
  try {
    const { rows } = await pool.query("select now() as time, current_user as db_user, version() as version");
    res.json({ ok: true, ...rows[0] });
  } catch (err) {
    console.error("db-check failed:", err.message);
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.listen(PORT, () => console.log(`Listening on port ${PORT}`));
