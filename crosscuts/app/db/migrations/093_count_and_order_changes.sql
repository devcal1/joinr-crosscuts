-- 0.2.72 (Todd 2026-12-31, docs/plans/decisions.md). Additive only: new empty columns; no row is changed.
-- When a quantity was typed on a count, so what is cut or received after it can be allowed for at Finish.
-- Empty on lines typed before this version: those finish as they always did.
ALTER TABLE board_count_lines ADD COLUMN qty_at TEXT;
ALTER TABLE stock_order_lines ADD COLUMN have_at TEXT;
-- The moment a stock line was marked received (received_date is only the day, and may be typed).
ALTER TABLE stock_lines ADD COLUMN received_at TEXT;
-- What the order line said (JSON) when its material line was first changed after it, else empty.
ALTER TABLE job_materials ADD COLUMN ordered_as TEXT;
