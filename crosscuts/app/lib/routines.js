// The dashboard's routine rail (0.2.35, docs/plans/dashboard-plan.md section 1). Each routine a
// user's keys allow has a fixed slot in a fixed order; only its state changes:
//   done (teal), due (orange), overdue (red) or later (grey, with its next date).
// GET /api/dashboard/routines answers forUser(). No table of its own: every state is worked out
// from the tables the routines already write.
//
// Every function takes db first; nothing here requires ../db. `now` is injectable (the smoke test
// passes made-up dates); production always uses the real clock.
const settings = require("./settings");
const morning = require("./morning");
const stock = require("./stock");
const payroll = require("./payroll");
const followup = require("./followup");
const invoicereminders = require("./invoicereminders");
const suppliers = require("./suppliers");
const loans = require("./loans");
const recurring = require("./recurring");
const PayMaths = require("../public/paymaths");
const Periods = require("../public/periods");
const { sydneyParts, sydneyMonday, addDays, parseDateUTC } = require("./time");

const RECURRING_CAP = 8;
const PAY_HOUR = 14; // as lib/payrunping.js
const ROUNDUP_HOUR = 12; // the Friday round-up (lib/roundup.js)
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const SHIFT_DAYS = [null, "mon", "tue", "wed", "thu", "fri", null, null]; // as lib/mywork.js: weekdays only
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function has(user, key) {
  const p = user && user.perms;
  if (p instanceof Set) return p.has(key);
  if (Array.isArray(p)) return p.includes(key);
  return false;
}

// "Fri 4 Dec"
function dayLabel(date) {
  const d = parseDateUTC(date);
  return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}
// "4 Dec"
function shortDate(date) {
  const d = parseDateUTC(date);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}
// "9–22 Nov", "26 Oct–8 Nov"
function rangeLabel(from, to) {
  const a = parseDateUTC(from);
  const b = parseDateUTC(to);
  return a.getUTCMonth() === b.getUTCMonth() ? `${a.getUTCDate()}–${shortDate(to)}` : `${shortDate(from)}–${shortDate(to)}`;
}
// A stock period (a month or a fortnight's Monday) without its year.
function periodShort(p) {
  return Periods.isFortnight(p) ? rangeLabel(p, Periods.stockPeriodEnd(p)) : MONTHS[Number(p.slice(5, 7)) - 1];
}
function monthShort(p) {
  return MONTHS[Number(p.slice(5, 7)) - 1];
}
// "14:00": 24-hour, as the shift reminder time is written.
function hourText(h) {
  return `${h}:00`;
}
// The next Monday after date (a weekend's Monday).
function nextMonday(date) {
  let d = addDays(date, 1);
  while (parseDateUTC(d).getUTCDay() !== 1) d = addDays(d, 1);
  return d;
}
// The next weekday (Mon=1..Sun=7 as `want`) on or after date.
function nextWeekday(date, want) {
  let d = date;
  for (let i = 0; i < 7; i++) {
    const wd = parseDateUTC(d).getUTCDay() || 7;
    if (wd === want) return d;
    d = addDays(d, 1);
  }
  return d;
}

function slot(key, label, cadence, state, text, nextDate, href) {
  return { key, label, cadence, state, text, nextDate: nextDate || null, href };
}

// 1. Morning check (board.edit): weekdays.
function morningSlot(db, p) {
  const C = "Daily · weekdays";
  const H = "/notes.html?dept=scheduling#morningCheck";
  if (p.weekday > 5) {
    const n = nextMonday(p.date);
    return slot("morning", "Morning check", C, "later", `Next ${dayLabel(n)}`, n, H);
  }
  if (morning.doneToday(db, p.date)) return slot("morning", "Morning check", C, "done", "Done today", null, H);
  return slot("morning", "Morning check", C, "due", "Due today", p.date, H);
}

