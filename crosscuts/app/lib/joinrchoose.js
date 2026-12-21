// Changed in Joinr: choose the right version (0.2.65, docs/plans/joinr-choose-plan.md, approved by Todd
// 2026-12-21). Replaces the job page's plain Acknowledge with a Job / Joinr choice per difference.
//
//   choices(db, req, jobId)       GET  /api/job-records/:id/joinr/choices
//   choose(db, req, jobId, body)  POST /api/job-records/:id/joinr/choices {token, take: [field...], materials}
//   differsFor(db, user, jobId)   {count, labels} or null: the Quote tab's "Choose which is right" line
//
// The rows are lib/intake.js differences() (client, site, phone, email, value inc GST, sheets, two-pac,
// benchtop, job type) plus a Materials row when Joinr's lines differ (materials.joinrDifference).
//
// The revision (lib/joinrguard.js) under each choice, when a different revision is won (reason 'revision'):
//   - Joinr taken for the value or for Materials: the job is built from the won revision from now on
//     (joinrguard.applyRevision, as Use revision N does), so the guard comes back into step and the hold
//     lifts. When neither row is offered (Joinr's value and lines match the job's), taking any row, or
//     saving a table with no rows, does the same.
//   - Everything kept as the job (All job): the job stays on its old revision, still out of step, the hold
//     stays, exactly as Acknowledge did. Use revision N or an admin's Go ahead anyway still apply.
//   - A login without jobs.value can't bring the job into step while Joinr's value differs from the job's
//     (Use revision N refuses the same, 403); its other choices still save, and the answer says so.
// Not won or deleted (reason 'not_won'): no table; the page offers keep it (Acknowledge), Open in Joinr and
// Move to Lost, and POST refuses (409).
//
// Saving clears the Changed in Joinr flag (as Acknowledge does) and writes one audit row, job.joinr_choose,
// with what was taken (old and new) and what was kept. The Materials merge and the invoice hook write
// their own rows as they always do. A token from GET (a hash of the record's revision, status, event and
// payload) must come back with POST: if Joinr changed in between, 409.
const crypto = require("crypto");
const audit = require("./audit");
const intake = require("./intake");
const joinrguard = require("./joinrguard");
const { HttpError, bad, conflict, notFound, can } = require("./httperror");
const { nowIso } = require("./time");

const EVENT_KIND = { changed: "edited", won: "won", unwon: "unwon", deleted: "deleted" };
const FIELD_KEYS = new Set(["clientName", "siteAddress", "clientPhone", "clientEmail", "valueCents", "sheetCount", "isTwoPac", "benchtop", "jobType"]);
const SHORT = { clientName: "client", siteAddress: "site", clientPhone: "phone", clientEmail: "email", valueCents: "value", sheetCount: "sheets", isTwoPac: "two-pac", benchtop: "benchtop", jobType: "job type" };

function requireJob(db, jobId) {
  const id = Number(jobId);
  const job = Number.isInteger(id) && id > 0 ? db.prepare("SELECT * FROM jobs WHERE id = ?").get(id) : null;
  if (!job) throw notFound();
  return job;
}

function tokenOf(rec) {
  return crypto
    .createHash("sha256")
    .update([rec.id, rec.quote_id, rec.joinr_status, rec.last_event, rec.payload].map((v) => String(v == null ? "" : v)).join("\u0000"))
    .digest("hex")
    .slice(0, 24);
}

// Everything the choice is worked out from, read fresh (inside POST's transaction too).
function read(db, jobId) {
  const job = requireJob(db, jobId);
  const rec = joinrguard.latestRecord(db, job.id);
  if (!rec) return { job, rec: null };
  const state = joinrguard.stateFor(db, job.id);
  const f = joinrguard.facts(rec);
  const quote = intake.quoteOf(rec.payload, true);
  const rows = f.live ? intake.differences(quote, job, true) : [];
  let mat = null;
  if (f.live) {
    const snap = require("./joinr-quote").latest(db, rec.id);
    mat = require("./materials").joinrDifference(db, job.id, rec.payload, snap ? snap.quote : null);
  }
  return { job, rec, state, f, quote, rows, mat };
}

// GET: what the table shows. Values (the value row's figures, invoice totals) only to jobs.value holders;
// without it the value row is still there, locked to Job.
function choices(db, req, jobId) {
  const r = read(db, jobId);
  if (!r.rec) throw conflict("This job isn't tied to a Joinr quote");
  const showValue = can(req, "jobs.value");
  const { job, rec, state, f, quote } = r;
  const rows = r.rows.map((d) => {
    const row = { field: d.field, label: d.label, job: d.job, joinr: d.joinr };
    if (d.field === "valueCents" && !showValue) return { field: d.field, label: d.label, job: null, joinr: null, locked: true };
    return row;
  });
  return {
    jobId: job.id,
    intakeId: rec.id,
    token: tokenOf(rec),
    case: f.live ? "choose" : "gone",
    event: EVENT_KIND[rec.last_event] || "edited",
    joinrStatus: f.status,
    changed: !!rec.changed,
    rows,
    materials: r.mat ? { jobLines: r.mat.jobLines, editedLines: r.mat.editedLines, joinrLines: r.mat.joinrLines } : null,
    revision: {
      different: state.reason === "revision",
      from: state.heldRevision,
      to: f.revision,
      wonAt: f.wonAt,
    },
    guard: { outOfStep: state.outOfStep, reason: state.reason, blocked: state.blocked },
    issued: joinrguard.issuedInvoices(db, job.id, showValue).map((i) => ({
      number: i.number,
      kind: i.kind,
      label: i.label,
      issueDate: i.issueDate,
      totalCents: i.totalCents,
      contractValueCents: i.contractValueCents,
    })),
    url: quote.url,
    canValue: showValue,
  };
}

