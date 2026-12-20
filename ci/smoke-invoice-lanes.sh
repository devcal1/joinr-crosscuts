# Invoice lanes, bank feeds and MYOB catch-up smoke (0.2.49, migration 086, docs/plans/invoice-lanes-plan.md and
# docs/plans/invoice-lanes-contracts.md). Sourced by ci/smoke.sh after the Joinr guard suite, so it shares that
# script's helpers (step, req, expect_status, expect_jq, expect_eq, jqr, create_user, login, own_password, new_jar,
# fail, ok), the cookie jars ($ADMIN $ACCT $DPM $SHOW), $WORK and $CONTAINER, and the business details m2-a set.
# No shebang and no `set`: the caller owns both. It does not assume a pristine database: every job and payment
# carries a run tag and only its own rows are checked. Made-up names only. It puts the default split back to the
# built-in one at the end.
#
# Covered: access; GET /lanes (states, lanes, totals, lost and archived jobs, ordering); raising a part (idempotent);
# No invoice needed and its undo; the MYOB catch-up (paid, sent, not sent, numbers, no CC- series, no PDF or email,
# no reminders, undo); canRemind (agrees with manualAllowed, invoices.edit only); bank payments (create, edit, remove, not a client payment, reconcile rules, part payments,
# paid dates, undo exactness, cent-exact sums, suggestions); the refusals while payments exist; balances in the
# table, the overdue list, the queue and the reminder; job merge; the client PO and the frozen quote description;
# the invoice's payment schedule; the accounts contact settings; the link fix and migration 086 (ci/invoice-lanes-check.js).

# ============================================================================
step "invoice lanes. lanes, raise, no invoice needed, catch-up, bank feeds, part payments, settings"
# ============================================================================

IVL_TAG=$(date +%s)
IVL_TODAY=$(TZ=Australia/Sydney date +%F)
IVL_P5=$(date -u -d "$IVL_TODAY -5 days" +%F)
IVL_P10=$(date -u -d "$IVL_TODAY -10 days" +%F)
IVL_P20=$(date -u -d "$IVL_TODAY -20 days" +%F)
IVL_P40=$(date -u -d "$IVL_TODAY -40 days" +%F)
IVL_P90=$(date -u -d "$IVL_TODAY -90 days" +%F)
IVL_F1=$(date -u -d "$IVL_TODAY +1 day" +%F)
IVL_BUILTIN='[{"label":"Deposit","pct":10,"ready":"won","next":"projects"},{"label":"Progress payment","pct":50,"ready":"ordering","next":"ready_to_cut"},{"label":"Final payment","pct":40,"ready":"complete","next":"invoiced"}]'
IVL_ONE='[{"label":"Everything","pct":100,"ready":"won","next":null}]'

ivl_x() { # SQL [args...] -> last inserted row id (a write)
  docker exec "$CONTAINER" node -e '
const D = require("better-sqlite3");
const d = new D("/data/db/photos.db");
d.pragma("busy_timeout = 5000");
const [sql, ...args] = process.argv.slice(1);
const info = d.prepare(sql).run(...args);
console.log(String(info.lastInsertRowid));
d.close();' "$@" | tr -d '\r'
}
ivl_q() { # SQL [args...] -> rows as JSON
  docker exec "$CONTAINER" node -e '
const D = require("better-sqlite3");
const d = new D("/data/db/photos.db", { readonly: true });
const [sql, ...args] = process.argv.slice(1);
process.stdout.write(JSON.stringify(d.prepare(sql).all(...args)));' "$@" | tr -d '\r'
}
ivl_v() { ivl_q "$@" | jq -r '.[0].v // "null"'; }

# ivl_job NAME VALUE_CENTS|"" STAGE -> IVL_J
ivl_job() {
  local body
  if [ -n "$2" ]; then
    body=$(jq -nc --arg n "$1 $IVL_TAG" --argjson v "$2" --arg s "$3" --arg c "Ivl Client $IVL_TAG" '{name:$n,valueCents:$v,stage:$s,clientName:$c}')
  else
    body=$(jq -nc --arg n "$1 $IVL_TAG" --arg s "$3" --arg c "Ivl Client $IVL_TAG" '{name:$n,stage:$s,clientName:$c}')
  fi
  req POST /api/job-records "$ADMIN" "$body"
  expect_status 201 "create job $1"
  IVL_J=$(jqr '.id')
}
# ivl_invoice JOB KIND -> IVL_I (the live invoice of that kind, or empty)
ivl_invoice() {
  req GET "/api/invoices/job/$1" "$ADMIN"
  expect_status 200 "invoices of job $1"
  IVL_I=$(jqr "[.[] | select(.kind == \"$2\" and .status != \"void\")] | .[0].id // \"\"")
}
# ivl_issue INVOICE -> IVL_NUM (issued by accounts)
ivl_issue() {
  req POST "/api/invoices/$1/issue" "$ACCT" '{}'
  expect_status 200 "issue invoice $1"
  IVL_NUM=$(jqr '.number')
}
# ivl_entry JOB -> IVL_E (the job's lanes entry, compact JSON); ivl_ok FILTER MESSAGE checks it
ivl_entry() {
  req GET /api/invoices/lanes "$ACCT"
  expect_status 200 "GET /api/invoices/lanes"
  IVL_E=$(printf '%s' "$BODY" | jq -c ".jobs[] | select(.job.id == $1)")
}
ivl_ok() {
  printf '%s' "$IVL_E" | jq -e "$1" >/dev/null || fail "$2: jq '$1' is not true for: ${IVL_E:0:700}"
  ok
}
# ivl_pay DATE CENTS REFERENCE -> IVL_PAY (a new open payment)
ivl_pay() {
  req POST /api/bank-payments "$ACCT" "$(jq -nc --arg d "$1" --argjson c "$2" --arg r "$3" '{paidDate:$d,amountCents:$c,reference:$r,note:""}')"
  expect_status 201 "create payment $3"
  IVL_PAY=$(jqr '.id')
}
# ivl_snap INVOICE -> the invoice as one JSON line with updatedAt blanked
ivl_snap() {
  req GET "/api/invoices/$1" "$ADMIN"
  printf '%s' "$BODY" | jq -cS '.invoice | .updatedAt = null'
}

req PUT /api/invoices/split-default "$ACCT" "{\"parts\":$IVL_BUILTIN}"
expect_status 200 "the default split is the built-in one"

echo "--- a view-only accounts user, and access ---"
create_user ivlview "IVL View" "Tmp-Ivl-Passw0rd-1" accounts
IVL_VIEW_ID=$CREATED_ID
req PUT "/api/users/$IVL_VIEW_ID/overrides/invoices.edit" "$ADMIN" '{"effect":"revoke"}'
expect_status 200 "revoke invoices.edit from ivlview"
IVLV="$WORK/jar-ivlview"
new_jar "$IVLV"
login "$IVLV" ivlview "Tmp-Ivl-Passw0rd-1"
expect_status 200 "login ivlview"
own_password "$IVLV" "Tmp-Ivl-Passw0rd-1" "Ivl-Passw0rd-1"
for path in /api/invoices/lanes /api/invoices/catch-up /api/bank-payments; do
  req GET "$path" ""
  expect_status 401 "logged out GET $path"
  req GET "$path" "$DPM"
  expect_status 403 "no accounts.view: GET $path"
  req GET "$path" "$IVLV"
  expect_status 200 "accounts.view alone reads $path"
  req GET "$path" "$ACCT"
  expect_status 200 "accounts reads $path"
done
for path in /invoicecatchup.html; do
  req GET "$path" "$ACCT"
  expect_status 200 "accounts opens $path"
  req GET "$path" "$IVLV"
  expect_status 403 "accounts.view alone can't open $path"
done
req GET /invoices.html "$IVLV"
expect_status 200 "accounts.view alone opens /invoices.html"
# 0.2.60: Settings on the Invoices page only ever held the default split, so it says so.
case $BODY in *'id="settingsBtn"'*'>Default split</button>'*) ok ;; *) fail "the Invoices page has no Default split button" ;; esac
# 0.2.61: three views under one row of tabs; the third is /accounts.html, and the intro is gone.
case $BODY in *'id="viewLanes"'*'id="viewAll"'*'href="/accounts.html">Payments and overdue'*) ok ;; *) fail "the Invoices page has no row of three views" ;; esac
case $BODY in *iv-intro*) fail "the Invoices page still has its intro" ;; *) ok ;; esac
req GET /invoices.js "$IVLV"
case $BODY in *"function waitsOnValue"*) ok ;; *) fail "a job waiting on a value is not one line" ;; esac
req POST /api/bank-payments "$IVLV" "{\"paidDate\":\"$IVL_P5\",\"amountCents\":100,\"reference\":\"x\"}"
expect_status 403 "accounts.view alone can't type a payment"
req POST /api/bank-payments "$DPM" "{\"paidDate\":\"$IVL_P5\",\"amountCents\":100,\"reference\":\"x\"}"
expect_status 403 "dpm can't type a payment"
req POST /api/invoices/raise "$IVLV" '{"jobId":1,"partNo":1}'
expect_status 403 "accounts.view alone can't raise a part"
req POST /api/invoices/catch-up "$IVLV" '{"jobId":1,"partNo":1,"as":"not_sent"}'
expect_status 403 "accounts.view alone can't record a catch-up"
req POST /api/invoices/job/1/no-invoice "$IVLV" '{}'
expect_status 403 "accounts.view alone can't mark No invoice needed"
req PUT /api/settings "$ACCT" '{"business":{"payId":"x"}}'
expect_status 403 "accounts can't change the settings (users.admin)"

