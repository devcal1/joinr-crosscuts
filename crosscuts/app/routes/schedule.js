const db = require("../db");
const { defineRoutes } = require("../lib/routes");
const { DATE_RE, mondayOf, addDays, sydneyMonday } = require("../lib/time");
const {
  DAY_KEYS,
  hueColors,
  rowToWorker,
  rowToJob,
  selectRowWithJob,
  selectBacklog,
  buildScheduleRow,
  buildWeek,
  getWeekRowOr404,
} = require("../lib/schedule");

const jobstage = require("../lib/jobstage");
const boardpick = require("../lib/boardpick");
const { HttpError, sendError } = require("../lib/httperror");
const audit = require("../lib/audit");
const production = require("../lib/production");
const completion = require("../lib/completion");
const employeemerge = require("../lib/employeemerge");
const { version: APP_VERSION } = require("../package.json");

const r = defineRoutes("/api");

// A job waiting in To start leaves it once it is on this week or a later one (0.2.53), however it got
// there. Call inside the caller's transaction, after the row is in place.
function leaveToStart(jobId) {
  if (jobstage.hasCurrentOrFutureRows(db, jobId)) db.prepare("DELETE FROM backlog WHERE job_id = ?").run(jobId);
}

// --- Workers ---

r.get("/workers", "board.view", (req, res) => {
  const rows = db
    .prepare("SELECT * FROM workers ORDER BY archived ASC, sort_order ASC, id ASC")
    .all();
  res.json(rows.map(rowToWorker));
});

// 0.2.34 (board exception 10, docs/plans/employee-merge-plan.md): the Workers page puts a current
// employee on the board ({personId}); new people are made on Admin > Employees, so a name is refused.
r.get("/workers/candidates", "workers.edit", (req, res) => {
  res.json({ people: employeemerge.boardCandidates(db) });
});

r.post("/workers", "workers.edit", (req, res) => {
  const b = req.body && typeof req.body === "object" ? req.body : {};
  if (b.personId === undefined) {
    res.status(400).json({ error: "Pick an employee to put on the board. New people are added on Admin > People." });
    return;
  }
  try {
    const wid = employeemerge.putOnBoard(db, req, b.personId);
    res.status(201).json(rowToWorker(db.prepare("SELECT * FROM workers WHERE id = ?").get(wid)));
  } catch (e) {
    sendError(res, e, "[workers]");
  }
});

r.patch("/workers/:id", "workers.edit", (req, res) => {
  const id = Number(req.params.id);
  const row = db.prepare("SELECT * FROM workers WHERE id = ?").get(id);
  if (!row) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  const name = typeof req.body.name === "string" ? req.body.name.trim() || row.name : row.name;
  const hue = Number.isInteger(req.body.hue) ? ((req.body.hue % 360) + 360) % 360 : row.hue;
  const archived = typeof req.body.archived === "boolean" ? (req.body.archived ? 1 : 0) : row.archived;
  // 0.2.34: a worker whose employee file was merged away stays archived; restoring one whose file
  // was archived on Employees restores the file too, so the two never disagree.
  const file = db.prepare("SELECT id, archived, merged_into FROM pay_people WHERE worker_id = ?").get(id);
  if (row.archived && !archived && file && file.merged_into != null) {
    res.status(409).json({ error: "This worker's employee file was merged into another one, so the worker can't come back" });
    return;
  }
  db.transaction(() => {
    db.prepare("UPDATE workers SET name = ?, hue = ?, archived = ? WHERE id = ?").run(name, hue, archived, id);
    if (row.archived && !archived && file && file.archived) {
      db.prepare("UPDATE pay_people SET archived = 0, updated_at = ? WHERE id = ?").run(new Date().toISOString(), file.id);
      audit.log(req, { action: "employee.restore", entityType: "employee", entityId: file.id, after: { archived: false, workerId: id, from: "workers" } });
    }
  })();
  res.json(rowToWorker(db.prepare("SELECT * FROM workers WHERE id = ?").get(id)));
});

// --- Jobs ---

r.get("/jobs", "board.view", (req, res) => {
  const rows = db.prepare("SELECT * FROM jobs WHERE archived = 0 ORDER BY name ASC").all();
  res.json(rows.map(rowToJob));
});

