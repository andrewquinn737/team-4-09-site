// Social media statistics for SRCA's Facebook Page and Instagram account, read with
// Meta's Graph API. Read-only: the site never posts anything.
//
// Connecting (Admin > Social, admins only): staff paste their Meta app's ID and secret and
// a short-lived user access token from Graph API Explorer. The site swaps that for a
// long-lived token, asks Meta for the Pages that user manages, and keeps the chosen Page's
// token, which does not expire. The linked Instagram Business account comes with the Page.
// Keys are stored encrypted (AES-256-GCM) in app_secrets.
//
// Syncing: a few minutes after start-up and then every 6 hours, the site saves followers,
// daily reach/views/engagement and recent posts into social_daily / social_posts. Meta
// renames insight metrics from time to time, so each number has a list of names to try.
const crypto = require("crypto");
const { pool } = require("../db");
const { sessionSecret } = require("./auth");

const GRAPH = "https://graph.facebook.com/" + (process.env.META_GRAPH_VERSION || "v23.0");
const SYNC_EVERY_MS = 6 * 60 * 60 * 1000;
const LOCK_ID = 409410;
const PLATFORMS = ["facebook", "instagram"];

// Daily insight metrics: our name -> Meta's metric names to try, newest first.
const FB_METRICS = {
  reach: ["page_total_media_view_unique", "page_impressions_unique"],
  views: ["page_media_view", "page_impressions"],
  engagement: ["page_post_engagements"],
  new_followers: ["page_daily_follows_unique", "page_fan_adds_unique"],
};
const IG_METRICS = {
  reach: ["reach"],
  views: ["views", "impressions"],
  engagement: ["total_interactions", "accounts_engaged"],
};

// ---- Encrypted secrets ---------------------------------------------------------------
let keyPromise;
const key = () => (keyPromise ||= sessionSecret().then((s) => crypto.createHash("sha256").update("social:" + s).digest()));

async function encrypt(text) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", await key(), iv);
  const data = Buffer.concat([c.update(text, "utf8"), c.final()]);
  return ["v1", iv.toString("base64"), c.getAuthTag().toString("base64"), data.toString("base64")].join(".");
}
async function decrypt(blob) {
  const [, iv, tag, data] = blob.split(".");
  const d = crypto.createDecipheriv("aes-256-gcm", await key(), Buffer.from(iv, "base64"));
  d.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([d.update(Buffer.from(data, "base64")), d.final()]).toString("utf8");
}
async function putSecret(client, name, value) {
  await client.query(`insert into app_secrets (name, value) values ($1, $2)
    on conflict (name) do update set value = excluded.value, created_at = now()`, [name, await encrypt(value)]);
}
async function getSecret(name) {
  const r = (await pool.query("select value from app_secrets where name = $1", [name])).rows[0];
  return r ? decrypt(r.value) : null;
}

// ---- Graph API -----------------------------------------------------------------------
class GraphError extends Error {}

async function graph(path, params = {}, { token, appSecret } = {}) {
  const url = new URL(path.startsWith("http") ? path : `${GRAPH}/${path}`);
  for (const [k, v] of Object.entries(params)) if (v != null) url.searchParams.set(k, String(v));
  if (token) {
    url.searchParams.set("access_token", token);
    // appsecret_proof: proves the call comes from our server, not a stolen token elsewhere.
    if (appSecret) url.searchParams.set("appsecret_proof", crypto.createHmac("sha256", appSecret).update(token).digest("hex"));
  }
  const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.error) {
    const msg = (body.error && body.error.message) || `Meta answered ${res.status}`;
    throw new GraphError(msg.replace(/access_token=[^&\s]+/g, "access_token=…"));
  }
  return body;
}

async function credentials() {
  const [token, appSecret] = await Promise.all([getSecret("meta_page_token"), getSecret("meta_app_secret")]);
  return token ? { token, appSecret } : null;
}

