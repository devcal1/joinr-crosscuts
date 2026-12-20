# Job merge smoke (0.2.33, docs/plans/job-merge-plan.md): the shared job and quote search, the board's
# smart picker (a picked job is reused, a picked Joinr quote finds the job that holds it, and since
# 2026-12-18 the board never makes a job: a typed name or an unheld quote is refused),
# Merge into another job, Link to Joinr quote and Possible duplicates. Sourced by ci/smoke.sh after the
# jobs-as-containers suite, so it shares that script's helpers (step, req, expect_status, expect_jq,
# expect_eq, jqr, fail, ok) and the cookie jars ($ADMIN $DPM $SCHED $ACCT $SHOW), $BASE, $WORK and
# $CONTAINER. No shebang and no `set`: the caller owns both. Made-up names only (each section has its
# own made-up word, so the fuzzy search never crosses sections); it removes its quotes and the open-quotes
# cache at the end and does not assume a pristine database. The merge of every table is checked by
# ci/jobmerge-check.js on a throwaway database (and the check that a table with a job_id column the
# merge does not know fails).

# ============================================================================
step "jobmerge. search, board picker, merge, link to quote, possible duplicates"
# ============================================================================

JM="$(date +%s)"
JM_WS="qxsearch$JM"
JM_WB="qxboard$JM"
JM_WQ="qxquote$JM"
JM_WM="qxmerge$JM"
JM_WL="qxlink$JM"
JM_WD="qxdupes$JM"
JM_WEEK="2031-03-03"
JM_WEEK2="2031-03-10"

jm_exec() { # SQL [args...] -> last inserted row id
  docker exec "$CONTAINER" node -e '
const D = require("better-sqlite3");
const d = new D("/data/db/photos.db");
d.pragma("busy_timeout = 5000");
const [sql, ...args] = process.argv.slice(1);
const info = d.prepare(sql).run(...args);
console.log(String(info.lastInsertRowid));
d.close();' "$@" | tr -d '\r'
}
jm_q() { # SQL [args...] -> rows as JSON
  docker exec "$CONTAINER" node -e '
const D = require("better-sqlite3");
const d = new D("/data/db/photos.db", { readonly: true });
const [sql, ...args] = process.argv.slice(1);
process.stdout.write(JSON.stringify(d.prepare(sql).all(...args)));' "$@" | tr -d '\r'
}
jm_val() { jm_q "$@" | jq -r '.[0].v // "null"'; }

# A Joinr open quote in the cache: jm_quote ID STATUS NUMBER CLIENT ADDRESS LABEL
jm_quote() {
  jm_exec "INSERT INTO joinr_open_quotes (quote_id, root_quote_id, quote_number, status, client_name, site_address, label, value_inc_gst_cents, sent_at, won_at, updated_at, url, fetched_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 1234500, '2099-01-01T00:00:00.000Z', NULL, '2099-01-01T00:00:00.000Z', ?, '2099-01-01T00:00:00.000Z')" \
    "$1" "r-$1" "$3" "$2" "$4" "$5" "$6" "https://joinr.example.test/quotes/$1" >/dev/null || fail "inserting quote $1 failed"
}
# A won quote waiting in the inbox for it: jm_intake ID NUMBER STATE
jm_intake() {
  jm_exec "INSERT INTO joinr_intake (root_quote_id, quote_id, quote_number, joinr_status, last_event, payload, state) VALUES (?, ?, ?, 'won', 'won', ?, ?)" \
    "r-$1" "$1" "$2" \
    "$(jq -nc --arg r "r-$1" --arg q "$1" '{rootQuoteId:$r, quoteId:$q, clientName:"JM Intake Client", siteAddress:"1 Made Up Road", valueIncGstCents:777000, wonAt:"2026-11-20T01:00:00Z", spec:{sheetCount:3, twoPac:false}}')" \
    "$3" >/dev/null || fail "inserting the intake row for $1 failed"
}