r.patch("/jobs/:id", ["board.edit", "jobs.edit"], (req, res) => {
  const id = Number(req.params.id);
  const row = db.prepare("SELECT * FROM jobs WHERE id = ?").get(id);
  if (!row) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  const name = typeof req.body.name === "string" ? req.body.name.trim() || row.name : row.name;
  const notes = typeof req.body.notes === "string" ? req.body.notes : row.notes;
  db.prepare("UPDATE jobs SET name = ?, notes = ?, updated_at = ? WHERE id = ?").run(
    name, notes, new Date().toISOString(), id
  );
  if (name !== row.name || notes !== row.notes) {
    audit.log(req, {
      action: "job.update", entityType: "job", entityId: id,
      before: { name: row.name, notes: row.notes }, after: { name, notes },
    });
  }
  res.json(rowToJob(db.prepare("SELECT * FROM jobs WHERE id = ?").get(id)));
});

r.get("/schedule", "board.view", (req, res) => {
  // No ?week= means the current Sydney week (not the server's UTC date).
  const requested = typeof req.query.week === "string" && DATE_RE.test(req.query.week) ? req.query.week : null;
  const week1Start = requested ? mondayOf(requested) : sydneyMonday();
  const week2Start = addDays(week1Start, 7);
  const backlog = selectBacklog.all().map((b) => ({ id: b.id, jobId: b.job_id, name: b.name, notes: b.notes }));
  // 0.2.53: the board compares appVersion with the one it loaded with, and reloads itself after an update.
  res.json({ weeks: [buildWeek(week1Start), buildWeek(week2Start)], backlog, appVersion: APP_VERSION });
});

r.post("/rows", "board.edit", (req, res) => {
  const { weekStart, panel, jobId, quoteId, jobName } = req.body;
  if (typeof weekStart !== "string" || !DATE_RE.test(weekStart)) {
    res.status(400).json({ error: "weekStart must be a YYYY-MM-DD date" });
    return;
  }
  if (panel !== "manufacturing" && panel !== "installing") {
    res.status(400).json({ error: "panel must be 'manufacturing' or 'installing'" });
    return;
  }
  const snappedWeekStart = mondayOf(weekStart);
  const typed = typeof jobName === "string" ? jobName.trim() : "";
  if (!Number.isInteger(jobId) && !(typeof quoteId === "string" && quoteId) && !typed) {
    res.status(400).json({ error: "jobId or jobName is required" });
    return;
  }

  // One transaction: the row and the stage/invoice hooks land together or not at all. The board
  // never makes a job (Todd, 2026-12-18): the pick must be a job already in Crosscuts, by id, by a
  // Joinr quote a job already holds, or by the exact name of one live job (lib/boardpick.js).
  let newRowId;
  try {
    newRowId = db.transaction(() => {
      const picked = boardpick.resolve(db, req, { jobId, quoteId, jobName: typed });
      // M24: the shared add (lib/boardrows.js), also used by the automatic placement.
      const rowId = require("../lib/boardrows").addRow(db, req, picked.jobId, snappedWeekStart, panel);
      leaveToStart(picked.jobId);
      return rowId;
    })();
  } catch (e) {
    return sendError(res, e, "[schedule]");
  }

  const weekRow = selectRowWithJob.get(newRowId);
  res.status(201).json(buildScheduleRow(weekRow));
});

