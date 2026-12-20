-- The workshop clock (0.2.62, docs/plans/clock-plan.md). Additive only: one new table and four new
-- columns on pay_people. No existing row changes.

-- One row per person per Melbourne date. Exact presses are UTC ISO stamps; the rounded times are
-- minutes after midnight (nearest 15), as pay_days keeps them. out_at NULL: not clocked out (yet).
-- filled_next_day 1: the person was asked about it at their next clock-in (out given then, or skipped
-- and left for the office). checked_by/checked_at: Accounts pressed "Looks right".
CREATE TABLE clock_punches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  person_id INTEGER NOT NULL REFERENCES pay_people(id),
  date TEXT NOT NULL,                                   -- Melbourne YYYY-MM-DD
  in_at TEXT NOT NULL,
  in_min INTEGER NOT NULL CHECK (in_min BETWEEN 0 AND 1440),
  out_at TEXT,
  out_min INTEGER CHECK (out_min IS NULL OR out_min BETWEEN 0 AND 1440),
  lunch_min INTEGER CHECK (lunch_min IS NULL OR lunch_min BETWEEN 0 AND 1440),
  in_by INTEGER REFERENCES users(id),                   -- the tablet login
  out_by INTEGER REFERENCES users(id),
  filled_next_day INTEGER NOT NULL DEFAULT 0 CHECK (filled_next_day IN (0, 1)),
  checked_by INTEGER REFERENCES users(id),
  checked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (person_id, date)
);
CREATE INDEX idx_clock_punches_date ON clock_punches(date);

-- Each person's clock PIN: scrypt hash (lib/password.js), when it was set, wrong tries in a row, and
-- the end of a lockout (UTC ISO).
ALTER TABLE pay_people ADD COLUMN clock_pin_hash TEXT;
ALTER TABLE pay_people ADD COLUMN clock_pin_set_at TEXT;
ALTER TABLE pay_people ADD COLUMN clock_pin_fails INTEGER NOT NULL DEFAULT 0;
ALTER TABLE pay_people ADD COLUMN clock_locked_until TEXT;
