# M26 smoke: Morning check and completion (0.2.5, docs/plans/m26-contracts.md): Finish week's
# complete outcome records the job as installed and asks the project manager; Confirm complete
# (owner or admin) completes it and makes the final due; the Pipeline flag; the Morning check (day
# stages and notes, the lists, Done for today) and the dashboard's Waiting on you.
# Sourced by ci/smoke.sh after the M25 suites, so it shares that script's helpers and cookie jars.
# No shebang and no `set`: the caller owns both. Made-up names only; it reads only its own rows.

# ============================================================================
step "m26. installed then confirmed, morning check, waiting on you"
# ============================================================================

M26_TAG="m26m$(date +%s)"
M26_TODAY=$(TZ=Australia/Sydney date +%F)
M26_DOW=$(date -u -d "$M26_TODAY" +%u)
M26_MON=$(date -u -d "$M26_TODAY -$((M26_DOW - 1)) days" +%F)
M26_PREV=$(date -u -d "$M26_TODAY -1 day" +%F)
while [ "$(date -u -d "$M26_PREV" +%u)" -gt 5 ]; do M26_PREV=$(date -u -d "$M26_PREV -1 day" +%F); done
M26_PDOW=$(date -u -d "$M26_PREV" +%u)
M26_PMON=$(date -u -d "$M26_PREV -$((M26_PDOW - 1)) days" +%F)
M26_DAYS=(x mon tue wed thu fri)
M26_PDAY=${M26_DAYS[$M26_PDOW]}

m26_q() {
  docker exec "$CONTAINER" node -e '
const d = require("better-sqlite3")("/data/db/photos.db", { readonly: true });
const [sql, ...args] = process.argv.slice(1);
process.stdout.write(JSON.stringify(d.prepare(sql).all(...args)));' "$@" | tr -d '\r'
}

req GET /api/auth/me "$DPM"; M26_DPM_ID=$(jqr '.user.id')

echo "--- Finish week -> installed, not complete ---"
req POST /api/job-records "$DPM" "{\"name\":\"$M26_TAG fitted\",\"stage\":\"won\",\"valueCents\":1000000}"
expect_status 201 "a job with a value"
M26_J=$(jqr '.id')
req PUT "/api/job-records/$M26_J/owner" "$DPM" "{\"ownerId\":$M26_DPM_ID}"; expect_status 200 "dpm owns it"
# 0.2.37: a job made at Won already has its deposit (ready at Won), so the final follows.
m26_deps=$(m26_q "SELECT COUNT(*) AS n FROM invoices WHERE job_id = ? AND kind = 'deposit'" "$M26_J" | jq -r '.[0].n')
expect_eq "$m26_deps" "1" "the deposit fell due at Won"
req POST /api/rows "$SCHED" "{\"weekStart\":\"$M26_MON\",\"panel\":\"installing\",\"jobId\":$M26_J}"
expect_status 201 "an install row this week"
req POST /api/rows/finish-week "$SCHED" "{\"weekStart\":\"$M26_MON\",\"results\":[{\"jobId\":$M26_J,\"outcome\":\"complete\",\"stage\":\"install\"}]}"
expect_status 200 "Finish week, Installed"
expect_jq ".installed == [$M26_J] and .completed == []" "marked installed, not completed"
req GET "/api/job-records/$M26_J" "$DPM"
expect_jq ".stage != \"complete\" and .installedDate == \"$M26_TODAY\" and .awaitingConfirm == true and .completedDate == null" "installed today, awaiting confirm"
expect_eq "$(m26_q "SELECT COUNT(*) AS n FROM invoices WHERE job_id = ? AND kind = 'final'" "$M26_J" | jq -r '.[0].n')" "0" "no final yet"
req GET "/api/notifications?limit=50" "$DPM"
expect_jq "[.rows[] | select(.kind == \"job.installed\" and .title == \"$M26_TAG fitted installed: confirm complete\" and .link == \"/job.html?id=$M26_J#confirmComplete\")] | length == 1" "the owner is asked to confirm"
req POST /api/rows/finish-week "$SCHED" "{\"weekStart\":\"$M26_MON\",\"results\":[{\"jobId\":$M26_J,\"outcome\":\"complete\"}]}"
expect_jq '.installed == []' "a repeat records nothing new"
req GET "/api/audit?action=job.installed&entityId=$M26_J&limit=5" "$ADMIN"
expect_jq '(.rows | length) == 1' "audited once"
req GET /schedule.js "$SCHED"
case $BODY in *'{ value: "complete", label: "Installed" }'*) ok ;; *) fail "the Finish week choice isn't labelled Installed" ;; esac

