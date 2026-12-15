// A job's ID follows its Joinr quote number (Todd 2026-12-15, docs/plans/job-number-plan.md).
// Migration 085's trigger trg_jobs_job_number_from_quote does this on every quote_number change; this file
// covers what the trigger cannot (a merge, where the duplicate still holds the number when the kept job
// is updated) and writes the audit row for a change the trigger made.

const audit = require("./audit");

const GENERIC = /^J-\d+$/i;

// Apply the rule to one job now (idempotent). Returns the new job_number, or null when nothing changed.
function renumberFromQuote(db, req, jobId) {
  const job = db.prepare("SELECT id, job_number, quote_number FROM jobs WHERE id = ?").get(jobId);
  if (!job || !GENERIC.test(String(job.job_number || ""))) return null;
  const qn = String(job.quote_number || "").trim();
  if (!qn || qn.slice(0, 2).toUpperCase() === "J-") return null;
  if (db.prepare("SELECT 1 AS x FROM jobs WHERE id <> ? AND job_number = ? COLLATE NOCASE").get(job.id, qn)) return null;
  db.prepare("UPDATE jobs SET job_number = ? WHERE id = ?").run(qn, job.id);
  logChange(req, job.id, job.job_number, qn);
  return qn;
}

function logChange(req, jobId, from, to) {
  audit.log(req, { action: "job.renumber", entityType: "job", entityId: jobId, before: { job_number: from }, after: { job_number: to, reason: "quote number" } });
}

// After a write that may have set quote_number (the trigger renumbers): audit the change if there was one.
function auditAfterWrite(db, req, jobId, oldNumber) {
  const row = db.prepare("SELECT job_number FROM jobs WHERE id = ?").get(jobId);
  if (row && row.job_number !== oldNumber) logChange(req, jobId, oldNumber, row.job_number);
}

module.exports = { renumberFromQuote, auditAfterWrite };
