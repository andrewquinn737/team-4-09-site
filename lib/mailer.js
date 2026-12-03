// Sends the emails waiting in email_outbox through Amazon SES.
//   MAIL_FROM      the sender, e.g. "Solomon Rise & Care <hello@4-09.is404.net>" (an address
//                  or domain verified in SES). Not set = nothing is sent; emails stay queued.
//   MAIL_REPLY_TO  where replies go (SRCA's own inbox).
//   MAIL_SEND=off  pauses sending (e.g. on a test server).
// Every server checks the queue each minute; an advisory lock lets only one send at a time,
// and each email is claimed before sending, so nothing goes out twice. A run uses a single
// database connection (the one holding the lock).
const crypto = require("crypto");
const { pool } = require("../db");

const FROM = process.env.MAIL_FROM || "";
const REPLY_TO = process.env.MAIL_REPLY_TO || "";
const LOCK = 409411;
const MAX_ATTEMPTS = 5;
let ses = null;

const configured = () => Boolean(FROM) && process.env.MAIL_SEND !== "off";

function client() {
  if (!ses) {
    const { SESv2Client } = require("@aws-sdk/client-sesv2");
    ses = new SESv2Client({ region: process.env.SES_REGION || process.env.AWS_REGION || "us-east-1" });
  }
  return ses;
}