jm_q1="d3300000-0000-4000-8000-000000000001"  # sent: searched, picked on the board, then won
jm_q2="d3300000-0000-4000-8000-000000000002"  # won, listed
jm_q3="d3300000-0000-4000-8000-000000000003"  # sent: picked from To start
jm_q4="d3300000-0000-4000-8000-000000000004"  # sent: linked from a job page
jm_q5="d3300000-0000-4000-8000-000000000005"  # won, waiting in the inbox: linked from a job page
jm_q6="d3300000-0000-4000-8000-000000000006"  # sent: unheld, a possible duplicate of a board-typed job
jm_q7="d3300000-0000-4000-8000-000000000007"  # sent, dealt with in intake: never listed
jm_q8="d3300000-0000-4000-8000-000000000008"  # sent: nothing to do with any job
jm_exec "DELETE FROM joinr_open_quotes WHERE quote_id LIKE 'd3300000-%'" >/dev/null
jm_exec "DELETE FROM joinr_intake WHERE quote_id LIKE 'd3300000-%'" >/dev/null
jm_exec "INSERT OR IGNORE INTO joinr_open_quotes_meta (id) VALUES (1)" >/dev/null
jm_exec "UPDATE joinr_open_quotes_meta SET fetched_at = '2099-01-01T00:00:00.000Z', last_error = NULL" >/dev/null

echo "--- the migration and the assets ---"
JM_TBL=$(jm_val "SELECT COUNT(*) AS v FROM sqlite_master WHERE type = 'table' AND name = 'job_not_duplicate'")
expect_eq "$JM_TBL" "1" "migration 073 made job_not_duplicate"
req GET /jobpicker.js "$SCHED";  expect_status 200 "GET /jobpicker.js"
req GET /jobpicker.css "$SCHED"; expect_status 200 "GET /jobpicker.css"
req GET /jobmerge.js "$DPM";     expect_status 200 "GET /jobmerge.js"
req GET /jobmerge.css "$DPM";    expect_status 200 "GET /jobmerge.css"
req GET /schedule.html "$SCHED"
case $BODY in *jobpicker.js*jobpicker.css* | *jobpicker.css*jobpicker.js*) ok ;; *) fail "schedule.html does not load the job picker" ;; esac
req GET /schedule.js "$SCHED"
case $BODY in *'"list", "jobNamesList"'*) fail "schedule.js still sets the native datalist on the Add job inputs" ;; *) ok ;; esac
case $BODY in *JobPicker.attach*) ok ;; *) fail "schedule.js does not attach the job picker" ;; esac
req GET /job.html "$DPM"
case $BODY in *'id="jobMerge"'*jobmerge.js*) ok ;; *) fail "job.html has no Merge and Link under More" ;; esac
req GET /jobs.html "$DPM"
case $BODY in *jobmerge.js*jobs.js*) ok ;; *) fail "jobs.html does not load jobmerge.js before jobs.js" ;; esac

echo "--- search: words in any order, name first ---"
req POST /api/job-records "$DPM" "{\"name\":\"THC 10 $JM_WS St\",\"clientName\":\"Echuca Client $JM_WS\",\"siteAddress\":\"10 $JM_WS St, Echuca\",\"stage\":\"won\"}"
expect_status 201 "a real job to search for"
JM_K=$(jqr '.id')
JM_T=$(legacy_board_job "$JM_WS st" on_board)
req POST /api/rows "$SCHED" "{\"weekStart\":\"$JM_WEEK\",\"panel\":\"installing\",\"jobId\":$JM_T}"
expect_status 201 "a job typed freehand on an older board, put on a week"
req POST /api/job-records "$DPM" "{\"name\":\"Hidden $JM_WS archived\",\"stage\":\"won\"}"
JM_ARCH=$(jqr '.id')
req PATCH "/api/job-records/$JM_ARCH" "$DPM" '{"archived":true}'
expect_status 200 "an archived job"
jm_quote "$jm_q1" sent "JM$JM-Q1" "Quote Client $JM_WS" "10 $JM_WS St, Echuca" "$JM_WS Echuca kitchen"
jm_quote "$jm_q2" won "JM$JM-Q2" "Won Client $JM_WS" "2 $JM_WS Rd" ""
jm_quote "$jm_q7" sent "JM$JM-Q7" "Dealt With $JM_WS" "3 $JM_WS Rd" ""
jm_intake "$jm_q7" "JM$JM-Q7" accepted