echo "--- the lanes: states, lanes, totals ---"
ivl_job "IVL Alpha" 1000000 won
IVL_JA=$IVL_J
ivl_entry "$IVL_JA"
ivl_ok '.lane == "to_send" and .job.stage == "won" and .job.valueCents == 1000000 and .job.noInvoice == false and (.job.jobNumber | type) == "string" and .job.clientName != null and .extras == []' "Alpha sits in To send"
ivl_ok '[.parts[].state] == ["ready","later","later"] and [.parts[].cents] == [100000,500000,400000] and .parts[0].invoiceId != null and .parts[0].number == null and .parts[0].paidCents == 0' "Alpha: deposit ready, the rest later"
ivl_ok '.parts[0].label == "Deposit" and .parts[0].pct == 10 and .parts[0].readyStage == "won" and .parts[0].next == "projects"' "a part carries its label, % and stages"

ivl_job "IVL Bravo" "" won
IVL_JB=$IVL_J
ivl_entry "$IVL_JB"
ivl_ok '.lane == "not_raised" and .parts[0].state == "needs_value" and .parts[0].cents == null and .parts[0].invoiceId != null' "Bravo has no value: a Needs value card in Not raised"

ivl_job "IVL Charlie" 1000003 quoted
IVL_JC=$IVL_J
ivl_x "UPDATE jobs SET stage = 'complete' WHERE id = ?" "$IVL_JC" >/dev/null
ivl_entry "$IVL_JC"
ivl_ok '.lane == "not_raised" and [.parts[].state] == ["not_raised","not_raised","not_raised"] and [.parts[].invoiceId] == [null,null,null]' "Charlie (complete, never invoiced): every part Not raised"
ivl_ok '([.parts[].cents] == [100000,500002,400001]) and ([.parts[].cents] | add) == .job.valueCents' "Charlie's parts add up to the value to the cent"

ivl_job "IVL Delta" "" quoted
IVL_JD=$IVL_J
ivl_x "UPDATE jobs SET stage = 'complete' WHERE id = ?" "$IVL_JD" >/dev/null
ivl_entry "$IVL_JD"
ivl_ok '.lane == "not_raised" and [.parts[].state] == ["needs_value","needs_value","needs_value"]' "Delta (complete, no value): Needs value"

ivl_job "IVL Echo" 100000 quoted
IVL_JE=$IVL_J
ivl_x "UPDATE jobs SET stage = 'lost' WHERE id = ?" "$IVL_JE" >/dev/null
ivl_job "IVL Golf" 100000 quoted
IVL_JG=$IVL_J
ivl_x "UPDATE jobs SET stage = 'complete', archived = 1 WHERE id = ?" "$IVL_JG" >/dev/null
req GET /api/invoices/lanes "$ACCT"
expect_jq "([.jobs[] | select(.job.id == $IVL_JE or .job.id == $IVL_JG)] | length) == 0" "lost and archived jobs with nothing owed stay out"

ivl_job "IVL Foxtrot" 800000 quoted
IVL_JF=$IVL_J
ivl_entry "$IVL_JF"
ivl_ok '.lane == "none" and ([.parts[].state] | all(. == "later"))' "a Quoted job has nothing yet: lane none"

# A sent invoice on a job that is then lost: it stays while it is owed.
ivl_job "IVL Hotel" 500000 won
IVL_JH=$IVL_J
ivl_invoice "$IVL_JH" deposit
IVL_IH=$IVL_I
ivl_issue "$IVL_IH"
ivl_entry "$IVL_JH"
ivl_ok '.lane == "to_send" and .parts[0].state == "ready" and .parts[0].number != null' "issued but not sent is still To send"
req POST "/api/invoices/$IVL_IH/sent" "$ACCT" '{}'
expect_status 200 "mark Hotel's deposit sent"
ivl_x "UPDATE jobs SET stage = 'lost' WHERE id = ?" "$IVL_JH" >/dev/null
ivl_entry "$IVL_JH"
ivl_ok '.lane == "sent" and .parts[0].state == "sent" and .parts[0].balanceCents == 50000 and .parts[0].sentDate != null and .parts[0].dueDate != null' "a lost job that still owes money stays, as Sent"

# Overdue, and the most urgent part decides.
ivl_job "IVL India" 400000 won
IVL_JI=$IVL_J
ivl_invoice "$IVL_JI" deposit
IVL_II=$IVL_I
ivl_issue "$IVL_II"
req POST "/api/invoices/$IVL_II/sent" "$ACCT" '{}'
expect_status 200 "mark India's deposit sent"
ivl_x "UPDATE invoices SET due_date = ? WHERE id = ?" "$IVL_P10" "$IVL_II" >/dev/null
req POST "/api/job-records/$IVL_JI/stage" "$ADMIN" '{"stage":"ordering","from":"projects"}'
expect_status 200 "move India to Ordering (the progress part falls due)"
ivl_entry "$IVL_JI"
ivl_ok '.lane == "overdue" and .parts[0].state == "overdue" and .parts[0].balanceCents == 40000 and .parts[1].state == "ready" and .laneCents == 40000' "India: overdue beats To send, laneCents is the overdue balance"
req GET /api/invoices/lanes "$ACCT"
expect_jq "([.jobs[].job.id] | index($IVL_JI)) < ([.jobs[].job.id] | index($IVL_JA))" "overdue jobs are listed before To send jobs"
expect_jq '.lanes == ["not_raised","to_send","sent","overdue","none","paid"]' "the lane names"
for lane in not_raised to_send sent overdue none paid; do
  expect_jq ".totals.$lane.count == ([.jobs[] | select(.lane == \"$lane\")] | length)" "the $lane total counts its jobs"
done
expect_jq '([.jobs[] | select(.lane == "to_send") | .laneCents] | add) == .totals.to_send.cents' "the To send total is the sum of its jobs"

# A one-part split paid by hand is the paid lane.
ivl_job "IVL Juliet" 200000 quoted
IVL_JJ=$IVL_J
req PUT "/api/invoices/split/$IVL_JJ" "$ACCT" "{\"parts\":$IVL_ONE}"
expect_status 200 "Juliet gets a one-part split"
req POST "/api/job-records/$IVL_JJ/stage" "$ADMIN" '{"stage":"won","from":"quoted"}'
expect_status 200 "Juliet is Won"
ivl_invoice "$IVL_JJ" final
IVL_IJ=$IVL_I
ivl_issue "$IVL_IJ"
req POST "/api/invoices/$IVL_IJ/paid" "$ACCT" '{}'
expect_status 200 "mark Juliet paid by hand (still works)"
ivl_entry "$IVL_JJ"
ivl_ok '.lane == "paid" and .parts[0].state == "paid" and .parts[0].paidCents == 200000 and .parts[0].balanceCents == 0 and .parts[0].paidDate != null' "a fully paid job is in Paid"
req POST "/api/invoices/$IVL_IJ/unpaid" "$ACCT" '{}'
expect_status 200 "mark unpaid by hand (still works without bank payments)"

# An extra that is waiting for the job to complete is not a card yet.
req POST /api/invoices "$ACCT" "{\"jobId\":$IVL_JA,\"kind\":\"extra\",\"description\":\"Extra shelf\",\"amountCents\":5000}"
expect_status 201 "an extra on Alpha"
ivl_entry "$IVL_JA"
ivl_ok '(.extras | length) == 1 and .extras[0].state == "later" and .extras[0].cents == 5000 and .extras[0].description == "Extra shelf"' "Alpha's extra is listed, waiting"

echo "--- the queue still works ---"
req GET /api/invoices/queue "$ACCT"
expect_status 200 "GET /api/invoices/queue"
expect_jq '(.held | type) == "array" and (.coming | type) == "array" and (.awaiting | type) == "array"' "the queue keeps its shape"

echo "--- raising a never-raised part ---"
req POST /api/invoices/raise "$ACCT" "{\"jobId\":$IVL_JC,\"partNo\":1}"
expect_status 201 "raise Charlie's part 1"
IVL_C1=$(jqr '.invoice.id')
expect_jq '.raised == true and .invoice.status == "due" and .invoice.kind == "deposit" and .invoice.partNo == 1' "raised as a due deposit"
req POST /api/invoices/raise "$ACCT" "{\"jobId\":$IVL_JC,\"partNo\":1}"
expect_status 200 "raise it again"
expect_jq ".raised == false and .invoice.id == $IVL_C1" "raising again changes nothing"
expect_eq "$(ivl_v "SELECT COUNT(*) AS v FROM invoices WHERE job_id = ? AND status <> 'void'" "$IVL_JC")" "1" "Charlie has one invoice"
ivl_entry "$IVL_JC"
ivl_ok '.parts[0].state == "ready" and .parts[0].invoiceId != null and .parts[1].state == "not_raised"' "the card follows"
req POST /api/invoices/raise "$ACCT" "{\"jobId\":$IVL_JD,\"partNo\":1}"
expect_status 201 "raise Delta's part 1 (no value)"
expect_jq '.invoice.status == "pending"' "waits for a value"
req POST /api/invoices/raise "$ACCT" "{\"jobId\":$IVL_JF,\"partNo\":3}"
expect_status 201 "raise a part that is not ready yet"
req POST /api/invoices/raise "$ACCT" "{\"jobId\":$IVL_JC,\"partNo\":4}"
expect_status 400 "no such part"
req POST /api/invoices/raise "$ACCT" "{\"jobId\":999999,\"partNo\":1}"
expect_status 404 "no such job"
req POST /api/invoices/raise "$ACCT" "{\"jobId\":$IVL_JE,\"partNo\":1}"
expect_status 409 "a lost job raises nothing"

