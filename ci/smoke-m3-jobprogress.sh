# Job % complete (Todd 2026-12-06, lib/jobprogress.js). Sourced by ci/smoke.sh in the smoke-m3-*.sh
# loop, so it shares that script's shell: the helpers (step, req, expect_status, expect_jq, expect_eq,
# jqr) and the cookie jars ($ADMIN $ACCT $DPM). No shebang and no `set`. It must not assume a
# pristine database, and it puts the stage table back to the built-in one at the end.

# ============================================================================
step "m3-p. job % complete"
# ============================================================================

req PUT /api/settings/progress "$ADMIN" '{"reset":true}'
expect_status 200 "admin resets the % table"

req POST /api/job-records "$ADMIN" '{"name":"M3P Quoted Job","stage":"quoted"}'
expect_status 201 "admin creates a quoted job"
M3P_Q=$(jqr '.id')
expect_jq '.percentComplete == 5 and .percentLabel == null' "a quoted job is 5%"

req POST /api/job-records "$ADMIN" '{"name":"M3P Projects Job","stage":"design_ordering"}'
expect_status 201 "admin creates a Projects job"
M3P_P=$(jqr '.id')
expect_jq '.pipelineStage == "projects" and .percentComplete == 15' "a Projects job with no steps is 15%"
req PUT "/api/job-records/$M3P_P/steps/drawn" "$ADMIN" '{"done":true}'
expect_status 200 "tick Drawn"
req GET "/api/job-records/$M3P_P" "$ADMIN"
expect_jq '.percentComplete == 20' "Drawn adds 5% (20%)"

req POST /api/job-records "$ADMIN" '{"name":"M3P Lost Job","stage":"lost"}'
expect_status 201 "admin creates a lost job"
M3P_L=$(jqr '.id')
expect_jq '.percentComplete == null and .percentLabel == "Lost"' "a lost job has no bar and reads Lost"

req GET "/api/job-records?q=M3P%20" "$ADMIN"
expect_status 200 "the job list"
expect_jq "[.[] | select(.id == $M3P_P)][0].percentComplete == 20" "the list carries percentComplete"

req GET "/api/job-records/progress?ids=$M3P_Q,$M3P_P,$M3P_L" "$ACCT"
expect_status 200 "accounts reads GET /api/job-records/progress"
expect_jq ".jobs[\"$M3P_Q\"].percentComplete == 5 and .jobs[\"$M3P_P\"].percentComplete == 20 and .jobs[\"$M3P_L\"].percentLabel == \"Lost\"" "the progress endpoint answers per job"

echo "--- the stage table (users.admin) ---"
req GET /api/settings/progress "$DPM"
expect_status 403 "dpm cannot read the % table"
req GET /api/settings/progress "$ADMIN"
expect_status 200 "admin reads the % table"
expect_jq '(.stages | length) == 8 and ([.stages[] | select(.key == "projects")][0] | .from == 15 and .to == 35)' "the table starts from Todd's numbers"
M3P_T='{"quoted":{"from":3,"to":3},"won":{"from":10,"to":10},"projects":{"from":15,"to":35},"ordering":{"from":40,"to":60},"ready_to_cut":{"from":65,"to":65},"on_board":{"from":70,"to":90},"complete":{"from":95,"to":95},"invoiced":{"from":100,"to":100}}'
req PUT /api/settings/progress "$ADMIN" "{\"table\":$(echo "$M3P_T" | sed 's/"ordering":{"from":40/"ordering":{"from":30/')}"
expect_status 400 "a stage starting below the one before is refused"
req PUT /api/settings/progress "$ADMIN" "{\"table\":$M3P_T}"
expect_status 200 "admin saves the % table"
req GET "/api/job-records/$M3P_Q" "$ADMIN"
expect_jq '.percentComplete == 3' "the quoted job follows the saved table (3%)"
req PUT /api/settings/progress "$ADMIN" '{"reset":true}'
expect_status 200 "admin puts the table back"
req GET "/api/job-records/$M3P_Q" "$ADMIN"
expect_jq '.percentComplete == 5' "back to 5% after the reset"

req GET /job.html "$DPM"
case "$BODY" in *'src="jobprogress.js"'* | *'src="jobprogress.js?v='*) expect_eq yes yes "job.html loads jobprogress.js" ;; *) expect_eq no yes "job.html loads jobprogress.js" ;; esac
