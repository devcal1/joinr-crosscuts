// The Monday Ordering digest (0.2.41, docs/plans/agents-digest-plan.md; helper Release 2).
//
// Every Monday from 07:00 Sydney the code works out where Ordering stands (figures), Claude words a
// short summary over those figures only, and the digest goes out as a bell to orders.mark_ordered
// holders, a post in the Ordering channel shown as "Ordering helper", and a stored digest page.
//   - Nothing is sent when every figure is zero, or when the helpers are switched off (Todd 2026-12-08).
//   - No key, the cap reached, a failed call or a summary with a number not in the figures: the
//     figures-only text goes instead.
//   - Claude gets counts, job names and numbers and supplier names only: no prices, no typed text
//     (descriptions, notes), no people.
//   - The Monday is claimed before the Claude call and the unique index on agent_digests (dept, week)
//     stops a second send, so a restart mid-run skips that week rather than sending it twice.
const Anthropic = require("@anthropic-ai/sdk");
const settings = require("../settings");
const notify = require("../notify");
const automessages = require("../automessages");
const orders = require("../orders");
const stocklines = require("../stocklines");
const stock = require("../stock");
const handoffs = require("../handoffs");
const { HttpError } = require("../httperror");
const { sydneyParts, sydneyToday, addDays } = require("../time");
const keyFile = require("./key");
const meter = require("./meter");

const DEPT = "ordering";
const MODEL = "claude-sonnet-5-5";
const HOUR = 7;
const CHECK_MS = 60 * 1000;
const OLDEST_N = 5;
const LAST_RUN = "agents.digest_last_run";
const VIA = "ordering-helper";
const HELPER_NAME = "Ordering helper";

// ---------------------------------------------------------------- when

// The most recent Monday whose 07:00 Sydney is at or before now, YYYY-MM-DD.
function latestMondaySeven(now = new Date()) {
  const { date, weekday, hour } = sydneyParts(now);
  let back = weekday - 1; // days since Monday (0 on a Monday)
  if (back === 0 && hour < HOUR) back = 7;
  return addDays(date, -back);
}

// The Monday to run for, or null if it already ran.
function shouldRun(now, lastRun) {
  const monday = latestMondaySeven(now);
  return monday === lastRun ? null : monday;
}

function enabled(db) {
  return settings.get(db, "agents.enabled") === "1" && settings.get(db, `agents.${DEPT}_enabled`) === "1";
}

// ---------------------------------------------------------------- figures

function jobItem(o) {
  return { jobId: o.jobId, jobName: o.jobName, jobNumber: o.jobNumber || null, supplier: o.supplier || null, expectedDate: o.expectedDate || null };
}

function stockItem(e) {
  return { jobId: null, jobName: e.label, jobNumber: null, supplier: null, expectedDate: e.expectedDate || null, stock: true };
}

