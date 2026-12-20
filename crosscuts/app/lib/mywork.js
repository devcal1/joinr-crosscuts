// Waiting on you (0.2.5, docs/plans/m26-contracts.md section 4): the dashboard's "Waiting on you"
// tile. One line per thing waiting on the signed-in person, by what their keys let them do; only
// lines with something in them are returned. Accounts keeps its own dashboard line.
//
// 0.2.61: a line whose items can also be rows under a day carries `refs`, one per item it counts, named as
// the dashboard names its rows ("order:12", "booking:3"). index.js leaves the line out only when every one
// of them is already on that person's Today.
//
// Every function takes db first; nothing here requires ../db.
const projectsteps = require("./projectsteps");
const handoffs = require("./handoffs");
const morning = require("./morning");
const completion = require("./completion");
const jobstage = require("./jobstage");
const { openCount } = require("./issues");
const { can } = require("./httperror");
const { sydneyToday, sydneyMonday, sydneyParts } = require("./time");

// Deliberately weekday-only: the end-of-shift line never shows at weekends (Todd 2026-11-13), so do
// not switch this to time.boardDayKey.
const DAYS = [null, "mon", "tue", "wed", "thu", "fri", null, null];
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function projectLines(db, req, out) {
  const me = req.user.id;
  const owned = db.prepare("SELECT * FROM jobs WHERE archived = 0 AND project_owner_id = ?").all(me);
  let steps = 0;
  let noDate = 0;
  let issues = 0;
  for (const j of owned) {
    const shown = jobstage.pipelineStage(j);
    if (shown === "won" || shown === "projects") {
      if (projectsteps.marksOf(db, j.id).marks.some((m) => !m.done)) steps++;
    }
    if (["won", "projects", "ordering"].includes(shown) && !j.requested_install_date) noDate++;
    // Live jobs only: the ones /projects.html lists.
    if (projectsteps.LIVE_SHOWN.includes(shown)) issues += openCount(db, j.id);
  }
  // 0.2.32 (Todd, 2026-12-04): Projects message board hidden; these link to /projects.html.
  if (steps) out.push({ key: "steps", text: `${plural(steps, "project", "projects")} with steps to do`, count: steps, href: "/projects.html" });
  if (noDate) out.push({ key: "noRequested", text: `${plural(noDate, "project", "projects")} with no requested install date`, count: noDate, href: "/projects.html" });
  // Installs to confirm: your own jobs; an admin sees every one.
  const admin = can(req, "users.admin");
  const awaiting = db
    .prepare(`SELECT * FROM jobs WHERE installed_date IS NOT NULL ${admin ? "" : "AND project_owner_id = ?"}`)
    .all(...(admin ? [] : [me]))
    .filter(completion.awaitingConfirm);
  if (awaiting.length) {
    out.push({
      key: "toConfirm",
      text: `${plural(awaiting.length, "install", "installs")} to confirm complete`,
      count: awaiting.length,
      href: awaiting.length === 1 ? `/job.html?id=${awaiting[0].id}#confirmComplete` : "/pipeline.html#complete",
    });
  }
  if (issues) out.push({ key: "myIssues", text: `${plural(issues, "open issue", "open issues")} on your projects`, count: issues, href: "/projects.html" });
}

function orderLines(db, out) {
  const c = db
    .prepare(
      `SELECT SUM(CASE WHEN o.status = 'to_order' AND NOT EXISTS (SELECT 1 FROM stock_reservations r WHERE r.order_id = o.id
                     AND r.covers = 1 AND r.status IN ('reserved', 'confirmed', 'cut')) THEN 1 ELSE 0 END) AS toOrder,
              SUM(CASE WHEN o.status = 'ordered' AND o.expected_date IS NULL THEN 1 ELSE 0 END) AS noEta
         FROM orders o JOIN jobs j ON j.id = o.job_id WHERE j.archived = 0 AND o.deleted_at IS NULL`
    )
    .get();
  const toOrder = Number(c.toOrder) || 0;
  const noEta = Number(c.noEta) || 0;
  if (toOrder) out.push({ key: "toOrder", text: `${plural(toOrder, "line", "lines")} to order`, count: toOrder, href: "/orders.html" });
  if (noEta) out.push({ key: "noEta", text: `${plural(noEta, "ordered line", "ordered lines")} with no expected date`, count: noEta, href: "/orders.html?tab=lines&status=ordered" });
}