echo "--- No invoice needed, and its undo ---"
ivl_job "IVL Kilo" 600000 won
IVL_JK=$IVL_J
ivl_invoice "$IVL_JK" deposit
IVL_IK=$(printf '%s' "$IVL_I")
req POST "/api/invoices/job/$IVL_JK/no-invoice" "$IVLV" '{}'
expect_status 403 "view-only can't"
req POST "/api/invoices/job/$IVL_JK/no-invoice" "$ACCT" '{}'
expect_status 200 "mark Kilo No invoice needed"
ivl_entry "$IVL_JK"
ivl_ok '.job.noInvoice == true and .lane == "none" and ([.parts[].state] | all(. == "waived"))' "every part is waived"
req GET "/api/invoices/job/$IVL_JK" "$ADMIN"
expect_jq '(length == 1) and .[0].status == "waived"' "the due deposit was waived"
req PATCH "/api/job-records/$IVL_JK" "$ADMIN" '{"stage":"ordering"}'
expect_status 200 "move Kilo on to Ordering"
req GET "/api/invoices/job/$IVL_JK" "$ADMIN"
expect_jq 'length == 1' "nothing more is raised for it"
req POST /api/invoices/raise "$ACCT" "{\"jobId\":$IVL_JK,\"partNo\":2}"
expect_status 409 "no raising on such a job"
req POST /api/invoices/catch-up "$ACCT" "{\"jobId\":$IVL_JK,\"partNo\":2,\"as\":\"not_sent\"}"
expect_status 409 "no catch-up on such a job"
req POST /api/invoices "$ACCT" "{\"jobId\":$IVL_JK,\"kind\":\"final\"}"
expect_status 409 "no hand-made invoice on such a job"
req POST "/api/invoices/job/$IVL_JK/no-invoice" "$ACCT" '{}'
expect_status 200 "marking it again is fine"
req POST "/api/invoices/job/$IVL_JK/no-invoice/undo" "$ACCT" '{}'
expect_status 200 "undo No invoice needed"
req GET "/api/invoices/job/$IVL_JK" "$ADMIN"
expect_jq '[.[] | select(.kind == "deposit")][0].status == "due" and ([.[] | select(.kind == "deposit")][0].waiveReason == null) and ([.[] | select(.kind == "progress" and .status == "due")] | length) == 1' "the deposit is due again, and the progress part Kilo had reached is raised"
ivl_entry "$IVL_JK"
ivl_ok '.job.noInvoice == false' "the flag is cleared"
# A part that was pending (no value) is pending again; a value set in between makes it due on the undo.
req POST "/api/invoices/job/$IVL_JB/no-invoice" "$ACCT" '{}'
expect_status 200 "mark Bravo (no value) No invoice needed"
req GET "/api/invoices/job/$IVL_JB" "$ADMIN"
expect_jq '.[0].status == "waived"' "Bravo's pending deposit is waived"
req PATCH "/api/job-records/$IVL_JB" "$ADMIN" '{"valueCents":300000}'
expect_status 200 "Bravo gets a value while marked"
req GET "/api/invoices/job/$IVL_JB" "$ADMIN"
expect_jq '.[0].status == "waived"' "a waived deposit stays waived when the value arrives"
req POST "/api/invoices/job/$IVL_JB/no-invoice/undo" "$ACCT" '{}'
expect_status 200 "undo for Bravo"
req GET "/api/invoices/job/$IVL_JB" "$ADMIN"
expect_jq '.[0].status == "due" and .[0].totalCents == 30000' "restored, and due now it has a value"
# Anything issued blocks it.
req POST "/api/invoices/job/$IVL_JH/no-invoice" "$ACCT" '{}'
expect_status 409 "a job with an issued invoice can't be marked"
expect_jq '(.error | test("issued"))' "the refusal says why"
req POST "/api/invoices/job/999999/no-invoice" "$ACCT" '{}'
expect_status 404 "no such job"

echo "--- MYOB catch-up ---"
req GET /api/settings "$ADMIN"
IVL_NEXT_BEFORE=$(jqr '.invoice.nextNumber')
req GET /api/invoices/catch-up "$ACCT"
expect_status 200 "GET /api/invoices/catch-up"
expect_jq "[.parts[] | select(.job.id == $IVL_JC)] | length == 3 and (map(.partNo) == [1,2,3]) and .[0].state == \"ready\" and .[0].invoiceId == $IVL_C1 and .[1].state == \"not_raised\" and .[1].suggestedCents == 500002 and .[1].invoiceId == null" "Charlie's raised but unissued deposit and two never-raised parts are listed"
expect_jq "[.parts[] | select(.job.id == $IVL_JD)] | length == 3 and all(.state == \"needs_value\") and .[0].suggestedCents == null" "Delta's parts wait for a value and are listed"
expect_jq "[.parts[] | select(.job.id == $IVL_JE or .job.id == $IVL_JG)] | length == 0" "lost and archived jobs are not listed"
expect_jq "[.parts[] | select(.job.id == $IVL_JF)] | map([.partNo, .state]) == [[3,\"ready\"]]" "Foxtrot (not ready) is listed only for the part raised by hand"
expect_jq "[.parts[] | select(.job.id == $IVL_JK)] | map([.partNo, .state]) == [[1,\"ready\"],[2,\"ready\"]]" "Kilo, back from No invoice needed, is listed for its two due parts"
req POST /api/invoices/catch-up "$ACCT" '{"jobId":1,"partNo":1,"as":"maybe"}'
expect_status 400 "as must be paid, sent or not_sent"
req POST /api/invoices/catch-up "$ACCT" "{\"jobId\":$IVL_JC,\"partNo\":1,\"as\":\"paid\",\"issueDate\":\"$IVL_P40\",\"paidDate\":\"$IVL_F1\",\"amountCents\":100000}"
expect_status 400 "a paid date in the future is refused"
req POST /api/invoices/catch-up "$ACCT" "{\"jobId\":$IVL_JC,\"partNo\":2,\"as\":\"sent\",\"issueDate\":\"$IVL_P20\",\"dueDate\":\"$IVL_P10\",\"amountCents\":500002}"
expect_status 400 "a sent invoice needs its number"
req POST /api/invoices/catch-up "$ACCT" "{\"jobId\":$IVL_JC,\"partNo\":2,\"as\":\"sent\",\"number\":\"MY-$IVL_TAG-2\",\"issueDate\":\"$IVL_P10\",\"dueDate\":\"$IVL_P20\",\"amountCents\":500002}"
expect_status 400 "the due date can't be before the issue date"
req POST /api/invoices/catch-up "$ACCT" "{\"jobId\":$IVL_JC,\"partNo\":2,\"as\":\"sent\",\"number\":\"MY-$IVL_TAG-2\",\"issueDate\":\"$IVL_P20\",\"dueDate\":\"$IVL_P10\",\"amountCents\":0}"
expect_status 400 "the amount must be more than zero"
# Part 1: Charlie's raised (due) deposit becomes paid, keeping its row.
req POST /api/invoices/catch-up "$ACCT" "{\"jobId\":$IVL_JC,\"partNo\":1,\"as\":\"paid\",\"number\":\"MY-$IVL_TAG-1\",\"issueDate\":\"$IVL_P40\",\"paidDate\":\"$IVL_P20\",\"amountCents\":100000}"
expect_status 201 "record Charlie's deposit as already paid"
expect_jq ".invoice.id == $IVL_C1 and .invoice.origin == \"myob\" and .invoice.status == \"paid\" and .invoice.number == \"MY-$IVL_TAG-1\" and .invoice.paidDate == \"$IVL_P20\" and .invoice.issueDate == \"$IVL_P40\" and .invoice.totalCents == 100000 and .invoice.paidCents == 100000 and .invoice.balanceCents == 0" "paid, number as typed, MYOB origin, the raised row converted"
# Part 2: sent and unpaid, overdue.
req POST /api/invoices/catch-up "$ACCT" "{\"jobId\":$IVL_JC,\"partNo\":2,\"as\":\"sent\",\"number\":\"MY-$IVL_TAG-2\",\"issueDate\":\"$IVL_P40\",\"dueDate\":\"$IVL_P10\",\"amountCents\":500002}"
expect_status 201 "record Charlie's progress as sent"
IVL_C2=$(jqr '.invoice.id')
expect_jq '.invoice.status == "issued" and .invoice.origin == "myob" and .invoice.kind == "progress" and .invoice.partNo == 2 and .invoice.sentDate != null and .invoice.balanceCents == 500002 and .invoice.overdue == true' "issued, sent, overdue, MYOB"
req POST /api/invoices/catch-up "$ACCT" "{\"jobId\":$IVL_JD,\"partNo\":2,\"as\":\"sent\",\"number\":\"my-$IVL_TAG-2\",\"issueDate\":\"$IVL_P40\",\"dueDate\":\"$IVL_P10\",\"amountCents\":1000}"
expect_status 409 "the same number again (any case) is a clash"
expect_jq '(.error | test("already used"))' "the clash message is plain"
# Part 3: not sent yet is raised, nothing more.
req POST /api/invoices/catch-up "$ACCT" "{\"jobId\":$IVL_JC,\"partNo\":3,\"as\":\"not_sent\"}"
expect_status 201 "record Charlie's final as not sent yet"
expect_jq '.raised == true and .invoice.status == "due" and .invoice.origin == "crosscuts"' "raised as a normal due invoice"
req POST /api/invoices/catch-up "$ACCT" "{\"jobId\":$IVL_JC,\"partNo\":1,\"as\":\"not_sent\"}"
expect_status 409 "a part that already has an invoice is refused"
ivl_entry "$IVL_JC"
ivl_ok '[.parts[].state] == ["paid","overdue","ready"] and .lane == "overdue" and .job.stage == "complete"' "Charlie's card: paid, overdue, ready, the job's stage untouched"
req GET /api/settings "$ADMIN"
expect_eq "$(jqr '.invoice.nextNumber')" "$IVL_NEXT_BEFORE" "the CC- series did not move"
expect_eq "$(ivl_v "SELECT COUNT(*) AS v FROM invoice_emails WHERE invoice_id IN (?, ?)" "$IVL_C1" "$IVL_C2")" "0" "nothing was emailed"
req GET "/api/invoices/$IVL_C2/pdf" "$ACCT"
expect_status 409 "a MYOB invoice has no PDF here"
req POST "/api/invoices/$IVL_C2/email" "$ACCT" '{"to":"client@example.test"}'
expect_status 409 "a MYOB invoice can't be emailed"
req GET "/api/invoices/$IVL_C2/email" "$ACCT"
expect_jq '.sendable == false' "and the Send button is not offered"
req POST "/api/invoices/$IVL_C2/reminders" "$ACCT" '{"to":"client@example.test","subject":"s","body":"b"}'
expect_status 409 "no reminder for a MYOB invoice"
expect_eq "$(ivl_v "SELECT COUNT(*) AS v FROM invoice_reminders WHERE invoice_id = ?" "$IVL_C2")" "0" "no reminder was queued"
req GET "/api/invoices/$IVL_C2/reminders" "$ACCT"
expect_jq '.eligible == false' "never eligible for the automatic reminders"

