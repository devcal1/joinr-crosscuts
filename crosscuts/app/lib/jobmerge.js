// Merge one job into another (0.2.33, docs/plans/job-merge-plan.md). The duplicate's records all move
// to the job that is kept, the empty fields of the kept job are filled from the duplicate, and the
// duplicate job row is deleted. One transaction: it all happens or none of it does.
//
// Every table with a job reference is listed in HANDLED below, with how a clash is dealt with. A test
// (ci/smoke-jobmerge.sh) reads the real schema and fails if a table with a job_id column is not
// listed here, so a new table cannot be forgotten.
const audit = require("./audit");
const jobnumber = require("./jobnumber");
const jobstage = require("./jobstage");
const invoices = require("./invoices");
const split = require("./invoicesplit");
const settings = require("./settings");
const { HttpError } = require("./httperror");

// Tables with a job_id column, by how the merge treats them.
const HANDLED = {
  // Moved as they are (no one-per-job rule).
  move: [
    "photos", "orders", "inspections", "tasks", "joinr_intake", "planner_events", "paint_order_lines",
    "stone_orders", "team_tasks", "dept_tasks", "check_measures", "job_issues", "stock_reservations",
    "job_notes", "invoices", "project_order_lists",
    "job_closeouts", // history only: lib/jobclose.js refuses to undo one that came from another job
  ],
  // The board: same week and panel combine into the kept job's row.
  weekRows: ["week_rows"],
  // One per job and cheap to lose: the kept job's row stays, the duplicate's is dropped.
  keepKept: ["backlog", "production_stages", "production_days", "job_steps", "job_people", "paint_order_jobs", "job_materials", "job_not_duplicate"],
  // One per job and valuable: both having one refuses the merge. Otherwise it moves.
  refuse: ["benchtop_plans", "job_cuts", "bonuses"],
};
const HANDLED_TABLES = new Set([].concat(...Object.values(HANDLED)));

function conflict(message) {
  return new HttpError(409, message);
}

const norm = (v) => String(v == null ? "" : v).trim().toLowerCase();
const empty = (v) => v == null || v === "";
const one = (db, sql, ...a) => db.prepare(sql).get(...a);
const n = (db, sql, ...a) => (one(db, sql, ...a) || { n: 0 }).n;

// A live invoice nobody has worked on: raised by the system when the job was placed on the board
// (pending a value, or due), with no number, no custom lines, no notes, no emails, contacts or reminders.
// Losing one of these loses nothing, so it never blocks a merge.
function touched(db, inv) {
  if (!["pending", "due"].includes(inv.status) || inv.number || inv.lines_custom || inv.notes || inv.follow_up_notes) return true;
  if (n(db, "SELECT COUNT(*) AS n FROM bank_allocations WHERE invoice_id = ?", inv.id)) return true; // bank payments are never dropped
  return ["invoice_lines", "invoice_contacts", "invoice_emails", "invoice_reminders"].some((t) =>
    n(db, `SELECT COUNT(*) AS n FROM ${t} WHERE invoice_id = ?`, inv.id)
  );
}

// The invoices both jobs hold a live (not void, not extra) one of: [{kind, dup, keep}] (the rows). A deposit
// or a final is one per job; a split of four or more parts has several progress payments, so those pair
// by part number.
function invoicePairs(db, dupId, keepId) {
  const live = (id) =>
    db.prepare("SELECT * FROM invoices WHERE job_id = ? AND kind <> 'extra' AND status <> 'void'").all(id);
  const mine = live(keepId);
  // Part numbers as the kept job's split has them: one past its last progress part counts as that part.
  const n = split.forJob(one(db, "SELECT invoice_split FROM jobs WHERE id = ?", keepId)).length;
  const partOf = (inv) => (inv.kind === "progress" ? Math.min(split.partNoOf(inv, n), n - 1) : null);
  return live(dupId)
    .map((d) => ({ kind: d.kind, dup: d, keep: mine.find((k) => k.kind === d.kind && partOf(k) === partOf(d)) }))
    .filter((p) => p.keep);
}

