// A job's ID follows its Joinr quote number (Todd 2026-12-15, docs/plans/job-number-plan.md).
// Migration 085's trigger trg_jobs_job_number_from_quote does this on every quote_number change; this file
// covers what the trigger cannot (a merge, where the duplicate still holds the number when the kept job
// is updated) and writes the audit row for a change the trigger made.

// 0.2.63 (Todd 2026-12-21, "never reuse any number"): a number that belonged to a job deleted with Delete job
// is never given to another job. The record is the job.delete audit row (it keeps the whole job row; merges
// write job.delete too, with reason "merged", and those numbers stay free: the kept job takes them). A person
// who types a quote number that would become such a job number is refused (refuseDeleted); an automatic path
// (Joinr accept, Link to quote, merge) is never refused: the job keeps its generic J- number (guardDeleted).

const audit = require("./audit");
const { HttpError } = require("./httperror");

const GENERIC = /^J-\d+$/i;
const generic = (id) => "J-" + String(id).padStart(4, "0");

// The deleted job that held this number (trimmed, any case, as the jobs.job_number unique index compares), or
// null: {jobNumber, name, deletedAt}. Indexed on audit_log(entity_type, entity_id).
function deletedHolder(db, number) {
  const n = String(number == null ? "" : number).trim();
  if (!n) return null;
  const row = db
    .prepare(
      `SELECT json_extract(before_json, '$.job_number') AS num, json_extract(before_json, '$.name') AS name, at
         FROM audit_log
        WHERE entity_type = 'job' AND action = 'job.delete'
          AND json_extract(after_json, '$.reason') = 'deleted'
          AND trim(json_extract(before_json, '$.job_number')) = ? COLLATE NOCASE
        ORDER BY id DESC LIMIT 1`
    )
    .get(n);
  return row ? { jobNumber: row.num, name: row.name, deletedAt: String(row.at || "").slice(0, 10) } : null;
}

// Would a quote number typed on this job (null: a new job) become its job number? By the triggers' rule.
function wouldTake(db, job, quoteNumber) {
  const qn = String(quoteNumber == null ? "" : quoteNumber).trim();
  if (!qn || qn.slice(0, 2).toUpperCase() === "J-") return false;
  if (job && !GENERIC.test(String(job.job_number || ""))) return false;
  return true;
}

// A person's write: refuse a quote number that would make this job take a deleted job's number (400).
function refuseDeleted(db, job, quoteNumber) {
  if (!wouldTake(db, job, quoteNumber)) return;
  const h = deletedHolder(db, quoteNumber);
  if (h) throw new HttpError(400, `${h.jobNumber} was used by a deleted job (${h.name}, deleted ${h.deletedAt}). Use another number.`);
}

// An automatic write: if the job now holds a deleted job's number, it goes back to its generic J- number
// (the quote number stays in its quote field) and the change is audited. Returns true when it changed.
function guardDeleted(db, req, jobId) {
  const job = db.prepare("SELECT id, job_number FROM jobs WHERE id = ?").get(jobId);
  if (!job || !job.job_number || GENERIC.test(job.job_number)) return false;
  const h = deletedHolder(db, job.job_number);
  if (!h) return false;
  const to = generic(job.id);
  db.prepare("UPDATE jobs SET job_number = ? WHERE id = ?").run(to, job.id);
  audit.log(req, {
    action: "job.renumber",
    entityType: "job",
    entityId: job.id,
    before: { job_number: job.job_number },
    after: { job_number: to, reason: `${h.jobNumber} was used by a deleted job (${h.name}, deleted ${h.deletedAt})` },
  });
  return true;
}

// Apply the rule to one job now (idempotent). Returns the new job_number, or null when nothing changed.
function renumberFromQuote(db, req, jobId) {
  const job = db.prepare("SELECT id, job_number, quote_number FROM jobs WHERE id = ?").get(jobId);
  if (!job || !GENERIC.test(String(job.job_number || ""))) return null;
  const qn = String(job.quote_number || "").trim();
  if (!qn || qn.slice(0, 2).toUpperCase() === "J-") return null;
  if (db.prepare("SELECT 1 AS x FROM jobs WHERE id <> ? AND job_number = ? COLLATE NOCASE").get(job.id, qn)) return null;
  if (deletedHolder(db, qn)) return null; // 0.2.63: never a deleted job's number
  db.prepare("UPDATE jobs SET job_number = ? WHERE id = ?").run(qn, job.id);
  logChange(req, job.id, job.job_number, qn);
  return qn;
}

function logChange(req, jobId, from, to) {
  audit.log(req, { action: "job.renumber", entityType: "job", entityId: jobId, before: { job_number: from }, after: { job_number: to, reason: "quote number" } });
}

// After a write that may have set quote_number (the trigger renumbers): audit the change if there was one.
function auditAfterWrite(db, req, jobId, oldNumber) {
  guardDeleted(db, req, jobId);
  const row = db.prepare("SELECT job_number FROM jobs WHERE id = ?").get(jobId);
  if (row && row.job_number !== oldNumber) logChange(req, jobId, oldNumber, row.job_number);
}

module.exports = { renumberFromQuote, auditAfterWrite, deletedHolder, refuseDeleted, guardDeleted };