function scheduleLines(db, out, now) {
  const p = sydneyParts(now);
  if (p.weekday <= 5 && !morning.doneToday(db, p.date)) {
    out.push({ key: "morning", text: "Morning check not done today", count: 1, href: "/notes.html?dept=scheduling#morningCheck" });
  }
  const need = handoffs.needsInstall(db).length;
  if (need) out.push({ key: "needsInstall", text: `${plural(need, "job needs", "jobs need")} an install date`, count: need, href: "/notes.html?dept=scheduling#needsInstall" });
  const issues = db.prepare("SELECT COUNT(*) AS n FROM job_issues WHERE status = 'open'").get().n;
  if (issues) out.push({ key: "issues", text: `${plural(issues, "open job issue", "open job issues")}`, count: issues, href: "/notes.html?dept=scheduling#morningCheck" });
}

function shiftLines(db, req, out, now) {
  const p = sydneyParts(now);
  const day = DAYS[p.weekday];
  const u = db.prepare("SELECT worker_id FROM users WHERE id = ?").get(req.user.id);
  if (!day || !u || u.worker_id == null) return;
  const onBoard = db
    .prepare(
      `SELECT 1 FROM assignments a JOIN week_rows wr ON wr.id = a.week_row_id
        WHERE a.worker_id = ? AND a.day = ? AND wr.week_start = ? LIMIT 1`
    )
    .get(u.worker_id, day, sydneyMonday(p.date));
  if (!onBoard) return;
  const sent = db.prepare("SELECT 1 FROM shift_reports WHERE user_id = ? AND date = ?").get(req.user.id, p.date);
  if (!sent) out.push({ key: "shiftReport", text: "End-of-shift report not sent today", count: 1, href: "/shift.html" });
}

// 0.2.6 (docs/plans/m27-contracts.md section 6): the workshop manager's lines, for
// maintenance.manage holders (the workshop manager and admins). Vehicle bookings come with M28.
function workshopLines(db, out, now) {
  const today = sydneyToday(now);
  const due = require("./stock").stockCountDue(db, today);
  if (due) {
    out.push({ key: "stockCount", text: `Stock count ${due.label}${due.overdue ? " overdue" : " due"}`, count: 1, href: `/stock.html?period=${due.period}#hardware` });
  }
  const m = require("./maintenance").dueCounts(db, today);
  if (m.overdue) out.push({ key: "maintenanceOverdue", text: `${plural(m.overdue, "maintenance item", "maintenance items")} overdue`, count: m.overdue, href: "/maintenance.html" });
  if (m.due) out.push({ key: "maintenanceDue", text: `${plural(m.due, "maintenance item", "maintenance items")} due today`, count: m.due, href: "/maintenance.html" });
  const r = require("./reservations").counts(db);
  if (r.toLabel) out.push({ key: "toLabel", text: `${plural(r.toLabel, "reservation", "reservations")} to label as reserved`, count: r.toLabel, href: "/stock.html#reserved" });
  if (r.toCut) out.push({ key: "toCut", text: `${plural(r.toCut, "job", "jobs")} to mark cut 100% at end of shift`, count: r.toCut, href: "/stock.html#reserved/cut" });
  // 0.2.7 (docs/plans/m28-contracts.md section 1): vehicle bookings due today or overdue.
  const vb = require("./vehicles").bookingsDueIds(db, today);
  if (vb.length) out.push({ key: "vehicleBookings", text: `${plural(vb.length, "vehicle booking", "vehicle bookings")} due`, count: vb.length, href: "/vehicles.html", refs: vb.map((id) => `booking:${id}`) });
  const d = require("./orders").deliveries(db, today);
  const n = (Number(d.counts.overdue) || 0) + (Number(d.counts.today) || 0);
  if (n) {
    const lines = d.groups.filter((g) => g.id === "overdue" || g.id === "today").flatMap((g) => g.lines);
    const stock = d.stock.items.filter((s) => s.expectedDate && s.expectedDate <= today);
    const refs = [...lines.map((l) => `order:${l.id}`), ...stock.map((s) => `stock:${s.type}:${s.id}`)];
    out.push({ key: "deliveries", text: `${plural(n, "delivery", "deliveries")} to receive`, count: n, href: "/deliveries.html", refs });
  }
}

