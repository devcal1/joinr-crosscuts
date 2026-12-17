// Job % complete (Todd, 2026-12-06; docs/plans/invoices-tab-plan.md section 2): "stage plus steps".
//
// Each pipeline stage has a from/to (the table below, editable on Admin > Users and settings, kept
// as the setting jobs.progress_table). A stage without steps sits at its from. Three stages fill
// across their range:
//   Projects  by the project steps done: drawn, check measured, nested, an order list finalised
//   Ordering  by the share of live order lines ordered or received
//   On board  by the furthest production stage reached, over the stages that apply (stagesFor)
// Lost has no bar and reads "Lost". Archived is 100 when the job was complete or invoiced before
// (completed_date, or a job.stage audit row to complete or invoiced), otherwise no bar.
// "Never goes back within a stage": production counts the furthest stage ever recorded, and the
// order list counts once any revision was finalised (later edits do not take the 5% away).
//
// forRows() is batched for lists: a few grouped queries, not one per job.
// Every function takes db first; nothing here requires ../db.
const settings = require("./settings");
const production = require("./production");
const jobstage = require("./jobstage");
const { bad } = require("./httperror");

const SETTING_KEY = "jobs.progress_table";

// The pipeline stages in order, with labels (the front end's shared list is public/jobprogress.js).
const STAGES = [
  { key: "quoted", label: "Quoted" },
  { key: "won", label: "Won" },
  { key: "projects", label: "Projects", ranged: true },
  { key: "ordering", label: "Ordering", ranged: true },
  { key: "ready_to_cut", label: "Ready to cut" },
  { key: "on_board", label: "On board", ranged: true },
  { key: "complete", label: "Complete" },
  { key: "invoiced", label: "Invoiced" },
];
const KEYS = STAGES.map((s) => s.key);

const DEFAULT_TABLE = {
  quoted: { from: 5, to: 5 },
  won: { from: 10, to: 10 },
  projects: { from: 15, to: 35 },
  ordering: { from: 40, to: 60 },
  ready_to_cut: { from: 65, to: 65 },
  on_board: { from: 70, to: 90 },
  complete: { from: 95, to: 95 },
  invoiced: { from: 100, to: 100 },
};

const PROJECT_STEPS = ["drawn", "check_measured", "nested"]; // plus the order list: 4 in all
const CHUNK = 500;

const isPct = (n) => Number.isInteger(n) && n >= 0 && n <= 100;

// Validates a table ({stage: {from, to}} for every stage). Returns the clean copy, or throws an
// HttpError 400 whose message is fit for the user. Fixed stages take from = to.
function validate(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw bad("The table must be an object");
  const out = {};
  let prevTo = 0;
  for (const s of STAGES) {
    const v = input[s.key];
    if (!v || typeof v !== "object") throw bad(`${s.label}: a value is required`);
    const from = v.from;
    const to = s.ranged ? v.to : v.from;
    if (!isPct(from) || !isPct(to)) throw bad(`${s.label}: use whole numbers from 0 to 100`);
    if (to < from) throw bad(`${s.label}: "to" must not be below "from"`);
    if (from < prevTo) throw bad(`${s.label} must not start below the stage before it`);
    out[s.key] = { from, to };
    prevTo = to;
  }
  return out;
}

// The table in force: the stored setting when it is valid, else the defaults.
function table(db) {
  const raw = settings.get(db, SETTING_KEY);
  if (raw) {
    try {
      return validate(JSON.parse(raw));
    } catch (e) {
      /* a bad stored value falls back to the defaults */
    }
  }
  return JSON.parse(JSON.stringify(DEFAULT_TABLE));
}

function setTable(db, req, input) {
  const clean = validate(input);
  settings.set(db, SETTING_KEY, JSON.stringify(clean), req);
  return clean;
}

// The stage the % is read from: lead counts as quoted; design_ordering as Projects or Ordering.
function progressStage(row) {
  const s = jobstage.pipelineStage(row);
  return s === "lead" ? "quoted" : s;
}

function chunks(ids) {
  const out = [];
  for (let i = 0; i < ids.length; i += CHUNK) out.push(ids.slice(i, i + CHUNK));
  return out;
}

function grouped(db, ids, sqlFor, each) {
  for (const part of chunks(ids)) {
    const marks = part.map(() => "?").join(",");
    for (const r of db.prepare(sqlFor(marks)).all(...part)) each(r);
  }
}