echo "--- on the board or in To start, never both ---"
M26_NEXT=$(date -u -d "$M26_MON +7 days" +%F)
M26_LAST=$(date -u -d "$M26_MON -7 days" +%F)
# m26_in JOB: is the job in To start, and which weeks is it on.
m26_in() { m26_q "SELECT (SELECT COUNT(*) FROM backlog WHERE job_id = j.id) AS w, (SELECT group_concat(week_start) FROM (SELECT week_start FROM week_rows WHERE job_id = j.id ORDER BY week_start)) AS weeks FROM jobs j WHERE j.id = ?" "$1" | jq -r '.[0] | "\(.w) \(.weeks)"'; }
# m26_waiting NAME WEEK: a job on WEEK, then Finish week "Not started" for it. Sets M26_W and M26_WR.
m26_waiting() {
  req POST /api/job-records "$DPM" "{\"name\":\"$M26_TAG $1\",\"stage\":\"won\"}"; expect_status 201 "job $1"; M26_W=$(jqr '.id')
  req POST /api/rows "$SCHED" "{\"weekStart\":\"$2\",\"panel\":\"manufacturing\",\"jobId\":$M26_W}"; expect_status 201 "its row"; M26_WR=$(jqr '.rowId')
  req POST /api/rows/finish-week "$SCHED" "{\"weekStart\":\"$2\",\"results\":[{\"jobId\":$M26_W,\"outcome\":\"not_started\"}]}"
  expect_jq '.created[0].outcome == "not_started"' "sent to To start"
  expect_eq "$(m26_in "$M26_W")" "1 $2" "waiting, its finished week kept"
}
m26_waiting corrected "$M26_MON"
req POST /api/rows/finish-week "$SCHED" "{\"weekStart\":\"$M26_MON\",\"results\":[{\"jobId\":$M26_W,\"outcome\":\"manufacturing\"}]}"
expect_jq '(.created | length) == 1' "answered again: carried over"
expect_eq "$(m26_in "$M26_W")" "0 $M26_MON,$M26_NEXT" "carried over, so out of To start"
req POST /api/rows/finish-week "$SCHED" "{\"weekStart\":\"$M26_MON\",\"results\":[{\"jobId\":$M26_W,\"outcome\":\"not_started\"}]}"
expect_jq '.created == [] and .skipped[0].reason == "already on next week or later"' "Not started, but it is on next week: skipped"
expect_eq "$(m26_in "$M26_W")" "0 $M26_MON,$M26_NEXT" "still only on the board"
m26_waiting moved "$M26_LAST"
req PATCH "/api/rows/$M26_WR/move" "$SCHED" '{"week":"next"}'
expect_status 200 "last week's row moved to this week"
expect_eq "$(m26_in "$M26_W")" "0 $M26_MON" "moved, so out of To start"
m26_waiting copied "$M26_LAST"
req POST "/api/rows/$M26_WR/duplicate" "$SCHED" "{\"toWeekStart\":\"$(date -u -d "$M26_LAST -7 days" +%F)\"}"
expect_eq "$(m26_in "$M26_W" | cut -d" " -f1)" "1" "copied to a past week: still waiting"
req POST "/api/rows/$M26_WR/duplicate" "$SCHED" '{}'
expect_status 201 "copied to this week"
expect_eq "$(m26_in "$M26_W" | cut -d" " -f1)" "0" "copied, so out of To start"

