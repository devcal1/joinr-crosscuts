-- 0.2.28 (Todd 2026-11-30, docs/plans/employees-plan.md): the Employees page. Everything on the
-- Employee Details form, qualifications, an append-only admin log and documents, all keyed to the
-- pay run person (pay_people). Additive only: new tables, no existing row changes.

CREATE TABLE employee_details (
  person_id INTEGER PRIMARY KEY REFERENCES pay_people(id),
  role TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  dob TEXT,                                   -- YYYY-MM-DD
  commenced TEXT,                             -- YYYY-MM-DD, date of commencement
  finished TEXT,                              -- YYYY-MM-DD; set = Past (not on the form)
  mobile TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  tfn TEXT NOT NULL DEFAULT '',               -- sensitive
  status TEXT NOT NULL DEFAULT '' CHECK (status IN ('','full_time','part_time','casual','temporary','other')),
  status_other TEXT NOT NULL DEFAULT '',
  ordinary_hours REAL,                        -- hours a week
  pay_method TEXT NOT NULL DEFAULT 'EFT',
  pay_period TEXT NOT NULL DEFAULT 'Fortnightly',
  kin_name TEXT NOT NULL DEFAULT '', kin_relationship TEXT NOT NULL DEFAULT '',
  kin_mobile TEXT NOT NULL DEFAULT '', kin_phone TEXT NOT NULL DEFAULT '', kin_address TEXT NOT NULL DEFAULT '',
  emg_name TEXT NOT NULL DEFAULT '', emg_relationship TEXT NOT NULL DEFAULT '',
  emg_mobile TEXT NOT NULL DEFAULT '', emg_phone TEXT NOT NULL DEFAULT '', emg_address TEXT NOT NULL DEFAULT '',
  super_fund TEXT NOT NULL DEFAULT '',
  super_member TEXT NOT NULL DEFAULT '',      -- sensitive
  super_usi TEXT NOT NULL DEFAULT '',
  super_abn TEXT NOT NULL DEFAULT '',
  health TEXT NOT NULL DEFAULT '',            -- sensitive in the audit log
  workcover TEXT NOT NULL DEFAULT '',         -- sensitive in the audit log
  comments TEXT NOT NULL DEFAULT '',
  updated_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE employee_bank_accounts (
  person_id INTEGER NOT NULL REFERENCES pay_people(id),
  slot INTEGER NOT NULL CHECK (slot IN (0,1,2)),          -- 0 main, 1 and 2 other accounts
  account_name TEXT NOT NULL DEFAULT '',
  bank_name TEXT NOT NULL DEFAULT '',
  branch TEXT NOT NULL DEFAULT '',
  bsb TEXT NOT NULL DEFAULT '',                           -- sensitive
  account_number TEXT NOT NULL DEFAULT '',                -- sensitive
  amount TEXT NOT NULL DEFAULT '',                        -- other accounts only, as written ("$200", "10%")
  description TEXT NOT NULL DEFAULT '',                   -- other accounts only
  updated_by INTEGER REFERENCES users(id),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (person_id, slot)
);

CREATE TABLE employee_qual_types (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE CHECK (name <> ''),
  sort INTEGER NOT NULL DEFAULT 0,
  retired INTEGER NOT NULL DEFAULT 0 CHECK (retired IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
INSERT INTO employee_qual_types (name, sort) VALUES
  ('White card',10),('First aid',20),('Forklift',30),('Driver licence',40),
  ('Working at heights',50),('Cert III Cabinet Making',60);

CREATE TABLE employee_quals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  person_id INTEGER NOT NULL REFERENCES pay_people(id),
  type_id INTEGER REFERENCES employee_qual_types(id),     -- a settings-list qualification
  name TEXT,                                              -- an extra (type_id NULL)
  number TEXT NOT NULL DEFAULT '',
  issued TEXT,                                            -- YYYY-MM-DD
  expiry TEXT,                                            -- YYYY-MM-DD; NULL with no_expiry = 1
  no_expiry INTEGER NOT NULL DEFAULT 0 CHECK (no_expiry IN (0,1)),
  note TEXT NOT NULL DEFAULT '',
  file_id INTEGER REFERENCES files(id),
  removed_at TEXT, removed_by INTEGER REFERENCES users(id),
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_by INTEGER REFERENCES users(id),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK ((type_id IS NULL) <> (name IS NULL)),
  CHECK (NOT (no_expiry = 1 AND expiry IS NOT NULL))
);
CREATE INDEX idx_employee_quals_person ON employee_quals(person_id);
-- one live row per person per settings-list qualification
CREATE UNIQUE INDEX uq_employee_quals_type ON employee_quals(person_id, type_id) WHERE type_id IS NOT NULL AND removed_at IS NULL;

CREATE TABLE employee_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  person_id INTEGER NOT NULL REFERENCES pay_people(id),
  date TEXT NOT NULL,                                     -- YYYY-MM-DD, not in the future
  kind TEXT NOT NULL CHECK (kind IN ('note','review','pay_rise','warning','leave','incident','training','equipment','hours','paperwork')),
  body TEXT NOT NULL CHECK (body <> ''),
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_employee_log_person ON employee_log(person_id, date);
-- Todd 2026-11-30: the log can only be added to.
CREATE TRIGGER employee_log_no_update BEFORE UPDATE ON employee_log
  BEGIN SELECT RAISE(ABORT, 'employee_log is append-only'); END;
CREATE TRIGGER employee_log_no_delete BEFORE DELETE ON employee_log
  BEGIN SELECT RAISE(ABORT, 'employee_log is append-only'); END;

CREATE TABLE employee_documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  person_id INTEGER NOT NULL REFERENCES pay_people(id),
  file_id INTEGER NOT NULL REFERENCES files(id),
  label TEXT NOT NULL DEFAULT '',
  removed_at TEXT, removed_by INTEGER REFERENCES users(id),
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_employee_documents_person ON employee_documents(person_id);

CREATE TABLE employee_qual_bells (
  qual_id INTEGER NOT NULL REFERENCES employee_quals(id),
  threshold INTEGER NOT NULL,                             -- 30 or 7
  expiry TEXT NOT NULL,
  belled_at TEXT NOT NULL,
  PRIMARY KEY (qual_id, threshold, expiry)
);
