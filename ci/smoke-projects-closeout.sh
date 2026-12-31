# Projects close-out smoke (0.2.47, docs/plans/projects-closeout-plan.md): the Cancel job / Complete /
# Archive buttons on the Projects list. Cancelled is stage lost plus cancelled_* (migration 083) and
# leaving Lost clears it; each close is undoable, putting back the stage, the archived flag, today's and
# later board days with their crew and flags, and the To start entry; permissions are rechecked by the
# server; the audit trail holds the reason. API only (no database reads).
# Sourced by ci/smoke.sh near the job suites, so it shares that script's helpers and cookie jars
# ($ADMIN, $DPM (design_pm, jobs.edit), $SCHED (board.edit, no jobs.edit), $ORDR (design.view, no jobs.edit)).
# No shebang and no `set`: the caller owns both. Made-up names only; it reads only its own rows.

# ============================================================================
step "pco. projects close-out: cancel, complete, archive, undo"
# ============================================================================

PCO_TAG="pco$(date +%s)"
PCO_TODAY=$(TZ=Australia/Sydney date +%F)
PCO_DOW=$(date -u -d "$PCO_TODAY" +%u)
PCO_MON=$(date -u -d "$PCO_TODAY -$((PCO_DOW - 1)) days" +%F)
PCO_NEXT=$(date -u -d "$PCO_MON +7 days" +%F)
PCO_DAYS=(x mon tue wed thu fri sat sun)
PCO_TDAY=${PCO_DAYS[$PCO_DOW]}

req GET /api/auth/me "$DPM"; PCO_DPM_ID=$(jqr '.user.id')

pco_job() { # NAME STAGE -> PCO_J (owned by the dpm user)
  req POST /api/job-records "$ADMIN" "{\"name\":\"$1\",\"stage\":\"$2\",\"valueCents\":1000000}"
  expect_status 201 "job $1"
  PCO_J=$(jqr '.id')
  req PUT "/api/job-records/$PCO_J/owner" "$ADMIN" "{\"ownerId\":$PCO_DPM_ID}"
  expect_status 200 "owner of $1"
}

echo "--- who is offered what ---"
pco_job "$PCO_TAG clean" projects; PCO_A=$PCO_J
req GET /api/my-projects "$DPM"
expect_jq ".jobs[] | select(.id == $PCO_A) | .closeout.cancel.ok and .closeout.archive.ok and (.closeout.complete.ok | not)" "owner: cancel and archive offered, complete not (not on the board)"
req GET /api/my-projects "$ORDR"
expect_jq "[.jobs[] | select(.id == $PCO_A)] | length == 0" "another user's job isn't in their own list"
req GET "/api/job-records/$PCO_A/close-preview?action=cancel" "$DPM"
expect_status 200 "preview"
expect_jq '.allowed == true and (.warnings | type == "array")' "preview carries a warnings list"
req GET "/api/job-records/$PCO_A/close-preview?action=cancel" "$SCHED"
expect_status 403 "scheduling (no jobs.edit, no design.view) can't preview"
req POST "/api/job-records/$PCO_A/close" "$ORDR" '{"action":"cancel"}'
expect_status 403 "design.view without jobs.edit can't cancel"
req POST "/api/job-records/$PCO_A/close" "$DPM" '{"action":"bogus"}'
expect_status 400 "an unknown action"
req POST "/api/job-records/999999/close" "$DPM" '{"action":"cancel"}'
expect_status 404 "an unknown job"

echo "--- cancel with a reason, then undo ---"
req POST "/api/job-records/$PCO_A/close" "$DPM" '{"action":"cancel","reason":"Customer moved interstate"}'
expect_status 200 "cancel"
expect_jq '.job.stage == "lost" and .job.cancelledAt != null and .job.cancelledReason == "Customer moved interstate" and .job.percentLabel == "Cancelled"' "lost, with cancelled columns, labelled Cancelled"
PCO_C1=$(jqr '.closeoutId')
req GET /api/my-projects "$DPM"
expect_jq "[.jobs[] | select(.id == $PCO_A)] | length == 0" "a cancelled job leaves My projects"
req GET "/api/audit?action=job.close&entityId=$PCO_A&limit=5" "$ADMIN"
expect_jq '(.rows | length) == 1 and ([.rows[0].after] | tostring | contains("Customer moved interstate"))' "the audit row holds the reason"
req POST "/api/job-records/$PCO_A/close/$PCO_C1/undo" "$DPM" '{}'
expect_status 200 "undo"
expect_jq '.job.pipelineStage == "projects" and .job.cancelledAt == null and .job.cancelledReason == null' "back to Projects, cancelled cleared"
req POST "/api/job-records/$PCO_A/close/$PCO_C1/undo" "$DPM" '{}'
expect_status 409 "undo twice is refused"