// Four move modes share this one endpoint deliberately (one route, one access
// rule, one place to keep in step with the board).
//   { direction: "up" | "down" }  — swap with the neighbour
//   { toIndex: n }                — drag-and-drop reorder inside the panel
//   { week: "prev" | "next", from? } — move to the adjacent week, workers included (from: the
//                                   Monday the board showed the row on; 409 if it has moved since)
//   { backlog: true }             — send the row back to the To start list
r.patch("/rows/:id/move", "board.edit", (req, res) => {
  const id = Number(req.params.id);
  const row = getWeekRowOr404(id, res);
  if (!row) return;
  const { direction, toIndex, week } = req.body;

  // --- send the row back to the To start list ---
  if (req.body.backlog === true) {
    // Same scoped cleanup as DELETE /api/rows/:id: child rows (flags, then
    // assignments) go first in the same transaction so the FK check holds.
    // Only this row id is touched. The job itself stays, and goes onto the
    // backlog as a pointer, unless it is already waiting there.
    const send = db.transaction(() => {
      db.prepare("DELETE FROM day_flags WHERE week_row_id = ?").run(id);
      db.prepare("DELETE FROM assignments WHERE week_row_id = ?").run(id);
      db.prepare("DELETE FROM week_rows WHERE id = ?").run(id);
      jobstage.onSentToBacklog(db, row.job_id, req);
      const existing = db.prepare("SELECT id FROM backlog WHERE job_id = ?").get(row.job_id);
      if (existing) return { backlogId: existing.id, jobId: row.job_id };
      const maxOrder = db.prepare("SELECT MAX(sort_order) AS m FROM backlog").get().m;
      const info = db
        .prepare("INSERT INTO backlog (job_id, sort_order) VALUES (?, ?)")
        .run(row.job_id, (maxOrder ?? -1) + 1);
      return { backlogId: info.lastInsertRowid, jobId: row.job_id };
    });
    res.json(send());
    return;
  }

  // --- move the row to the adjacent week ---
  if (week === "prev" || week === "next") {
    // Two people pressing the same arrow must not move the row two weeks.
    if (req.body.from !== undefined && req.body.from !== row.week_start) {
      res.status(409).json({ error: "Someone else has already moved this job" });
      return;
    }
    const toWeekStart = addDays(row.week_start, week === "next" ? 7 : -7);
    const maxOrder = db
      .prepare("SELECT MAX(sort_order) AS m FROM week_rows WHERE week_start = ? AND panel = ?")
      .get(toWeekStart, row.panel).m;
    // assignments and day_flags both key off week_row_id, which doesn't change
    // here — so the assigned workers (and any locked-in flags) travel with the
    // row. Nothing on the row is deleted or re-created; this is a single column update.
    db.transaction(() => {
      db.prepare("UPDATE week_rows SET week_start = ?, sort_order = ? WHERE id = ?")
        .run(toWeekStart, (maxOrder ?? -1) + 1, id);
      leaveToStart(row.job_id);
    })();
    res.json({ weekStart: toWeekStart });
    return;
  }

  const siblings = db
    .prepare(
      "SELECT id, sort_order FROM week_rows WHERE week_start = ? AND panel = ? ORDER BY sort_order ASC, id ASC"
    )
    .all(row.week_start, row.panel);
  const idx = siblings.findIndex((s) => s.id === id);

  // --- drop the row at an arbitrary position (drag and drop) ---
  if (Number.isInteger(toIndex)) {
    // toIndex is a POST-removal index: the row is lifted out first, then
    // inserted, which is exactly how the board computes the number it sends.
    const to = Math.max(0, Math.min(toIndex, siblings.length - 1));
    if (to === idx) {
      res.status(204).end();
      return;
    }
    const ids = siblings.map((s) => s.id);
    ids.splice(to, 0, ids.splice(idx, 1)[0]);
    // Renumbering the whole panel-week is what makes an arbitrary drop work
    // (a pairwise swap can't). sort_order is presentation-only — no job,
    // assignment or flag data is read or written here.
    const reorder = db.transaction(() => {
      const update = db.prepare("UPDATE week_rows SET sort_order = ? WHERE id = ?");
      ids.forEach((rowId, i) => update.run(i, rowId));
    });
    reorder();
    res.status(204).end();
    return;
  }

  // --- swap with the row above or below ---
  if (direction !== "up" && direction !== "down") {
    res.status(400).json({ error: "pass direction ('up'/'down'), toIndex, week ('prev'/'next'), or backlog (true)" });
    return;
  }
  const swapIdx = direction === "up" ? idx - 1 : idx + 1;
  if (swapIdx < 0 || swapIdx >= siblings.length) {
    res.status(204).end();
    return;
  }
  const a = siblings[idx];
  const b = siblings[swapIdx];
  const swap = db.transaction(() => {
    db.prepare("UPDATE week_rows SET sort_order = ? WHERE id = ?").run(b.sort_order, a.id);
    db.prepare("UPDATE week_rows SET sort_order = ? WHERE id = ?").run(a.sort_order, b.id);
  });
  swap();
  res.status(204).end();
});

