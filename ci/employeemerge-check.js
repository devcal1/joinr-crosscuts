// Employee merge check (0.2.34, docs/plans/employee-merge-plan.md). Run by ci/smoke-employee-merge.sh
// inside the image (cwd /app), or by hand from crosscuts/app:
//   node -r ../../tools/dev-sqlite-shim.js ../../ci/employeemerge-check.js
//
// It works on a throwaway database in a temp folder, never the live one:
//  1. Every foreign key to pay_people or workers is listed in lib/employeemerge.js HANDLED. A new table
//     pointing at a person or a board worker that the merge does not know fails here.
//  2. The three board cases (both on the board, only the duplicate, neither), the details fill and
//     the masked log entry, the dropped clashes, and the two refusals.
//  3. The look-alike rule, Possible duplicates and Not the same person; archive and restore.
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "employeemerge-check-"));
process.env.DB_DIR = path.join(tmp, "db");
process.env.UPLOADS_DIR = path.join(tmp, "uploads");
process.env.CONFIG_DIR = path.join(tmp, "config");
const APP = process.cwd();
const db = require(path.join(APP, "db"));
const em = require(path.join(APP, "lib", "employeemerge"));
const employees = require(path.join(APP, "lib", "employees"));

let asserted = 0;
function fail(msg) {
  console.error("employeemerge-check FAIL: " + msg);
  process.exit(1);
}
function ok(cond, msg) {
  if (!cond) fail(msg);
  asserted++;
}
const one = (sql, ...a) => db.prepare(sql).get(...a);
const all = (sql, ...a) => db.prepare(sql).all(...a);
const count = (sql, ...a) => one(sql, ...a).n;
db.pragma("foreign_keys = ON");
db.prepare("INSERT INTO users (id, username, display_name, password_hash) VALUES (900001, 'emcheck', 'Check', 'x')").run();
const REQ = { user: { id: 900001, displayName: "Check", perms: new Set() }, ip: null };
function refused(fn, want, what) {
  try {
    fn();
  } catch (e) {
    ok(e.status === 409 && String(e.message).includes(want), `${what}: expected a 409 with '${want}', got ${e.status} ${e.message}`);
    return;
  }
  fail(`${what}: the merge went ahead`);
}

// ---- 1. every reference to a person or a board worker is handled ----
for (const t of all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")) {
  for (const fk of all(`PRAGMA foreign_key_list(${t.name})`)) {
    if (fk.table === "pay_people") ok((em.HANDLED.person[t.name] || []).includes(fk.from), `${t.name}.${fk.from} points at pay_people but lib/employeemerge.js HANDLED.person does not list it`);
    if (fk.table === "workers") ok((em.HANDLED.worker[t.name] || []).includes(fk.from), `${t.name}.${fk.from} points at workers but lib/employeemerge.js HANDLED.worker does not list it`);
  }
}

// ---- helpers ----
const add = (first, surname, onBoard) => employees.create(db, REQ, { firstName: first, surname, onBoard: !!onBoard });
let runDay = 0;
function payRun() {
  runDay += 14;
  const d = new Date(Date.UTC(2040, 0, 2 + runDay)).toISOString().slice(0, 10);
  return Number(db.prepare("INSERT INTO pay_runs (start_date, end_date, status) VALUES (?, ?, 'open')").run(d, d).lastInsertRowid);
}
function sheet(run, pid) {
  db.prepare("INSERT INTO pay_timesheets (pay_run_id, person_id, name) VALUES (?, ?, 'x')").run(run, pid);
}
function row(week) {
  const job = Number(db.prepare("INSERT INTO jobs (name) VALUES ('emcheck job')").run().lastInsertRowid);
  return Number(db.prepare("INSERT INTO week_rows (job_id, week_start, panel) VALUES (?, ?, 'manufacturing')").run(job, week).lastInsertRowid);
}
const qualType = one("SELECT id FROM employee_qual_types ORDER BY id LIMIT 1").id;

