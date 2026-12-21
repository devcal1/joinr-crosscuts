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
//  4. Job numbers are not reused: deleting the newest job does not hand its id or J- number to the next, and a
//     deleted job's quote-made number is refused for a person and avoided by the automatic paths.
//  5. Invoices: untouched ones Crosscuts made go with the job; any worked-on one blocks, named.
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
const jobnumber = require(path.join(APP, "lib", "jobnumber"));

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

// ---- 2b. invoices ----
const inv = (jobId, cols) => {
  const c = { job_id: jobId, kind: "deposit", status: "pending", ...(cols || {}) };
  const k = Object.keys(c);
  return Number(db.prepare(`INSERT INTO invoices (${k.join(", ")}) VALUES (${k.map(() => "?").join(", ")})`).run(...k.map((x) => c[x])).lastInsertRowid);
};
{
  const id = job("untouched invoices", { value_cents: 1000000 });
  inv(id, { kind: "deposit", status: "due", became_due_date: "2026-12-01", due_reason: "scheduled", part_no: 1 });
  inv(id, { kind: "progress", status: "pending", part_no: 2 });
  const c = jobdelete.check(db, id);
  ok(c.canDelete, "untouched invoices Crosscuts made don't block: " + JSON.stringify(c.attached));
  ok(c.goes.some((g) => g.what === "unissued invoices Crosscuts made" && g.count === 2), "they are listed as going with it: " + JSON.stringify(c.goes));
  jobdelete.remove(db, REQ, id);
  ok(count("SELECT COUNT(*) AS n FROM invoices WHERE job_id = ?", id) === 0, "the untouched invoices are gone");
  const a = JSON.parse(one("SELECT after_json FROM audit_log WHERE action = 'job.delete' AND entity_id = ?", String(id)).after_json);
  ok(Array.isArray(a.removed.invoices) && a.removed.invoices.length === 2 && a.removed.invoices[0].kind === "deposit" && "suggestedCents" in a.removed.invoices[0], "the audit row lists the invoices removed: " + JSON.stringify(a.removed.invoices));
}
for (const [why, cols, word, child] of [
  ["an issued invoice", { status: "issued", number: "CC-9001", issue_date: "2026-12-01", total_cents: 100 }, "issued invoice"],
  ["a paid invoice", { status: "paid", number: "CC-9002", paid_date: "2026-12-02" }, "paid invoice"],
  ["a void invoice", { status: "void", void_reason: "x" }, "void invoice"],
  ["an extra", { kind: "extra", status: "due" }, "extra invoice"],
  ["notes typed on it", { notes: "call first" }, "invoice someone has worked on"],
  ["a typed due date", { due_date: "2026-12-20" }, "invoice someone has worked on"],
  ["custom lines", { lines_custom: 1 }, "invoice someone has worked on"],
  ["an email row", {}, "invoice someone has worked on", "invoice_emails"],
  ["an invoice line", {}, "invoice someone has worked on", "invoice_lines"],
]) {
  const id = job("worked-on invoice: " + why);
  const iid = inv(id, cols);
  if (child) seed(child, null, { invoice_id: iid });
  refused(id, why, word);
  ok(count("SELECT COUNT(*) AS n FROM invoices WHERE id = ?", iid) === 1, `${why}: the invoice stays`);
}
{
  // A worked-on invoice blocks even beside an untouched one, and the untouched one stays too.
  const id = job("mixed invoices");
  inv(id, { kind: "deposit", status: "due" });
  inv(id, { kind: "progress", status: "issued", number: "CC-9003" });
  refused(id, "issued beside untouched", "issued invoice");
  ok(count("SELECT COUNT(*) AS n FROM invoices WHERE job_id = ?", id) === 2, "a refused delete removes nothing");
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
{
  // A number from a quote: kept in the delete's audit row, refused for a person, avoided automatically.
  const q = job("quote numbered", { quote_number: "Q-777" });
  ok(one("SELECT job_number FROM jobs WHERE id = ?", q).job_number === "Q-777", "a quote number becomes the job number");
  jobdelete.remove(db, REQ, q);
  const h = jobnumber.deletedHolder(db, " q-777 ");
  ok(h && h.jobNumber === "Q-777" && h.name === "quote numbered", "the deleted number is found, trimmed, any case: " + JSON.stringify(h));
  const refusedFor = (j, qn) => { try { jobnumber.refuseDeleted(db, j, qn); return null; } catch (e) { return e; } };
  const e1 = refusedFor(null, "q-777");
  ok(e1 && e1.status === 400 && /^Q-777 was used by a deleted job \(quote numbered, deleted \d{4}-\d{2}-\d{2}\)\. Use another number\.$/.test(e1.message), "a new job typing it is refused: " + (e1 && e1.message));
  const g = job("generic one");
  const gRow = one("SELECT * FROM jobs WHERE id = ?", g);
  ok(refusedFor(gRow, "Q-777"), "a generic job typing it is refused");
  const named = job("named one", { quote_number: "Q-888" });
  ok(!refusedFor(one("SELECT * FROM jobs WHERE id = ?", named), "Q-777"), "a job that keeps its own number may hold it as a quote number");
  ok(!refusedFor(null, "Q-779"), "another number is fine");
  // The automatic paths: the insert trigger takes the free number, the guard puts the J- number back.
  const auto = job("from joinr", { quote_number: "Q-777", source: "joinr" });
  ok(one("SELECT job_number FROM jobs WHERE id = ?", auto).job_number === "Q-777", "(the trigger took it)");
  ok(jobnumber.guardDeleted(db, REQ, auto) === true, "the guard changes it");
  const after = one("SELECT job_number, quote_number FROM jobs WHERE id = ?", auto);
  ok(/^J-\d+$/.test(after.job_number) && after.quote_number === "Q-777", "the job keeps a J- number and its quote number: " + JSON.stringify(after));
  ok(count("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'job.renumber' AND entity_id = ? AND after_json LIKE '%deleted job%'", String(auto)) === 1, "the change is in the job's history");
  ok(jobnumber.renumberFromQuote(db, REQ, g) === null || one("SELECT job_number FROM jobs WHERE id = ?", g).job_number !== "Q-777", "renumberFromQuote never takes it");
  db.prepare("UPDATE jobs SET quote_number = 'Q-777' WHERE id = ?").run(g);
  jobnumber.auditAfterWrite(db, REQ, g, gRow.job_number);
  ok(one("SELECT job_number FROM jobs WHERE id = ?", g).job_number === gRow.job_number, "a quote number set through the write path leaves the J- number");
  // A merge's job.delete (reason merged) frees its number on purpose: not reserved.
  db.prepare("INSERT INTO audit_log (action, entity_type, entity_id, before_json, after_json) VALUES ('job.delete', 'job', '9999', ?, ?)")
    .run(JSON.stringify({ job_number: "Q-555", name: "merged dup" }), JSON.stringify({ reason: "merged", intoId: 1 }));
  ok(!jobnumber.deletedHolder(db, "Q-555"), "a merged duplicate's number stays free");
}
{
  // Speed: the look-up with many job audit rows.
  const ins = db.prepare("INSERT INTO audit_log (action, entity_type, entity_id, before_json, after_json) VALUES (?, 'job', ?, ?, ?)");
  db.transaction(() => {
    for (let i = 0; i < 60000; i++) ins.run(i % 50 ? "job.update" : "job.delete", String(100000 + i), JSON.stringify({ job_number: "P-" + i, name: "n" }), JSON.stringify({ reason: i % 100 ? "deleted" : "merged" }));
  })();
  const t0 = Date.now();
  for (let i = 0; i < 20; i++) jobnumber.deletedHolder(db, "P-" + (i * 50));
  const ms = (Date.now() - t0) / 20;
  console.log(`jobdelete-check: deletedHolder over 60,000 job audit rows: ${ms.toFixed(1)} ms a look-up`);
  ok(ms < 250, `deletedHolder is too slow: ${ms} ms`);
}

console.log(`jobdelete-check: ok (${asserted} assertions)`);
try { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* a temp folder left behind is harmless */ }