// 2. End-of-shift report (shift.report and a linked worker): weekdays, when on today's board.
function shiftSlot(db, user, workerId, p) {
  const C = "Daily · weekdays";
  const H = "/shift.html";
  const L = "End-of-shift report";
  const day = SHIFT_DAYS[p.weekday];
  if (!day) {
    const n = nextMonday(p.date);
    return slot("shift", L, C, "later", `Next ${dayLabel(n)}`, n, H);
  }
  const onBoard = db
    .prepare(
      `SELECT 1 FROM assignments a JOIN week_rows wr ON wr.id = a.week_row_id
        WHERE a.worker_id = ? AND a.day = ? AND wr.week_start = ? LIMIT 1`
    )
    .get(workerId, day, sydneyMonday(p.date));
  if (!onBoard) return slot("shift", L, C, "later", "Not on today's board", null, H);
  if (db.prepare("SELECT 1 FROM shift_reports WHERE user_id = ? AND date = ?").get(user.id, p.date)) {
    return slot("shift", L, C, "done", "Sent today", null, H);
  }
  const t = settings.get(db, "shift.reminder_time");
  const at = typeof t === "string" && TIME_RE.test(t) ? t : null;
  const nowHm = `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
  if (at && nowHm < at) return slot("shift", L, C, "later", `Today by ${at}`, p.date, H);
  return slot("shift", L, C, "due", "Not sent yet", p.date, H);
}

// 3. Stock count (stock.count): fortnightly or monthly, per the stock setting.
function stockSlot(db, p) {
  const { cycle } = stock.cycleOf(db);
  const C = cycle === "monthly" ? "Monthly · 25th–7th" : "Fortnightly";
  const href = (period) => `/stock.html?period=${encodeURIComponent(period)}#hardware`;
  const due = stock.stockCountDue(db, p.date);
  if (due) {
    return slot("stockCount", "Stock count", C, due.overdue ? "overdue" : "due", `${periodShort(due.period)} ${due.overdue ? "overdue" : "due"}`, p.date, href(due.period));
  }
  const n = stock.stockCountNext(db, p.date);
  if (n.state === "done") return slot("stockCount", "Stock count", C, "done", `${periodShort(n.period)} counted`, n.date, href(n.period));
  return slot("stockCount", "Stock count", C, "later", `Next ${dayLabel(n.date)}`, n.date, href(n.period));
}

// 4. Board count (stock.count): monthly, the 25th to the 7th. No overdue: after the 7th it waits for the 25th.
function boardSlot(db, p) {
  const C = "Monthly · 25th–7th";
  const period = stock.countMonth(p.date);
  if (!period) {
    const n = `${p.date.slice(0, 7)}-25`;
    return slot("boardCount", "Board count", C, "later", `Next ${shortDate(n)}`, n, `/stock.html?period=${Periods.currentPeriod(p.date)}#boards`);
  }
  const href = `/stock.html?period=${period}#boards`;
  const row = db.prepare("SELECT status FROM board_counts WHERE period = ?").get(period);
  const nextWindow = `${Periods.addMonths(period, 1)}-25`;
  if (row && row.status !== "open") return slot("boardCount", "Board count", C, "done", `${monthShort(period)} counted`, nextWindow, href);
  const by = `${Periods.addMonths(period, 1)}-07`;
  return slot("boardCount", "Board count", C, "due", `${monthShort(period)} · by ${dayLabel(by)}`, by, href);
}