// POST: applies the choices in one transaction (see the top of this file).
function choose(db, req, jobId, body) {
  const b = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  if (typeof b.token !== "string" || !b.token) throw bad("token is required");
  if (b.take !== undefined && !Array.isArray(b.take)) throw bad("take must be a list of fields");
  const take = [...new Set(b.take || [])];
  for (const k of take) if (typeof k !== "string" || !FIELD_KEYS.has(k)) throw bad("take holds an unknown field");
  if (b.materials !== undefined && b.materials !== null && b.materials !== "joinr" && b.materials !== "job") throw bad("materials must be joinr or job");
  const canValue = can(req, "jobs.value");
  if (take.includes("valueCents") && !canValue) {
    throw new HttpError(403, "Taking the value from Joinr needs someone who can see prices.");
  }
  const invoices = require("./invoices");
  const materials = require("./materials");
  const joinrQuote = require("./joinr-quote");
  return db.transaction(() => {
    const r = read(db, jobId);
    if (!r.rec) throw conflict("This job isn't tied to a Joinr quote");
    if (tokenOf(r.rec) !== b.token) throw conflict("Joinr changed again since you looked. Reload the page and check.");
    if (!r.f.live) throw conflict("The quote isn't won in Joinr, so there is no version to take. Keep the job or move it to Lost.");
    const { job, rec, state, f } = r;
    const now = nowIso();
    const taken = r.rows.filter((d) => take.includes(d.field));
    const kept = r.rows.filter((d) => !take.includes(d.field));
    const tookMaterials = !!r.mat && b.materials === "joinr";

    // The fields taken from Joinr, in one write.
    const before = {};
    const after = {};
    for (const d of taken) {
      before[d.col] = job[d.col];
      after[d.col] = d.set;
    }
    const cols = Object.keys(after);
    if (cols.length) {
      db.prepare(`UPDATE jobs SET ${cols.map((c) => `${c} = ?`).join(", ")}, updated_at = ? WHERE id = ?`).run(...cols.map((c) => after[c]), now, job.id);
      if ("value_cents" in after) invoices.onValueSet(db, job.id, req); // invoices not yet issued follow the value
    }
    let matStat = null;
    if (tookMaterials) {
      const snap = joinrQuote.latest(db, rec.id);
      matStat = materials.fillFromJoinr(db, job.id, rec.payload, req, { action: "material.joinr_update", quote: snap ? snap.quote : null });
    }

    // The revision: see the top of this file.
    let inStep = false;
    let needsValue = false;
    if (state.reason === "revision") {
      const valueRow = r.rows.some((d) => d.field === "valueCents");
      const tookValue = "value_cents" in after;
      const wants = tookValue || tookMaterials || (!valueRow && !r.mat && (taken.length > 0 || r.rows.length === 0));
      const valueNow = tookValue ? after.value_cents : job.value_cents;
      const valueDiffers = f.valueCents != null && f.valueCents !== valueNow;
      if (wants && valueDiffers && !canValue) needsValue = true;
      else if (wants) {
        joinrguard.applyRevision(db, job.id, f, now);
        inStep = true;
      }
    }

    db.prepare("UPDATE joinr_intake SET changed = 0 WHERE id = ?").run(rec.id);
    const issued = joinrguard.issuedInvoices(db, job.id, true);
    audit.log(req, {
      action: "job.joinr_choose",
      entityType: "job",
      entityId: job.id,
      before: { ...before, revision: state.heldRevision, quoteId: job.joinr_quote_id || null },
      after: {
        taken: taken.map((d) => ({ field: d.field, label: d.label, from: job[d.col], to: d.set })),
        kept: kept.map((d) => ({ field: d.field, label: d.label, job: job[d.col], joinr: d.set })),
        materials: r.mat ? (tookMaterials ? { took: "joinr", ...matStat } : { took: "job" }) : null,
        revision: state.reason === "revision" ? { from: state.heldRevision, to: f.revision, inStep } : null,
        intakeId: rec.id,
        issuedInvoices: issued.map((i) => i.number),
      },
    });
    return {
      taken: taken.map((d) => d.field),
      kept: kept.map((d) => d.field),
      materials: matStat,
      inStep,
      needsValue,
      state: joinrguard.stateFor(db, job.id),
      issued: joinrguard.issuedInvoices(db, job.id, canValue),
    };
  })();
}

// After the alert is cleared: where the job still differs from the won quote. The value counts only for
// jobs.value holders (others can't see or take it).
function differsFor(db, user, jobId) {
  let r;
  try {
    r = read(db, jobId);
  } catch (_) {
    return null;
  }
  if (!r.rec || !r.f.live) return null;
  const showValue = intake.userCan(user, "jobs.value");
  const labels = r.rows.filter((d) => showValue || d.field !== "valueCents").map((d) => SHORT[d.field] || d.label.toLowerCase());
  if (r.mat) labels.push("materials");
  return labels.length ? { count: labels.length, labels } : null;
}

module.exports = { choices, choose, differsFor };