// Everything the digest says, from the same lib/ functions the pages use. Ids are kept for the page's
// links; forClaude() strips them.
function figures(db, today = sydneyToday()) {
  // 1. Job lines still to order (a line wholly covered by reserved stock is not to order).
  const toOrderLines = orders.list(db, { status: "to_order" }).filter((o) => !o.reservedFromStock);
  const bySup = new Map();
  for (const o of toOrderLines) {
    const name = String(o.supplier || "").trim();
    const key = name.toLowerCase();
    const g = bySup.get(key) || { supplier: name || null, lines: 0, jobs: new Set() };
    g.lines++;
    g.jobs.add(o.jobId);
    bySup.set(key, g);
  }
  const bySupplier = [...bySup.values()]
    .map((g) => ({ supplier: g.supplier, lines: g.lines, jobs: g.jobs.size }))
    .sort((a, b) => (a.supplier === null) - (b.supplier === null) || b.lines - a.lines || String(a.supplier).localeCompare(String(b.supplier)));
  const oldestToOrder = [...toOrderLines]
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)) || a.id - b.id)
    .slice(0, OLDEST_N)
    .map(jobItem);

  // 2. Monthly stock lines to order.
  const stockMonths = stocklines.toOrderMonths(db);

  // 3 to 5. Deliveries: overdue, due this week (today to Sunday), ordered with no expected date.
  const d = orders.deliveries(db, today);
  const group = (id) => (d.groups.find((g) => g.id === id) || { lines: [] }).lines;
  const sunday = addDays(today, (7 - new Date(`${today}T00:00:00Z`).getUTCDay()) % 7); // getUTCDay: 0 = Sunday
  const stockItems = d.stock.items || [];
  const overdue = [...group("overdue").map(jobItem), ...stockItems.filter((e) => e.overdue).map(stockItem)].sort(byDate);
  const dueWeek = [
    ...[...group("today"), ...group("week")].filter((o) => o.expectedDate && o.expectedDate <= sunday).map(jobItem),
    ...stockItems.filter((e) => e.expectedDate && e.expectedDate >= today && e.expectedDate <= sunday).map(stockItem),
  ].sort(byDate);
  const noDate = group("nodate").map(jobItem);

  // 6 and 7. The stock count, and counts done but not sent to the monthly order.
  const count = stock.stockCountDue(db, today);
  const notSent = stock.toSendPeriods(db);

  // 8. Jobs with everything ordered and no install date.
  const install = handoffs.needsInstall(db);

  return {
    today,
    toOrder: { lines: toOrderLines.length, jobs: new Set(toOrderLines.map((o) => o.jobId)).size, bySupplier, oldest: oldestToOrder },
    stockToOrder: { lines: stockMonths.reduce((n, m) => n + m.toOrder, 0), months: stockMonths },
    overdue: { lines: overdue.length, oldest: overdue.slice(0, OLDEST_N) },
    dueThisWeek: { lines: dueWeek.length, until: sunday, first: dueWeek.slice(0, OLDEST_N) },
    noExpectedDate: { lines: noDate.length, oldest: noDate.slice(0, OLDEST_N) },
    stockCount: count ? { period: count.period, label: count.label, overdue: !!count.overdue } : null,
    countsNotSent: notSent,
    needsInstall: {
      jobs: install.length,
      oldest: install.slice(0, OLDEST_N).map((j) => ({ jobId: j.id, jobName: j.name, requestedInstallDate: j.requestedInstallDate })),
    },
  };
}

function byDate(a, b) {
  return String(a.expectedDate || "9999").localeCompare(String(b.expectedDate || "9999")) || String(a.jobName).localeCompare(String(b.jobName));
}

// True when there is nothing to say (the digest is skipped).
function isEmpty(f) {
  return (
    !f.toOrder.lines &&
    !f.stockToOrder.lines &&
    !f.overdue.lines &&
    !f.dueThisWeek.lines &&
    !f.noExpectedDate.lines &&
    !f.stockCount &&
    !f.countsNotSent.length &&
    !f.needsInstall.jobs
  );
}

function plural(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
}

// The bell title's short list.
function headline(f) {
  const parts = [];
  if (f.toOrder.lines) parts.push(`${f.toOrder.lines} to order`);
  if (f.overdue.lines) parts.push(`${f.overdue.lines} overdue`);
  if (f.noExpectedDate.lines) parts.push(`${f.noExpectedDate.lines} no expected date`);
  if (f.needsInstall.jobs) parts.push(`${plural(f.needsInstall.jobs, "job", "jobs")} need an install date`);
  if (f.stockCount) parts.push(f.stockCount.overdue ? "stock count overdue" : "stock count due");
  if (!parts.length && f.dueThisWeek.lines) parts.push(`${f.dueThisWeek.lines} due this week`);
  if (!parts.length && f.stockToOrder.lines) parts.push(`${f.stockToOrder.lines} stock to order`);
  if (!parts.length && f.countsNotSent.length) parts.push("a count to send");
  return `Monday Ordering digest: ${parts.join(", ")}`;
}

// The figures in plain sentences: the summary when Claude isn't used or can't be.
function figuresText(f) {
  const out = [];
  if (f.toOrder.lines) {
    const top = f.toOrder.bySupplier
      .slice(0, 3)
      .map((g) => `${g.supplier || "no supplier yet"} ${g.lines}`)
      .join(", ");
    out.push(`${plural(f.toOrder.lines, "line", "lines")} to order across ${plural(f.toOrder.jobs, "job", "jobs")} (${top}${f.toOrder.bySupplier.length > 3 ? ", and others" : ""}).`);
  }
  if (f.stockToOrder.lines) out.push(`${plural(f.stockToOrder.lines, "stock line", "stock lines")} to order.`);
  if (f.overdue.lines) out.push(`${plural(f.overdue.lines, "delivery is", "deliveries are")} overdue.`);
  if (f.dueThisWeek.lines) out.push(`${plural(f.dueThisWeek.lines, "delivery is", "deliveries are")} due this week.`);
  if (f.noExpectedDate.lines) out.push(`${plural(f.noExpectedDate.lines, "ordered line has", "ordered lines have")} no expected date.`);
  if (f.stockCount) out.push(`The stock count for ${f.stockCount.label} is ${f.stockCount.overdue ? "overdue" : "due"}.`);
  if (f.countsNotSent.length) out.push(`${plural(f.countsNotSent.length, "count is", "counts are")} counted but not sent to the monthly order (${f.countsNotSent.map((c) => c.label).join(", ")}).`);
  if (f.needsInstall.jobs) out.push(`${plural(f.needsInstall.jobs, "job has", "jobs have")} everything ordered and no install date.`);
  return out.join(" ");
}