// 5. Pay run review (users.admin): the fortnight's last Friday from 2pm. Overdue from the Saturday after.
function payState(db, start) {
  const pr = db.prepare("SELECT id FROM pay_runs WHERE start_date = ?").get(start);
  if (!pr) return { id: null, sheets: 0, left: 0 };
  const c = db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(admin_reviewed), 0) AS r FROM pay_timesheets WHERE pay_run_id = ?").get(pr.id);
  return { id: pr.id, sheets: Number(c.n), left: Number(c.n) - Number(c.r) };
}
function paySlot(db, p) {
  const C = "Fortnightly · Fri";
  const L = "Pay run review";
  const href = (s) => (s.id ? `/payrun.html?id=${s.id}` : "/payruns.html");
  const reviewed = (s) => s.id && s.sheets > 0 && s.left === 0;
  const start = payroll.currentStart(db, p.date);
  const day = PayMaths.endOf(start);
  const cur = payState(db, start);
  const nextDay = PayMaths.endOf(addDays(start, 14));
  const toTick = (s) => (s.id ? `${s.left} of ${s.sheets} to tick` : "No pay run yet");
  if (p.date > day) {
    // The weekend after the review day (still this fortnight).
    if (reviewed(cur)) return slot("payRun", L, C, "done", `${shortDate(day)} reviewed`, nextDay, href(cur));
    return slot("payRun", L, C, "overdue", `${shortDate(day)} · ${toTick(cur)}`, day, href(cur));
  }
  const prevStart = addDays(start, -14);
  const prevDay = PayMaths.endOf(prevStart);
  const prev = payState(db, prevStart);
  if (prev.id && prev.left > 0 && prevDay < p.date) {
    return slot("payRun", L, C, "overdue", `${shortDate(prevDay)} · ${toTick(prev)}`, prevDay, href(prev));
  }
  if (reviewed(cur)) return slot("payRun", L, C, "done", `${shortDate(day)} reviewed`, nextDay, href(cur));
  if (p.date === day) {
    if (p.hour >= PAY_HOUR) return slot("payRun", L, C, "due", toTick(cur), day, href(cur));
    return slot("payRun", L, C, "later", `Today, ${hourText(PAY_HOUR)}`, day, href(cur));
  }
  return slot("payRun", L, C, "later", `Next ${dayLabel(day)}, ${hourText(PAY_HOUR)}`, day, href(cur));
}

// The pay run whose review is overdue by the rule above, for its row on the Pay runs page (0.2.60):
// {payRunId, reviewDate, left, sheets}, or null. An overdue fortnight with no pay run has no row to mark.
function overdueReview(db, now = new Date()) {
  const s = paySlot(db, sydneyParts(now));
  if (s.state !== "overdue") return null;
  const run = payState(db, payroll.currentStart(db, s.nextDate));
  return run.id ? { payRunId: run.id, reviewDate: s.nextDate, left: run.left, sheets: run.sheets } : null;
}

// 6. Invoice round-up (invoices.edit): Fridays from 12:00. Never overdue.
function roundupSlot(db, p) {
  const C = "Weekly · Fri";
  const L = "Invoice round-up";
  const H = "/invoices.html?view=all&filter=due";
  if (p.weekday === 5 && p.hour >= ROUNDUP_HOUR) {
    const f = followup.counts(db, p.date);
    if (!f.toIssue && !f.notSent) return slot("roundup", L, C, "done", "All issued and sent", addDays(p.date, 7), H);
    const bits = [];
    if (f.toIssue) bits.push(`${f.toIssue} to issue`);
    if (f.notSent) bits.push(`${f.notSent} not sent`);
    return slot("roundup", L, C, "due", bits.join(", "), p.date, H);
  }
  if (p.weekday === 5) return slot("roundup", L, C, "later", `Today, ${hourText(ROUNDUP_HOUR)}`, p.date, H);
  const n = nextWeekday(p.date, 5);
  return slot("roundup", L, C, "later", `Next ${dayLabel(n)}`, n, H);
}

// 7. Reminder emails to send (invoices.edit, only in approval mode): weekdays from the set hour.
function remindersSlot(db, p) {
  const hour = Number(settings.get(db, "invoices.reminder_hour"));
  const h = Number.isInteger(hour) && hour >= 0 && hour <= 23 ? hour : 10;
  const C = `Weekdays · from ${hourText(h)}`;
  const L = "Reminder emails";
  const H = "/accounts.html?view=overdue";
  if (p.weekday > 5) {
    const n = nextMonday(p.date);
    return slot("reminders", L, C, "later", `Next ${dayLabel(n)}`, n, H);
  }
  if (p.hour < h) return slot("reminders", L, C, "later", `Today, ${hourText(h)}`, p.date, H);
  const q = invoicereminders.queuedCount(db);
  if (q > 0) return slot("reminders", L, C, "due", `${q} to send`, p.date, H);
  return slot("reminders", L, C, "done", "Queue clear", null, H);
}

// 8. Supplier statements (invoices.edit): last month's. Never overdue.
function statementsSlot(db, p) {
  const prev = Periods.addMonths(Periods.currentPeriod(p.date), -1);
  const n = suppliers.waitingCount(db, prev);
  const H = `/suppliers.html?period=${prev}`;
  if (n > 0) return slot("statements", "Supplier statements", "Monthly · last month", "due", `${n} of ${monthShort(prev)} waiting`, p.date, H);
  return slot("statements", "Supplier statements", "Monthly · last month", "done", `${monthShort(prev)} all in`, null, H);
}