echo "--- Remind: canRemind on the lanes (0.2.55) ---"
# ivl_remind INVOICE true|false MESSAGE: the flag on the lanes, and manualAllowed on the invoice's own reminders, agree
ivl_remind() {
  req GET /api/invoices/lanes "$ACCT"
  expect_status 200 "GET /api/invoices/lanes"
  expect_jq "[.jobs[] | (.parts + .extras)[] | select(.invoiceId == $1)][0] | .state == \"overdue\" and .canRemind == $2" "$3"
  req GET "/api/invoices/$1/reminders" "$ACCT"
  expect_jq ".manualAllowed == $2 and (.manualReason == null) == $2" "$3: the reminders endpoint agrees"
}
ivl_remind "$IVL_II" true "India's sent, overdue deposit can be reminded"
ivl_remind "$IVL_C2" false "a MYOB invoice can't"
IVL_BOUNCE=$(ivl_x "INSERT INTO invoice_emails (invoice_id, to_addrs, subject, body, sent_at, status) VALUES (?, 'bounce@example.test', 's', 'b', '2026-01-01T00:00:00.000Z', 'bounced')" "$IVL_II")
ivl_remind "$IVL_II" false "nor one whose last email bounced"
expect_jq '.manualWhy == "bounced" and (.manualReason | test("bounced"))' "and the reason is a sentence"
ivl_x "DELETE FROM invoice_emails WHERE id = ?" "$IVL_BOUNCE" >/dev/null
ivl_x "UPDATE invoices SET reminders_paused = 1 WHERE id = ?" "$IVL_II" >/dev/null
ivl_remind "$IVL_II" true "a pause stops only the automatic reminders"
ivl_x "UPDATE invoices SET reminders_paused = 0 WHERE id = ?" "$IVL_II" >/dev/null
req GET /api/invoices/lanes "$ACCT"
expect_jq '[.jobs[] | (.parts + .extras)[] | has("canRemind") == (.state == "overdue")] | all' "every overdue part carries the flag and no other part does"
req GET /api/invoices/lanes "$IVLV"
expect_status 200 "a view-only user still reads the lanes"
expect_jq '([.jobs[] | (.parts + .extras)[] | select(.state == "overdue")] | length) >= 2 and ([.jobs[] | (.parts + .extras)[] | has("canRemind")] | any | not)' "without invoices.edit the flag is absent"
req GET /api/invoices/overdue "$IVLV"
expect_jq 'length >= 2 and ([.[] | has("canRemind")] | any | not)' "nor on the overdue report"
req GET /api/invoices/lanes "$ACCT"
IVL_CANR=$(printf '%s' "$BODY" | jq -c '[.jobs[] | (.parts + .extras)[] | select(.state == "overdue" and .canRemind) | .invoiceId] | sort')
req GET /api/invoices/overdue "$ACCT"
expect_jq "([.[] | select(.canRemind and .invoice.sentDate != null) | .invoice.id] | sort) == $IVL_CANR" "the overdue report allows Remind on the same invoices as the lanes"

req POST /api/invoices/catch-up "$ACCT" "{\"jobId\":$IVL_JD,\"partNo\":1,\"as\":\"paid\",\"issueDate\":\"$IVL_P40\",\"paidDate\":\"$IVL_P20\",\"amountCents\":50000}"
expect_status 201 "a paid record needs no number (and Delta's pending row is converted)"
expect_jq '.invoice.number == null and .invoice.status == "paid"' "no number is stored as none"
# Undo a wrong entry.
req POST "/api/invoices/$IVL_C2/undo-catch-up" "$IVLV" '{}'
expect_status 403 "view-only can't undo"
req POST "/api/invoices/$IVL_IH/undo-catch-up" "$ACCT" '{}'
expect_status 409 "only a MYOB entry can be undone this way"
req POST "/api/invoices/$IVL_C2/undo-catch-up" "$ACCT" '{}'
expect_status 200 "undo Charlie's wrong progress entry"
req GET "/api/invoices/$IVL_C2" "$ACCT"
expect_status 404 "the entry is gone"
ivl_entry "$IVL_JC"
ivl_ok '.parts[1].state == "not_raised"' "the part is not raised again"
req POST /api/invoices/catch-up "$ACCT" "{\"jobId\":$IVL_JC,\"partNo\":2,\"as\":\"sent\",\"number\":\"MY-$IVL_TAG-2\",\"issueDate\":\"$IVL_P40\",\"dueDate\":\"$IVL_P10\",\"amountCents\":500002}"
expect_status 201 "the number can be typed again after the undo"
IVL_C2=$(jqr '.invoice.id')

