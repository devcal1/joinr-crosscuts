// What the board's Add job pickers send (0.2.33, board exception 9, docs/plans/job-merge-plan.md):
// an existing job by id, a Joinr quote by id, or a typed name. Shared by POST /api/rows and
// POST /api/jobs/backlog (routes/schedule.js) and by Link to Joinr quote on the job page.
const audit = require("./audit");
const jobstage = require("./jobstage");
const { HttpError } = require("./httperror");

const str = (v) => (v == null ? "" : String(v).trim());

// The job columns a Joinr quote fills when a job is made from it (or linked to it).
function quoteFields(q) {
  return {
    quote_number: str(q.quote_number) || null,
    joinr_quote_url: str(q.url) || null,
    client_name: str(q.client_name) || null,
    site_address: str(q.site_address) || null,
  };
}

function quoteName(q) {
  return str(q.label) || str(q.site_address) || str(q.client_name) || str(q.quote_number) || "Joinr quote";
}

// A live job already holding this quote, by Joinr link or quote number (so a second click never
// makes a second job).
function jobForQuote(db, q) {
  const n = str(q.quote_number).toLowerCase();
  return (
    db.prepare("SELECT id FROM jobs WHERE external_ref = ? AND archived = 0").get(q.root_quote_id) ||
    (n ? db.prepare("SELECT id FROM jobs WHERE lower(trim(quote_number)) = ? AND archived = 0 ORDER BY id LIMIT 1").get(n) : null) ||
    null
  );
}

// The job a pick stands for, made if needed, inside the caller's transaction. `stage` is the stage a
// NEW job starts at ('on_board' from a week panel, 'ready_to_cut' from To start). Returns
// {jobId, created}. Throws HttpError (400 nothing to go on, 404 no such job or quote).
function resolve(db, req, { jobId, quoteId, jobName }, stage) {
  if (Number.isInteger(jobId)) {
    const job = db.prepare("SELECT id FROM jobs WHERE id = ?").get(jobId);
    if (!job) throw new HttpError(404, "Job not found");
    return { jobId: job.id, created: false };
  }
  if (typeof quoteId === "string" && quoteId) {
    const q = db.prepare("SELECT * FROM joinr_open_quotes WHERE quote_id = ?").get(quoteId.toLowerCase());
    if (!q) throw new HttpError(404, "That Joinr quote is no longer listed. Refresh and try again");
    const have = jobForQuote(db, q);
    if (have) return { jobId: have.id, created: false };
    const id = jobstage.createBoardJob(db, req, { name: quoteName(q), notes: "", stage, fields: quoteFields(q) });
    audit.log(req, { action: "job.from_quote", entityType: "job", entityId: id, after: { quoteId: q.quote_id, quoteNumber: q.quote_number } });
    return { jobId: id, created: true };
  }
  const name = typeof jobName === "string" ? jobName.trim() : "";
  if (!name) throw new HttpError(400, "jobId or jobName is required");
  return { jobId: jobstage.createBoardJob(db, req, { name, notes: "", stage }), created: true };
}

module.exports = { resolve, quoteFields, quoteName, jobForQuote };