r.delete("/rows/:id", "board.edit", (req, res) => {
  const id = Number(req.params.id);
  const row = getWeekRowOr404(id, res);
  if (!row) return;
  // Child rows (day_flags, assignments) must be removed before the week_rows
  // row, or they orphan (and trip the FK check). Scoped to this row's
  // id only — the flags describe a row that ceases to exist in the same
  // transaction, so nothing reachable is lost.
  const del = db.transaction(() => {
    db.prepare("DELETE FROM day_flags WHERE week_row_id = ?").run(id);
    db.prepare("DELETE FROM assignments WHERE week_row_id = ?").run(id);
    db.prepare("DELETE FROM week_rows WHERE id = ?").run(id);
  });
  del();
  res.status(204).end();
});

// The assignments copied to another week: archived workers keep their past weeks but get no new ones.
const ACTIVE_ASSIGNMENTS = `SELECT a.day, a.worker_id FROM assignments a JOIN workers w ON w.id = a.worker_id
  WHERE a.week_row_id = ? AND w.archived = 0 ORDER BY a.id ASC`;

r.post("/rows/:id/duplicate", "board.edit", (req, res) => {
  const id = Number(req.params.id);
  const row = getWeekRowOr404(id, res);
  if (!row) return;
  const toWeekStart =
    typeof req.body.toWeekStart === "string" && DATE_RE.test(req.body.toWeekStart)
      ? mondayOf(req.body.toWeekStart)
      : addDays(row.week_start, 7);

  const maxOrder = db
    .prepare("SELECT MAX(sort_order) AS m FROM week_rows WHERE week_start = ? AND panel = ?")
    .get(toWeekStart, row.panel).m;

  const newRowId = db.transaction(() => {
    const info = db
      .prepare("INSERT INTO week_rows (job_id, week_start, panel, sort_order) VALUES (?, ?, ?, ?)")
      .run(row.job_id, toWeekStart, row.panel, (maxOrder ?? -1) + 1);
    const assignments = db
      .prepare(ACTIVE_ASSIGNMENTS)
      .all(id);
    const insertAssignment = db.prepare(
      "INSERT INTO assignments (week_row_id, day, worker_id) VALUES (?, ?, ?)"
    );
    for (const a of assignments) insertAssignment.run(info.lastInsertRowid, a.day, a.worker_id);
    jobstage.onScheduled(db, row.job_id, req, toWeekStart);
    leaveToStart(row.job_id);
    return info.lastInsertRowid;
  })();

  const weekRow = selectRowWithJob.get(newRowId);
  res.status(201).json(buildScheduleRow(weekRow));
});

r.post("/rows/:id/assignments", "board.edit", (req, res) => {
  const id = Number(req.params.id);
  const row = getWeekRowOr404(id, res);
  if (!row) return;
  const { day, workerId } = req.body;
  if (!DAY_KEYS.includes(day)) {
    res.status(400).json({ error: "day must be one of " + DAY_KEYS.join(", ") });
    return;
  }
  if (!Number.isInteger(workerId)) {
    res.status(400).json({ error: "workerId must be an integer" });
    return;
  }
  const worker = db.prepare("SELECT * FROM workers WHERE id = ?").get(workerId);
  if (!worker) {
    res.status(404).json({ error: "Worker not found" });
    return;
  }
  const { bg, fg, lbg, lfg } = hueColors(worker.hue);
  // The same worker twice in one cell is never meaningful on the board, and
  // assignments has no UNIQUE constraint — treat a repeat pick as idempotent.
  const existing = db
    .prepare("SELECT id FROM assignments WHERE week_row_id = ? AND day = ? AND worker_id = ?")
    .get(id, day, worker.id);
  if (existing) {
    res.json({ assignmentId: existing.id, workerId: worker.id, name: worker.name, bg, fg, lbg, lfg, day });
    return;
  }
  const info = db
    .prepare("INSERT INTO assignments (week_row_id, day, worker_id) VALUES (?, ?, ?)")
    .run(id, day, worker.id);
  res.status(201).json({ assignmentId: info.lastInsertRowid, workerId: worker.id, name: worker.name, bg, fg, lbg, lfg, day });
});

r.delete("/assignments/:id", "board.edit", (req, res) => {
  const id = Number(req.params.id);
  const row = db.prepare("SELECT * FROM assignments WHERE id = ?").get(id);
  if (!row) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  db.prepare("DELETE FROM assignments WHERE id = ?").run(id);
  res.status(204).end();
});