echo "--- bank payments: typing, editing, not a client ---"
req POST /api/bank-payments "$ACCT" "{\"paidDate\":\"$IVL_F1\",\"amountCents\":100,\"reference\":\"x\"}"
expect_status 400 "a future payment date is refused"
req POST /api/bank-payments "$ACCT" "{\"paidDate\":\"$IVL_P5\",\"amountCents\":0,\"reference\":\"x\"}"
expect_status 400 "zero cents"
req POST /api/bank-payments "$ACCT" "{\"paidDate\":\"$IVL_P5\",\"amountCents\":12.5,\"reference\":\"x\"}"
expect_status 400 "half a cent"
req POST /api/bank-payments "$ACCT" "{\"paidDate\":\"2026-02-31\",\"amountCents\":100,\"reference\":\"x\"}"
expect_status 400 "not a real date"
ivl_pay "$IVL_P5" 12345 "Tester deposit $IVL_TAG"
IVL_PA=$IVL_PAY
expect_jq ".id == $IVL_PA and .state == \"open\" and .allocatedCents == 0 and .unallocatedCents == 12345 and .allocations == [] and .reference == \"Tester deposit $IVL_TAG\"" "the payment is open"
req POST /api/bank-payments "$ACCT" "{\"paidDate\":\"$IVL_P5\",\"amountCents\":12345,\"reference\":\"  TESTER  deposit $IVL_TAG \"}"
expect_status 409 "the same date, amount and reference (case and spaces aside) asks first"
expect_jq ".needsConfirm == \"duplicate\" and .payment.id == $IVL_PA and (.error | contains(\"Add it anyway?\"))" "naming the payment that is there"
req POST /api/bank-payments "$ACCT" "{\"paidDate\":\"$IVL_P5\",\"amountCents\":12345,\"reference\":\"Tester deposit $IVL_TAG\",\"confirmDuplicate\":true}"
expect_status 201 "and is added once confirmed"
IVL_PDUP=$(jqr '.id')
req DELETE "/api/bank-payments/$IVL_PDUP" "$ACCT"
expect_status 200 "remove the second one"
req PATCH "/api/bank-payments/$IVL_PA" "$ACCT" '{"amountCents":12346,"note":"fixed"}'
expect_status 200 "edit while unallocated"
expect_jq '.amountCents == 12346 and .note == "fixed"' "edited"
req PATCH "/api/bank-payments/$IVL_PA" "$ACCT" "{\"paidDate\":\"$IVL_F1\"}"
expect_status 400 "the edit can't move it into the future"
req PATCH "/api/bank-payments/$IVL_PA" "$IVLV" '{"note":"nope"}'
expect_status 403 "view-only can't edit"
req POST "/api/bank-payments/$IVL_PA/not-client" "$ACCT" '{"notClient":true}'
expect_status 200 "mark not a client payment"
expect_jq '.state == "not_client"' "set aside"
req GET "/api/bank-payments?state=open" "$ACCT"
expect_jq "([.payments[] | select(.id == $IVL_PA)] | length) == 0 and (.counts | has(\"open\") and has(\"matched\") and has(\"notClient\"))" "no longer in To match"
req GET "/api/bank-payments?state=not_client" "$ACCT"
expect_jq "([.payments[] | select(.id == $IVL_PA)] | length) == 1" "listed under Not a client payment"
req POST "/api/bank-payments/$IVL_PA/reconcile" "$ACCT" '{"allocations":[{"invoiceId":1,"cents":12346}]}'
expect_status 409 "a set-aside payment can't be matched"
req POST "/api/bank-payments/$IVL_PA/not-client" "$ACCT" '{"notClient":false}'
expect_status 200 "put it back"
expect_jq '.state == "open"' "open again"
req POST "/api/bank-payments/$IVL_PA/not-client" "$ACCT" '{}'
expect_status 400 "notClient must be true or false"
req GET "/api/bank-payments?state=weird" "$ACCT"
expect_status 400 "an unknown state"
req DELETE "/api/bank-payments/$IVL_PA" "$ACCT"
expect_status 200 "remove an unallocated payment"
req GET "/api/bank-payments" "$ACCT"
expect_jq "([.payments[] | select(.id == $IVL_PA)] | length) == 0" "a removed payment is out of every list"
req PATCH "/api/bank-payments/$IVL_PA" "$ACCT" '{"note":"again"}'
expect_status 404 "and can't be edited"
ivl_pay "$IVL_P5" 12346 "Tester deposit $IVL_TAG" # the same as the removed one: no question asked
req DELETE "/api/bank-payments/$IVL_PAY" "$ACCT"
expect_status 200 "remove that too"
expect_eq "$(ivl_v "SELECT COUNT(*) AS v FROM bank_payments WHERE id = ? AND removed_at IS NOT NULL" "$IVL_PA")" "1" "the row is kept (soft remove)"

echo "--- reconcile: the rules ---"
ivl_job "IVL Lima" 1000000 won
IVL_JL=$IVL_J
ivl_invoice "$IVL_JL" deposit
IVL_IL=$IVL_I
ivl_job "IVL Mike" 600000 won
IVL_JM=$IVL_J
ivl_invoice "$IVL_JM" deposit
IVL_IM=$IVL_I
ivl_issue "$IVL_IL"
IVL_NL=$IVL_NUM
ivl_issue "$IVL_IM"
IVL_NM=$IVL_NUM
ivl_pay "$IVL_P10" 100000 "ref $IVL_TAG"
IVL_P1=$IVL_PAY
req POST "/api/bank-payments/$IVL_P1/reconcile" "$IVLV" "{\"allocations\":[{\"invoiceId\":$IVL_IL,\"cents\":100000}]}"
expect_status 403 "view-only can't reconcile"
req POST "/api/bank-payments/$IVL_P1/reconcile" "$ACCT" '{"allocations":[]}'
expect_status 400 "no allocations"
req POST "/api/bank-payments/$IVL_P1/reconcile" "$ACCT" "{\"allocations\":[{\"invoiceId\":$IVL_IL,\"cents\":99999}]}"
expect_status 400 "one cent short of the payment"
expect_jq '(.error | test("exactly"))' "the message says they must match"
req POST "/api/bank-payments/$IVL_P1/reconcile" "$ACCT" "{\"allocations\":[{\"invoiceId\":$IVL_IL,\"cents\":100001}]}"
expect_status 400 "one cent over the payment"
req POST "/api/bank-payments/$IVL_P1/reconcile" "$ACCT" "{\"allocations\":[{\"invoiceId\":$IVL_IL,\"cents\":50000},{\"invoiceId\":$IVL_IL,\"cents\":50000}]}"
expect_status 400 "the same invoice twice"
req POST "/api/bank-payments/$IVL_P1/reconcile" "$ACCT" "{\"allocations\":[{\"invoiceId\":$IVL_IL,\"cents\":0},{\"invoiceId\":$IVL_IM,\"cents\":100000}]}"
expect_status 400 "a zero allocation"
req POST "/api/bank-payments/$IVL_P1/reconcile" "$ACCT" '{"allocations":[{"invoiceId":999999,"cents":100000}]}'
expect_status 404 "no such invoice"
req POST "/api/bank-payments/$IVL_P1/reconcile" "$ACCT" "{\"allocations\":[{\"invoiceId\":$IVL_IM,\"cents\":100000}]}"
expect_status 409 "more than the invoice owes (Mike's deposit is 60,000)"
expect_jq '(.error | test("only owes"))' "the message says the balance"
ivl_invoice "$IVL_JA" deposit
req POST "/api/bank-payments/$IVL_P1/reconcile" "$ACCT" "{\"allocations\":[{\"invoiceId\":$IVL_I,\"cents\":100000}]}"
expect_status 409 "a due (not issued) invoice can't take a payment"
req POST "/api/bank-payments/$IVL_P1/reconcile" "$ACCT" "{\"allocations\":[{\"invoiceId\":$IVL_IL,\"cents\":60000},{\"invoiceId\":$IVL_IM,\"cents\":40000},{\"invoiceId\":$IVL_I,\"cents\":0}]}"
expect_status 400 "nothing was applied by a bad list"
# All or nothing: the second one is refused, so the first does not stick.
req POST "/api/bank-payments/$IVL_P1/reconcile" "$ACCT" "{\"allocations\":[{\"invoiceId\":$IVL_IL,\"cents\":40000},{\"invoiceId\":$IVL_I,\"cents\":60000}]}"
expect_status 409 "one bad invoice refuses the lot"
expect_eq "$(ivl_v "SELECT COUNT(*) AS v FROM bank_allocations WHERE payment_id = ?" "$IVL_P1")" "0" "no allocation was kept"
req GET "/api/bank-payments?state=open" "$ACCT"
expect_jq "[.payments[] | select(.id == $IVL_P1)][0].state == \"open\"" "the payment is still open"

