# Joinr revision guard smoke (0.2.42, docs/plans/joinr-revision-guard-plan.md section 8). Sourced by
# ci/smoke.sh after the helper suites, so it shares that script's helpers (step, req, expect_status,
# expect_jq, expect_eq, jqr, fail, ok) and the cookie jars ($ADMIN, the owner; $DPM, design_pm;
# $ACCT; $SCHED; $ORDR, ordering), the ids ($SCHED_ID, $ORDR_ID), $BASE and $CONTAINER. No shebang and
# no `set`: the caller owns both. Made-up names only; it checks only its own jobs (tagged JG).
#
# A stand-in Joinr (ci/fake-joinr.js) runs inside the container on 127.0.0.1:4999, as in the M18
# suite (whose use of the port has ended by now), and is stopped at the end. Never run two smokes at once.
#
# Covered: won -> job -> a new revision won: the banner state, each blocked action refused (Mark ordered
# one line and many, Add to orders, stone send, issue, Mark sent, the helper's Mark ordered card), Mark
# reviewed doesn't clear it, the bell to the project manager and order managers, Use revision brings it
# into step and the blocks lift; not won: no Use revision, issue blocked, the admin override and how the
# next Joinr change ends it; an older revision's event can't replace the won one; Joinr's New revision
# (an unwon item with status cancelled), Reinstate as won, then a new revision won; migration 079's fill.

# ============================================================================
step "joinr-guard. out of step with Joinr: banner, blocks, Use revision, override"
# ============================================================================

JG_KEY='ci-joinr-smoke-key-jg-5c1e8b2d7a4f9e03'
JG_PORT=4999
JG_BASE_URL="http://127.0.0.1:$JG_PORT"
JG_OUT=""

jg_fake() { # METHOD PATH [json] -> JG_OUT
  JG_OUT=$(docker exec "$CONTAINER" node -e '
const [m, p, b] = process.argv.slice(1);
fetch("http://127.0.0.1:4999" + p, { method: m, headers: { "content-type": "application/json" }, body: b || undefined })
  .then(async (r) => { process.stdout.write(await r.text()); if (!r.ok) process.exit(1); })
  .catch((e) => { console.error(String(e)); process.exit(1); });' "$1" "$2" "${3:-}") \
    || fail "fake joinr $1 $2 failed: ${JG_OUT:0:300}"
}

# Read-only SQL on the live database -> rows as JSON.
jg_sql() {
  docker exec "$CONTAINER" node -e '
const D = require("better-sqlite3");
const db = new D("/data/db/photos.db", { readonly: true });
process.stdout.write(JSON.stringify(db.prepare(process.argv[1]).all()));' "$1" | tr -d '\r'
}

# A write on the live database: prints the last inserted row id.
jg_exec() {
  docker exec "$CONTAINER" node -e '
const D = require("better-sqlite3");
const d = new D("/data/db/photos.db");
d.pragma("busy_timeout = 5000");
const [sql, ...args] = process.argv.slice(1);
const info = d.prepare(sql).run(...args);
console.log(String(info.lastInsertRowid));
d.close();' "$@" | tr -d '\r'
}

jg_event() { # ITEM-JSON (rootQuoteId, quoteId, event, status ... as the fake takes them)
  jg_fake POST /_control/event "$1"
}

jg_sync() {
  req POST /api/joinr/sync "$DPM" '{}'
  expect_status 200 "$1 (first call)"
  req POST /api/joinr/sync "$DPM" '{}'
  expect_status 200 "$1"
  expect_jq '.ok == true' "$1 is ok"
}

jg_intake() { # ROOT FIELD
  jg_sql "SELECT $2 AS v FROM joinr_intake WHERE root_quote_id = '$1'" | jq -r '.[0].v // "null"'
}

jg_notes() { # JAR KIND JOB -> how many notifications of KIND linking to the job page the user has
  req GET "/api/notifications?limit=100" "$1"
  expect_status 200 "notifications"
  jqr "[.rows[] | select(.kind == \"$2\" and .link == \"/job.html?id=$3\")] | length"
}

JG_TAG=$(date +%s)
JG_R1=d4200000-0000-4000-8000-000000000001   # job A, revision 1
JG_Q12=d4200000-0000-4000-8000-000000000012  # job A, revision 2
JG_R2=d4200000-0000-4000-8000-000000000002   # job B, won then not won
JG_R3=d4200000-0000-4000-8000-000000000003   # job C, revision 1 (the older revision)
JG_Q32=d4200000-0000-4000-8000-000000000032  # job C, revision 2
JG_R4=d4200000-0000-4000-8000-000000000004   # job D, revision 1 (cancelled by New revision, reinstated)
JG_Q42=d4200000-0000-4000-8000-000000000042  # job D, revision 2

echo "--- migration 079: the columns ---"
JG_COLS=$(jg_sql "SELECT group_concat(name) AS v FROM pragma_table_info('jobs')" | jq -r '.[0].v')
for c in joinr_quote_id joinr_revision joinr_won_at joinr_applied_at joinr_override_quote_id joinr_override_status joinr_override_by joinr_override_at joinr_override_reason; do
  case ",$JG_COLS," in *",$c,"*) ok ;; *) fail "jobs has no column $c" ;; esac
