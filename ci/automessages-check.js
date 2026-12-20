// Automatic messages check (0.2.61, lib/automessages.js). Run by ci/smoke-m2-notify.sh inside the image
// (cwd /app), or by hand from crosscuts/app:
//   node -r ../../tools/dev-sqlite-shim.js ../../ci/automessages-check.js
//
// On a throwaway database, with a stand-in Resend, it runs every sender behind a switch, as its timer does:
//  - with nothing stored it does what it did before 0.2.61, except the two that start Off;
//  - Off it sends nothing, and On again it sends nothing about what passed meanwhile, only what is new;
//  - a person's press works with the switch Off;
//  - nothing here changes the client reminder mode or sends a client an email.
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const crypto = require("crypto");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "automessages-check-"));
process.env.DB_DIR = path.join(tmp, "db");
process.env.UPLOADS_DIR = path.join(tmp, "uploads");
process.env.CONFIG_DIR = path.join(tmp, "config");
for (const k of ["ANTHROPIC_API_KEY", "INVOICE_REMINDERS_DRY_RUN", "ACCOUNTS_SWEEP_DISABLED"]) delete process.env[k];
const lib = (p) => require(path.join(process.cwd(), "lib", p));

let asserted = 0;
let emailsAsked = 0; // POST /emails: a send, which must never happen here
function ok(cond, msg) {
  if (!cond) {
    console.error("automessages-check FAIL: " + msg);
    process.exit(1);
  }
  asserted++;
}
const eq = (got, want, msg) => ok(got === want, `${msg}: expected ${want}, got ${got}`);
process.on("unhandledRejection", (e) => { console.error("automessages-check FAIL:", e); process.exit(1); });

const server = http.createServer((req, res) => {
  if (req.method === "POST") emailsAsked++;
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ id: "re_1", last_event: "bounced" }));
});

