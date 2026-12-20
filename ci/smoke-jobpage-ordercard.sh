# The Send to order card popup (0.2.44, lib/ordercard.js, docs/how-to-orders-materials.md; Todd's decisions
# 2026-12-10). Sourced by ci/smoke.sh after the jobpage-lanes suite, so it shares that script's helpers (step,
# req, expect_status, expect_jq, expect_eq, jqr, create_user, login, own_password, new_jar, fail, ok), the cookie
# jars ($ADMIN $DPM design_pm, $ORDR ordering, $SCHED, $SHOW), $BASE, $WORK and $CONTAINER. No shebang and no
# `set`: the caller owns both. Made-up names only (tagged OC). No stand-in Joinr: every job here is typed.
#
# Covered: who can open, save and send; the colour rule in all five sections and none of the others; every
# refusal, with everything rolled back; Save on incomplete lines; unit and brand kept but out of the order
# text, the number in the Qty; a resend (changed, added, unticked, ticked again, cancelled on Orders); ordered, received and
# stock-covered lines locked and never holding anything up; a list or an order line changed by someone else;
# the deposit, the stage and the board place once only; the pages.

# ============================================================================
step "jobpage-ordercard. Send to order card: one save, the colour rule, resends"
# ============================================================================

OC_TAG="OC$(date +%s)"

oc_sql() { # read-only SQL -> rows as JSON
  docker exec "$CONTAINER" node -e '
const D = require("better-sqlite3");
const db = new D("/data/db/photos.db", { readonly: true });
const [sql, ...args] = process.argv.slice(1);
process.stdout.write(JSON.stringify(db.prepare(sql).all(...args)));' "$@" | tr -d '\r'
}
oc_n() { oc_sql "$@" | jq -r '.[0] | to_entries[0].value'; }
oc_revs() { oc_n "SELECT COUNT(*) AS n FROM project_order_lists WHERE job_id = ?" "$1"; }
oc_orders() { oc_n "SELECT COUNT(*) AS n FROM orders WHERE job_id = ? AND deleted_at IS NULL" "$1"; }
oc_lines() { oc_n "SELECT COUNT(*) AS n FROM job_materials WHERE job_id = ? AND removed_at IS NULL" "$1"; }
oc_deposits() { oc_n "SELECT COUNT(*) AS n FROM invoices WHERE job_id = ? AND kind = 'deposit'" "$1"; }
oc_bells() { oc_n "SELECT COUNT(*) AS n FROM notifications WHERE entity_type = 'job' AND entity_id = ? AND (title LIKE 'Order list for%' OR title LIKE 'Order card for%')" "$1"; }

oc_job() { # NAME -> OC_ID
  req POST /api/job-records "$DPM" "{\"name\":\"$OC_TAG $1\",\"stage\":\"won\",\"valueCents\":1000000}"
  expect_status 201 "job $1"
  OC_ID=$(jqr '.id')
}
oc_line() { # JOB SECTION NAME [json fields] -> OC_LID
  local extra=${4:-"{}"}
  req POST "/api/job-records/$1/materials" "$DPM" \
    "$(jq -nc --arg s "$2" --arg n "$OC_TAG $3" --argjson e "$extra" '{section:$s,name:$n} + $e')"
  expect_status 201 "line $3"
  OC_LID=$(jqr '.id')
}
oc_open() { # JOB [JAR]: opens the popup; keeps what it must send back in OC_BASE
  req GET "/api/job-records/$1/order-card" "${2:-$DPM}"
  expect_status 200 "open the popup"
  OC_BASE=$(printf '%s' "$BODY" | jq -c '{fingerprint, seen: [.lines[] | {id, state, orderId}]}')
}
oc_save() { # JOB JSON [JAR]: posts OC_BASE + JSON
  req POST "/api/job-records/$1/order-card" "${3:-$DPM}" "$(jq -nc --argjson b "$OC_BASE" --argjson p "$2" '$b + $p')"
}
oc_desc() { # LINE ID -> "its order line's text | its Qty"
  oc_sql "SELECT o.description AS d, o.quantity AS q FROM orders o JOIN job_materials m ON m.order_id = o.id WHERE m.id = ? AND o.deleted_at IS NULL" "$1"     | jq -r '.[0] | if . == null then "none" else "\(.d) | \(if .q == null then "blank" else .q end)" end'
}

echo "--- who can open it ---"
oc_job "main"; OC_J=$OC_ID
OC_DEP0=$(oc_deposits "$OC_J")
oc_line "$OC_J" boards "Board 16mm" '{"qty":12,"unit":"sheets","brand":"Polytec","supplier":"OC Boards Co"}'; OC_BOARD=$OC_LID
oc_line "$OC_J" hardware "Hinge" '{"qty":24,"unit":"each","brand":"Blum","code":"71B3550","supplier":"OC Hardware Co"}'; OC_HINGE=$OC_LID
oc_line "$OC_J" edging "Edging 1mm ABS" '{"qty":120,"unit":"m"}'; OC_EDGE=$OC_LID
oc_line "$OC_J" other "Left out" '{"qty":1,"supplier":"OC Other Co"}'; OC_OUT=$OC_LID
req PATCH "/api/job-records/$OC_J/materials/$OC_OUT" "$DPM" '{"skipOrder":true}'
expect_status 200 "leave one line out"
req GET "/api/job-records/$OC_J/order-card"
expect_status 401 "logged out"
req GET "/api/job-records/$OC_J/order-card" "$SHOW"
expect_status 403 "showroom"
req GET "/api/job-records/$OC_J/order-card" "$ORDR"
expect_status 403 "ordering has no jobs.edit: as before, it cannot send a job's list"
req GET "/api/job-records/999999/order-card" "$DPM"
expect_status 404 "no such job"
oc_open "$OC_J"
expect_jq '(.lines | length) == 4 and (.lines | all(.state == "unsent" and .orderId == null and .cancelled == false)) and .sent == false and .stageOk == true and .can.send == true and .requestedInstallDate == null' "every line, the left-out one too"
expect_jq "[.lines[] | select(.send == false) | .id] == [$OC_OUT]" "the left-out line opens unticked"
expect_jq '.colourSections == ["boards","edging","doors","benchtop","handles"]' "the sections that need a colour"
expect_jq '.lines[0] | (has("unit") or has("brand")) | not' "no unit or brand in the popup"

