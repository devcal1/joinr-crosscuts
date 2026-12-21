// The Joinr revision guard (0.2.42, docs/plans/joinr-revision-guard-plan.md, approved by Todd 2026-12-09).
//
// A job tied to a Joinr quote is OUT OF STEP when either:
//   A. 'revision': the quote family's record holds a won revision (joinr_intake.quote_id) other than
//      the one the job was built from (jobs.joinr_quote_id);
//   B. 'not_won':  the quote isn't won in Joinr any more (ready, sent, lost or deleted).
// It is worked out live from the two rows, here only, so it can't drift. A job with no decided intake
// record (accepted or linked) is never out of step. A value difference alone is not counted.
//
// While a job is out of step, ordering and invoicing are refused (409) by the lib functions that do
// them (orders.updateLine/markOrderedMany, materials.toOrders, stone.send, invoices.issue,
// followup.markSent, invoiceemail.send), unless a users.admin holder has gone ahead anyway: the
// override holds only while the record's revision and status are the ones it was given against.
//
// This file requires nothing that requires it back at load time (orders, invoices and materials
// call it); Use revision's helpers are required inside the functions.
const audit = require("./audit");
const { HttpError, bad, conflict, notFound, can } = require("./httperror");
const { nowIso } = require("./time");

const REASON_MAX = 300;

const REC_SQL = `SELECT id, job_id, quote_id, quote_number, joinr_status, last_event, payload, changed
  FROM joinr_intake WHERE job_id = ? AND state IN ('accepted','linked') ORDER BY id DESC LIMIT 1`;
const JOB_SQL = `SELECT j.id, j.name, j.value_cents, j.joinr_quote_id, j.joinr_revision, j.joinr_won_at, j.joinr_applied_at,
    j.joinr_override_quote_id, j.joinr_override_status, j.joinr_override_by, j.joinr_override_at, j.joinr_override_reason,
    u.display_name AS override_name
  FROM jobs j LEFT JOIN users u ON u.id = j.joinr_override_by WHERE j.id = ?`;

function parse(payload) {
  try {
    const p = JSON.parse(payload);
    return p && typeof p === "object" && !Array.isArray(p) ? p : {};
  } catch (_) {
    return {};
  }
}

// What the record says about the revision it holds. status is 'deleted' for a deleted quote, so an
// override given before a deletion no longer matches.
function facts(rec) {
  const p = parse(rec.payload);
  const deleted = rec.last_event === "deleted" || (typeof p.deletedAt === "string" && p.deletedAt !== "");
  const status = deleted ? "deleted" : String(rec.joinr_status || "");
  return {
    quoteId: rec.quote_id,
    revision: Number.isSafeInteger(p.revision) ? p.revision : null,
    wonAt: typeof p.wonAt === "string" ? p.wonAt : null,
    valueCents: Number.isInteger(p.valueIncGstCents) && p.valueIncGstCents >= 0 ? p.valueIncGstCents : null,
    status,
    live: status === "won",
  };
}

function revisionText(n) {
  return n == null ? "a new revision" : `revision ${n}`;
}