done

echo "--- start the stand-in Joinr inside the container ---"
docker exec "$CONTAINER" rm -f /data/config/joinr-api-key /data/config/joinr-base-url
if docker exec "$CONTAINER" node -e 'fetch("http://127.0.0.1:4999/_control/requests").then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))' 2>/dev/null; then
  jg_fake POST /_control/stop
  sleep 1
fi
docker cp "$(dirname "$0")/fake-joinr.js" "$CONTAINER":/tmp/fake-joinr.js
docker exec -d "$CONTAINER" node /tmp/fake-joinr.js "$JG_PORT" "$JG_KEY"
jg_up=""
for _ in $(seq 1 30); do
  if docker exec "$CONTAINER" node -e 'fetch("http://127.0.0.1:4999/_control/requests").then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))' 2>/dev/null; then
    jg_up=1
    break
  fi
  sleep 0.5
done
[ -n "$jg_up" ] || fail "the stand-in Joinr did not start"
ok
docker exec "$CONTAINER" sh -c "printf '%s\n' '$JG_BASE_URL' > /data/config/joinr-base-url"
docker exec "$CONTAINER" sh -c "printf '%s\n' '$JG_KEY' > /data/config/joinr-api-key"
jg_exec "UPDATE integration_sync SET cursor = NULL WHERE name = 'joinr'" >/dev/null
jg_exec "DELETE FROM joinr_intake WHERE root_quote_id LIKE 'd4200000-%'" >/dev/null
jg_sync "the first sync stores a position"

