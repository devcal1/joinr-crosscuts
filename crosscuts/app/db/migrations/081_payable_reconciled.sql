-- 0.2.45 (Todd 2026-12-11): a Reconciled tick on individual invoices, as on supplier statements.
-- Additive only. Repeats never copy it: each new occurrence starts unticked.
ALTER TABLE payables ADD COLUMN reconciled INTEGER NOT NULL DEFAULT 0 CHECK (reconciled IN (0, 1));