// The state of one job, from its row (JOB_SQL) and its latest decided record (REC_SQL), either may be null.
function compute(job, rec) {
  const base = {
    jobId: job ? job.id : null,
    linked: false,
    outOfStep: false,
    reason: null,
    heldQuoteId: job ? job.joinr_quote_id || null : null,
    heldRevision: job && job.joinr_revision != null ? Number(job.joinr_revision) : null,
    heldWonAt: job ? job.joinr_won_at || null : null,
    appliedAt: job ? job.joinr_applied_at || null : null,
    joinrQuoteId: null,
    joinrRevision: null,
    wonRevision: null,
    joinrStatus: null,
    intakeId: null,
    override: null,
    blocked: false,
    message: null,
  };
  if (!job || !rec) return base;
  const f = facts(rec);
  const s = { ...base, linked: true, joinrQuoteId: f.quoteId, joinrRevision: f.revision, joinrStatus: f.status, intakeId: rec.id };
  s.wonRevision = f.live ? f.revision : null;
  if (!f.live) s.reason = "not_won";
  else if (job.joinr_quote_id !== f.quoteId) s.reason = "revision";
  s.outOfStep = s.reason !== null;
  if (!s.outOfStep) return s;
  const name = job.name || "this job";
  s.message =
    s.reason === "revision"
      ? `The quote for ${name} changed in Joinr (${revisionText(f.revision)} is won). Use ${revisionText(f.revision)} on the job page first.`
      : f.status === "cancelled"
        ? `The quote for ${name} was revised in Joinr (this version was cancelled). Win the new revision in Joinr (or reinstate this one), or move this job to Lost.`
        : `The quote for ${name} isn't won in Joinr (it's ${f.status || "unknown"}). Mark the right revision won in Joinr, or move this job to Lost.`;
  const valid =
    job.joinr_override_at != null && job.joinr_override_quote_id === f.quoteId && job.joinr_override_status === f.status;
  if (valid) {
    s.override = {
      by: job.joinr_override_by,
      name: job.override_name || null,
      at: job.joinr_override_at,
      reason: job.joinr_override_reason || "",
    };
  }
  s.blocked = !valid;
  return s;
}

function latestRecord(db, jobId) {
  return db.prepare(REC_SQL).get(jobId) || null;
}

function jobRow(db, jobId) {
  return db.prepare(JOB_SQL).get(jobId) || null;
}

// {outOfStep, reason, heldRevision, wonRevision, joinrStatus, intakeId, override, blocked, ...}.
function stateFor(db, jobId) {
  const id = Number(jobId);
  if (!Number.isInteger(id) || id <= 0) return compute(null, null);
  const job = jobRow(db, id);
  return compute(job, job ? latestRecord(db, id) : null);
}

// job id -> state, for every job tied to a decided record (the Jobs list and the Pipeline tiles).
function mapForJobs(db) {
  const rows = db
    .prepare(
      `SELECT i.id, i.job_id, i.quote_id, i.quote_number, i.joinr_status, i.last_event, i.payload, i.changed
         FROM joinr_intake i
        WHERE i.state IN ('accepted','linked') AND i.job_id IS NOT NULL
          AND i.id = (SELECT MAX(i2.id) FROM joinr_intake i2 WHERE i2.job_id = i.job_id AND i2.state IN ('accepted','linked'))`
    )
    .all();
  const out = new Map();
  for (const rec of rows) {
    const job = jobRow(db, rec.job_id);
    if (job) out.set(Number(rec.job_id), compute(job, rec));
  }
  return out;
}

const ADMIN_TAIL = " An admin can go ahead anyway from the job page.";

// Refuses (409) while the job is out of step with no override. A job id of null (a stock line) passes.
function assertJob(db, jobId) {
  if (jobId == null) return;
  const s = stateFor(db, jobId);
  if (s.blocked) throw conflict(s.message + ADMIN_TAIL, { joinrOutOfStep: [{ jobId: s.jobId, reason: s.reason }] });
}

// As assertJob for lines from several jobs: refuses if any is out of step, naming every one.
function assertJobs(db, jobIds) {
  const ids = [...new Set((jobIds || []).filter((id) => id != null).map(Number))];
  const blocked = ids.map((id) => stateFor(db, id)).filter((s) => s.blocked);
  if (!blocked.length) return;
  const extra = { joinrOutOfStep: blocked.map((s) => ({ jobId: s.jobId, reason: s.reason })) };
  if (blocked.length === 1) throw conflict(blocked[0].message + ADMIN_TAIL, extra);
  const names = blocked.map((s) => (jobRow(db, s.jobId) || {}).name || `job ${s.jobId}`);
  const list = names.length === 2 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  throw conflict(
    `The quotes for ${list} changed in Joinr, so those jobs are out of step. Bring each job into step on its job page first.` + ADMIN_TAIL,
    extra
  );
}