// ---- Connecting ----------------------------------------------------------------------
// Step 1: swap the short-lived token for a long-lived one and list the Pages it manages.
async function listPages({ appId, appSecret, userToken }) {
  const ex = await graph("oauth/access_token", {
    grant_type: "fb_exchange_token", client_id: appId, client_secret: appSecret, fb_exchange_token: userToken,
  });
  const longToken = ex.access_token;
  const pages = await graph("me/accounts", {
    fields: "id,name,link,access_token,instagram_business_account{id,username}", limit: 50,
  }, { token: longToken, appSecret });
  return (pages.data || []).map((p) => ({
    id: p.id, name: p.name, link: p.link, token: p.access_token,
    instagram: p.instagram_business_account ? { id: p.instagram_business_account.id, username: p.instagram_business_account.username } : null,
  }));
}

// Step 2: save the chosen Page (and its Instagram account), then fetch everything once.
async function connect(page, { appId, appSecret }, userId) {
  const auth = { token: page.token, appSecret };
  const fb = await graph(page.id, { fields: "name,link,picture{url}" }, auth);
  let ig = null;
  if (page.instagram) {
    ig = await graph(page.instagram.id, { fields: "username,name,profile_picture_url" }, auth);
  }
  const client = await pool.connect();
  try {
    await client.query("begin");
    await putSecret(client, "meta_page_token", page.token);
    await putSecret(client, "meta_app_secret", appSecret);
    await client.query(`insert into app_secrets (name, value) values ('meta_app_id', $1)
      on conflict (name) do update set value = excluded.value`, [String(appId)]);
    await client.query("delete from social_accounts");
    await client.query(`insert into social_accounts (platform, external_id, name, url, picture_url, connected_by)
      values ('facebook', $1, $2, $3, $4, $5)`,
      [page.id, fb.name, fb.link || `https://www.facebook.com/${page.id}`, fb.picture && fb.picture.data && fb.picture.data.url, userId]);
    if (ig) {
      await client.query(`insert into social_accounts (platform, external_id, name, username, url, picture_url, connected_by)
        values ('instagram', $1, $2, $3, $4, $5, $6)`,
        [page.instagram.id, ig.name || ig.username, ig.username, `https://www.instagram.com/${ig.username}/`, ig.profile_picture_url, userId]);
    }
    // Footer links on the public site, unless staff already set their own.
    await client.query(`insert into site_text (key, value) values ('facebook_url', $1) on conflict (key) do nothing`,
      [fb.link || `https://www.facebook.com/${page.id}`]);
    if (ig) await client.query(`insert into site_text (key, value) values ('instagram_url', $1) on conflict (key) do nothing`,
      [`https://www.instagram.com/${ig.username}/`]);
    await client.query("commit");
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  return sync({ backfillDays: 28 });
}

async function disconnect() {
  await pool.query("delete from app_secrets where name in ('meta_page_token', 'meta_app_secret', 'meta_app_id')");
  await pool.query("delete from social_accounts");
  // History (social_daily, social_posts, social_visits) is kept for reports.
}

// ---- Syncing -------------------------------------------------------------------------
const isoDay = (d) => d.toISOString().slice(0, 10);
const daysAgo = (n) => { const d = new Date(); d.setUTCHours(0, 0, 0, 0); d.setUTCDate(d.getUTCDate() - n); return d; };
const unix = (d) => Math.floor(d.getTime() / 1000);

async function saveDaily(platform, day, metric, value) {
  if (value == null || !Number.isFinite(Number(value))) return;
  await pool.query(`insert into social_daily (platform, day, metric, value) values ($1, $2, $3, $4)
    on conflict (platform, day, metric) do update set value = excluded.value`, [platform, day, metric, Math.round(Number(value))]);
}

async function savePost(platform, p) {
  await pool.query(`insert into social_posts (platform, post_id, posted_at, caption, permalink, image_url, likes, comments, shares, updated_at)
      values ($1, $2, $3, $4, $5, $6, $7, $8, $9, now())
    on conflict (platform, post_id) do update set caption = excluded.caption, permalink = excluded.permalink,
      image_url = excluded.image_url, shares = excluded.shares, updated_at = now(),
      -- When Meta wouldn't give reaction/comment counts this time, keep the last known ones
      -- instead of overwriting them with 0.
      likes = case when $10 then excluded.likes else social_posts.likes end,
      comments = case when $10 then excluded.comments else social_posts.comments end`,
    [platform, p.id, p.posted_at, (p.caption || "").slice(0, 2000), p.permalink, p.image_url, p.likes || 0, p.comments || 0, p.shares || 0, p.countsKnown !== false]);
}

// Try each of Meta's names for a metric until one works. Returns [{ day, value }].
async function fbInsight(pageId, names, since, until, auth) {
  for (const name of names) {
    try {
      const r = await graph(`${pageId}/insights`, { metric: name, period: "day", since: unix(since), until: unix(until) }, auth);
      const series = (r.data && r.data[0] && r.data[0].values) || [];
      // end_time is the end of the day the value covers, so step back one day.
      return series.map((v) => ({ day: isoDay(new Date(new Date(v.end_time).getTime() - 86400000)), value: v.value }));
    } catch (err) { /* metric renamed or retired: try the next name */ }
  }
  return [];
}

async function igInsight(igId, names, day, auth) {
  for (const name of names) {
    try {
      const r = await graph(`${igId}/insights`, {
        metric: name, period: "day", metric_type: "total_value", since: unix(day), until: unix(new Date(day.getTime() + 86400000)),
      }, auth);
      const d = r.data && r.data[0];
      if (d && d.total_value) return d.total_value.value;
      if (d && d.values && d.values[0]) return d.values[0].value;
      return null;
    } catch (err) { /* try the next name */ }
  }
  return null;
}

async function syncFacebook(acct, auth, backfillDays) {
  const page = await graph(acct.external_id, { fields: "name,link,followers_count,fan_count,picture{url}" }, auth);
  await pool.query("update social_accounts set name = $2, url = coalesce($3, url), picture_url = coalesce($4, picture_url) where platform = 'facebook' and external_id = $1",
    [acct.external_id, page.name, page.link, page.picture && page.picture.data && page.picture.data.url]);
  await saveDaily("facebook", isoDay(new Date()), "followers", page.followers_count ?? page.fan_count);

  const since = daysAgo(backfillDays), until = daysAgo(0);
  for (const [metric, names] of Object.entries(FB_METRICS)) {
    for (const v of await fbInsight(acct.external_id, names, since, until, auth)) await saveDaily("facebook", v.day, metric, v.value);
  }

  let posts, countsKnown = true;
  try {
    posts = await graph(`${acct.external_id}/posts`, {
      fields: "id,message,created_time,permalink_url,full_picture,shares,reactions.summary(total_count).limit(0),comments.summary(total_count).limit(0)", limit: 25,
    }, auth);
  } catch (err) {
    // Without the permission to read reactions/comments, still list the posts.
    console.warn("social: Facebook post reactions/comments unavailable:", err.message);
    countsKnown = false;
    posts = await graph(`${acct.external_id}/posts`, { fields: "id,message,created_time,permalink_url,full_picture,shares", limit: 25 }, auth);
  }
  for (const p of posts.data || []) {
    await savePost("facebook", {
      id: p.id, posted_at: p.created_time, caption: p.message, permalink: p.permalink_url, image_url: p.full_picture,
      likes: p.reactions && p.reactions.summary ? p.reactions.summary.total_count : 0,
      comments: p.comments && p.comments.summary ? p.comments.summary.total_count : 0,
      shares: p.shares ? p.shares.count : 0, countsKnown,
    });
  }
}

async function syncInstagram(acct, auth, backfillDays) {
  const ig = await graph(acct.external_id, { fields: "username,name,followers_count,media_count,profile_picture_url" }, auth);
  await pool.query("update social_accounts set name = $2, username = $3, url = $4, picture_url = coalesce($5, picture_url) where platform = 'instagram' and external_id = $1",
    [acct.external_id, ig.name || ig.username, ig.username, `https://www.instagram.com/${ig.username}/`, ig.profile_picture_url]);
  await saveDaily("instagram", isoDay(new Date()), "followers", ig.followers_count);

  // Instagram gives one day per call for these totals, so backfill is limited to a week.
  const days = Math.min(backfillDays, 7);
  for (let n = 1; n <= days; n++) {
    const day = daysAgo(n);
    for (const [metric, names] of Object.entries(IG_METRICS)) {
      await saveDaily("instagram", isoDay(day), metric, await igInsight(acct.external_id, names, day, auth));
    }
  }

  const media = await graph(`${acct.external_id}/media`, {
    fields: "id,caption,media_type,media_url,thumbnail_url,permalink,timestamp,like_count,comments_count", limit: 25,
  }, auth);
  for (const m of media.data || []) {
    await savePost("instagram", {
      id: m.id, posted_at: m.timestamp, caption: m.caption, permalink: m.permalink,
      image_url: m.media_type === "VIDEO" ? m.thumbnail_url : m.media_url,
      likes: m.like_count, comments: m.comments_count,
    });
  }
}

// Fetch everything once. Only one server syncs at a time. Returns { ok, errors }.
async function sync({ backfillDays = 2 } = {}) {
  if (!pool) return { ok: false, errors: ["No database"] };
  const auth = await credentials();
  if (!auth) return { ok: false, errors: ["Not connected"] };
  const lock = await pool.connect();
  const errors = [];
  try {
    const got = (await lock.query("select pg_try_advisory_lock($1) as ok", [LOCK_ID])).rows[0].ok;
    if (!got) return { ok: true, errors: [], skipped: true };
    try {
      const accounts = (await pool.query("select * from social_accounts")).rows;
      for (const acct of accounts) {
        try {
          if (acct.platform === "facebook") await syncFacebook(acct, auth, backfillDays);
          else await syncInstagram(acct, auth, backfillDays);
          await pool.query("update social_accounts set last_sync_at = now(), last_error = null where platform = $1", [acct.platform]);
        } catch (err) {
          errors.push(`${acct.platform}: ${err.message}`);
          await pool.query("update social_accounts set last_error = $2 where platform = $1", [acct.platform, String(err.message).slice(0, 500)]);
        }
      }
    } finally {
      await lock.query("select pg_advisory_unlock($1)", [LOCK_ID]).catch(() => {});
    }
  } finally {
    lock.release();
  }
  if (errors.length) console.error("social sync:", errors.join(" | "));
  return { ok: errors.length === 0, errors };
}

function startScheduler() {
  if (!pool || process.env.SOCIAL_SYNC === "off") return;
  const run = () => sync().catch((err) => console.error("social sync failed:", err.message));
  setTimeout(run, 2 * 60 * 1000).unref();
  setInterval(run, SYNC_EVERY_MS).unref();
}

// ---- Visits from social media --------------------------------------------------------
// Counts a visit (once per browser session) when someone arrives from Facebook or
// Instagram, and remembers it so a later contact-form message is credited to that source.
// Links SRCA posts should end in ?utm_source=facebook or ?utm_source=instagram, because the
// Instagram app often hides where a visitor came from.
const SOURCE_BY_UTM = { facebook: "facebook", fb: "facebook", instagram: "instagram", ig: "instagram", linkedin: "linkedin", li: "linkedin" };
// Where a website visit can be credited (LinkedIn is counted here even though its own stats aren't pulled in).
const SOURCES = ["facebook", "instagram", "linkedin"];
function referralFrom(req) {
  const utm = String(req.query.utm_source || "").toLowerCase();
  if (SOURCE_BY_UTM[utm]) return SOURCE_BY_UTM[utm];
  let host = "";
  try { host = new URL(req.get("referer") || "").hostname.toLowerCase(); } catch (e) { host = ""; }
  if (/(^|\.)instagram\.com$/.test(host)) return "instagram";
  if (/(^|\.)(linkedin\.com|lnkd\.in)$/.test(host)) return "linkedin";
  if (/(^|\.)(facebook\.com|fb\.com|fb\.me|messenger\.com)$/.test(host)) return "facebook";
  // The apps often hide the referrer but tag the link they open: igsh/igshid = Instagram,
  // fbclid = Facebook (Instagram adds it too, so Instagram's tags are checked first).
  if (req.query.igsh || req.query.igshid) return "instagram";
  if (/\bInstagram\b/.test(req.get("user-agent") || "")) return "instagram";
  if (req.query.fbclid) return "facebook";
  return null;
}

// Facebook and Instagram fetch every shared link with a robot to build its preview, and
// each fetch looked like a new visitor. Those, other robots, and staff checking the site
// while signed in aren't counted.
const ROBOT = /facebookexternalhit|linkedinbot|facebookcatalog|facebot|meta-externalagent|meta-externalfetcher|bot\b|crawl|spider|slurp|preview|curl|wget|python|node-fetch|axios|headless|lighthouse/i;
function isPersonOpeningAPage(req) {
  if (req.method !== "GET") return false;
  if (ROBOT.test(req.get("user-agent") || "")) return false;
  if (!/text\/html/.test(req.get("accept") || "")) return false;     // page views, not images or API calls
  if (req.get("purpose") === "prefetch" || req.get("sec-purpose")) return false;  // link prefetching
  if (/^\/(admin|field)(\/|$)/.test(req.path)) return false;
  return true;
}

function trackReferral(req, res, next) {
  if (!req.session || req.session.ref || req.session.user || !isPersonOpeningAPage(req)) return next();
  const source = referralFrom(req);
  if (!source) return next();
  req.session.ref = source;
  pool.query(`insert into social_visits (day, source, visits) values (current_date, $1, 1)
    on conflict (day, source) do update set visits = social_visits.visits + 1`, [source])
    .catch((err) => console.error("social visit not counted:", err.message));
  next();
}

// ---- Dashboard -----------------------------------------------------------------------
async function dashboard(days) {
  const since = isoDay(daysAgo(days));
  const [accounts, daily, visits, inquiries, recent, top, connected] = await Promise.all([
    pool.query("select * from social_accounts order by platform"),
    pool.query("select platform, to_char(day, 'YYYY-MM-DD') as day, metric, value::float8 as value from social_daily where day >= $1::date - 1 order by day", [since]),
    pool.query("select source, sum(visits)::int as visits from social_visits where day >= $1 group by source", [since]),
    pool.query(`select i.id, i.referral_source, i.inquiry_type, i.submitted_at, c.id as contact_id, c.name, c.organization
                from inquiries i join contacts c on c.id = i.contact_id
                where i.referral_source is not null and i.submitted_at >= $1 order by i.submitted_at desc`, [since]),
    pool.query("select * from social_posts order by posted_at desc limit 12"),
    pool.query(`select *, likes + comments + shares as score from social_posts where posted_at >= $1
                order by likes + comments + shares desc, posted_at desc limit 5`, [since]),
    pool.query("select count(*)::int as n from app_secrets where name = 'meta_page_token'"),
  ]);

  const byPlatform = {};
  for (const p of PLATFORMS) byPlatform[p] = { account: null, followers: null, followersBefore: null, totals: {}, series: {} };
  for (const a of accounts.rows) byPlatform[a.platform].account = a;
  for (const r of daily.rows) {
    const b = byPlatform[r.platform];
    (b.series[r.metric] ||= []).push({ day: r.day, value: r.value });
    if (r.metric !== "followers" && r.day >= since) b.totals[r.metric] = (b.totals[r.metric] || 0) + r.value;
  }
  for (const p of PLATFORMS) {
    const f = byPlatform[p].series.followers || [];
    if (f.length) { byPlatform[p].followers = f[f.length - 1].value; byPlatform[p].followersBefore = f[0].value; }
  }
  const visitBy = Object.fromEntries(visits.rows.map((r) => [r.source, r.visits]));
  const inqBy = { facebook: 0, instagram: 0, linkedin: 0 };
  for (const r of inquiries.rows) inqBy[r.referral_source]++;
  return {
    connected: connected.rows[0].n > 0, platforms: byPlatform, visits: visitBy, inquiryCounts: inqBy,
    inquiries: inquiries.rows.slice(0, 10), recent: recent.rows, top: top.rows, since,
  };
}

module.exports = { SOURCES, listPages, connect, disconnect, sync, startScheduler, trackReferral, dashboard, GraphError };