echo "--- the completion line and Confirm complete ---"
req GET "/api/job-records/$M26_J/completion" "$DPM"
expect_jq ".awaitingConfirm == true and .canConfirm == true and .installedDate == \"$M26_TODAY\" and .openIssues == 0" "the owner may confirm"
req GET "/api/job-records/$M26_J/completion" "$ORDR"
expect_jq '.awaitingConfirm == true and .canConfirm == false' "ordering sees it waiting, can't confirm"
req POST "/api/job-records/$M26_J/confirm-complete" "$ORDR" '{}'
expect_status 403 "ordering (design.view, not the owner) can't"
req POST "/api/job-records/$M26_J/confirm-complete" "$ACCT" '{}'
expect_status 403 "accounts can't"
req POST "/api/job-records/$M26_J/issues" "$WSHOP" "{\"body\":\"$M26_TAG scratch on the end panel\"}"
expect_status 201 "an open issue"
req GET "/api/job-records/$M26_J/completion" "$DPM"
expect_jq '.openIssues == 1 and .canConfirm == true' "the issue warns, doesn't block"
req GET "/api/my-work" "$DPM"
M26_ISS=$(jqr '[.items[] | select(.key == "myIssues")][0].count // 0')
expect_jq "[.items[] | select(.key == \"toConfirm\")] | length == 1" "waiting on the owner: an install to confirm"
req GET /job.html "$DPM"
case $BODY in *'id="confirmComplete"'*'confirmcomplete.js'*) ok ;; *) fail "the job page has no Confirm complete line" ;; esac
req POST "/api/job-records/$M26_J/confirm-complete" "$DPM" '{}'
expect_status 200 "the owner confirms"
expect_jq '.awaitingConfirm == false and .completedDate != null' "complete"
req GET "/api/job-records/$M26_J" "$DPM"
expect_jq ".stage == \"complete\" and .completedDate == \"$M26_TODAY\" and .awaitingConfirm == false" "the job is complete today"
expect_eq "$(m26_q "SELECT status FROM invoices WHERE job_id = ? AND kind = 'final'" "$M26_J" | jq -r '.[0].status')" "due" "the final is due"
req POST "/api/job-records/$M26_J/confirm-complete" "$DPM" '{}'
expect_status 409 "not waiting any more"
# 0.2.53: the dashboard counts open issues on live jobs only, as /projects.html lists them.
req GET "/api/my-work" "$DPM"
expect_jq "([.items[] | select(.key == \"myIssues\")][0].count // 0) == $((M26_ISS - 1))" "a completed job's open issue leaves the owner's count"

echo "--- a return visit: the old installed date is cleared ---"
m26_exec() {
  docker exec "$CONTAINER" node -e '
const d = require("better-sqlite3")("/data/db/photos.db");
d.pragma("busy_timeout = 5000");
const [sql, ...args] = process.argv.slice(1);
d.prepare(sql).run(...args);' "$@"
}
m26_exec "UPDATE jobs SET installed_date = '2026-01-05' WHERE id = ?" "$M26_J"
req POST /api/rows "$SCHED" "{\"weekStart\":\"$M26_MON\",\"panel\":\"manufacturing\",\"jobId\":$M26_J}"
expect_status 201 "the completed job goes back on the board"
req GET "/api/job-records/$M26_J" "$DPM"
expect_jq '.stage == "on_board" and .installedDate == null and .awaitingConfirm == false' "live again, not waiting to be confirmed"
req GET "/api/audit?action=job.stage&entityId=$M26_J&limit=1" "$ADMIN"
expect_jq '.rows[0] | .before.stage == "complete" and .before.installed_date == "2026-01-05" and .after.installed_date == null' "the audit entry keeps the old date"
req POST /api/rows/finish-week "$SCHED" "{\"weekStart\":\"$M26_MON\",\"results\":[{\"jobId\":$M26_J,\"outcome\":\"complete\"}]}"
expect_jq ".installed == [$M26_J]" "Installed records the return visit"
req GET "/api/job-records/$M26_J" "$DPM"
expect_jq ".installedDate == \"$M26_TODAY\" and .awaitingConfirm == true" "with today's date, awaiting confirm"
req GET "/api/notifications?limit=50" "$DPM"
expect_jq "[.rows[] | select(.kind == \"job.installed\" and .title == \"$M26_TAG fitted installed: confirm complete\")] | length == 2" "the owner is asked again"
req POST "/api/job-records/$M26_J/confirm-complete" "$DPM" '{}'
expect_status 200 "confirmed again"
req GET /pipeline.js "$DPM"
case $BODY in *'Awaiting PM confirm'*) ok ;; *) fail "pipeline.js has no Awaiting PM confirm" ;; esac