echo "--- Save alone stores incomplete lines and sends nothing ---"
oc_save "$OC_J" "{\"send\":false,\"lines\":[{\"id\":$OC_EDGE,\"notes\":\"Kitchen\",\"qty\":130}],\"added\":[{\"name\":\"$OC_TAG Added\",\"qty\":2}]}"
expect_status 200 "Save with no colours, a missing supplier and no install date"
expect_jq '.saved == true and .sent == null and .takenOff == 0' "nothing sent"
expect_eq "$(oc_revs "$OC_J") $(oc_orders "$OC_J")" "0 0" "no revision, no order lines"
req GET "/api/job-records/$OC_J/materials" "$DPM"
expect_jq "(.lines[] | select(.id == $OC_EDGE) | .notes == \"Kitchen\" and .qty == 130 and .unit == \"m\") and (.lines[] | select(.name == \"$OC_TAG Added\") | .section == \"other\" and .qty == 2 and .origin == \"typed\")" "both stored; the new line is under Other"
OC_ADDED=$(jqr ".lines[] | select(.name == \"$OC_TAG Added\") | .id")

echo "--- what holds up sending, each refusal rolling back the edits with it ---"
oc_open "$OC_J"
OC_N0=$(oc_lines "$OC_J")
oc_save "$OC_J" "{\"send\":true,\"requestedInstallDate\":\"2031-05-06\",\"lines\":[{\"id\":$OC_BOARD,\"finish\":\"Matt\"}],\"added\":[{\"name\":\"$OC_TAG Never\",\"qty\":1,\"supplier\":\"X\"}]}"
expect_status 400 "colours, a supplier missing"
expect_jq '.error | endswith("before sending")' "it says before sending"
expect_jq "(.error | test(\"colour\")) and (.error | test(\"supplier\")) and (.problems | map(.id) | sort) == ([$OC_BOARD,$OC_EDGE,$OC_ADDED] | sort)" "the three lines are named"
expect_eq "$(oc_revs "$OC_J") $(oc_orders "$OC_J") $(oc_lines "$OC_J")" "0 0 $OC_N0" "no revision, no order lines, the added line gone too"
expect_eq "$(oc_sql "SELECT m.finish AS f, j.requested_install_date AS d FROM job_materials m JOIN jobs j ON j.id = m.job_id WHERE m.id = ?" "$OC_BOARD" | jq -c '.[0]')" '{"f":null,"d":null}' "the finish and the install date went with it"
OC_FILL="{\"id\":$OC_BOARD,\"colour\":\"Natural Oak\"},{\"id\":$OC_EDGE,\"colour\":\"Natural Oak\",\"supplier\":\"OC Boards Co\"},{\"id\":$OC_ADDED,\"supplier\":\"OC Other Co\"}"
oc_save "$OC_J" "{\"send\":true,\"lines\":[$OC_FILL]}"
expect_status 400 "no install date"
expect_jq '.error | test("requested install date")' "it says so"
oc_save "$OC_J" "{\"send\":true,\"requestedInstallDate\":\"2031-02-30\",\"lines\":[$OC_FILL]}"
expect_status 400 "not a real date"
oc_save "$OC_J" "{\"send\":true,\"requestedInstallDate\":\"2031-05-06\",\"lines\":[{\"id\":$OC_BOARD,\"colour\":\"Natural Oak\",\"qty\":0},{\"id\":$OC_EDGE,\"send\":false},{\"id\":$OC_ADDED,\"send\":false}]}"
expect_status 400 "a quantity of nothing"
expect_jq '.problems[0].missing == ["quantity"]' "needs a quantity"
oc_save "$OC_J" "{\"send\":true,\"requestedInstallDate\":\"2031-05-06\",\"lines\":[{\"id\":$OC_BOARD,\"send\":false},{\"id\":$OC_HINGE,\"send\":false},{\"id\":$OC_EDGE,\"send\":false},{\"id\":$OC_ADDED,\"send\":false}]}"
expect_status 400 "nothing ticked"
oc_save "$OC_J" "{\"send\":false,\"lines\":[{\"id\":$OC_BOARD,\"name\":\"\"}]}"
expect_status 400 "a line needs its item"
expect_jq ".error | startswith(\"$OC_TAG Board 16mm: \")" "the refusal names the line"
oc_save "$OC_J" "{\"send\":false,\"lines\":[{\"id\":999999,\"qty\":1}]}"
expect_status 404 "a line of no job"
oc_save "$OC_J" '{"send":false,"lines":"x"}'
expect_status 400 "lines must be a list"
expect_eq "$(oc_revs "$OC_J") $(oc_orders "$OC_J")" "0 0" "still nothing sent"