// What goes to Claude: counts, job names and numbers, supplier names, dates. No ids, no descriptions or
// notes (typed text), no prices, no people.
function forClaude(f) {
  const job = (i) => ({ job: i.jobName, number: i.jobNumber || undefined, supplier: i.supplier || undefined, expected: i.expectedDate || undefined, stock: i.stock || undefined });
  return {
    today: f.today,
    toOrder: { lines: f.toOrder.lines, jobs: f.toOrder.jobs, bySupplier: f.toOrder.bySupplier, oldest: f.toOrder.oldest.map(job) },
    stockLinesToOrder: { lines: f.stockToOrder.lines, months: f.stockToOrder.months.map((m) => ({ month: m.label, lines: m.toOrder })) },
    overdueDeliveries: { lines: f.overdue.lines, oldest: f.overdue.oldest.map(job) },
    deliveriesDueThisWeek: { lines: f.dueThisWeek.lines, until: f.dueThisWeek.until, first: f.dueThisWeek.first.map(job) },
    orderedWithNoExpectedDate: { lines: f.noExpectedDate.lines, oldest: f.noExpectedDate.oldest.map(job) },
    stockCount: f.stockCount ? { period: f.stockCount.label, overdue: f.stockCount.overdue } : "not due",
    countsNotSentToMonthlyOrder: f.countsNotSent.map((c) => c.label),
    jobsAllOrderedNoInstallDate: { jobs: f.needsInstall.jobs, oldest: f.needsInstall.oldest.map((j) => ({ job: j.jobName, requestedInstall: j.requestedInstallDate || undefined })) },
  };
}

const SYSTEM =
  "You write the Monday morning Ordering digest for a small cabinet-making workshop in Australia. " +
  "The reader is the order manager. You get this week's figures as JSON. Write 3 to 6 plain sentences " +
  "in Australian English: what most needs doing this week first (overdue deliveries, lines with no supplier, " +
  "an overdue count), then the rest. Use only the numbers and names in the figures; never invent, add up " +
  "or estimate a number. Don't mention prices, times of day or anything not in the figures. No headings, " +
  "lists, markdown or greetings.";

// Every number in the summary must come from the figures sent. Dates are checked as dates: a "4 Dec" in
// the summary must be a date in the figures. The other numbers (counts, job numbers) are checked against
// the figures with their dates taken out, so a wrong count can't pass by matching a day of the month.
// A guard, not a proof: a wrong count that equals another figure still passes.
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DAY_MONTH = /\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?(?:\s+(\d{4}))?/gi;
const ISO_DATE = /\b(\d{4})-(\d{2})-(\d{2})\b/g;

function dateKeys(str) {
  const keys = new Set();
  for (const m of str.matchAll(ISO_DATE)) keys.add(`${Number(m[3])}-${MONTHS[Number(m[2]) - 1]}`);
  for (const m of str.matchAll(DAY_MONTH)) keys.add(`${Number(m[1])}-${m[2].toLowerCase()}`);
  return keys;
}

function numbersOk(summary, sent) {
  const json = String(JSON.stringify(sent));
  const text = String(summary);
  const okDates = dateKeys(json);
  for (const m of text.matchAll(DAY_MONTH)) if (!okDates.has(`${Number(m[1])}-${m[2].toLowerCase()}`)) return false;
  const years = new Set([...json.matchAll(/\b(20\d\d)\b/g)].map((m) => m[1]));
  const strip = (str) => str.replace(ISO_DATE, " ").replace(DAY_MONTH, " ");
  const norm = (n) => String(Number(n));
  const allowed = new Set((strip(json).match(/\d+/g) || []).map(norm));
  return (strip(text).match(/\d+/g) || []).every((n) => allowed.has(norm(n)) || years.has(n));
}

