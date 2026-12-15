// 085_job_number_from_quote: a job's ID follows its Joinr quote number (Todd 2026-12-15, docs/plans/job-number-plan.md).
// Additive only. (1) A trigger: when a job's quote_number is set or changed, a job whose job_number is still the
// generic Crosscuts one (J-0123) takes the trimmed quote number as its job_number, by the same rule as insert
// trigger trg_jobs_job_number (non-empty, not starting J-, not another job's job_number, NOCASE). A job with any
// other job_number is never changed. (2) A one-off backfill Todd approved: every generic-numbered job whose quote
// number is used by exactly one job (NOCASE, all jobs) and is free as a job_number takes it. One audit row each.
// The runner has written its VACUUM INTO backup and wraps up(db) in a transaction. Never require app code here.

const GENERIC = "upper(NEW.job_number) GLOB 'J-[0-9]*' AND substr(NEW.job_number, 3) NOT GLOB '*[^0-9]*'";

function up(db) {
  db.exec(`
    CREATE TRIGGER trg_jobs_job_number_from_quote AFTER UPDATE OF quote_number ON jobs
    WHEN ${GENERIC}
     AND trim(coalesce(NEW.quote_number, '')) <> ''
     AND upper(substr(trim(NEW.quote_number), 1, 2)) <> 'J-'
     AND NOT EXISTS (SELECT 1 FROM jobs o
                      WHERE o.id <> NEW.id
                        AND o.job_number = trim(NEW.quote_number) COLLATE NOCASE)
    BEGIN
      UPDATE jobs SET job_number = trim(NEW.quote_number) WHERE id = NEW.id;
    END;
  `);

  const jobs = db
    .prepare(
      `SELECT id, job_number, trim(quote_number) AS qn FROM jobs
        WHERE upper(job_number) GLOB 'J-[0-9]*' AND substr(job_number, 3) NOT GLOB '*[^0-9]*'
          AND trim(coalesce(quote_number, '')) <> '' AND upper(substr(trim(quote_number), 1, 2)) <> 'J-'
        ORDER BY id`
    )
    .all();
  const users = db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE trim(quote_number) = ? COLLATE NOCASE");
  const held = db.prepare("SELECT 1 AS x FROM jobs WHERE id <> ? AND job_number = ? COLLATE NOCASE");
  const set = db.prepare("UPDATE jobs SET job_number = ? WHERE id = ?");
  const log = db.prepare(
    `INSERT INTO audit_log (actor_user_id, actor_label, action, entity_type, entity_id, before_json, after_json)
     VALUES (NULL, 'migration 085', 'job.renumber', 'job', ?, ?, ?)`
  );
  let done = 0;
  for (const j of jobs) {
    if (users.get(j.qn).n !== 1 || held.get(j.id, j.qn)) continue;
    set.run(j.qn, j.id);
    log.run(String(j.id), JSON.stringify({ job_number: j.job_number }), JSON.stringify({ job_number: j.qn, reason: "quote number" }));
    done += 1;
  }
  console.log(`[migrate] 085: ${done} job(s) renumbered to their quote number`);
}

module.exports = { up };
