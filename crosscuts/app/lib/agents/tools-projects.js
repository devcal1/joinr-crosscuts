// The Ordering helper's Projects read tools (Release 1.1, Todd 2026-12-07: one helper for Ordering and
// Projects; docs/plans/agents-contracts.md "Release 1.1: Projects").
//
// The same rules as tools-ordering.js: each tool wraps the lib/ functions the Pipeline, job and project
// pages use, runs as the person asking, and is offered only when they hold one of its keys (the keys
// those pages use). Results pass through the same strip() fence, with one difference: the money key
// here is jobs.value (the job value, as the job page shows it), not stock.order.
const projectjobs = require("../projectjobs");
const projectsteps = require("../projectsteps");
const jobstage = require("../jobstage");
const jobnotes = require("../jobnotes");
const jobprogress = require("../jobprogress");
const completion = require("../completion");
const handoffs = require("../handoffs");
const jobsearch = require("../jobsearch");
const { HttpError } = require("../httperror");
const { sydneyToday } = require("../time");
const { strip, has } = require("./tools-ordering");

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const LIVE_STORED = ["won", "design_ordering", "ready_to_cut", "on_board"];
const SHOWN = ["quoted", "won", "projects", "ordering", "ready_to_cut", "on_board"];
const FINISHED = ["complete", "invoiced", "archived", "lost"];
const NOTES_SHOWN = 15;

function int(v, name) {
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n < 1) throw new HttpError(400, `${name} must be a positive whole number`);
  return n;
}

function str(v, max = 200) {
  return typeof v === "string" ? v.trim().slice(0, max) : undefined;
}

function day(v, name) {
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v !== "string" || !DATE.test(v)) throw new HttpError(400, `${name} must be a date (YYYY-MM-DD)`);
  return v;
}

const obj = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });

const OWNER_JOIN = `SELECT j.*, u.display_name AS owner_name FROM jobs j LEFT JOIN users u ON u.id = j.project_owner_id`;

function jobOr400(db, jobId) {
  const j = db.prepare(`${OWNER_JOIN} WHERE j.id = ?`).get(jobId);
  if (!j) throw new HttpError(400, `There is no job ${jobId}`);
  return j;
}

// One job row as a short card for lists. value only for jobs.value (strip drops valueCents otherwise).
function brief(j, progress) {
  const p = progress ? progress.get(Number(j.id)) : null;
  return {
    jobId: j.id,
    name: j.name,
    jobNumber: j.job_number || null,
    quoteNumber: j.quote_number || null,
    client: j.client_name || null,
    siteAddress: j.site_address || null,
    stage: jobstage.pipelineStage(j),
    owner: j.project_owner_id == null ? null : { id: j.project_owner_id, name: j.owner_name || null },
    requestedInstall: j.requested_install_date || null,
    promisedInstall: j.promised_install_date || null,
    percentComplete: p ? p.percentComplete : null,
    valueCents: j.value_cents == null ? null : j.value_cents,
  };
}

const marksText = (marks) => (marks || []).map((m) => `${m.mark}${m.done ? "" : " (not yet)"}`).join(", ");

function linesOut(lines) {
  return (lines || []).map((l) => ({
    lineId: l.id,
    section: l.section,
    name: l.name,
    qty: l.qty,
    unit: l.unit,
    colour: l.colour,
    finish: l.finish,
    brand: l.brand,
    code: l.code,
    supplier: l.supplier,
    notes: l.notes || null,
    origin: l.origin,
    ordered: l.ordered,
    orderStatus: l.orderStatus,
  }));
}