echo "--- part payments, paid dates, undo exactness ---"
IVL_SNAP_L=$(ivl_snap "$IVL_IL")
# Part one: 40,000 of Lima's 100,000, dated 20 days ago.
ivl_pay "$IVL_P20" 40000 "part one $IVL_TAG"
IVL_PP1=$IVL_PAY
req POST "/api/bank-payments/$IVL_PP1/reconcile" "$ACCT" "{\"allocations\":[{\"invoiceId\":$IVL_IL,\"cents\":40000}]}"
expect_status 200 "match 40,000 to Lima's deposit"
expect_jq ".state == \"matched\" and .allocatedCents == 40000 and .unallocatedCents == 0 and (.allocations | length) == 1 and .allocations[0].number == \"$IVL_NL\" and .allocations[0].jobName != null" "the payment is matched, with its allocation"
req GET "/api/invoices/$IVL_IL" "$ACCT"
expect_jq '.invoice.status == "issued" and .invoice.paidCents == 40000 and .invoice.balanceCents == 60000 and .invoice.totalCents == 100000 and .invoice.paidDate == null and (.payments | length) == 1 and .payments[0].cents == 40000' "part paid: still issued, balance 60,000"
ivl_entry "$IVL_JL"
ivl_ok '.parts[0].paidCents == 40000 and .parts[0].balanceCents == 60000 and .parts[0].cents == 100000' "the lanes show the part payment"
req GET /api/invoices/table "$ACCT"
expect_jq ".rows[] | select(.job.id == $IVL_JL) | .deposit.paidCents == 40000 and .deposit.balanceCents == 60000 and .deposit.totalCents == 100000" "the table cell shows it"
# Manual changes are refused while payments exist.
req POST "/api/invoices/$IVL_IL/paid" "$ACCT" '{}'
expect_status 409 "no manual Mark paid on a part-paid invoice"
req POST "/api/invoices/$IVL_IL/void" "$ACCT" '{"reason":"test"}'
expect_status 409 "no void while payments exist"
expect_jq '(.error | test("Undo the payment on Invoices > Payments and overdue first"))' "void says to undo the payment first"
req POST "/api/bank-payments/$IVL_PP1/not-client" "$ACCT" '{"notClient":true}'
expect_status 409 "a matched payment can't be set aside"
req DELETE "/api/bank-payments/$IVL_PP1" "$ACCT"
expect_status 409 "a matched payment can't be removed"
req PATCH "/api/bank-payments/$IVL_PP1" "$ACCT" '{"amountCents":1}'
expect_status 409 "a matched payment can't be edited"
req POST "/api/bank-payments/$IVL_PP1/reconcile" "$ACCT" "{\"allocations\":[{\"invoiceId\":$IVL_IL,\"cents\":40000}]}"
expect_status 409 "already matched"
# Part two: the rest, dated 5 days ago, finishes it.
ivl_pay "$IVL_P5" 60000 "part two $IVL_TAG"
IVL_PP2=$IVL_PAY
req POST "/api/bank-payments/$IVL_PP2/reconcile" "$ACCT" "{\"allocations\":[{\"invoiceId\":$IVL_IL,\"cents\":60000}]}"
expect_status 200 "match the other 60,000"
req GET "/api/invoices/$IVL_IL" "$ACCT"
expect_jq ".invoice.status == \"paid\" and .invoice.paidDate == \"$IVL_P5\" and .invoice.paidCents == 100000 and .invoice.balanceCents == 0 and (.payments | length) == 2" "paid, with the latest payment's date"
req POST "/api/invoices/$IVL_IL/unpaid" "$ACCT" '{}'
expect_status 409 "no manual Mark unpaid on a bank-paid invoice"
expect_jq '(.error | test("Undo the payment on Invoices > Payments and overdue first"))' "unpaid says to undo the payment first"
req POST "/api/invoices/$IVL_IL/void" "$ACCT" '{"reason":"test"}'
expect_status 409 "a paid invoice can't be voided"
# Undo the earlier payment while the later one stays: back to part paid, no paid date.
req POST "/api/bank-payments/$IVL_PP1/undo" "$ACCT" '{}'
expect_status 200 "undo the first payment"
expect_jq '.state == "open" and .allocations == []' "open again, nothing allocated"
req GET "/api/invoices/$IVL_IL" "$ACCT"
expect_jq '.invoice.status == "issued" and .invoice.paidDate == null and .invoice.paidCents == 60000 and .invoice.balanceCents == 40000' "the invoice is part paid again"
# Match the earlier payment again: the date is the LATEST payment's, not the last one matched.
req POST "/api/bank-payments/$IVL_PP1/reconcile" "$ACCT" "{\"allocations\":[{\"invoiceId\":$IVL_IL,\"cents\":40000}]}"
expect_status 200 "match the earlier payment last"
req GET "/api/invoices/$IVL_IL" "$ACCT"
expect_jq ".invoice.status == \"paid\" and .invoice.paidDate == \"$IVL_P5\"" "the paid date is the latest payment's date"
req POST "/api/bank-payments/$IVL_PP1/undo" "$ACCT" '{}'
expect_status 200 "undo again"
req POST "/api/bank-payments/$IVL_PP2/undo" "$ACCT" '{}'
expect_status 200 "undo the second"
req POST "/api/bank-payments/$IVL_PP2/undo" "$ACCT" '{}'
expect_status 409 "an open payment can't be undone"
IVL_SNAP_L2=$(ivl_snap "$IVL_IL")
expect_eq "$IVL_SNAP_L2" "$IVL_SNAP_L" "after undoing every payment the invoice is exactly as it was"
# A payment dated before the invoice was issued is allowed (MYOB catch-up, deposits).
ivl_pay "$IVL_P90" 100000 "early $IVL_TAG"
IVL_PE=$IVL_PAY
req POST "/api/bank-payments/$IVL_PE/reconcile" "$ACCT" "{\"allocations\":[{\"invoiceId\":$IVL_IL,\"cents\":100000}]}"
expect_status 200 "a payment dated before the invoice was issued"
req GET "/api/invoices/$IVL_IL" "$ACCT"
expect_jq ".invoice.status == \"paid\" and .invoice.paidDate == \"$IVL_P90\"" "its paid date is the payment's date"
req POST "/api/bank-payments/$IVL_PE/undo" "$ACCT" '{}'
expect_status 200 "undo it"
expect_eq "$(ivl_snap "$IVL_IL")" "$IVL_SNAP_L" "and the invoice is exactly as it was again"

echo "--- one payment over several invoices ---"
IVL_SNAP_M=$(ivl_snap "$IVL_IM")
ivl_pay "$IVL_P5" 160000 "$IVL_NL and $IVL_NM $IVL_TAG"
IVL_PS=$IVL_PAY
req POST "/api/bank-payments/$IVL_PS/reconcile" "$ACCT" "{\"allocations\":[{\"invoiceId\":$IVL_IL,\"cents\":100000},{\"invoiceId\":$IVL_IM,\"cents\":60000}]}"
expect_status 200 "one payment across two invoices"
expect_jq '.allocatedCents == 160000 and (.allocations | length) == 2' "both allocations kept"
for id in "$IVL_IL" "$IVL_IM"; do
  req GET "/api/invoices/$id" "$ACCT"
  expect_jq ".invoice.status == \"paid\" and .invoice.paidDate == \"$IVL_P5\"" "invoice $id is paid"
done
req POST "/api/bank-payments/$IVL_PS/undo" "$ACCT" '{}'
expect_status 200 "undo the shared payment"
expect_eq "$(ivl_snap "$IVL_IL")" "$IVL_SNAP_L" "Lima is exactly as it was"
expect_eq "$(ivl_snap "$IVL_IM")" "$IVL_SNAP_M" "Mike is exactly as it was"
expect_eq "$(ivl_v "SELECT COUNT(*) AS v FROM bank_allocations WHERE payment_id = ?" "$IVL_PS")" "0" "no allocation is left"

echo "--- suggestions ---"
req GET "/api/bank-payments/$IVL_PS/suggestions" "$ACCT"
expect_status 200 "suggestions for the two-invoice payment"
expect_jq ".paymentId == $IVL_PS and (.combinations | length) >= 1 and (.combinations[0].invoiceIds | sort) == ([$IVL_IL, $IVL_IM] | sort) and .combinations[0].totalCents == 160000" "the two invoices named in the reference that add up to it"
expect_jq "[.suggestions[] | select(.invoiceId == $IVL_IL)][0] | (.reasons | map(test(\"is in the reference\")) | any) and .balanceCents == 100000 and .suggestedCents == 100000 and .score > 0" "each carries its reasons"
expect_jq '[.suggestions[].score] == ([.suggestions[].score] | sort | reverse)' "ranked best first"
ivl_pay "$IVL_P5" 60000 "thanks $IVL_NM"
IVL_PN=$IVL_PAY
req GET "/api/bank-payments/$IVL_PN/suggestions" "$ACCT"
expect_jq ".suggestions[0].invoiceId == $IVL_IM and (.suggestions[0].reasons | map(test(\"number\")) | any) and (.suggestions[0].reasons | map(test(\"exactly\")) | any) and .combinations == []" "the invoice number and the exact balance rank Mike first"
ivl_pay "$IVL_P5" 60000 "no number just $IVL_TAG"
IVL_PX=$IVL_PAY
req GET "/api/bank-payments/$IVL_PX/suggestions" "$ACCT"
expect_jq "([.suggestions[] | select(.invoiceId == $IVL_IM)][0].reasons | map(test(\"exactly\")) | any)" "an exact balance alone is a reason"
ivl_pay "$IVL_P5" 777 "IVL Mike $IVL_TAG"
IVL_PJ=$IVL_PAY
req GET "/api/bank-payments/$IVL_PJ/suggestions" "$ACCT"
expect_jq "([.suggestions[] | select(.invoiceId == $IVL_IM)][0].reasons | map(test(\"Job name\")) | any)" "the job name in the reference is a reason"
ivl_pay "$IVL_P5" 778 "Ivl Client $IVL_TAG"
IVL_PC=$IVL_PAY
req GET "/api/bank-payments/$IVL_PC/suggestions" "$ACCT"
expect_jq "([.suggestions[] | select(.invoiceId == $IVL_IM)][0].reasons | map(test(\"Client name\")) | any)" "the client name in the reference is a reason"
req POST "/api/bank-payments/$IVL_PC/reconcile" "$ACCT" "{\"allocations\":[{\"invoiceId\":$IVL_IM,\"cents\":778}]}"
expect_status 200 "match a small part payment to Mike"
req GET "/api/bank-payments/$IVL_PC/suggestions" "$ACCT"
expect_status 409 "matched payments have no suggestions"
req GET "/api/bank-payments/$IVL_PC/suggestions" "$DPM"
expect_status 403 "suggestions need accounts.view"
req POST "/api/bank-payments/$IVL_PC/undo" "$ACCT" '{}'
expect_status 200 "undo it"
for p in "$IVL_PN" "$IVL_PX" "$IVL_PJ" "$IVL_PC"; do
  req DELETE "/api/bank-payments/$p" "$ACCT"
  expect_status 200 "tidy payment $p"
done
req DELETE "/api/bank-payments/$IVL_P1" "$ACCT"
expect_status 200 "tidy payment $IVL_P1"
req DELETE "/api/bank-payments/$IVL_PS" "$ACCT"
expect_status 200 "tidy payment $IVL_PS"