// --- Day flags (installing-only "locked in with client" marker) ---

r.post("/rows/:id/flags", "board.edit", (req, res) => {
  const id = Number(req.params.id);
  const row = getWeekRowOr404(id, res);
  if (!row) return;
  const { day } = req.body;
  if (!DAY_KEYS.includes(day)) {
    res.status(400).json({ error: "day must be one of " + DAY_KEYS.join(", ") });
    return;
  }
  if (row.panel !== "installing") {
    res.status(400).json({ error: "Only installing rows can be flagged" });
    return;
  }
  db.prepare("INSERT OR IGNORE INTO day_flags (week_row_id, day) VALUES (?, ?)").run(id, day);
  res.status(201).json({ day, flagged: true });
});

r.delete("/rows/:id/flags/:day", "board.edit", (req, res) => {
  const id = Number(req.params.id);
  const row = getWeekRowOr404(id, res);
  if (!row) return;
  const day = req.params.day;
  if (!DAY_KEYS.includes(day)) {
    res.status(400).json({ error: "day must be one of " + DAY_KEYS.join(", ") });
    return;
  }
  db.prepare("DELETE FROM day_flags WHERE week_row_id = ? AND day = ?").run(id, day);
  res.status(204).end();
});

// --- Backlog ('to start') ---
// Jobs waiting to be scheduled. A backlog row is just a pointer to a jobs row;
// placing it on a week creates a week_rows row and removes the backlog pointer.

r.post("/jobs/backlog", "board.edit", (req, res) => {
  const { jobId, quoteId } = req.body;
  const name = typeof req.body.name === "string" ? req.body.name.trim() : "";
  if (!Number.isInteger(jobId) && !(typeof quoteId === "string" && quoteId) && !name) {
    res.status(400).json({ error: "Name is required" });
    return;
  }
  // 0.2.33 (board exception 9); 2026-12-18: To start never makes a job. A picked job (or the job
  // already holding a picked Joinr quote) goes into the list; one already there is returned as it is.
  let out;
  try {
    out = db.transaction(() => {
      const picked = boardpick.resolve(db, req, { jobId, quoteId, jobName: name });
      const job = db.prepare("SELECT id, name, notes, stage FROM jobs WHERE id = ?").get(picked.jobId);
      const there = db.prepare("SELECT id FROM backlog WHERE job_id = ?").get(job.id);
      if (there) return { status: 200, body: { id: there.id, jobId: job.id, name: job.name, notes: job.notes } };
      if (jobstage.hasCurrentOrFutureRows(db, job.id)) throw new HttpError(409, "That job is already on the board");
      const maxOrder = db.prepare("SELECT MAX(sort_order) AS m FROM backlog").get().m;
      const info = db.prepare("INSERT INTO backlog (job_id, sort_order) VALUES (?, ?)").run(job.id, (maxOrder ?? -1) + 1);
      // A job that was only quoted or won is ready to cut once it waits to start.
      if (["lead", "quoted", "won", "design_ordering"].includes(job.stage)) {
        jobstage.setStage(db, job.id, "ready_to_cut", req);
      }
      return { status: 201, body: { id: info.lastInsertRowid, jobId: job.id, name: job.name, notes: job.notes } };
    })();
  } catch (e) {
    return sendError(res, e, "[schedule]");
  }
  res.status(out.status).json(out.body);
});

r.delete("/jobs/backlog/:id", "board.edit", (req, res) => {
  const id = Number(req.params.id);
  const row = Number.isInteger(id) ? db.prepare("SELECT id FROM backlog WHERE id = ?").get(id) : null;
  if (!row) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  // Scoped to this one backlog row. The jobs row stays, so the job's name and
  // notes survive and it can be placed again later.
  db.prepare("DELETE FROM backlog WHERE id = ?").run(id);
  res.status(204).end();
});

