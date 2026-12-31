// Recurring tasks (0.2.0, docs/plans/m20-recurring-tasks.md). Admins keep the rules on Admin > Tasks
// (users.admin). Each rule is given to ONE person or ONE department and repeats on the Planner's
// choices. Each occurrence becomes a task on (due date - lead days), Sydney time:
//   - a person: a normal task in their Tasks list, and an alert;
//   - a department: one shared task (lib/team-tasks.js, dept_tasks) ticked once for all, and an
//     alert to each member (tasks.use plus the department's notes key).
// recurring_occurrences has UNIQUE (recurring_id, due_date), so an occurrence is made once however
// often the job runs (at boot, hourly, and after a save). Nothing is made for a due date before the
// day the rule was made (or resumed): no backfill. The Planner shows each occurrence on its due date,
// worked out here on read (plannerItems), so nothing is written to planner_events.
const audit = require("./audit");
const notify = require("./notify");
const automessages = require("./automessages");
const people = require("./people");
const teamTasks = require("./team-tasks");
const events = require("./planner/events");
const { bad, notFound, conflict } = require("./httperror");
const { DATE_RE, parseDateUTC, formatDateUTC, addDays, sydneyToday, nowIso } = require("./time");

const TITLE_MAX = 200;
const NOTES_MAX = 4000;
const LEAD_MAX = 60;
const EVERY_MAX = 99;
const REPEATS = ["weekly", "fortnightly", "monthly", "annually", "custom"];
const UNITS = ["day", "week", "month", "year"];
const DEPTS = {
  scheduling: { label: "Scheduling", layer: "scheduling" },
  design: { label: "Projects", layer: "design_pm" },
  ordering: { label: "Ordering", layer: "install" },
  accounts: { label: "Accounts", layer: "accounts" },
  admin: { label: "Admin", layer: "company" },
  // 0.2.2 (docs/plans/m23-contracts.md section 7): recurring_tasks allows 'workshop' since migration 043.
  workshop: { label: "Workshop", layer: "workshop" },
};
const SYSTEM_LABEL = "Recurring task (automatic)";
const SYSTEM_REQ = Object.freeze({ user: null, ip: null, actorLabel: SYSTEM_LABEL });
const PER_RULE_MAX = 400; // occurrences one run may make for one rule
const RUN_EVERY_MS = 60 * 60 * 1000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function nextStamp(prev) {
  const now = Date.now();
  const p = Date.parse(prev);
  return new Date(Number.isFinite(p) && p >= now ? p + 1 : now).toISOString();
}
function validDate(s) {
  if (typeof s !== "string" || !DATE_RE.test(s)) return false;
  const d = parseDateUTC(s);
  return !Number.isNaN(d.getTime()) && formatDateUTC(d) === s;
}
function dMon(date) {
  const [, m, d] = String(date).split("-");
  return `${Number(d)} ${MONTHS[Number(m) - 1]}`;
}
function textField(label, v, { max, required = false }) {
  if (v === undefined || v === null) {
    if (required) throw bad(`${label} is required`);
    return "";
  }
  if (typeof v !== "string") throw bad(`${label} must be text`);
  const t = v.trim();
  if (required && !t) throw bad(`${label} is required`);
  if (t.length > max) throw bad(`${label} must be ${max} characters or fewer`);
  return t;
}

// "Every week", "Every 3 months", "Yearly"...
function repeatWords(r) {
  if (r.repeat === "weekly") return "Every week";
  if (r.repeat === "fortnightly") return "Every fortnight";
  if (r.repeat === "monthly") return "Every month";
  if (r.repeat === "annually") return "Every year";
  const n = Number(r.repeat_every);
  return n === 1 ? `Every ${r.repeat_unit}` : `Every ${n} ${r.repeat_unit}s`;
}

// The series shape lib/planner/events.js works out occurrences from (one day long).
function seriesOf(r) {
  return {
    startDate: r.start_date,
    endDate: r.start_date,
    repeat: r.repeat,
    repeatEvery: r.repeat === "custom" ? Number(r.repeat_every) : null,
    repeatUnit: r.repeat === "custom" ? r.repeat_unit : null,
    repeatUntil: r.end_date || null,
  };
}