// ---- 2a. both on the board ----
{
  const dup = add("Michael", "Checkdup", true);
  const keep = add("Mike", "Checkkeep", true);
  db.prepare("UPDATE pay_people SET surname = NULL WHERE id = ?").run(dup.id);
  const r1 = row("2040-03-05");
  const r2 = row("2040-03-12");
  db.prepare("INSERT INTO assignments (week_row_id, day, worker_id) VALUES (?, 'mon', ?), (?, 'tue', ?), (?, 'mon', ?)").run(r1, dup.workerId, r2, dup.workerId, r1, keep.workerId);
  db.prepare("INSERT INTO leave (worker_id, date_from, date_to, kind) VALUES (?, '2040-04-01', '2040-04-02', 'leave')").run(dup.workerId);
  db.prepare("INSERT INTO leave_requests (worker_id, user_id, date_from, date_to, created_at) VALUES (?, ?, '2040-04-01', '2040-04-02', '2040-01-01')").run(dup.workerId, REQ.user.id);
  db.prepare("UPDATE users SET worker_id = ? WHERE id = ?").run(dup.workerId, REQ.user.id);
  const run = payRun();
  sheet(run, dup.id);
  db.prepare("INSERT INTO employee_details (person_id, mobile, tfn, role) VALUES (?, '0400 111 222', '000000123', 'Installer')").run(dup.id);
  db.prepare("INSERT INTO employee_details (person_id, mobile, role) VALUES (?, '0400 999 888', '')").run(keep.id);
  db.prepare("INSERT INTO employee_quals (person_id, type_id, number, expiry) VALUES (?, ?, 'D1', '2041-01-01')").run(dup.id, qualType);
  db.prepare("INSERT INTO employee_quals (person_id, type_id, number) VALUES (?, ?, 'K1')").run(keep.id, qualType);
  db.prepare("INSERT INTO employee_quals (person_id, name, number) VALUES (?, 'Extra check', 'E1')").run(dup.id);
  db.prepare("INSERT INTO employee_log (person_id, date, kind, body) VALUES (?, '2040-01-01', 'note', 'old note')").run(dup.id);
  db.prepare("INSERT INTO employee_bank_accounts (person_id, slot, bsb, account_number) VALUES (?, 0, '063000', '12345678')").run(dup.id);
  db.prepare("INSERT INTO employee_bank_accounts (person_id, slot, bsb, account_number) VALUES (?, 0, '062000', '87654321')").run(keep.id);
  db.prepare("INSERT INTO employee_bank_accounts (person_id, slot, bsb) VALUES (?, 1, '064000')").run(dup.id);
  db.prepare("INSERT INTO pay_day_notes (person_id, date, note) VALUES (?, '2040-01-03', 'dup day')").run(dup.id);

  const pv = em.preview(db, String(dup.id), String(keep.id));
  ok(pv.ok && pv.board === "both" && pv.counts.timesheets === 1 && pv.counts.boardDays === 2 && pv.counts.login === 1, "the preview counts: " + JSON.stringify(pv));
  em.merge(db, REQ, String(dup.id), String(keep.id), "2040-06-01");
  ok(count("SELECT COUNT(*) AS n FROM pay_timesheets WHERE person_id = ?", keep.id) === 1, "the timesheet moved");
  ok(count("SELECT COUNT(*) AS n FROM assignments WHERE worker_id = ?", keep.workerId) === 2, "the board days moved, the same day combined");
  ok(count("SELECT COUNT(*) AS n FROM assignments WHERE worker_id = ?", dup.workerId) === 0, "no board days left on the duplicate");
  ok(count("SELECT COUNT(*) AS n FROM leave WHERE worker_id = ?", keep.workerId) === 1, "the leave moved");
  ok(count("SELECT COUNT(*) AS n FROM leave_requests WHERE worker_id = ?", keep.workerId) === 1, "the leave request moved");
  ok(one("SELECT worker_id FROM users WHERE id = ?", REQ.user.id).worker_id === keep.workerId, "the login moved to the kept worker");
  ok(one("SELECT archived FROM workers WHERE id = ?", dup.workerId).archived === 1, "the duplicate worker is archived");
  const p = one("SELECT * FROM pay_people WHERE id = ?", dup.id);
  ok(p.archived === 1 && p.merged_into === keep.id && p.on_pay_run === 0, "the duplicate is archived and merged");
  const kd = one("SELECT * FROM employee_details WHERE person_id = ?", keep.id);
  ok(kd.mobile === "0400 999 888" && kd.role === "Installer" && kd.tfn === "000000123", "the kept values win and blanks are filled");
  ok(count("SELECT COUNT(*) AS n FROM employee_quals WHERE person_id = ? AND removed_at IS NULL", keep.id) === 2, "the extra qualification moved, the clashing one not");
  ok(one("SELECT number FROM employee_quals WHERE person_id = ? AND type_id = ? AND removed_at IS NULL", keep.id, qualType).number === "K1", "the kept qualification stays");
  ok(count("SELECT COUNT(*) AS n FROM employee_bank_accounts WHERE person_id = ?", keep.id) === 2, "the free bank slot moved");
  ok(one("SELECT bsb FROM employee_bank_accounts WHERE person_id = ? AND slot = 0", keep.id).bsb === "062000", "the kept main account stays");
  ok(count("SELECT COUNT(*) AS n FROM pay_day_notes WHERE person_id = ?", keep.id) === 1, "the day note moved");
  const logs = all("SELECT body FROM employee_log WHERE person_id = ? ORDER BY id", keep.id).map((r) => r.body);
  ok(logs.includes("old note"), "the admin log entries were copied");
  const entry = logs.find((b) => b.startsWith("Merged from"));
  ok(entry && entry.includes("(board)") && entry.includes("mobile 0400 111 222"), "the merge entry lists the differing mobile: " + entry);
  ok(entry && !entry.includes("063000") && !entry.includes("12345678") && entry.includes("•••• 000") && entry.includes("•••• 678"), "sensitive numbers are masked: " + entry);
  refused(() => em.merge(db, REQ, String(dup.id), String(keep.id)), "already merged", "merging a merged file again");
  refused(() => em.restore(db, REQ, String(dup.id)), "merged", "restoring a merged file");
  const list = employees.list(db, { filter: "archived" });
  ok(list.some((r) => r.id === dup.id && r.mergedInto && r.mergedInto.id === keep.id), "the Archived filter shows Merged into");
  ok(!employees.list(db, {}).some((r) => r.id === dup.id), "the merged file left the Current list");
  db.prepare("UPDATE users SET worker_id = NULL WHERE id = ?").run(REQ.user.id);
}

