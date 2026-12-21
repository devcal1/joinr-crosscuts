// Close-out buttons on the Projects list (0.2.47, docs/plans/projects-closeout-plan.md; Todd 2026-12-11):
// Cancel job, Complete and Archive, each after a confirmation, each undoable.
//
//   availability(db, req, jobRow) -> {cancel, complete, archive}, each {ok, why}: what this user may press
//   preview(db, req, id, action)  -> {action, job, warnings[], boardDays}: the confirmation's list
//   close(db, req, id, {action, reason}) -> {closeoutId, action}
//   undo(db, req, id, closeoutId)  -> puts the job back exactly (stage, flags, today's and later board
//                                     days with crew, the To start entry); refuses if it has changed since
//
// Cancel is stage 'lost' plus jobs.cancelled_* (migration 083). Complete reuses completion.confirmComplete
// (an installed job) or jobstage.onFinishedComplete (an administrator). Archive is stage 'archived' plus the
// archived flag. What a close changed is kept server-side in job_closeouts, so Undo never trusts the client.
//
// opts.catchUp (0.2.64, docs/plans/catchup-quick-plan.md): called from Accounts > Invoices > MYOB catch-up, where
// invoices.edit may Archive (and undo that Archive) as well as jobs.edit. Nothing else is widened: Cancel and
// Complete keep their rules, and a job with board days still needs an administrator.
//
// Board days: a job with today's or later days on the board cannot be moved by hand (jobstage ON_BOARD_MSG).
// Cancel and Archive remove those days (past days stay) in the same transaction; only an administrator may.
const audit = require("./audit");
const jobstage = require("./jobstage");
const invoices = require("./invoices");
const completion = require("./completion");
const { bad, notFound, forbidden, conflict, can } = require("./httperror");
const { sydneyToday, sydneyMonday, addDays, nowIso } = require("./time");

const ACTIONS = ["cancel", "complete", "archive"];
const DAYS = ["mon", "tue", "wed", "thu", "fri", "wknd"]; // wknd: the Weekend cell, Saturday and Sunday
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
// Stages a job is live in (the Projects list shows these). "lead" is retired and reads as quoted.
const LIVE = ["lead", "quoted", "won", "design_ordering", "ready_to_cut", "on_board"];
const KIND = { deposit: "Deposit", progress: "Progress payment", final: "Final payment", extra: "Extra" };