// 9. Loan statements (loans.maintain or loans.manage): monthly. Overdue when an older month is unchecked.
function loansSlot(db, p) {
  const lastFull = Periods.addMonths(Periods.currentPeriod(p.date), -1);
  let unchecked = 0;
  let older = 0;
  for (const l of loans.list(db, {}, p.date).loans) {
    for (const m of l.months) {
      if (m.period > lastFull || m.checked) continue;
      unchecked++;
      if (m.period < lastFull) older++;
    }
  }
  const C = "Monthly";
  const H = "/loans.html";
  if (older) return slot("loans", "Loan statements", C, "overdue", `${unchecked} ${unchecked === 1 ? "month" : "months"} not checked`, null, H);
  if (unchecked) return slot("loans", "Loan statements", C, "due", `${monthShort(lastFull)} to check`, null, H);
  return slot("loans", "Loan statements", C, "done", `${monthShort(lastFull)} checked`, null, H);
}

// Maintenance items and recurring tasks: one slot per rule (lib/recurring.js rulesFor).
function ruleSlot(prefix, r, today, href) {
  let text;
  if (r.state === "overdue") text = `Overdue since ${shortDate(r.dueDate)}`;
  else if (r.state === "due") text = r.dueDate === today ? "Due today" : `Due ${dayLabel(r.dueDate)}`;
  else if (r.state === "done") text = r.doneOn ? `Done ${dayLabel(r.doneOn)}` : "Done";
  else text = r.nextDate ? `Next ${dayLabel(r.nextDate)}` : "No next date";
  const s = slot(`${prefix}:${r.id}`, r.title, r.repeatText, r.state, text, r.state === "done" || r.state === "later" ? r.nextDate : r.dueDate, href);
  // 0.2.46: the occurrence the dashboard's Done button ticks (null when it isn't made yet).
  if (r.state === "due" || r.state === "overdue") s.taskId = r.taskId;
  return s;
}

// {date, workerId, routines, more, moreOverdue}: user is req.user ({id, perms}).
function forUser(db, user, now = new Date()) {
  const p = sydneyParts(now);
  const u = db.prepare("SELECT worker_id FROM users WHERE id = ?").get(user.id);
  const workerId = u && u.worker_id != null ? Number(u.worker_id) : null;
  const out = [];
  if (has(user, "board.edit")) out.push(morningSlot(db, p));
  if (has(user, "shift.report") && workerId != null) out.push(shiftSlot(db, user, workerId, p));
  if (has(user, "stock.count")) {
    out.push(stockSlot(db, p));
    out.push(boardSlot(db, p));
  }
  if (has(user, "users.admin")) out.push(paySlot(db, p));
  if (has(user, "invoices.edit")) {
    out.push(roundupSlot(db, p));
    if (settings.get(db, "invoices.reminders_mode") === "approval") out.push(remindersSlot(db, p));
    out.push(statementsSlot(db, p));
  }
  if (has(user, "loans.maintain") || has(user, "loans.manage")) out.push(loansSlot(db, p));
  if (has(user, "maintenance.manage")) {
    for (const r of recurring.rulesFor(db, p.date, { kind: "maintenance" })) out.push(ruleSlot("maintenance", r, p.date, "/maintenance.html"));
  }
  let more = 0;
  let moreOverdue = 0; // 0.2.61: an overdue one past the cap is still said
  if (has(user, "tasks.use")) {
    const mine = recurring.rulesFor(db, p.date, { user });
    for (const r of mine.slice(0, RECURRING_CAP)) {
      out.push(ruleSlot("task", r, p.date, r.taskId != null ? `/tasks.html?task=${r.taskId}` : "/tasks.html"));
    }
    more = Math.max(0, mine.length - RECURRING_CAP);
    moreOverdue = mine.slice(RECURRING_CAP).filter((r) => r.state === "overdue").length;
  }
  return { date: p.date, workerId, routines: out, more, moreOverdue };
}

module.exports = { forUser, overdueReview, RECURRING_CAP };
