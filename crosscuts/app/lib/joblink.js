// Link a job to a Joinr quote from the job page (0.2.33, docs/plans/job-merge-plan.md, part 3).
//
// The job gets the quote's number and Joinr link, and its empty client, site and value are filled.
// A quote that is already won and waiting in the intake inbox goes through the existing intake link
// (lib/intake.linkTx), so the full quote and materials arrive at once. A quote still out (or won but
// not yet fetched) only sets the number: when it is won, the existing auto-link (same quote number)
// attaches it, so a second job is never made.
const audit = require("./audit");
const jobnumber = require("./jobnumber");
const intake = require("./intake");
const invoices = require("./invoices");
const boardpick = require("./boardpick");
const { HttpError } = require("./httperror");

const empty = (v) => v == null || v === "";

// Returns the job's id. Throws HttpError (404, 409 with the reason).
function linkToQuote(db, req, jobId, quoteId) {
  return db.transaction(() => {
    const job = db.prepare("SELECT * FROM jobs WHERE id = ?").get(jobId);
    if (!job) throw new HttpError(404, "Job not found");
    if (!empty(job.external_ref)) throw new HttpError(409, "This job is already linked to a Joinr quote");
    if (job.archived || job.stage === "archived") throw new HttpError(409, "Link only a live job");
    const q = typeof quoteId === "string" && quoteId ? db.prepare("SELECT * FROM joinr_open_quotes WHERE quote_id = ?").get(quoteId.toLowerCase()) : null;
    if (!q) throw new HttpError(404, "That Joinr quote is no longer listed. Refresh and try again");
    const held = boardpick.jobForQuote(db, q);
    if (held && held.id !== job.id) {
      throw new HttpError(409, `Job #${held.id} already holds this quote. Merge the two jobs instead`);
    }
    const row = db.prepare("SELECT id, state, quote_number FROM joinr_intake WHERE root_quote_id = ?").get(q.root_quote_id);
    if (row && row.state !== "new") throw new HttpError(409, "This quote has already been dealt with");

    const number = String((row && row.quote_number) || q.quote_number || "").trim();
    const before = {};
    const after = {};
    const set = (col, v) => {
      if (v != null && v !== "" && job[col] !== v) {
        before[col] = job[col];
        after[col] = v;
      }
    };
    set("quote_number", number);
    set("joinr_quote_url", q.url);
    for (const [col, v] of [["client_name", q.client_name], ["site_address", q.site_address], ["value_cents", q.value_inc_gst_cents]]) {
      if (empty(job[col])) set(col, v);
    }
    const cols = Object.keys(after);
    if (cols.length) {
      db.prepare(`UPDATE jobs SET ${cols.map((c) => `${c} = ?`).join(", ")}, updated_at = ? WHERE id = ?`).run(
        ...cols.map((c) => after[c]),
        new Date().toISOString(),
        job.id
      );
      audit.log(req, { action: "job.update", entityType: "job", entityId: job.id, before, after });
      if ("quote_number" in after) jobnumber.auditAfterWrite(db, req, job.id, job.job_number);
    }
    // The value was saved above, so the intake link below no longer sees it as new: a waiting invoice
    // falls due here, on both paths (it only touches invoices still waiting, so it never fires twice).
    if ("value_cents" in after) invoices.onValueSet(db, job.id, req);
    let viaIntake = false;
    if (row && number) {
      // Won and waiting in the inbox: the same link as Link in the inbox (fills the rest, makes the Won job).
      intake.linkTx(db, req, row.id, job.id);
      viaIntake = true;
    }
    audit.log(req, {
      action: "job.link_quote",
      entityType: "job",
      entityId: job.id,
      after: { quoteId: q.quote_id, rootQuoteId: q.root_quote_id, quoteNumber: number || null, joinrStatus: q.status, viaIntake },
    });
    return job.id;
  })();
}

module.exports = { linkToQuote };