// What would stop the merge. A list of plain sentences; empty means it can go ahead.
function clashes(db, dup, keep) {
  const out = [];
  if (!empty(dup.external_ref) && !empty(keep.external_ref)) {
    out.push("Both jobs are linked to Joinr quotes. Only one job can hold a quote link.");
  } else if (norm(dup.quote_number) && norm(keep.quote_number) && norm(dup.quote_number) !== norm(keep.quote_number)) {
    out.push(`The jobs have different quote numbers (${dup.quote_number} and ${keep.quote_number}).`);
  }
  const both = (table, label) => {
    if (n(db, `SELECT COUNT(*) AS n FROM ${table} WHERE job_id = ?`, dup.id) && n(db, `SELECT COUNT(*) AS n FROM ${table} WHERE job_id = ?`, keep.id)) {
      out.push(label);
    }
  };
  both("benchtop_plans", "Both jobs have a benchtop plan. Remove the one you do not need first.");
  both("job_cuts", "Both jobs are recorded as cut. Only one can be.");
  both("bonuses", "Both jobs have a bonus record. Remove the one you do not need first.");
  // 0.2.49: a job marked No invoice needed can't take in invoices that are still to be sent or paid.
  if (keep.no_invoice_at && n(db, "SELECT COUNT(*) AS n FROM invoices WHERE job_id = ? AND status NOT IN ('void','waived')", dup.id)) {
    out.push("The job being kept is marked No invoice needed, but the other job has invoices. Undo that first.");
  }
  for (const pair of invoicePairs(db, dup.id, keep.id)) {
    if (touched(db, pair.dup) && touched(db, pair.keep)) out.push(`Both jobs have a live ${pair.kind} invoice that has been worked on. Void one first.`);
  }
  for (const r of db
    .prepare(
      `SELECT a.revision FROM project_order_lists a JOIN project_order_lists b ON b.revision = a.revision
        WHERE a.job_id = ? AND b.job_id = ?`
    )
    .all(dup.id, keep.id)) {
    out.push(`Both jobs have a project order list at revision ${r.revision}.`);
  }
  return out;
}

// Counts of what would move, for the confirm dialog and the audit entry.
function countsFor(db, id) {
  const c = {};
  c.boardWeeks = n(db, "SELECT COUNT(DISTINCT week_start) AS n FROM week_rows WHERE job_id = ?", id);
  c.toStart = n(db, "SELECT COUNT(*) AS n FROM backlog WHERE job_id = ?", id);
  c.notes = n(db, "SELECT COUNT(*) AS n FROM job_notes WHERE job_id = ? AND deleted_at IS NULL", id);
  c.files =
    n(db, "SELECT COUNT(*) AS n FROM job_note_files f JOIN job_notes jn ON jn.id = f.note_id WHERE jn.job_id = ?", id) +
    n(db, "SELECT COUNT(*) AS n FROM task_files f JOIN tasks t ON t.id = f.task_id WHERE t.job_id = ?", id);
  c.photos = n(db, "SELECT COUNT(*) AS n FROM photos WHERE job_id = ?", id);
  c.tasks =
    n(db, "SELECT COUNT(*) AS n FROM tasks WHERE job_id = ?", id) +
    n(db, "SELECT COUNT(*) AS n FROM team_tasks WHERE job_id = ?", id) +
    n(db, "SELECT COUNT(*) AS n FROM dept_tasks WHERE job_id = ?", id);
  c.orders = n(db, "SELECT COUNT(*) AS n FROM orders WHERE job_id = ?", id);
  c.invoices = n(db, "SELECT COUNT(*) AS n FROM invoices WHERE job_id = ?", id);
  c.plannerEvents = n(db, "SELECT COUNT(*) AS n FROM planner_events WHERE job_id = ?", id);
  c.materials = n(db, "SELECT COUNT(*) AS n FROM job_materials WHERE job_id = ?", id);
  c.comments = n(db, "SELECT COUNT(*) AS n FROM comments WHERE entity_type = 'job' AND entity_id = ?", id);
  return c;
}

const SUMMARY_COLS = ["id", "name", "job_number", "quote_number", "client_name", "site_address", "stage", "source", "external_ref"];
const summary = (j) => Object.fromEntries(SUMMARY_COLS.map((k) => [k, j[k] == null ? null : j[k]]));

function load(db, id) {
  const row = Number.isInteger(id) && id > 0 ? one(db, "SELECT * FROM jobs WHERE id = ?", id) : null;
  if (!row) throw new HttpError(404, "Job not found");
  return row;
}

function checkPair(db, dupId, keepId) {
  if (dupId === keepId) throw new HttpError(400, "Pick a different job to merge into");
  const dup = load(db, dupId);
  const keep = load(db, keepId);
  if (keep.archived || keep.stage === "archived") throw conflict("Merge into a live job, not an archived one");
  return { dup, keep };
}

// The duplicate's own invoice split, which the merge drops: {dup: "30/40/30", keep: "10/50/40"}. Null when
// it has none of its own (it follows the company default) or it is the same as the kept job's.
function droppedSplit(db, dup, keep) {
  if (dup.invoice_split == null) return null;
  const mine = split.forJob(dup);
  const kept = split.forJob(keep);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  if (same(mine, kept) || same(mine, split.parse(settings.get(db, "invoices.split_default")))) return null;
  const pcts = (parts) => parts.map((p) => p.pct).join("/");
  return { dup: pcts(mine), keep: pcts(kept) };
}