// Accept, Link and the automatic decision: the job is built from the record's revision (in the caller's transaction).
function markApplied(db, jobId, intakeId) {
  const rec = db.prepare("SELECT id, quote_id, joinr_status, last_event, payload FROM joinr_intake WHERE id = ?").get(intakeId);
  if (!rec) return;
  const f = facts(rec);
  db.prepare("UPDATE jobs SET joinr_quote_id = ?, joinr_revision = ?, joinr_won_at = ?, joinr_applied_at = ? WHERE id = ?").run(
    f.quoteId,
    f.revision,
    f.wonAt,
    nowIso(),
    jobId
  );
}

// ---- Use revision N (plan section 5) --------------------------------------------------------------

function requireJob(db, jobId) {
  const id = Number(jobId);
  const job = Number.isInteger(id) && id > 0 ? db.prepare("SELECT * FROM jobs WHERE id = ?").get(id) : null;
  if (!job) throw notFound();
  return job;
}

const KIND_LABEL = { deposit: "Deposit", progress: "Progress", final: "Final", extra: "Extra" };

// Invoices already issued (or paid) on the job: Use revision never changes them.
function issuedInvoices(db, jobId, showValue) {
  return db
    .prepare(
      `SELECT id, kind, number, issue_date, total_cents, contract_value_cents, status FROM invoices
        WHERE job_id = ? AND status IN ('issued','paid') ORDER BY issue_date IS NULL, issue_date, id` // 0.2.64: dates not known (MYOB catch-up) last
    )
    .all(jobId)
    .map((r) => ({
      id: r.id,
      kind: r.kind,
      label: KIND_LABEL[r.kind] || r.kind,
      number: r.number,
      issueDate: r.issue_date,
      status: r.status,
      totalCents: showValue ? r.total_cents : null,
      contractValueCents: showValue ? r.contract_value_cents : null,
    }));
}

// GET .../joinr/use-revision: what pressing Use revision N would do, for the confirm.
function revisionPreview(db, req, jobId) {
  const job = requireJob(db, jobId);
  const s = stateFor(db, job.id);
  const rec = s.linked ? latestRecord(db, job.id) : null;
  const f = rec ? facts(rec) : null;
  const showValue = can(req, "jobs.value");
  const valueChanges = !!f && f.valueCents != null && f.valueCents !== job.value_cents;
  return {
    state: s,
    available: s.reason === "revision",
    fromRevision: s.heldRevision,
    toRevision: f ? f.revision : null,
    toQuoteId: f ? f.quoteId : null,
    valueChanges: showValue ? valueChanges : null,
    needsValue: valueChanges && !showValue,
    oldValueCents: showValue ? job.value_cents : null,
    newValueCents: showValue && f ? f.valueCents : null,
    issued: issuedInvoices(db, job.id, showValue),
  };
}

// The job is now built from the record's revision `f` (facts()): it remembers the revision, and any
// override (given against the old state) ends. In the caller's transaction. Use revision N and, since
// 0.2.65, the Changed in Joinr choice (lib/joinrchoose.js) when Joinr is taken for the value or Materials.
function applyRevision(db, jobId, f, now) {
  db.prepare(
    `UPDATE jobs SET joinr_quote_id = ?, joinr_revision = ?, joinr_won_at = ?, joinr_applied_at = ?,
            joinr_override_quote_id = NULL, joinr_override_status = NULL, joinr_override_by = NULL,
            joinr_override_at = NULL, joinr_override_reason = NULL, updated_at = ?
      WHERE id = ?`
  ).run(f.quoteId, f.revision, f.wonAt, now, now, jobId);
}