req GET "/api/job-records/search?q=$JM_WS%20st" "$SCHED"
expect_status 200 "the board (board.edit) may search"
expect_jq ".jobs[0].id == $JM_T" "the job whose name starts with what was typed comes first"
expect_jq "([.jobs[].id] | contains([$JM_K, $JM_T]))" "the real job is listed too"
expect_jq "([.jobs[].id] | index($JM_ARCH)) == null" "an archived job is not listed"
expect_jq "([.quotes[].id] | index(\"$jm_q1\")) != null and ([.quotes[].id] | index(\"$jm_q2\")) == null and ([.quotes[].id] | index(\"$jm_q7\")) == null" "sent quotes are listed; won ones are not, nor a dealt-with one"
expect_jq ".quotes[] | select(.id == \"$jm_q1\") | .quoteNumber == \"JM$JM-Q1\" and .label == \"$JM_WS Echuca kitchen\" and .joinrStatus == \"sent\"" "a quote carries its number, label and status"
req GET "/api/job-records/search?q=st%20$JM_WS" "$SCHED"
expect_jq "([.jobs[].id] | contains([$JM_K, $JM_T]))" "words in any order"
req GET "/api/job-records/search?q=echuca%20client" "$DPM"
expect_jq "([.jobs[].id] | index($JM_K)) != null" "matches the client"
req GET "/api/job-records/search?q=echuca%20$JM_WS" "$DPM"
expect_jq "([.jobs[].id] | index($JM_K)) != null and ([.jobs[].id] | index($JM_T)) == null" "every word must match (the typed job has no echuca)"
req GET "/api/job-records/search?q=$JM_WS&kind=jobs&exclude=$JM_K" "$DPM"
expect_jq "([.jobs[].id] | index($JM_K)) == null and .quotes == []" "exclude leaves a job out; kind=jobs lists no quotes"
req GET "/api/job-records/search?q=$JM_WS&kind=quotes&won=1" "$DPM"
expect_jq "([.quotes[].id] | index(\"$jm_q2\")) != null and .jobs == []" "won=1 lists won quotes; kind=quotes lists no jobs"
req GET "/api/job-records/search?q=" "$DPM"
expect_jq '.jobs == [] and .quotes == []' "nothing typed, nothing listed"
req GET "/api/job-records/search?q=$JM_WS" "$SHOW"
expect_status 403 "showroom can't search"
req GET "/api/job-records/search?q=$JM_WS"
expect_status 401 "logged out can't search"

echo "--- the board picker: a picked job is reused ---"
req GET "/api/job-records?q=$JM_WS" "$DPM"
JM_N0=$(jqr 'length')
req POST /api/rows "$SCHED" "{\"weekStart\":\"$JM_WEEK2\",\"panel\":\"manufacturing\",\"jobId\":$JM_K}"
expect_status 201 "pick the real job into a week panel"
expect_jq ".jobId == $JM_K" "the row is on the picked job"
req GET "/api/job-records?q=$JM_WS" "$DPM"
expect_eq "$(jqr 'length')" "$JM_N0" "no second job was made"
req GET "/api/job-records/$JM_K" "$DPM"
expect_jq ".onBoardWeeks | index(\"$JM_WEEK2\") != null" "the picked job is on that week"
expect_jq '.stage == "on_board"' "the picked job is on the board"
req POST /api/jobs/backlog "$SCHED" "{\"jobId\":$JM_K}"
expect_status 409 "a job already on the board can't go into To start"
req POST /api/job-records "$DPM" "{\"name\":\"Backlog Pick $JM_WB\",\"stage\":\"won\"}"
JM_B=$(jqr '.id')
req POST /api/jobs/backlog "$SCHED" "{\"jobId\":$JM_B}"
expect_status 201 "pick a job into To start"
expect_jq ".jobId == $JM_B" "To start holds the picked job, not a new one"
JM_BL=$(jqr '.id')
req GET "/api/job-records/$JM_B" "$DPM"
expect_jq '.inBacklog == true and .stage == "ready_to_cut"' "the picked job waits in To start, ready to cut"
req POST /api/jobs/backlog "$SCHED" "{\"jobId\":$JM_B}"
expect_status 200 "picking it again changes nothing"
expect_jq ".id == $JM_BL" "the same To start place"
JM_JOBS0=$(jm_val "SELECT COUNT(*) AS v FROM jobs")
req POST /api/jobs/backlog "$SCHED" "{\"name\":\"Typed $JM_WB\"}"
expect_status 400 "a typed name that is no job is refused in To start"
expect_jq '.error == "Pick a job from the list. To add a new job, use New job on Projects > Jobs first."' "with the plain message"
req POST /api/rows "$SCHED" "{\"weekStart\":\"$JM_WEEK\",\"panel\":\"manufacturing\",\"jobName\":\"Typed $JM_WB\"}"
expect_status 400 "and in a week panel"
expect_jq '.error == "Pick a job from the list. To add a new job, use New job on Projects > Jobs first."' "with the same message"
expect_eq "$(jm_val "SELECT COUNT(*) AS v FROM jobs")" "$JM_JOBS0" "the board made no job"
expect_eq "$(jm_val "SELECT COUNT(*) AS v FROM jobs WHERE name = ?" "Typed $JM_WB")" "0" "nothing named that exists"
req POST /api/jobs/backlog "$SCHED" "{\"name\":\"backlog pick $JM_WB\"}"
expect_status 200 "the exact name of one job (any case) is that job, already in To start"
expect_jq ".jobId == $JM_B" "the named job, not a new one"
req POST /api/jobs/backlog "$SCHED" '{}'
expect_status 400 "nothing to add"
req POST /api/jobs/backlog "$SCHED" '{"jobId":999999999}'
expect_status 404 "a job that does not exist"
req POST /api/rows "$SCHED" "{\"weekStart\":\"$JM_WEEK\",\"panel\":\"manufacturing\",\"jobId\":$JM_B}"
expect_status 201 "pick the To start job into a week"