echo "--- leaving Lost clears Cancelled; a plain Lost stays Lost; a changed job refuses Undo ---"
req POST "/api/job-records/$PCO_A/close" "$DPM" '{"action":"cancel"}'
expect_status 200 "cancel again"
PCO_C2=$(jqr '.closeoutId')
req POST "/api/job-records/$PCO_A/stage" "$DPM" '{"stage":"quoted","from":"lost"}'
expect_status 200 "moved out of Lost by hand"
expect_jq '.cancelledAt == null' "Cancelled cleared"
req POST "/api/job-records/$PCO_A/close/$PCO_C2/undo" "$DPM" '{}'
expect_status 409 "Undo refuses once the job has moved"
expect_jq '(.error | contains("Pipeline"))' "and says where to go"
req POST "/api/job-records/$PCO_A/stage" "$DPM" '{"stage":"lost","from":"quoted"}'
expect_status 200 "a hand move to Lost"
expect_jq '.cancelledAt == null and .percentLabel == "Lost"' "stays Lost, not Cancelled"

echo "--- board days: administrator only; crew, flag and rows come back on Undo ---"
pco_job "$PCO_TAG board" won; PCO_B=$PCO_J
board_worker "$PCO_TAG Sam"; expect_status 201 "worker Sam"; PCO_SAM=$(jqr '.id')
board_worker "$PCO_TAG Lee"; expect_status 201 "worker Lee"; PCO_LEE=$(jqr '.id')
req POST /api/rows "$SCHED" "{\"weekStart\":\"$PCO_MON\",\"panel\":\"installing\",\"jobId\":$PCO_B}"
expect_status 201 "a row this week"; PCO_R1=$(jqr '.rowId')
req POST /api/rows "$SCHED" "{\"weekStart\":\"$PCO_NEXT\",\"panel\":\"installing\",\"jobId\":$PCO_B}"
expect_status 201 "a row next week"; PCO_R2=$(jqr '.rowId')
if [ "$PCO_DOW" -le 5 ]; then
  req POST "/api/rows/$PCO_R1/assignments" "$SCHED" "{\"day\":\"$PCO_TDAY\",\"workerId\":$PCO_SAM}"; expect_status 201 "today's crew"
fi
req POST "/api/rows/$PCO_R2/assignments" "$SCHED" "{\"day\":\"tue\",\"workerId\":$PCO_LEE}"; expect_status 201 "next week's crew"
req POST "/api/rows/$PCO_R2/flags" "$SCHED" '{"day":"tue"}'; expect_status 201 "a flag"
req POST "/api/rows/$PCO_R1/assignments" "$SCHED" "{\"day\":\"wknd\",\"workerId\":$PCO_LEE}"; expect_status 201 "this weekend's crew"
req GET /api/my-projects "$DPM"
expect_jq ".jobs[] | select(.id == $PCO_B) | (.closeout.cancel.ok | not) and (.closeout.cancel.why | contains(\"administrator\"))" "owner is told to ask an administrator"
req POST "/api/job-records/$PCO_B/close" "$DPM" '{"action":"cancel"}'
expect_status 403 "the server refuses a non-administrator"
req GET "/api/job-records/$PCO_B/close-preview?action=cancel" "$ADMIN"
expect_jq '.warnings | map(select(startswith("Comes off the board"))) | length >= 1' "the preview lists the board days"
expect_jq "[.warnings[] | select(contains(\"$PCO_TAG Lee\"))] | length == 2" "with the crew"
expect_jq '[.warnings[] | select(contains("Weekend of Sat"))] | length == 1' "and the weekend"
expect_jq '[.warnings[] | select(contains("Deposit invoice"))] | length == 1' "and the unpaid deposit"
req GET "/api/job-records/$PCO_B/close-preview?action=cancel" "$DPM"
expect_jq '.allowed == false and .warnings == []' "someone who can't press it isn't shown what is left behind"
req POST "/api/job-records/$PCO_B/close" "$ADMIN" '{"action":"cancel","reason":"Withdrawn"}'
expect_status 200 "an administrator cancels"
PCO_C3=$(jqr '.closeoutId')
req GET "/api/schedule?week=$PCO_NEXT" "$SCHED"
expect_jq "[.weeks[0].installing[] | select(.rowId == $PCO_R2)] | length == 0" "next week's row is off the board"
req GET "/api/schedule?week=$PCO_MON" "$SCHED"
expect_jq "[.weeks[0].installing[] | select(.rowId == $PCO_R1) | .cells.wknd[]] | length == 0" "nor is this weekend"
req POST "/api/job-records/$PCO_B/close/$PCO_C3/undo" "$ORDR" '{}'
expect_status 403 "only someone who may close it may undo it"
req POST "/api/job-records/$PCO_B/close/$PCO_C3/undo" "$ADMIN" '{}'
expect_status 200 "undo"
expect_jq '.job.stage == "on_board" and .job.cancelledAt == null' "back on the board"
req GET "/api/schedule?week=$PCO_NEXT" "$SCHED"
expect_jq "[.weeks[0].installing[] | select(.rowId == $PCO_R2)] | length == 1" "next week's row is back"
expect_jq ".weeks[0].installing[] | select(.rowId == $PCO_R2) | (.cells.tue | map(.workerId)) == [$PCO_LEE] and .flags.tue == true" "its crew and flag are back"
req GET "/api/schedule?week=$PCO_MON" "$SCHED"
expect_jq ".weeks[0].installing[] | select(.rowId == $PCO_R1) | (.cells.wknd | map(.workerId)) == [$PCO_LEE]" "and the weekend's"
if [ "$PCO_DOW" -le 5 ]; then
  req GET "/api/schedule?week=$PCO_MON" "$SCHED"
  expect_jq ".weeks[0].installing[] | select(.rowId == $PCO_R1) | (.cells.$PCO_TDAY | map(.workerId)) == [$PCO_SAM]" "today's crew is back"