function textOf(content) {
  return (content || [])
    .filter((b) => b && b.type === "text")
    .map((b) => b.text)
    .join("")
    .trim();
}

function safeCode(e) {
  return (e && (e.status || e.code || e.name)) || "unknown";
}

// Claude's summary, or null (no key, cap reached, failed, refused, or a number not in the figures).
async function summarise(db, f) {
  if (!keyFile.getKey() || meter.capReached(db)) return null;
  const sent = forClaude(f);
  try {
    const api = new Anthropic({ apiKey: keyFile.getKey(), authToken: null, baseURL: keyFile.getBaseUrl(), maxRetries: 1, timeout: 60000 });
    const msg = await api.messages.create({
      model: MODEL,
      max_tokens: 1500,
      output_config: { effort: "low" },
      system: SYSTEM,
      messages: [{ role: "user", content: [{ type: "text", text: `This week's Ordering figures:\n${JSON.stringify(sent, null, 1)}` }] }],
    });
    meter.record(db, { userId: null, dept: DEPT, purpose: "digest", model: msg.model || MODEL, usage: msg.usage });
    if (msg.stop_reason !== "end_turn") return null;
    const text = textOf(msg.content);
    if (!text || text.length > 3000) return null;
    if (!numbersOk(text, sent)) {
      console.error("[agents] digest summary had a number not in the figures; figures-only sent");
      return null;
    }
    return text;
  } catch (e) {
    console.error(`[agents] digest summary failed (${safeCode(e)}); figures-only sent`);
    return null;
  }
}

// {figures, summary, source, empty, title}. Doesn't store or send anything.
async function build(db, { now = new Date(), useClaude = true } = {}) {
  const f = figures(db, sydneyToday(now));
  if (isEmpty(f)) return { figures: f, empty: true, summary: "", source: "figures", title: "" };
  const claude = useClaude ? await summarise(db, f) : null;
  return { figures: f, empty: false, summary: claude || figuresText(f), source: claude ? "claude" : "figures", title: headline(f) };
}

// ---------------------------------------------------------------- send

function poster(db) {
  const owner = db.prepare("SELECT id FROM users WHERE is_owner = 1 AND disabled = 0").get();
  if (owner) return owner.id;
  const admin = db
    .prepare("SELECT u.id FROM users u JOIN user_roles r ON r.user_id = u.id AND r.role = 'admin' WHERE u.disabled = 0 ORDER BY u.id LIMIT 1")
    .get();
  return admin ? admin.id : null;
}