# ---------------------------------------------------------------------------------------------------
echo "--- job A: revision 1 won, the job is built from it and is in step ---"
jg_event "{\"rootQuoteId\":\"$JG_R1\",\"quoteId\":\"$JG_R1\",\"revision\":1,\"quoteNumber\":\"CI-JG-$JG_TAG-A\",\"siteAddress\":\"1 JG Guard Street $JG_TAG\",\"clientName\":\"JG Client A\",\"wonAt\":\"2099-03-02T01:00:00Z\",\"valueIncGstCents\":1000000,\"spec\":{\"sheetCount\":10,\"benchtop\":\"stone\"},\"_quote\":true}"
jg_sync "sync revision 1"
expect_eq "$(jg_intake "$JG_R1" state)" "accepted" "revision 1 made a job by itself"
JG_A=$(jg_intake "$JG_R1" job_id)
JG_IA=$(jg_intake "$JG_R1" id)
req GET "/api/job-records/$JG_A" "$ADMIN"
expect_status 200 "GET job A"
expect_jq ".joinrQuoteId == \"$JG_R1\" and .joinrRevision == 1 and (.joinrWonAt | startswith(\"2099-03-02\")) and (.joinrAppliedAt | type) == \"string\"" "the job remembers revision 1 and when it was won"
expect_jq '.joinrGuard.linked == true and .joinrGuard.outOfStep == false and .joinrGuard.reason == null and .joinrGuard.blocked == false and .joinrOutOfStep == false' "in step"
req GET /api/joinr/job/$JG_A "$DPM"
expect_status 200 "the From Joinr record"
expect_jq '.guard.heldRevision == 1 and .guard.outOfStep == false' "it carries the guard state (Job built from revision 1)"
jg_exec "UPDATE jobs SET project_owner_id = ? WHERE id = ?" "$SCHED_ID" "$JG_A" >/dev/null
req POST "/api/job-records/$JG_A/orders" "$ADMIN" '{"supplier":"JG Supplier","description":"JG board 16mm","quantity":4}'
expect_status 201 "an order line on job A"
JG_L1=$(jqr '.id // .order.id')
req POST "/api/job-records/$JG_A/orders" "$ADMIN" '{"supplier":"JG Supplier","description":"JG hinges","quantity":20}'
expect_status 201 "a second order line on job A"
JG_L2=$(jqr '.id // .order.id')
req GET "/api/invoices/job/$JG_A" "$ADMIN"
expect_status 200 "job A's invoices"
JG_DEP=$(jqr '[.[] | select(.kind == "deposit")][0].id')
[ -n "$JG_DEP" ] && [ "$JG_DEP" != "null" ] || fail "job A has no deposit invoice"
req POST "/api/invoices/$JG_DEP/issue" "$ADMIN" '{}'
expect_status 200 "the deposit is issued while the job is in step"
JG_DEP_NO=$(jqr '.number')
JG_DEP_TOTAL=$(jqr '.totalCents')
req POST "/api/job-records/$JG_A/stone" "$DPM" '{}'
expect_status 201 "a stone order on job A"
JG_ST=$(jqr '.id')
req GET "/api/job-records/$JG_A/materials" "$ADMIN"
JG_M1=$(jqr '[.lines[] | select(.ordered == false)][0].id')
[ -n "$JG_M1" ] && [ "$JG_M1" != "null" ] || fail "job A has no Materials line"
JG_SCHED0=$(jg_notes "$SCHED" joinr.out_of_step "$JG_A")
JG_ORDR0=$(jg_notes "$ORDR" joinr.out_of_step "$JG_A")

# ---------------------------------------------------------------------------------------------------
echo "--- revision 2 is won: job A is out of step ---"
jg_event "{\"rootQuoteId\":\"$JG_R1\",\"quoteId\":\"$JG_Q12\",\"revision\":2,\"quoteNumber\":\"CI-JG-$JG_TAG-A\",\"siteAddress\":\"1 JG Guard Street $JG_TAG\",\"clientName\":\"JG Client A\",\"wonAt\":\"2099-03-09T01:00:00Z\",\"valueIncGstCents\":1500000,\"spec\":{\"sheetCount\":14,\"benchtop\":\"stone\"},\"_quote\":{\"boards\":16,\"extraLine\":true}}"
jg_sync "sync revision 2"
expect_eq "$(jg_intake "$JG_R1" quote_id)" "$JG_Q12" "the intake record holds revision 2"
req GET "/api/job-records/$JG_A" "$ADMIN"
expect_jq '.joinrGuard.outOfStep == true and .joinrGuard.reason == "revision" and .joinrGuard.heldRevision == 1 and .joinrGuard.wonRevision == 2 and .joinrGuard.blocked == true and .joinrGuard.override == null' "out of step: revision 2 is won, the job has revision 1"
expect_jq '.valueCents == 1000000 and .joinrRevision == 1' "the job itself is not changed"
expect_jq '.joinrGuard.message | contains("revision 2 is won")' "the message names revision 2"
req GET "/api/job-records?archived=0" "$ADMIN"
expect_jq "[.[] | select(.id == $JG_A)][0] | .joinrOutOfStep == true and .joinrBlocked == true" "the Jobs list (and Pipeline) tag"
expect_eq "$(jg_notes "$SCHED" joinr.out_of_step "$JG_A")" "$((JG_SCHED0 + 1))" "the project manager gets a bell to the job page"
expect_eq "$(jg_notes "$ORDR" joinr.out_of_step "$JG_A")" "$((JG_ORDR0 + 1))" "an order manager (orders.mark_ordered) gets one"
expect_eq "$(jg_notes "$ACCT" joinr.out_of_step "$JG_A")" "0" "accounts (neither) gets none"