echo "--- jobs.edit without orders.edit: Save, not send ---"
create_user ocje "CI OC Jobs Edit" "Tmp-Oc-Je-Passw0rd-1" design_pm
OC_JE_ID=$CREATED_ID
req PUT "/api/users/$OC_JE_ID/overrides/orders.edit" "$ADMIN" '{"effect":"revoke"}'
expect_status 200 "revoke orders.edit"
OC_JE="$WORK/jar-ocje"
new_jar "$OC_JE"
login "$OC_JE" ocje "Tmp-Oc-Je-Passw0rd-1"
expect_status 200 "login"
own_password "$OC_JE" "Tmp-Oc-Je-Passw0rd-1" "Oc-Je-Passw0rd-1"
oc_open "$OC_J" "$OC_JE"
expect_jq '.can.send == false' "can open it, cannot send"
oc_save "$OC_J" "{\"send\":false,\"lines\":[{\"id\":$OC_BOARD,\"finish\":\"Matt\"}]}" "$OC_JE"
expect_status 200 "Save works"
oc_open "$OC_J" "$OC_JE"
oc_save "$OC_J" "{\"send\":true,\"requestedInstallDate\":\"2031-05-06\",\"lines\":[$OC_FILL]}" "$OC_JE"
expect_status 403 "Save & send does not"
expect_eq "$(oc_revs "$OC_J") $(oc_sql "SELECT colour FROM job_materials WHERE id = ?" "$OC_BOARD" | jq -r '.[0].colour')" "0 null" "and nothing was saved"

echo "--- Save & send: the first send ---"
OC_BELL0=$(oc_bells "$OC_J")
oc_open "$OC_J"
oc_save "$OC_J" "{\"send\":true,\"requestedInstallDate\":\"2031-05-06\",\"lines\":[$OC_FILL]}"
expect_status 200 "sent in one go"
expect_jq '.sent.revision == "A" and .sent.first == true and .sent.created == 4 and .sent.updated == 0 and .sent.removed == 0 and .sent.suppliers == ["OC Boards Co","OC Hardware Co","OC Other Co"] and .sent.stageMoved == true' "revision A, four order lines, the job moves to Ordering"
expect_eq "$(oc_desc "$OC_EDGE")" "$OC_TAG Edging 1mm ABS, Natural Oak | 130" "the edging's order text has no unit, and its number is the Qty"
expect_eq "$(oc_desc "$OC_BOARD")" "$OC_TAG Board 16mm, Natural Oak, Matt | 12" "the board's: no unit or brand"
expect_eq "$(oc_desc "$OC_HINGE")" "$OC_TAG Hinge, 71B3550 | 24" "the hinge's: its code, no brand"
expect_eq "$(oc_sql "SELECT brand, unit FROM job_materials WHERE id = ?" "$OC_BOARD" | jq -c '.[0]')" '{"brand":"Polytec","unit":"sheets"}' "the stored brand and unit are untouched"
OC_DEP1=$(oc_deposits "$OC_J")
OC_ROWS1=$(oc_n "SELECT COUNT(*) AS n FROM week_rows WHERE job_id = ?" "$OC_J")
OC_MOVES1=$(oc_n "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'job.ordering' AND entity_id = ?" "$OC_J")
expect_eq "$OC_DEP1 $OC_ROWS1" "1 1" "one deposit, one board row"
[ "$(oc_bells "$OC_J")" -gt "$OC_BELL0" ] || fail "the order managers were not told"
ok
req GET "/api/job-records/$OC_J" "$DPM"
expect_jq '.requestedInstallDate == "2031-05-06" and .sentToOrderingAt != null' "the install date is stored; sent"

echo "--- nothing changed: nothing to send ---"
oc_open "$OC_J"
expect_jq "([.lines[] | select(.state == \"to_order\")] | length) == 4 and .sent == true and .changed == false" "four lines still To order, editable"
oc_save "$OC_J" '{"send":true,"lines":[]}'
expect_status 409 "nothing on the card has changed"
expect_eq "$(oc_revs "$OC_J")" "1" "no new revision"

echo "--- someone else changed something while the popup was open ---"
OC_BELL1=$(oc_bells "$OC_J")
oc_open "$OC_J"
OC_OB=$(printf '%s' "$BODY" | jq -r ".lines[] | select(.id == $OC_BOARD) | .orderId")
req PATCH "/api/orders/$OC_OB" "$ORDR" '{"status":"ordered"}'
expect_status 200 "ordering marks the board ordered"
oc_save "$OC_J" "{\"send\":true,\"lines\":[{\"id\":$OC_HINGE,\"qty\":30}]}"
expect_status 409 "the whole save is refused"
expect_jq ".stale == true and .moved == [$OC_BOARD] and (.error | startswith(\"$OC_TAG Board 16mm has been marked ordered\"))" "and names the line"
expect_eq "$(oc_sql "SELECT qty FROM job_materials WHERE id = ?" "$OC_HINGE" | jq -r '.[0].qty') $(oc_desc "$OC_HINGE")" "24 $OC_TAG Hinge, 71B3550 | 24" "the hinge was not saved either"
oc_open "$OC_J"
expect_jq ".lines[] | select(.id == $OC_BOARD) | .state == \"ordered\"" "opened again: the board is locked"
req PATCH "/api/job-records/$OC_J/materials/$OC_OUT" "$DPM" '{"notes":"Changed by someone"}'
expect_status 200 "someone edits another line"
oc_save "$OC_J" "{\"send\":false,\"lines\":[{\"id\":$OC_HINGE,\"qty\":30}]}"
expect_status 409 "the fingerprint no longer matches"
expect_jq '.stale == true and .moved == [] and (.error | test("Someone else changed this list"))' "and says so"