// Stores the digest, bells the order managers and posts in the Ordering channel, in one transaction.
// Returns the stored digest, or null when this week's (unforced) digest already exists.
function send(db, built, { week, forced = false, userId = null } = {}) {
  return db.transaction(() => {
    if (!forced && db.prepare("SELECT 1 FROM agent_digests WHERE dept = ? AND week = ? AND forced = 0").get(DEPT, week)) return null;
    const id = Number(
      db
        .prepare(
          `INSERT INTO agent_digests (dept, week, figures_json, summary, source, forced, created_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(DEPT, week, JSON.stringify(built.figures), built.summary, built.source, forced ? 1 : 0, userId, new Date().toISOString()).lastInsertRowid
    );
    const link = `/digest.html?id=${id}`;
    const bells = notify.toKey(db, "orders.mark_ordered", {
      kind: "agent.digest",
      title: built.title,
      body: built.summary.length > 400 ? built.summary.slice(0, 397) + "..." : built.summary,
      link,
      entityType: "agent_digest",
      entityId: id,
    });
    let messageId = null;
    const ch = db.prepare("SELECT id FROM channels WHERE slug = 'ordering' AND archived = 0").get();
    const author = poster(db);
    if (ch && author != null) {
      messageId = Number(
        db
          .prepare("INSERT INTO messages (channel_id, author_id, body, via, link) VALUES (?, ?, ?, ?, ?)")
          .run(ch.id, author, `${built.title}\n\n${built.summary}`, VIA, link).lastInsertRowid
      );
    }
    db.prepare("UPDATE agent_digests SET bells = ?, message_id = ? WHERE id = ?").run(bells, messageId, id);
    return get(db, id);
  })();
}

// The timer's run: claims the Monday first, then (helpers on, something to say) builds and sends.
async function runScheduled(db, now = new Date()) {
  const monday = shouldRun(now, settings.get(db, LAST_RUN));
  if (!monday) return { ran: false };
  settings.set(db, LAST_RUN, monday, null, { audit: false });
  if (!enabled(db)) {
    console.log(`[agents] digest for ${monday}: helpers switched off, nothing sent`);
    return { ran: true, monday, sent: false, reason: "off" };
  }
  // 0.2.61: its own switch (Settings > Automatic messages), looked at again after Claude's answer. The Monday is
  // claimed above either way, so switching it on never sends a past week's. Send now doesn't come here.
  const switchedOff = () => {
    if (automessages.allowed(db, "digest")) return null;
    console.log(`[agents] digest for ${monday}: switched off, nothing sent`);
    return { ran: true, monday, sent: false, reason: "switch" };
  };
  if (switchedOff()) return { ran: true, monday, sent: false, reason: "switch" };
  const built = await build(db, { now });
  if (built.empty) {
    console.log(`[agents] digest for ${monday}: every figure is zero, nothing sent`);
    return { ran: true, monday, sent: false, reason: "empty" };
  }
  const offNow = switchedOff();
  if (offNow) return offNow;
  const d = send(db, built, { week: monday });
  if (!d) return { ran: true, monday, sent: false, reason: "already" };
  console.log(`[agents] digest for ${monday}: ${d.bells} bell(s), ${d.source}`);
  return { ran: true, monday, sent: true, digest: d };
}

// Send now (agent.manage): builds and sends straight away; the Monday marker doesn't move.
async function sendNow(db, req, now = new Date()) {
  if (!enabled(db)) throw new HttpError(409, "The helpers are switched off, so no digest is sent.");
  const built = await build(db, { now });
  if (built.empty) return { sent: false, reason: "empty", message: "Every figure is zero, so there is nothing to send." };
  const d = send(db, built, { week: latestMondaySeven(now), forced: true, userId: req.user.id });
  return { sent: true, digest: d };
}

// Preview (agent.manage): built with Claude (if available) but not stored or sent.
async function preview(db, now = new Date()) {
  const built = await build(db, { now });
  return { empty: built.empty, title: built.title, summary: built.summary, source: built.source, figures: built.figures, helpersOn: enabled(db) };
}

// ---------------------------------------------------------------- read

function present(r) {
  return {
    id: r.id,
    dept: r.dept,
    week: r.week,
    summary: r.summary,
    source: r.source,
    forced: r.forced === 1,
    bells: r.bells,
    messageId: r.message_id == null ? null : r.message_id,
    createdAt: r.created_at,
    title: null,
    figures: null,
  };
}

function get(db, id) {
  const r = db.prepare("SELECT * FROM agent_digests WHERE id = ?").get(id);
  if (!r) return null;
  const out = present(r);
  out.figures = JSON.parse(r.figures_json);
  out.title = headline(out.figures);
  return out;
}

// The last 12 digests, newest first (without figures).
function list(db) {
  return db
    .prepare("SELECT * FROM agent_digests WHERE dept = ? ORDER BY id DESC LIMIT 12")
    .all(DEPT)
    .map((r) => {
      const out = present(r);
      const f = JSON.parse(r.figures_json);
      out.title = headline(f);
      delete out.figures;
      return out;
    });
}

// ---------------------------------------------------------------- timer

let started = false;
let running = false;

function start(db) {
  if (process.env.AGENT_DIGEST_DISABLED === "1") return;
  if (started) return;
  started = true;
  try {
    // A fresh install or an upgrade must not send a stale digest.
    if (settings.get(db, LAST_RUN) == null) {
      const monday = latestMondaySeven();
      settings.set(db, LAST_RUN, monday, null, { audit: false });
      console.log(`[agents] digest first start: last run seeded to ${monday}, nothing sent`);
    }
  } catch (e) {
    console.error(`[agents] digest seeding failed (${safeCode(e)})`);
  }
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    runScheduled(db, new Date())
      .catch((e) => console.error(`[agents] digest run failed (${safeCode(e)})`))
      .finally(() => {
        running = false;
      });
  }, CHECK_MS);
  timer.unref();
}

module.exports = {
  HELPER_NAME,
  VIA,
  latestMondaySeven,
  shouldRun,
  figures,
  isEmpty,
  figuresText,
  forClaude,
  numbersOk,
  build,
  send,
  runScheduled,
  sendNow,
  preview,
  get,
  list,
  start,
};
