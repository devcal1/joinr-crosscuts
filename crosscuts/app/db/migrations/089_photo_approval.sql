-- Photo approval and local tagging (docs/plans/photo-approval-plan.md, Todd 2026-12-19). Additive only.
-- review: pending photos wait on Photos > To approve; only approved ones are in photo search. Every
-- existing photo is approved. source: shift or job for photos that needed approval, else null.
-- tag_state: waiting (for the local LLM), done or failed; null when it isn't asked.
ALTER TABLE photos ADD COLUMN review TEXT NOT NULL DEFAULT 'approved' CHECK (review IN ('pending', 'approved', 'off_search'));
ALTER TABLE photos ADD COLUMN source TEXT;
ALTER TABLE photos ADD COLUMN uploaded_by INTEGER REFERENCES users(id);
ALTER TABLE photos ADD COLUMN reviewed_by INTEGER REFERENCES users(id);
ALTER TABLE photos ADD COLUMN reviewed_at TEXT;
ALTER TABLE photos ADD COLUMN tag_state TEXT CHECK (tag_state IN ('waiting', 'done', 'failed'));
ALTER TABLE photos ADD COLUMN tag_tries INTEGER NOT NULL DEFAULT 0;
CREATE INDEX idx_photos_review ON photos(review);