echo "--- a resend: one changed, one unticked, one added; the ordered line locked ---"
oc_open "$OC_J"
oc_save "$OC_J" "{\"send\":false,\"lines\":[{\"id\":$OC_BOARD,\"colour\":\"Black\"}]}"
expect_status 409 "an ordered line can't be changed"
OC_O_HINGE=$(oc_n "SELECT order_id AS n FROM job_materials WHERE id = ?" "$OC_HINGE")
OC_O_EDGE=$(oc_n "SELECT order_id AS n FROM job_materials WHERE id = ?" "$OC_EDGE")
OC_O_ADDED=$(oc_n "SELECT order_id AS n FROM job_materials WHERE id = ?" "$OC_ADDED")
OC_U_ADDED=$(oc_sql "SELECT updated_at AS u, description AS d FROM orders WHERE id = ?" "$OC_O_ADDED")
OC_BOARD0=$(oc_sql "SELECT * FROM orders WHERE id = ?" "$OC_OB")
oc_save "$OC_J" "{\"send\":true,\"lines\":[{\"id\":$OC_HINGE,\"qty\":30,\"notes\":\"Soft close\",\"supplier\":\"OC Other Co\"},{\"id\":$OC_EDGE,\"send\":false}],\"added\":[{\"section\":\"hardware\",\"name\":\"$OC_TAG Kickboard clips\",\"qty\":40,\"supplier\":\"OC Hardware Co\"}]}"
expect_status 200 "Save & send again"
expect_jq '.sent.revision == "B" and .sent.first == false and .sent.created == 1 and .sent.updated == 1 and .sent.removed == 1 and .takenOff == 1 and .sent.stageMoved == false and .sent.depositDue == false and .sent.boardWeek == null' "revision B: one added, one changed, one taken off"
expect_eq "$(oc_n "SELECT order_id AS n FROM job_materials WHERE id = ?" "$OC_HINGE")" "$OC_O_HINGE" "the hinge keeps its order line"
expect_eq "$(oc_sql "SELECT supplier, description, quantity, notes, status FROM orders WHERE id = ?" "$OC_O_HINGE" | jq -c '.[0]')" "{\"supplier\":\"OC Other Co\",\"description\":\"$OC_TAG Hinge, 71B3550\",\"quantity\":30,\"notes\":\"Soft close\",\"status\":\"to_order\"}" "updated in place"
expect_eq "$(oc_n "SELECT (deleted_at IS NOT NULL) AS n FROM orders WHERE id = ?" "$OC_O_EDGE")" "1" "the unticked edging's order line is soft-deleted"
expect_eq "$(oc_sql "SELECT order_id, skip_order, skip_reason FROM job_materials WHERE id = ?" "$OC_EDGE" | jq -c '.[0]')" '{"order_id":null,"skip_order":1,"skip_reason":"person"}' "and the line is left out by a person"
expect_eq "$(oc_sql "SELECT updated_at AS u, description AS d FROM orders WHERE id = ?" "$OC_O_ADDED")" "$OC_U_ADDED" "a line that did not change was not written"
expect_eq "$(oc_sql "SELECT * FROM orders WHERE id = ?" "$OC_OB")" "$OC_BOARD0" "the ordered line was not touched"
req GET "/api/audit?action=order.update&entityId=$OC_O_HINGE&limit=5" "$ADMIN"
expect_jq '.total >= 1' "the order line's change is audited as an order edit"
expect_eq "$(oc_deposits "$OC_J") $(oc_n "SELECT COUNT(*) AS n FROM week_rows WHERE job_id = ?" "$OC_J") $(oc_n "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'job.ordering' AND entity_id = ?" "$OC_J")" "$OC_DEP1 $OC_ROWS1 $OC_MOVES1" "no second deposit, board row or stage move"
[ "$(oc_bells "$OC_J")" -gt "$OC_BELL1" ] || fail "the order managers were not told of the change"
ok
req GET "/api/job-records/$OC_J/project" "$DPM"
expect_jq '(.orderList.revisions | map(.revision)) == ["A","B"] and .orderList.changed == false' "the revision history carries on"

echo "--- ticking it again makes a new order line; ordering's own edit to a line is kept ---"
req PATCH "/api/orders/$OC_O_HINGE" "$ADMIN" '{"notes":"Ring first"}'
expect_status 200 "someone changes the hinge's note on Orders"
oc_open "$OC_J"
oc_save "$OC_J" "{\"send\":true,\"lines\":[{\"id\":$OC_EDGE,\"send\":true},{\"id\":$OC_HINGE,\"qty\":32}]}"
expect_status 200 "tick the edging again"
expect_jq '.sent.revision == "C" and .sent.created == 1 and .sent.updated == 1' "one added, one changed"
[ "$(oc_n "SELECT order_id AS n FROM job_materials WHERE id = ?" "$OC_EDGE")" != "$OC_O_EDGE" ] || fail "the edging reused its deleted order line"
ok
expect_eq "$(oc_sql "SELECT description, quantity, notes FROM orders WHERE id = ?" "$OC_O_HINGE" | jq -c '.[0]')" "{\"description\":\"$OC_TAG Hinge, 71B3550\",\"quantity\":32,\"notes\":\"Ring first\"}" "only the quantity changed on the order line"

