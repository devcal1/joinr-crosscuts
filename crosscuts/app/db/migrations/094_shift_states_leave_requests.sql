-- 0.2.73 (Todd, 2027-01-01). Additive only.
-- job_states: how each job was left at the end of the shift, {"<job id>": "<lib/shift.js STATES key>"}.
ALTER TABLE shift_reports ADD COLUMN job_states TEXT NOT NULL DEFAULT '{}';

-- leave_requests: leave a person applied for (Plan leave). Only the owner decides; approving one makes the
-- leave row it points to, which is what the board reads.
CREATE TABLE leave_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  worker_id INTEGER NOT NULL REFERENCES workers(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  date_from TEXT NOT NULL,
  date_to TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','declined','withdrawn')),
  created_at TEXT NOT NULL,
  decided_by INTEGER REFERENCES users(id),
  decided_at TEXT,
  reply TEXT NOT NULL DEFAULT '',
  leave_id INTEGER REFERENCES leave(id)
);
CREATE INDEX idx_leave_requests_user ON leave_requests(user_id, date_from);
CREATE INDEX idx_leave_requests_status ON leave_requests(status);