// ---- 2b. only the duplicate on the board ----
{
  const dup = add("Sam", "Checklink", true);
  const keep = add("Samuel", "Checklink", false);
  em.merge(db, REQ, String(dup.id), String(keep.id), "2040-06-01");
  const k = one("SELECT * FROM pay_people WHERE id = ?", keep.id);
  const d = one("SELECT * FROM pay_people WHERE id = ?", dup.id);
  ok(k.worker_id === dup.workerId && k.name === null && k.first_name === "Samuel", "the worker link moved to the kept file");
  ok(d.worker_id === null && d.name === "Sam" && d.merged_into === keep.id, "the duplicate keeps the board name as its own");
  ok(one("SELECT archived FROM workers WHERE id = ?", dup.workerId).archived === 0, "the board worker stays on the board");
}

// ---- 2b2. the pay run: on if either file was, never for an archived kept file ----
{
  const onRun = (id) => one("SELECT on_pay_run FROM pay_people WHERE id = ?", id).on_pay_run;
  const off = (id) => db.prepare("UPDATE pay_people SET on_pay_run = 0 WHERE id = ?").run(id);
  const entryOf = (id) => one("SELECT body FROM employee_log WHERE person_id = ? AND body LIKE 'Merged from%' ORDER BY id DESC LIMIT 1", id).body;
  const NOTE = "Put on the pay run, because the merged file was on it.";
  // [what, the duplicate, the kept file, on the pay run after, noted]
  const go = (what, dup, keep, want, noted) => {
    const pv = em.preview(db, String(dup.id), String(keep.id));
    ok(pv.joinsPayRun === noted, `${what}: the preview says ${pv.joinsPayRun}`);
    em.merge(db, REQ, String(dup.id), String(keep.id), "2040-06-01");
    ok(onRun(keep.id) === want, `${what}: on_pay_run is ${onRun(keep.id)}`);
    ok(entryOf(keep.id).includes(NOTE) === noted, `${what}: the log entry: ${entryOf(keep.id)}`);
    ok(onRun(dup.id) === 0, `${what}: the duplicate is off the pay run`);
  };
  let dup = add("Pia", "Checkpayone", false);
  let keep = add("Pi", "Checkpayone", false);
  off(keep.id);
  go("only the duplicate on", dup, keep, 1, true);
  dup = add("Pia", "Checkpaytwo", true);
  keep = add("Pi", "Checkpaytwo", false);
  off(keep.id);
  go("a board duplicate on", dup, keep, 1, true);
  dup = add("Pia", "Checkpaythree", false);
  keep = add("Pi", "Checkpaythree", false);
  off(dup.id);
  go("only the kept file on", dup, keep, 1, false);
  dup = add("Pia", "Checkpayfour", false);
  keep = add("Pi", "Checkpayfour", false);
  off(dup.id);
  off(keep.id);
  go("neither on", dup, keep, 0, false);
  dup = add("Pia", "Checkpayfive", false);
  keep = add("Pi", "Checkpayfive", false);
  off(keep.id);
  em.archive(db, REQ, String(keep.id));
  go("an archived kept file", dup, keep, 0, false);
  dup = add("Pia", "Checkpaysix", false);
  keep = add("Pi", "Checkpaysix", false);
  off(keep.id);
  em.archive(db, REQ, String(dup.id));
  go("an archived duplicate", dup, keep, 0, false);
  dup = add("Pia", "Checkpayseven", true);
  keep = add("Pi", "Checkpayseven", true);
  off(keep.id);
  db.prepare("UPDATE workers SET archived = 1 WHERE id = ?").run(keep.workerId);
  go("a kept board worker brought back", dup, keep, 1, true);
  ok(one("SELECT archived FROM workers WHERE id = ?", keep.workerId).archived === 0, "the kept worker is back on the board");
}

