# MYOB catch-up one-click Paid and Archive job smoke (0.2.64, docs/plans/catchup-quick-plan.md).
# Sourced by ci/smoke.sh, so it shares that script's helpers (step, req, expect_status, expect_jq, expect_eq, jqr,
# fail, ok) and the cookie jars ($ADMIN, $ACCT (accounts: invoices.edit, no jobs.edit), $SCHED (board.edit, neither
# invoices.edit nor jobs.edit), $SHOW (showroom)). No shebang and no `set`: the caller owns both. API only (no
# database reads). Made-up names only; it reads only its own rows.
#
# Covered: one-click Paid records the server's suggested amount (never the client's) with no number and the issue,
# paid and sent dates not known, as in MYOB; refused without a suggested amount and without invoices.edit; such an
# invoice is paid (never overdue, never owed), shows in the lanes and the table, is left out of the month and
# overdue filters and the overdue list, can't be marked unpaid, and Undo takes it back. Archive job from catch-up
# works for accounts (invoices.edit, no jobs.edit) with an Undo (of catch-up archives only), still needs an administrator for a job with board
# days, is refused for a login with neither key, and /api/job-records/:id/close still refuses accounts.

# ============================================================================
step "cuq. MYOB catch-up: one-click Paid and Archive job"
# ============================================================================

CUQ_TAG="cuq$(date +%s)"
CUQ_TODAY=$(TZ=Australia/Sydney date +%F)
CUQ_DOW=$(date -u -d "$CUQ_TODAY" +%u)
CUQ_MON=$(date -u -d "$CUQ_TODAY -$((CUQ_DOW - 1)) days" +%F)
CUQ_NEXT=$(date -u -d "$CUQ_MON +7 days" +%F)
CUQ_BUILTIN='[{"label":"Deposit","pct":10,"ready":"won","next":"projects"},{"label":"Progress payment","pct":50,"ready":"ordering","next":"ready_to_cut"},{"label":"Final payment","pct":40,"ready":"complete","next":"invoiced"}]'
req PUT /api/invoices/split-default "$ACCT" "{\"parts\":$CUQ_BUILTIN}"
expect_status 200 "the default split is the built-in one"

cuq_job() { # NAME VALUE_CENTS|"" -> CUQ_J (stage won)
  local body
  if [ -n "$2" ]; then body="{\"name\":\"$1 $CUQ_TAG\",\"stage\":\"won\",\"valueCents\":$2,\"clientName\":\"Cuq Client $CUQ_TAG\"}"
  else body="{\"name\":\"$1 $CUQ_TAG\",\"stage\":\"won\",\"clientName\":\"Cuq Client $CUQ_TAG\"}"; fi
  req POST /api/job-records "$ADMIN" "$body"
  expect_status 201 "job $1"
  CUQ_J=$(jqr '.id')
}
cuq_part() { # JOB PARTNO -> CUQ_P (the catch-up entry, compact JSON, or empty)
  req GET /api/invoices/catch-up "$ACCT"
  expect_status 200 "GET /api/invoices/catch-up"
  CUQ_P=$(printf '%s' "$BODY" | jq -c ".parts[] | select(.job.id == $1 and .partNo == $2)")
}

echo "--- one-click Paid ---"
cuq_job "Quick paid" 1000000; CUQ_A=$CUQ_J
cuq_part "$CUQ_A" 1
[ -n "$CUQ_P" ] || fail "the deposit of the new won job is on the catch-up list"
expect_eq "$(printf '%s' "$CUQ_P" | jq -r '.suggestedCents')" "100000" "its suggested amount is 10% of the value"

req POST /api/invoices/catch-up "$SHOW" "{\"jobId\":$CUQ_A,\"partNo\":1,\"as\":\"paid\",\"quick\":true}"
expect_status 403 "showroom can't use one-click Paid"
req POST /api/invoices/catch-up "$SCHED" "{\"jobId\":$CUQ_A,\"partNo\":1,\"as\":\"paid\",\"quick\":true}"
expect_status 403 "scheduling (no invoices.edit) can't use one-click Paid"

