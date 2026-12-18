// What the board's Add job pickers send (0.2.33, board exception 9, docs/plans/job-merge-plan.md):
// an existing job by id, a Joinr quote by id, or a typed name. Shared by POST /api/rows and
// POST /api/jobs/backlog (routes/schedule.js); jobForQuote is also used by Link to Joinr quote.
//
// Todd, 2026-12-18: the board never makes a job. It only pulls in a job that is already in Crosscuts
// (made with New job on Projects > Jobs, or from Joinr). A quote counts only when a job already holds
// it; a typed name only when exactly one live job has that name.
const { HttpError } = require("./httperror");

const str = (v) => (v == null ? "" : String(v).trim());

const NO_JOB = "Pick a job from the list. To add a new job, use New job on Projects > Jobs first.";
const NO_QUOTE_JOB = "That Joinr quote has no job in Crosscuts yet. Make the job on Projects > Jobs first, then pick it here.";
const TWO_JOBS = "More than one job has that name. Pick the right one from the list.";

// A live job already holding this quote, by Joinr link or quote number.
function jobForQuote(db, q) {
  const n = str(q.quote_number).toLowerCase();
  return (
    db.prepare("SELECT id FROM jobs WHERE external_ref = ? AND archived = 0").get(q.root_quote_id) ||
    (n ? db.prepare("SELECT id FROM jobs WHERE lower(trim(quote_number)) = ? AND archived = 0 ORDER BY id LIMIT 1").get(n) : null) ||
    null
  );
}

// The existing job a pick stands for. Returns {jobId}. Never creates a job. Throws HttpError
// (400 nothing to go on, or no job matches; 404 no such job or quote).
function resolve(db, req, { jobId, quoteId, jobName }) {
  if (Number.isInteger(jobId)) {
    const job = db.prepare("SELECT id FROM jobs WHERE id = ?").get(jobId);
    if (!job) throw new HttpError(404, "Job not found");
    return { jobId: job.id };
  }
  if (typeof quoteId === "string" && quoteId) {
    const q = db.prepare("SELECT * FROM joinr_open_quotes WHERE quote_id = ?").get(quoteId.toLowerCase());
    if (!q) throw new HttpError(404, "That Joinr quote is no longer listed. Refresh and try again");
    const have = jobForQuote(db, q);
    if (!have) throw new HttpError(400, NO_QUOTE_JOB);
    return { jobId: have.id };
  }
  const name = typeof jobName === "string" ? jobName.trim() : "";
  if (!name) throw new HttpError(400, "jobId or jobName is required");
  // The same jobs the board's own list holds (GET /api/jobs: not archived), by exact name.
  const hits = db.prepare("SELECT id FROM jobs WHERE archived = 0 AND lower(trim(name)) = lower(?) LIMIT 2").all(name);
  if (hits.length === 1) return { jobId: hits[0].id };
  throw new HttpError(400, hits.length ? TWO_JOBS : NO_JOB);
}

module.exports = { resolve, jobForQuote, NO_JOB, NO_QUOTE_JOB, TWO_JOBS };