echo "--- each blocked action is refused ---"
req PATCH "/api/orders/$JG_L1" "$ADMIN" '{"status":"ordered"}'
expect_status 409 "Mark ordered (one line)"
expect_jq '(.error | contains("revision 2 is won")) and .joinrOutOfStep[0].reason == "revision"' "the refusal says why"
req POST /api/orders/mark-ordered "$ADMIN" "{\"orderIds\":[$JG_L1,$JG_L2]}"
expect_status 409 "Mark ordered (a supplier order)"
expect_jq '.error | contains("Use revision 2")' "it says what to do"
req POST "/api/job-records/$JG_A/materials/to-orders" "$ADMIN" "{\"ids\":[$JG_M1]}"
expect_status 409 "Materials: Add to orders"
req POST "/api/stone/$JG_ST/send" "$DPM" '{}'
expect_status 409 "send the stone order"
expect_jq '.error | contains("Joinr")' "the stone refusal is the guard's"
req POST "/api/invoices/$JG_DEP/sent" "$ADMIN" '{}'
expect_status 409 "Mark sent"
req GET "/api/orders?jobId=$JG_A" "$ADMIN"
expect_jq "[.[] | select(.id == $JG_L1 or .id == $JG_L2) | .status] == [\"to_order\",\"to_order\"]" "nothing was ordered"
req PATCH "/api/orders/$JG_L1" "$ADMIN" '{"notes":"JG still editable"}'
expect_status 200 "editing a line is still allowed"

echo "--- the helper's Mark ordered card is refused too ---"
req GET /api/auth/me "$ADMIN"
JG_ADMIN_ID=$(jqr '.user.id')
JG_CARD=$(jg_exec "INSERT INTO agent_actions (dept, kind, mode, status, payload_json, preview_json, needs_typed, requested_by, created_at) VALUES ('ordering', 'mark_ordered', 'action', 'pending', ?, ?, 1, ?, ?)" \
  "{\"orderIds\":[$JG_L1],\"stockLineIds\":[],\"orderedDate\":null,\"expectedDate\":null,\"supplierRef\":null}" \
  '{"supplier":"JG Supplier","lines":["JG board"],"changes":["Ordered"]}' "$JG_ADMIN_ID" "$(date -u +%Y-%m-%dT%H:%M:%SZ)")
[ -n "$JG_CARD" ] || fail "inserting the helper card failed"
req POST "/api/agents/actions/$JG_CARD/confirm" "$ADMIN" '{"confirmText":"CONFIRM"}'
expect_status 409 "confirming the helper's Mark ordered card"
expect_jq '.error | contains("Joinr")' "the card's refusal is the guard's"
expect_eq "$(jg_sql "SELECT status AS v FROM orders WHERE id = $JG_L1" | jq -r '.[0].v')" "to_order" "the card ordered nothing"

echo "--- Mark reviewed doesn't clear it ---"
req POST "/api/joinr/intake/$JG_IA/acknowledge" "$DPM" '{}'
expect_status 200 "Mark reviewed"
expect_jq '.item.changed == false' "the Changed in Joinr flag clears"
req GET "/api/job-records/$JG_A" "$ADMIN"
expect_jq '.joinrGuard.outOfStep == true and .joinrGuard.blocked == true' "the job is still out of step"