// The facts the % needs, for the rows that need them: {steps, lists, orders, prod, wasDone}.
function factsFor(db, rows) {
  const byStage = (keys) => rows.filter((r) => keys.includes(progressStage(r))).map((r) => Number(r.id));
  const projIds = byStage(["projects"]);
  const ordIds = byStage(["ordering"]);
  const boardIds = byStage(["on_board"]);
  const archIds = rows.filter((r) => progressStage(r) === "archived" && !r.completed_date).map((r) => Number(r.id));

  const steps = new Map();
  const lists = new Set();
  if (projIds.length) {
    grouped(
      db,
      projIds,
      (m) => `SELECT job_id, COUNT(DISTINCT step) AS n FROM job_steps
               WHERE job_id IN (${m}) AND step IN ('drawn','check_measured','nested') GROUP BY job_id`,
      (r) => steps.set(Number(r.job_id), Number(r.n) || 0)
    );
    grouped(
      db,
      projIds,
      (m) => `SELECT DISTINCT job_id FROM project_order_lists WHERE job_id IN (${m})`,
      (r) => lists.add(Number(r.job_id))
    );
  }
  const orders = new Map();
  if (ordIds.length) {
    grouped(
      db,
      ordIds,
      (m) => `SELECT job_id, COUNT(*) AS total,
                     SUM(CASE WHEN status IN ('ordered','received') THEN 1 ELSE 0 END) AS ordered
                FROM orders WHERE job_id IN (${m}) AND status <> 'cancelled' AND deleted_at IS NULL GROUP BY job_id`,
      (r) => orders.set(Number(r.job_id), { total: Number(r.total) || 0, ordered: Number(r.ordered) || 0 })
    );
  }
  const prod = new Map(); // jobId -> Set of production stages ever recorded
  if (boardIds.length) {
    const add = (r) => {
      const id = Number(r.job_id);
      if (!prod.has(id)) prod.set(id, new Set());
      prod.get(id).add(r.stage);
    };
    grouped(db, boardIds, (m) => `SELECT DISTINCT job_id, stage FROM production_stages WHERE job_id IN (${m})`, add);
    grouped(
      db,
      boardIds,
      (m) => `SELECT DISTINCT job_id, stage FROM production_days WHERE job_id IN (${m}) AND stage IS NOT NULL`,
      add
    );
  }
  const wasDone = new Set();
  if (archIds.length) {
    const asText = archIds.map(String);
    grouped(
      db,
      asText,
      (m) => `SELECT DISTINCT entity_id FROM audit_log
               WHERE entity_type = 'job' AND action = 'job.stage' AND entity_id IN (${m})
                 AND json_valid(after_json) AND json_extract(after_json, '$.stage') IN ('complete','invoiced')`,
      (r) => wasDone.add(Number(r.entity_id))
    );
  }
  return { steps, lists, orders, prod, wasDone };
}

const NONE = (label, stage) => ({ percentComplete: null, percentLabel: label, percentStage: stage, percentWithin: null });

function computeOne(row, facts, t) {
  const stage = progressStage(row);
  const id = Number(row.id);
  if (stage === "lost") return NONE(row.cancelled_at ? "Cancelled" : "Lost", "lost");
  if (stage === "archived") {
    if (row.completed_date || facts.wasDone.has(id)) {
      return { percentComplete: 100, percentLabel: null, percentStage: "archived", percentWithin: 1 };
    }
    return NONE(null, "archived");
  }
  const range = t[stage];
  if (!range) return NONE(null, stage);
  let share = 1; // stages without steps sit at their from (= to)
  if (stage === "projects") {
    const n = (facts.steps.get(id) || 0) + (facts.lists.has(id) ? 1 : 0);
    share = Math.min(n, PROJECT_STEPS.length + 1) / (PROJECT_STEPS.length + 1);
  } else if (stage === "ordering") {
    const o = facts.orders.get(id);
    share = o && o.total ? Math.min(o.ordered / o.total, 1) : 0;
  } else if (stage === "on_board") {
    const applies = production.stagesFor(row);
    const seen = facts.prod.get(id);
    let furthest = -1;
    if (seen) applies.forEach((s, i) => { if (seen.has(s)) furthest = i; });
    share = applies.length ? (furthest + 1) / applies.length : 0;
  }
  const ranged = range.to > range.from;
  const pct = ranged ? Math.round(range.from + (range.to - range.from) * share) : range.from;
  return { percentComplete: pct, percentLabel: null, percentStage: stage, percentWithin: ranged ? share : 1 };
}

// Map jobId -> {percentComplete (0..100 or null for no bar), percentLabel ("Lost" or null),
// percentStage (the stage it is read from), percentWithin (0..1, how far through that stage's range)}.
// rows are jobs rows (snake_case: id, stage, sent_to_ordering_at, is_two_pac, benchtop, completed_date, cancelled_at).
function forRows(db, rows) {
  const out = new Map();
  const list = (rows || []).filter((r) => r && r.id != null);
  if (!list.length) return out;
  const t = table(db);
  const facts = factsFor(db, list);
  for (const r of list) out.set(Number(r.id), computeOne(r, facts, t));
  return out;
}

// The same for job ids: loads the rows first (two queries in all, plus the facts).
function forIds(db, ids) {
  const clean = [...new Set((ids || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  const rows = [];
  grouped(
    db,
    clean,
    (m) => `SELECT id, stage, sent_to_ordering_at, is_two_pac, benchtop, completed_date, cancelled_at FROM jobs WHERE id IN (${m})`,
    (r) => rows.push(r)
  );
  return forRows(db, rows);
}

// Just the two public fields, for adding to an API object.
function fields(p) {
  return p ? { percentComplete: p.percentComplete, percentLabel: p.percentLabel } : { percentComplete: null, percentLabel: null };
}

module.exports = { SETTING_KEY, STAGES, KEYS, DEFAULT_TABLE, validate, table, setTable, forRows, forIds, fields, progressStage };
