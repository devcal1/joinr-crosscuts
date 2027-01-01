// Job merge check (0.2.33, docs/plans/job-merge-plan.md). Run by ci/smoke-jobmerge.sh inside the
// image (cwd /app), or by hand from crosscuts/app:
//   node -r ../../tools/dev-sqlite-shim.js ../../ci/jobmerge-check.js
//
// It works on a throwaway database in a temp folder, never the live one:
//  1. Every table with a job_id column is listed in lib/jobmerge.js HANDLED. A new table with a job
//     reference that the merge does not know fails here, so it cannot be forgotten.
//  2. A job is seeded with a row in every handled table (and the polymorphic references), merged into
//     another job, and every row is found on the kept job, the duplicate gone.
//  3. The clash rules: one-per-job rows keep the kept job's; valuable ones refuse the merge.
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jobmerge-check-"));
process.env.DB_DIR = path.join(tmp, "db");
process.env.UPLOADS_DIR = path.join(tmp, "uploads");
process.env.CONFIG_DIR = path.join(tmp, "config");
const APP = process.cwd();
const db = require(path.join(APP, "db"));
const jobmerge = require(path.join(APP, "lib", "jobmerge"));

let asserted = 0;
function fail(msg) {
  console.error("jobmerge-check FAIL: " + msg);
  process.exit(1);
}
function ok(cond, msg) {
  if (!cond) fail(msg);
  asserted++;
}
const one = (sql, ...a) => db.prepare(sql).get(...a);
const all = (sql, ...a) => db.prepare(sql).all(...a);
const count = (sql, ...a) => one(sql, ...a).n;
const REQ = { user: { id: 1, displayName: "Check", perms: new Set() }, ip: null };

// ---- 1. every table with a job reference is handled ----
const withJobId = all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
  .map((t) => t.name)
  .filter((t) => all(`PRAGMA table_info(${t})`).some((c) => c.name === "job_id"));
for (const t of withJobId) ok(jobmerge.HANDLED_TABLES.has(t), `table ${t} has a job_id column but lib/jobmerge.js HANDLED does not list it`);
for (const t of jobmerge.HANDLED_TABLES) ok(withJobId.includes(t), `lib/jobmerge.js HANDLED lists ${t}, which has no job_id column`);
// Any other column that is a foreign key to jobs (under another name) must be handled too.
for (const t of all("SELECT name FROM sqlite_master WHERE type = 'table'")) {
  for (const fk of all(`PRAGMA foreign_key_list(${t.name})`)) {
    if (fk.table === "jobs") ok(fk.from === "job_id", `table ${t.name} points at jobs through ${fk.from}, which the merge does not handle`);
  }
}

// ---- helpers to build jobs and seed rows ----
db.pragma("foreign_keys = ON");
let seq = 100;
function job(name, extra) {
  const cols = { name, source: "board_quick_add", stage: "won", ...(extra || {}) };
  const keys = Object.keys(cols);
  const info = db.prepare(`INSERT INTO jobs (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`).run(...keys.map((k) => cols[k]));
  return Number(info.lastInsertRowid);
}

// A first literal in the column's definition (a CHECK ... IN ('a','b') list), else null.
function inLiteral(sql, col) {
  const m = new RegExp(`(?:^|[\\s,(])${col}\\s+[A-Z]+[^\\n]*`, "i").exec(sql);
  if (!m) return null;
  const lit = /IN\s*\(\s*('([^']*)'|(\d+))/i.exec(m[0]);
  if (!lit) return null;
  return lit[2] !== undefined ? lit[2] : Number(lit[3]);
}

