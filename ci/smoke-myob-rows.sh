# Invoices recorded from MYOB smoke (0.2.66; was the 0.2.64 catch-up-quick suite). The MYOB catch-up page and its
# routes were removed (Todd 2026-12-21), but the invoices it recorded stay, so this suite seeds such rows straight
# into the database as that page wrote them (myob_seed in ci/smoke.sh) and checks they still show and behave.
# Sourced by ci/smoke.sh, so it shares that script's helpers (step, req, expect_status, expect_jq, expect_eq, jqr,
# fail, ok, myob_seed) and the cookie jars ($ADMIN, $ACCT (accounts: invoices.edit), $SHOW (showroom)). No shebang
# and no `set`: the caller owns both. Made-up names only; it reads only its own rows.
#
# Covered: a one-click Paid row (no number, no dates) is paid (never overdue, never owed), shows in the lanes and the
# table with its dates not known, is left out of the month, overdue, unpaid and not-in-MYOB filters, the overdue list
# and bank suggestions, can't be marked unpaid or un-issued, and Take back removes it (the part is not raised again).

# ============================================================================
step "myob. Invoices recorded from MYOB (catch-up page removed)"
# ============================================================================

MYR_TAG="myr$(date +%s)"
MYR_BUILTIN='[{"label":"Deposit","pct":10,"ready":"won","next":"projects"},{"label":"Progress payment","pct":50,"ready":"ordering","next":"ready_to_cut"},{"label":"Final payment","pct":40,"ready":"complete","next":"invoiced"}]'
req PUT /api/invoices/split-default "$ACCT" "{\"parts\":$MYR_BUILTIN}"
expect_status 200 "the default split is the built-in one"

req POST /api/job-records "$ADMIN" "{\"name\":\"Quick paid $MYR_TAG\",\"stage\":\"won\",\"valueCents\":1000000,\"clientName\":\"Myr Client $MYR_TAG\"}"
expect_status 201 "a won job"
MYR_J=$(jqr '.id')
MYR_I=$(myob_seed "$MYR_J" 1 deposit paid "" "" "" "" 100000)
[ -n "$MYR_I" ] || fail "the one-click Paid row is seeded"

req GET "/api/invoices/$MYR_I" "$ACCT"
expect_status 200 "the invoice opens"
expect_jq '.invoice.status == "paid" and .invoice.origin == "myob" and .invoice.number == null and .invoice.totalCents == 100000' "paid, from MYOB, no number"
expect_jq '.invoice.issueDate == null and .invoice.paidDate == null and .invoice.sentDate == null and .invoice.dueDate == null and .invoice.needsFollowUp != true' "dates not known, no follow-up"
expect_jq '.invoice.overdue == false and .invoice.balanceCents == 0 and .invoice.paidCents == 100000 and .invoice.canUnissue == false' "not overdue, nothing owing, not un-issuable"

req GET /api/invoices/lanes "$ACCT"
expect_status 200 "lanes"
expect_jq ".jobs[] | select(.job.id == $MYR_J) | .parts[0] | .state == \"paid\" and .paidDate == null and .issueDate == null and .balanceCents == 0" "the lanes show it paid, dates not known"
req GET "/api/invoices/table?filter=all&q=$MYR_TAG" "$ACCT"
expect_status 200 "the table"
expect_jq ".rows[] | select(.job.id == $MYR_J) | .deposit | .status == \"paid\" and .paidDate == null and .overdue == false and .myobEntered == true" "the table cell: paid, no date, in MYOB"
for f in month overdue unpaid notmyob; do
  req GET "/api/invoices/table?filter=$f&q=$MYR_TAG" "$ACCT"
  expect_status 200 "the table, filter $f"
  expect_jq "[.rows[] | select(.job.id == $MYR_J)] | length == 0" "not in the $f filter"
done
req GET /api/invoices/overdue "$ACCT"
expect_jq "[.[] | select(.invoice.id == $MYR_I)] | length == 0" "never on the overdue list"
req POST /api/bank-payments/suggest "$ACCT" '{"amountCents":100000,"reference":""}'
expect_status 200 "payment suggestions"
expect_jq "[.suggestions[] | select(.invoiceId == $MYR_I)] | length == 0" "never offered for a bank payment"

req POST "/api/invoices/$MYR_I/unpaid" "$ACCT" '{}'
expect_status 409 "it can't be marked unpaid"
expect_jq '.error | contains("Take back")' "the refusal says to take it back"
req POST "/api/invoices/$MYR_I/unissue" "$ACCT" '{}'
expect_status 409 "it can't be un-issued"

req POST "/api/invoices/$MYR_I/undo-catch-up" "$SHOW" '{}'
expect_status 403 "showroom can't take it back"
req POST "/api/invoices/$MYR_I/undo-catch-up" "$ACCT" '{}'
expect_status 200 "Take back removes it"
req GET "/api/invoices/$MYR_I" "$ACCT"
expect_status 404 "the invoice is gone"
req GET /api/invoices/lanes "$ACCT"
expect_jq ".jobs[] | select(.job.id == $MYR_J) | .parts[0].state == \"not_raised\" and .parts[0].invoiceId == null" "the part is not raised again"
ok