# The client's amount, number and dates are never read.
req POST /api/invoices/catch-up "$ACCT" "{\"jobId\":$CUQ_A,\"partNo\":1,\"as\":\"paid\",\"quick\":true,\"amountCents\":1,\"number\":\"X-$CUQ_TAG\",\"issueDate\":\"$CUQ_TODAY\",\"paidDate\":\"$CUQ_TODAY\"}"
expect_status 201 "accounts records the deposit as paid in one click"
expect_jq '.invoice.status == "paid" and .invoice.origin == "myob" and .invoice.totalCents == 100000 and .invoice.number == null' "paid, from MYOB, the suggested amount, no number"
expect_jq '.invoice.issueDate == null and .invoice.paidDate == null and .invoice.sentDate == null and .invoice.dueDate == null' "issue, paid, sent and due dates not known"
expect_jq ".invoice.myobEnteredDate == \"$CUQ_TODAY\"" "it counts as in MYOB, from the day it was recorded"
expect_jq '.invoice.overdue == false and .invoice.balanceCents == 0 and .invoice.paidCents == 100000 and (.invoice.lines | length) == 1' "not overdue, nothing owing, one line"
CUQ_IA=$(jqr '.invoice.id')
cuq_part "$CUQ_A" 1
expect_eq "$CUQ_P" "" "the part has left the catch-up list"

req GET "/api/audit?action=invoice.catchup&entityId=$CUQ_IA&limit=5" "$ADMIN"
expect_status 200 "the audit trail"
expect_jq '(.rows | length) == 1 and ([.rows[0].after] | tostring | contains("\"quick\":true"))' "the audit row says it was one click"

req GET "/api/invoices/$CUQ_IA" "$ACCT"
expect_status 200 "the invoice opens"
expect_jq '.invoice.issueDate == null and .invoice.paidDate == null and .invoice.needsFollowUp != true' "dates not known, no follow-up"

req GET /api/invoices/lanes "$ACCT"
expect_status 200 "lanes"
expect_jq ".jobs[] | select(.job.id == $CUQ_A) | .parts[0] | .state == \"paid\" and .paidDate == null and .issueDate == null and .balanceCents == 0" "the lanes show it paid, dates not known"

req GET "/api/invoices/table?filter=all&q=$CUQ_TAG" "$ACCT"
expect_status 200 "the table"
expect_jq ".rows[] | select(.job.id == $CUQ_A) | .deposit | .status == \"paid\" and .paidDate == null and .overdue == false and .myobEntered == true" "the table cell: paid, no date, in MYOB"
for f in month overdue unpaid notmyob; do
  req GET "/api/invoices/table?filter=$f&q=$CUQ_TAG" "$ACCT"
  expect_status 200 "the table, filter $f"
  expect_jq "[.rows[] | select(.job.id == $CUQ_A)] | length == 0" "not in the $f filter"
done
req GET /api/invoices/overdue "$ACCT"
expect_status 200 "the overdue list"
expect_jq "[.[] | select(.invoice.id == $CUQ_IA)] | length == 0" "never on the overdue list"
req POST /api/bank-payments/suggest "$ACCT" '{"amountCents":100000,"reference":""}'
expect_status 200 "payment suggestions"
expect_jq "[.suggestions[] | select(.invoiceId == $CUQ_IA)] | length == 0" "never offered for a bank payment (nothing owing)"

req POST "/api/invoices/$CUQ_IA/unpaid" "$ACCT" '{}'
expect_status 409 "it can't be marked unpaid (no dates: Take back instead)"
expect_jq '.error | contains("Take back")' "the refusal says what to do"

req POST /api/invoices/catch-up "$ACCT" "{\"jobId\":$CUQ_A,\"partNo\":1,\"as\":\"paid\",\"quick\":true}"
expect_status 409 "a second one-click Paid on the same part is refused"