echo "--- Use revision 2 ---"
req GET "/api/job-records/$JG_A/joinr/use-revision" "$ORDR"
expect_status 403 "ordering (no jobs.edit) can't use a revision"
req GET "/api/job-records/$JG_A/joinr/use-revision" "$ADMIN"
expect_status 200 "the preview"
expect_jq ".available == true and .fromRevision == 1 and .toRevision == 2 and .toQuoteId == \"$JG_Q12\" and .valueChanges == true and .needsValue == false and .oldValueCents == 1000000 and .newValueCents == 1500000" "from revision 1 to 2, the value changes"
expect_jq ".issued | length == 1 and .[0].number == \"$JG_DEP_NO\" and .[0].kind == \"deposit\" and .[0].contractValueCents == 1000000" "the issued deposit is listed for the confirm"
req POST "/api/job-records/$JG_A/joinr/use-revision" "$ORDR" '{}'
expect_status 403 "ordering can't press it"
req POST "/api/job-records/$JG_A/joinr/use-revision" "$ADMIN" '{"quoteId":"d4200000-0000-4000-8000-0000000000ff"}'
expect_status 409 "a stale revision is refused"
req POST "/api/job-records/$JG_A/joinr/use-revision" "$ADMIN" "{\"quoteId\":\"$JG_Q12\"}"
expect_status 200 "Use revision 2"
expect_jq '.state.outOfStep == false and .state.blocked == false and .job.joinrOutOfStep == false' "the job is in step"
expect_jq ".job.valueCents == 1500000 and .job.joinrRevision == 2 and .job.joinrQuoteId == \"$JG_Q12\"" "the value and the revision are revision 2's"
expect_jq '(.materials | type) == "object" and (.drawers | type) == "object"' "the Materials and drawers were merged"
expect_eq "$(jg_intake "$JG_R1" changed)" "0" "the Changed in Joinr flag is clear"
req GET "/api/audit?action=job.joinr_revision&entityId=$JG_A&limit=5" "$ADMIN"
expect_jq ".rows[0].before.revision == 1 and .rows[0].after.revision == 2 and .rows[0].before.valueCents == 1000000 and .rows[0].after.valueCents == 1500000 and (.rows[0].after.issuedInvoices == [\"$JG_DEP_NO\"])" "audited: from and to revision, old and new value"
req GET "/api/invoices/$JG_DEP" "$ADMIN"
expect_jq ".invoice.number == \"$JG_DEP_NO\" and .invoice.totalCents == $JG_DEP_TOTAL" "the issued deposit is not changed"
req POST "/api/job-records/$JG_A/joinr/use-revision" "$ADMIN" '{}'
expect_status 409 "a second press: already in step"

echo "--- the blocks lift ---"
req PATCH "/api/orders/$JG_L1" "$ADMIN" '{"status":"ordered"}'
expect_status 200 "Mark ordered now works"
req POST "/api/invoices/$JG_DEP/sent" "$ADMIN" '{}'
expect_status 200 "Mark sent now works"
req POST "/api/stone/$JG_ST/send" "$DPM" '{}'
[ "$STATUS" != "409" ] || fail "stone send still refused: $BODY"
ok

# ---------------------------------------------------------------------------------------------------
echo "--- job B: won, then no longer won in Joinr ---"
jg_event "{\"rootQuoteId\":\"$JG_R2\",\"quoteId\":\"$JG_R2\",\"revision\":1,\"quoteNumber\":\"CI-JG-$JG_TAG-B\",\"siteAddress\":\"2 JG Guard Street $JG_TAG\",\"clientName\":\"JG Client B\",\"valueIncGstCents\":500000}"
jg_sync "sync job B's quote"
JG_B=$(jg_intake "$JG_R2" job_id)
req GET "/api/job-records/$JG_B" "$ADMIN"
expect_jq '.joinrGuard.outOfStep == false' "job B is in step"
jg_event "{\"rootQuoteId\":\"$JG_R2\",\"quoteId\":\"$JG_R2\",\"revision\":1,\"event\":\"unwon\",\"status\":\"ready\",\"wonAt\":null,\"quoteNumber\":\"CI-JG-$JG_TAG-B\",\"siteAddress\":\"2 JG Guard Street $JG_TAG\",\"clientName\":\"JG Client B\",\"valueIncGstCents\":500000}"
jg_sync "sync the un-won"
req GET "/api/job-records/$JG_B" "$ADMIN"
expect_jq '.joinrGuard.outOfStep == true and .joinrGuard.reason == "not_won" and .joinrGuard.joinrStatus == "ready" and .joinrGuard.wonRevision == null and .joinrGuard.blocked == true' "out of step: not won"
expect_jq ".joinrGuard.message | contains(\"isn't won in Joinr (it's ready)\")" "the message says the quote isn't won"
req GET "/api/job-records/$JG_B/joinr/use-revision" "$ADMIN"
expect_jq '.available == false' "no Use revision (nothing new to use)"
req POST "/api/job-records/$JG_B/joinr/use-revision" "$ADMIN" '{}'
expect_status 409 "Use revision is refused when the quote isn't won"
req GET "/api/invoices/job/$JG_B" "$ADMIN"
JG_BDEP=$(jqr '[.[] | select(.kind == "deposit")][0].id')
[ -n "$JG_BDEP" ] && [ "$JG_BDEP" != "null" ] || fail "job B has no deposit invoice"
req POST "/api/invoices/$JG_BDEP/issue" "$ADMIN" '{}'
expect_status 409 "issuing is blocked"
expect_jq ".error | contains(\"isn't won\")" "the issue refusal says why"