echo "--- Save alone after a send: kept for the next Save & send ---"
oc_open "$OC_J"
oc_save "$OC_J" "{\"send\":false,\"lines\":[{\"id\":$OC_EDGE,\"colour\":\"Black\"}]}"
expect_status 200 "Save a colour on a sent line"
expect_eq "$(oc_desc "$OC_EDGE")" "$OC_TAG Edging 1mm ABS, Natural Oak | 130" "the card does not change on Save"
oc_open "$OC_J"
expect_jq '.changed == true' "the popup knows the card is behind"
oc_save "$OC_J" '{"send":true,"lines":[]}'
expect_status 200 "Save & send with nothing more typed"
expect_jq '.sent.updated == 1 and .sent.created == 0' "the saved change goes out"
expect_eq "$(oc_desc "$OC_EDGE")" "$OC_TAG Edging 1mm ABS, Black | 130" "the card matches"

echo "--- without orders.edit a sent line can't be taken off ---"
oc_open "$OC_J" "$OC_JE"
oc_save "$OC_J" "{\"send\":false,\"lines\":[{\"id\":$OC_HINGE,\"send\":false}]}" "$OC_JE"
expect_status 403 "refused"
expect_jq ".error | startswith(\"$OC_TAG Hinge is on the order card\")" "and says why"

echo "--- an order line cancelled on Orders ---"
oc_open "$OC_J"
OC_EARLY=$OC_BASE
req POST "/api/orders/$OC_O_HINGE/cancel" "$ORDR" '{}'
expect_status 200 "ordering cancels the hinge"
oc_save "$OC_J" "{\"send\":true,\"lines\":[{\"id\":$OC_HINGE,\"qty\":40}]}"
expect_status 409 "cancelled since it was opened"
expect_jq ".moved == [$OC_HINGE]" "named"
oc_open "$OC_J"
expect_jq ".lines[] | select(.id == $OC_HINGE) | .cancelled == true and .state == \"unsent\" and .send == true" "reopened: it was cancelled, and is ticked"
oc_save "$OC_J" '{"send":true,"lines":[]}'
expect_status 200 "Save & send puts it back on the card"
expect_jq '.sent.created == 1' "a new order line"
OC_BASE=$OC_EARLY
oc_save "$OC_J" '{"send":false,"lines":[]}'
expect_status 409 "a popup opened before all that is refused"

echo "--- locked lines never hold up sending ---"
req PATCH "/api/job-records/$OC_J/materials/$OC_HINGE" "$DPM" '{"code":""}'
docker exec "$CONTAINER" node -e '
const D = require("better-sqlite3"); const d = new D("/data/db/photos.db"); d.pragma("busy_timeout = 5000");
d.prepare("UPDATE job_materials SET colour = NULL, supplier = NULL WHERE id = ?").run(Number(process.argv[1]));' "$OC_BOARD"
oc_open "$OC_J"
oc_save "$OC_J" "{\"send\":true,\"lines\":[{\"id\":$OC_ADDED,\"qty\":3}]}"
expect_status 200 "the ordered board has no colour or supplier on its line (an old line), and nothing is held up"
req PATCH "/api/orders/$OC_OB" "$ORDR" '{"status":"received"}'
expect_status 200 "the board comes in"
oc_open "$OC_J"
expect_jq ".lines[] | select(.id == $OC_BOARD) | .state == \"received\"" "received: locked"