req POST "/api/invoices/$CUQ_IA/undo-catch-up" "$SHOW" '{}'
expect_status 403 "showroom can't take it back"
req POST "/api/invoices/$CUQ_IA/undo-catch-up" "$ACCT" '{}'
expect_status 200 "Undo takes it back"
req GET "/api/invoices/$CUQ_IA" "$ACCT"
expect_status 404 "the invoice is gone"
cuq_part "$CUQ_A" 1
[ -n "$CUQ_P" ] || fail "after Undo the part is back on the catch-up list"
ok

echo "--- one-click Paid needs a suggested amount ---"
cuq_job "No value" ""; CUQ_B=$CUQ_J
cuq_part "$CUQ_B" 1
[ -n "$CUQ_P" ] || fail "the part waiting for a value is on the catch-up list"
expect_eq "$(printf '%s' "$CUQ_P" | jq -r '.suggestedCents')" "null" "no suggested amount without a job value"
req POST /api/invoices/catch-up "$ACCT" "{\"jobId\":$CUQ_B,\"partNo\":1,\"as\":\"paid\",\"quick\":true,\"amountCents\":5000}"
expect_status 409 "refused without a suggested amount"
expect_jq '.error | contains("job value")' "it says a job value is needed"
# A part not waiting for catch-up (not yet at its stage) is refused too.
req POST /api/invoices/catch-up "$ACCT" "{\"jobId\":$CUQ_A,\"partNo\":3,\"as\":\"paid\",\"quick\":true}"
expect_status 409 "refused for a part that isn't on the catch-up list"

echo "--- Archive job from MYOB catch-up ---"
cuq_job "Archive me" 500000; CUQ_D=$CUQ_J
req GET "/api/invoices/catch-up/archive/$CUQ_D/preview" "$SHOW"
expect_status 403 "showroom can't preview"
req POST "/api/invoices/catch-up/archive/$CUQ_D" "$SCHED" '{}'
expect_status 403 "a login with neither invoices.edit nor jobs.edit can't archive"
req POST "/api/job-records/$CUQ_D/close" "$ACCT" '{"action":"archive"}'
expect_status 403 "the Projects close-out still refuses accounts"
req GET "/api/job-records/$CUQ_D/close-preview?action=archive" "$ACCT"
expect_status 403 "and its preview"

req GET "/api/invoices/catch-up/archive/$CUQ_D/preview" "$ACCT"
expect_status 200 "accounts previews the archive"
expect_jq '.action == "archive" and .allowed == true and (.warnings | type) == "array"' "allowed, with the warnings list"
req POST "/api/invoices/catch-up/archive/$CUQ_D" "$ACCT" '{}'
expect_status 200 "accounts archives from catch-up"
expect_jq '.action == "archive" and (.closeoutId | type) == "number"' "a close-out to undo"
CUQ_CO=$(jqr '.closeoutId')
req GET "/api/job-records/$CUQ_D" "$ADMIN"
expect_jq '.stage == "archived"' "the job is archived"
req GET "/api/audit?action=job.close&entityId=$CUQ_D&limit=5" "$ADMIN"
expect_jq '(.rows | length) == 1 and ([.rows[0].after] | tostring | contains("myob_catchup"))' "the audit row says it came from MYOB catch-up"
req GET /api/invoices/catch-up "$ACCT"
expect_jq "[.parts[] | select(.job.id == $CUQ_D)] | length == 0" "an archived job owed nothing leaves the catch-up list"
req POST "/api/invoices/catch-up/archive/$CUQ_D" "$ACCT" '{}'
expect_status 409 "already archived"
req POST "/api/invoices/catch-up/archive/$CUQ_D/undo/$CUQ_CO" "$SCHED" '{}'
expect_status 403 "neither key: no undo"
req POST "/api/invoices/catch-up/archive/$CUQ_D/undo/$CUQ_CO" "$ACCT" '{}'
expect_status 200 "accounts undoes the archive"
req GET "/api/job-records/$CUQ_D" "$ADMIN"
expect_jq '.stage == "won" and (.archived | not or . == 0)' "back as it was"
req GET /api/invoices/catch-up "$ACCT"
expect_jq "[.parts[] | select(.job.id == $CUQ_D)] | length >= 1" "and back on the catch-up list"

