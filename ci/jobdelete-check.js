// Job delete check (0.2.63, docs/plans/job-delete-plan.md). Run by ci/smoke-jobdelete.sh inside the
// image (cwd /app), or by hand from crosscuts/app:
//   node -r ../../tools/dev-sqlite-shim.js ../../ci/jobdelete-check.js
//
// It works on a throwaway database in a temp folder, never the live one:
//  1. Every table with a job_id column is classed in lib/jobdelete.js (ATTACHED blocks, AUTO goes with the
//     job), and no other column points at jobs. A new table with a job reference fails here.
//  2. A row in any ATTACHED table (and a comment, a shift report, a Joinr link) refuses the delete with 409,
//     and the job stays.
//  3. A job with only AUTO rows (plus follows and notifications) is deleted with them; an audit row keeps it.
//  4. Job numbers are not reused: deleting the newest job does not hand its id or J- number to the next.
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jobdelete-check-"));
process.env.DB_DIR = path.join(tmp, "db");
process.env.UPLOADS_DIR = path.join(tmp, "uploads");
process.env.CONFIG_DIR = path.join(tmp, "config");
const APP = process.cwd();
const db = require(path.join(APP, "db"));
const jobdelete = require(path.join(APP, "lib", "jobdelete"));

let asserted = 0;
function fail(msg) {
  console.error("jobdelete-check FAIL: " + msg);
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

// ---- 1. every table with a job reference is classed ----
const withJobId = all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
  .map((t) => t.name)
  .filter((t) => all(`PRAGMA table_info(${t})`).some((c) => c.name === "job_id"));
for (const t of withJobId) ok(jobdelete.CLASSED_TABLES.has(t), `table ${t} has a job_id column but lib/jobdelete.js does not class it (ATTACHED or AUTO)`);
for (const t of jobdelete.CLASSED_TABLES) ok(withJobId.includes(t), `lib/jobdelete.js classes ${t}, which has no job_id column`);
for (const t of jobdelete.ATTACHED_TABLES) ok(!jobdelete.AUTO_TABLES.has(t), `${t} is both ATTACHED and AUTO`);
for (const t of all("SELECT name FROM sqlite_master WHERE type = 'table'")) {
  for (const fk of all(`PRAGMA foreign_key_list(${t.name})`)) {
    if (fk.table === "jobs") ok(fk.from === "job_id", `table ${t.name} points at jobs through ${fk.from}, which lib/jobdelete.js does not check`);
  }
}

db.pragma("foreign_keys = ON");
let seq = 100;
function job(name, extra) {
  const cols = { name, source: "manual", stage: "quoted", ...(extra || {}) };
  const keys = Object.keys(cols);
  const info = db.prepare(`INSERT INTO jobs (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`).run(...keys.map((k) => cols[k]));
  return Number(info.lastInsertRowid);
}
const exists = (id) => !!one("SELECT 1 AS x FROM jobs WHERE id = ?", id);
function refused(id, why, word) {
  const c = jobdelete.check(db, id);
  ok(!c.canDelete, `${why}: check should say it can't be deleted`);
  ok(c.attached.some((a) => a.what.includes(word)), `${why}: check should list "${word}", got ${JSON.stringify(c.attached)}`);
  try {
    jobdelete.remove(db, REQ, id);
    fail(`${why}: the delete should be refused`);
  } catch (e) {
    ok(e.status === 409 && Array.isArray(e.extra && e.extra.attached), `${why}: wanted 409 with the list, got ${e.status} ${e.message}`);
  }
  ok(exists(id), `${why}: the job should still be there`);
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


const SPECIAL = { planner_events: { all_day: 1 }, project_order_lists: { revision: "A" }, invoices: { kind: "deposit", status: "pending" }, job_materials: { joinr_key: "k-del", source: "joinr" } };

// ---- 2. anything attached refuses ----
for (const [table, sing, many, where] of jobdelete.ATTACHED) {
  const id = job(`attached ${table} ${where || ""}`);
  const fixed = { ...(SPECIAL[table] || {}) };
  if (table === "job_notes") fixed.deleted_at = where && where.includes("NOT NULL") ? "2026-02-02T00:00:00.000Z" : null;
  seed(table, id, fixed);
  refused(id, `a row in ${table}${where ? " (" + where + ")" : ""}`, sing.split(" (")[0].split(" ")[0]);
}
{
  const id = job("attached comment");
  db.pragma("foreign_keys = OFF");
  db.prepare("INSERT INTO comments (entity_type, entity_id, author_id, body) VALUES ('job', ?, 1, 'c')").run(id);
  db.pragma("foreign_keys = ON");
  refused(id, "a comment", "comment");
  const s = job("attached shift report");
  db.pragma("foreign_keys = OFF");
  db.prepare("INSERT INTO shift_reports (user_id, date, note, job_ids, sent_at) VALUES (1, '2026-02-02', '', ?, '2026-02-02T00:00:00Z')").run(JSON.stringify([s]));
  db.pragma("foreign_keys = ON");
  refused(s, "a shift report", "shift report");
  refused(job("linked to joinr", { external_ref: "root-del-1" }), "a Joinr link (external_ref)", "Joinr");
  refused(job("linked to joinr id", { joinr_quote_id: "q-del-2" }), "a Joinr link (joinr_quote_id)", "Joinr");
}
// Unknown job.
for (const bad of [999999, 0, -1]) {
  try { jobdelete.check(db, bad); fail(`check ${bad} should be 404`); } catch (e) { ok(e.status === 404, `check ${bad}: wanted 404, got ${e.status}`); }
  try { jobdelete.remove(db, REQ, bad); fail(`remove ${bad} should be 404`); } catch (e) { ok(e.status === 404, `remove ${bad}: wanted 404, got ${e.status}`); }
}

// ---- 3. only auto rows: deleted with the job ----
{
  const id = job("auto rows only");
  const other = job("other job");
  const FIX = { production_stages: { week_start: "2026-02-02" }, production_days: { date: "2026-02-03" }, job_steps: { step: "drawn" }, job_people: { user_id: 1 } };
  for (const [table] of jobdelete.AUTO) {
    if (table === "job_not_duplicate") continue;
    seed(table, id, FIX[table]);
  }
  db.pragma("foreign_keys = OFF");
  db.prepare("INSERT INTO job_not_duplicate (job_id, other_kind, other_id, created_at) VALUES (?, 'quote', 'q-1', '2026-02-02T00:00:00Z')").run(id);
  db.prepare("INSERT INTO job_not_duplicate (job_id, other_kind, other_id, created_at) VALUES (?, 'job', ?, '2026-02-02T00:00:00Z')").run(other, String(id));
  db.prepare("INSERT INTO follows (user_id, entity_type, entity_id) VALUES (1, 'job', ?)").run(id);
  db.prepare("INSERT INTO notifications (user_id, kind, title, link, entity_type, entity_id) VALUES (1, 'k', 't', ?, 'job', ?)").run(`/job.html?id=${id}`, String(id));
  db.prepare("INSERT INTO notifications (user_id, kind, title, link) VALUES (1, 'k', 't2', ?)").run(`/project.html?id=${id}#x`);
  db.prepare("INSERT INTO notifications (user_id, kind, title, link) VALUES (1, 'k', 'not this job', ?)").run(`/job.html?id=${id}9`);
  db.pragma("foreign_keys = ON");
  const c = jobdelete.check(db, id);
  ok(c.canDelete && c.attached.length === 0, "auto rows only: check should allow it, got " + JSON.stringify(c.attached));
  ok(c.goes.length === jobdelete.AUTO.length, "auto rows only: goes should list every auto table, got " + JSON.stringify(c.goes));
  const out = jobdelete.remove(db, REQ, id);
  ok(out.id === id, "remove answers the deleted job");
  ok(!exists(id), "the job row should be gone");
  for (const t of withJobId) ok(count(`SELECT COUNT(*) AS n FROM ${t} WHERE job_id = ?`, id) === 0, `${t} still has rows for the deleted job`);
  ok(count("SELECT COUNT(*) AS n FROM job_not_duplicate WHERE other_kind = 'job' AND other_id = ?", String(id)) === 0, "a Not a duplicate mark naming it should go");
  ok(count("SELECT COUNT(*) AS n FROM follows WHERE entity_type = 'job' AND entity_id = ?", id) === 0, "follows should go");
  ok(count("SELECT COUNT(*) AS n FROM notifications WHERE title IN ('t', 't2')") === 0, "its notifications should go");
  ok(count("SELECT COUNT(*) AS n FROM notifications WHERE title = 'not this job'") === 1, "another job's notification stays");
  const a = one("SELECT before_json, after_json FROM audit_log WHERE action = 'job.delete' AND entity_id = ?", String(id));
  ok(a && JSON.parse(a.before_json).name === "auto rows only" && JSON.parse(a.after_json).reason === "deleted", "the audit row keeps the job as it was");
  ok(exists(other), "the other job stays");
}

// ---- 4. numbers are not reused ----
{
  const a = job("number a");
  const b = job("number b (newest)");
  const bNum = one("SELECT job_number FROM jobs WHERE id = ?", b).job_number;
  ok(/^J-\d+$/.test(bNum), "a job without a quote number is J-<id>, got " + bNum);
  jobdelete.remove(db, REQ, b);
  const c = job("number c");
  const cRow = one("SELECT id, job_number FROM jobs WHERE id = ?", c);
  ok(cRow.id > b, `the next job's id (${cRow.id}) should be past the deleted one's (${b})`);
  ok(cRow.job_number !== bNum, `the next job took the deleted job's number ${bNum}`);
  ok(exists(a), "the older job stays");
}

console.log(`jobdelete-check: ok (${asserted} assertions)`);
try { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* a temp folder left behind is harmless */ }
