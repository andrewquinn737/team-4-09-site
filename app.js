// SRCA website: Express server for AWS Elastic Beanstalk.
// Beanstalk's nginx listens on port 80 and forwards to this app on PORT (8080).
const path = require("path");
const express = require("express");
const helmet = require("helmet");
const compression = require("compression");
const { pool, configured } = require("./db");
const { migrate } = require("./db/migrate");
const { sessionSecret, sessions, loadUser } = require("./lib/auth");
const { icon } = require("./lib/icons");

const app = express();
const PORT = process.env.PORT || 8080;

// Behind the load balancer, so trust its X-Forwarded-* headers (client IP, protocol).
app.set("trust proxy", true);
app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));
app.locals.icon = icon; // inline SVG icons in every view
app.locals.imgSize = require("./lib/imgsize").size; // link-preview image sizes
// Changes on every deploy, so browsers fetch fresh CSS/JS while still caching them for a week.
app.locals.v = Date.now().toString(36);
// Editable wording (see routes/public.js); outside the public site it just shows the default.
app.locals.t = (key, fallback) => fallback;
app.locals.e = (table, row, col, shown) => (shown !== undefined ? shown : row && row[col]); // database text (visual editor marks it)
app.locals.ts = (key, shown) => (shown !== undefined ? shown : undefined);                  // shared site text
app.locals.customNav = [];
app.locals.photo = (file, fallback) => file;
// Safe small-markdown text (paragraphs, lists, **bold**, links) for admin-written text.
app.locals.richText = require("./lib/siteText").richText;
// "Value|Label;Value|Label" site text (headline numbers, country facts) as a list. `count` is set
// only for plain whole numbers, so "600+" or "About 840K" show as written without counting up.
app.locals.statList = (s) => String(s || "").split(";").map((part) => part.split("|").map((x) => x.trim()))
  .filter((p) => p[0] && p[1])
  .map(([value, label, extra]) => ({ value, label, extra, count: /^\d[\d,]*$/.test(value) ? Number(value.replace(/,/g, "")) : null }));

// Health check for the load balancer and Beanstalk: fast, no database, no redirects.
app.get("/health", (req, res) => res.json({ status: "ok" }));

// Backup HTTP -> HTTPS redirect (the load balancer already redirects port 80).
app.use((req, res, next) => {
  if (req.get("x-forwarded-proto") === "http") return res.redirect(301, `https://${req.get("host")}${req.originalUrl}`);
  next();
});

// Security headers. The Content Security Policy only allows our own scripts plus the
// map library and map tiles on the Impact Map page, and Google Fonts.
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      "default-src": ["'self'"],
      "script-src": ["'self'", "https://unpkg.com"],
      "style-src": ["'self'", "https://unpkg.com", "https://fonts.googleapis.com"],
      "font-src": ["'self'", "https://fonts.gstatic.com"],
      "img-src": ["'self'", "data:", "blob:", "https://tile.openstreetmap.org", "https://*.tile.openstreetmap.org", "https://server.arcgisonline.com", "https://unpkg.com", "https://*.fbcdn.net", "https://*.cdninstagram.com"],
      "connect-src": ["'self'"],
      "frame-ancestors": ["'none'"],
      "form-action": ["'self'", "https://checkout.stripe.com"], // Give online -> Stripe Checkout
    },
  },
  strictTransportSecurity: { maxAge: 31536000, includeSubDomains: false },
  // OpenStreetMap only serves map tiles to sites that send a Referer header (its tile
  // usage policy). Helmet's default ("no-referrer") made every tile show "Access blocked".
  // This sends only our site's origin to other sites, never full page URLs.
  referrerPolicy: { policy: "strict-origin-when-cross-origin" },
}));

app.use(compression()); // gzip pages: matters on slow, expensive connections
// A withdrawn photo (or one showing children without consent) skips the static files, so its
// direct address 404s for the public; signed-in staff still see it (lib/photoGate.js).
const statics = express.static(path.join(__dirname, "public"), { maxAge: "7d" });
const photoGate = require("./lib/photoGate");
app.use((req, res, next) => {
  if (!req.path.startsWith("/img/")) return statics(req, res, next);
  photoGate.blocked(req.path).then((no) => (no ? next() : statics(req, res, next)), () => statics(req, res, next));
});
// Passkey helper for the admin sign-in pages (public/js/mfa.js), served from the npm package.
app.use("/vendor/simplewebauthn", express.static(path.join(__dirname, "node_modules/@simplewebauthn/browser/dist/bundle"), { maxAge: "7d" }));
app.use(express.urlencoded({ extended: false, limit: "100kb" }));

// Everything below needs the session key, which may come from the database, so it is
// set up in start() after migrations run.
// Apply any new database migrations, then start taking traffic. If the database is
// down, still start (so /health answers) and log the problem.
async function start() {
  try {
    await migrate();
  } catch (err) {
    console.error("Migrations failed:", err.message);
  }
  let secret;
  try {
    secret = await sessionSecret();
  } catch (err) {
    console.error("Couldn't load the session key from the database:", err.message);
    secret = require("crypto").randomBytes(32).toString("hex");
  }
  app.use(sessions(secret));
  app.use(loadUser);
  app.use((req, res, next) => {
    res.locals.path = req.path;
    res.locals.backHistorySafe = () => req.method === "GET" && res.statusCode === 200;
    // The public address, for link previews (Open Graph) and links in emails.
    res.locals.siteUrl = (process.env.SITE_URL || `${req.protocol}://${req.get("host")}`).replace(/\/$/, "");
    next();
  });
  // Count visits that arrive from Facebook/Instagram and credit later inquiries to them.
  app.use(require("./lib/social").trackReferral);
  // Stripe keys saved in Admin > Donations (re-read at most once a minute).
  const payments = require("./lib/payments");
  app.use((req, res, next) => { payments.refresh().then(() => next(), () => next()); });
  // Database check: proves the app can reach PostgreSQL through the private subnets.
  app.get("/api/db-check", async (req, res) => {
    if (!configured) return res.status(503).json({ ok: false, error: "Database settings are not configured yet." });
    try {
      const { rows } = await pool.query("select now() as time, current_user as db_user");
      res.json({ ok: true, ...rows[0] });
    } catch (err) {
      console.error("db-check failed:", err.message);
      res.status(500).json({ ok: false, error: "Database unavailable" });
    }
  });

  // Field app for field staff (separate login, token-based API): routes/field.js
  app.use("/field", require("./routes/field"));
  app.use("/", require("./routes/public"));
  app.use("/admin", require("./routes/admin"));

  // 404 and error pages.
  app.use((req, res) => res.status(404).render("error", { title: "Page not found", message: "We couldn’t find that page." }));
  app.use((err, req, res, next) => {
    console.error(err);
    res.status(500).render("error", { title: "Something went wrong", message: "Please try again in a moment." });
  });

  app.listen(PORT, () => console.log(`Listening on port ${PORT}`));
  require("./lib/social").startScheduler(); // Facebook/Instagram statistics every 6 hours
  require("./lib/mailer").startScheduler(); // sends queued emails through Amazon SES
}

start();