// Header text with non-ASCII characters (e.g. "–", "&") encoded for email.
const encodeHeader = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, "utf8").toString("base64")}?=`);
const clean = (s) => String(s || "").replace(/[\r\n]+/g, " ").trim(); // no header injection

// A plain-text MIME message. Built by hand so newsletters can carry the one-click
// unsubscribe headers that Gmail and Yahoo require from bulk senders.
function mime({ to, subject, body, unsubscribeUrl }) {
  const headers = [
    `From: ${clean(FROM)}`,
    `To: ${clean(to)}`,
    REPLY_TO ? `Reply-To: ${clean(REPLY_TO)}` : null,
    `Subject: ${encodeHeader(clean(subject))}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${crypto.randomUUID()}@${(FROM.match(/@([\w.-]+)/) || [null, "localhost"])[1]}>`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    unsubscribeUrl ? `List-Unsubscribe: <${clean(unsubscribeUrl)}>` : null,
    unsubscribeUrl ? "List-Unsubscribe-Post: List-Unsubscribe=One-Click" : null,
  ].filter(Boolean);
  const b64 = Buffer.from(body, "utf8").toString("base64").replace(/.{76}/g, "$&\r\n");
  return Buffer.from(headers.join("\r\n") + "\r\n\r\n" + b64 + "\r\n", "utf8");
}

async function sendOne(row) {
  const { SendEmailCommand } = require("@aws-sdk/client-sesv2");
  await client().send(new SendEmailCommand({
    Destination: { ToAddresses: [row.to_email] },
    Content: { Raw: { Data: mime({ to: row.to_email, subject: row.subject, body: row.body, unsubscribeUrl: row.unsubscribe_url }) } },
  }));
}

// These won't work on a retry (bad address, unverified sender...), so fail at once.
const PERMANENT = new Set(["MessageRejected", "MailFromDomainNotVerifiedException", "BadRequestException", "AccountSuspendedException", "SendingPausedException", "NotFoundException"]);

// Send up to `limit` queued emails. Returns { sent, failed, skipped }.
async function sendQueued(limit = 200) {
  if (!configured()) return { sent: 0, failed: 0, skipped: true };
  const lock = await pool.connect();
  let sent = 0, failed = 0;
  try {
    const got = (await lock.query("select pg_try_advisory_lock($1) as ok", [LOCK])).rows[0].ok;
    if (!got) return { sent, failed, skipped: true };
    try {
      const { rows } = await lock.query(`select id, to_email, subject, body, unsubscribe_url, attempts from email_outbox
        where status = 'queued' and attempts < $1 order by created_at, id limit $2`, [MAX_ATTEMPTS, limit]);
      for (const row of rows) {
        // Claim it: counts the attempt before sending, so a crash can't send it twice in a loop.
        const claimed = await lock.query("update email_outbox set attempts = attempts + 1 where id = $1 and status = 'queued' and attempts = $2", [row.id, row.attempts]);
        if (!claimed.rowCount) continue;
        try {
          await sendOne(row);
          await lock.query("update email_outbox set status = 'sent', sent_at = now(), last_error = null where id = $1", [row.id]);
          sent++;
        } catch (err) {
          const permanent = PERMANENT.has(err.name) || row.attempts + 1 >= MAX_ATTEMPTS;
          await lock.query("update email_outbox set status = $2, last_error = $3 where id = $1",
            [row.id, permanent ? "failed" : "queued", `${err.name || "Error"}: ${err.message}`.slice(0, 500)]);
          failed++;
          console.error(`mailer: email ${row.id} ${permanent ? "failed" : "will retry"}: ${err.name} ${err.message}`);
          if (err.name === "TooManyRequestsException" || err.name === "LimitExceededException") break;
        }
        await new Promise((r) => setTimeout(r, 120)); // stay under SES's per-second limit
      }
    } finally {
      await lock.query("select pg_advisory_unlock($1)", [LOCK]).catch(() => {});
    }
  } finally {
    lock.release();
  }
  if (sent || failed) console.log(`mailer: sent ${sent}, failed ${failed}`);
  return { sent, failed, skipped: false };
}

// Send one email right now instead of queueing it, for messages that must never be stored
// (a password reset link). The email log gets a row saying it was sent, without the body.
async function sendNow({ kind, to, subject, body }) {
  if (!configured()) throw new Error("Email sending isn't set up.");
  let status = "sent", error = null;
  try {
    await sendOne({ to_email: to, subject, body, unsubscribe_url: null });
  } catch (err) {
    status = "failed"; error = `${err.name || "Error"}: ${err.message}`.slice(0, 500);
  }
  await pool.query(`insert into email_outbox (kind, to_email, subject, body, status, sent_at, attempts, last_error)
                    values ($1, $2, $3, '(not stored: it held a one-time link)', $4, case when $4 = 'sent' then now() end, 1, $5)`,
    [kind, to, subject, status, error]).catch((e) => console.error("mailer: log:", e.message));
  if (status !== "sent") throw new Error(error);
}

function startScheduler() {
  if (!configured()) { console.log("mailer: MAIL_FROM not set, emails stay queued"); return; }
  const run = () => sendQueued().catch((err) => console.error("mailer:", err.message));
  setTimeout(run, 20 * 1000).unref();
  setInterval(run, 60 * 1000).unref();
}

// Unsubscribe links: a keyed hash of the contact id, so links can't be guessed.
let key = null;
async function unsubKey() {
  if (!key) key = await require("./auth").sessionSecret();
  return key;
}
async function unsubscribeToken(contactId) {
  return crypto.createHmac("sha256", "unsubscribe:" + (await unsubKey())).update(String(contactId)).digest("hex").slice(0, 32);
}
async function checkUnsubscribe(contactId, token) {
  if (!/^\d+$/.test(String(contactId)) || !/^[0-9a-f]{32}$/.test(String(token))) return false;
  const want = await unsubscribeToken(contactId);
  return crypto.timingSafeEqual(Buffer.from(want), Buffer.from(token));
}

// Newsletter double opt-in: someone who ticks "send me updates" gets one email with a
// confirmation link, and only gets update emails after clicking it.
const warm = () => unsubKey();   // load the key before a transaction (the local database has one connection)
async function confirmToken(contactId) {
  return crypto.createHmac("sha256", "newsletter-confirm:" + (await unsubKey())).update(String(contactId)).digest("hex").slice(0, 32);
}
async function checkConfirm(contactId, token) {
  if (!/^\d+$/.test(String(contactId)) || !/^[0-9a-f]{32}$/.test(String(token))) return false;
  return crypto.timingSafeEqual(Buffer.from(await confirmToken(contactId)), Buffer.from(token));
}
// Queue the confirmation email (at most one per contact per day). `db` can be a transaction.
async function queueConfirm(db, { contactId, email, name, siteUrl }) {
  const recent = await db.query(`select 1 from email_outbox where kind = 'newsletter_confirm' and contact_id = $1
    and created_at > now() - interval '24 hours'`, [contactId]);
  if (recent.rowCount) return false;
  const url = `${siteUrl}/newsletter/confirm/${contactId}/${await confirmToken(contactId)}`;
  const first = String(name || "").split(" ")[0];
  await db.query(`insert into email_outbox (kind, to_email, subject, body, contact_id) values ('newsletter_confirm', $1, $2, $3, $4)`,
    [email, "Please confirm: updates from Solomon Rise & Care",
     `${first ? "Hi " + first + ",\n\n" : ""}You asked to receive occasional update emails from Solomon Rise & Care Association.\n\n`
     + `Please confirm by opening this link:\n${url}\n\nIf you didn't ask for this, ignore this email and you won't hear from us again.\n\nSolomon Rise & Care Association`,
     contactId]);
  return true;
}

// Queue one newsletter to every subscribed contact. Returns the number queued.
async function queueNewsletter({ subject, body, userId, siteUrl, postal }) {
  await unsubKey(); // load the key first, so the transaction below needs only one connection
  const client = await pool.connect();
  try {
    await client.query("begin");
    const subs = (await client.query("select id, email, name from contacts where newsletter and newsletter_confirmed_at is not null and unsubscribed_at is null and not is_spam order by id")).rows;
    const nl = (await client.query("insert into newsletters (subject, body, recipients, sent_by) values ($1, $2, $3, $4) returning id",
      [subject, body, subs.length, userId])).rows[0].id;
    for (const c of subs) {
      const url = `${siteUrl}/unsubscribe/${c.id}/${await unsubscribeToken(c.id)}`;
      const first = (c.name || "").split(" ")[0];
      const text = `${first ? "Hi " + first + ",\n\n" : ""}${body}\n\n--\nSolomon Rise & Care Association${postal ? "\n" + postal : ""}\nYou're receiving this because you asked for updates on our website.\nStop these emails: ${url}`;
      await client.query(`insert into email_outbox (kind, to_email, subject, body, contact_id, newsletter_id, unsubscribe_url)
        values ('newsletter', $1, $2, $3, $4, $5, $6)`, [c.email, subject, text, c.id, nl, url]);
    }
    await client.query("commit");
    return subs.length;
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { sendNow, configured, sendQueued, startScheduler, unsubscribeToken, checkUnsubscribe, queueNewsletter, warm, confirmToken, checkConfirm, queueConfirm, FROM, REPLY_TO, MAX_ATTEMPTS };
