# Un-issue an invoice smoke (0.2.66, docs/plans/invoice-unissue-plan.md).
# Sourced by ci/smoke.sh, so it shares that script's helpers (step, req, expect_status, expect_jq, expect_eq, jqr,
# fail, ok) and the cookie jars ($ADMIN, $ACCT (accounts: invoices.edit), $SCHED (no invoices.edit), $SHOW
# (showroom)). No shebang and no `set`: the caller owns both. API only (no database reads). Made-up names only; it
# reads only its own rows. Needs the business details (m2-invoices), without which nothing is issued.
#
# Covered: un-issue is allowed for an issued invoice, sent or not, and refused (409) for a due, paid, part-paid
# (bank payment), void, waived and MYOB-recorded one, and (403) without invoices.edit. It goes back to due keeping
# its number, with its lines kept and editable, the issue date, totals and sent date cleared, the due date kept only
# when typed, the MYOB tick cleared with "Fix <number> in MYOB too.", and an audit row with the reason. Issuing it
# again reuses its number and leaves the series where it is, and re-freezes the totals, dates and contract figures.
# The draft is never overdue or remindable, and can't be waived. The job's stage is not
# changed by un-issuing, nor by sending the corrected copy (even after the job is moved back by hand).

# ============================================================================
step "uni. Un-issue an invoice"
# ============================================================================

UNI_TAG="uni$(date +%s)"
UNI_TODAY=$(TZ=Australia/Sydney date +%F)
UNI_PAST=$(date -u -d "$UNI_TODAY -1 days" +%F)
UNI_LATER=$(date -u -d "$UNI_TODAY +30 days" +%F)
UNI_BUILTIN='[{"label":"Deposit","pct":10,"ready":"won","next":"projects"},{"label":"Progress payment","pct":50,"ready":"ordering","next":"ready_to_cut"},{"label":"Final payment","pct":40,"ready":"complete","next":"invoiced"}]'
req PUT /api/invoices/split-default "$ACCT" "{\"parts\":$UNI_BUILTIN}"
expect_status 200 "the default split is the built-in one"

uni_job() { # NAME VALUE_CENTS -> UNI_J (stage won), UNI_I (its deposit)
  req POST /api/job-records "$ADMIN" "{\"name\":\"$1 $UNI_TAG\",\"stage\":\"won\",\"valueCents\":$2,\"clientName\":\"Uni Client $UNI_TAG\",\"clientEmail\":\"uni@example.test\"}"
  expect_status 201 "job $1"
  UNI_J=$(jqr '.id')
  req GET "/api/invoices/job/$UNI_J" "$ADMIN"
  expect_status 200 "invoices of job $1"
  UNI_I=$(jqr '[.[] | select(.kind == "deposit" and .status != "void")] | .[0].id // ""')
  [ -n "$UNI_I" ] || fail "job $1 has its deposit"
}
uni_issue() { # INVOICE [BODY] -> UNI_NUM
  local b="${2:-}"
  [ -n "$b" ] || b='{}'
  req POST "/api/invoices/$1/issue" "$ACCT" "$b"
  expect_status 200 "issue invoice $1"
  UNI_NUM=$(jqr '.number')
}
uni_stage() { # JOB -> UNI_STAGE (its shown stage on the lanes)
  req GET /api/invoices/lanes "$ACCT"
  expect_status 200 "lanes"
  UNI_STAGE=$(printf '%s' "$BODY" | jq -r ".jobs[] | select(.job.id == $1) | .job.stage")
}
uni_x() { # SQL [args...] (a write, for seeding a reminder row)
  docker exec "$CONTAINER" node -e '
const D = require("better-sqlite3");
const d = new D("/data/db/photos.db");
d.pragma("busy_timeout = 5000");
const [sql, ...args] = process.argv.slice(1);
console.log(String(d.prepare(sql).run(...args).lastInsertRowid));
d.close();' "$@" | tr -d '\r'
}
uni_digits() { printf '%s' "$1" | tr -cd '0-9' | sed 's/^0*//'; }

