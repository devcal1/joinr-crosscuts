-- Photos sent with an invoice email (docs/plans/photo-approval-plan.md, stage 3). Additive only.
-- photo_ids: a JSON list of photos.id, null when none went. It is a record: deleting a photo later leaves it.
ALTER TABLE invoice_emails ADD COLUMN photo_ids TEXT;