echo "--- the number is the Qty (Todd 2026-12-10): old lines, decimals, edits made on Orders ---"
oc_job "old wording"; OC_W=$OC_ID
oc_open "$OC_W"
oc_save "$OC_W" "{\"send\":true,\"requestedInstallDate\":\"2031-05-06\",\"added\":[$(for n in A B C D E F; do printf '{\"section\":\"boards\",\"name\":\"%s W%s\",\"qty\":12,\"supplier\":\"OC Boards Co\",\"colour\":\"White\"},' "$OC_TAG" "$n"; done){\"section\":\"edging\",\"name\":\"$OC_TAG Tape\",\"qty\":4.2,\"supplier\":\"OC Boards Co\",\"colour\":\"White\"},{\"section\":\"edging\",\"name\":\"$OC_TAG Thirds\",\"qty\":33.333,\"supplier\":\"OC Boards Co\",\"colour\":\"White\"}]}"
expect_status 200 "eight lines sent"
oc_wid() { oc_n "SELECT id AS n FROM job_materials WHERE job_id = ? AND name = ?" "$OC_W" "$OC_TAG $1"; }
expect_eq "$(oc_desc "$(oc_wid Tape)")" "$OC_TAG Tape, White | 4.2" "4.2 m survives as the Qty"
expect_eq "$(oc_desc "$(oc_wid Thirds)")" "$OC_TAG Thirds, White | 33.33" "three decimals go to the two an order line holds"
OC_WA=$(oc_wid WA); OC_WB=$(oc_wid WB); OC_WC=$(oc_wid WC); OC_WD=$(oc_wid WD); OC_WE=$(oc_wid WE); OC_WF=$(oc_wid WF)
# As sent before 0.2.44: brand and unit on the line, all of it in the order text, no Qty. WE's text was then
# typed over on Orders, and so was WF's, keeping its number at the end.
docker exec "$CONTAINER" node -e '
const D = require("better-sqlite3"); const d = new D("/data/db/photos.db"); d.pragma("busy_timeout = 5000");
const c = require("crypto"); const [job, tag, e, f] = process.argv.slice(1);
for (const m of d.prepare("SELECT id, name, order_id FROM job_materials WHERE job_id = ? AND section = ?").all(Number(job), "boards")) {
  d.prepare("UPDATE job_materials SET brand = ?, unit = ? WHERE id = ?").run("Polytec", "sheets", m.id);
  const t = m.id === Number(e) ? tag + " typed on Orders" : m.id === Number(f) ? tag + " typed on Orders, 12 sheets" : m.name + ", Polytec, White, 12 sheets";
  d.prepare("UPDATE orders SET description = ?, quantity = NULL WHERE id = ?").run(t, m.order_id);
}
const r = d.prepare("SELECT id, lines_json FROM project_order_lists WHERE job_id = ?").get(Number(job));
const t = JSON.stringify(JSON.parse(r.lines_json).map((l) => (l.section === "boards" ? { ...l, brand: "Polytec", unit: "sheets" } : l)));
d.prepare("UPDATE project_order_lists SET lines_json = ?, fingerprint = ? WHERE id = ?").run(t, c.createHash("sha256").update(t).digest("hex"), r.id);' "$OC_W" "$OC_TAG" "$OC_WE" "$OC_WF"
oc_open "$OC_W"
expect_jq '.changed == false' "old wording alone is not a change"
oc_save "$OC_W" '{"send":true,"lines":[]}'
expect_status 409 "so there is nothing to send"
oc_save "$OC_W" "{\"send\":true,\"lines\":[{\"id\":$OC_WA,\"colour\":\"Black\"},{\"id\":$OC_WB,\"qty\":14},{\"id\":$OC_WC,\"notes\":\"Kitchen\"},{\"id\":$OC_WE,\"qty\":14},{\"id\":$OC_WF,\"qty\":14}]}"
expect_status 200 "change five of them"
expect_jq '.sent.updated == 5 and .sent.created == 0' "five updated; the sixth and the two tapes skipped"
expect_eq "$(oc_desc "$OC_WA")" "$OC_TAG WA, Black | 12" "a new colour: the new text, and its Qty filled with it"
expect_eq "$(oc_desc "$OC_WB")" "$OC_TAG WB, White | 14" "a new quantity: the same, not in both places"
expect_eq "$(oc_desc "$OC_WC")" "$OC_TAG WC, Polytec, White, 12 sheets | blank" "only a note changed: the text and its number stay as they were"
expect_eq "$(oc_desc "$OC_WD")" "$OC_TAG WD, Polytec, White, 12 sheets | blank" "nobody changed this one: not rewritten"
expect_eq "$(oc_desc "$OC_WE")" "$OC_TAG typed on Orders | 14" "a text typed on Orders is kept; only the Qty comes in"
expect_eq "$(oc_desc "$OC_WF")" "$OC_TAG typed on Orders | 14" "and its old number comes off the end"
OC_OA=$(oc_n "SELECT order_id AS n FROM job_materials WHERE id = ?" "$OC_WA")
req PATCH "/api/orders/$OC_OA" "$ADMIN" '{"quantity":13}'
expect_status 200 "the Qty is changed on Orders"
oc_open "$OC_W"
oc_save "$OC_W" "{\"send\":true,\"lines\":[{\"id\":$OC_WA,\"finish\":\"Matt\"}]}"
expect_status 200 "then a finish in the popup"
expect_eq "$(oc_desc "$OC_WA")" "$OC_TAG WA, Black, Matt | 13" "the Qty set on Orders is kept"
OC_OD=$(oc_n "SELECT order_id AS n FROM job_materials WHERE id = ?" "$OC_WD")
oc_open "$OC_W"
oc_save "$OC_W" "{\"send\":false,\"lines\":[{\"id\":$OC_WD,\"send\":false}]}"
oc_open "$OC_W"
oc_save "$OC_W" "{\"send\":true,\"lines\":[{\"id\":$OC_WD,\"send\":true}]}"
expect_status 200 "an old line taken off and sent again"
expect_eq "$(oc_desc "$OC_WD")" "$OC_TAG WD, White | 12" "comes back in the new wording"
req POST "/api/orders/$OC_OD/restore" "$ADMIN"
expect_status 409 "its deleted old line can't be restored beside it"
# 0.2.53: a restored line is its material's order line again, so it can't be ordered twice.
OC_WDO=$(oc_n "SELECT order_id AS n FROM job_materials WHERE id = ?" "$OC_WD")
oc_open "$OC_W"
oc_save "$OC_W" "{\"send\":false,\"lines\":[{\"id\":$OC_WD,\"send\":false}]}"
expect_status 200 "taken off the card again"
req POST "/api/orders/$OC_WDO/restore" "$ADMIN"
expect_status 200 "an admin restores it"
req GET "/api/job-records/$OC_W/materials" "$DPM"
expect_jq ".lines[] | select(.id == $OC_WD) | .orderId == $OC_WDO and .ordered == true and .skipOrder == false" "its material is on the card again"
req PATCH "/api/orders/$OC_WDO" "$ORDR" "{\"description\":\"$OC_TAG reworded\"}"
oc_open "$OC_W"
oc_save "$OC_W" "{\"send\":false,\"lines\":[{\"id\":$OC_WD,\"send\":false}]}"
oc_open "$OC_W"
oc_save "$OC_W" "{\"send\":true,\"lines\":[{\"id\":$OC_WD,\"send\":true}]}"
req POST "/api/orders/$OC_WDO/restore" "$ADMIN"
expect_status 409 "sent again since: refused even when the wording differs"
req GET "/api/orders?status=to_order&jobId=$OC_W" "$ORDR"
expect_jq "[.[] | select(.description == \"$OC_TAG Tape, White\") | .quantity] == [4.2]" "the Orders page gets the Qty"
OC_OT=$(oc_n "SELECT order_id AS n FROM job_materials WHERE id = ?" "$(oc_wid Tape)")
req POST /api/orders/mark-ordered "$ORDR" "{\"orderIds\":[$OC_OA,$OC_OT],\"expectedDate\":\"2031-04-01\"}"
expect_status 200 "one supplier order for two of them"
OC_PO=$(jqr '.supplierOrder.id')
req GET "/api/supplier-orders/$OC_PO" "$ORDR"
expect_jq "[.snapshot.items[] | select(.description == \"$OC_TAG Tape, White\") | .quantity] == [4.2]" "the saved PO carries the Qty"
req GET /api/orders/deliveries "$ORDR"
expect_jq "[.groups[].lines[] | select(.id == $OC_OT) | .quantity] == [4.2]" "and so does Deliveries"