echo "--- an issued, unsent invoice ---"
uni_job "Alpha" 1000000; UNI_JA=$UNI_J; UNI_IA=$UNI_I
uni_issue "$UNI_IA"; UNI_NA=$UNI_NUM
uni_job "Bravo" 2000000; UNI_JB=$UNI_J; UNI_IB=$UNI_I
uni_issue "$UNI_IB"; UNI_NB=$UNI_NUM
expect_eq "$(uni_digits "$UNI_NB")" "$(( $(uni_digits "$UNI_NA") + 1 ))" "Bravo took the next number after Alpha"

req GET "/api/invoices/$UNI_IA" "$ACCT"
expect_status 200 "Alpha's deposit opens"
expect_jq '.invoice.canUnissue == true' "an issued, unpaid invoice may be un-issued"

req POST "/api/invoices/$UNI_IA/unissue" "$SHOW" '{}'
expect_status 403 "showroom can't un-issue"
req POST "/api/invoices/$UNI_IA/unissue" "$SCHED" '{}'
expect_status 403 "a login without invoices.edit can't un-issue"
req POST "/api/invoices/$UNI_IA/unissue" "$ACCT" "{\"reason\":\"$(printf 'x%.0s' $(seq 1 301))\"}"
expect_status 400 "a reason over 300 characters is refused"

req POST /api/invoices/$UNI_IA/myob "$ACCT" '{"entered":true}'
expect_status 200 "tick Entered in MYOB"
req POST "/api/invoices/$UNI_IA/unissue" "$ACCT" '{"reason":"Wrong client name"}'
expect_status 200 "accounts un-issues Alpha's deposit"
expect_jq ".invoice.status == \"due\" and .invoice.number == \"$UNI_NA\"" "back to due, keeping its number"
expect_jq '.invoice.issueDate == null and .invoice.dueDate == null and .invoice.sentDate == null and .invoice.myobEnteredDate == null' "issue date, untyped due date, sent date and the MYOB tick cleared"
expect_jq ".myobReminder == \"Fix $UNI_NA in MYOB too.\" and .wasSentDate == null" "it says to fix it in MYOB too"
expect_jq '.invoice.linesCustom == 1 and (.invoice.lines | length) == 1 and .invoice.totalCents == 100000 and .invoice.contractValueCents == null and .invoice.invoicedBeforeCents == null' "its lines are kept as custom lines; the frozen figures are cleared"
expect_jq ".invoice.unissued.date == \"$UNI_TODAY\" and .invoice.unissued.wasSentDate == null and .invoice.unissued.reason == \"Wrong client name\" and .invoice.unissued.wasInMyob == true" "the draft carries its un-issued note"
expect_jq '.invoice.canUnissue == false' "a draft can't be un-issued again"

req GET "/api/audit?action=invoice.unissue&entityId=$UNI_IA&limit=5" "$ADMIN"
expect_status 200 "the audit trail"
expect_jq "(.rows | length) == 1 and .rows[0].before.number == \"$UNI_NA\" and .rows[0].before.issueDate == \"$UNI_TODAY\" and .rows[0].before.totalCents == 100000 and (.rows[0].before.myobEnteredDate | type) == \"string\" and .rows[0].after.reason == \"Wrong client name\"" "the audit row has what was cleared and the reason"

req POST "/api/invoices/$UNI_IA/unissue" "$ACCT" '{}'
expect_status 409 "a due invoice can't be un-issued"

