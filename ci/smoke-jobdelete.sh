# Delete a job smoke (0.2.63, docs/plans/job-delete-plan.md): GET /api/job-records/:id/delete-check and
# DELETE /api/job-records/:id, admins only, only a job with nothing attached. Untouched invoices Crosscuts
# made go with the job; any other invoice blocks. A deleted job's number is never used again. Sourced by ci/smoke.sh after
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
jd_exec "INSERT INTO invoices (job_id, kind, status) VALUES (?, 'extra', 'pending')" "$JD_B" >/dev/null || fail "inserting an extra invoice failed"
req GET "/api/job-records/$JD_B/delete-check" "$ADMIN"
expect_status 200 "check the busy job"
expect_jq '.canDelete == false' "it can't be deleted"
expect_jq '([.attached[].what] | index("photo")) != null and ([.attached[].what] | index("extra invoice")) != null and ([.attached[].what] | index("board row")) != null' "it lists the photo, the extra invoice and the board row"
expect_jq '[.attached[] | select(.what == "photo")][0].count == 1' "with counts"
req DELETE "/api/job-records/$JD_B" "$ADMIN"
expect_status 409 "the delete is refused"
expect_jq '(.attached | length) >= 3 and (.error | test("can.t be deleted"))' "409 with the list"
req GET "/api/job-records/$JD_B" "$ADMIN";  expect_status 200 "the busy job stays"

echo "--- invoices: untouched ones Crosscuts made go, any other blocks ---"
req POST /api/job-records "$DPM" "{\"name\":\"JD Won Mildura $JD\",\"stage\":\"won\",\"valueCents\":1200000}"
expect_status 201 "a won job with a value"
JD_W=$(jqr '.id')
JD_WINV=$(jd_val "SELECT COUNT(*) AS v FROM invoices WHERE job_id = ? AND number IS NULL AND status IN ('pending','due')" "$JD_W")
[ "$JD_WINV" -ge 1 ] && ok || fail "the won job has no invoice Crosscuts made ($JD_WINV)"
req GET "/api/job-records/$JD_W/delete-check" "$ADMIN"
expect_jq '.canDelete == true and ([.goes[].what] | map(test("^unissued invoices? Crosscuts made$")) | any)' "its untouched invoices don't block and go with it"
req DELETE "/api/job-records/$JD_W" "$ADMIN"
expect_status 200 "deleted with its untouched invoices"
expect_eq "$(jd_val "SELECT COUNT(*) AS v FROM invoices WHERE job_id = ?" "$JD_W")" "0" "the invoices are gone"
JD_WAUD=$(jd_val "SELECT json_array_length(json_extract(after_json, '\$.removed.invoices')) AS v FROM audit_log WHERE action = 'job.delete' AND entity_id = ?" "$JD_W")
expect_eq "$JD_WAUD" "$JD_WINV" "the audit row lists the invoices removed"
req POST /api/job-records "$DPM" "{\"name\":\"JD Issued Swan Hill $JD\",\"stage\":\"won\",\"valueCents\":1200000}"
JD_I=$(jqr '.id')
jd_exec "UPDATE invoices SET status = 'issued', number = ?, issue_date = '2026-12-01', total_cents = 120000 WHERE job_id = ? AND kind = 'deposit'" "JD-$JD" "$JD_I" >/dev/null || fail "issuing failed"
req GET "/api/job-records/$JD_I/delete-check" "$ADMIN"
expect_jq '.canDelete == false and ([.attached[] | select(.what == "issued invoice")] | length) == 1' "an issued invoice blocks and is named"
req DELETE "/api/job-records/$JD_I" "$ADMIN"
expect_status 409 "refused"
jd_exec "UPDATE invoices SET status = 'due', number = NULL, issue_date = NULL, total_cents = NULL, notes = 'ring first' WHERE job_id = ? AND kind = 'deposit'" "$JD_I" >/dev/null || fail "editing failed"
req GET "/api/job-records/$JD_I/delete-check" "$ADMIN"
expect_jq '.canDelete == false and ([.attached[].what] | index("invoice someone has worked on")) != null' "an invoice edited by hand blocks"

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

echo "--- a deleted job's number from a quote: refused for a person, avoided by Joinr ---"
JD_QN="JDQ$JD"
req POST /api/job-records "$DPM" "{\"name\":\"JD Quoted Echuca $JD\",\"quoteNumber\":\"$JD_QN\"}"
expect_status 201 "a job with a quote number"
expect_jq ".jobNumber == \"$JD_QN\"" "its number is the quote number"
JD_Q=$(jqr '.id')
req DELETE "/api/job-records/$JD_Q" "$ADMIN";  expect_status 200 "deleted"
req POST /api/job-records "$DPM" "{\"name\":\"JD Again Echuca $JD\",\"quoteNumber\":\" ${JD_QN,,} \"}"
expect_status 400 "a new job typing the deleted number (any case, spaces) is refused"
expect_jq ".error | test(\"^$JD_QN was used by a deleted job \\\\(JD Quoted Echuca $JD, deleted [0-9-]+\\\\)\\\\. Use another number\\\\.$\")" "with a plain message"
jd_job "JD Generic Kyabram $JD"
JD_G=$JD_JOB
JD_G_NUM=$JD_NUM
req PATCH "/api/job-records/$JD_G" "$DPM" "{\"quoteNumber\":\"$JD_QN\"}"
expect_status 400 "editing a job to the deleted number is refused"
req GET "/api/job-records/$JD_G" "$DPM"
expect_jq ".jobNumber == \"$JD_G_NUM\" and .quoteNumber == null" "the job is unchanged"
JD_ROOT="jd-root-$JD"
jd_exec "INSERT INTO joinr_intake (root_quote_id, quote_id, quote_number, joinr_status, last_event, payload, state) VALUES (?, ?, ?, 'won', 'won', ?, 'new')" \
  "$JD_ROOT" "jd-q-$JD" "$JD_QN" \
  "$(jq -nc --arg r "$JD_ROOT" --arg q "jd-q-$JD" '{rootQuoteId:$r, quoteId:$q, clientName:"JD Intake Client", siteAddress:"9 Made Up Lane", valueIncGstCents:550000, wonAt:"2026-12-20T01:00:00Z", spec:{sheetCount:2, twoPac:false}}')" >/dev/null || fail "inserting the intake row failed"
JD_IN=$(jd_val "SELECT id AS v FROM joinr_intake WHERE root_quote_id = ?" "$JD_ROOT")
req POST "/api/joinr/intake/$JD_IN/accept" "$DPM" '{}'
expect_status 200 "Joinr's quote with the deleted number is accepted (never refused)"
expect_jq ".job.quoteNumber == \"$JD_QN\" and (.job.jobNumber | test(\"^J-[0-9]+$\"))" "the job gets a J- number and keeps the quote number"
JD_IJ=$(jqr '.job.id')
expect_eq "$(jd_val "SELECT COUNT(*) AS v FROM audit_log WHERE action = 'job.renumber' AND entity_id = ? AND after_json LIKE '%deleted job%'" "$JD_IJ")" "1" "the job's history says why"

echo "--- every table: the throwaway-database check ---"
docker cp "$(dirname "$0")/jobdelete-check.js" "$CONTAINER":/tmp/jobdelete-check.js
JD_CHECK=$(docker exec "$CONTAINER" node /tmp/jobdelete-check.js 2>&1 | tr -d '\r') || fail "jobdelete-check.js failed: ${JD_CHECK: -600}"
case $JD_CHECK in *"jobdelete-check: ok"*) ok ;; *) fail "jobdelete-check.js did not report ok: ${JD_CHECK: -600}" ;; esac