// {dup, keep, counts, clashes, droppedSplit, ok}: what the confirm dialog shows. Writes nothing.
function preview(db, dupId, keepId) {
  const { dup, keep } = checkPair(db, dupId, keepId);
  const list = clashes(db, dup, keep);
  return { dup: summary(dup), keep: summary(keep), counts: countsFor(db, dup.id), clashes: list, droppedSplit: droppedSplit(db, dup, keep), ok: list.length === 0 };
}

// Job columns copied into the kept job when it has nothing there.
const FILL = [
  "client_name", "client_phone", "client_email", "client_abn", "site_address", "sheet_count", "is_two_pac", "benchtop",
  "job_type", "value_cents", "enquiry_date", "quoted_date", "won_date", "design_signed_off_date", "materials_ordered_date",
  "materials_in_date", "ready_to_cut_date", "promised_install_date", "requested_install_date", "completed_date",
  "installed_date", "design_folder_url", "joinr_quote_url", "quote_number", "external_ref", "project_owner_id", "sent_to_ordering_at",
  // 0.2.42: the Joinr revision the job was built from travels with its Joinr record.
  "joinr_quote_id", "joinr_revision", "joinr_won_at", "joinr_applied_at",
  // An admin's "Go ahead anyway" belongs to that Joinr record, so it travels too.
  "joinr_override_quote_id", "joinr_override_status", "joinr_override_by", "joinr_override_at", "joinr_override_reason",
  // 0.2.49: the client's purchase order number.
  "client_po",
];

function appended(keepText, dupText, dupName, max) {
  if (empty(dupText) || String(dupText).trim() === String(keepText || "").trim()) return null;
  const add = `Merged from "${dupName}":\n${String(dupText).trim()}`;
  const text = empty(keepText) ? String(dupText).trim() : `${String(keepText).replace(/\s+$/, "")}\n\n${add}`;
  return max && text.length > max ? null : text;
}

// UPDATE <table> SET job_id = keep WHERE job_id = dup; the number moved.
function moveAll(db, table, dupId, keepId) {
  return db.prepare(`UPDATE ${table} SET job_id = ? WHERE job_id = ?`).run(keepId, dupId).changes;
}

// Moves the rows of a table whose key is (job_id, col): a row the kept job already has stays and the
// duplicate's is dropped. Returns {moved, dropped}.
function moveKeyed(db, table, cols, dupId, keepId) {
  const same = cols.map((c) => `k.${c} = ${table}.${c}`).join(" AND ");
  const dropped = db
    .prepare(`DELETE FROM ${table} WHERE job_id = ? AND EXISTS (SELECT 1 FROM ${table} k WHERE k.job_id = ? AND ${same})`)
    .run(dupId, keepId).changes;
  return { moved: moveAll(db, table, dupId, keepId), dropped };
}

function mergeWeekRows(db, dupId, keepId) {
  let moved = 0;
  let combined = 0;
  for (const row of db.prepare("SELECT * FROM week_rows WHERE job_id = ? ORDER BY week_start, id").all(dupId)) {
    const target = one(db, "SELECT id FROM week_rows WHERE job_id = ? AND week_start = ? AND panel = ? ORDER BY id LIMIT 1", keepId, row.week_start, row.panel);
    if (!target) {
      db.prepare("UPDATE week_rows SET job_id = ? WHERE id = ?").run(keepId, row.id);
      moved++;
      continue;
    }
    // The same week and panel: the people and day flags join the kept row, without doubles.
    for (const a of db.prepare("SELECT id, day, worker_id FROM assignments WHERE week_row_id = ?").all(row.id)) {
      if (one(db, "SELECT 1 AS x FROM assignments WHERE week_row_id = ? AND day = ? AND worker_id = ?", target.id, a.day, a.worker_id)) {
        db.prepare("DELETE FROM assignments WHERE id = ?").run(a.id);
      } else {
        db.prepare("UPDATE assignments SET week_row_id = ? WHERE id = ?").run(target.id, a.id);
      }
    }
    for (const f of db.prepare("SELECT id, day FROM day_flags WHERE week_row_id = ?").all(row.id)) {
      if (one(db, "SELECT 1 AS x FROM day_flags WHERE week_row_id = ? AND day = ?", target.id, f.day)) {
        db.prepare("DELETE FROM day_flags WHERE id = ?").run(f.id);
      } else {
        db.prepare("UPDATE day_flags SET week_row_id = ? WHERE id = ?").run(target.id, f.id);
      }
    }
    db.prepare("DELETE FROM week_rows WHERE id = ?").run(row.id);
    combined++;
  }
  return { moved, combined };
}