echo "--- the draft: edit, never waived ---"
req PATCH "/api/invoices/$UNI_IA" "$ACCT" '{"billToName":"Uni Right Name","lines":[{"description":"Deposit, corrected","amountCents":90000},{"description":"Delivery","amountCents":11000}]}'
expect_status 200 "the draft can be edited (bill-to and lines)"
expect_jq '.totalCents == 101000 and .billToName == "Uni Right Name" and .status == "due"' "the edits show"
req GET /api/invoices/lanes "$ACCT"
expect_status 200 "lanes"
expect_jq ".jobs[] | select(.job.id == $UNI_JA) | .lane == \"to_send\" and .parts[0].state == \"ready\" and .parts[0].status == \"due\" and .parts[0].number == \"$UNI_NA\" and .parts[0].unissued.date == \"$UNI_TODAY\"" "the lanes show a draft to send, with its number and note"
req GET "/api/invoices/table?filter=due&q=$UNI_TAG" "$ACCT"
expect_status 200 "the table, due filter"
expect_jq ".rows[] | select(.job.id == $UNI_JA) | .deposit | .status == \"due\" and .unissued == true and .number == \"$UNI_NA\"" "the table cell is a due draft with its number"
req POST "/api/invoices/$UNI_IA/waive" "$ACCT" '{"reason":"try"}'
expect_status 409 "an un-issued draft can't be waived"
req POST "/api/invoices/job/$UNI_JA/no-invoice" "$ACCT" '{}'
expect_status 409 "nor can its job be marked No invoice needed"
req PUT "/api/invoices/split/$UNI_JA" "$ACCT" '{"parts":[{"label":"All","pct":100,"ready":"won","next":"projects"}]}'
expect_status 409 "its part keeps its place in the split"

echo "--- issue it again: same number, the series untouched ---"
req PATCH "/api/job-records/$UNI_JA" "$ADMIN" '{"valueCents":1100000}'
expect_status 200 "the job value changes while it is a draft"
uni_issue "$UNI_IA"
expect_eq "$UNI_NUM" "$UNI_NA" "issued again with the same number"
expect_jq ".status == \"issued\" and .totalCents == 101000 and .gstCents == 9182 and .issueDate == \"$UNI_TODAY\" and (.dueDate | type) == \"string\" and .billToName == \"Uni Right Name\" and .unissued == null and .sentDate == null" "totals, dates and bill-to are frozen again"
req GET "/api/invoices/$UNI_IA" "$ACCT"
expect_status 200 "it opens"
expect_jq '.contract.valueCents == 1100000' "the contract value is frozen again, from today's job value"
req GET "/api/audit?action=invoice.issue&entityId=$UNI_IA&limit=5" "$ADMIN"
expect_status 200 "issue audit"
expect_jq '[.rows[] | select(.after.reissued == true)] | length == 1' "the second issue is audited as a re-issue"
uni_job "Charlie" 300000; UNI_JC=$UNI_J; UNI_IC=$UNI_I
uni_issue "$UNI_IC"
expect_eq "$(uni_digits "$UNI_NUM")" "$(( $(uni_digits "$UNI_NB") + 1 ))" "the next new invoice follows Bravo: the re-issue took no number"

echo "--- an issued, sent invoice; the job stage ---"
uni_stage "$UNI_JB"; expect_eq "$UNI_STAGE" "won" "Bravo is Won"
req POST "/api/invoices/$UNI_IB/sent" "$ACCT" '{}'
expect_status 200 "mark Bravo's deposit sent"
uni_stage "$UNI_JB"; expect_eq "$UNI_STAGE" "projects" "sending moved Bravo to Projects"
UNI_SENT=$(TZ=Australia/Sydney date +%F)
req POST "/api/invoices/$UNI_IB/unissue" "$ACCT" '{}'
expect_status 200 "a sent invoice can be un-issued"
expect_jq ".wasSentDate == \"$UNI_SENT\" and .myobReminder == null and .invoice.sentDate == null and .invoice.unissued.wasSentDate == \"$UNI_SENT\" and .invoice.unissued.reason == null" "it says when it was sent; no MYOB words when it wasn't ticked"
uni_stage "$UNI_JB"; expect_eq "$UNI_STAGE" "projects" "un-issuing leaves the stage alone"
uni_issue "$UNI_IB"
expect_eq "$UNI_NUM" "$UNI_NB" "Bravo's deposit is issued again with its number"
req GET /api/invoices/lanes "$ACCT"
expect_jq ".jobs[] | select(.job.id == $UNI_JB) | .parts[0].state == \"ready\" and .parts[0].status == \"issued\"" "issued again, the corrected copy is To send"
# Moved back by hand: sending the corrected copy still doesn't move it (it moved once already).
req PATCH "/api/job-records/$UNI_JB" "$ADMIN" '{"stage":"won"}'
expect_status 200 "Bravo is moved back to Won by hand"
req POST "/api/invoices/$UNI_IB/sent" "$ACCT" '{}'
expect_status 200 "the corrected copy is marked sent"
uni_stage "$UNI_JB"; expect_eq "$UNI_STAGE" "won" "re-sending doesn't move the job a second time"