echo "--- cent-exact sums over three parts ---"
ivl_job "IVL November" 1000003 won
IVL_JN=$IVL_J
req PATCH "/api/job-records/$IVL_JN" "$ADMIN" '{"stage":"ordering"}'
expect_status 200 "November to Ordering (admin)"
req PATCH "/api/job-records/$IVL_JN" "$ADMIN" '{"stage":"complete"}'
expect_status 200 "November complete (admin)"
for kind in deposit progress final; do
  ivl_invoice "$IVL_JN" "$kind"
  [ -n "$IVL_I" ] || fail "November has no $kind invoice"
  ivl_issue "$IVL_I"
  case $kind in deposit) IVL_N1=$IVL_I ;; progress) IVL_N2=$IVL_I ;; final) IVL_N3=$IVL_I ;; esac
done
req GET "/api/invoices/$IVL_N1" "$ACCT"
expect_jq '.invoice.totalCents == 100000' "deposit 100,000"
req GET "/api/invoices/$IVL_N2" "$ACCT"
expect_jq '.invoice.totalCents == 500002' "progress 500,002 (the half cent rounds up)"
req GET "/api/invoices/$IVL_N3" "$ACCT"
expect_jq '.invoice.totalCents == 400001' "final takes the rounding: 400,001"
ivl_pay "$IVL_P5" 1000003 "all three $IVL_TAG"
IVL_P3=$IVL_PAY
req POST "/api/bank-payments/$IVL_P3/reconcile" "$ACCT" "{\"allocations\":[{\"invoiceId\":$IVL_N1,\"cents\":100000},{\"invoiceId\":$IVL_N2,\"cents\":500002},{\"invoiceId\":$IVL_N3,\"cents\":400000}]}"
expect_status 400 "one cent short across three"
req POST "/api/bank-payments/$IVL_P3/reconcile" "$ACCT" "{\"allocations\":[{\"invoiceId\":$IVL_N1,\"cents\":100000},{\"invoiceId\":$IVL_N2,\"cents\":500002},{\"invoiceId\":$IVL_N3,\"cents\":400001}]}"
expect_status 200 "exactly 1,000,003 across three"
for id in "$IVL_N1" "$IVL_N2" "$IVL_N3"; do
  req GET "/api/invoices/$id" "$ACCT"
  expect_jq '.invoice.status == "paid" and .invoice.balanceCents == 0' "invoice $id is paid"
done
req GET "/api/invoices/$IVL_N2" "$ACCT"
expect_jq '.schedule | length == 3 and (map(.cents) | add) == 1000003 and ([.[] | select(.current)] | length) == 1 and .[1].current == true and (map(.state) | all(. == "paid")) and (map(.paidCents) == [100000,500002,400001])' "the payment schedule carries every part, cent exact"
ivl_entry "$IVL_JN"
ivl_ok '.lane == "paid" and ([.parts[].state] | all(. == "paid"))' "November is in Paid"
req POST "/api/bank-payments/$IVL_P3/undo" "$ACCT" '{}'
expect_status 200 "undo the three"
req GET "/api/invoices/$IVL_N3" "$ACCT"
expect_jq '.invoice.status == "issued" and .invoice.paidDate == null and .invoice.balanceCents == 400001' "back to issued"

echo "--- balances everywhere ---"
# India's deposit (40,000, overdue) takes a 15,000 part payment.
req GET /api/invoices/table "$ACCT"
IVL_OVER0=$(jqr '.totals.overdueCents')
IVL_OUT0=$(jqr '.totals.outstandingCents')
ivl_pay "$IVL_P5" 15000 "part $IVL_TAG"
IVL_PB=$IVL_PAY
req POST "/api/bank-payments/$IVL_PB/reconcile" "$ACCT" "{\"allocations\":[{\"invoiceId\":$IVL_II,\"cents\":15000}]}"
expect_status 200 "15,000 against India's overdue deposit"
req GET /api/invoices/table "$ACCT"
expect_eq "$(jqr '.totals.overdueCents')" "$((IVL_OVER0 - 15000))" "the overdue total drops by what was paid"
expect_eq "$(jqr '.totals.outstandingCents')" "$((IVL_OUT0 - 15000))" "so does the outstanding total"
req GET /api/invoices/overdue "$ACCT"
expect_jq "[.[] | select(.invoice.id == $IVL_II)][0] | .invoice.balanceCents == 25000 and .invoice.paidCents == 15000 and .invoice.totalCents == 40000" "the overdue list carries the balance"
req GET /api/invoices/queue "$ACCT"
expect_jq "[.awaiting[] | select(.invoiceId == $IVL_II)][0] | .amountCents == 40000 and .balanceCents == 25000 and .paidCents == 15000" "the queue shows the balance"
req GET "/api/invoices/$IVL_II/reminders" "$ACCT"
expect_jq '.draft.body | contains("$250.00")' "the reminder asks for the amount owing"
req POST "/api/bank-payments/$IVL_PB/undo" "$ACCT" '{}'
expect_status 200 "undo the part payment"
req GET /api/invoices/table "$ACCT"
expect_eq "$(jqr '.totals.overdueCents')" "$IVL_OVER0" "the totals come back"
req DELETE "/api/bank-payments/$IVL_PB" "$ACCT"
expect_status 200 "tidy"

echo "--- job merge carries it over ---"
ivl_job "IVL Oscar" 500000 won
IVL_JO=$IVL_J
ivl_invoice "$IVL_JO" deposit
IVL_IO=$IVL_I
ivl_issue "$IVL_IO"
req PATCH "/api/job-records/$IVL_JO" "$ADMIN" '{"clientPo":"PO-OSCAR"}'
expect_status 200 "a PO on the job to be merged"
ivl_pay "$IVL_P5" 20000 "merge $IVL_TAG"
IVL_PM=$IVL_PAY
req POST "/api/bank-payments/$IVL_PM/reconcile" "$ACCT" "{\"allocations\":[{\"invoiceId\":$IVL_IO,\"cents\":20000}]}"
expect_status 200 "a part payment on Oscar"
ivl_job "IVL Papa" 500000 won
IVL_JPA=$IVL_J
req POST "/api/job-records/$IVL_JO/merge" "$ADMIN" "{\"into\":$IVL_JPA}"
expect_status 200 "merge Oscar into Papa"
req GET "/api/invoices/$IVL_IO" "$ACCT"
expect_jq ".invoice.job.id == $IVL_JPA and .invoice.paidCents == 20000 and .invoice.balanceCents == 30000 and (.payments | length) == 1" "the worked-on invoice and its payment moved over"
req GET "/api/job-records/$IVL_JPA" "$ADMIN"
expect_jq '.clientPo == "PO-OSCAR"' "the PO filled the empty one"
req POST "/api/bank-payments/$IVL_PM/undo" "$ACCT" '{}'
expect_status 200 "undo it"
req DELETE "/api/bank-payments/$IVL_PM" "$ACCT"
expect_status 200 "tidy"
# A kept job marked No invoice needed refuses a job that has invoices.
ivl_job "IVL Quebec" 500000 quoted
IVL_JQ=$IVL_J
req POST "/api/invoices/job/$IVL_JQ/no-invoice" "$ACCT" '{}'
expect_status 200 "mark Quebec"
ivl_job "IVL Romeo" 500000 won
IVL_JR=$IVL_J
req POST "/api/job-records/$IVL_JR/merge" "$ADMIN" "{\"into\":$IVL_JQ}"
expect_status 409 "a job with invoices can't merge into one marked No invoice needed"

echo "--- client PO, frozen quote description, the schedule ---"
ivl_job "IVL Sierra" 900000 won
IVL_JS=$IVL_J
req PATCH "/api/job-records/$IVL_JS" "$ADMIN" '{"clientPo":"PO-1234"}'
expect_status 200 "set the client PO"
expect_jq '.clientPo == "PO-1234"' "the job returns it"
req PATCH "/api/job-records/$IVL_JS" "$DPM" '{"clientPo":"PO-DPM"}'
expect_status 200 "design_pm (jobs.edit) may set it"
req PATCH "/api/job-records/$IVL_JS" "$ADMIN" '{"clientPo":"PO-1234"}'
expect_status 200 "back to PO-1234"
ivl_x "INSERT INTO joinr_intake (root_quote_id, quote_id, quote_number, joinr_status, last_event, payload, state, job_id) VALUES (?, ?, ?, 'won', 'won', ?, 'linked', ?)" \
  "r-ivl-$IVL_TAG" "q-ivl-$IVL_TAG" "IVLQ$IVL_TAG" "{\"label\":\"Kitchen and pantry fit-out\",\"reference\":\"ref\",\"clientName\":\"Ivl Client\"}" "$IVL_JS" >/dev/null
