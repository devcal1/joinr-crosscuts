-- Monthly suppliers (docs/plans/supplier-monthly-plan.md, Todd 2026-12-18). Additive only: one column.
-- one_off = 1 marks a supplier line added to that month only with "Add to <month>" (or a moved
-- individual invoice in a month before its supplier joined the list). The page shows it as ONE-OFF
-- while the supplier isn't on the monthly list for that month. Every existing row keeps 0, so no
-- month changes.
ALTER TABLE supplier_statements ADD COLUMN one_off INTEGER NOT NULL DEFAULT 0 CHECK (one_off IN (0, 1));
