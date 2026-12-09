-- 0.2.42 (docs/plans/joinr-revision-guard-plan.md, approved by Todd 2026-12-09): the Joinr revision guard.
-- Additive only. lib/joinrguard.js works out "out of step" live from these columns and joinr_intake.

-- The Joinr revision the job was built from (Accept, Link, the automatic decision, Use revision N).
-- joinr_revision and joinr_won_at are that revision's number and won time, for the job page line
-- "Joinr revision 2, won 9 Dec"; joinr_applied_at is when the job took it.
ALTER TABLE jobs ADD COLUMN joinr_quote_id TEXT;
ALTER TABLE jobs ADD COLUMN joinr_revision INTEGER;
ALTER TABLE jobs ADD COLUMN joinr_won_at TEXT;
ALTER TABLE jobs ADD COLUMN joinr_applied_at TEXT;

-- An admin's Go ahead anyway: it holds only while the intake record's revision and status are still
-- joinr_override_quote_id and joinr_override_status (the next change in Joinr puts the block back).
ALTER TABLE jobs ADD COLUMN joinr_override_quote_id TEXT;
ALTER TABLE jobs ADD COLUMN joinr_override_status TEXT;
ALTER TABLE jobs ADD COLUMN joinr_override_by INTEGER REFERENCES users(id);
ALTER TABLE jobs ADD COLUMN joinr_override_at TEXT;
ALTER TABLE jobs ADD COLUMN joinr_override_reason TEXT;

-- The one-off fill (plan section 7): a job whose latest decided record is NOT flagged "Changed in
-- Joinr" was built from (or reviewed against) the revision that record holds. A job whose record is
-- flagged is left empty, so it shows as out of step until someone uses the revision.
UPDATE jobs
   SET joinr_quote_id = (SELECT i.quote_id FROM joinr_intake i WHERE i.id = (
         SELECT MAX(i2.id) FROM joinr_intake i2 WHERE i2.job_id = jobs.id AND i2.state IN ('accepted','linked'))),
       joinr_revision = (SELECT CASE WHEN json_valid(i.payload) AND json_type(i.payload, '$.revision') = 'integer'
                                     THEN json_extract(i.payload, '$.revision') END
                           FROM joinr_intake i WHERE i.id = (
         SELECT MAX(i2.id) FROM joinr_intake i2 WHERE i2.job_id = jobs.id AND i2.state IN ('accepted','linked'))),
       joinr_won_at = (SELECT CASE WHEN json_valid(i.payload) AND json_type(i.payload, '$.wonAt') = 'text'
                                   THEN json_extract(i.payload, '$.wonAt') END
                         FROM joinr_intake i WHERE i.id = (
         SELECT MAX(i2.id) FROM joinr_intake i2 WHERE i2.job_id = jobs.id AND i2.state IN ('accepted','linked'))),
       joinr_applied_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
 WHERE EXISTS (
         SELECT 1 FROM joinr_intake i
          WHERE i.id = (SELECT MAX(i2.id) FROM joinr_intake i2 WHERE i2.job_id = jobs.id AND i2.state IN ('accepted','linked'))
            AND i.changed = 0);