// Inserts one row into `table` for the job, with dummy values for the required columns. Foreign keys
// other than job_id point at nothing real, so they are off while seeding. Returns the row's rowid.
function seed(table, jobId, fixed) {
  const cols = all(`PRAGMA table_info(${table})`);
  const sql = one("SELECT sql FROM sqlite_master WHERE name = ?", table).sql;
  const vals = {};
  for (const c of cols) {
    if (c.name === "job_id") {
      vals.job_id = jobId;
      continue;
    }
    if (fixed && c.name in fixed) {
      vals[c.name] = fixed[c.name];
      continue;
    }
    if (c.pk === 1 && /INT/i.test(c.type) && cols.filter((x) => x.pk).length === 1) {
      const lit = /CHECK\s*\(\s*id\s*>=\s*(\d+)/i.exec(sql);
      if (lit) vals.id = Number(lit[1]) + seq++;
      continue; // an ordinary integer key is assigned by SQLite
    }
    if (!c.notnull || c.dflt_value != null) continue;
    const lit = inLiteral(sql, c.name);
    if (lit != null) vals[c.name] = lit;
    else if (/INT|REAL|NUM/i.test(c.type)) vals[c.name] = seq++;
    else if (/date|day$|week_start/i.test(c.name)) vals[c.name] = "2026-02-02";
    else if (/_at$/i.test(c.name)) vals[c.name] = "2026-02-02T00:00:00.000Z";
    else vals[c.name] = "x" + seq++;
  }
  const keys = Object.keys(vals);
  db.pragma("foreign_keys = OFF");
  try {
    const info = db.prepare(`INSERT INTO ${table} (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`).run(...keys.map((k) => vals[k]));
    return Number(info.lastInsertRowid);
  } catch (e) {
    fail(`could not seed ${table}: ${e.message}`);
  } finally {
    db.pragma("foreign_keys = ON");
  }
}

// Key columns both jobs share in the one-per-job tables, so the merge meets a clash.
const SHARED = {
  production_stages: { week_start: "2026-02-02" },
  production_days: { date: "2026-02-03" },
  job_steps: { step: "drawn" },
  job_people: { user_id: 1 },
  paint_order_jobs: { paint_order_id: 77 },
  job_materials: { joinr_key: "same-key", source: "joinr" },
  backlog: {},
};
// Columns whose own CHECK needs a particular combination.
const SPECIAL = { planner_events: { all_day: 1 }, project_order_lists: { revision: "A" } };
const paintOrderJobsUniqueOrder = () => seq++; // paint_order_jobs.order_id is UNIQUE

// ---- 2. a merge moves every table ----
const DUP = job("echuca st check");
const KEEP = job("THC 10 Echuca St check", { client_name: null, stage: "ready_to_cut" });
const seeded = {};
for (const t of jobmerge.HANDLED.move.concat(jobmerge.HANDLED.refuse)) {
  if (t === "invoices") continue; // below, with the live-invoice rule
  seeded[t] = [seed(t, DUP, SPECIAL[t])];
}
seeded.invoices = [seed("invoices", DUP, { kind: "deposit", status: "pending" })];
for (const t of jobmerge.HANDLED.keepKept) {
  if (t === "job_not_duplicate") continue;
  const fixed = SHARED[t] || {};
  seeded[t] = [seed(t, DUP, t === "paint_order_jobs" ? { ...fixed, order_id: paintOrderJobsUniqueOrder() } : fixed)];
  // The kept job already has its own row with the same key.
  seed(t, KEEP, t === "paint_order_jobs" ? { ...fixed, order_id: paintOrderJobsUniqueOrder() } : fixed);
}
// A material the duplicate holds under the shared key, reserved against stock: the reservation follows.
const dupMat = seeded.job_materials[0];
const keepMat = one("SELECT id FROM job_materials WHERE job_id = ?", KEEP).id;
db.prepare("UPDATE stock_reservations SET material_id = ? WHERE id = ?").run(dupMat, seeded.stock_reservations[0]);
// A dismissal for the duplicate and one that names it.
db.prepare("INSERT INTO job_not_duplicate (job_id, other_kind, other_id, created_at) VALUES (?, 'quote', 'q-1', '2026-02-02T00:00:00Z')").run(DUP);
db.prepare("INSERT INTO job_not_duplicate (job_id, other_kind, other_id, created_at) VALUES (?, 'job', ?, '2026-02-02T00:00:00Z')").run(KEEP, String(DUP));
// Polymorphic references and JSON.
db.pragma("foreign_keys = OFF");
db.prepare("INSERT INTO comments (entity_type, entity_id, author_id, body) VALUES ('job', ?, 1, 'c')").run(DUP);
db.prepare("INSERT INTO follows (user_id, entity_type, entity_id) VALUES (1, 'job', ?)").run(DUP);
db.prepare("INSERT INTO follows (user_id, entity_type, entity_id) VALUES (1, 'job', ?)").run(KEEP); // a clash: the kept follow stays
db.prepare("INSERT INTO follows (user_id, entity_type, entity_id) VALUES (2, 'job', ?)").run(DUP);
db.prepare("INSERT INTO notifications (user_id, kind, title, link, entity_type, entity_id) VALUES (1, 'k', 't', ?, 'job', ?)").run(`/job.html?id=${DUP}`, String(DUP));
db.prepare("INSERT INTO notifications (user_id, kind, title, link) VALUES (1, 'k', 't2', ?)").run(`/job.html?id=${DUP}#tab-notes`);
db.prepare("INSERT INTO notifications (user_id, kind, title, link) VALUES (1, 'k', 'other job', ?)").run(`/job.html?id=${DUP}9`);
db.prepare("INSERT INTO shift_reports (user_id, date, note, job_ids, job_states, sent_at) VALUES (1, '2026-02-02', '', ?, ?, '2026-02-02T00:00:00Z')").run(JSON.stringify([5, DUP, KEEP]), JSON.stringify({ [DUP]: "ready" }));
db.pragma("foreign_keys = ON");
// The audit log keeps old entries as they are.
db.prepare("INSERT INTO audit_log (action, entity_type, entity_id) VALUES ('job.update', 'job', ?)").run(String(DUP));
// The board: the same week and panel on both jobs, with an overlapping worker and flag.
const wrDup = Number(db.prepare("INSERT INTO week_rows (job_id, week_start, panel) VALUES (?, '2026-03-02', 'installing')").run(DUP).lastInsertRowid);
const wrKeep = Number(db.prepare("INSERT INTO week_rows (job_id, week_start, panel) VALUES (?, '2026-03-02', 'installing')").run(KEEP).lastInsertRowid);
const wrOther = Number(db.prepare("INSERT INTO week_rows (job_id, week_start, panel) VALUES (?, '2026-03-09', 'manufacturing')").run(DUP).lastInsertRowid);
const asg = db.prepare("INSERT INTO assignments (week_row_id, day, worker_id) VALUES (?, ?, ?)");
asg.run(wrDup, "mon", 1); asg.run(wrDup, "tue", 2); asg.run(wrKeep, "mon", 1); asg.run(wrKeep, "wed", 3);
const flag = db.prepare("INSERT INTO day_flags (week_row_id, day) VALUES (?, ?)");
flag.run(wrDup, "mon"); flag.run(wrDup, "thu"); flag.run(wrKeep, "mon");
// Fillable fields on the duplicate.
db.prepare("UPDATE jobs SET client_name = 'Echuca Client', site_address = '10 Echuca St', value_cents = 500000, quote_number = 'JRQ-CHK-1', external_ref = 'root-chk-1', notes = 'dup note' WHERE id = ?").run(DUP);
db.prepare("UPDATE jobs SET notes = 'keep note' WHERE id = ?").run(KEEP);

// A preview changes nothing and lists no clash here.
const before = count("SELECT COUNT(*) AS n FROM jobs");
const pv = jobmerge.preview(db, DUP, KEEP);
ok(pv.ok && pv.clashes.length === 0, "the preview should be clear: " + JSON.stringify(pv.clashes));
ok(pv.counts.boardWeeks === 2 && pv.counts.photos === 1, "preview counts: " + JSON.stringify(pv.counts));
ok(count("SELECT COUNT(*) AS n FROM jobs") === before, "a preview wrote something");

// Self, missing and archived targets.
for (const [d, k, status] of [[DUP, DUP, 400], [DUP, 99999, 404], [99999, KEEP, 404]]) {
  try {
    jobmerge.merge(db, REQ, d, k);
    fail(`merge ${d} into ${k} should be refused`);
  } catch (e) {
    ok(e.status === status, `merge ${d} into ${k}: wanted ${status}, got ${e.status} ${e.message}`);
  }
}

const done = jobmerge.merge(db, REQ, DUP, KEEP);
ok(done.kept === KEEP && done.mergedFrom === DUP, "merge result");
ok(!one("SELECT 1 AS x FROM jobs WHERE id = ?", DUP), "the duplicate job row should be gone");
for (const t of withJobId) ok(count(`SELECT COUNT(*) AS n FROM ${t} WHERE job_id = ?`, DUP) === 0, `${t} still has rows for the duplicate`);
for (const t of jobmerge.HANDLED.move.concat(jobmerge.HANDLED.refuse)) {
  ok(count(`SELECT COUNT(*) AS n FROM ${t} WHERE job_id = ?`, KEEP) >= 1, `${t}: the duplicate's row did not move to the kept job`);
}
for (const t of jobmerge.HANDLED.keepKept.filter((x) => x !== "job_not_duplicate" && x !== "backlog")) {
  ok(count(`SELECT COUNT(*) AS n FROM ${t} WHERE job_id = ?`, KEEP) === 1, `${t}: the kept job should hold exactly its own row`);
}
ok(count("SELECT COUNT(*) AS n FROM backlog WHERE job_id = ?", KEEP) === 1, "backlog: one place for the kept job");
// Same-key material: the reservation now points at the kept job's line.
ok(one("SELECT material_id FROM stock_reservations WHERE id = ?", seeded.stock_reservations[0]).material_id === keepMat, "the stock reservation follows to the kept material line");
// Board: one row for 2026-03-02 holding the union of people and flags, the other week moved.
ok(count("SELECT COUNT(*) AS n FROM week_rows WHERE job_id = ?", KEEP) === 2, "kept job has two board rows");
ok(!one("SELECT 1 AS x FROM week_rows WHERE id = ?", wrDup), "the duplicate's same-week row is gone");
ok(one("SELECT job_id FROM week_rows WHERE id = ?", wrOther).job_id === KEEP, "the other week's row moved");
const people = all("SELECT day, worker_id FROM assignments WHERE week_row_id = ? ORDER BY day, worker_id", wrKeep).map((a) => `${a.day}${a.worker_id}`).join(",");
ok(people === "mon1,tue2,wed3", "assignments combined without doubles: " + people);
const flags = all("SELECT day FROM day_flags WHERE week_row_id = ? ORDER BY day", wrKeep).map((f) => f.day).join(",");
ok(flags === "mon,thu", "day flags combined without doubles: " + flags);
ok(count("SELECT COUNT(*) AS n FROM assignments WHERE week_row_id = ?", wrDup) === 0, "no assignment left on the removed row");
// The job now has weeks on the board.
ok(one("SELECT stage FROM jobs WHERE id = ?", KEEP).stage === "on_board" || one("SELECT stage FROM jobs WHERE id = ?", KEEP).stage === "ready_to_cut", "stage after merge");
// Fields: empty ones filled, the kept ones stay, the link moved, notes appended.
const k = one("SELECT * FROM jobs WHERE id = ?", KEEP);
ok(k.client_name === "Echuca Client" && k.site_address === "10 Echuca St" && k.value_cents === 500000, "empty fields filled from the duplicate");
ok(k.quote_number === "JRQ-CHK-1" && k.external_ref === "root-chk-1", "quote number and Joinr link moved to the kept job");
ok(k.name === "THC 10 Echuca St check", "the kept job's name stays");
ok(k.notes.startsWith("keep note") && k.notes.includes("dup note"), "notes appended: " + k.notes);
// Polymorphic.
ok(count("SELECT COUNT(*) AS n FROM comments WHERE entity_type = 'job' AND entity_id = ?", KEEP) === 1, "comment moved");
ok(count("SELECT COUNT(*) AS n FROM follows WHERE entity_type = 'job' AND entity_id = ?", DUP) === 0, "no follow left on the duplicate");
ok(count("SELECT COUNT(*) AS n FROM follows WHERE entity_type = 'job' AND entity_id = ?", KEEP) === 2, "follows: the clash dropped, the other moved");
ok(one("SELECT entity_id, link FROM notifications WHERE title = 't'").entity_id === String(KEEP), "notification entity moved");
ok(one("SELECT link FROM notifications WHERE title = 't'").link === `/job.html?id=${KEEP}`, "notification link moved");
ok(one("SELECT link FROM notifications WHERE title = 't2'").link === `/job.html?id=${KEEP}#tab-notes`, "notification link keeps its tab");
ok(one("SELECT link FROM notifications WHERE title = 'other job'").link === `/job.html?id=${DUP}9`, "a link to another job (same digits) is untouched");
ok(one("SELECT job_ids FROM shift_reports").job_ids === JSON.stringify([5, KEEP]), "shift report job list: " + one("SELECT job_ids FROM shift_reports").job_ids);
ok(one("SELECT job_states FROM shift_reports").job_states === JSON.stringify({ [KEEP]: "ready" }), "how the job was left moves with it");
ok(count("SELECT COUNT(*) AS n FROM job_not_duplicate") === 0, "dismissals naming the duplicate are gone");
// Audit: old entries untouched, a merge entry and a delete entry added.
ok(count("SELECT COUNT(*) AS n FROM audit_log WHERE entity_type = 'job' AND entity_id = ? AND action = 'job.update'", String(DUP)) === 1, "the duplicate's old audit entry stays");
const m = one("SELECT * FROM audit_log WHERE action = 'job.merge'");
ok(m && m.after_json.includes(`merged job #${DUP} 'echuca st check' into #${KEEP} 'THC 10 Echuca St check'`), "merge audit entry: " + (m && m.after_json));
ok(m.after_json.includes('"counts"'), "merge audit entry carries the counts");
ok(count("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'job.delete'") === 1, "delete audit entry");

// ---- 3. clash rules ----
function refused(dup, keep, why, fragment) {
  const jobsBefore = count("SELECT COUNT(*) AS n FROM jobs");
  try {
    jobmerge.merge(db, REQ, dup, keep);
  } catch (e) {
    ok(e.status === 409, `${why}: wanted 409, got ${e.status} ${e.message}`);
    ok(e.message.includes(fragment), `${why}: message "${e.message}" should mention "${fragment}"`);
    ok(count("SELECT COUNT(*) AS n FROM jobs") === jobsBefore && !!one("SELECT 1 AS x FROM jobs WHERE id = ?", dup), `${why}: the refused merge changed something`);
    return;
  }
  fail(`${why}: the merge should have been refused`);
}
for (const [t, fragment] of [["benchtop_plans", "benchtop plan"], ["job_cuts", "cut"], ["bonuses", "bonus"]]) {
  const d = job(`dup ${t}`);
  const kp = job(`keep ${t}`);
  seed(t, d);
  seed(t, kp);
  refused(d, kp, `both have ${t}`, fragment);
}
{
  const d = job("dup invoice");
  const kp = job("keep invoice");
  seed("invoices", d, { kind: "final", status: "issued", number: "CHK-F1" });
  seed("invoices", kp, { kind: "final", status: "issued", number: "CHK-F2" });
  refused(d, kp, "both have a worked-on live final invoice", "final invoice");
  // Placeholders (raised by the system, never worked on) never block: both pending, one pending, ...
  const d1 = job("dup placeholder");
  const k1 = job("keep placeholder");
  seed("invoices", d1, { kind: "deposit", status: "pending" });
  seed("invoices", k1, { kind: "deposit", status: "due" });
  jobmerge.merge(db, REQ, d1, k1);
  ok(count("SELECT COUNT(*) AS n FROM invoices WHERE job_id = ?", k1) === 1, "two placeholder invoices of one kind leave one");
  const d3 = job("dup worked");
  const k3 = job("keep placeholder 2");
  seed("invoices", d3, { kind: "deposit", status: "issued", number: "CHK-D3" });
  seed("invoices", k3, { kind: "deposit", status: "due" });
  jobmerge.merge(db, REQ, d3, k3);
  ok(one("SELECT status, number FROM invoices WHERE job_id = ?", k3).number === "CHK-D3", "the worked-on invoice replaces the kept job's placeholder");
  const d4 = job("dup placeholder 3");
  const k4 = job("keep worked");
  seed("invoices", d4, { kind: "deposit", status: "due" });
  seed("invoices", k4, { kind: "deposit", status: "paid", number: "CHK-K4" });
  jobmerge.merge(db, REQ, d4, k4);
  ok(count("SELECT COUNT(*) AS n FROM invoices WHERE job_id = ?", k4) === 1 && one("SELECT number FROM invoices WHERE job_id = ?", k4).number === "CHK-K4", "the kept job's worked-on invoice stays");
  // A void one does not clash, and an extra never does.
  const d2 = job("dup invoice 2");
  const k2 = job("keep invoice 2");
  seed("invoices", d2, { kind: "final", status: "void" });
  seed("invoices", k2, { kind: "final", status: "due" });
  seed("invoices", d2, { kind: "extra", status: "due" });
  seed("invoices", k2, { kind: "extra", status: "due" });
  jobmerge.merge(db, REQ, d2, k2);
  ok(count("SELECT COUNT(*) AS n FROM invoices WHERE job_id = ?", k2) === 4, "void and extra invoices move across");
}
{
  const d = job("dup list");
  const kp = job("keep list");
  seed("project_order_lists", d, { revision: "A" });
  seed("project_order_lists", kp, { revision: "A" });
  refused(d, kp, "same order list revision", "revision A");
  const d2 = job("dup list 2");
  const k2 = job("keep list 2");
  seed("project_order_lists", d2, { revision: "A" });
  seed("project_order_lists", k2, { revision: "B" });
  jobmerge.merge(db, REQ, d2, k2);
  ok(count("SELECT COUNT(*) AS n FROM project_order_lists WHERE job_id = ?", k2) === 2, "different revisions move across");
}
{
  const d = job("dup linked", { external_ref: "root-a", quote_number: "JRQ-A" });
  const kp = job("keep linked", { external_ref: "root-b", quote_number: "JRQ-B" });
  refused(d, kp, "both linked to Joinr quotes", "Both jobs are linked");
  const d2 = job("dup nums", { quote_number: "JRQ-C" });
  const k2 = job("keep nums", { quote_number: "JRQ-D" });
  refused(d2, k2, "different quote numbers", "different quote numbers");
  const d3 = job("dup numsame", { quote_number: "jrq-e" });
  const k3 = job("keep numsame", { quote_number: "JRQ-E", job_number: "KEEP-E" });
  jobmerge.merge(db, REQ, d3, k3);
  ok(true, "the same quote number (any case) merges");
}
{
  const d = job("dup to archived");
  const kp = job("keep archived", { archived: 1 });
  refused(d, kp, "an archived target", "live job");
}

console.log(`jobmerge-check: ok (${asserted} assertions)`);
try { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* a temp folder left behind is harmless */ }