// 0.2.7 (docs/plans/m28-contracts.md section 5): Accounts' lines, for invoices.edit holders.
function accountsLines(db, out, now) {
  const today = sydneyToday(now);
  const f = require("./followup").counts(db, today);
  if (f.toIssue) out.push({ key: "toIssue", text: `${plural(f.toIssue, "invoice", "invoices")} to issue`, count: f.toIssue, href: "/invoices.html?view=all&filter=due" });
  if (f.notSent) out.push({ key: "notSent", text: `${plural(f.notSent, "invoice", "invoices")} issued, not sent`, count: f.notSent, href: "/invoices.html?view=all&filter=unpaid" });
  if (f.followUp) out.push({ key: "followUp", text: `${plural(f.followUp, "invoice needs", "invoices need")} follow-up`, count: f.followUp, href: "/accounts.html?view=overdue" });
  const nd = require("./payables").noDueDateCount(db, today);
  if (nd) out.push({ key: "payableNoDue", text: `${plural(nd, "individual invoice", "individual invoices")} without a due date`, count: nd, href: "/suppliers.html" });
  const v = require("./vehicles").dueSoonCount(db, today);
  if (v) out.push({ key: "vehicleExpiry", text: `${plural(v, "rego or insurance", "regos and insurances")} due within 30 days`, count: v, href: "/vehicles.html" });
}

// 0.2.28 (docs/plans/employees-contracts.md section 6): qualifications due within 30 days or expired, for users.admin holders.
function employeeLines(db, out, now) {
  const n = require("./employees").dueCount(db, sydneyToday(now));
  if (n) out.push({ key: "employeeQuals", text: `${plural(n, "qualification", "qualifications")} due within 30 days or expired`, count: n, href: "/employees.html?filter=attention" });
}

// 0.2.7: loan months not checked against the statement, for loans.maintain holders.
function loanLines(db, out, now) {
  const n = require("./loans").uncheckedCount(db, sydneyToday(now));
  if (n) out.push({ key: "loanMonths", text: `${plural(n, "loan month", "loan months")} not checked against the statement`, count: n, href: "/loans.html" });
}

// 0.2.7 (m28-contracts.md section 2): admin's "To pay this month: N, $X".
function toPayLine(db, out, now) {
  const t = require("./payables").toPayThisMonth(db, sydneyToday(now));
  if (!t.count) return;
  const a = Math.abs(t.cents);
  const dollars = (t.cents < 0 ? "-" : "") + "$" + String(Math.floor(a / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ",") + "." + String(a % 100).padStart(2, "0");
  out.push({ key: "toPay", text: `To pay this month: ${t.count}, ${dollars}${t.noFigure ? ` (${t.noFigure} without a figure)` : ""}`, count: t.count, cents: t.cents, noFigure: t.noFigure, href: `/suppliers.html?period=${t.period}` });
}

function linesFor(db, req, now = new Date()) {
  const out = [];
  // One part failing must not hide every other line.
  const part = (key, fn) => {
    if (!can(req, key)) return;
    try {
      fn();
    } catch (e) {
      console.error("[mywork]", e);
    }
  };
  part("design.view", () => projectLines(db, req, out));
  part("orders.mark_ordered", () => orderLines(db, out));
  part("board.edit", () => scheduleLines(db, out, now));
  part("shift.report", () => shiftLines(db, req, out, now));
  part("maintenance.manage", () => workshopLines(db, out, now));
  part("invoices.edit", () => accountsLines(db, out, now));
  part("loans.maintain", () => loanLines(db, out, now));
  part("users.admin", () => toPayLine(db, out, now));
  if (can(req, "accounts.view")) part("users.admin", () => employeeLines(db, out, now)); // 0.2.61: about employee files
  return { date: sydneyToday(now), items: out };
}

module.exports = { linesFor };
