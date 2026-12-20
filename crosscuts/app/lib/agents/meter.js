// The helpers' own spend meter (0.2.38, docs/plans/agents-contracts.md sections 4 and 9).
//
// Every response's token counts go into agent_usage, costed from PRICES. It is an estimate: the
// monthly limit Todd sets in the Claude Console is the real stop. The month is the Sydney month.
const settings = require("../settings");
const notify = require("../notify");
const automessages = require("../automessages");
const { sydneyToday } = require("../time");

// US$ per million tokens. Claude Sonnet 5.5 (checked 2026-12-07): input 2, output 10, cache read 0.10;
// a 5-minute cache write is 1.25 x input. Update here if Anthropic's prices change.
const PRICES = {
  "claude-sonnet-5-5": { input: 2.0, output: 10.0, cacheRead: 0.1, cacheWrite: 2.5 },
};
const FALLBACK_PRICE = { input: 5.0, output: 25.0, cacheRead: 0.5, cacheWrite: 6.25 }; // a fallback model, priced high

function priceOf(model) {
  return PRICES[model] || FALLBACK_PRICE;
}

function n(v) {
  return Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v)) : 0;
}

// usage: the API's usage object. Returns micro-US$ (1e-6 dollars).
function costMicro(model, usage) {
  const p = priceOf(model);
  const u = usage || {};
  const dollars =
    (n(u.input_tokens) * p.input +
      n(u.output_tokens) * p.output +
      n(u.cache_read_input_tokens) * p.cacheRead +
      n(u.cache_creation_input_tokens) * p.cacheWrite) /
    1e6;
  return Math.round(dollars * 1e6);
}

function record(db, { userId, dept, purpose, model, usage }) {
  const u = usage || {};
  const cost = costMicro(model, u);
  db.prepare(
    `INSERT INTO agent_usage (at, user_id, dept, purpose, model, input_tokens, cache_write_tokens, cache_read_tokens,
                              output_tokens, cost_micro_usd)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    new Date().toISOString(),
    userId == null ? null : userId,
    dept,
    purpose,
    String(model || "unknown"),
    n(u.input_tokens),
    n(u.cache_creation_input_tokens),
    n(u.cache_read_input_tokens),
    n(u.output_tokens),
    cost
  );
  maybeWarn(db);
  return cost;
}

function monthOf(today = sydneyToday()) {
  return today.slice(0, 7);
}

// The UTC instants bounding a Sydney month are awkward; agent_usage.at is UTC ISO, so compare on
// the Sydney date of each row instead (cheap: a month is a few thousand rows at most).
function monthToDateMicro(db, today = sydneyToday()) {
  const month = monthOf(today);
  const rows = db
    .prepare("SELECT at, cost_micro_usd FROM agent_usage WHERE at >= ?")
    .all(new Date(Date.now() - 32 * 86400000).toISOString());
  let sum = 0;
  for (const r of rows) {
    if (sydneyToday(new Date(r.at)).slice(0, 7) === month) sum += Number(r.cost_micro_usd) || 0;
  }
  return sum;
}

function capUsd(db) {
  const v = Number(settings.get(db, "agents.monthly_cap_usd"));
  return Number.isFinite(v) && v > 0 ? v : 50;
}

function capReached(db) {
  return monthToDateMicro(db) >= capUsd(db) * 1e6;
}

// One bell a month to the agent.manage holders when the month passes 80% of the cap.
function maybeWarn(db) {
  try {
    const month = monthOf();
    if (settings.get(db, "agents.cap80_month") === month) return;
    const spent = monthToDateMicro(db);
    const cap = capUsd(db);
    if (spent < cap * 0.8 * 1e6) return;
    db.transaction(() => {
      settings.set(db, "agents.cap80_month", month, null, { audit: false });
      // Switched off (Settings > Automatic messages): the month still counts as told.
      if (automessages.allowed(db, "helpers_cap")) notify.toKey(db, "agent.manage", {
        kind: "agent.cap80",
        title: "Department helpers: 80% of this month's budget used",
        body: `About US$${(spent / 1e6).toFixed(2)} of US$${cap} so far this month. The helpers pause at the cap.`,
        link: "/settings.html#helpersCard",
      });
    })();
  } catch (e) {
    console.error("[agents] cap warning failed:", e && e.code ? e.code : "unknown");
  }
}

module.exports = { PRICES, costMicro, record, monthToDateMicro, capUsd, capReached };