echo "--- the admin override ---"
req POST "/api/job-records/$JG_B/joinr/override" "$DPM" '{"reason":"no"}'
expect_status 403 "design_pm (no users.admin) can't override"
req POST "/api/job-records/$JG_B/joinr/override" "$ADMIN" '{"reason":"   "}'
expect_status 400 "a reason is required"
req POST "/api/job-records/$JG_B/joinr/override" "$ADMIN" "{\"reason\":\"$(printf 'x%.0s' $(seq 1 301))\"}"
expect_status 400 "301 characters is too long"
req POST "/api/job-records/$JG_A/joinr/override" "$ADMIN" '{"reason":"JG"}'
expect_status 409 "a job in step has nothing to override"
req POST "/api/job-records/$JG_B/joinr/override" "$ADMIN" '{"reason":"JG client signed a paper variation"}'
expect_status 200 "the admin goes ahead anyway"
expect_jq '.state.outOfStep == true and .state.blocked == false and .state.override.reason == "JG client signed a paper variation" and (.state.override.name | type) == "string"' "still out of step, not blocked, the override shown"
req GET "/api/audit?action=job.joinr_override&entityId=$JG_B&limit=5" "$ADMIN"
expect_jq '.rows[0].after.reason == "JG client signed a paper variation" and .rows[0].after.why == "not_won" and .rows[0].after.status == "ready"' "audited with the reason"
req POST "/api/invoices/$JG_BDEP/issue" "$ADMIN" '{}'
expect_status 200 "issuing works under the override"
echo "--- the next Joinr change puts the block back ---"
jg_event "{\"rootQuoteId\":\"$JG_R2\",\"quoteId\":\"$JG_R2\",\"revision\":1,\"event\":\"changed\",\"status\":\"sent\",\"wonAt\":null,\"quoteNumber\":\"CI-JG-$JG_TAG-B\",\"siteAddress\":\"2 JG Guard Street $JG_TAG\",\"clientName\":\"JG Client B\",\"valueIncGstCents\":500000}"
jg_sync "sync the change to sent"
req GET "/api/job-records/$JG_B" "$ADMIN"
expect_jq '.joinrGuard.joinrStatus == "sent" and .joinrGuard.override == null and .joinrGuard.blocked == true' "the override no longer holds"

