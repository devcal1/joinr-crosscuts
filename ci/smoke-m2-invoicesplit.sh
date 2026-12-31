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

echo "--- 0.2.59: a part typed in dollars keeps its amount; the others share the rest ---"
ivs_dollars() { # ivs_dollars FIXEDCENTS PCT2 PCT3 -> a split whose deposit is in dollars
  printf '{"parts":[{"label":"Deposit","fixedCents":%s,"ready":"won","next":"projects"},{"label":"Progress","pct":%s,"ready":"ordering","next":"ready_to_cut"},{"label":"Final","pct":%s,"ready":"complete","next":"invoiced"}]}' "$1" "$2" "$3"
}
req POST /api/job-records "$ADMIN" '{"name":"IVS Dollar Job","stage":"won","clientName":"IVS Client"}'
expect_status 201 "a Won job with no value"
IVS_D=$(jqr '.id')
req PUT "/api/invoices/split/$IVS_D" "$ACCT" "$(ivs_dollars 500000 50 36.45)"
expect_status 400 "no dollar part while the job has no value"
req PATCH "/api/job-records/$IVS_D" "$ADMIN" '{"valueCents":3690000}'
expect_status 200 "give it a value"
req PUT "/api/invoices/split/$IVS_D" "$DPM" "$(ivs_dollars 500000 50 36.45)"
expect_status 403 "dpm can't type a dollar part"
req PUT "/api/invoices/split/$IVS_D" "$ACCT" "$(ivs_dollars 3690001 50 36.45)"
expect_status 400 "a part can't be more than the job"
req PUT "/api/invoices/split/$IVS_D" "$ACCT" "$(ivs_dollars 500000 50 30)"
expect_status 400 "the parts must still add up"
req PUT /api/invoices/split-default "$ACCT" "$(ivs_dollars 500000 50 36.45)"
expect_status 400 "the company default is in % only"
req PUT "/api/invoices/split/$IVS_D" "$ACCT" "$(ivs_dollars 500000 50 36.45)"
expect_status 200 "a \$5,000 deposit"
expect_jq '[.parts[].cents] == [500000, 1845000, 1345000] and .parts[0].fixedCents == 500000 and .parts[1].fixedCents == null and .problem == null' "\$5,000, half the job, and the rest"
req GET "/api/invoices/job/$IVS_D" "$ACCT"
expect_jq 'length == 1 and .[0].totalCents == 500000 and .[0].partFixed == true and (.[0].lines[0].description | startswith("Deposit: ") or startswith("Deposit of quote "))' "the waiting deposit took the amount, with no % in its wording"
IVS_DI=$(jqr '.[0].id')
req PATCH "/api/job-records/$IVS_D" "$ADMIN" '{"valueCents":4059000}'
expect_status 200 "the job value goes up"
req GET "/api/invoices/split/$IVS_D" "$ACCT"
expect_jq '.parts[0].cents == 500000 and ([.parts[].cents] | add) == 4059000 and .parts[1].cents == 2058418 and ((([.parts[].pct] | add) * 100) | round) == 10000' "the deposit stays, the others share the rest"
req PATCH "/api/job-records/$IVS_D" "$ADMIN" '{"valueCents":400000}'
expect_status 200 "the job value falls below the deposit"
req GET "/api/invoices/split/$IVS_D" "$ACCT"
expect_jq '(.problem | type) == "string" and .parts[1].cents == null' "the split is flagged"
req GET /api/invoices/lanes "$ACCT"
expect_jq ".jobs[] | select(.job.id == $IVS_D) | (.job.splitProblem | type) == \"string\" and .parts[0].fixed == true" "and on the lanes"
req POST "/api/invoices/$IVS_DI/issue" "$ACCT" '{}'
expect_status 409 "nothing is issued from a split that doesn't fit"
req PATCH "/api/job-records/$IVS_D" "$ADMIN" '{"valueCents":3690000}'
expect_status 200 "put the value back"
req POST "/api/invoices/$IVS_DI/issue" "$ACCT" '{"expectedTotalCents":500000}'
expect_status 200 "issue the \$5,000 deposit"
req GET "/api/invoices/$IVS_DI" "$ACCT"
expect_jq '.schedule[0].pct == null and .schedule[0].cents == 500000 and .schedule[1].pct == 50' "the invoice's schedule prints no % for a dollar part"
req PUT "/api/invoices/split/$IVS_D" "$ACCT" "$(ivs_dollars 600000 50 33.74)"
expect_status 409 "an issued part's amount can't change"
req PUT "/api/invoices/split/$IVS_D" "$ACCT" "$(ivs_dollars 500000 40 46.45)"
expect_status 200 "the parts not issued still can"
expect_jq '[.parts[].cents] == [500000, 1476000, 1714000] and .parts[0].locked == true' "with their new amounts"