echo "--- overdue and reminders: never for the draft ---"
uni_job "Delta" 400000; UNI_JD=$UNI_J; UNI_ID=$UNI_I
req PATCH "/api/invoices/$UNI_ID" "$ACCT" "{\"dueDate\":\"$UNI_PAST\"}"
expect_status 200 "a typed due date, in the past"
uni_issue "$UNI_ID" "{\"confirmDueDate\":\"$UNI_PAST\"}"
req POST "/api/invoices/$UNI_ID/sent" "$ACCT" '{}'
expect_status 200 "mark Delta's deposit sent"
req GET /api/invoices/overdue "$ACCT"
expect_jq "[.[] | select(.invoice.id == $UNI_ID)] | length == 1" "issued and sent, it is overdue"
# Reminder 1 went (seeded as the reminder run records it: the stand-in email service belongs to other suites).
uni_x "INSERT INTO invoice_reminders (invoice_id, step, days_overdue, state, how, idem_key) VALUES (?, 1, 1, 'sent', 'manual', ?)" "$UNI_ID" "crosscuts-reminder-$UNI_ID-1" >/dev/null
req GET "/api/invoices/$UNI_ID/reminders" "$ACCT"
expect_jq '.nextStep == 2' "after reminder 1 the next is reminder 2"
req POST "/api/invoices/$UNI_ID/unissue" "$ACCT" '{"reason":"Wrong amount"}'
expect_status 200 "un-issue Delta's deposit"
expect_jq ".invoice.dueDate == \"$UNI_PAST\" and .invoice.overdue == false" "the typed due date is kept; the draft is not overdue"
req GET /api/invoices/overdue "$ACCT"
expect_jq "[.[] | select(.invoice.id == $UNI_ID)] | length == 0" "off the overdue list"
req GET "/api/invoices/table?filter=overdue&q=$UNI_TAG" "$ACCT"
expect_jq "[.rows[] | select(.job.id == $UNI_JD)] | length == 0" "not in the overdue filter"
req GET "/api/invoices/$UNI_ID/reminders" "$ACCT"
expect_status 200 "its reminders"
expect_jq '.manualAllowed == false and .why == "notIssued"' "no reminder, by hand or automatic"
req POST /api/bank-payments/suggest "$ACCT" '{"amountCents":40000,"reference":""}'
expect_status 200 "payment suggestions"
expect_jq "[.suggestions[] | select(.invoiceId == $UNI_ID)] | length == 0" "never offered for a bank payment"
req POST "/api/invoices/$UNI_ID/sent" "$ACCT" '{}'
expect_status 409 "a draft can't be marked sent"
req POST "/api/invoices/$UNI_ID/email" "$ACCT" '{"to":"uni@example.test"}'
expect_status 409 "nor emailed"
req POST "/api/invoices/$UNI_ID/issue" "$ACCT" '{}'
expect_status 409 "issuing it again with the due date past asks first"
expect_jq '.needsConfirm == "dueDate"' "it asks to confirm the due date"
uni_issue "$UNI_ID" "{\"confirmDueDate\":\"$UNI_PAST\"}"
req POST "/api/invoices/$UNI_ID/sent" "$ACCT" '{}'
expect_status 200 "the corrected copy is marked sent"
req GET "/api/invoices/$UNI_ID" "$ACCT"
expect_jq ".invoice.dueDate == \"$UNI_PAST\" and .invoice.overdue == true" "issued again, overdue again"
req GET "/api/invoices/$UNI_ID/reminders" "$ACCT"
expect_status 200 "its reminders"
expect_jq '.nextStep == 1 and .manualAllowed == true and .draft.step == 1' "the reminders start again from the first (Todd 2026-12-21)"
expect_jq '[.steps[] | select(.step == 1)][0] | (.state == "cancelled" or .state == null)' "the earlier reminder 1 is kept, reopened"
req GET "/api/audit?action=invoice.unissue&entityId=$UNI_ID&limit=5" "$ADMIN"
expect_jq '.rows[0].before.reminders | length == 1 and .[0].step == 1 and .[0].state == "sent"' "the un-issue audit row lists the reminder that went"