# ---------------------------------------------------------------------------------------------------
echo "--- job C: an older revision's event can't replace the won one ---"
jg_event "{\"rootQuoteId\":\"$JG_R3\",\"quoteId\":\"$JG_R3\",\"revision\":1,\"quoteNumber\":\"CI-JG-$JG_TAG-C\",\"siteAddress\":\"3 JG Guard Street $JG_TAG\",\"clientName\":\"JG Client C\",\"valueIncGstCents\":300000}"
jg_sync "sync job C revision 1"
JG_C=$(jg_intake "$JG_R3" job_id)
jg_event "{\"rootQuoteId\":\"$JG_R3\",\"quoteId\":\"$JG_Q32\",\"revision\":2,\"quoteNumber\":\"CI-JG-$JG_TAG-C\",\"siteAddress\":\"3 JG Guard Street $JG_TAG\",\"clientName\":\"JG Client C\",\"valueIncGstCents\":350000}"
jg_sync "sync job C revision 2 won"
JG_SEEN=$(jg_intake "$JG_R3" last_seen_at)
jg_event "{\"rootQuoteId\":\"$JG_R3\",\"quoteId\":\"$JG_R3\",\"revision\":1,\"event\":\"changed\",\"status\":\"sent\",\"standing\":\"superseded\",\"wonAt\":null,\"quoteNumber\":\"CI-JG-$JG_TAG-C\",\"siteAddress\":\"3 JG Guard Street $JG_TAG\",\"clientName\":\"JG Client C\",\"valueIncGstCents\":300000}"
jg_sync "sync revision 1's late won-to-sent"
expect_eq "$(jg_intake "$JG_R3" quote_id)" "$JG_Q32" "the record still holds revision 2"
expect_eq "$(jg_intake "$JG_R3" joinr_status)" "won" "and it is still won"
[ "$(jg_intake "$JG_R3" last_seen_at)" != "$JG_SEEN" ] || fail "the older event was not recorded as seen"
ok
req GET "/api/job-records/$JG_C" "$ADMIN"
expect_jq '.joinrGuard.reason == "revision" and .joinrGuard.wonRevision == 2' "job C is out of step only because revision 2 is won (not 'not won')"
jg_event "{\"rootQuoteId\":\"$JG_R3\",\"quoteId\":\"$JG_Q32\",\"revision\":2,\"event\":\"deleted\",\"status\":\"won\",\"deletedAt\":\"2099-03-10T01:00:00Z\",\"quoteNumber\":\"CI-JG-$JG_TAG-C\",\"siteAddress\":\"3 JG Guard Street $JG_TAG\",\"clientName\":\"JG Client C\",\"valueIncGstCents\":350000}"
jg_sync "sync the held revision's deletion"
req GET "/api/job-records/$JG_C" "$ADMIN"
expect_jq '.joinrGuard.reason == "not_won" and .joinrGuard.joinrStatus == "deleted"' "a deleted event for the held revision still counts"

# ---------------------------------------------------------------------------------------------------
echo "--- job D: Joinr's New revision cancels the won version (status cancelled), then reinstated ---"
JG_DQ="CI-JG-$JG_TAG-D"
jg_dq() { # EVENT STATUS QUOTE_ID REVISION [EXTRA FIELDS] -> the item
  printf '{"rootQuoteId":"%s","quoteId":"%s","revision":%s,"event":"%s","status":"%s","quoteNumber":"%s","siteAddress":"4 JG Guard Street %s","clientName":"JG Client D","valueIncGstCents":400000%s}'     "$JG_R4" "$3" "$4" "$1" "$2" "$JG_DQ" "$JG_TAG" "${5:-}"
}
jg_event "$(jg_dq won won "$JG_R4" 1)"
jg_sync "sync job D revision 1"
JG_D=$(jg_intake "$JG_R4" job_id)
JG_ID4=$(jg_intake "$JG_R4" id)
req GET "/api/job-records/$JG_D" "$ADMIN"
expect_jq '.joinrGuard.outOfStep == false' "job D is in step"
jg_event "$(jg_dq unwon cancelled "$JG_R4" 1 ',"standing":"superseded","wonAt":null')"
jg_sync "sync the unwon item with status cancelled"
expect_eq "$(jg_intake "$JG_R4" joinr_status)" "cancelled" "it was taken (status cancelled stored), not skipped"
expect_eq "$(jg_intake "$JG_R4" state)" "accepted" "the record stays accepted"
expect_eq "$(jg_intake "$JG_R4" changed)" "1" "and is flagged Changed in Joinr"
req GET "/api/notifications?limit=100" "$DPM"
expect_jq "[.rows[] | select(.kind == \"joinr.changed\" and .link == \"/intake.html?item=$JG_ID4\")][0].body | contains(\"revised in Joinr (this version was cancelled)\")" "the Changed in Joinr alert says the quote was revised"
req GET "/api/job-records/$JG_D" "$ADMIN"
expect_jq '.joinrGuard.reason == "not_won" and .joinrGuard.joinrStatus == "cancelled" and .joinrGuard.blocked == true' "job D is blocked (case B)"
expect_jq '.joinrGuard.message | contains("revised in Joinr (this version was cancelled)")' "the banner says the quote was revised"
req GET "/api/invoices/job/$JG_D" "$ADMIN"
JG_DDEP=$(jqr '[.[] | select(.kind == "deposit")][0].id')
req POST "/api/invoices/$JG_DDEP/issue" "$ADMIN" '{}'
expect_status 409 "issuing is blocked while the version is cancelled"
expect_jq '.error | contains("revised in Joinr")' "the refusal says the quote was revised"
jg_event "$(jg_dq won won "$JG_R4" 1)"
jg_sync "sync Reinstate as won (a won item, same revision)"
req GET "/api/job-records/$JG_D" "$ADMIN"
expect_jq '.joinrGuard.outOfStep == false and .joinrGuard.blocked == false and .joinrGuard.joinrStatus == "won"' "reinstated: back in step"
jg_event "$(jg_dq unwon cancelled "$JG_R4" 1 ',"standing":"superseded","wonAt":null')"
jg_event "$(jg_dq won won "$JG_Q42" 2)"
jg_sync "sync New revision again, then revision 2 won"
expect_eq "$(jg_intake "$JG_R4" quote_id)" "$JG_Q42" "the record holds revision 2"
req GET "/api/job-records/$JG_D" "$ADMIN"
expect_jq '.joinrGuard.reason == "revision" and .joinrGuard.wonRevision == 2 and .joinrGuard.heldRevision == 1 and .joinrGuard.blocked == true' "a new revision won: case A (Use revision 2)"