echo "--- the board picker: a picked Joinr quote is used only through the job that holds it ---"
JM_JOBS0=$(jm_val "SELECT COUNT(*) AS v FROM jobs")
req POST /api/rows "$SCHED" "{\"weekStart\":\"$JM_WEEK\",\"panel\":\"installing\",\"quoteId\":\"$jm_q1\"}"
expect_status 400 "a quote no job holds is refused"
expect_jq '.error == "That Joinr quote has no job in Crosscuts yet. Make the job on Projects > Jobs first, then pick it here."' "with the plain message"
expect_eq "$(jm_val "SELECT COUNT(*) AS v FROM jobs")" "$JM_JOBS0" "no job was made from the quote"
req POST /api/job-records "$DPM" "{\"name\":\"$JM_WS Echuca kitchen\",\"quoteNumber\":\"JM$JM-Q1\",\"clientName\":\"Quote Client $JM_WS\",\"siteAddress\":\"10 $JM_WS St, Echuca\",\"joinrQuoteUrl\":\"https://joinr.example.test/quotes/$jm_q1\",\"stage\":\"won\"}"
expect_status 201 "the job is made in Projects, with the quote's number"
JM_J=$(jqr '.id')
req POST /api/rows "$SCHED" "{\"weekStart\":\"$JM_WEEK\",\"panel\":\"installing\",\"quoteId\":\"$jm_q1\"}"
expect_status 201 "now the quote picks into a week panel"
expect_jq ".jobId == $JM_J and .jobName == \"$JM_WS Echuca kitchen\"" "on the job that holds the quote"
req GET "/api/job-records/$JM_J" "$DPM"
expect_jq ".quoteNumber == \"JM$JM-Q1\" and .externalRef == null" "the job has the quote number, with no Joinr link yet"
req POST /api/rows "$SCHED" "{\"weekStart\":\"$JM_WEEK2\",\"panel\":\"installing\",\"quoteId\":\"$jm_q1\"}"
expect_status 201 "picking the same quote again"
expect_jq ".jobId == $JM_J" "uses the job that already holds it"
req GET "/api/job-records?q=JM$JM-Q1" "$DPM"
expect_eq "$(jqr 'length')" "1" "one job holds the quote number"
jm_quote "$jm_q3" sent "JM$JM-Q3" "Backlog Quote $JM_WQ" "3 $JM_WQ Ave" "$JM_WQ Ave job"
req POST /api/jobs/backlog "$SCHED" "{\"quoteId\":\"$jm_q3\"}"
expect_status 400 "To start refuses a quote no job holds"
req POST /api/job-records "$DPM" "{\"name\":\"$JM_WQ Ave job\",\"quoteNumber\":\"JM$JM-Q3\",\"stage\":\"won\"}"
JM_J3=$(jqr '.id')
req POST /api/jobs/backlog "$SCHED" "{\"quoteId\":\"$jm_q3\"}"
expect_status 201 "pick a Joinr quote a job holds into To start"
expect_jq ".jobId == $JM_J3" "To start holds that job"
req GET "/api/job-records/$JM_J3" "$DPM"
expect_jq ".quoteNumber == \"JM$JM-Q3\" and .inBacklog == true and .stage == \"ready_to_cut\"" "the job waits in To start, ready to cut"
req POST /api/rows "$SCHED" "{\"weekStart\":\"$JM_WEEK\",\"panel\":\"installing\",\"quoteId\":\"d3300000-0000-4000-8000-0000000000ff\"}"
expect_status 404 "a quote that is not listed"
req GET /api/pipeline/joinr-quotes "$DPM"
expect_status 200 "the Pipeline's Joinr lines"
expect_jq ".source == \"cache\" and ([.quotes[].id] | index(\"$jm_q1\")) == null" "a quote a job holds by number and link is not listed again in the Quoted column"
expect_jq "([.quotes[].id] | index(\"$jm_q2\")) != null" "other quotes are still listed"

