-- 0.2.34 (Todd, 2026-12-04; docs/plans/employee-merge-plan.md): merge, archive and one way in for
-- Employees. Additive only: one nullable column and one new table that starts empty.
--
-- pay_people.merged_into: set on the emptied duplicate when it is merged into another file (the row is
-- archived too). It reads "Merged into <name>" under the Archived filter and can't be restored.
ALTER TABLE pay_people ADD COLUMN merged_into INTEGER REFERENCES pay_people(id);

-- "Not the same person" answers for the Possible duplicates list on Employees: the pair (a, b) of
-- pay_people ids, a < b, is not suggested again. lib/employeemerge.js removes a merged file's rows.
CREATE TABLE employee_not_duplicate (
  a INTEGER NOT NULL REFERENCES pay_people(id),
  b INTEGER NOT NULL REFERENCES pay_people(id),
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (a, b),
  CHECK (a < b)
);
