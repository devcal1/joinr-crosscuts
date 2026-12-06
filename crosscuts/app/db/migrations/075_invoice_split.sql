-- 0.2.37: Accounts > Invoices and per-job invoice splits (docs/plans/invoices-tab-plan.md).
-- Additive, except the one-live-per-kind index, which becomes one live per part (Todd signed
-- off 2026-12-06). No rows are changed or deleted.

-- The job's split: a JSON list of parts [{label, pct, ready, next}]. NULL = the built-in
-- 10 / 50 / 40 (Won -> Projects, Ordering -> Ready to cut, Complete -> Invoiced).
ALTER TABLE jobs ADD COLUMN invoice_split TEXT;

-- Which part of the split an invoice is (1-based). NULL on rows made before 0.2.37: a deposit
-- is part 1, a progress part 2 and a final the last part.
ALTER TABLE invoices ADD COLUMN part_no INTEGER;
-- The stage at which the part became ready (shown stage names, e.g. 'ordering'); NULL before 0.2.37.
ALTER TABLE invoices ADD COLUMN ready_stage TEXT;

DROP INDEX idx_invoices_one_live;
CREATE UNIQUE INDEX idx_invoices_one_live_part ON invoices(job_id, kind, COALESCE(part_no, 0))
  WHERE kind <> 'extra' AND status <> 'void';

-- A new job takes the company default split in force when it is made (Todd: new jobs only).
-- No setting yet (the default never changed) leaves it NULL, which is the built-in split.
CREATE TRIGGER trg_jobs_invoice_split_default AFTER INSERT ON jobs
  WHEN NEW.invoice_split IS NULL
BEGIN
  UPDATE jobs SET invoice_split = (SELECT value FROM app_settings WHERE key = 'invoices.split_default')
   WHERE id = NEW.id;
END;

-- Held up counts only parts that became ready from the release on (Todd: no back-catalogue).
INSERT OR IGNORE INTO app_settings (key, value) VALUES ('invoices.split_since', date('now', '+10 hours'));