// Due dates of a rule in [from, to], never before its start or the day it was made/resumed.
function dueDates(r, from, to) {
  const lo = [from, r.start_date, r.created_from].sort()[2];
  const hi = r.end_date && r.end_date < to ? r.end_date : to;
  if (hi < lo) return [];
  return events.occurrenceDates(seriesOf(r), lo, hi);
}

// The next due date on or after `day` (a live, active rule), or null.
function nextDue(r, day) {
  if (r.deleted_at || !Number(r.active)) return null;
  // Look ahead up to 3 years and a day (covers yearly and every-N-years up to 3).
  const dates = dueDates(r, day, addDays(day, 3 * 366));
  return dates.length ? dates[0] : null;
}

// --------------------------------------------------------------- validation ---

function parseAssignee(db, v) {
  const id = typeof v === "string" && /^\d+$/.test(v) ? Number(v) : v;
  if (!Number.isInteger(id) || id < 1) throw bad("Choose a person or a department");
  if (!people.withKey(db, "tasks.use").some((p) => Number(p.id) === id)) throw bad("That person can't be given tasks");
  return id;
}

// The whole rule from a body (POST) or the body over the existing row (PATCH).
function readRule(db, body, row) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw bad("JSON body required");
  const given = (k) => body[k] !== undefined;
  const pick = (k, col) => (given(k) ? body[k] : row ? row[col] : undefined);
  const title = textField("Title", pick("title", "title"), { max: TITLE_MAX, required: true });
  const notes = textField("Note", pick("notes", "notes"), { max: NOTES_MAX });

  // Assignee: a person or a department, never both.
  let assigneeId = null;
  let dept = null;
  const aGiven = given("assigneeId") || given("dept");
  const aRaw = aGiven ? (body.assigneeId === undefined || body.assigneeId === "" ? null : body.assigneeId) : row ? row.assignee_id : null;
  const dRaw = aGiven ? (body.dept === undefined || body.dept === "" ? null : body.dept) : row ? row.dept : null;
  if (aRaw != null && dRaw != null) throw bad("Give the task to a person or to a department, not both");
  if (aRaw != null) assigneeId = parseAssignee(db, aRaw);
  else if (dRaw != null) {
    if (typeof dRaw !== "string" || !DEPTS[dRaw]) throw bad("Unknown department");
    dept = dRaw;
  } else throw bad("Choose a person or a department");

  const repeat = pick("repeat", "repeat");
  if (!REPEATS.includes(repeat)) throw bad("repeat must be weekly, fortnightly, monthly, annually or custom");
  let repeatEvery = null;
  let repeatUnit = null;
  if (repeat === "custom") {
    repeatEvery = pick("repeatEvery", "repeat_every");
    repeatUnit = pick("repeatUnit", "repeat_unit");
    if (!Number.isInteger(repeatEvery) || repeatEvery < 1 || repeatEvery > EVERY_MAX) throw bad("repeatEvery must be a whole number from 1 to 99");
    if (!UNITS.includes(repeatUnit)) throw bad("repeatUnit must be day, week, month or year");
  } else if ((given("repeatEvery") && body.repeatEvery !== null) || (given("repeatUnit") && body.repeatUnit !== null)) {
    throw bad("repeatEvery and repeatUnit only go with repeat custom");
  }

  const startDate = pick("startDate", "start_date");
  if (!validDate(startDate)) throw bad("Choose a start date (the first due date)");
  let endDate = pick("endDate", "end_date");
  if (endDate === "" || endDate === undefined) endDate = null;
  if (endDate !== null) {
    if (!validDate(endDate)) throw bad("endDate must be a date");
    if (endDate < startDate) throw bad("The end date can't be before the start date");
  }
  let leadDays = pick("leadDays", "lead_days");
  if (leadDays === undefined || leadDays === null || leadDays === "") leadDays = 0;
  if (!Number.isInteger(leadDays) || leadDays < 0 || leadDays > LEAD_MAX) throw bad("Show it 0 to 60 days before it is due");
  return { title, notes, assigneeId, dept, repeat, repeatEvery, repeatUnit, startDate, endDate, leadDays };
}

// -------------------------------------------------------------------- reads ---

const SELECT = `SELECT r.*, u.display_name AS assignee_name FROM recurring_tasks r
    LEFT JOIN users u ON u.id = r.assignee_id`;