r.post("/jobs/backlog/:id/place", "board.edit", (req, res) => {
  const id = Number(req.params.id);
  const backlogRow = Number.isInteger(id)
    ? db.prepare("SELECT * FROM backlog WHERE id = ?").get(id)
    : null;
  if (!backlogRow) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  const { weekStart, panel, toIndex } = req.body;
  if (typeof weekStart !== "string" || !DATE_RE.test(weekStart)) {
    res.status(400).json({ error: "weekStart must be a YYYY-MM-DD date" });
    return;
  }
  if (panel !== "manufacturing" && panel !== "installing") {
    res.status(400).json({ error: "panel must be 'manufacturing' or 'installing'" });
    return;
  }
  const hasIndex = toIndex !== undefined && toIndex !== null;
  if (hasIndex && !Number.isInteger(toIndex)) {
    res.status(400).json({ error: "toIndex must be an integer" });
    return;
  }
  const snappedWeekStart = mondayOf(weekStart);

  const newRowId = db.transaction(() => {
    const maxOrder = db
      .prepare("SELECT MAX(sort_order) AS m FROM week_rows WHERE week_start = ? AND panel = ?")
      .get(snappedWeekStart, panel).m;
    const info = db
      .prepare("INSERT INTO week_rows (job_id, week_start, panel, sort_order) VALUES (?, ?, ?, ?)")
      .run(backlogRow.job_id, snappedWeekStart, panel, (maxOrder ?? -1) + 1);
    const newId = info.lastInsertRowid;

    // Same renumbering approach as the toIndex branch of PATCH /api/rows/:id/move:
    // the new row is already last, so splice it into the requested position and
    // write the panel-week's sort_order back out. Presentation-only, as there.
    if (hasIndex) {
      const siblings = db
        .prepare("SELECT id FROM week_rows WHERE week_start = ? AND panel = ? ORDER BY sort_order ASC, id ASC")
        .all(snappedWeekStart, panel);
      const ids = siblings.map((s) => s.id);
      const to = Math.max(0, Math.min(toIndex, ids.length - 1));
      ids.splice(to, 0, ids.splice(ids.indexOf(newId), 1)[0]);
      const update = db.prepare("UPDATE week_rows SET sort_order = ? WHERE id = ?");
      ids.forEach((rowId, i) => update.run(i, rowId));
    }

    db.prepare("DELETE FROM backlog WHERE id = ?").run(id);
    jobstage.onScheduled(db, backlogRow.job_id, req, snappedWeekStart);
    return newId;
  })();

  const weekRow = selectRowWithJob.get(newRowId);
  res.status(201).json(buildScheduleRow(weekRow));
});

// Finishing a week carries work forward into the next week. This route only
// ever adds board rows: it never updates or deletes existing ones, and the finished
// week itself is left untouched as a record. A job carried over leaves To start.
// Every input is validated before the transaction opens, so a bad request writes nothing.
const FINISH_OUTCOMES = new Set(["not_started", "manufacturing", "install", "complete"]);