echo "--- the quote is won: the job holding it is linked, not doubled ---"
jm_intake "$jm_q1" "JM$JM-Q1" new
JM_INTAKE_ID=$(jm_val "SELECT id AS v FROM joinr_intake WHERE quote_id = ?" "$jm_q1")
JM_AUTO=$(docker exec "$CONTAINER" node -e '
process.env.DB_DIR = "/data/db"; process.env.UPLOADS_DIR = "/data/uploads"; process.env.CONFIG_DIR = "/data/config";
const db = require("/app/db");
const intake = require("/app/lib/intake");
process.stdout.write(JSON.stringify(intake.autoDecide(db, Number(process.argv[1]))));
db.close();' "$JM_INTAKE_ID" | tr -d '\r' | tail -n 1)
expect_eq "$(printf '%s' "$JM_AUTO" | jq -r '.state')" "linked" "the win auto-links (same quote number)"
expect_eq "$(printf '%s' "$JM_AUTO" | jq -r '.jobId')" "$JM_J" "to the job that holds it, not a new one"
req GET "/api/job-records/$JM_J" "$DPM"
expect_jq ".externalRef == \"r-$jm_q1\" and .stage == \"on_board\"" "the job is now tied to the Joinr quote and stays on the board"
req GET "/api/job-records?q=JM$JM-Q1" "$DPM"
expect_eq "$(jqr 'length')" "1" "still one job for the quote"

echo "--- merge: the preview, the clashes and the merge ---"
JM_D=$(legacy_board_job "$JM_WM dup" on_board)
req POST /api/rows "$SCHED" "{\"weekStart\":\"$JM_WEEK\",\"panel\":\"installing\",\"jobId\":$JM_D}"
JM_DROW=$(jqr '.rowId')
req POST "/api/rows/$JM_DROW/assignments" "$SCHED" '{"day":"mon","workerId":1}'
expect_status 201 "a person on the duplicate's board row"
req POST /api/job-records "$DPM" "{\"name\":\"THC $JM_WM Real\",\"clientName\":\"Merge Client\",\"stage\":\"won\"}"
JM_KEEP=$(jqr '.id')
req POST /api/rows "$SCHED" "{\"weekStart\":\"$JM_WEEK\",\"panel\":\"installing\",\"jobId\":$JM_KEEP}"
JM_KROW=$(jqr '.rowId')
req POST "/api/rows/$JM_KROW/assignments" "$SCHED" '{"day":"tue","workerId":2}'
req POST "/api/job-records/$JM_D/notes" "$DPM" '{"body":"A note on the duplicate"}'
expect_status 201 "a note on the duplicate"
req GET "/api/job-records/$JM_D/merge-preview?into=$JM_KEEP" "$DPM"
expect_status 200 "the preview"
expect_jq ".ok == true and .clashes == [] and .counts.boardWeeks == 1 and .counts.notes == 1 and .dup.id == $JM_D and .keep.id == $JM_KEEP" "counts what will move"
expect_jq '.droppedSplit == null' "no split of its own, nothing said about one"
JM_SPLIT='[{"label":"Deposit","pct":30,"ready":"won","next":"projects"},{"label":"Progress payment","pct":40,"ready":"ordering","next":"ready_to_cut"},{"label":"Final payment","pct":30,"ready":"complete","next":"invoiced"}]'
jm_exec "UPDATE jobs SET invoice_split = ? WHERE id = ?" "$JM_SPLIT" "$JM_D" >/dev/null
req GET "/api/job-records/$JM_D/merge-preview?into=$JM_KEEP" "$DPM"
expect_jq '.ok == true and .droppedSplit.dup == "30/40/30" and (.droppedSplit.keep | test("^[0-9./]+$"))' "the preview names the duplicate's split that is dropped"
jm_exec "UPDATE jobs SET invoice_split = NULL WHERE id = ?" "$JM_D" >/dev/null
req GET "/api/job-records/$JM_D/merge-preview?into=$JM_D" "$DPM"
expect_status 400 "a job can't merge into itself"
req GET "/api/job-records/$JM_D/merge-preview?into=999999999" "$DPM"
expect_status 404 "a target that does not exist"
req POST "/api/job-records/$JM_D/merge" "$SHOW" "{\"into\":$JM_KEEP}"
expect_status 403 "showroom can't merge"
req POST "/api/job-records/$JM_D/merge" "$SCHED" "{\"into\":$JM_KEEP}"
expect_status 403 "scheduling (board.edit, no jobs.edit) can't merge"
req POST "/api/job-records/$JM_D/merge" "$DPM" '{}'
expect_status 400 "into is required"

# Both tied to different Joinr quotes: refused, nothing changes.
req POST /api/job-records "$DPM" "{\"name\":\"$JM_WM linked A\",\"externalRef\":\"jm-ref-a-$JM\"}"
JM_LA=$(jqr '.id')
req POST /api/job-records "$DPM" "{\"name\":\"$JM_WM linked B\",\"externalRef\":\"jm-ref-b-$JM\"}"
JM_LB=$(jqr '.id')
req GET "/api/job-records/$JM_LA/merge-preview?into=$JM_LB" "$DPM"
expect_jq '.ok == false and (.clashes[0] | test("linked to Joinr"))' "the preview names the clash"
req POST "/api/job-records/$JM_LA/merge" "$DPM" "{\"into\":$JM_LB}"
expect_status 409 "two jobs tied to different Joinr quotes are refused"
req GET "/api/job-records/$JM_LA" "$DPM"
expect_status 200 "the refused duplicate is still there"

req POST "/api/job-records/$JM_D/merge" "$DPM" "{\"into\":$JM_KEEP}"
expect_status 200 "merge the duplicate into the real job"
expect_jq ".kept == $JM_KEEP and .mergedFrom == $JM_D and .job.id == $JM_KEEP and .job.onBoardWeeks == [\"$JM_WEEK\"]" "the kept job answers, on the board that week"
req GET "/api/job-records/$JM_D" "$DPM"
expect_status 404 "the duplicate job is deleted"
req GET "/api/job-records/$JM_KEEP/notes" "$DPM"
expect_jq '[.notes[] | select(.body == "A note on the duplicate")] | length == 1' "its note moved"
req GET "/api/schedule?week=$JM_WEEK" "$SCHED"
expect_jq "([.weeks[0].installing[] | select(.jobId == $JM_KEEP)] | length) == 1" "one board row for the job that week"
JM_PEOPLE=$(jm_val "SELECT group_concat(day || worker_id) AS v FROM (SELECT day, worker_id FROM assignments WHERE week_row_id = $JM_KROW ORDER BY day)")
expect_eq "$JM_PEOPLE" "mon1,tue2" "the duplicate's person joined the kept row"
JM_AUD=$(jm_val "SELECT COUNT(*) AS v FROM audit_log WHERE action = 'job.merge' AND after_json LIKE '%merged job #$JM_D %'")
expect_eq "$JM_AUD" "1" "the audit log records the merge"
req POST "/api/job-records/$JM_D/merge" "$DPM" "{\"into\":$JM_KEEP}"
expect_status 404 "merging the deleted job again"

echo "--- every table: the throwaway-database check ---"
docker cp "$(dirname "$0")/jobmerge-check.js" "$CONTAINER":/tmp/jobmerge-check.js
JM_CHECK=$(docker exec "$CONTAINER" node /tmp/jobmerge-check.js 2>&1 | tr -d '\r') || fail "jobmerge-check.js failed: ${JM_CHECK: -600}"
case $JM_CHECK in *"jobmerge-check: ok"*) ok ;; *) fail "jobmerge-check.js did not report ok: ${JM_CHECK: -600}" ;; esac

