-- 0.2.47 (Todd 2026-12-11, docs/plans/projects-closeout-plan.md): a cancelled job is stage 'lost' plus
-- these three columns, shown as "Cancelled" with its reason. Moving the job out of Lost clears them.
-- job_closeouts keeps what a Cancel / Complete / Archive button changed, server-side, so Undo can put
-- it back exactly (stage, flags, today's and later board days with their crew, the To start entry).
-- Additive only.
ALTER TABLE jobs ADD COLUMN cancelled_at TEXT;
ALTER TABLE jobs ADD COLUMN cancelled_by INTEGER REFERENCES users(id);
ALTER TABLE jobs ADD COLUMN cancelled_reason TEXT;

CREATE TABLE job_closeouts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL REFERENCES jobs(id),
  action TEXT NOT NULL CHECK (action IN ('cancel','complete','archive')),
  reason TEXT,
  closed_by INTEGER REFERENCES users(id),
  closed_at TEXT NOT NULL,
  snapshot TEXT NOT NULL,
  undone_at TEXT,
  undone_by INTEGER REFERENCES users(id)
);
CREATE INDEX idx_job_closeouts_job ON job_closeouts(job_id, id);
