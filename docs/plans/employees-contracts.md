# Employees page contracts (0.2.28, migration 069)

These are the binding details for `employees-plan.md`. Draft for Todd's approval; nothing is built yet. Where this disagrees with the plan, report it rather than working around it.

## 1. Migration `069_employees.sql` (additive only)

```sql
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
```

The `files` table name and its id column are checked against `lib/files.js` at build time. If they differ, report it instead of renaming anything.

## 2. Sensitive fields

`SENSITIVE = ['tfn', 'super_member', 'bank.N.bsb', 'bank.N.account_number']`. `AUDIT_QUIET` is SENSITIVE plus `health` and `workcover`.

- **Masking.** Every answer except reveal sends a sensitive value as `{ set: true, last3: "781" }`, or `{ set: false }` when the value is empty. The full value never appears in any list, file, print-data or error answer.
- **Audit rows.** For an AUDIT_QUIET field, the before and after record `"<changed>"`, never the value.

## 3. API: `routes/employees.js`, all through `defineRoutes`

**Read access** is `accounts.view` and **write access** is `users.admin`, as marked. `:id` is a `pay_people` id. A board worker with no row is addressed as `w<workerId>` on GET only. Any write first calls `ensureWorkerRow` and answers with the new numeric id.

| Method and path | Access | Does |
|---|---|---|
| `GET /api/employees` | accounts.view | The list: `[{ id, workerId, name, role, finished, flags: { expired, dueSoon, paperworkMissing } }]`. `?filter=current\|attention\|past` (default `current`), `?q=`. |
| `GET /api/employees/:id` | accounts.view | The file: `{ person, details, bank: [slot0, slot1?, slot2?], quals: [...], updatedAt }`. Sensitive values are masked. `quals` holds the settings-list rows first (a `held: false` row for each one not held, retired types only when held), then the extras. Each qualification has `state: 'ok'\|'soon'\|'out'\|'none'` and `days`. |
| `POST /api/employees` | users.admin | `{ workerId }` or `{ firstName, surname }` (pay-only). Makes or finds the `pay_people` row. `201 { id }`. |
| `PUT /api/employees/:id/details` | users.admin | `{ section, values, updatedAt }`. Sections are `employee`, `employment`, `kin`, `emergency`, `super`, `health`, `workcover`, `comments`. A stale `updatedAt` gives 409. The `employee` section's `firstName` and `surname` write to `pay_people` (the same fields the pay run edits). For a sensitive field, an absent key or `null` keeps the value, `""` clears it, and text replaces it. |
| `PUT /api/employees/:id/bank/:slot` | users.admin | Slot 0, 1 or 2, with the same keep, clear and replace rule. `amount` and `description` are refused (400) on slot 0. |
| `DELETE /api/employees/:id/bank/:slot` | users.admin | Removes slot 1 or 2 only (slot 0 gives 400). Audit-quiet. |
| `POST /api/employees/:id/reveal` | accounts.view | `{ field }` (for example `"tfn"` or `"bank.0.account_number"`). Writes an `employee.reveal` audit row (`entityType: 'employee'`, `entityId`, `after: { field }`) **before** it answers `{ value }`. An empty value gives 404. |
| `POST /api/employees/:id/print` | accounts.view | Writes an `employee.print` audit row, then answers the full unmasked file for `employeeprint.html`. |
| `POST /api/employees/:id/quals` | users.admin | `{ typeId \| name, number, issued, expiry, noExpiry, note }` plus an optional file (multipart `file`, through `files.single`/`accept`/`insert`). A second live row for the same `typeId` gives 409. |
| `PUT /api/employees/:id/quals/:qid` | users.admin | The same fields. The file can be replaced. |
| `DELETE /api/employees/:id/quals/:qid` | users.admin | Soft remove (`removed_at`). |
| `GET /api/employees/:id/quals/:qid/file` | accounts.view | Checks the access, then sends the file with `files.send`. |
| `GET /api/employees/qual-types` | accounts.view | The settings list. |
| `POST /api/employees/qual-types` | users.admin | `{ name }`. A duplicate (case-insensitive) gives 409. |
| `PUT /api/employees/qual-types/:tid` | users.admin | `{ name?, sort?, retired? }`. |
| `GET /api/employees/:id/log` | accounts.view | Newest first. |
| `POST /api/employees/:id/log` | users.admin | `{ date, kind, body }`. A future date (Sydney) gives 400, and so does a body over 2,000 characters. No PUT or DELETE route exists. |
| `GET /api/employees/:id/documents` | accounts.view | Live documents. |
| `POST /api/employees/:id/documents` | users.admin | Multipart `file` plus `label`. |
| `GET /api/employees/:id/documents/:docId` | accounts.view | Sends the file. |
| `DELETE /api/employees/:id/documents/:docId` | users.admin | Soft remove. The stored file is kept. |

Text limits: 200 characters for short fields, 2,000 for `address`, `health`, `workcover`, `comments`, `note` and log `body`.

## 4. Pages and menu

- **Page access in `lib/pages.js`:** `"/employees.html": "accounts.view"` and `"/employeeprint.html": "accounts.view"`. The page hides every write control unless the user holds `users.admin`, and the server refuses writes anyway.
- **Admin menu in `shell.js`:** `{ label: "Employees", href: "/employees.html", key: "accounts.view" }`, placed after Users.
- **Deep links:** `/employees.html?id=N#details|quals|log|docs`. The person last opened is remembered per browser (`cc.employees.last`).

## 5. Audit (`lib/audit.js`)

- Add `employee: "accounts.view"` and `employee_qual_type: "accounts.view"` to `PRIVATE_ENTITY_TYPES`.
- Actions: `employee.create`, `employee.details`, `employee.bank`, `employee.bank_remove`, `employee.reveal`, `employee.print`, `employee.qual_add`, `employee.qual_edit`, `employee.qual_remove`, `employee.log_add`, `employee.document_add`, `employee.document_remove`, `employee_qual_type.add`, `employee_qual_type.edit`.

## 6. Bells and Waiting on you

- **`employees.bellExpiries(db, today)`** runs in `lib/accountsweep.js` beside `vehicles.bellExpiries`, with the same threshold logic (`[30, 7]`, tightest reached, looser marked too, none once expired).
- **Which qualifications:** live rows with an expiry, held by people whose `finished` is null or later than today.
- **Who gets the bell:** `notify.toKey(db, "users.admin", { kind: "employee.qual_expiry", title: "<Qualification> due: <name>", body: "Expires <date>, in N days.", link: "/employees.html?id=N#quals", entityType: "employee", entityId })`.
- **`employees.dueCount(db, today)`** counts those qualifications with an expiry on or before today + 30, including expired ones. `lib/mywork.js` adds a line for `users.admin` holders: `{ key: "employeeQuals", text: "N qualification(s) due within 30 days or expired", href: "/employees.html?filter=attention" }`.

## 7. Print (`employeeprint.html`)

- `?id=N` posts to `/print` (which writes the audit row) and lays the answer out like `Employee Details.pdf`: the same section order, labels and two pages, black on white, with the company line in the footer.
- `?blank=1` makes no API call (beyond the page's own access check) and prints the empty form with tick boxes.
- The page has a Print button and doesn't print on its own, as `orderprint.html` does.

## 8. Smoke (`ci/smoke-employees.sh`)

This suite covers every rule in sections 1 to 7. The list of cases is in the plan under "Checks before release".

Tests use made-up people and numbers only (for example the TFN `000 000 000`), never real staff details.