# ---------------------------------------------------------------------------------------------------
echo "--- migration 079's one-off fill, on a copy of the database ---"
# Job A's record is not flagged (Use revision cleared it); job C's is (Changed in Joinr). On a copy, both
# jobs lose their revision and the migration's UPDATE runs again: A gets its record's revision, C stays empty.
JG_FILL=$(docker exec "$CONTAINER" node -e '
const D = require("better-sqlite3");
const fs = require("fs");
const [live, copy, a, c] = process.argv.slice(1);
try { fs.unlinkSync(copy); } catch (_) {}
const d = new D(live);
d.prepare("VACUUM INTO ?").run(copy);
d.close();
const x = new D(copy);
const sql = fs.readFileSync("db/migrations/079_joinr_guard.sql", "utf8");
const upd = sql.slice(sql.indexOf("UPDATE jobs"));
x.prepare("UPDATE jobs SET joinr_quote_id = NULL, joinr_revision = NULL, joinr_won_at = NULL, joinr_applied_at = NULL WHERE id IN (?, ?)").run(Number(a), Number(c));
x.exec(upd);
const rows = x.prepare("SELECT id, joinr_quote_id AS q, joinr_revision AS r, joinr_won_at AS w FROM jobs WHERE id IN (?, ?) ORDER BY id").all(Number(a), Number(c));
x.close();
fs.unlinkSync(copy);
process.stdout.write(JSON.stringify(rows));' /data/db/photos.db /data/db/jg-fill-check.db "$JG_A" "$JG_C" | tr -d '\r') || fail "the fill check failed: $JG_FILL"
printf '%s' "$JG_FILL" | jq -e ".[] | select(.id == $JG_A) | .q == \"$JG_Q12\" and .r == 2 and (.w | startswith(\"2099-03-09\"))" >/dev/null \
  || fail "an unflagged record's revision is filled in: $JG_FILL"
ok
printf '%s' "$JG_FILL" | jq -e ".[] | select(.id == $JG_C) | .q == null and .r == null" >/dev/null \
  || fail "a flagged record's job is left empty (out of step): $JG_FILL"
ok

echo "--- the page parts ---"
req GET /job.html "$ADMIN"
case $BODY in *'id="joinrGuard"'*'jobguard.js'*) ok ;; *) fail "job.html has no joinrGuard banner or jobguard.js" ;; esac
req GET /jobguard.js "$ADMIN"
case $BODY in *'Go ahead anyway'*'/joinr/use-revision'*'/joinr/override'*) ok ;; *) fail "jobguard.js lacks its buttons" ;; esac

# --- tidy up ---------------------------------------------------------------------------------------
echo "--- tidy up: stop the stand-in and remove the Joinr set-up ---"
jg_fake POST /_control/stop
docker exec "$CONTAINER" rm -f /data/config/joinr-api-key /data/config/joinr-base-url
req GET /api/joinr/status "$DPM"
expect_status 200 "status after the tidy-up"
expect_jq '.configured == false' "Joinr is no longer set up"