echo "--- the Morning check ---"
req GET /api/morning-check "$DPM"
expect_status 403 "board.edit only"
board_worker "$M26_TAG maker"; M26_W=$(jqr '.id')
req POST /api/job-records "$DPM" "{\"name\":\"$M26_TAG cabinets\",\"stage\":\"won\"}"; expect_status 201 "a cabinets job"; M26_K=$(jqr '.id')
req PATCH "/api/job-records/$M26_K" "$ADMIN" '{"isTwoPac":false}'
req POST /api/rows "$SCHED" "{\"weekStart\":\"$M26_PMON\",\"panel\":\"manufacturing\",\"jobId\":$M26_K}"
expect_status 201 "a row the previous working week"
M26_ROW=$(jqr '.rowId')
req POST "/api/rows/$M26_ROW/assignments" "$SCHED" "{\"day\":\"$M26_PDAY\",\"workerId\":$M26_W}"
expect_status 201 "the maker on it the previous working day"
req GET /api/morning-check "$SCHED"
expect_status 200 "sched reads it"
expect_jq ".date == \"$M26_PREV\"" "the previous working day by default"
expect_jq "[.jobs[] | select(.id == $M26_K)][0] | .panels == [\"manufacturing\"] and .people == [\"$M26_TAG maker\"] and .dayStage == null and ((.stages | map(.key)) | index(\"paint\")) == null" "the job, who was on it, and its stages (no paint)"
req PUT "/api/morning-check/jobs/$M26_K" "$SCHED" "{\"date\":\"$M26_PREV\",\"stage\":\"paint\"}"
expect_status 400 "paint doesn't apply"
req PUT "/api/morning-check/jobs/$M26_K" "$SCHED" "{\"date\":\"$M26_PREV\",\"stage\":\"bogus\"}"
expect_status 400 "not a stage"
req PUT "/api/morning-check/jobs/$M26_K" "$SCHED" "{\"date\":\"2031-02-30\",\"stage\":\"kit\"}"
expect_status 400 "not a date"
req PUT "/api/morning-check/jobs/$M26_K" "$SCHED" "{\"date\":\"$M26_PREV\",\"stage\":\"assemble\",\"note\":\"Carcasses half done\"}"
expect_status 200 "the day's stage and note"
expect_jq '.stage == "assemble" and .currentStage == "assemble"' "it is the job's current stage"
req GET "/api/schedule?week=$M26_PMON" "$SCHED"
expect_jq "[.weeks[0].manufacturing[] | select(.jobId == $M26_K)][0].productionStage == \"assemble\"" "the board's stage label shows it"
req GET "/api/morning-check?date=$M26_PREV" "$SCHED"
expect_jq "[.jobs[] | select(.id == $M26_K)][0] | .dayStage == \"assemble\" and .note == \"Carcasses half done\"" "read back"
req POST /api/rows/finish-week "$SCHED" "{\"weekStart\":\"$M26_PMON\",\"results\":[{\"jobId\":$M26_K,\"outcome\":\"manufacturing\",\"stage\":\"kit\"}]}"
expect_status 200 "a later Finish week stage"
req GET "/api/job-records/$M26_K" "$SCHED"
req GET "/api/schedule?week=$M26_PMON" "$SCHED"
expect_jq "[.weeks[0].manufacturing[] | select(.jobId == $M26_K)][0].productionStage == \"kit\"" "the later of the two wins"
req PUT "/api/morning-check/jobs/$M26_K" "$SCHED" "{\"date\":\"$M26_PREV\",\"stage\":null,\"note\":\"\"}"
expect_status 200 "cleared"
expect_eq "$(m26_q "SELECT COUNT(*) AS n FROM production_days WHERE job_id = ?" "$M26_K" | jq -r '.[0].n')" "0" "the row is gone"

