# Job number follows the Joinr quote number (0.2.48, migration 085)

Todd's rule (2026-12-15): a job's ID matches its Joinr quote number (e.g. JRQ2701) wherever possible. A job with no quote number keeps a generic Crosscuts number (J-0123).

## Rule

When a job's `quote_number` is set or changed, and its `job_number` is generic (`J-` then digits, any case), `job_number` becomes the trimmed quote number if that is non-empty, does not start with `J-`, and no other job already has it as its `job_number` (case-insensitive). A job with any other `job_number` is never changed. This is the insert rule of migration 051 (`trg_jobs_job_number`) applied on update.

## How

- Migration 085 (`085_job_number_from_quote.js`): trigger `trg_jobs_job_number_from_quote` (AFTER UPDATE OF quote_number ON jobs), so every path is covered: the job page edit (PATCH quoteNumber), Link to Joinr quote (`lib/joblink.js`), the inbox link, merge. Additive.
- Backfill in the same migration (Todd approved): each generic job whose quote number is used by exactly one job (case-insensitive) and is free as a job number takes it. One `job.renumber` audit row each (actor "migration 085"). The runner's `VACUUM INTO` backup is taken first.
- Merge: the kept job takes the duplicate's quote number while the duplicate still holds it as its job number, so the trigger skips it. `lib/jobnumber.js` `renumberFromQuote` runs after the duplicate is deleted and finishes the job.
- Audit: the trigger cannot log, so `jobnumber.auditAfterWrite` (PATCH, link) and `renumberFromQuote` (merge) write a `job.renumber` row with before and after `job_number`.

## Where job_number is shown

All reads are live joins on `jobs.job_number` (orders, purchase order lines, order card, benchtop plans, search, digest, job pages); nothing is cached or copied into stored documents (invoices and purchase orders carry the job name and quote number, not a stored job number). Text already printed or emailed keeps the old number.

## Tests

`ci/smoke-jobs-tradify.sh` (section 1) and `ci/smoke-jobmerge.sh` (link, held number, non-generic, merge, audit).