echo "--- accounts undoes only archives made from MYOB catch-up ---"
cuq_job "Archived on Projects" 300000; CUQ_F=$CUQ_J
req POST "/api/job-records/$CUQ_F/close" "$ADMIN" '{"action":"archive"}'
expect_status 200 "an administrator archives on Projects"
CUQ_CO3=$(jqr '.closeoutId')
req POST "/api/invoices/catch-up/archive/$CUQ_F/undo/$CUQ_CO3" "$ACCT" '{}'
expect_status 403 "accounts can't undo a Projects archive from catch-up"
expect_jq '.error == "This archive was made on Projects; undo it there"' "it says where to undo it"
req GET "/api/job-records/$CUQ_F" "$ADMIN"
expect_jq '.stage == "archived"' "the job stays archived"
req POST "/api/invoices/catch-up/archive/$CUQ_F/undo/$CUQ_CO3" "$ADMIN" '{}'
expect_status 200 "jobs.edit keeps today's rules: the administrator undoes it from catch-up"
req GET "/api/job-records/$CUQ_F" "$ADMIN"
expect_jq '.stage == "won"' "back as it was"
# An archive made from catch-up by a jobs.edit holder: accounts may undo it.
req POST "/api/invoices/catch-up/archive/$CUQ_F" "$ADMIN" '{}'
expect_status 200 "an administrator archives from catch-up"
CUQ_CO4=$(jqr '.closeoutId')
req POST "/api/invoices/catch-up/archive/$CUQ_F/undo/$CUQ_CO4" "$ACCT" '{}'
expect_status 200 "accounts undoes a catch-up archive made by someone else"

echo "--- a job with board days still needs an administrator ---"
cuq_job "On the board" 800000; CUQ_E=$CUQ_J
req POST /api/rows "$SCHED" "{\"weekStart\":\"$CUQ_NEXT\",\"panel\":\"installing\",\"jobId\":$CUQ_E}"
expect_status 201 "a row next week"
req GET "/api/invoices/catch-up/archive/$CUQ_E/preview" "$ACCT"
expect_status 200 "accounts previews"
expect_jq '.allowed == false and (.why | contains("administrator")) and (.warnings | length) == 0' "not allowed: ask an administrator"
req POST "/api/invoices/catch-up/archive/$CUQ_E" "$ACCT" '{}'
expect_status 403 "accounts can't archive a job with board days"
req GET "/api/job-records/$CUQ_E" "$ADMIN"
expect_jq '.stage == "on_board" and (.archived | not)' "the job is unchanged (on the board)"
req POST "/api/invoices/catch-up/archive/$CUQ_E" "$ADMIN" '{}'
expect_status 200 "an administrator can"
CUQ_CO2=$(jqr '.closeoutId')
req POST "/api/invoices/catch-up/archive/$CUQ_E/undo/$CUQ_CO2" "$ACCT" '{}'
expect_status 403 "accounts can't undo one that took board days off"
req POST "/api/invoices/catch-up/archive/$CUQ_E/undo/$CUQ_CO2" "$ADMIN" '{}'
expect_status 200 "the administrator undoes it"

echo "--- the page ---"
req GET /invoicecatchup.html "$ACCT"
expect_status 200 "accounts opens the catch-up page"
case $BODY in *'id="notice"'*) ok ;; *) fail "the catch-up page has no notice box for Archive job" ;; esac
req GET /invoicecatchup.js "$ACCT"
case $BODY in *'cu-quick'*'catch-up/archive/'*) ok ;; *) fail "the catch-up script has no Paid or Archive job" ;; esac