// ---- 2b3. a finish date is logged, never filled in; the clock PIN moves only when the kept file has none ----
{
  const go = (n, dupPin, keepPin, keepDetails) => {
    const dup = add("Rae", "Checkrehire" + n, false);
    const keep = add("Rachel", "Checkrehire" + n, false);
    db.prepare("INSERT INTO employee_details (person_id, role, finished) VALUES (?, 'Fitter', '2024-06-30')").run(dup.id);
    if (keepDetails) db.prepare("INSERT INTO employee_details (person_id, mobile) VALUES (?, '0400 000 333')").run(keep.id);
    db.prepare("UPDATE pay_people SET clock_pin_hash = ?, clock_pin_set_at = 'x' WHERE id = ?").run(dupPin, dup.id);
    db.prepare("UPDATE pay_people SET clock_pin_hash = ? WHERE id = ?").run(keepPin, keep.id);
    em.merge(db, REQ, String(dup.id), String(keep.id), "2040-06-01");
    const d = one("SELECT * FROM employee_details WHERE person_id = ?", keep.id);
    ok(d.finished === null && d.role === "Fitter", `rehire ${n}: the finish date is not filled in, the role is`);
    ok(employees.list(db, {}).some((r) => r.id === keep.id), `rehire ${n}: still on the Current list`);
    const log = one("SELECT body FROM employee_log WHERE person_id = ? ORDER BY id DESC LIMIT 1", keep.id).body;
    ok(log.includes("finish date (not moved) 2024-06-30"), `rehire ${n}: the log entry has it: ${log}`);
    return one("SELECT clock_pin_hash AS h FROM pay_people WHERE id = ?", keep.id).h;
  };
  ok(go("one", "dup-pin", null, true) === "dup-pin", "the duplicate's clock PIN moves");
  ok(go("two", "dup-pin", "own-pin", false) === "own-pin", "the kept file's own clock PIN stays");
}

// ---- 2c. the refusals ----
{
  const dup = add("Ann", "Checkclash", false);
  const keep = add("Anne", "Checkclash", false);
  const run = payRun();
  sheet(run, dup.id);
  sheet(run, keep.id);
  refused(() => em.merge(db, REQ, String(dup.id), String(keep.id)), "timesheet in the pay run", "both in one pay run");
  const a = add("Bo", "Checklogin", true);
  const b = add("Bob", "Checklogin", true);
  db.prepare("INSERT INTO users (id, username, display_name, password_hash, worker_id) VALUES (900002, 'em2', 'Bo Login', 'x', ?), (900003, 'em3', 'Bob Login', 'x', ?)").run(a.workerId, b.workerId);
  refused(() => em.merge(db, REQ, String(a.id), String(b.id)), "own login", "both on the board with logins");
  ok(one("SELECT merged_into FROM pay_people WHERE id = ?", a.id).merged_into === null, "a refused merge changes nothing");
}

// ---- 3. look-alike names, duplicates, archive ----
{
  const w = add("Zed", "Checklook", true);
  db.prepare("UPDATE pay_people SET surname = NULL WHERE id = ?").run(w.id);
  const m = em.lookalike(db, { firstName: "Zed", surname: "Smith" });
  ok(m.some((x) => x.id === w.id), "a first name matching a board worker with no surname");
  ok(em.lookalike(db, { firstName: "Zara", surname: "Checklook" }).length === 0, "no surname to compare, a different first name");
  const p1 = add("Quinn", "Checkpair", false);
  const p2 = add("Q.", "Checkpair", false);
  const pair = (d) => [d.a.id, d.b.id].sort().join(",") === [p1.id, p2.id].sort().join(",");
  ok(em.duplicates(db).some(pair), "the same surname and first initial is a possible duplicate");
  em.notDuplicate(db, REQ, String(p2.id), String(p1.id));
  ok(!em.duplicates(db).some(pair), "Not the same person hides the pair");
  em.archive(db, REQ, String(w.id));
  ok(one("SELECT archived FROM workers WHERE id = ?", w.workerId).archived === 1, "archive archives the board worker");
  ok(!em.lookalike(db, { firstName: "Zed", surname: "Smith" }).some((x) => x.id === w.id), "an archived person is not a look-alike");
  em.restore(db, REQ, String(w.id));
  ok(one("SELECT archived FROM workers WHERE id = ?", w.workerId).archived === 0 && one("SELECT archived FROM pay_people WHERE id = ?", w.id).archived === 0, "restore brings both back");
}

console.log(`employeemerge-check: ok (${asserted} assertions)`);
try { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* a temp folder left behind is harmless */ }