echo "--- link to a Joinr quote ---"
req POST /api/job-records "$DPM" "{\"name\":\"Link Me $JM_WL\",\"stage\":\"quoted\"}"
JM_L=$(jqr '.id')
jm_quote "$jm_q4" sent "JM$JM-Q4" "Linked Client $JM_WL" "4 $JM_WL Way" "$JM_WL Way job"
req POST "/api/job-records/$JM_L/link-quote" "$SHOW" "{\"quoteId\":\"$jm_q4\"}"
expect_status 403 "showroom can't link"
req POST "/api/job-records/$JM_L/link-quote" "$SCHED" "{\"quoteId\":\"$jm_q4\"}"
expect_status 403 "scheduling can't link"
req POST "/api/job-records/$JM_L/link-quote" "$DPM" '{}'
expect_status 400 "quoteId is required"
req POST "/api/job-records/$JM_L/link-quote" "$DPM" '{"quoteId":"d3300000-0000-4000-8000-0000000000fe"}'
expect_status 404 "a quote that is not listed"
req POST "/api/job-records/$JM_L/link-quote" "$DPM" "{\"quoteId\":\"$jm_q4\"}"
expect_status 200 "link the job to a sent quote"
expect_jq ".quoteNumber == \"JM$JM-Q4\" and .clientName == \"Linked Client $JM_WL\" and .siteAddress == \"4 $JM_WL Way\" and (.joinrQuoteUrl | endswith(\"/$jm_q4\"))" "the job takes the number, link, client and site"
expect_jq ".jobNumber == \"JM$JM-Q4\"" "a generic J- job number becomes the linked quote number (0.2.48)"
req GET /api/pipeline/joinr-quotes "$DPM"
expect_jq "([.quotes[].id] | index(\"$jm_q4\")) == null" "the linked quote is not listed again in the Quoted column"
req POST /api/job-records "$DPM" "{\"name\":\"Second Link $JM_WL\",\"stage\":\"quoted\"}"
JM_L2=$(jqr '.id')
req POST "/api/job-records/$JM_L2/link-quote" "$DPM" "{\"quoteId\":\"$jm_q4\"}"
expect_status 409 "a quote another job already holds"
# A won quote waiting in the inbox: the job takes the whole quote through the inbox link.
jm_quote "$jm_q5" won "JM$JM-Q5" "Won Client $JM_WL" "5 $JM_WL Row" "$JM_WL Row job"
jm_intake "$jm_q5" "JM$JM-Q5" new
req POST "/api/job-records/$JM_L2/link-quote" "$DPM" "{\"quoteId\":\"$jm_q5\"}"
expect_status 200 "link a job to a won quote waiting in the inbox"
expect_jq ".externalRef == \"r-$jm_q5\" and .quoteNumber == \"JM$JM-Q5\" and .stage == \"won\" and .sheetCount == 3" "the inbox link ran: Joinr link, Won, spec filled"
JM_IS=$(jm_val "SELECT state AS v FROM joinr_intake WHERE quote_id = ?" "$jm_q5")
expect_eq "$JM_IS" "linked" "the inbox record is linked"
req POST "/api/job-records/$JM_L2/link-quote" "$DPM" "{\"quoteId\":\"$jm_q4\"}"
expect_status 409 "a job already tied to a Joinr quote"