ivl_x "UPDATE jobs SET joinr_quote_id = ? WHERE id = ?" "q-ivl-$IVL_TAG" "$IVL_JS" >/dev/null # in step with Joinr, so issuing is allowed
ivl_invoice "$IVL_JS" deposit
IVL_IS=$IVL_I
req GET "/api/invoices/$IVL_IS" "$ACCT"
expect_jq '.invoice.clientPo == "PO-1234" and .invoice.quoteDescription == "Kitchen and pantry fit-out"' "a draft shows what it would print"
ivl_issue "$IVL_IS"
req PATCH "/api/job-records/$IVL_JS" "$ADMIN" '{"clientPo":"PO-CHANGED","valueCents":1800000}'
expect_status 200 "the PO and the value change after issue"
ivl_x "UPDATE joinr_intake SET payload = ? WHERE root_quote_id = ?" '{"label":"A different label"}' "r-ivl-$IVL_TAG" >/dev/null
req GET "/api/invoices/$IVL_IS" "$ACCT"
expect_jq '.invoice.clientPo == "PO-1234" and .invoice.quoteDescription == "Kitchen and pantry fit-out" and .invoice.totalCents == 90000' "the issued invoice keeps its PO, description and amount"
expect_jq '.schedule | length == 3 and .[0].current == true and .[0].state == "issued" and .[0].number != null and .[0].cents == 90000 and .[0].label == "Deposit" and .[0].pct == 10 and .[1].state == "later" and .[1].cents == 450000 and .[2].cents == 360000 and .[0].dueDate != null and .[0].paidCents == 0 and .[1].number == null' "the schedule is drawn from the value frozen at issue, not today's"
req GET "/api/invoices/$IVL_IS/pdf" "$ACCT"
expect_status 200 "a Crosscuts invoice still has its PDF"
ivl_x "DELETE FROM joinr_intake WHERE root_quote_id = ?" "r-ivl-$IVL_TAG" >/dev/null
ivl_x "UPDATE jobs SET joinr_quote_id = NULL WHERE id = ?" "$IVL_JS" >/dev/null

echo "--- the accounts contact and extra lines (settings) ---"
req PUT /api/settings "$ADMIN" '{"business":{"contactName":"Accounts Team","contactEmail":"not an email"}}'
expect_status 400 "the accounts email must be an email"
req PUT /api/settings "$ADMIN" '{"business":{"contactName":"Accounts Team","contactEmail":"accounts-ivl@example.test","contactPhone":"0200 000 111","payId":"pay-ivl@example.test","website":"example.test","termsRef":"Terms v2","lateWording":"Late payments may be charged interest."}}'
expect_status 200 "set the accounts contact and lines"
expect_jq '.business.contactName == "Accounts Team" and .business.contactEmail == "accounts-ivl@example.test" and .business.contactPhone == "0200 000 111" and .business.payId == "pay-ivl@example.test" and .business.website == "example.test" and .business.termsRef == "Terms v2" and .business.lateWording == "Late payments may be charged interest."' "they are stored"
req GET "/api/invoices/$IVL_IS" "$ACCT"
expect_jq '.business.accountsEmail == "accounts-ivl@example.test" and .business.accountsPhone == "0200 000 111" and .business.accountsName == "Accounts Team" and .business.payId == "pay-ivl@example.test" and .business.termsRef == "Terms v2" and .business.lateWording != null' "the invoice carries them"
req PUT /api/settings "$ADMIN" '{"business":{"contactEmail":null,"contactPhone":""}}'
expect_status 200 "clear the accounts email and phone"
req GET "/api/invoices/$IVL_IS" "$ACCT"
expect_jq '.business.accountsEmail == .business.email and .business.accountsPhone == .business.phone and .business.contactEmail == null' "blank means the business email and phone"
req PUT /api/settings "$ADMIN" '{"business":{"contactName":null,"payId":null,"website":null,"termsRef":null,"lateWording":null}}'
expect_status 200 "tidy the settings"

echo "--- 0.2.59: suggestions while typing, and matching in one step ---"
req POST /api/job-records "$ADMIN" "{\"name\":\"IVL Typed $IVL_TAG\",\"stage\":\"won\",\"valueCents\":7654320,\"clientName\":\"IVL Typist\"}"
expect_status 201 "a job with an unusual amount"
IVL_JT=$(jqr '.id')
ivl_invoice "$IVL_JT" deposit
IVL_IT=$IVL_I
req POST /api/bank-payments/suggest "$ACCT" '{"amountCents":765432}'
expect_status 200 "suggest before it is issued"
expect_jq "[(.suggestions + .partial)[] | select(.invoiceId == $IVL_IT)] | length == 0" "an invoice not issued yet is never suggested"
ivl_issue "$IVL_IT"
req GET "/api/bank-payments?state=all" "$ACCT"
IVL_NPAY=$(jqr '.payments | length')
req POST /api/bank-payments/suggest "$ACCT" '{"amountCents":765432}'
expect_jq ".suggestions[0].invoiceId == $IVL_IT and .suggestions[0].balanceCents == 765432 and .partial == []" "the amount alone finds the invoice, overdue or not"
req POST /api/bank-payments/suggest "$ACCT" '{"amountCents":765431}'
expect_jq "([.suggestions[] | select(.invoiceId == $IVL_IT)] | length) == 0 and (.partial | all(.balanceCents > 765431)) and (.partial | length) <= 5" "a cent out is not a match; it lists possible part payments"
req POST /api/bank-payments/suggest "$ACCT" '{"amountCents":0}'
expect_status 400 "an amount is needed"
req POST /api/bank-payments/suggest "$IVLV" '{"amountCents":765432}'
expect_status 403 "accounts.view alone can't"
req POST /api/bank-payments "$ACCT" "{\"paidDate\":\"$IVL_P5\",\"amountCents\":765433,\"reference\":\"too much $IVL_TAG\",\"allocations\":[{\"invoiceId\":$IVL_IT,\"cents\":765433}]}"
expect_status 409 "more than the invoice owes is refused"
req GET "/api/bank-payments?state=all" "$ACCT"
expect_jq "(.payments | length) == $IVL_NPAY" "the suggestions and the refused match saved no payment"
req POST /api/bank-payments "$ACCT" "{\"paidDate\":\"$IVL_P5\",\"amountCents\":765432,\"reference\":\"typed $IVL_TAG\",\"allocations\":[{\"invoiceId\":$IVL_IT,\"cents\":765432}]}"
expect_status 201 "type and match in one step"
expect_jq ".state == \"matched\" and .allocations[0].invoiceId == $IVL_IT" "it is matched"
IVL_PT=$(jqr '.id')
req GET "/api/invoices/$IVL_IT" "$ACCT"
expect_jq ".invoice.status == \"paid\" and .invoice.paidDate == \"$IVL_P5\"" "and the invoice is paid"
req POST "/api/bank-payments/$IVL_PT/undo" "$ACCT" '{}'
expect_status 200 "undo it"
req GET "/api/invoices/$IVL_IT" "$ACCT"
expect_jq '.invoice.status == "issued" and .invoice.balanceCents == 765432' "the invoice owes it again"

echo "--- 0.2.59: old links land where invoices are now ---"
ivl_moved() { # ivl_moved FROM TO
  req GET "$1" "$ACCT"
  expect_status 302 "GET $1 redirects"
  expect_eq "$(hdr location)" "$2" "$1 goes to $2"
}
ivl_moved "/accounts.html?invoice=$IVL_IT" "/invoices.html?invoice=$IVL_IT"
ivl_moved "/accounts.html?filter=due" "/invoices.html?view=all&filter=due"
ivl_moved "/bankfeeds.html" "/accounts.html"
ivl_moved "/bankfeeds.html?invoice=$IVL_IT" "/accounts.html?match=$IVL_IT"
req GET "/accounts.html?view=overdue" "$IVLV"
expect_status 200 "the overdue link stays, for accounts.view alone"
case $BODY in *'href="/invoices.html">Lanes'*'href="/invoices.html?view=all">All invoices'*'aria-current="page">Payments and overdue'*) ok ;; *) fail "Payments and overdue has no row of three views" ;; esac
for IVL_U in "/accounts.html?match=$IVL_IT" "/invoices.html?invoice=$IVL_IT" "/invoices.html?view=all&filter=due" "/invoices.html?job=$IVL_JA"; do
  req GET "$IVL_U" "$ACCT"
  expect_status 200 "$IVL_U opens"
done
# The counts on the tab: both lists are read with accounts.view.
req GET /api/invoices/overdue "$IVLV"
expect_jq 'type == "array"' "the overdue count reads the report's own list"
req GET "/api/bank-payments?state=open" "$IVLV"
expect_jq '(.counts.open | type) == "number"' "the payments to match are counted"

echo "--- audit ---"
for action in bank.payment_create bank.payment_update bank.payment_remove bank.payment_not_client bank.reconcile bank.undo invoice.catchup invoice.catchup_undo invoice.raise job.no_invoice; do
  req GET "/api/audit?action=$action&limit=1" "$ADMIN"
  expect_status 200 "audit $action"
  expect_jq '.total >= 1' "the audit log has $action rows"
done

echo "--- migration 086 and the Joinr link fix (throwaway databases) ---"
docker cp "$(dirname "$0")/invoice-lanes-check.js" "$CONTAINER":/tmp/invoice-lanes-check.js
IVL_CHECK=$(docker exec "$CONTAINER" node /tmp/invoice-lanes-check.js 2>&1 | tr -d '\r') || fail "invoice-lanes-check.js failed: ${IVL_CHECK: -600}"
case $IVL_CHECK in *"invoice-lanes-check: ok"*) ok ;; *) fail "invoice-lanes-check.js did not report ok: ${IVL_CHECK: -600}" ;; esac

# Leave the default split as the earlier suites expect it.
req PUT /api/invoices/split-default "$ACCT" "{\"parts\":$IVL_BUILTIN}"
expect_status 200 "the default split is the built-in one again"