fi

# A past day keeps the row on the board, so its crew can be put back by hand before Undo (from Tuesday on).
if [ "$PCO_DOW" -ge 2 ]; then
  pco_job "$PCO_TAG twice" won; PCO_G=$PCO_J
  req POST /api/rows "$SCHED" "{\"weekStart\":\"$PCO_MON\",\"panel\":\"installing\",\"jobId\":$PCO_G}"
  expect_status 201 "a row with a past day"; PCO_R3=$(jqr '.rowId')
  req POST "/api/rows/$PCO_R3/assignments" "$SCHED" "{\"day\":\"mon\",\"workerId\":$PCO_LEE}"; expect_status 201 "Monday's crew"
  req POST "/api/rows/$PCO_R3/assignments" "$SCHED" "{\"day\":\"wknd\",\"workerId\":$PCO_LEE}"; expect_status 201 "the weekend's crew"
  req POST "/api/job-records/$PCO_G/close" "$ADMIN" '{"action":"cancel"}'
  expect_status 200 "cancel"; PCO_C8=$(jqr '.closeoutId')
  req POST "/api/rows/$PCO_R3/assignments" "$SCHED" "{\"day\":\"wknd\",\"workerId\":$PCO_LEE}"; expect_status 201 "put back by hand"
  req POST "/api/job-records/$PCO_G/close/$PCO_C8/undo" "$ADMIN" '{}'
  expect_status 200 "undo"
  req GET "/api/schedule?week=$PCO_MON" "$SCHED"
  expect_jq ".weeks[0].installing[] | select(.rowId == $PCO_R3) | (.cells.wknd | map(.workerId)) == [$PCO_LEE]" "Undo doesn't put the same person on a day twice"
fi

echo "--- archive takes the job off To start, and Undo puts it back ---"
pco_job "$PCO_TAG tostart" ready_to_cut; PCO_D=$PCO_J
req GET "/api/job-records/$PCO_D" "$DPM"
expect_jq '.inBacklog == true' "on To start"
req GET "/api/job-records/$PCO_D/close-preview?action=archive" "$DPM"
expect_jq '[.warnings[] | select(contains("To start"))] | length == 1' "the preview says so"
req POST "/api/job-records/$PCO_D/close" "$DPM" '{"action":"archive"}'
expect_status 200 "archive"
expect_jq '.job.stage == "archived" and .job.archived == true and .job.inBacklog == false' "archived and off To start"
PCO_C4=$(jqr '.closeoutId')
req POST "/api/job-records/$PCO_D/close/$PCO_C4/undo" "$DPM" '{}'
expect_status 200 "undo"
expect_jq '.job.stage == "ready_to_cut" and .job.archived == false and .job.inBacklog == true' "stage, flag and To start are back"