r.post("/rows/finish-week", "board.edit", (req, res) => {
  const { weekStart, results } = req.body;
  if (typeof weekStart !== "string" || !DATE_RE.test(weekStart)) {
    res.status(400).json({ error: "weekStart must be a YYYY-MM-DD date" });
    return;
  }
  if (!Array.isArray(results) || results.length === 0 || results.length > 200) {
    res.status(400).json({ error: "results must be a non-empty array of at most 200 items" });
    return;
  }
  const seenJobIds = new Set();
  for (const r of results) {
    if (!r || typeof r !== "object" || !Number.isInteger(r.jobId)) {
      res.status(400).json({ error: "each result needs an integer jobId" });
      return;
    }
    if (!FINISH_OUTCOMES.has(r.outcome)) {
      res.status(400).json({ error: "outcome must be one of " + [...FINISH_OUTCOMES].join(", ") });
      return;
    }
    if (seenJobIds.has(r.jobId)) {
      res.status(400).json({ error: `duplicate jobId ${r.jobId}` });
      return;
    }
    const job = db.prepare("SELECT id, is_two_pac, benchtop FROM jobs WHERE id = ?").get(r.jobId);
    if (!job) {
      res.status(400).json({ error: `job ${r.jobId} does not exist` });
      return;
    }
    // Optional production stage (m5-contracts.md section 3): null or absent = not
    // recorded. Checked here too, so a bad stage fails before anything is written.
    if (r.stage !== undefined && r.stage !== null) {
      if (!production.STAGES.includes(r.stage)) {
        res.status(400).json({ error: "stage must be one of " + production.STAGES.join(", ") });
        return;
      }
      if (!production.stagesFor(job).includes(r.stage)) {
        res.status(400).json({ error: "That stage doesn't apply to this job" });
        return;
      }
    }
    seenJobIds.add(r.jobId);
  }

  const sourceWeek = mondayOf(weekStart);
  const nextWeek = addDays(sourceWeek, 7);
  const created = [];
  const skipped = [];
  const completed = [];
  const installed = [];
  const stages = [];

  db.transaction(() => {
    // Stages first, for every result that has one (any outcome): an upsert per job
    // per finished week, so a repeat overwrites and still creates no board rows.
    for (const { jobId, stage } of results) {
      if (stage === undefined || stage === null) continue;
      if (production.record(db, req, jobId, sourceWeek, stage)) stages.push({ jobId, stage });
    }

    for (const { jobId, outcome } of results) {
      if (outcome === "complete") {
        // 0.2.5 (docs/plans/m26-contracts.md section 3): "complete" now means installed; the project
        // manager confirms complete (lib/completion.js), which makes the final due. `completed`
        // stays in the answer, now always empty.
        if (completion.markInstalled(db, req, jobId)) installed.push(jobId);
        continue;
      }

      if (outcome === "not_started") {
        // Already on the board after this week, so it isn't waiting to start (POST /api/jobs/backlog
        // refuses the same).
        if (jobstage.hasCurrentOrFutureRows(db, jobId, nextWeek)) {
          leaveToStart(jobId);
          skipped.push({ jobId, outcome, reason: "already on next week or later" });
          continue;
        }
        if (db.prepare("SELECT id FROM backlog WHERE job_id = ?").get(jobId)) {
          skipped.push({ jobId, outcome, reason: "already in backlog" });
          continue;
        }
        const maxOrder = db.prepare("SELECT MAX(sort_order) AS m FROM backlog").get().m;
        const info = db
          .prepare("INSERT INTO backlog (job_id, sort_order) VALUES (?, ?)")
          .run(jobId, (maxOrder ?? -1) + 1);
        // The job is going back to the backlog; judge "still on the board" from
        // the week after the one just finished.
        jobstage.onSentToBacklog(db, jobId, req, nextWeek);
        created.push({ jobId, outcome, backlogId: info.lastInsertRowid });
        continue;
      }

      // 'manufacturing' or 'install' — both target a panel of the next week.
      const panel = outcome === "manufacturing" ? "manufacturing" : "installing";
      if (
        db
          .prepare("SELECT id FROM week_rows WHERE week_start = ? AND panel = ? AND job_id = ?")
          .get(nextWeek, panel, jobId)
      ) {
        leaveToStart(jobId);
        skipped.push({ jobId, outcome, reason: "already on next week in this panel" });
        continue;
      }
      const maxOrder = db
        .prepare("SELECT MAX(sort_order) AS m FROM week_rows WHERE week_start = ? AND panel = ?")
        .get(nextWeek, panel).m;
      const info = db
        .prepare("INSERT INTO week_rows (job_id, week_start, panel, sort_order) VALUES (?, ?, ?, ?)")
        .run(jobId, nextWeek, panel, (maxOrder ?? -1) + 1);
      const newRowId = info.lastInsertRowid;

      // Copy assignments only, from the job's lowest-id row in the SAME panel of
      // the source week. day_flags are deliberately never copied: a
      // "locked in with client" marker belongs to that week's booking.
      const source = db
        .prepare(
          "SELECT id FROM week_rows WHERE week_start = ? AND panel = ? AND job_id = ? ORDER BY id ASC LIMIT 1"
        )
        .get(sourceWeek, panel, jobId);
      if (source) {
        const assignments = db
          .prepare(ACTIVE_ASSIGNMENTS)
          .all(source.id);
        const insertAssignment = db.prepare(
          "INSERT INTO assignments (week_row_id, day, worker_id) VALUES (?, ?, ?)"
        );
        for (const a of assignments) insertAssignment.run(newRowId, a.day, a.worker_id);
      }
      leaveToStart(jobId);
      created.push({ jobId, outcome, rowId: newRowId });
    }
  })();

  res.json({ created, skipped, completed, installed, stages });
});

module.exports = r.router;
