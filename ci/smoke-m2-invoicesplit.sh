# 0.2.37: Accounts > Invoices and per-job invoice splits (docs/plans/invoices-tab-plan.md). Sourced by
# ci/smoke.sh in the smoke-m2-*.sh loop after smoke-m2-invoices.sh (business details are set by then),
# so it shares that script's shell and helpers. No shebang and no `set`. It must not assume a pristine
# database, and it puts the company default split back to the built-in one at the end.

# ============================================================================
step "m2-s. invoice splits, ready stages and sending"
# ============================================================================

IVS_BUILTIN='[{"label":"Deposit","pct":10,"ready":"won","next":"projects"},{"label":"Progress payment","pct":50,"ready":"ordering","next":"ready_to_cut"},{"label":"Final payment","pct":40,"ready":"complete","next":"invoiced"}]'

echo "--- access and the page ---"
req GET /api/invoices/queue "$ACCT"
expect_status 200 "accounts reads the queue"
expect_jq '(.held | type) == "array" and (.coming | type) == "array" and (.awaiting | type) == "array" and (.totals.held | has("count") and has("cents"))' "queue shape"
req GET /api/invoices/queue "$DPM"
expect_status 403 "dpm (no accounts.view) can't read the queue"
req GET /invoices.html "$ACCT"
expect_status 200 "accounts GET /invoices.html"
req GET /invoices.html "$DPM"
expect_status 403 "dpm GET /invoices.html"
req PUT /api/invoices/split-default "$DPM" "{\"parts\":$IVS_BUILTIN}"
expect_status 403 "dpm can't change the default split"

echo "--- a Won job: the deposit falls due; sending it moves the job to Projects ---"
req POST /api/job-records "$ADMIN" '{"name":"IVS Won Job","stage":"quoted","valueCents":2000000,"clientName":"IVS Client"}'
expect_status 201 "a quoted job"
IVS_J=$(jqr '.id')
req GET "/api/invoices/job/$IVS_J" "$ACCT"
expect_jq 'length == 0' "nothing due at Quoted"
req POST "/api/job-records/$IVS_J/stage" "$ADMIN" '{"stage":"won","from":"quoted"}'
expect_status 200 "move to Won"
req GET "/api/invoices/job/$IVS_J" "$ACCT"
expect_jq 'length == 1 and .[0].kind == "deposit" and .[0].status == "due" and .[0].readyStage == "won" and .[0].partNo == 1 and .[0].totalCents == 200000' "the deposit is due at Won, 10%"
IVS_DEP=$(jqr '.[0].id')
req GET /api/invoices/queue "$ACCT"
expect_jq "[.held[] | select(.invoiceId == $IVS_DEP)] | length == 1 and .[0].next == \"projects\" and .[0].waitingDays == 0" "the deposit is held up, sending moves to Projects"
req GET "/api/job-records/$IVS_J/held-invoice?to=projects" "$ADMIN"
expect_jq '.held.label == "Deposit" and .held.pct == 10' "a hand move to Projects would leave the deposit behind"
req GET "/api/job-records/$IVS_J/held-invoice?to=quoted" "$ADMIN"
expect_jq '.held == null' "a move backwards leaves nothing behind"
req POST "/api/invoices/$IVS_DEP/issue" "$ACCT" '{}'
expect_status 200 "issue the deposit"
req GET "/api/job-records/$IVS_J" "$ADMIN"
expect_jq '.pipelineStage == "won"' "issuing alone doesn't move the job"
req POST "/api/invoices/$IVS_DEP/sent" "$ACCT" '{}'
expect_status 200 "mark the deposit sent"
req GET "/api/job-records/$IVS_J" "$ADMIN"
expect_jq '.pipelineStage == "projects"' "sending moved the job to Projects"
req GET /api/invoices/queue "$ACCT"
expect_jq "([.held[] | select(.invoiceId == $IVS_DEP)] | length) == 0 and ([.awaiting[] | select(.invoiceId == $IVS_DEP)] | length) == 1" "the deposit is now waiting for payment"
expect_jq "[.coming[] | select(.job.id == $IVS_J and .status == \"not_ready\")][0] | .partNo == 2 and .readyStage == \"ordering\"" "the 50% is coming up, ready at Ordering"