echo "--- job number follows the quote number (0.2.48, migration 085) ---"
jm_q12="d3300000-0000-4000-8000-000000000012"
req POST /api/job-records "$DPM" "{\"name\":\"Held Number $JM_WL\",\"quoteNumber\":\"JM$JM-HELD\"}"
JM_H=$(jqr '.id')
expect_jq ".jobNumber == \"JM$JM-HELD\"" "a job made with a quote number carries it"
req PATCH "/api/job-records/$JM_H" "$DPM" "{\"quoteNumber\":\"JM$JM-OTHER\"}"
expect_status 200 "its quote number changes"
expect_jq ".jobNumber == \"JM$JM-HELD\"" "a non-generic job number never changes"
req POST /api/job-records "$DPM" "{\"name\":\"Wants Held $JM_WL\",\"stage\":\"quoted\"}"
JM_W=$(jqr '.id')
JM_WNUM=$(jqr '.jobNumber')
jm_quote "$jm_q12" sent "JM$JM-HELD" "Held Client $JM_WL" "8 $JM_WL Way" "$JM_WL Held job"
req POST "/api/job-records/$JM_W/link-quote" "$DPM" "{\"quoteId\":\"$jm_q12\"}"
expect_status 200 "link a job to a quote whose number is another job's job number"
expect_jq ".quoteNumber == \"JM$JM-HELD\" and .jobNumber == \"$JM_WNUM\"" "its number stays generic: the quote number is taken"
req POST /api/job-records "$DPM" "{\"name\":\"Merge Dup $JM_WL\",\"quoteNumber\":\"JM$JM-MQ\"}"
JM_MD=$(jqr '.id')
req POST /api/job-records "$DPM" "{\"name\":\"Merge Keep $JM_WL\"}"
JM_MK=$(jqr '.id')
expect_jq ".jobNumber | test(\"^J-[0-9]+$\")" "the kept job starts with a J- number"
req POST "/api/job-records/$JM_MD/merge" "$DPM" "{\"into\":$JM_MK}"
expect_status 200 "merge a quote-numbered job into a generic one"
req GET "/api/job-records/$JM_MK" "$DPM"
expect_jq ".quoteNumber == \"JM$JM-MQ\" and .jobNumber == \"JM$JM-MQ\"" "the kept job ends with the quote number as its job number"
JM_RN=$(jm_val "SELECT COUNT(*) AS v FROM audit_log WHERE action = 'job.renumber' AND entity_id IN ('$JM_MK', '$JM_L')")
expect_eq "$JM_RN" "2" "each renumbering is audited"