echo "--- complete: an administrator, or the owner once installed ---"
pco_job "$PCO_TAG done" won; PCO_E=$PCO_J
req POST /api/rows "$SCHED" "{\"weekStart\":\"$PCO_MON\",\"panel\":\"installing\",\"jobId\":$PCO_E}"
expect_status 201 "on the board"
req POST "/api/job-records/$PCO_E/close" "$DPM" '{"action":"complete"}'
case $STATUS in 403 | 409) ok ;; *) fail "the owner completed a job that is not installed: $STATUS" ;; esac
req POST /api/invoices "$ADMIN" "{\"jobId\":$PCO_E,\"kind\":\"extra\",\"description\":\"PCO extra\",\"amountCents\":10000}"
PCO_X=$(jqr '.id')
req GET "/api/job-records/$PCO_E/close-preview?action=complete" "$ADMIN"
expect_jq '[.warnings[] | select(contains("not marked installed"))] | length == 1' "the preview warns it is not installed"
req POST "/api/job-records/$PCO_E/close" "$ADMIN" '{"action":"complete"}'
expect_status 200 "an administrator completes it"
expect_jq '.job.stage == "complete" and .job.completedDate != null' "complete"
PCO_C5=$(jqr '.closeoutId')
req POST "/api/job-records/$PCO_E/close/$PCO_C5/undo" "$ADMIN" '{}'
expect_status 200 "undo"
expect_jq '.job.stage == "on_board" and .job.completedDate == null' "back on the board, no completed date"
req GET "/api/invoices/$PCO_X" "$ADMIN"
expect_jq '.invoice.status == "pending"' "an extra waiting for completion waits again"

echo "--- a cancelled job that is archived comes back Cancelled ---"
req POST "/api/job-records/$PCO_D/close" "$DPM" '{"action":"cancel","reason":"Gone quiet"}'
expect_status 200 "cancel"
req POST "/api/job-records/$PCO_D/close" "$DPM" '{"action":"archive"}'
expect_status 200 "then archive"
PCO_C7=$(jqr '.closeoutId')
req POST "/api/job-records/$PCO_D/close/$PCO_C7/undo" "$DPM" '{}'
expect_jq '.job.stage == "lost" and .job.cancelledReason == "Gone quiet"' "still Cancelled, with its reason"

pco_job "$PCO_TAG installed" won; PCO_F=$PCO_J
req POST /api/rows "$SCHED" "{\"weekStart\":\"$PCO_MON\",\"panel\":\"installing\",\"jobId\":$PCO_F}"
expect_status 201 "its row"
req POST /api/rows/finish-week "$SCHED" "{\"weekStart\":\"$PCO_MON\",\"results\":[{\"jobId\":$PCO_F,\"outcome\":\"complete\",\"stage\":\"install\"}]}"
expect_status 200 "Finish week, Installed"
req POST "/api/job-records/$PCO_F/close" "$ORDR" '{"action":"complete"}'
expect_status 403 "a non-owner can't complete it"
req POST "/api/job-records/$PCO_F/close" "$DPM" '{"action":"complete"}'
expect_status 200 "the owner completes an installed job"
expect_jq '.job.stage == "complete"' "complete"
PCO_C6=$(jqr '.closeoutId')
req POST "/api/job-records/$PCO_F/close/$PCO_C6/undo" "$DPM" '{}'
expect_status 200 "the owner undoes it"
req GET /projects.html "$DPM"
case $BODY in *closeout.css*pjCloseTh*) ok ;; *) fail "the Projects page has no Close out column" ;; esac
# 0.2.61: Jobs in progress with Mine and Everyone's; the steps are words. Everyone's is still for administrators only.
case $BODY in *'>Jobs in progress</h2>'*'id="pjMineWho"'*hidden*">Mine<"*">Everyone's<"*) ok ;; *) fail "the Projects page has no Jobs in progress switch" ;; esac
case $BODY in *'>Project manager</th>'*) ok ;; *) fail "the list still says Owner" ;; esac
req GET /projectsdash.js "$DPM"
case $BODY in *'D: "Drawn", CM: "Measured", N: "Nested", O: "List"'*) ok ;; *) fail "the steps are not words" ;; esac
for PCO_B in '"Cancel job"' '"Complete"' '"Archive"'; do case $BODY in *"$PCO_B"*) ok ;; *) fail "no $PCO_B button" ;; esac; done
req GET "/api/my-projects?all=1" "$DPM"
expect_jq '.all == false and .canAll == false' "someone who isn't an administrator gets only their own jobs"
req GET "/api/my-projects?all=1" "$ADMIN"
expect_jq '.all == true and .canAll == true' "an administrator gets everyone's"