// 0.2.6 (docs/plans/m27-contracts.md section 4): a rule's kind. Admin > Tasks keeps the ordinary
// rules (kind NULL, here ''); Workshop > Maintenance keeps kind 'maintenance'. Each side sees only
// its own: the other's ids are 404.
const KINDS = ["", "maintenance"];
function kindOf(opts) {
  const k = opts && opts.kind ? opts.kind : "";
  if (!KINDS.includes(k)) throw new Error(`Unknown recurring kind: ${k}`);
  return k;
}

function loadRow(db, id, opts) {
  const row = db.prepare(`${SELECT} WHERE r.id = ? AND r.deleted_at IS NULL AND COALESCE(r.kind, '') = ?`).get(id, kindOf(opts));
  if (!row) throw notFound();
  return row;
}

function present(db, row, today) {
  const last = db
    .prepare("SELECT MAX(due_date) AS d, COUNT(*) AS n FROM recurring_occurrences WHERE recurring_id = ?")
    .get(row.id);
  const nd = nextDue(row, today);
  return {
    id: row.id,
    title: row.title,
    notes: row.notes,
    assignee: row.assignee_id == null ? null : { id: row.assignee_id, name: row.assignee_name || "Unknown" },
    dept: row.dept || null,
    deptLabel: row.dept ? DEPTS[row.dept].label : null,
    repeat: row.repeat,
    repeatEvery: row.repeat_every == null ? null : Number(row.repeat_every),
    repeatUnit: row.repeat_unit || null,
    repeatText: repeatWords(row),
    kind: row.kind || null,
    startDate: row.start_date,
    endDate: row.end_date || null,
    leadDays: Number(row.lead_days),
    active: Number(row.active) === 1,
    nextDue: nd,
    nextShows: nd ? addDays(nd, -Number(row.lead_days)) : null,
    lastDue: last.d || null,
    made: Number(last.n) || 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function list(db, opts) {
  const today = sydneyToday();
  const rules = db
    .prepare(`${SELECT} WHERE r.deleted_at IS NULL AND COALESCE(r.kind, '') = ? ORDER BY r.active DESC, r.title COLLATE NOCASE, r.id`)
    .all(kindOf(opts))
    .map((row) => present(db, row, today));
  return {
    today,
    rules,
    people: people.withKey(db, "tasks.use").map((p) => ({ id: p.id, name: p.displayName })),
    depts: Object.keys(DEPTS).map((id) => ({ id, label: DEPTS[id].label })),
  };
}

function get(db, id, opts) {
  return present(db, loadRow(db, id, opts), sydneyToday());
}

// ------------------------------------------------------------------- writes ---

function auditShape(c) {
  return {
    title: c.title,
    assigneeId: c.assigneeId,
    dept: c.dept,
    repeat: c.repeat,
    repeatEvery: c.repeatEvery,
    repeatUnit: c.repeatUnit,
    startDate: c.startDate,
    endDate: c.endDate,
    leadDays: c.leadDays,
  };
}

function create(db, req, body, opts) {
  const kind = kindOf(opts) || null;
  const c = readRule(db, body, null);
  const today = sydneyToday();
  const id = db.transaction(() => {
    const ts = nowIso();
    const info = db
      .prepare(
        `INSERT INTO recurring_tasks (title, notes, assignee_id, dept, repeat, repeat_every, repeat_unit, start_date,
           end_date, lead_days, active, created_from, created_by, updated_by, created_at, updated_at, kind)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)`
      )
      .run(c.title, c.notes, c.assigneeId, c.dept, c.repeat, c.repeatEvery, c.repeatUnit, c.startDate, c.endDate,
        c.leadDays, today, req.user.id, req.user.id, ts, ts, kind);
    const newId = Number(info.lastInsertRowid);
    const after = auditShape(c);
    if (kind) after.kind = kind;
    audit.log(req, { action: "recurring_task.create", entityType: "recurring_task", entityId: newId, after });
    return newId;
  })();
  run(db, { ruleId: id });
  return get(db, id, opts);
}

function staleCheck(db, row, body) {
  if (body && typeof body.updatedAt === "string" && body.updatedAt !== row.updated_at) {
    throw conflict("Someone else changed this recurring task. Reload to see it.", { rule: get(db, row.id, { kind: row.kind || "" }) });
  }
}

function update(db, req, id, body, opts) {
  const row = loadRow(db, id, opts);
  staleCheck(db, row, body);
  const c = readRule(db, body, row);
  // A changed schedule starts again from today, as a resume does: its past dates were never due, so
  // none of them may be made now.
  const moved = c.repeat !== row.repeat || (c.repeatEvery || null) !== (row.repeat_every || null) || (c.repeatUnit || null) !== (row.repeat_unit || null) ||
    c.startDate !== row.start_date || (c.endDate || null) !== (row.end_date || null);
  const today = sydneyToday();
  const createdFrom = moved && today > row.created_from ? today : row.created_from;
  const before = auditShape({
    title: row.title, assigneeId: row.assignee_id, dept: row.dept, repeat: row.repeat, repeatEvery: row.repeat_every,
    repeatUnit: row.repeat_unit, startDate: row.start_date, endDate: row.end_date, leadDays: row.lead_days,
  });
  db.transaction(() => {
    db.prepare(
      `UPDATE recurring_tasks SET title = ?, notes = ?, assignee_id = ?, dept = ?, repeat = ?, repeat_every = ?,
         repeat_unit = ?, start_date = ?, end_date = ?, lead_days = ?, created_from = ?, updated_by = ?, updated_at = ? WHERE id = ?`
    ).run(c.title, c.notes, c.assigneeId, c.dept, c.repeat, c.repeatEvery, c.repeatUnit, c.startDate, c.endDate,
      c.leadDays, createdFrom, req.user.id, nextStamp(row.updated_at), id);
    audit.log(req, { action: "recurring_task.update", entityType: "recurring_task", entityId: id, before, after: auditShape(c) });
    if (c.startDate !== row.start_date) dropMoved(db, req, db.prepare("SELECT * FROM recurring_tasks WHERE id = ?").get(id));
  })();
  run(db, { ruleId: id });
  return get(db, id, opts);
}

// The start date changed (Todd 2026-12-31): an open task for a date the rule no longer falls on is cancelled,
// unless someone has changed it or commented on it. Its occurrence row goes too, so the date can be made
// again if the rule comes back to it.
function dropMoved(db, req, r) {
  for (const table of ["tasks", "dept_tasks"]) {
    const open = db
      .prepare(
        `SELECT o.id AS occ, o.due_date AS due, t.id, t.updated_at FROM recurring_occurrences o JOIN ${table} t ON t.id = o.task_id
          WHERE o.recurring_id = ? AND t.status = 'open' AND t.updated_at = t.created_at
            AND NOT EXISTS (SELECT 1 FROM comments c WHERE c.entity_type = 'task' AND c.entity_id = t.id)`
      )
      .all(r.id);
    for (const t of open) {
      if (t.due >= r.start_date && (!r.end_date || t.due <= r.end_date) && events.occurrenceDates(seriesOf(r), t.due, t.due).length) continue;
      db.prepare(`UPDATE ${table} SET status = 'cancelled', updated_at = ? WHERE id = ?`).run(nextStamp(t.updated_at), t.id);
      db.prepare("DELETE FROM recurring_occurrences WHERE id = ?").run(t.occ);
      audit.log(req, { action: "task.cancel", entityType: "task", entityId: t.id, before: { status: "open" }, after: { status: "cancelled", recurringId: r.id, via: "start date changed" } });
    }
  }
}

// Pause or resume. Resuming starts again from today: nothing is made for the paused days.
function setActive(db, req, id, active, body, opts) {
  const row = loadRow(db, id, opts);
  staleCheck(db, row, body);
  if ((Number(row.active) === 1) === active) return get(db, id, opts);
  const today = sydneyToday();
  db.transaction(() => {
    if (active) {
      db.prepare("UPDATE recurring_tasks SET active = 1, created_from = ?, updated_by = ?, updated_at = ? WHERE id = ?")
        .run(today > row.created_from ? today : row.created_from, req.user.id, nextStamp(row.updated_at), id);
    } else {
      db.prepare("UPDATE recurring_tasks SET active = 0, updated_by = ?, updated_at = ? WHERE id = ?")
        .run(req.user.id, nextStamp(row.updated_at), id);
    }
    audit.log(req, {
      action: active ? "recurring_task.resume" : "recurring_task.pause",
      entityType: "recurring_task",
      entityId: id,
      before: { active: !active },
      after: { active },
    });
  })();
  if (active) run(db, { ruleId: id });
  return get(db, id, opts);
}

// Delete: no more occurrences; the tasks already made stay as they are. A maintenance item's open
// Workshop tasks are cancelled with it (Todd 2026-12-18), as lib/team-tasks.js cancels one.
function remove(db, req, id, opts) {
  const row = loadRow(db, id, opts);
  db.transaction(() => {
    db.prepare("UPDATE recurring_tasks SET deleted_at = ?, active = 0, updated_by = ?, updated_at = ? WHERE id = ?")
      .run(nowIso(), req.user.id, nextStamp(row.updated_at), id);
    audit.log(req, { action: "recurring_task.delete", entityType: "recurring_task", entityId: id, before: { title: row.title } });
    if (row.kind !== "maintenance") return;
    const open = db
      .prepare("SELECT t.id, t.updated_at FROM recurring_occurrences o JOIN dept_tasks t ON t.id = o.task_id WHERE o.recurring_id = ? AND t.status = 'open' ORDER BY t.id")
      .all(id);
    for (const t of open) {
      db.prepare("UPDATE dept_tasks SET status = 'cancelled', updated_at = ? WHERE id = ?").run(nextStamp(t.updated_at), t.id);
      audit.log(req, { action: "task.cancel", entityType: "task", entityId: t.id, before: { status: "open" }, after: { status: "cancelled", recurringId: id } });
    }
  })();
}

// --------------------------------------------------------------- generation ---

// One occurrence: the task (person or department), the occurrence row, follows and the alert, all
// in one transaction. Returns the task id, or null when it was already made or can't be made.
// 0.2.61: the alert has a switch on Settings > Automatic messages (one for maintenance items, one for the
// rest); the task is made either way, and a task made while it is Off is never alerted later.
function makeOccurrence(db, r, due) {
  return db.transaction(() => {
    if (db.prepare("SELECT 1 FROM recurring_occurrences WHERE recurring_id = ? AND due_date = ?").get(r.id, due)) return null;
    const when = `Due ${dMon(due)}.`;
    const tell = automessages.allowed(db, r.kind === "maintenance" ? "maintenance_due" : "recurring_due");
    let taskId;
    if (r.assignee_id != null) {
      // A person who has left (disabled) or lost tasks.use gets nothing; the rule waits.
      if (!people.withKey(db, "tasks.use").some((p) => Number(p.id) === Number(r.assignee_id))) return null;
      const ts = nowIso();
      const creator = r.created_by != null ? r.created_by : r.assignee_id;
      const info = db
        .prepare(
          `INSERT INTO tasks (title, notes, assignee_id, created_by, job_id, due_date, created_at, updated_at)
           VALUES (?, ?, ?, ?, NULL, ?, ?, ?)`
        )
        .run(r.title, r.notes || "", r.assignee_id, creator, due, ts, ts);
      taskId = Number(info.lastInsertRowid);
      db.prepare("INSERT OR IGNORE INTO follows (user_id, entity_type, entity_id) VALUES (?, 'task', ?)").run(r.assignee_id, taskId);
      if (tell) notify.toUser(db, r.assignee_id, {
        kind: "task.assigned",
        title: `Recurring task: ${r.title}`,
        body: when,
        link: `/tasks.html?task=${taskId}`,
        entityType: "task",
        entityId: taskId,
      });
    } else {
      taskId = teamTasks.insertDept(db, { team: r.dept, title: r.title, notes: r.notes, dueDate: due, createdLabel: SYSTEM_LABEL });
      const members = teamTasks.memberIds(db, r.dept);
      for (const m of members) db.prepare("INSERT OR IGNORE INTO follows (user_id, entity_type, entity_id) VALUES (?, 'task', ?)").run(m, taskId);
      if (tell) notify.toUsers(db, members, {
        kind: "task.assigned",
        title: `Recurring task for the ${teamTasks.teamLabel(r.dept)}: ${r.title}`,
        body: when,
        link: `/tasks.html?task=${taskId}`,
        entityType: "task",
        entityId: taskId,
      });
    }
    db.prepare("INSERT INTO recurring_occurrences (recurring_id, due_date, task_id, created_at) VALUES (?, ?, ?, ?)").run(r.id, due, taskId, nowIso());
    audit.log(SYSTEM_REQ, {
      action: "task.create",
      entityType: "task",
      entityId: taskId,
      actorLabel: SYSTEM_LABEL,
      after: { title: r.title, recurringId: r.id, dueDate: due, assigneeId: r.assignee_id == null ? null : r.assignee_id, team: r.dept || null },
    });
    return taskId;
  })();
}

// Make every occurrence whose show day (due - lead) has come. opts.ruleId: just that rule.
// opts.today: run as of that Sydney date (the admin run route; never before the real today).
// Returns {date, made}.
function run(db, opts = {}) {
  const today = opts.today || sydneyToday();
  const rules = opts.ruleId
    ? db.prepare("SELECT * FROM recurring_tasks WHERE id = ? AND deleted_at IS NULL AND active = 1").all(opts.ruleId)
    : db.prepare("SELECT * FROM recurring_tasks WHERE deleted_at IS NULL AND active = 1 ORDER BY id").all();
  let made = 0;
  for (const r of rules) {
    const dates = dueDates(r, r.created_from, addDays(today, Number(r.lead_days))).slice(-PER_RULE_MAX); // the newest: the oldest are made already
    for (const due of dates) if (makeOccurrence(db, r, due) != null) made++;
  }
  // 0.2.6: maintenance occurrences 7 or more days overdue bell admin once a week (lib/maintenance.js).
  const belled = opts.ruleId ? 0 : require("./maintenance").overdueSweep(db, today);
  return { date: today, made, belled };
}

let started = false;

// At boot and every hour. RECURRING_DISABLED=1 turns it off.
function start(db) {
  if (process.env.RECURRING_DISABLED === "1" || started) return;
  started = true;
  const tick = () => {
    try {
      const { made, date } = run(db);
      if (made) console.log(`[recurring] ${date}: ${made} task(s) made`);
    } catch (e) {
      console.error("[recurring] run failed:", e && e.message ? e.message : e);
    }
  };
  tick();
  const timer = setInterval(tick, RUN_EVERY_MS);
  timer.unref();
}

// ------------------------------------------------------------------ planner ---

// The Planner's items for recurring tasks in [from, to] (lib/planner/auto.js): each occurrence on
// its due date, all day. A person's on their own Personal layer (only they see it); a department's
// on its layer (Projects: Projects, Ordering: Install & hardware, Admin: Company-wide) for the
// department's members who see that layer. Made occurrences carry their task's state (done, or
// overdue in red); later ones are worked out from the rule while it is live and active.
function plannerItems(db, user, { from, to, today, layers, item }) {
  const out = [];
  if (!user) return out;
  const eff = new Set(layers);
  const rules = db.prepare("SELECT * FROM recurring_tasks").all();
  if (!rules.length) return out;
  const tasksUse = user.perms && (user.perms instanceof Set ? user.perms.has("tasks.use") : false);
  // Made occurrences sit on their task's due date (someone may have moved it); the rule's own
  // dates fill in the ones not made yet.
  const madeIn = db.prepare("SELECT due_date FROM recurring_occurrences WHERE recurring_id = ? AND due_date BETWEEN ? AND ?");
  const personOcc = db.prepare(
    `SELECT o.task_id, t.status, COALESCE(t.due_date, o.due_date) AS d FROM recurring_occurrences o
       JOIN tasks t ON t.id = o.task_id
       JOIN recurring_tasks r ON r.id = o.recurring_id AND t.assignee_id = r.assignee_id
      WHERE o.recurring_id = ? AND COALESCE(t.due_date, o.due_date) BETWEEN ? AND ?`
  ); // a task handed to someone else shows on their planner instead (lib/planner/auto.js tasksDue)
  const deptOcc = db.prepare(
    `SELECT o.task_id, t.status, COALESCE(t.due_date, o.due_date) AS d FROM recurring_occurrences o
       JOIN dept_tasks t ON t.id = o.task_id
      WHERE o.recurring_id = ? AND COALESCE(t.due_date, o.due_date) BETWEEN ? AND ?`
  );
  for (const r of rules) {
    let layer;
    if (r.assignee_id != null) {
      if (Number(r.assignee_id) !== Number(user.id) || !eff.has("personal")) continue;
      layer = "personal";
    } else {
      layer = DEPTS[r.dept].layer;
      if (!eff.has(layer) || !teamTasks.isMember(user, r.dept)) continue;
    }
    const shown = [];
    for (const o of (r.assignee_id != null ? personOcc : deptOcc).all(r.id, from, to)) {
      if (o.status === "cancelled") continue;
      shown.push({ d: o.d, taskId: o.task_id, status: o.status });
    }
    if (!r.deleted_at && Number(r.active) === 1) {
      const made = new Set(madeIn.all(r.id, from, to).map((o) => o.due_date));
      for (const d of dueDates(r, from, to)) if (!made.has(d)) shown.push({ d, taskId: null, status: "planned" });
    }
    for (const o of shown) {
      out.push(item({
        id: `a:recurring:${r.id}:${o.taskId != null ? "t" + o.taskId : o.d}`,
        source: "recurring_task",
        sourceLabel: r.kind === "maintenance" ? "Maintenance" : "Recurring task",
        layer,
        title: `${o.status === "done" ? "Done: " : ""}${r.title}`,
        start: o.d,
        link: r.kind === "maintenance" ? "/maintenance.html" : o.taskId != null && tasksUse ? `/tasks.html?task=${o.taskId}` : null,
        overdue: o.status === "open" && o.d < today,
      }));
    }
  }
  return out;
}

// ---------------------------------------------------------------- dashboard ---

// 0.2.35 (docs/plans/dashboard-plan.md section 1): the dashboard's routine slots. The live, active
// rules of a kind ('' or 'maintenance'), ordered by id so a slot never moves, each with the state
// of its latest occurrence on `today`:
//   overdue  an open occurrence past its due date (oldest first: dueDate is that one's);
//   due      an open occurrence (shown, by its lead days), or the next date's show day has come;
//   done     the last occurrence is finished (doneOn, its Sydney date), until the next one shows;
//   later    otherwise, with nextDate.
// opts.user: only the rules given to that person or to a department they belong to.
// Returns [{id, title, repeatText, state, dueDate, doneOn, nextDate, taskId}].
function rulesFor(db, today, { kind = "", user = null } = {}) {
  const rows = db
    .prepare("SELECT * FROM recurring_tasks WHERE deleted_at IS NULL AND active = 1 AND COALESCE(kind, '') = ? ORDER BY id")
    .all(kindOf({ kind }));
  const occ = (table) =>
    db.prepare(
      `SELECT o.task_id, o.due_date AS occ_due, t.due_date, t.status, t.done_at FROM recurring_occurrences o
         JOIN ${table} t ON t.id = o.task_id WHERE o.recurring_id = ? ORDER BY COALESCE(t.due_date, o.due_date), o.id`
    );
  const personOcc = occ("tasks");
  const deptOcc = occ("dept_tasks");
  const out = [];
  for (const r of rows) {
    if (user) {
      const mine = r.assignee_id != null ? Number(r.assignee_id) === Number(user.id) : teamTasks.isMember(user, r.dept);
      if (!mine) continue;
    }
    const list = (r.assignee_id != null ? personOcc : deptOcc).all(r.id).filter((o) => o.status !== "cancelled");
    const made = new Set(db.prepare("SELECT due_date FROM recurring_occurrences WHERE recurring_id = ?").all(r.id).map((o) => o.due_date));
    const open = list.filter((o) => o.status === "open");
    const done = list.filter((o) => o.status === "done").sort((a, b) => (a.done_at < b.done_at ? 1 : -1));
    const next = dueDates(r, today, addDays(today, 3 * 366)).find((d) => !made.has(d)) || null;
    const lead = Number(r.lead_days) || 0;
    const slot = { id: r.id, title: r.title, repeatText: repeatWords(r), state: "later", dueDate: null, doneOn: null, nextDate: next, taskId: null };
    const late = open.find((o) => (o.due_date || o.occ_due) < today);
    if (late) {
      Object.assign(slot, { state: "overdue", dueDate: late.due_date || late.occ_due, taskId: late.task_id });
    } else if (open.length) {
      Object.assign(slot, { state: "due", dueDate: open[0].due_date || open[0].occ_due, taskId: open[0].task_id });
    } else if (next && addDays(next, -lead) <= today) {
      Object.assign(slot, { state: "due", dueDate: next });
    } else if (done.length) {
      Object.assign(slot, { state: "done", doneOn: done[0].done_at ? sydneyToday(new Date(done[0].done_at)) : null, taskId: done[0].task_id });
    }
    out.push(slot);
  }
  return out;
}

module.exports = {
  DEPTS,
  SYSTEM_LABEL,
  rulesFor,
  repeatWords,
  list,
  get,
  create,
  update,
  setActive,
  remove,
  run,
  start,
  dueDates,
  plannerItems,
  layerOf: (dept) => (DEPTS[dept] ? DEPTS[dept].layer : null),
  validDate,
};