echo "--- the lists ---"
req POST /api/job-records "$DPM" "{\"name\":\"$M26_TAG empty\",\"stage\":\"won\"}"; expect_status 201 "an empty-row job"; M26_E=$(jqr '.id')
req POST /api/rows "$SCHED" "{\"weekStart\":\"$M26_MON\",\"panel\":\"installing\",\"jobId\":$M26_E}"
req GET /api/morning-check "$SCHED"
expect_jq "[.emptyRows[] | select(.jobId == $M26_E)] | length == 1" "a row this week with nobody on it"
expect_jq "[.installsNoPromised[] | select(.id == $M26_E)] | length == 1" "an install this week with no promised date"
expect_jq "[.openIssues[] | select(.jobId == $M26_J)] | length == 1" "the open issue"
req PATCH "/api/job-records/$M26_E" "$ADMIN" '{"promisedInstallDate":"2031-01-01"}'
req GET /api/morning-check "$SCHED"
expect_jq "[.installsNoPromised[] | select(.id == $M26_E)] | length == 0" "a promised date takes it off"
req GET "/notes.html?dept=scheduling" "$SCHED"
case $BODY in *'id="morningCheck"'*'morningcheck.js'*) ok ;; *) fail "the Scheduling notes page has no Morning check" ;; esac
# 0.2.61: Scheduling > Morning check. Both lists sit above the note wall.
case $BODY in *'id="morningCheck"'*'id="needsInstall"'*'id="board"'*'id="wall"'*) ok ;; *) fail "the Morning check and Needs install date are not above the note wall" ;; esac
# board.edit opens the page for the Morning check; the notes themselves still need notes.scheduling.
req GET /api/auth/me "$SHOW"; M26_SHOW_ID=$(jqr ".user.id")
req PUT "/api/users/$M26_SHOW_ID/overrides/board.edit" "$ADMIN" '{"effect":"grant"}'
expect_status 200 "grant show board.edit"
req GET "/notes.html?dept=scheduling" "$SHOW"
expect_status 200 "board.edit alone opens the page"
req GET /api/morning-check "$SHOW"
expect_status 200 "and the morning check"
req GET "/api/notes?dept=scheduling" "$SHOW"
expect_status 403 "but not the Scheduling notes"
req DELETE "/api/users/$M26_SHOW_ID/overrides/board.edit" "$ADMIN"
req GET "/notes.html?dept=scheduling" "$SHOW"
expect_status 403 "and neither without it"

echo "--- Done for today and Waiting on you ---"
req GET /api/my-work "$SCHED"
expect_status 200 "my work"
if [ "$M26_DOW" -le 5 ]; then
  expect_jq '[.items[] | select(.key == "morning")] | length == 1' "the morning check is waiting"
fi
req POST /api/morning-check/done "$DPM" '{}'
expect_status 403 "board.edit only"
req POST /api/morning-check/done "$SCHED" '{}'
expect_status 200 "done"
expect_jq ".done.date == \"$M26_PREV\" and .done.doneOn == \"$M26_TODAY\" and .done.by.name == \"CI Scheduling\"" "who and when"
req GET /api/morning-check "$SCHED"
expect_jq '.doneToday == true' "done today"
req GET /api/my-work "$SCHED"
expect_jq '[.items[] | select(.key == "morning")] | length == 0' "no longer waiting"
expect_jq '[.items[] | select(.key == "issues")] | length == 1' "open issues still listed"
req GET /api/my-work ""
expect_status 401 "logged out"
req GET / "$SCHED"
req GET /index.html "$SCHED"
# 0.2.35 (docs/plans/dashboard-plan.md): Waiting on you is a panel in the dashboard's right column.
case $BODY in *'id="waiting"'*) ok ;; *) fail "the dashboard has no Waiting on you panel" ;; esac
