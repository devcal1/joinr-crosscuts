// Delete a job (0.2.63, docs/plans/job-delete-plan.md; Todd 2026-12-21). Admins only, and only a job with
// nothing attached. One list, here, says what counts as attached and what Crosscuts made by itself for the
// job and deletes with it. A test (ci/jobdelete-check.js) reads the real schema and fails if a table with a
// job_id column is in neither list, so a new table cannot be forgotten.
//
//   check(db, id)        -> {job, canDelete, attached:[{what, count}], goes:[{what, count}]}   (404 if unknown)
//   remove(db, req, id)  -> {id, jobNumber, name}; 409 {error, attached} if anything is attached
//
// Invoices (Todd 2026-12-21): the deposit, progress and final invoices Crosscuts raised by itself and nobody
// has worked on (lib/invoices.js workedOn, the test Merge uses) go with the job; any other invoice blocks.
//
// Job numbers are never reused (Todd 2026-12-21): a J- number is J-<id> and jobs.id is AUTOINCREMENT, so
// SQLite never hands a deleted job's id to a new job; any other number is kept in this delete's audit row
// and lib/jobnumber.js refuses or avoids it from then on.
const audit = require("./audit");
const invoices = require("./invoices");
const { HttpError } = require("./httperror");

// Tables with a job_id column whose rows are someone's work or a record: any row blocks the delete.
// [table, one, many, extra WHERE]. Every table lib/jobmerge.js moves or refuses on, plus job_materials and
// paint_order_jobs.
const ATTACHED = [
  ["photos", "photo", "photos"],
  ["orders", "order line", "order lines"],
  ["week_rows", "board row", "board rows"],
  ["bonuses", "bonus record", "bonus records"],
  ["job_cuts", "cut record", "cut records"],
  ["benchtop_plans", "benchtop plan", "benchtop plans"],
  ["tasks", "task", "tasks"],
  ["team_tasks", "team task", "team tasks"],
  ["dept_tasks", "department task", "department tasks"],
  ["job_notes", "note", "notes", "deleted_at IS NULL"],
  ["job_notes", "deleted note (kept for the record)", "deleted notes (kept for the record)", "deleted_at IS NOT NULL"],
  ["job_issues", "issue", "issues"],
  ["check_measures", "check measure", "check measures"],
  ["inspections", "inspection", "inspections"],
  ["planner_events", "planner event", "planner events"],
  ["stock_reservations", "stock reservation", "stock reservations"],
  ["job_closeouts", "close-out record", "close-out records"],
  ["joinr_intake", "Joinr intake record", "Joinr intake records"],
  ["project_order_lists", "project order list", "project order lists"],
  ["paint_order_lines", "paint order line", "paint order lines"],
  ["paint_order_jobs", "paint order", "paint orders"],
  ["stone_orders", "stone order", "stone orders"],
  ["job_materials", "material line", "material lines"],
];

// Rows Crosscuts makes by itself for a job (or one-per-job marks cheap to lose): deleted with it.
const AUTO = [
  ["job_steps", "ticked project step", "ticked project steps"],
  ["production_stages", "production stage", "production stages"],
  ["production_days", "production day", "production days"],
  ["backlog", "place in To start", "places in To start"],
  ["job_people", "name on the job", "names on the job"],
  ["job_not_duplicate", "Not a duplicate mark", "Not a duplicate marks"],
];

// Split by row: invoices (worked on blocks, untouched goes with the job).
const SPLIT = ["invoices"];

const ATTACHED_TABLES = new Set(ATTACHED.map((a) => a[0]));
const AUTO_TABLES = new Set(AUTO.map((a) => a[0]));
const CLASSED_TABLES = new Set([...ATTACHED_TABLES, ...AUTO_TABLES, ...SPLIT]);

const one = (db, sql, ...a) => db.prepare(sql).get(...a);
const n = (db, sql, ...a) => (one(db, sql, ...a) || { n: 0 }).n;
const words = (count, sing, many) => ({ what: count === 1 ? sing : many, count });

function load(db, id) {
  const row = Number.isInteger(id) && id > 0 ? one(db, "SELECT * FROM jobs WHERE id = ?", id) : null;
  if (!row) throw new HttpError(404, "Not found");
  return row;
}

// Shift reports name jobs in a JSON list (job_ids).
function shiftReports(db, id) {
  let c = 0;
  for (const r of db.prepare("SELECT job_ids FROM shift_reports WHERE job_ids <> '[]'").all()) {
    try {
      const ids = JSON.parse(r.job_ids);
      if (Array.isArray(ids) && ids.includes(id)) c++;
    } catch (_) { /* not a list: not this job */ }
  }
  return c;
}

// The job's invoices: {kept: rows someone has worked on, auto: untouched ones Crosscuts made}.
function invoiceSplit(db, jobId) {
  const out = { kept: [], auto: [] };
  for (const inv of db.prepare("SELECT * FROM invoices WHERE job_id = ? ORDER BY id").all(jobId)) {
    (invoices.workedOn(db, inv) ? out.kept : out.auto).push(inv);
  }
  return out;
}

// Worked-on invoices in plain words: "1 issued invoice", "2 paid invoices", "1 invoice someone has worked on".
function invoiceWords(rows) {
  const groups = [
    ["issued", (i) => i.status === "issued"],
    ["paid", (i) => i.status === "paid"],
    ["void", (i) => i.status === "void"],
    ["waived", (i) => i.status === "waived"],
    ["extra", (i) => i.kind === "extra"],
  ];
  const out = [];
  let rest = rows;
  for (const [word, test] of groups) {
    const c = rest.filter(test).length;
    if (c) out.push(words(c, `${word} invoice`, `${word} invoices`));
    rest = rest.filter((i) => !test(i));
  }
  if (rest.length) out.push(words(rest.length, "invoice someone has worked on", "invoices someone has worked on"));
  return out;
}

