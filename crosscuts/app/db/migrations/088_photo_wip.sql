-- Finished or WIP photos (Todd, 2026-12-19). Additive only: one column.
-- wip = 1 marks a work-in-progress photo; the photo search page starts on Finished (0) and its
-- slider shows All or WIP. Every existing photo keeps 0, so it stays Finished.
ALTER TABLE photos ADD COLUMN wip INTEGER NOT NULL DEFAULT 0 CHECK (wip IN (0, 1));
