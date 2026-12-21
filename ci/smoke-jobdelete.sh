# Delete a job smoke (0.2.63, docs/plans/job-delete-plan.md): GET /api/job-records/:id/delete-check and
# DELETE /api/job-records/:id, admins only, only a job with nothing attached. Sourced by ci/smoke.sh after
# the job merge suite, so it shares that script's helpers (step, req, expect_status, expect_jq, expect_eq,
# jqr, fail, ok), the cookie jars ($ADMIN $DPM $SCHED), $BASE and $CONTAINER. No shebang and no `set`: the
# caller owns both. Made-up names only; it does not assume a pristine database. Every table is checked by
# ci/jobdelete-check.js on a throwaway database (and a table with a job_id column it does not class fails).

# ============================================================================
step "jobdelete. admins only, nothing attached, auto rows go, numbers not reused"
# ============================================================================

JD="$(date +%s)"
JD_WEEK="2031-04-07"

jd_exec() { # SQL [args...] -> last inserted row id
  docker exec "$CONTAINER" node -e '
const D = require("better-sqlite3");
const d = new D("/data/db/photos.db");
d.pragma("busy_timeout = 5000");
const [sql, ...args] = process.argv.slice(1);
console.log(String(d.prepare(sql).run(...args).lastInsertRowid));
d.close();' "$@" | tr -d '\r'
}
jd_val() { # SQL [args...] -> the first row's v
  docker exec "$CONTAINER" node -e '
const D = require("better-sqlite3");
const d = new D("/data/db/photos.db", { readonly: true });
const [sql, ...args] = process.argv.slice(1);
const r = d.prepare(sql).get(...args);
process.stdout.write(String(r ? r.v : "null"));' "$@" | tr -d '\r'
}
jd_job() { # NAME -> JD_JOB, JD_NUM
  req POST /api/job-records "$DPM" "{\"name\":\"$1\",\"stage\":\"quoted\"}"
  expect_status 201 "make job $1"
  JD_JOB=$(jqr '.id')
  JD_NUM=$(jqr '.jobNumber // ""')
}

echo "--- the page ---"
req GET /jobdelete.js "$DPM"; expect_status 200 "GET /jobdelete.js"
case $BODY in *'can("users.admin")'*) ok ;; *) fail "jobdelete.js does not hide the menu line without users.admin" ;; esac
req GET /job.html "$DPM"
case $BODY in *'id="jobMerge"'*'id="jobDelete"'*'id="meta"'*jobmerge.js*jobdelete.js*) ok ;; *) fail "job.html has no Delete job line after Merge and Link, before the facts" ;; esac

echo "--- admins only ---"
jd_job "JD Empty Tamworth $JD"
JD_E=$JD_JOB
JD_E_NUM=$JD_NUM
req GET "/api/job-records/$JD_E/delete-check" "$DPM"; expect_status 403 "a project manager (jobs.edit, not admin) can't check"
req DELETE "/api/job-records/$JD_E" "$DPM";            expect_status 403 "a project manager can't delete"
req DELETE "/api/job-records/$JD_E" "$SCHED";          expect_status 403 "scheduling can't delete"
req GET "/api/job-records/$JD_E" "$DPM";               expect_status 200 "the job is still there"

echo "--- an empty job deletes ---"
req GET "/api/job-records/$JD_E/delete-check" "$ADMIN"
expect_status 200 "the admin checks"
expect_jq ".canDelete == true and .attached == [] and .job.id == $JD_E and .job.name == \"JD Empty Tamworth $JD\"" "nothing attached: it can be deleted"
req DELETE "/api/job-records/$JD_E" "$ADMIN"
expect_status 200 "the admin deletes it"
expect_jq ".deleted.id == $JD_E and .deleted.name == \"JD Empty Tamworth $JD\"" "the answer names the deleted job"
req GET "/api/job-records/$JD_E" "$ADMIN";             expect_status 404 "the job is gone"
req DELETE "/api/job-records/$JD_E" "$ADMIN";          expect_status 404 "deleting it again"
req GET "/api/job-records/$JD_E/delete-check" "$ADMIN"; expect_status 404 "checking a deleted job"
req GET "/api/job-records/999999999/delete-check" "$ADMIN"; expect_status 404 "an unknown job"
req GET "/api/audit?action=job.delete&entityType=job&entityId=$JD_E&limit=1" "$ADMIN"
expect_status 200 "the audit log"
expect_jq ".total == 1" "one job.delete audit row"
JD_AUD=$(jd_val "SELECT json_extract(before_json, '\$.name') || '|' || json_extract(after_json, '\$.reason') AS v FROM audit_log WHERE action = 'job.delete' AND entity_id = ?" "$JD_E")
expect_eq "$JD_AUD" "JD Empty Tamworth $JD|deleted" "the audit row keeps the job's details"