// Material lines with the same Joinr key on both jobs: the kept job's line stays, anything that points
// at the duplicate's (a stock reservation) is pointed at it, and the duplicate's line goes.
function mergeMaterials(db, dupId, keepId) {
  let dropped = 0;
  for (const m of db.prepare("SELECT id, joinr_key FROM job_materials WHERE job_id = ? AND joinr_key IS NOT NULL").all(dupId)) {
    const same = one(db, "SELECT id FROM job_materials WHERE job_id = ? AND joinr_key = ?", keepId, m.joinr_key);
    if (!same) continue;
    db.prepare("UPDATE stock_reservations SET material_id = ? WHERE material_id = ?").run(same.id, m.id);
    db.prepare("DELETE FROM job_materials WHERE id = ?").run(m.id);
    dropped++;
  }
  return { moved: moveAll(db, "job_materials", dupId, keepId), dropped };
}

function rewriteLinks(db, dupId, keepId) {
  let changed = 0;
  // The job page, the project page (confirm complete, the owner's alerts) and the job's order lines.
  for (const base of ["/job.html?id=", "/project.html?id=", "/orders.html?job="]) changed += rewriteLink(db, base + dupId, base + keepId);
  return changed;
}

function rewriteLink(db, from, to) {
  let changed = 0;
  for (const row of db.prepare("SELECT id, link FROM notifications WHERE link LIKE ?").all(`%${from}%`)) {
    const at = row.link.indexOf(from);
    const after = row.link.charAt(at + from.length);
    if (at < 0 || /\d/.test(after)) continue; // id=12 is not id=1
    db.prepare("UPDATE notifications SET link = ? WHERE id = ?").run(row.link.slice(0, at) + to + row.link.slice(at + from.length), row.id);
    changed++;
  }
  return changed;
}

function rewriteShiftReports(db, dupId, keepId) {
  let changed = 0;
  for (const r of db.prepare("SELECT id, job_ids FROM shift_reports WHERE job_ids <> '[]'").all()) {
    let ids;
    try {
      ids = JSON.parse(r.job_ids);
    } catch (_) {
      continue;
    }
    if (!Array.isArray(ids) || !ids.includes(dupId)) continue;
    const next = [];
    for (const id of ids) {
      const v = id === dupId ? keepId : id;
      if (!next.includes(v)) next.push(v);
    }
    db.prepare("UPDATE shift_reports SET job_ids = ? WHERE id = ?").run(JSON.stringify(next), r.id);
    changed++;
  }
  return changed;
}