echo "--- refused: paid, part paid, void, waived, recorded from MYOB ---"
req POST "/api/invoices/$UNI_IC/paid" "$ACCT" '{}'
expect_status 200 "Charlie's deposit is marked paid"
req POST "/api/invoices/$UNI_IC/unissue" "$ACCT" '{}'
expect_status 409 "a paid invoice can't be un-issued"
expect_jq '.error | contains("paid")' "it says it is paid"

uni_job "Echo" 500000; UNI_JE=$UNI_J; UNI_IE=$UNI_I
uni_issue "$UNI_IE"
req POST /api/bank-payments "$ACCT" "{\"paidDate\":\"$UNI_TODAY\",\"amountCents\":1000,\"reference\":\"Echo part $UNI_TAG\",\"note\":\"\"}"
expect_status 201 "a bank payment"
UNI_PAY=$(jqr '.id')
req POST "/api/bank-payments/$UNI_PAY/reconcile" "$ACCT" "{\"allocations\":[{\"invoiceId\":$UNI_IE,\"cents\":1000}]}"
expect_status 200 "part of Echo's deposit is paid from it"
req GET "/api/invoices/$UNI_IE" "$ACCT"
expect_jq '.invoice.status == "issued" and .invoice.paidCents == 1000 and .invoice.canUnissue == false' "part paid: not un-issuable"
req POST "/api/invoices/$UNI_IE/unissue" "$ACCT" '{}'
expect_status 409 "a part-paid invoice can't be un-issued"
expect_jq '.error | contains("bank payments")' "it says to undo the payment first"

uni_job "Foxtrot" 600000; UNI_JF=$UNI_J; UNI_IF=$UNI_I
uni_issue "$UNI_IF"
req POST "/api/invoices/$UNI_IF/void" "$ACCT" '{"reason":"Voided for the test"}'
expect_status 200 "void Foxtrot's deposit"
UNI_IF2=$(jqr '.replacement.id')
req POST "/api/invoices/$UNI_IF/unissue" "$ACCT" '{}'
expect_status 409 "a void invoice can't be un-issued"
uni_issue "$UNI_IF2"
req POST "/api/invoices/$UNI_IF2/unissue" "$ACCT" '{}'
expect_status 200 "a replacement for a void invoice can be un-issued"
expect_jq ".invoice.replacesId == $UNI_IF and .invoice.number != null" "it still replaces the void one, and keeps its number"

req POST "/api/invoices/$UNI_IF2/issue" "$ACCT" '{}'
expect_status 200 "issued again"
uni_job "Golf" 700000; UNI_JG=$UNI_J; UNI_IG=$UNI_I
req POST "/api/invoices/$UNI_IG/waive" "$ACCT" '{"reason":"Not needed"}'
expect_status 200 "waive Golf's deposit"
req POST "/api/invoices/$UNI_IG/unissue" "$ACCT" '{}'
expect_status 409 "a waived invoice can't be un-issued"

uni_job "Hotel" 800000; UNI_JH=$UNI_J
UNI_IH=$(myob_seed "$UNI_JH" 1 deposit sent "M-$UNI_TAG" "$UNI_TODAY" "$UNI_LATER" "" 80000) # as MYOB catch-up recorded it (page removed 0.2.66)
req GET "/api/invoices/$UNI_IH" "$ACCT"
expect_jq '.invoice.origin == "myob" and .invoice.status == "issued" and .invoice.canUnissue == false' "a deposit recorded from MYOB as sent"
req POST "/api/invoices/$UNI_IH/unissue" "$ACCT" '{}'
expect_status 409 "a MYOB-recorded invoice can't be un-issued"
expect_jq '.error | contains("Take back")' "it says to use Take back"
ok