echo "--- the colour rule, section by section, on every way of sending ---"
oc_job "sections"; OC_S=$OC_ID
OC_ADD='[]'
for s in boards edging doors benchtop handles hardware drawers room_extras paint other; do
  OC_ADD=$(printf '%s' "$OC_ADD" | jq -c --arg s "$s" --arg n "$OC_TAG in $s" '. + [{section:$s,name:$n,qty:1,supplier:"OC Any Co"}]')
done
oc_open "$OC_S"
oc_save "$OC_S" "{\"send\":true,\"requestedInstallDate\":\"2031-05-06\",\"lines\":[],\"added\":$OC_ADD}"
expect_status 400 "the popup refuses"
expect_jq "(.problems | map(.name) | sort) == [\"$OC_TAG in benchtop\",\"$OC_TAG in boards\",\"$OC_TAG in doors\",\"$OC_TAG in edging\",\"$OC_TAG in handles\"] and (.problems | all(.missing == [\"colour\"]))" "exactly five sections need a colour"
oc_save "$OC_S" "{\"send\":false,\"requestedInstallDate\":\"2031-05-06\",\"lines\":[],\"added\":$OC_ADD}"
expect_status 200 "saved"
req POST "/api/job-records/$OC_S/project/finalise" "$DPM" '{}'
expect_status 400 "finalise refuses"
req GET "/api/job-records/$OC_S/project/send-preview" "$DPM"
expect_jq '.ready == false and (.reasons | any(test("5 lines need a colour")))' "the preview says why"
OC_FP=$(jqr '.fingerprint')
req POST "/api/job-records/$OC_S/project/send-now" "$DPM" "{\"fingerprint\":\"$OC_FP\"}"
expect_status 400 "send-now refuses"
req GET "/api/job-records/$OC_S/materials" "$DPM"
OC_IDS=$(printf '%s' "$BODY" | jq -c '[.lines[].id]')
req POST "/api/job-records/$OC_S/materials/to-orders" "$DPM" "{\"ids\":$OC_IDS}"
expect_status 400 "Create order lines refuses"
expect_jq '(.problems | length) == 5' "for the same five"
expect_eq "$(oc_revs "$OC_S") $(oc_orders "$OC_S")" "0 0" "nothing was made by any of them"
# A revision finalised before this rule: its colour is taken off behind the app's back.
oc_job "old revision"; OC_R=$OC_ID
oc_line "$OC_R" boards "Old board" '{"qty":2,"supplier":"OC Boards Co","colour":"White"}'
req PATCH "/api/job-records/$OC_R" "$DPM" '{"requestedInstallDate":"2031-05-06"}'
req POST "/api/job-records/$OC_R/project/finalise" "$DPM" '{}'
expect_status 201 "finalised"
docker exec "$CONTAINER" node -e '
const D = require("better-sqlite3"); const c = require("crypto"); const d = new D("/data/db/photos.db"); d.pragma("busy_timeout = 5000");
const j = Number(process.argv[1]); d.prepare("UPDATE job_materials SET colour = NULL WHERE job_id = ?").run(j);
const r = d.prepare("SELECT id, lines_json FROM project_order_lists WHERE job_id = ?").get(j);
const t = JSON.stringify(JSON.parse(r.lines_json).map((l) => ({ ...l, colour: null })));
d.prepare("UPDATE project_order_lists SET lines_json = ?, fingerprint = ? WHERE id = ?").run(t, c.createHash("sha256").update(t).digest("hex"), r.id);' "$OC_R"
req POST "/api/job-records/$OC_R/project/send" "$DPM" '{}'
expect_status 400 "send refuses an old revision with no colour"
expect_jq '.error == "1 line needs a colour before sending"' "and says so"