async function main() {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  process.env.RESEND_API_KEY = "re_made_up_key";
  process.env.RESEND_BASE_URL = `http://127.0.0.1:${server.address().port}`;
  process.env.INVOICE_EMAIL_POLL_GAP_MS = "0";

  const db = require(path.join(process.cwd(), "db"));
  const auto = lib("automessages");
  const settings = lib("settings");
  const { sydneyToday, addDays } = lib("time");
  const ins = (table, cols) => {
    const k = Object.keys(cols);
    return Number(db.prepare(`INSERT INTO ${table} (${k.join(", ")}) VALUES (${k.map(() => "?").join(", ")})`).run(...k.map((x) => cols[x])).lastInsertRowid);
  };
  const worker = ins("workers", { name: "Check Worker", hue: 100 });
  const owner = ins("users", { username: "owner@example.test", display_name: "Check Owner", password_hash: "x", is_owner: 1, worker_id: worker });
  const OWNER = { user: { id: owner, isOwner: true, username: "owner@example.test", perms: lib("permissions").KEYS }, ip: null };
  const ADMIN = { user: { id: owner, isOwner: false, username: "admin@example.test", perms: ["users.admin"] }, ip: null };
  const at = (date, hm) => new Date(`${date}T${hm}:00+10:00`);
  const bells = (...kinds) => db.prepare(`SELECT COUNT(*) AS n FROM notifications WHERE kind IN (${kinds.map(() => "?").join(",")})`).get(...kinds).n;
  const sw = (id, on) => auto.setSwitch(db, OWNER, id, { on });
  const tested = new Set();
  // Runs fn and says how many alerts of these kinds it made.
  async function made(kinds, fn) {
    const before = bells(...kinds);
    await fn();
    return bells(...kinds) - before;
  }
  // `event(n)` makes something new to tell people about, `tick(n)` is the timer's run at that point.
  async function bothWays(id, kinds, event, tick, { startsOff = false, per = 1 } = {}) {
    tested.add(id);
    await event(1);
    eq(await made(kinds, () => tick(1)), startsOff ? 0 : per, `${id}: nothing stored, the first one`);
    sw(id, false);
    await event(2);
    eq(await made(kinds, () => tick(2)), 0, `${id}: switched off`);
    sw(id, true);
    eq(await made(kinds, () => tick(2)), 0, `${id}: switched on again, nothing held back from before`);
    await event(3);
    eq(await made(kinds, () => tick(3)), per, `${id}: on, the next one`);
  }

  // ---- the switch itself ----
  const off = auto.SWITCHES.filter((s) => !auto.allowed(db, s.id)).map((s) => s.id).join(",");
  eq(off, "task_reminder,recurring_due,clock_missed", "what starts Off");
  for (const s of auto.SWITCHES) ok(["0", "1"].includes(settings.DEFAULTS["messages." + s.id]), `${s.id} has a default`);
  let status = 0;
  try { auto.setSwitch(db, ADMIN, "roundup", { on: false }); } catch (e) { status = e.status; }
  eq(status, 403, "an admin who isn't the owner");
  ok(auto.allowed(db, "roundup"), "and nothing changed");

  // ---- 7:00 on weekdays: tasks, and orders with no date or late ----
  const tasks = lib("tasks");
  const days = { 1: "2035-04-02", 2: "2035-04-03", 3: "2035-04-04" };
  const job = ins("jobs", { name: "Check Job", stage: "design_ordering", source: "board_quick_add", value_cents: 1000000, client_email: "client@example.test", project_owner_id: owner });
  ins("tasks", { title: "Check task", assignee_id: owner, created_by: owner, due_date: "2035-04-01" });
  ins("orders", { job_id: job, supplier: "Check Supplier", description: "Boards", status: "ordered", ordered_date: "2035-03-01", expected_date: "2035-03-20", created_by: owner });
  const readAll = () => db.prepare("UPDATE notifications SET read_at = 'x' WHERE read_at IS NULL").run();
  const morning = (n) => tasks.runReminder(db, { now: at(days[n], "07:30") });
  await bothWays("task_reminder", ["task.reminder"], () => {}, morning, { startsOff: true });
  settings.set(db, "tasks.reminder_last_run", null, null, { audit: false });
  await bothWays("orders_eta", ["orders.eta_nudge"], readAll, morning);
  sw("task_reminder", false);
  eq(await made(["task.reminder"], () => tasks.runReminder(db, { force: true, now: at(days[3], "08:00") })), 1, "asked for by a person, the task reminder goes with the switch Off");

  // ---- the accounts sweep: follow-up and expiries ----
  const sweep = lib("accountsweep");
  const due = { 1: "2035-04-02", 2: "2035-04-03", 3: "2035-04-04" };
  const sweepAt = (n) => sweep.run(db, { now: at(due[n], "07:30") });
  ins("invoices", { job_id: job, kind: "deposit", status: "issued", number: "CK-1", total_cents: 100000, issue_date: "2035-01-01", due_date: "2035-01-11", sent_date: "2035-01-01", part_no: 1 });
  await bothWays("invoice_followup", ["invoice.followup"], () => {}, sweepAt);
  const folder = ins("doc_folders", { name: "Check folder", created_by: owner });
  const person = ins("pay_people", { name: "Check Person" });
  const EXPIRY = ["vehicle.expiry", "document.expiry", "employee.qual_expiry"];
  for (const k of Object.keys(due)) due[k] = addDays(due[k], 7);
  await bothWays("expiries", EXPIRY, (n) => {
    const expiry = addDays(due[n], 20);
    ins("vehicles", { name: "Ute " + n, rego_expiry: expiry, created_at: "x", updated_at: "x" });
    const file = ins("files", { stored_name: "f" + n, original_name: "f.pdf", mime: "application/pdf", size: 1, sha256: "x" });
    ins("admin_documents", { folder_id: folder, title: "Doc " + n, file_id: file, expiry, uploaded_by: owner });
    ins("employee_quals", { person_id: person, name: "Ticket " + n, expiry });
  }, sweepAt, { per: 3 });
  // The same document check at start-up (and at 7:00 every day).
  sw("expiries", false);
  ins("admin_documents", { folder_id: folder, title: "Boot doc", file_id: 1, expiry: addDays(sydneyToday(), 5), uploaded_by: owner });
  eq(await made(EXPIRY, () => sweep.start(db)), 0, "expiries: switched off at start-up");
  sw("expiries", true);
  eq(lib("documents").bellExpiries(db), 0, "expiries: and not told late");

  // ---- the end-of-shift reminder ----
  const shift = lib("shift");
  const shiftDays = { 1: ["2035-04-02", "mon"], 2: ["2035-04-03", "tue"], 3: ["2035-04-04", "wed"] };
  const row = ins("week_rows", { job_id: job, week_start: "2035-04-02", panel: "installing" });
  await bothWays("shift_reminder", ["shift.reminder"], (n) => ins("assignments", { week_row_id: row, day: shiftDays[n][1], worker_id: worker }),
    (n) => shift.runReminder(db, { now: at(shiftDays[n][0], "16:30") }));
  settings.set(db, "shift.reminder_time", "", null, { audit: false });
  sw("shift_reminder", false);
  status = 0;
  try { sw("shift_reminder", true); } catch (e) { status = e.status; }
  eq(status, 409, "the shift reminder isn't switched on without a time");
  settings.set(db, "shift.reminder_time", "16:00", null, { audit: false });

  // ---- the Friday round-up ----
  const roundup = lib("roundup");
  const fridays = { 1: "2035-04-06", 2: "2035-04-13", 3: "2035-04-20" };
  const friday = (n) => {
    const now = at(fridays[n], "12:30");
    const f = roundup.shouldRun(now, settings.get(db, "roundup.last_run"));
    if (f) roundup.run(db, { now, friday: f });
  };
  await bothWays("roundup", ["invoice.roundup"], () => {}, friday);
  sw("roundup", false);
  eq(await made(["invoice.roundup"], () => roundup.run(db, { force: true })), 1, "Run round-up now works with the switch Off");

  // ---- the pay run review ----
  const ping = lib("payrunping");
  const lastFridays = [];
  for (let d = "2035-04-06"; lastFridays.length < 3; d = addDays(d, 7)) if (ping.due(db, at(d, "14:30"), null)) lastFridays.push(d);
  await bothWays("payrun_review", ["payrun.review"], () => {}, (n) => ping.run(db, { now: at(lastFridays[n - 1], "14:30") }));

  // ---- the Monday Ordering digest: an alert and a post in the Ordering channel ----
  const digest = lib("agents/digest");
  const mondays = { 1: "2035-04-09", 2: "2035-04-16", 3: "2035-04-23" };
  settings.set(db, "agents.enabled", "1", null, { audit: false });
  const posts = () => db.prepare("SELECT COUNT(*) AS n FROM messages WHERE via = 'ordering-helper'").get().n;
  await bothWays("digest", ["agent.digest"], () => {}, (n) => digest.runScheduled(db, at(mondays[n], "07:30")));
  eq(posts(), 2, "the digest's channel posts went only with its alerts");
  // Switched off while Claude is answering: looked at again before sending.
  const run = digest.runScheduled(db, at("2035-04-30", "07:30"));
  sw("digest", false);
  eq((await run).sent, false, "the digest switched off part way");
  eq((await digest.sendNow(db, OWNER, at("2035-04-30", "08:00"))).sent, true, "Send digest now works with the switch Off");
  settings.set(db, "agents.enabled", "0", null, { audit: false });

  // ---- recurring tasks, and maintenance coming due and overdue ----
  const recurring = lib("recurring");
  db.prepare("UPDATE recurring_tasks SET active = 0").run(); // the ones the migrations add
  const rule = (title, start, kind) => ins("recurring_tasks", {
    title, dept: "workshop", repeat: "annually", start_date: start, created_from: start, created_by: owner, updated_by: owner, kind: kind || null,
  });
  const rDays = { 1: "2035-05-07", 2: "2035-05-08", 3: "2035-05-09" };
  const tasksMade = () => db.prepare("SELECT COUNT(*) AS n FROM recurring_occurrences").get().n;
  let before = tasksMade();
  await bothWays("recurring_due", ["task.assigned"], (n) => rule("Check weekly " + n, rDays[n]), (n) => recurring.run(db, { today: rDays[n] }), { startsOff: true });
  eq(tasksMade() - before, 3, "a recurring task is made whether its alert is On or Off");
  sw("recurring_due", false);
  before = tasksMade();
  await bothWays("maintenance_due", ["task.assigned"], (n) => rule("Check press " + n, rDays[n], "maintenance"), (n) => recurring.run(db, { today: rDays[n] }));
  eq(tasksMade() - before, 3, "a maintenance task is made whether its alert is On or Off");
  // Three items came due a day apart; each is 7 days overdue a day apart too.
  await bothWays("maintenance_overdue", ["maintenance.overdue"], () => {}, (n) => recurring.run(db, { today: addDays(rDays[n], 7) }));
  eq(await made(["maintenance.overdue"], () => recurring.run(db, { today: addDays(rDays[2], 14) })), 2, "still overdue a week after the Off week, it alerts again");

  // ---- Joinr's pull, and a Won job with no project manager ----
  const sync = lib("joinr-sync");
  const steps = lib("projectsteps");
  const quote = (over) => {
    const id = crypto.randomUUID();
    return sync.validateItem({
      cursor: "1", event: "won", quoteId: id, rootQuoteId: id, revision: 0, quoteNumber: "CK-" + id.slice(0, 6), status: "won", standing: "active", deletedAt: null,
      wonAt: "2026-12-01T01:00:00.000Z", updatedAt: "2026-12-01T01:00:00.000Z", clientName: "Check Client", clientPhone: null, clientEmail: null, siteAddress: "1 Made Up Rd", label: null,
      reference: null, quoteDate: null, valueIncGstCents: 1100000, estimatedHours: null, spec: { sheetCount: null, twoPac: null, benchtop: null, jobType: null },
      raw: { doorsPanels: [], benchtops: [], jobTypes: [] }, url: `http://127.0.0.1/org/x/quotes/${id}`, ...over,
    });
  };
  let last = null;
  const pull = () => sync.applyItem(db, (last = quote()));
  const NO_PM = ["job.unassigned", "project.owner_needed"];
  // Each won quote: the team's alert, the deposit's, "no project manager" to project staff, and the sweep's to admins.
  for (const [id, kinds, per] of [["joinr_new", ["joinr.job"], 1], ["joinr_invoice", ["invoice.due", "invoice.waiting"], 1], ["job_no_pm", NO_PM, 2]]) {
    const pullAndSweep = () => { pull(); steps.ownerSweep(db); };
    await bothWays(id, kinds, () => {}, (n) => { if (tick[id] !== n) { tick[id] = n; pullAndSweep(); } else steps.ownerSweep(db); }, { per });
  }
  // A job passed over while Off alerts as usual if it loses a project manager later.
  const told = db.prepare("SELECT 1 FROM notifications WHERE kind = 'project.owner_needed' AND entity_id = ?");
  const passed = JSON.parse(settings.get(db, "messages.job_no_pm_passed")).filter((id) => !told.get(String(id)));
  ok(passed.length >= 1, "the jobs passed over are noted");
  db.prepare("UPDATE jobs SET project_owner_id = ? WHERE id = ?").run(owner, passed[0]);
  steps.ownerSweep(db);
  db.prepare("UPDATE jobs SET project_owner_id = NULL WHERE id = ?").run(passed[0]);
  eq(await made(NO_PM, () => steps.ownerSweep(db)), 1, "a passed-over job that loses its project manager");
  const jobsBefore = db.prepare("SELECT COUNT(*) AS n FROM jobs").get().n;
  sw("joinr_new", false);
  pull();
  eq(db.prepare("SELECT COUNT(*) AS n FROM jobs").get().n - jobsBefore, 1, "the job is made whether the alert is On or Off");
  // A change to a quote already on a job, which also puts the job out of step.
  await bothWays("joinr_changed", ["joinr.changed", "joinr.out_of_step"], () => {}, (n) => {
    if (tick.changed === n) return;
    tick.changed = n;
    sync.applyItem(db, (last = quote()));
    sync.applyItem(db, { ...last, status: "cancelled", event: "unwon", standing: "superseded" });
  }, { per: 2 });

  // ---- client reminders: only the staff alert has a switch, and only Ready for approval makes one ----
  const rem = lib("invoicereminders");
  eq(settings.get(db, "invoices.reminders_mode"), "off", "no switch touched the client reminder mode");
  eq(auto.list(db, OWNER.user).clientReminders.mode, "off", "and the list shows it");
  rem.setSettings(db, OWNER, { mode: "approval" }, { today: "2035-05-01" });
  db.prepare("UPDATE invoices SET status = 'void'").run();
  await bothWays("reminders_ready", ["invoice.reminders_ready"], (n) => ins("invoices", {
    job_id: ins("jobs", { name: "Reminder job " + n, stage: "complete", source: "board_quick_add", value_cents: 100000, client_email: "client@example.test", project_owner_id: owner }),
    kind: "final", status: "issued", number: "CK-R" + n, total_cents: 100000, issue_date: "2035-05-01", due_date: "2035-05-11", sent_date: "2035-05-01",
  }), () => rem.prepare(db, { today: "2035-05-21" }));
  eq(settings.get(db, "invoices.reminders_mode"), "approval", "the staff alert's switch leaves the mode alone");
  rem.setSettings(db, OWNER, { mode: "off" });

  // ---- bounced emails (a made-up Resend says bounced) ----
  const mail = lib("invoiceemail");
  const sent = (n) => ins("invoice_emails", { invoice_id: 1, to_addrs: "client@example.test", subject: "s", body: "b", resend_id: "re_" + n, status: "sent" });
  await bothWays("email_problem", ["invoice.email_bounced"], sent, () => mail.pollInFlight(db));
  eq(db.prepare("SELECT COUNT(*) AS n FROM invoice_emails WHERE status = 'bounced'").get().n, 3, "every bounce is still recorded on its invoice");

  // ---- the helpers' cap: once a month ----
  const meter = lib("agents/meter");
  const spend = () => meter.record(db, { dept: "ordering", purpose: "chat", model: "claude-sonnet-5-5", usage: { input_tokens: 1e8 } });
  const newMonth = () => settings.set(db, "agents.cap80_month", null, null, { audit: false });
  await bothWays("helpers_cap", ["agent.cap80"], newMonth, spend);

  // ---- the workshop clock's Not clocked out (0.2.62): weekdays 9:00, ships Off ----
  const clock = lib("clock");
  const cDays = { 1: "2035-06-05", 2: "2035-06-06", 3: "2035-06-07" };
  await bothWays("clock_missed", ["clock.missed"],
    (n) => ins("clock_punches", { person_id: person, date: addDays(cDays[n], -1), in_at: "x", in_min: 420 }),
    (n) => clock.missedRun(db, { now: at(cDays[n], "09:30") }), { startsOff: true });

  // ---- all of them, and nothing to a client ----
  eq(auto.SWITCHES.filter((s) => !tested.has(s.id)).map((s) => s.id).join(","), "", "switches not tested here");
  eq(emailsAsked, 0, "emails sent to a client");
  ok(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action IN ('auto_message.on', 'auto_message.off')").get().n >= auto.SWITCHES.length * 2, "every change is audited");
  console.log(`automessages-check: ok (${asserted} checks)`);
  server.close();
  process.exit(0);
}
const tick = {};
process.on("exit", () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* Windows may still hold the database */ } });
main();