echo "--- 0.2.59: the final makes up the difference when the value changes after a part is issued ---"
req POST /api/job-records "$ADMIN" '{"name":"IVS Grows","stage":"won","clientName":"IVS Client","valueCents":4000000}'
expect_status 201 "a \$40,000 job"
IVS_G=$(jqr '.id')
req GET "/api/invoices/job/$IVS_G" "$ACCT"
IVS_GD=$(jqr '.[0].id')
req POST "/api/invoices/$IVS_GD/issue" "$ACCT" '{"expectedTotalCents":400000}'
expect_status 200 "its deposit is issued"
req GET "/api/invoices/split/$IVS_G" "$ACCT"
expect_jq '[.parts[].cents] == [400000, 2000000, 1600000] and ([.parts[].makeUpCents] | add) == 0' "nothing to make up while the value stands"
req PATCH "/api/job-records/$IVS_G" "$ADMIN" '{"valueCents":4400000}'
expect_status 200 "it grows to \$44,000"
req GET "/api/invoices/split/$IVS_G" "$ACCT"
expect_jq '[.parts[].cents] == [400000, 2200000, 1800000] and .parts[2].makeUpCents == 40000' "the final takes the \$400"
req GET /api/invoices/lanes "$ACCT"
expect_jq ".jobs[] | select(.job.id == $IVS_G) | [.parts[].cents] == [400000, 2200000, 1800000]" "the lanes say the same"
req POST /api/invoices "$ACCT" "{\"jobId\":$IVS_G,\"kind\":\"final\"}"
expect_status 201 "draft the final"
IVS_GF=$(jqr '.id')
expect_jq '.totalCents == 1800000 and (.lines[0].description | contains("%") | not)' "its amount, and no % that would be wrong"
req POST /api/invoices "$ACCT" "{\"jobId\":$IVS_G,\"kind\":\"progress\"}"
expect_status 201 "draft the progress"
req POST "/api/invoices/$(jqr '.id')/issue" "$ACCT" '{"expectedTotalCents":2200000}'
expect_status 200 "issue the progress"
req POST "/api/invoices/$IVS_GF/issue" "$ACCT" '{"expectedTotalCents":1800000}'
expect_status 200 "issue the final: \$44,000 billed in all"
req GET "/api/invoices/$IVS_GF" "$ACCT"
expect_jq '([.schedule[].cents] | add) == 4400000 and .schedule[1].pct == 50 and .schedule[2].pct == null' "the printed schedule adds up to the job"

echo "--- a part taken off the split is never billed again, and waived extras don't count ---"
IVS_TWO='{"parts":[{"label":"Deposit","pct":10,"ready":"won","next":"projects"},{"label":"Balance","pct":90,"ready":"complete","next":"invoiced"}]}'
req POST /api/job-records "$ADMIN" '{"name":"IVS Shorter","stage":"won","clientName":"IVS Client","valueCents":1000000}'
expect_status 201 "a \$10,000 job"
IVS_S=$(jqr '.id')
req POST /api/invoices "$ACCT" "{\"jobId\":$IVS_S,\"kind\":\"progress\"}"
expect_status 201 "draft its progress"
req POST /api/invoices "$ACCT" "{\"jobId\":$IVS_S,\"kind\":\"final\"}"
expect_status 201 "draft its final"
IVS_SF=$(jqr '.id')
req PUT "/api/invoices/split/$IVS_S" "$ACCT" "$IVS_TWO"
expect_status 200 "the split goes from three parts to two"
req POST "/api/invoices/$IVS_SF/unwaive" "$ACCT" '{}'
expect_status 409 "the removed part can't be un-waived"
req GET "/api/invoices/job/$IVS_S" "$ACCT"
expect_jq '[.[] | select(.status == "due") | .totalCents] | sort == [100000, 900000]' "what is due adds up to the job"
req PUT "/api/invoices/split/$IVS_S" "$ACCT" "{\"parts\":$IVS_BUILTIN}"
expect_status 200 "back to three parts"
req GET "/api/invoices/job/$IVS_S" "$ACCT"
expect_jq '[.[] | select(.status == "due") | .totalCents] | sort == [100000, 400000, 500000]' "the longer split brings the part back"
req POST "/api/invoices/job/$IVS_S/no-invoice" "$ACCT" '{}'
expect_status 200 "mark it No invoice needed"
req PUT "/api/invoices/split/$IVS_S" "$ACCT" "$IVS_TWO"
expect_status 200 "shorten the split meanwhile"
req POST "/api/invoices/job/$IVS_S/no-invoice/undo" "$ACCT" '{}'
expect_status 200 "undo No invoice needed"
req GET "/api/invoices/job/$IVS_S" "$ACCT"
expect_jq '[.[] | select(.status == "due") | .totalCents] | sort == [100000, 900000]' "only the two parts of the split are due again"
req POST /api/invoices "$ACCT" "{\"jobId\":$IVS_S,\"kind\":\"extra\",\"description\":\"IVS extra\",\"amountCents\":55000}"
expect_status 201 "an extra"
IVS_SX=$(jqr '.id')
req GET "/api/invoices/split/$IVS_S" "$ACCT"
expect_jq '.extras == {"count":1,"cents":55000}' "the split bar counts it"
req POST "/api/invoices/$IVS_SX/waive" "$ACCT" '{"reason":"Not needed"}'
expect_status 200 "waive the extra"
req GET "/api/invoices/split/$IVS_S" "$ACCT"
expect_jq '.extras == {"count":0,"cents":0}' "a waived extra is not counted"
req GET /api/invoices/lanes "$ACCT"
expect_jq '(.stages | length) == 8 and (.stages[0] | has("value") and has("label")) and (.readyStages | length) > 0 and (.nextStages | length) > 0' "the lanes carry the stage lists"