echo "--- stock-covered lines ---"
oc_job "stock"; OC_K=$OC_ID
oc_open "$OC_K"
oc_save "$OC_K" "{\"send\":true,\"requestedInstallDate\":\"2031-05-06\",\"added\":[{\"section\":\"boards\",\"name\":\"$OC_TAG Stock board\",\"qty\":2,\"supplier\":\"OC Boards Co\",\"colour\":\"White\"},{\"section\":\"hardware\",\"name\":\"$OC_TAG Stock screws\",\"qty\":2,\"supplier\":\"OC Hardware Co\"}]}"
expect_status 200 "a job typed and sent in one go from an empty popup"
expect_jq '.sent.created == 2 and .sent.first == true' "two order lines"
req POST /api/boards "$ADMIN" "{\"name\":\"$OC_TAG stock sheet\",\"thickness\":16,\"onHand\":10}"
expect_status 201 "a board in stock"
OC_BD=$(jqr '.id')
OC_SL=$(oc_sql "SELECT id, order_id FROM job_materials WHERE job_id = ? AND section = 'boards'" "$OC_K")
OC_SL_ID=$(printf '%s' "$OC_SL" | jq -r '.[0].id'); OC_SL_OID=$(printf '%s' "$OC_SL" | jq -r '.[0].order_id')
oc_open "$OC_K"
req POST "/api/job-records/$OC_K/reservations" "$ORDR" "{\"orderId\":$OC_SL_OID,\"boardId\":$OC_BD,\"qty\":2,\"covers\":true}"
expect_status 201 "ordering covers the board from stock"
oc_save "$OC_K" "{\"send\":false,\"lines\":[{\"id\":$OC_SL_ID,\"qty\":3}]}"
expect_status 409 "reserved since it was opened"
expect_jq ".moved == [$OC_SL_ID] and (.error | test(\"stock reserved\"))" "named"
oc_open "$OC_K"
expect_jq ".lines[] | select(.id == $OC_SL_ID) | .state == \"stock\"" "locked: from stock"


echo "--- unticking with Save alone also takes a To order line off the card ---"
OC_SC=$(oc_n "SELECT id AS n FROM job_materials WHERE job_id = ? AND section = 'hardware'" "$OC_K")
oc_save "$OC_K" "{\"send\":false,\"lines\":[{\"id\":$OC_SC,\"send\":false}]}"
expect_status 200 "untick the screws and Save"
expect_jq '.takenOff == 1 and .sent == null' "taken off, nothing sent"
expect_eq "$(oc_orders "$OC_K") $(oc_revs "$OC_K")" "1 1" "one order line left, no new revision"

echo "--- a list finalised to print first (Order lists sent on the job page) is sent as that revision ---"
oc_job "frozen first"; OC_F=$OC_ID
oc_line "$OC_F" hardware "Frozen hinge" '{"qty":6,"unit":"each","supplier":"OC Hardware Co"}'; OC_FH=$OC_LID
req POST "/api/job-records/$OC_F/project/finalise" "$DPM" '{}'
expect_status 201 "finalise without sending"
expect_eq "$(oc_revs "$OC_F") $(oc_orders "$OC_F")" "1 0" "revision A, nothing on Orders"
oc_open "$OC_F"
oc_save "$OC_F" '{"send":true,"requestedInstallDate":"2027-06-14","lines":[]}'
expect_status 200 "Save & send"
expect_jq '.sent.revision == "A" and .sent.first == true and .sent.created == 1' "it sends revision A itself"
expect_eq "$(oc_revs "$OC_F") $(oc_orders "$OC_F")" "1 1" "no second revision"
oc_open "$OC_F"
oc_save "$OC_F" "{\"send\":true,\"lines\":[{\"id\":$OC_FH,\"qty\":8}]}"
expect_status 200 "change it and send again"
expect_jq '.sent.revision == "B" and .sent.updated == 1' "the changed list goes as revision B"
req GET "/api/job-records/$OC_F/project" "$DPM"
expect_jq '[.orderList.revisions[].revision] | sort == ["A","B"]' "the job page lists both"
expect_jq '.orderList.changed == false and .orderList.current.sentAt != null' "nothing left to send"

echo "--- no money for those who may not see it: the job page draws from these answers ---"
req GET "/api/job-records/$OC_F" "$SCHED"
expect_status 200 "scheduling reads the job"
expect_jq '(.valueCents // null) == null' "without its value"
for p in job split; do
  req GET "/api/invoices/$p/$OC_F" "$SCHED"; expect_status 403 "scheduling gets no invoices ($p)"
  req GET "/api/invoices/$p/$OC_F" "$DPM";   expect_status 403 "nor does a project manager ($p)"
done
req GET /jobattention.js "$DPM"
case $BODY in *'api('*|*'fetch('*) fail "jobattention.js asks the server itself: it must use only what each section was given" ;; *) ok ;; esac

echo "--- the pages ---"
req GET /job.html "$DPM"
case $BODY in *'id="jmCard"'*'Send to order card'*'ordercard.js'*) ok ;; *) fail "job.html has no Send to order card button" ;; esac
req GET /ordercard.js "$DPM"
case $BODY in *'/order-card'*) ok ;; *) fail "ordercard.js does not post to the order-card route" ;; esac
expect_eq "$(grep -o '<svg' <<<"$BODY" | wc -l | tr -d ' ')" "1" "one drawing only: the note icon"