function attachedTo(db, job) {
  const out = [];
  if (String(job.external_ref || "").trim() || String(job.joinr_quote_id || "").trim()) out.push({ what: "Joinr quote link", count: 1 });
  out.push(...invoiceWords(invoiceSplit(db, job.id).kept));
  for (const [table, sing, many, where] of ATTACHED) {
    const c = n(db, `SELECT COUNT(*) AS n FROM ${table} WHERE job_id = ?${where ? ` AND ${where}` : ""}`, job.id);
    if (c) out.push(words(c, sing, many));
  }
  const comments = n(db, "SELECT COUNT(*) AS n FROM comments WHERE entity_type = 'job' AND entity_id = ?", job.id);
  if (comments) out.push(words(comments, "comment", "comments"));
  const shifts = shiftReports(db, job.id);
  if (shifts) out.push(words(shifts, "shift report", "shift reports"));
  return out;
}

function goesWith(db, id) {
  const out = [];
  const auto = invoiceSplit(db, id).auto.length;
  if (auto) out.push(words(auto, "unissued invoice Crosscuts made", "unissued invoices Crosscuts made"));
  for (const [table, sing, many] of AUTO) {
    const c = n(db, `SELECT COUNT(*) AS n FROM ${table} WHERE job_id = ?`, id);
    if (c) out.push(words(c, sing, many));
  }
  return out;
}

const SUMMARY = (j) => ({ id: j.id, jobNumber: j.job_number || null, name: j.name, stage: j.stage, archived: !!j.archived });

function check(db, id) {
  const job = load(db, id);
  const attached = attachedTo(db, job);
  return { job: SUMMARY(job), canDelete: attached.length === 0, attached, goes: goesWith(db, job.id) };
}

// A notification about the job, or one whose link opens it (id=12 is not id=1).
function jobNotifications(db, id) {
  const ids = new Set(db.prepare("SELECT id FROM notifications WHERE entity_type = 'job' AND entity_id = ?").all(String(id)).map((r) => r.id));
  for (const base of ["/job.html?id=", "/project.html?id=", "/orders.html?job="]) {
    const from = base + id;
    for (const r of db.prepare("SELECT id, link FROM notifications WHERE link LIKE ?").all(`%${from}%`)) {
      const at = r.link.indexOf(from);
      if (at >= 0 && !/\d/.test(r.link.charAt(at + from.length))) ids.add(r.id);
    }
  }
  return [...ids];
}

// What the invoice would have been for (an untouched one has no frozen total), or null.
function suggested(db, inv, job) {
  try { return invoices.partCents(db, inv, job); } catch (_) { return null; }
}

function remove(db, req, id) {
  return db.transaction(() => {
    const job = load(db, id);
    const attached = attachedTo(db, job);
    if (attached.length) {
      const list = attached.map((a) => `${a.count} ${a.what}`).join(", ");
      throw new HttpError(409, `${job.job_number || "This job"} can't be deleted. It has ${list}.`, { attached });
    }
    const removed = {};
    // Untouched invoices Crosscuts made: no lines, emails, contacts, reminders or payments by definition.
    const inv = invoiceSplit(db, job.id).auto;
    if (inv.length) {
      removed.invoices = inv.map((i) => ({
        id: i.id, kind: i.kind, partNo: i.part_no == null ? null : i.part_no, status: i.status, number: i.number || null,
        totalCents: i.total_cents == null ? null : i.total_cents, suggestedCents: suggested(db, i, job),
      }));
      for (const i of inv) {
        db.prepare("DELETE FROM notifications WHERE entity_type = 'invoice' AND entity_id = ?").run(String(i.id));
        db.prepare("DELETE FROM invoices WHERE id = ?").run(i.id);
      }
    }
    for (const [table] of AUTO) {
      const c = db.prepare(`DELETE FROM ${table} WHERE job_id = ?`).run(job.id).changes;
      if (c) removed[table] = c;
    }
    const others = db.prepare("DELETE FROM job_not_duplicate WHERE other_kind = 'job' AND other_id = ?").run(String(job.id)).changes;
    if (others) removed.job_not_duplicate_others = others;
    const follows = db.prepare("DELETE FROM follows WHERE entity_type = 'job' AND entity_id = ?").run(job.id).changes;
    if (follows) removed.follows = follows;
    const notes = jobNotifications(db, job.id);
    for (const nid of notes) db.prepare("DELETE FROM notifications WHERE id = ?").run(nid);
    if (notes.length) removed.notifications = notes.length;
    // Foreign keys are on, so a table that was missed stops the delete here rather than leaving orphans.
    db.prepare("DELETE FROM jobs WHERE id = ?").run(job.id);
    audit.log(req, {
      action: "job.delete",
      entityType: "job",
      entityId: job.id,
      before: job,
      after: { reason: "deleted", summary: `deleted job ${job.job_number || "#" + job.id} '${job.name}'`, removed },
    });
    return { id: job.id, jobNumber: job.job_number || null, name: job.name };
  })();
}

module.exports = { ATTACHED, AUTO, SPLIT, ATTACHED_TABLES, AUTO_TABLES, CLASSED_TABLES, check, remove };
