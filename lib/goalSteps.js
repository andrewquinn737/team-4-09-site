// Steps along a fundraising goal, typed by staff one per line in Admin > Fundraising goals:
//   1500 | First 3 water tanks
//   $3,000 | Tanks for the whole village
// The Give page shows them on the goal's progress bar, and which one a gift helps reach.
const LINE = /^\$?\s*(\d{1,3}(?:,\d{3})+|\d+)\s*(?:\||:|-|–|—)\s*(.+)$/;

// { steps: [{ amount, title }], bad: ["line that couldn't be read"] }, sorted by amount.
function parse(text) {
  const steps = [], bad = [];
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = LINE.exec(line);
    if (!m) { bad.push(line); continue; }
    const amount = Number(m[1].replace(/,/g, ""));
    const title = m[2].trim().slice(0, 120);
    if (amount > 0 && title) steps.push({ amount, title }); else bad.push(line);
  }
  steps.sort((a, b) => a.amount - b.amount);
  return { steps: steps.slice(0, 12), bad };
}

// The steps of a goal, each marked reached or not; ones above the target are left out.
function forCampaign(c) {
  if (!c) return [];
  return parse(c.milestones).steps.filter((s) => s.amount <= c.goal_amount)
    .map((s) => ({ ...s, reached: Number(c.raised_amount || 0) >= s.amount }));
}

// Admin form check: every line must read as "amount | what it pays for".
function check(text, goal) {
  const { steps, bad } = parse(text);
  if (bad.length) return `Write each step as an amount, a bar, then what it pays for, like "1500 | First 3 water tanks". This line didn't read: "${bad[0].slice(0, 60)}"`;
  if (goal && steps.some((s) => s.amount > goal)) return "Each step must be at or below the target.";
  return null;
}

module.exports = { parse, forCampaign, check };