echo "--- possible duplicates ---"
JM_DT=$(legacy_board_job "$JM_WD st" on_board)
JM_NUM=$(legacy_board_job "10" on_board)
req POST /api/job-records "$DPM" "{\"name\":\"THC 10 $JM_WD St\",\"stage\":\"won\"}"
JM_DK=$(jqr '.id')
jm_quote "$jm_q6" sent "JM$JM-Q6" "Dupe Client" "7 $JM_WD St, Echuca" ""
jm_quote "$jm_q8" sent "JM$JM-Q8" "Unrelated Client" "9 Nothing In Common Rd" ""
req GET /api/job-records/duplicates "$SHOW"
expect_status 403 "showroom can't read duplicates"
req GET /api/job-records/duplicates "$SCHED"
expect_status 403 "scheduling can't read duplicates"
req GET /api/job-records/duplicates "$DPM"
expect_status 200 "dpm reads possible duplicates"
expect_jq "([.duplicates[] | select(.job.id == $JM_DT)] | length) == 1" "the board-typed job is listed"
expect_jq "([.duplicates[] | select(.job.id == $JM_DT)][0].matches | map(select(.kind == \"job\" and .id == $JM_DK)) | length) == 1" "with the real job as a match"
expect_jq "([.duplicates[] | select(.job.id == $JM_DT)][0].matches | map(select(.kind == \"quote\" and .id == \"$jm_q6\")) | length) == 1" "and the open quote as a match"
expect_jq "([.duplicates[] | select(.job.id == $JM_DT)][0].matches | map(select(.kind == \"quote\" and .id == \"$jm_q8\")) | length) == 0" "an unrelated quote is not"
expect_jq "([.duplicates[].job.id] | index($JM_DK)) == null and ([.duplicates[].job.id] | index($JM_NUM)) == null" "a real job is never listed, nor a job named only with a number"
expect_jq "([.duplicates[].job.id] | index($JM_J)) == null" "a job tied to its quote is not listed"
req POST "/api/job-records/$JM_DT/not-duplicate" "$DPM" "{\"kind\":\"job\",\"id\":$JM_DK}"
expect_status 200 "Not a duplicate (the job)"
req GET /api/job-records/duplicates "$DPM"
expect_jq "([.duplicates[] | select(.job.id == $JM_DT)][0].matches | map(select(.kind == \"job\")) | length) == 0 and ([.duplicates[] | select(.job.id == $JM_DT)][0].matches | map(select(.kind == \"quote\")) | length) == 1" "the dismissed job is gone, the quote is still there"
req POST "/api/job-records/$JM_DT/not-duplicate" "$DPM" "{\"kind\":\"quote\",\"id\":\"r-$jm_q6\"}"
expect_status 200 "Not a duplicate (the quote)"
req GET /api/job-records/duplicates "$DPM"
expect_jq "([.duplicates[].job.id] | index($JM_DT)) == null" "nothing left to show for it"
req POST "/api/job-records/$JM_DT/not-duplicate" "$DPM" '{"kind":"nonsense","id":1}'
expect_status 400 "a bad kind"
req POST "/api/job-records/$JM_DT/not-duplicate" "$SHOW" "{\"kind\":\"job\",\"id\":$JM_DK}"
expect_status 403 "showroom can't dismiss"

echo "--- tidy up: the quotes, the inbox rows and the cache ---"
jm_exec "DELETE FROM joinr_open_quotes WHERE quote_id LIKE 'd3300000-%'" >/dev/null
jm_exec "DELETE FROM joinr_intake WHERE quote_id LIKE 'd3300000-%'" >/dev/null
jm_exec "DELETE FROM joinr_open_quotes_meta" >/dev/null
ok
