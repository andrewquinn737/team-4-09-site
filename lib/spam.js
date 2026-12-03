// A quick spam score for contact-form messages, worked out the moment one arrives.
// It never deletes anything: a message that scores SPAM_AT or more is kept, but it gets no
// automatic reply, no staff email, and waits under Inquiries > "Possible spam" until someone
// opens it and says "Not spam". Returns { score, reasons } (reasons are short phrases staff see).
const SPAM_AT = 5;

const SEO = /\b(back ?links?|seo|search engine optimi[sz]ation|rank(ing)? (on|in) google|first page of google|domain authority|guest posts?|link building|traffic to your (web)?site|web ?design services?|app development services?|lead generation|marketing services?|virtual assistant)\b/i;
const MONEY = /\b(crypto(currency)?|bitcoin|btc|usdt|ethereum|forex|binance|investment opportunit(y|ies)|passive income|earn \$?\d+|loan offer|casino|betting|airdrop|wallet address)\b/i;
const PUSHY = /\b(limited time|act now|cheap(est)?|100% guaranteed|guaranteed results|special offer|discount|click here|buy now|whatsapp me|telegram me|dm me)\b/i;
const ADULT = /\b(viagra|cialis|escort|xxx|porn|onlyfans|dating site)\b/i;

function score({ message = "", name = "", email = "", organization = "" } = {}) {
  const text = String(message);
  const all = `${name} ${organization} ${text}`;
  let s = 0;
  const reasons = [];
  const add = (n, why) => { s += n; reasons.push(why); };

  const links = (text.match(/(?:https?:\/\/|www\.)[^\s<>"]+|\b[a-z0-9-]+\.(?:com|net|org|io|xyz|top|ru|info|biz|online|site|shop)\b[^\s<>"]*/gi) || []).length;
  if (links >= 3) add(4, `${links} links`);
  else if (links >= 1) add(1, links === 1 ? "a link" : `${links} links`);
  if (/\[url=|<a\s+href/i.test(text)) add(3, "link code");
  if (SEO.test(all)) add(3, "selling SEO or web services");
  if (MONEY.test(all)) add(4, "crypto or money offer");
  if (PUSHY.test(all)) add(2, "sales language");
  if (ADULT.test(all)) add(5, "adult content");

  const letters = text.replace(/[^A-Za-z]/g, "");
  const caps = text.replace(/[^A-Z]/g, "").length;
  if (letters.length >= 20 && caps / letters.length > 0.5) add(2, "mostly CAPITALS");
  const shouty = (text.match(/\b[A-Z]{4,}\b/g) || []).filter((w) => !["SRCA", "USA", "BYU", "NGO", "USAID"].includes(w)).length;
  if (shouty >= 3 && !reasons.includes("mostly CAPITALS")) add(1, "shouting words");
  if (/(.)\1{6,}/.test(text) || /[!?$]{4,}/.test(text)) add(1, "repeated characters");
  if (/[Ѐ-ӿ]{6,}/.test(all) && !/solomon|honiara/i.test(all)) add(2, "Cyrillic text");
  if (/https?:\/\//i.test(name) || /\.(com|net|ru|xyz)\b/i.test(name)) add(3, "web address as a name");
  if (/^[a-z]{12,}\d{2,}@/i.test(email) || /@(mail\.ru|yandex\.|qq\.com|163\.com)$/i.test(email)) add(1, "unusual email address");
  if (text.length < 15) add(1, "very short message");

  return { score: s, reasons, spam: s >= SPAM_AT };
}

module.exports = { score, SPAM_AT };