echo "--- something attached: refused with the list ---"
jd_job "JD Busy Ballarat $JD"
JD_B=$JD_JOB
req POST /api/rows "$SCHED" "{\"weekStart\":\"$JD_WEEK\",\"panel\":\"installing\",\"jobId\":$JD_B}"
expect_status 201 "put it on the board"
jd_exec "INSERT INTO photos (filename, thumb_filename, width, height, job_id) VALUES (?, ?, 10, 10, ?)" "jd-$JD.jpg" "jd-$JD-t.jpg" "$JD_B" >/dev/null || fail "inserting a photo failed"
jd_exec "INSERT INTO invoices (job_id, kind, status) VALUES (?, 'extra', 'pending')" "$JD_B" >/dev/null || fail "inserting an invoice failed"
req GET "/api/job-records/$JD_B/delete-check" "$ADMIN"
expect_status 200 "check the busy job"
expect_jq '.canDelete == false' "it can't be deleted"
expect_jq '([.attached[].what] | index("photo")) != null and ([.attached[].what] | map(test("^invoices?$")) | any) and ([.attached[].what] | index("board row")) != null' "it lists the photo, the invoices (with those the board raised) and the board row"
expect_jq '[.attached[] | select(.what == "photo")][0].count == 1' "with counts"
req DELETE "/api/job-records/$JD_B" "$ADMIN"
expect_status 409 "the delete is refused"
expect_jq '(.attached | length) >= 3 and (.error | test("can.t be deleted"))' "409 with the list"
req GET "/api/job-records/$JD_B" "$ADMIN";  expect_status 200 "the busy job stays"

echo "--- the rows Crosscuts made go with it ---"
jd_job "JD Auto Wodonga $JD"
JD_A=$JD_JOB
req POST "/api/job-records/$JD_A/people" "$ADMIN"
expect_status 201 "a name on the job"
jd_exec "INSERT INTO job_steps (job_id, step, done_at) VALUES (?, 'drawn', '2026-12-01T00:00:00.000Z')" "$JD_A" >/dev/null || fail "inserting a step failed"
jd_exec "INSERT INTO follows (user_id, entity_type, entity_id) VALUES (1, 'job', ?)" "$JD_A" >/dev/null || fail "inserting a follow failed"
req GET "/api/job-records/$JD_A/delete-check" "$ADMIN"
expect_jq '.canDelete == true and ([.goes[].what] | index("name on the job")) != null and ([.goes[].what] | index("ticked project step")) != null' "they don't block, and are listed as going with it"
req DELETE "/api/job-records/$JD_A" "$ADMIN"
expect_status 200 "deleted"
JD_LEFT=$(jd_val "SELECT (SELECT COUNT(*) FROM job_people WHERE job_id = ?) + (SELECT COUNT(*) FROM job_steps WHERE job_id = ?) + (SELECT COUNT(*) FROM follows WHERE entity_type = 'job' AND entity_id = ?) AS v" "$JD_A" "$JD_A" "$JD_A")
expect_eq "$JD_LEFT" "0" "its people, steps and follows are gone"

echo "--- numbers are not reused ---"
jd_job "JD Newest Bendigo $JD"
JD_N=$JD_JOB
JD_N_NUM=$JD_NUM
req DELETE "/api/job-records/$JD_N" "$ADMIN"
expect_status 200 "delete the newest job"
jd_job "JD Next Shepparton $JD"
[ "$JD_JOB" -gt "$JD_N" ] && ok || fail "the next job took id $JD_JOB, not past the deleted $JD_N"
[ "$JD_NUM" != "$JD_N_NUM" ] && ok || fail "the next job took the deleted job's number $JD_N_NUM"
[ "$JD_NUM" != "$JD_E_NUM" ] && ok || fail "the next job took an earlier deleted job's number $JD_E_NUM"

echo "--- every table: the throwaway-database check ---"
docker cp "$(dirname "$0")/jobdelete-check.js" "$CONTAINER":/tmp/jobdelete-check.js
JD_CHECK=$(docker exec "$CONTAINER" node /tmp/jobdelete-check.js 2>&1 | tr -d '\r') || fail "jobdelete-check.js failed: ${JD_CHECK: -600}"
case $JD_CHECK in *"jobdelete-check: ok"*) ok ;; *) fail "jobdelete-check.js did not report ok: ${JD_CHECK: -600}" ;; esac