const TOOLS = [
  {
    name: "active_jobs",
    description:
      "The live jobs on the Pipeline, Won through On board (Quoted only if includeQuoted), each with stage, project owner, step marks (D drawn, CM check measured, N nested, O order list ready), ordering progress, requested and promised install dates, % complete and whether it is installed waiting for confirm complete. Filter by stage, ownerId, noOwner or mine.",
    keys: ["jobs.view"],
    input_schema: obj({
      stage: { type: "string", enum: SHOWN },
      ownerId: { type: "integer" },
      noOwner: { type: "boolean" },
      mine: { type: "boolean", description: "Only jobs the person asking owns" },
      includeQuoted: { type: "boolean" },
    }),
    run: ({ db, req }, i) => {
      const stored = [...LIVE_STORED, ...(i.includeQuoted || i.stage === "quoted" ? ["quoted", "lead"] : [])];
      let rows = db
        .prepare(`${OWNER_JOIN} WHERE j.archived = 0 AND j.stage IN (${stored.map(() => "?").join(",")}) ORDER BY j.name COLLATE NOCASE, j.id`)
        .all(...stored);
      if (i.stage) rows = rows.filter((j) => (jobstage.pipelineStage(j) === "lead" ? "quoted" : jobstage.pipelineStage(j)) === i.stage);
      if (i.ownerId) rows = rows.filter((j) => j.project_owner_id === int(i.ownerId, "ownerId"));
      if (i.noOwner === true) rows = rows.filter((j) => j.project_owner_id == null);
      if (i.mine === true) rows = rows.filter((j) => j.project_owner_id === req.user.id);
      const progress = jobprogress.forRows(db, rows);
      const out = rows.map((j) => {
        const facts = projectsteps.tileFacts(db, j);
        const ordering = handoffs.boardOrdering(db, j) ? projectsteps.orderingOf(db, j.id) : facts && facts.ordering;
        return {
          ...brief(j, progress),
          steps: facts ? marksText(facts.marks) : null,
          ordering: ordering ? `${ordering.ordered}/${ordering.total} ordered${ordering.latestEta ? `, latest due ${ordering.latestEta}` : ""}` : null,
          onBoardOrdering: handoffs.boardOrdering(db, j) || undefined,
          awaitingConfirmComplete: completion.awaitingConfirm(j) || undefined,
        };
      });
      const counts = {};
      for (const j of out) counts[j.stage] = (counts[j.stage] || 0) + 1;
      return { counts, jobs: out };
    },
  },
  {
    name: "project_status",
    description:
      "One job's project status: stage, owner, the steps (who ticked each and when), check measure bookings, hours quoted vs days booked on the board, % complete, the order list state (finalised revision, changed since, sent), what it is waiting on, counts of materials and hardware lines, lines missing a supplier, quantity or colour (boards, edging, doors, benchtops and handles need a colour before sending), project notes and the latest job notes.",
    keys: ["jobs.view"],
    input_schema: obj({ jobId: { type: "integer" } }, ["jobId"]),
    run: ({ db, req }, i) => {
      const jobId = int(i.jobId, "jobId");
      const row = jobOr400(db, jobId);
      const s = projectjobs.summary(db, jobId);
      const facts = projectsteps.marksOf(db, jobId);
      const shown = jobstage.pipelineStage(row);
      const notes = jobnotes.list(db, req, jobId);
      return {
        job: {
          ...brief(row, jobprogress.forRows(db, [row])),
          wonDate: row.won_date || null,
          completedDate: row.completed_date || null,
          installedDate: row.installed_date || null,
          sentToOrderingAt: row.sent_to_ordering_at || null,
          awaitingConfirmComplete: completion.awaitingConfirm(row),
        },
        waitingOn: projectsteps.waitingOn(db, row, facts),
        steps: s.steps,
        marks: marksText(s.marks),
        checkMeasures: s.checkMeasures,
        hours: {
          quotedFactoryHours: s.hours.quotedFactoryMin == null ? null : Math.round(s.hours.quotedFactoryMin / 6) / 10,
          quotedInstallHours: s.hours.quotedInstallMin == null ? null : Math.round(s.hours.quotedInstallMin / 6) / 10,
          bookedPersonDays: s.hours.booked,
        },
        orderList: {
          current: s.orderList.current,
          changedSinceCurrent: s.orderList.changed,
          ready: !!(s.orderList.current && !s.orderList.changed),
          revisions: s.orderList.revisions,
        },
        ordering: ["ordering", "ready_to_cut", "on_board"].includes(shown) ? projectsteps.orderingOf(db, jobId) : null,
        materialsLines: s.materials.length,
        hardwareLines: s.hardware.length,
        leftOutOfOrder: s.notInOrder.length,
        linesMissingSupplierOrQuantity: s.problems,
        projectNotes: s.job.projectNotes || null,
        jobNotes: notes.slice(0, NOTES_SHOWN).map((n) => ({ at: n.createdAt, by: n.author.name, body: n.body })),
        moreJobNotes: notes.length > NOTES_SHOWN ? notes.length - NOTES_SHOWN : undefined,
      };
    },
  },
  {
    name: "project_lines",
    description:
      "A job's project page lines with their ids: materials (colour, finish, supplier) and hardware and handles (brand, code, supplier), lines left out of the order, and lines missing a supplier, quantity or colour (boards, edging, doors, benchtops and handles need one before sending). Use the lineId to propose a change to a line.",
    keys: ["jobs.view"],
    input_schema: obj({ jobId: { type: "integer" } }, ["jobId"]),
    run: ({ db }, i) => {
      const jobId = int(i.jobId, "jobId");
      jobOr400(db, jobId);
      const s = projectjobs.summary(db, jobId);
      return {
        job: { jobId, name: s.job.name },
        sections: s.sections.map((x) => x.id),
        materials: linesOut(s.materials),
        hardware: linesOut(s.hardware),
        leftOutOfOrder: linesOut(s.notInOrder),
        missingSupplierOrQuantity: s.problems,
      };
    },
  },
  {
    name: "past_jobs",
    description:
      "Finished jobs (Complete, Invoiced, Archived or Lost) by words (name, job number, quote number, client or address) and/or a date range on the completed date (or installed or won date when there is none). Newest first, at most 50. Give at least words or a date.",
    keys: ["jobs.view"],
    input_schema: obj({
      q: { type: "string", description: "Words to search for" },
      from: { type: "string", description: "YYYY-MM-DD" },
      to: { type: "string", description: "YYYY-MM-DD" },
      stage: { type: "string", enum: FINISHED },
    }),
    run: ({ db }, i) => {
      const typed = jobsearch.words(str(i.q) || "");
      const from = day(i.from, "from");
      const to = day(i.to, "to");
      if (!typed.length && !from && !to) throw new HttpError(400, "Give some words or a date range");
      const stages = i.stage ? [i.stage] : FINISHED;
      const rows = db
        .prepare(`${OWNER_JOIN} WHERE (j.stage IN (${stages.map(() => "?").join(",")})${i.stage ? "" : " OR j.archived = 1"})`)
        .all(...stages);
      const when = (j) => j.completed_date || j.installed_date || j.won_date || (j.stage_changed_at ? sydneyToday(new Date(j.stage_changed_at)) : null);
      const hits = rows.filter((j) => {
        const hay = ` ${[j.name, j.job_number, j.quote_number, j.client_name, j.site_address].map(jobsearch.norm).filter(Boolean).join(" ")} `;
        if (typed.length && !typed.every((w) => hay.includes(w))) return false;
        const d = when(j);
        if (from && (!d || d < from)) return false;
        if (to && (!d || d > to)) return false;
        return true;
      });
      hits.sort((a, b) => String(when(b) || "").localeCompare(String(when(a) || "")) || b.id - a.id);
      const shown = hits.slice(0, 50);
      const progress = jobprogress.forRows(db, shown);
      return {
        total: hits.length,
        jobs: shown.map((j) => ({
          ...brief(j, progress),
          wonDate: j.won_date || null,
          installedDate: j.installed_date || null,
          completedDate: j.completed_date || null,
          jobType: j.job_type || null,
          benchtop: j.benchtop || null,
          twoPac: j.is_two_pac == null ? null : !!j.is_two_pac,
          sheets: j.sheet_count == null ? null : j.sheet_count,
        })),
      };
    },
  },
  {
    name: "jobs_without_owner",
    description: "Live jobs with no project owner yet (any stage before Complete), oldest stage change first.",
    keys: ["jobs.view"],
    input_schema: obj({}),
    run: ({ db }) => {
      const rows = db
        .prepare(
          `${OWNER_JOIN} WHERE j.project_owner_id IS NULL AND j.archived = 0
             AND j.stage NOT IN ('complete','invoiced','lost','archived','quoted','lead')
           ORDER BY j.stage_changed_at, j.id`
        )
        .all();
      const progress = jobprogress.forRows(db, rows);
      return rows.map((j) => ({ ...brief(j, progress), inStageSince: j.stage_changed_at || null }));
    },
  },
  {
    name: "check_measures",
    description: "Check measure bookings across jobs. status booked (default), done, cancelled or all; optional date range.",
    keys: ["jobs.view"],
    input_schema: obj({
      status: { type: "string", enum: ["booked", "done", "cancelled", "all"] },
      from: { type: "string", description: "YYYY-MM-DD" },
      to: { type: "string", description: "YYYY-MM-DD" },
    }),
    run: ({ db }, i) => {
      const where = [];
      const args = [];
      if ((i.status || "booked") !== "all") {
        where.push("c.status = ?");
        args.push(i.status || "booked");
      }
      const from = day(i.from, "from");
      const to = day(i.to, "to");
      if (from) {
        where.push("c.date >= ?");
        args.push(from);
      }
      if (to) {
        where.push("c.date <= ?");
        args.push(to);
      }
      return db
        .prepare(
          `SELECT c.id, c.job_id, c.date, c.time, c.host, c.notes, c.status, j.name, j.job_number
             FROM check_measures c JOIN jobs j ON j.id = c.job_id
            ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
            ORDER BY c.date, (c.time IS NULL), c.time, c.id LIMIT 300`
        )
        .all(...args)
        .map((c) => ({
          checkMeasureId: c.id,
          jobId: c.job_id,
          job: c.job_number ? `${c.name} (${c.job_number})` : c.name,
          date: c.date,
          time: c.time || null,
          host: c.host || null,
          notes: c.notes || null,
          status: c.status,
        }));
    },
  },
  {
    name: "my_projects",
    description: "My projects: the jobs the person asking owns, with step marks, order list revision, ordering and what each is waiting on. all: true shows every owner's (admins only).",
    keys: ["design.view"],
    input_schema: obj({ all: { type: "boolean" } }),
    run: ({ db, req }, i) => projectsteps.myProjects(db, req, { all: i.all === true }),
  },
  {
    name: "project_owners",
    description: "The people who can be a job's project owner (id and name), for proposing an owner.",
    keys: ["jobs.view"],
    input_schema: obj({}),
    run: ({ db }) => projectjobs.owners(db).map((o) => ({ id: o.id, name: o.name })),
  },
];

function toolsFor(req) {
  return TOOLS.filter((t) => has(req, t.keys));
}

async function run(tool, ctx, input) {
  const out = await tool.run(ctx, input || {});
  return strip(out, has(ctx.req, ["jobs.value"]));
}

module.exports = { TOOLS, toolsFor, run };