const userId = (req) => (req && req.user && req.user.id != null ? req.user.id : null);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function niceDate(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][wd]} ${d} ${MONTHS[m - 1]}`;
}

// Today's and later board days for the job: [{row, dayList:[{day, date, crew:[{id,name}], flag}]}]. Days
// before today in the current week are not part of it.
function boardPlan(db, jobId, today) {
  const rows = db
    .prepare("SELECT * FROM week_rows WHERE job_id = ? AND week_start >= ? ORDER BY week_start, panel, id")
    .all(jobId, sydneyMonday(today));
  return rows.map((row) => {
    const assigns = db
      .prepare("SELECT a.*, w.name AS worker_name FROM assignments a JOIN workers w ON w.id = a.worker_id WHERE a.week_row_id = ?")
      .all(row.id);
    const flags = db.prepare("SELECT * FROM day_flags WHERE week_row_id = ?").all(row.id);
    const dayOf = (d) => addDays(row.week_start, DAYS.indexOf(d));
    // The Weekend cell is not past until Sunday is.
    const going = (d) => (d === "wknd" ? addDays(dayOf(d), 1) : dayOf(d)) >= today;
    return {
      row,
      assigns,
      flags,
      dayOf,
      goingAssigns: assigns.filter((a) => going(a.day)),
      goingFlags: flags.filter((f) => going(f.day)),
      keptAssigns: assigns.filter((a) => !going(a.day)),
      keptFlags: flags.filter((f) => !going(f.day)),
    };
  });
}

// The lines for the confirmation: "Tue 15 Dec, installing: Sam, Lee".
function boardLines(plan) {
  const out = [];
  for (const p of plan) {
    const byDay = new Map();
    for (const a of p.goingAssigns) {
      if (!byDay.has(a.day)) byDay.set(a.day, []);
      byDay.get(a.day).push(a.worker_name);
    }
    for (const f of p.goingFlags) if (!byDay.has(f.day)) byDay.set(f.day, []);
    for (const d of DAYS) {
      if (!byDay.has(d)) continue;
      const crew = byDay.get(d);
      out.push(`${d === "wknd" ? "Weekend of " : ""}${niceDate(p.dayOf(d))}, ${p.row.panel}${crew.length ? ": " + crew.join(", ") : ": nobody assigned"}`);
    }
    if (!p.goingAssigns.length && !p.goingFlags.length) out.push(`Week of ${niceDate(p.row.week_start)}, ${p.row.panel}: an empty row`);
  }
  return out;
}

function hasBoardDays(db, jobId) {
  return jobstage.hasCurrentOrFutureRows(db, jobId);
}

function jobRow(db, id) {
  const job = db.prepare("SELECT * FROM jobs WHERE id = ?").get(id);
  if (!job) throw notFound();
  return job;
}

const isOwner = (req, job) => job.project_owner_id != null && Number(job.project_owner_id) === Number(userId(req));

// What this user may press on this job. Pure reads; the route rechecks everything.
function availability(db, req, job, opts = {}) {
  const edit = can(req, "jobs.edit");
  const archiveEdit = edit || (!!opts.catchUp && can(req, "invoices.edit"));
  const admin = can(req, "users.admin");
  const live = LIVE.includes(job.stage) && !job.archived;
  const board = hasBoardDays(db, job.id);
  const no = (why) => ({ ok: false, why });
  const yes = { ok: true, why: null };
  const cancelArchive = (stageOk, stageWhy, mayEdit = edit) => {
    if (!mayEdit) return no("You need access to edit jobs");
    if (!stageOk) return no(stageWhy);
    if (board && !admin) return no("This job has days on the board: ask an administrator");
    return yes;
  };
  const awaiting = completion.awaitingConfirm(job);
  let complete;
  if (!live) complete = no("The job is not live");
  else if (awaiting) complete = admin || isOwner(req, job) ? yes : no("Only the project manager or an administrator can confirm complete");
  else if (job.stage === "on_board") complete = admin ? yes : no("Not installed yet: the project manager confirms complete once it is installed");
  else complete = no("Only once the job is on the board");
  return {
    cancel: cancelArchive(live, "The job is not live"),
    complete,
    archive: cancelArchive(!job.archived && (live || ["complete", "invoiced", "lost"].includes(job.stage)), "The job is already archived", archiveEdit),
  };
}

function warningsFor(db, job, action, plan) {
  const out = [];
  const id = job.id;
  const one = (sql, ...a) => db.prepare(sql).get(...a).n;
  if (action !== "complete") {
    const lines = boardLines(plan);
    for (const l of lines) out.push(`Comes off the board: ${l}`);
    if (db.prepare("SELECT 1 FROM backlog WHERE job_id = ?").get(id)) out.push("It is taken off the To start list");
  } else {
    const later = plan.reduce((n, p) => n + new Set([...p.goingAssigns.map((a) => a.day), ...p.goingFlags.map((f) => f.day)]).size, 0);
    if (later) out.push(`${plural(later, "day is", "days are")} still on the board from today; they stay there`);
    if (!completion.awaitingConfirm(job)) out.push("It is not marked installed yet");
    out.push("The final payment (and any part ready at Complete) falls due in Accounts > Invoices");
  }
  if (action !== "complete") {
    for (const inv of db
      .prepare("SELECT id, kind, status, number, sent_date FROM invoices WHERE job_id = ? AND status IN ('due','issued') ORDER BY id")
      .all(id)) {
      // 0.2.49: a part paid invoice still owes its balance.
      const part = inv.status === "issued" && invoices.allocatedCents(db, inv.id) > 0;
      const what =
        inv.status === "due" ? "is due and not yet issued" : inv.sent_date ? (part ? "was sent and is part paid" : "was sent and is not paid") : part ? "is issued, part paid and not sent" : "is issued and not sent";
      out.push(`${KIND[inv.kind] || inv.kind} invoice ${what}. It stays in Accounts; nothing is voided or credited`);
    }
    const ordered = one("SELECT COUNT(*) AS n FROM orders WHERE job_id = ? AND status = 'ordered' AND deleted_at IS NULL", id);
    if (ordered) {
      out.push(
        `${plural(ordered, "order line is", "order lines are")} ordered and not yet received. ` +
          (action === "archive"
            ? "They drop off the Orders page until the job is restored"
            : "Nothing is cancelled with the supplier")
      );
    }
    const toOrder = one("SELECT COUNT(*) AS n FROM orders WHERE job_id = ? AND status = 'to_order' AND deleted_at IS NULL", id);
    if (toOrder) out.push(`${plural(toOrder, "line is", "lines are")} still to order`);
    const res = one("SELECT COUNT(*) AS n FROM stock_reservations WHERE job_id = ? AND status IN ('reserved','confirmed')", id);
    if (res) out.push(`${plural(res, "stock reservation stays", "stock reservations stay")} held for this job`);
  }
  const tasks = one("SELECT COUNT(*) AS n FROM tasks WHERE job_id = ? AND status = 'open'", id);
  if (tasks) out.push(`${plural(tasks, "open task still points", "open tasks still point")} at this job`);
  const issues = one("SELECT COUNT(*) AS n FROM job_issues WHERE job_id = ? AND status = 'open'", id);
  if (issues) out.push(`${plural(issues, "open issue stays", "open issues stay")} open`);
  return out;
}

function checkAction(action) {
  if (!ACTIONS.includes(action)) throw bad(`action must be one of ${ACTIONS.join(", ")}`);
}

function assertAllowed(db, req, job, action, opts) {
  const a = availability(db, req, job, opts)[action];
  if (a.ok) return;
  // 403 when the user lacks the access, 409 when the job is not in a state for it.
  if (/access|administrator|project manager/i.test(a.why || "")) throw Object.assign(forbidden(), { message: a.why });
  throw conflict(a.why);
}

function preview(db, req, id, action, opts = {}) {
  checkAction(action);
  const job = jobRow(db, id);
  const a = availability(db, req, job, opts)[action];
  const plan = boardPlan(db, id, sydneyToday());
  return {
    action,
    job: { id: job.id, name: job.name, stage: jobstage.pipelineStage(job) },
    allowed: a.ok,
    why: a.why,
    // Only someone who may press it sees what is left behind (invoices, crew).
    warnings: a.ok ? warningsFor(db, job, action, plan) : [],
  };
}

function close(db, req, id, { action, reason } = {}, opts = {}) {
  checkAction(action);
  const why = typeof reason === "string" ? reason.trim() : "";
  if (why.length > 300) throw bad("The reason is too long (300 characters at most)");
  return db.transaction(() => {
    const job = jobRow(db, id);
    assertAllowed(db, req, job, action, opts);
    const today = sydneyToday();
    const snapshot = {
      jobId: id,
      prevStage: job.stage,
      prevArchived: Number(job.archived),
      prevCompletedDate: job.completed_date || null,
      maxInvoiceId: db.prepare("SELECT COALESCE(MAX(id), 0) AS m FROM invoices WHERE job_id = ?").get(id).m,
      // Pending extras fall due at Complete (invoices.onCompleted): Undo makes them pending again.
      pendingExtras: db.prepare("SELECT id, became_due_date, due_reason FROM invoices WHERE job_id = ? AND kind = 'extra' AND status = 'pending'").all(id),
      prevCancelled: { cancelled_at: job.cancelled_at, cancelled_by: job.cancelled_by, cancelled_reason: job.cancelled_reason },
      backlog: null,
      rows: [],
      fromMonday: sydneyMonday(today),
      // 0.2.64: an archive made from MYOB catch-up, which invoices.edit alone may undo (Todd 2026-12-21).
      ...(opts.catchUp ? { via: "myob_catchup" } : {}),
    };
    const removed = { days: 0, rows: 0 };

    if (action !== "complete") {
      // 1. Today's and later board days (past days stay).
      for (const p of boardPlan(db, id, today)) {
        const entry = {
          row: { id: p.row.id, week_start: p.row.week_start, panel: p.row.panel, sort_order: p.row.sort_order, created_at: p.row.created_at },
          assigns: p.goingAssigns.map((a) => ({ day: a.day, worker_id: a.worker_id, created_at: a.created_at })),
          flags: p.goingFlags.map((f) => ({ day: f.day, created_at: f.created_at })),
          rowDeleted: false,
        };
        for (const a of p.goingAssigns) db.prepare("DELETE FROM assignments WHERE id = ?").run(a.id);
        for (const f of p.goingFlags) db.prepare("DELETE FROM day_flags WHERE id = ?").run(f.id);
        if (!p.keptAssigns.length && !p.keptFlags.length) {
          db.prepare("DELETE FROM week_rows WHERE id = ?").run(p.row.id);
          entry.rowDeleted = true;
          removed.rows += 1;
        }
        removed.days += new Set([...entry.assigns.map((a) => a.day), ...entry.flags.map((f) => f.day)]).size;
        snapshot.rows.push(entry);
      }
      // 2. The To start entry (a backlog row is a pointer; the job stays wherever it goes).
      const bl = db.prepare("SELECT sort_order, created_at FROM backlog WHERE job_id = ?").get(id);
      if (bl) {
        snapshot.backlog = bl;
        db.prepare("DELETE FROM backlog WHERE job_id = ?").run(id);
      }
    }

    let after;
    if (action === "cancel") {
      jobstage.setStage(db, id, "lost", req, { cancelled_at: nowIso(), cancelled_by: userId(req), cancelled_reason: why || null }, { cancelled: true });
      after = "lost";
    } else if (action === "archive") {
      jobstage.setStage(db, id, "archived", req, { archived: 1 });
      after = "archived";
    } else {
      if (completion.awaitingConfirm(job)) completion.confirmComplete(db, req, id);
      else jobstage.onFinishedComplete(db, id, req, undefined, { via: "close_out" });
      after = "complete";
    }
    snapshot.afterStage = after;
    const now = nowIso();
    const info = db
      .prepare("INSERT INTO job_closeouts (job_id, action, reason, closed_by, closed_at, snapshot) VALUES (?, ?, ?, ?, ?, ?)")
      .run(id, action, why || null, userId(req), now, JSON.stringify(snapshot));
    audit.log(req, {
      action: "job.close",
      entityType: "job",
      entityId: id,
      before: { stage: job.stage },
      after: { stage: after, closeAction: action, reason: why || null, boardDaysRemoved: removed.days, closeoutId: Number(info.lastInsertRowid), ...(opts.catchUp ? { via: "myob_catchup" } : {}) },
    });
    return { closeoutId: Number(info.lastInsertRowid), action };
  })();
}

function undo(db, req, id, closeoutId, opts = {}) {
  const cid = Number(closeoutId);
  if (!Number.isInteger(cid) || cid <= 0) throw bad("closeoutId is required");
  return db.transaction(() => {
    const co = db.prepare("SELECT * FROM job_closeouts WHERE id = ? AND job_id = ?").get(cid, id);
    if (!co) throw notFound();
    if (co.undone_at) throw conflict("That close has already been undone");
    const job = jobRow(db, id);
    const snap = JSON.parse(co.snapshot);
    // Same access as the close itself.
    // 0.2.64: without jobs.edit, invoices.edit may undo only an archive that was made from MYOB catch-up.
    const catchUpArchive = !!opts.catchUp && co.action === "archive" && can(req, "invoices.edit");
    if (catchUpArchive && !can(req, "jobs.edit") && snap.via !== "myob_catchup") {
      throw Object.assign(forbidden(), { message: "This archive was made on Projects; undo it there" });
    }
    if (!can(req, "jobs.edit") && !catchUpArchive && !(co.action === "complete" && isOwner(req, job))) throw forbidden();
    if (snap.rows.length && !can(req, "users.admin")) throw forbidden();
    if (co.action === "complete" && !can(req, "users.admin") && !isOwner(req, job)) throw forbidden();
    // Has anything changed since? Then it is not ours to put back.
    const changed = (m) => conflict(`${m} Move it from Pipeline instead.`);
    if (snap.jobId !== id) throw changed("That was another job, merged into this one since.");
    if (job.stage !== snap.afterStage) throw changed(`This job is now ${jobstage.pipelineStage(job)}, not ${snap.afterStage}, so Undo can't put it back.`);
    if (co.action === "archive" && Number(job.archived) !== 1) throw changed("The job has been restored since.");
    if (co.action === "cancel" && !job.cancelled_at) throw changed("The cancellation has been changed since.");
    const later = db.prepare("SELECT 1 FROM job_closeouts WHERE job_id = ? AND id > ?").get(id, cid);
    if (later) throw changed("The job was closed again since.");
    const keep = new Set(snap.rows.filter((r) => !r.rowDeleted).map((r) => r.row.id));
    const stray = db
      .prepare("SELECT id FROM week_rows WHERE job_id = ? AND week_start >= ?")
      .all(id, snap.fromMonday)
      .filter((r) => !keep.has(r.id));
    if (co.action !== "complete" && stray.length) throw changed("The job has been put back on the board since.");

    if (co.action === "complete") {
      // The final payment this close made due has not been issued or sent: it goes again with the stage.
      const made = db
        .prepare("SELECT id, status, number, sent_date FROM invoices WHERE job_id = ? AND id > ? AND kind <> 'extra'") // an extra is only ever added by hand
        .all(id, snap.maxInvoiceId);
      const extras = (snap.pendingExtras || []).map((e) => ({ ...e, now: db.prepare("SELECT status, number, sent_date FROM invoices WHERE id = ?").get(e.id) }));
      if (extras.some((e) => e.now && (["issued", "paid"].includes(e.now.status) || e.now.sent_date))) {
        throw changed("An extra that fell due when it was completed has been issued since.");
      }
      for (const e of extras) {
        db.prepare("UPDATE invoices SET status = 'pending', became_due_date = ?, due_reason = ?, updated_at = ? WHERE id = ? AND status = 'due'").run(
          e.became_due_date, e.due_reason, nowIso(), e.id
        );
      }
      if (made.some((i) => !["pending", "due"].includes(i.status) || i.number || i.sent_date)) {
        throw changed("An invoice made when it was completed has been issued since.");
      }
      for (const i of made) {
        db.prepare("UPDATE invoices SET status = 'void', void_reason = ?, updated_at = ? WHERE id = ?").run(
          "Complete was undone",
          nowIso(),
          i.id
        );
      }
    }

    // Board days, crew and flags.
    for (const e of snap.rows) {
      if (e.rowDeleted) {
        if (db.prepare("SELECT 1 FROM week_rows WHERE id = ?").get(e.row.id)) throw changed("The board has changed since.");
        db.prepare("INSERT INTO week_rows (id, job_id, week_start, panel, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(
          e.row.id, id, e.row.week_start, e.row.panel, e.row.sort_order, e.row.created_at
        );
      }
      for (const a of e.assigns) {
        const w = db.prepare("SELECT archived FROM workers WHERE id = ?").get(a.worker_id);
        if (!w) throw changed("A worker on those days is no longer on the board.");
        db.prepare("INSERT INTO assignments (week_row_id, day, worker_id, created_at) VALUES (?, ?, ?, ?)").run(e.row.id, a.day, a.worker_id, a.created_at);
      }
      for (const f of e.flags) {
        db.prepare("INSERT OR IGNORE INTO day_flags (week_row_id, day, created_at) VALUES (?, ?, ?)").run(e.row.id, f.day, f.created_at);
      }
    }
    if (snap.backlog && !db.prepare("SELECT 1 FROM backlog WHERE job_id = ?").get(id) && !snap.rows.length) {
      db.prepare("INSERT INTO backlog (job_id, sort_order, created_at) VALUES (?, ?, ?)").run(id, snap.backlog.sort_order, snap.backlog.created_at);
    }
    // The stage (setStage clears the cancelled columns on leaving Lost).
    // A cancelled job that was archived comes back as Cancelled, with its reason.
    const back = snap.prevStage === "lost" ? snap.prevCancelled || {} : {};
    jobstage.setStage(db, id, snap.prevStage, req, { archived: snap.prevArchived, completed_date: snap.prevCompletedDate, ...back }, { by: "undo_close" });
    db.prepare("UPDATE job_closeouts SET undone_at = ?, undone_by = ? WHERE id = ?").run(nowIso(), userId(req), cid);
    audit.log(req, {
      action: "job.close.undo",
      entityType: "job",
      entityId: id,
      before: { stage: snap.afterStage, closeAction: co.action },
      after: { stage: snap.prevStage, closeoutId: cid, ...(opts.catchUp ? { via: "myob_catchup" } : {}) },
    });
    return { undone: true, action: co.action };
  })();
}

module.exports = { ACTIONS, availability, preview, close, undo };