// POST .../joinr/use-revision {quoteId?}: brings the job into step with the won revision, in one
// transaction: value (needs jobs.value when it changes), Materials (the Update materials from Joinr
// merge), drawers, then the job remembers the revision and the Changed in Joinr flag clears.
function useRevision(db, req, jobId, body) {
  const b = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  if (b.quoteId !== undefined && b.quoteId !== null && typeof b.quoteId !== "string") throw bad("quoteId must be text");
  const materials = require("./materials");
  const invoices = require("./invoices");
  const joinrQuote = require("./joinr-quote");
  return db.transaction(() => {
    const job = requireJob(db, jobId);
    const s = stateFor(db, job.id);
    if (!s.linked) throw conflict("This job isn't tied to a Joinr quote");
    if (s.reason === "not_won") throw conflict(s.message);
    if (s.reason !== "revision") throw conflict("This job is already in step with Joinr");
    const rec = latestRecord(db, job.id);
    const f = facts(rec);
    if (b.quoteId && b.quoteId !== f.quoteId) throw conflict("Joinr changed again since you looked. Reload the page and check.");
    const valueChanges = f.valueCents != null && f.valueCents !== job.value_cents;
    if (valueChanges && !can(req, "jobs.value")) {
      throw new HttpError(403, "The job value changes with this revision. Ask someone who can see prices to use it.");
    }
    const now = nowIso();
    if (valueChanges) {
      db.prepare("UPDATE jobs SET value_cents = ?, updated_at = ? WHERE id = ?").run(f.valueCents, now, job.id);
      invoices.onValueSet(db, job.id, req);
    }
    const snap = joinrQuote.latest(db, rec.id);
    const mat = materials.fillFromJoinr(db, job.id, rec.payload, req, { action: "material.joinr_update", quote: snap ? snap.quote : null });
    // 0.2.43 (Todd 2026-12-09): drawer grids are retired; the drawers are Materials lines (merged above).
    const dr = { created: [], refilled: [] };
    applyRevision(db, job.id, f, now);
    db.prepare("UPDATE joinr_intake SET changed = 0 WHERE id = ?").run(rec.id);
    const issued = issuedInvoices(db, job.id, true);
    audit.log(req, {
      action: "job.joinr_revision",
      entityType: "job",
      entityId: job.id,
      before: { quoteId: job.joinr_quote_id || null, revision: job.joinr_revision == null ? null : job.joinr_revision, valueCents: job.value_cents },
      after: {
        quoteId: f.quoteId,
        revision: f.revision,
        valueCents: valueChanges ? f.valueCents : job.value_cents,
        materials: mat,
        drawers: { created: dr.created.length, refilled: dr.refilled.length },
        issuedInvoices: issued.map((i) => i.number),
      },
    });
    return {
      state: stateFor(db, job.id),
      materials: mat,
      drawers: { created: dr.created.length, refilled: dr.refilled.length },
      issued: issuedInvoices(db, job.id, can(req, "jobs.value")),
    };
  })();
}

// POST .../joinr/override {reason}: a users.admin holder goes ahead anyway (plan section 4).
function override(db, req, jobId, body) {
  const b = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  if (typeof b.reason !== "string" || !b.reason.trim()) throw bad("Type a reason for going ahead");
  const reason = b.reason.trim();
  if (reason.length > REASON_MAX) throw bad(`The reason must be ${REASON_MAX} characters or fewer`);
  return db.transaction(() => {
    const job = requireJob(db, jobId);
    const s = stateFor(db, job.id);
    if (!s.outOfStep) throw conflict("This job is in step with Joinr; there is nothing to override");
    const now = nowIso();
    const by = req && req.user ? req.user.id : null;
    db.prepare(
      `UPDATE jobs SET joinr_override_quote_id = ?, joinr_override_status = ?, joinr_override_by = ?,
              joinr_override_at = ?, joinr_override_reason = ?, updated_at = ? WHERE id = ?`
    ).run(s.joinrQuoteId, s.joinrStatus, by, now, reason, now, job.id);
    audit.log(req, {
      action: "job.joinr_override",
      entityType: "job",
      entityId: job.id,
      before: s.override ? { reason: s.override.reason, at: s.override.at } : null,
      after: { reason, why: s.reason, quoteId: s.joinrQuoteId, revision: s.joinrRevision, status: s.joinrStatus },
    });
    return stateFor(db, job.id);
  })();
}

module.exports = {
  REASON_MAX,
  stateFor,
  mapForJobs,
  assertJob,
  assertJobs,
  markApplied,
  applyRevision,
  latestRecord,
  issuedInvoices,
  facts,
  revisionPreview,
  useRevision,
  override,
};
