-- 0.2.33 (Todd, 2026-12-04; docs/plans/job-merge-plan.md): "Not a duplicate" answers for the
-- Possible duplicates list on Projects > Jobs. One row says: do not suggest this job (job_id) is a
-- duplicate of that other job or Joinr quote (other_kind 'job' or 'quote'; other_id is the other
-- job's id as text, or the quote's Joinr root id). Additive only; starts empty. The merge removes a
-- merged job's rows (lib/jobmerge.js).

CREATE TABLE job_not_duplicate (
  job_id INTEGER NOT NULL REFERENCES jobs(id),
  other_kind TEXT NOT NULL CHECK (other_kind IN ('job', 'quote')),
  other_id TEXT NOT NULL,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL,
  PRIMARY KEY (job_id, other_kind, other_id)
);