// Merge the duplicate into the kept job. Throws HttpError (404 / 400 / 409 with the clash sentence).
// Returns {kept: id, mergedFrom: id, counts}.
function merge(db, req, dupId, keepId) {
  return db.transaction(() => {
    const { dup, keep } = checkPair(db, dupId, keepId);
    const list = clashes(db, dup, keep);
    if (list.length) throw conflict(list.join(" "));
    const counts = countsFor(db, dup.id);
    const now = new Date().toISOString();
    const moved = {};

    // 1. Empty fields on the kept job are filled from the duplicate. The Joinr link is unique, so it
    // leaves the duplicate first.
    const fills = {};
    for (const col of FILL) if (empty(keep[col]) && !empty(dup[col])) fills[col] = dup[col];
    // The kept job's stage wins: this column is what tells Projects from Ordering.
    if (keep.stage === "design_ordering") delete fills.sent_to_ordering_at;
    if (fills.external_ref) db.prepare("UPDATE jobs SET external_ref = NULL WHERE id = ?").run(dup.id);
    const notes = appended(keep.notes, dup.notes, dup.name, null);
    if (notes != null) fills.notes = notes;
    const pnotes = appended(keep.project_notes, dup.project_notes, dup.name, 5000);
    if (pnotes != null) fills.project_notes = pnotes;
    const fillCols = Object.keys(fills);
    if (fillCols.length) {
      db.prepare(`UPDATE jobs SET ${fillCols.map((c) => `${c} = ?`).join(", ")}, updated_at = ? WHERE id = ?`).run(
        ...fillCols.map((c) => fills[c]),
        now,
        keep.id
      );
    }

    // 2. The board.
    const weeks = mergeWeekRows(db, dup.id, keep.id);
    moved.week_rows = weeks.moved + weeks.combined;
    const hadFutureRows = jobstage.hasCurrentOrFutureRows(db, keep.id);

    // 3. To start: the duplicate's place in the list moves only if the kept job has none and is not on the board.
    if (n(db, "SELECT COUNT(*) AS n FROM backlog WHERE job_id = ?", keep.id) === 0 && !hadFutureRows) {
      moved.backlog = moveAll(db, "backlog", dup.id, keep.id);
    } else {
      db.prepare("DELETE FROM backlog WHERE job_id = ?").run(dup.id);
    }
    if (hadFutureRows) db.prepare("DELETE FROM backlog WHERE job_id = ?").run(keep.id);

    // 4. One-per-job records: the kept job's stays.
    for (const [table, cols] of [
      ["production_stages", ["week_start"]],
      ["production_days", ["date"]],
      ["job_steps", ["step"]],
      ["job_people", ["user_id"]],
      ["paint_order_jobs", ["paint_order_id"]],
    ]) {
      moved[table] = moveKeyed(db, table, cols, dup.id, keep.id).moved;
    }
    moved.job_materials = mergeMaterials(db, dup.id, keep.id).moved;

    // 4b. Same-kind live invoices where one is only a placeholder: the worked-on one stays (the dup's moves).
    for (const pair of invoicePairs(db, dup.id, keep.id)) {
      const drop = touched(db, pair.dup) ? pair.keep : pair.dup;
      db.prepare("DELETE FROM invoices WHERE id = ?").run(drop.id);
      moved.invoices_placeholder_dropped = (moved.invoices_placeholder_dropped || 0) + 1;
    }

    // 5. Valuable one-per-job records (a clash was refused above) and everything else.
    for (const t of HANDLED.refuse) moved[t] = moveAll(db, t, dup.id, keep.id);
    for (const t of HANDLED.move) moved[t] = moveAll(db, t, dup.id, keep.id);
    db.prepare("DELETE FROM job_not_duplicate WHERE job_id = ? OR (other_kind = 'job' AND other_id = ?)").run(dup.id, String(dup.id));

    // 6. Comments, follows, notifications and shift reports point at a job by id.
    moved.comments = db.prepare("UPDATE comments SET entity_id = ? WHERE entity_type = 'job' AND entity_id = ?").run(keep.id, dup.id).changes;
    db.prepare(
      `DELETE FROM follows WHERE entity_type = 'job' AND entity_id = ?
         AND user_id IN (SELECT user_id FROM follows WHERE entity_type = 'job' AND entity_id = ?)`
    ).run(dup.id, keep.id);
    moved.follows = db.prepare("UPDATE follows SET entity_id = ? WHERE entity_type = 'job' AND entity_id = ?").run(keep.id, dup.id).changes;
    moved.notifications = db
      .prepare("UPDATE notifications SET entity_id = ? WHERE entity_type = 'job' AND entity_id = ?")
      .run(String(keep.id), String(dup.id)).changes;
    moved.notification_links = rewriteLinks(db, dup.id, keep.id);
    moved.shift_reports = rewriteShiftReports(db, dup.id, keep.id);

    // 7. A job that now has current or future weeks is on the board, as when a row is added.
    if (weeks.moved + weeks.combined > 0 && jobstage.hasCurrentOrFutureRows(db, keep.id)) {
      const first = one(db, "SELECT MIN(week_start) AS w FROM week_rows WHERE job_id = ?", keep.id);
      jobstage.onScheduled(db, keep.id, req, first && first.w);
    }
    // A value filled in may make an invoice due, as when it is typed.
    if (fills.value_cents != null) invoices.onValueSet(db, keep.id, req);

    // 8. The duplicate goes. (Foreign keys are on, so a table that was missed stops the merge here.)
    db.prepare("DELETE FROM jobs WHERE id = ?").run(dup.id);
    // The kept job took the quote number while the duplicate still held it as its job number: now it is free.
    jobnumber.renumberFromQuote(db, req, keep.id);

    audit.log(req, {
      action: "job.merge",
      entityType: "job",
      entityId: keep.id,
      before: { merged: summary(dup) },
      after: {
        summary: `merged job #${dup.id} '${dup.name}' into #${keep.id} '${keep.name}'`,
        keptId: keep.id,
        mergedFromId: dup.id,
        counts,
        moved,
        filled: fillCols,
      },
    });
    audit.log(req, {
      action: "job.delete",
      entityType: "job",
      entityId: dup.id,
      before: dup,
      after: { reason: "merged", intoId: keep.id },
    });
    return { kept: keep.id, mergedFrom: dup.id, counts };
  })();
}

module.exports = { HANDLED, HANDLED_TABLES, preview, merge, clashes, countsFor };