echo "--- the job's split: validation and locks ---"
req GET "/api/invoices/split/$IVS_J" "$ACCT"
expect_status 200 "read the job's split"
expect_jq '(.parts | length) == 3 and .parts[0].locked == true and .parts[1].locked == false and .custom == false' "three parts, the sent deposit locked"
req PUT "/api/invoices/split/$IVS_J" "$ACCT" '{"parts":[{"label":"Deposit","pct":10,"ready":"won","next":"projects"},{"label":"Rest","pct":80,"ready":"complete","next":"invoiced"}]}'
expect_status 400 "parts that don't add to 100%"
req PUT "/api/invoices/split/$IVS_J" "$ACCT" '{"parts":[{"label":"Deposit","pct":20,"ready":"won","next":"projects"},{"label":"Rest","pct":80,"ready":"complete","next":"invoiced"}]}'
expect_status 409 "a sent part's % can't change"
req PUT "/api/invoices/split/$IVS_J" "$ACCT" '{"parts":[{"label":"Deposit","pct":10,"ready":"ordering","next":"projects"},{"label":"Rest","pct":90,"ready":"complete","next":"invoiced"}]}'
expect_status 400 "a part must move the job to a later stage than it is ready at"
req PUT "/api/invoices/split/$IVS_J" "$DPM" "{\"parts\":$IVS_BUILTIN}"
expect_status 403 "dpm can't change a job's split"
req PUT "/api/invoices/split/$IVS_J" "$ACCT" '{"parts":[{"label":"Deposit","pct":10,"ready":"won","next":"projects"},{"label":"Progress","pct":40,"ready":"ordering","next":"ready_to_cut"},{"label":"Before install","pct":40,"ready":"on_board","next":null},{"label":"Final","pct":10,"ready":"complete","next":"invoiced"}]}'
expect_status 200 "a four-part split"
expect_jq '(.parts | length) == 4 and .custom == true and .parts[2].cents == 800000 and .parts[3].cents == 200000' "four parts with their amounts"
req POST "/api/job-records/$IVS_J/stage" "$ADMIN" '{"stage":"ordering","from":"projects"}'
expect_status 200 "move to Ordering"
req GET "/api/invoices/job/$IVS_J" "$ACCT"
expect_jq '[.[] | select(.kind == "progress")] | length == 1 and .[0].partNo == 2 and .[0].totalCents == 800000 and (.[0].lines[0].description | startswith("Progress (40%)"))' "the 40% progress falls due at Ordering"
req GET /api/invoices/table "$ACCT"
expect_jq ".rows[] | select(.job.id == $IVS_J) | .progress.partNo == 2" "the table shows the progress part"

echo "--- the company default applies to new jobs only ---"
req PUT /api/invoices/split-default "$ACCT" '{"parts":[{"label":"On completion","pct":100,"ready":"complete","next":"invoiced"}]}'
expect_status 200 "accounts sets a one-part default"
req POST /api/job-records "$ADMIN" '{"name":"IVS New Job","stage":"won","valueCents":500000}'
expect_status 201 "a new Won job"
IVS_N=$(jqr '.id')
req GET "/api/invoices/split/$IVS_N" "$ACCT"
expect_jq '(.parts | length) == 1 and .parts[0].pct == 100 and .custom == true' "the new job took the new default"
req GET "/api/invoices/job/$IVS_N" "$ACCT"
expect_jq 'length == 0' "nothing is due at Won on a 100%-on-completion split"
req GET "/api/invoices/split/$IVS_J" "$ACCT"
expect_jq '(.parts | length) == 4' "the existing job kept its own split"
req PUT /api/invoices/split-default "$ACCT" "{\"parts\":$IVS_BUILTIN}"
expect_status 200 "put the built-in default back"
