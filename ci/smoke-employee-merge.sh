# Employee merge smoke (0.2.34, migration 074, docs/plans/employee-merge-plan.md): one way in (Add
# employee with "Also put on the board", a name alone refused by POST /api/workers and
# POST /api/payruns/people, the Workers page's "Put on board" and the pay run's Add person bringing
# someone back), look-alike names, Merge into another file (timesheets, details, qualifications,
# documents and board weeks move; the same-pay-run clash refused; the duplicate archived with
# merged_into; a backup written first), Archive and Restore (the board worker too), and Possible
# duplicates with "Not the same person". Sourced by ci/smoke.sh after the Employees suite, so it shares
# that script's helpers (step, req, expect_status, expect_jq, expect_eq, jqr, fail, ok, board_worker)
# and the cookie jars ($ADMIN $ACCT $WSHOP), $BASE, $WORK and $CONTAINER. No shebang and no `set`: the
# caller owns both. Made-up names only (each carries a run tag); it does not assume a pristine
# database. Every table is checked by ci/employeemerge-check.js on a throwaway database (and the check
# that a table pointing at pay_people or workers that the merge does not know fails).

# ============================================================================
step "employee-merge. one way in, merge, archive, possible duplicates"
# ============================================================================

EM="$(date +%s)"
EM_WEEK="2031-05-05"
# A pay fortnight far ahead on the grid (the anchor 2026-10-05 plus 300 fortnights), so no other suite's run.
EM_RUN_START=$(date -u -d "2026-10-05 + 4200 days" +%F)
EM_PNG="$WORK/em-test.png"
printf '\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06\x00\x00\x00\x1f\x15\xc4\x89\x00\x00\x00\rIDATx\x9cc\xf8\xcf\xc0\x00\x00\x03\x01\x01\x00\xc9\xfe\x92\xef\x00\x00\x00\x00IEND\xaeB`\x82' >"$EM_PNG"

em_q() { # SQL [args...] -> the first column of the first row
  docker exec "$CONTAINER" node -e '
const D = require("better-sqlite3");
const d = new D("/data/db/photos.db", { readonly: true });
const [sql, ...args] = process.argv.slice(1);
const r = d.prepare(sql).get(...args);
console.log(r ? String(Object.values(r)[0]) : "");
d.close();' "$@" | tr -d '\r'
}
# em_add FIRST SURNAME ONBOARD: an employee as the admin; sets EM_P (file id) and EM_W (worker id or null).
em_add() {
  req POST /api/employees "$ADMIN" "$(jq -nc --arg f "$1" --arg s "$2" --argjson b "$3" '{firstName:$f, surname:$s, onBoard:$b}')"
  expect_status 201 "add $1 $2"
  EM_P=$(jqr '.id')
  EM_W=$(jqr '.workerId')
}

echo "--- access ---"
req GET /api/employees/duplicates "$ACCT"
expect_status 403 "accounts can't see possible duplicates"
req GET "/api/employees/lookalike?firstName=x&surname=y" "$WSHOP"
expect_status 403 "workshop can't ask for look-alikes"
req GET "/api/employees/lookalike?firstName=x&surname=y" "$ACCT"
expect_status 200 "accounts may ask for look-alikes"
req GET /api/workers/candidates "$ACCT"
expect_status 403 "accounts can't list the Workers page pick list"
for p in /employees.html /workers.html; do
  req GET "$p" "$ADMIN"
  expect_status 200 "GET $p"
done
req GET /workers.html "$ADMIN"
case $BODY in *'newWorkerPerson'*'Put on board'*) ok ;; *) fail "the Workers page has no Put on board pick list" ;; esac
req GET /employees.html "$ADMIN"
case $BODY in *'data-filter="archived"'*'id="emDup"'*) ok ;; *) fail "the Employees page has no Archived filter or duplicates section" ;; esac

echo "--- one way in ---"
req POST /api/workers "$ADMIN" "{\"name\":\"Typed $EM\"}"
expect_status 400 "a typed worker name is refused"
expect_jq '.error | contains("Admin > Employees")' "the Workers sentence"
req POST /api/payruns/people "$ACCT" "{\"name\":\"Typed $EM\"}"
expect_status 400 "a typed pay run name is refused"
expect_jq '.error == "New people are added on Admin > Employees"' "the pay run sentence"
req POST /api/employees "$ADMIN" "{\"firstName\":\"Solo$EM\",\"onBoard\":true}"
expect_status 400 "Also put on the board still needs a surname"
em_add "Qzboard$EM" "Boardsur$EM" true
EM_BP=$EM_P
EM_BW=$EM_W
expect_jq ".workerId | type == \"number\"" "the board worker's id"
expect_jq ".worker.name == \"Qzboard$EM\" and .worker.archived == false" "the board worker is named by the first name"
req GET /api/workers "$ADMIN"
expect_jq "[.[] | select(.id == $EM_BW)] | length == 1" "the new worker is on the board"
req GET "/api/employees/$EM_BP" "$ACCT"
expect_status 200 "GET the new file"
expect_jq ".person.onBoard == true and .person.workerId == $EM_BW and .person.surname == \"Boardsur$EM\" and .person.archived == false and .person.mergedInto == null" "the worker and the file are linked"
req GET /api/payruns/people "$ACCT"
expect_jq "[.people[] | select(.id == $EM_BP)][0] | .workerId == $EM_BW and .onPayRun == true" "the new board worker is on the pay run"

echo "--- Workers page: Put on board ---"
em_add "Qzput$EM" "Putsur$EM" false
EM_PP=$EM_P
req GET /api/workers/candidates "$ADMIN"
expect_status 200 "the Workers page pick list"
expect_jq "[.people[] | select(.personId == $EM_PP)][0].boardName == \"Qzput$EM\"" "a current employee off the board is offered"
req POST /api/workers "$ADMIN" '{"personId":999999999}'
expect_status 404 "an unknown person"
req POST /api/workers "$ADMIN" "{\"personId\":$EM_PP}"
expect_status 201 "put the employee on the board"
EM_PW=$(jqr '.id')
expect_jq ".name == \"Qzput$EM\"" "the board name is the first name"
req POST /api/workers "$ADMIN" "{\"personId\":$EM_PP}"
expect_status 409 "already on the board"
req GET /api/workers/candidates "$ADMIN"
expect_jq "[.people[] | select(.personId == $EM_PP)] | length == 0" "no longer offered"
req GET "/api/employees/$EM_PP" "$ACCT"
expect_jq ".person.workerId == $EM_PW and .person.name == \"PUTSUR$EM, Qzput$EM\"" "the file is linked and keeps its pay name"

echo "--- pay run: Add person brings someone back ---"
req PUT "/api/payruns/people/worker/$EM_PW" "$ACCT" '{"onPayRun":false}'
expect_status 200 "take the worker off the pay run"
req POST /api/payruns/people "$ACCT" "{\"workerId\":$EM_PW}"
expect_status 200 "bring the worker back"
expect_jq '.onPayRun == true' "back on the pay run"

echo "--- look-alike names ---"
EM_N="Qzmerge$EM"
board_worker "$EM_N"
expect_status 201 "a board worker with no surname yet"
EM_DW=$(jqr '.id')
EM_DP=$BW_PERSON
req GET "/api/employees/lookalike?firstName=$EM_N&surname=Realsur$EM" "$ADMIN"
expect_status 200 "look-alikes for a new name"
expect_jq "[.matches[] | select(.id == $EM_DP)][0] | .onBoard == true" "the first name matches a board worker with no surname"
req GET "/api/employees/lookalike?firstName=Zz$EM&surname=Realsur$EM" "$ADMIN"
expect_jq '.matches | length == 0' "nobody looks like a new name"
em_add "$EM_N" "Realsur$EM" true
EM_KP=$EM_P
EM_KW=$EM_W
req GET /api/employees/duplicates "$ADMIN"
expect_status 200 "possible duplicates"
expect_jq "[.duplicates[] | select(.a.id == $EM_DP and .b.id == $EM_KP)] | length == 1" "the pair is a possible duplicate, the board-only one suggested as the duplicate"

echo "--- merge: records on the duplicate ---"
req POST /api/job-records "$ADMIN" "{\"name\":\"Qz job $EM\"}"
expect_status 201 "a job (the board only pulls in jobs already made)"
req POST /api/rows "$ADMIN" "{\"weekStart\":\"$EM_WEEK\",\"panel\":\"manufacturing\",\"jobId\":$(jqr '.id')}"
expect_status 201 "a board row"
EM_ROW=$(jqr '.rowId')
req POST "/api/rows/$EM_ROW/assignments" "$ADMIN" "{\"day\":\"mon\",\"workerId\":$EM_DW}"
expect_status 201 "the duplicate worker on Monday"
req POST "/api/rows/$EM_ROW/assignments" "$ADMIN" "{\"day\":\"tue\",\"workerId\":$EM_DW}"
expect_status 201 "the duplicate worker on Tuesday"
req PUT "/api/employees/$EM_DP/details" "$ADMIN" '{"section":"employee","values":{"role":"Fitter","mobile":"0400 000 111","tfn":"000 000 000"},"updatedAt":null}'
expect_status 200 "the duplicate's details"
req PUT "/api/employees/$EM_KP/details" "$ADMIN" '{"section":"employee","values":{"mobile":"0400 000 222"},"updatedAt":null}'
expect_status 200 "the kept file's details"
req GET "/api/employees/$EM_DP" "$ADMIN"
EM_WC=$(jqr '[.quals[] | select(.name == "White card")][0].typeId')
req POST "/api/employees/$EM_DP/quals" "$ADMIN" "{\"typeId\":$EM_WC,\"number\":\"WC-QZ\",\"expiry\":\"2031-01-01\"}"
expect_status 201 "the duplicate's qualification"
LAST_REQ="POST documents"
STATUS=$(curl -s -o "$BODY_FILE" -w '%{http_code}' -X POST -H "Origin: $REQ_ORIGIN" -b "$ADMIN" -c "$ADMIN" \
  -F "file=@$EM_PNG;type=application/octet-stream" --form-string "label=Signed form" "$BASE/api/employees/$EM_DP/documents")
BODY=$(cat "$BODY_FILE")
expect_status 201 "the duplicate's document"
req POST /api/payruns "$ACCT" "{\"startDate\":\"$EM_RUN_START\"}"
expect_status 201 "a pay run with both on it"
EM_RUN=$(jqr '.id')
EM_KTS=$(jqr "[.timesheets[] | select(.person.id == $EM_KP)][0].id")
expect_jq "[.timesheets[] | select(.person.id == $EM_DP)] | length == 1" "the duplicate has a sheet"

echo "--- merge: the same-pay-run clash ---"
req GET "/api/employees/$EM_DP/merge-preview?into=$EM_KP" "$ACCT"
expect_status 403 "accounts can't merge"
req GET "/api/employees/$EM_DP/merge-preview?into=$EM_KP" "$ADMIN"
expect_status 200 "the merge preview"
expect_jq ".ok == false and (.clashes | length) == 1 and (.clashes[0] | contains(\"timesheet in the pay run starting $EM_RUN_START\"))" "the clash is named"
req POST "/api/employees/$EM_DP/merge" "$ADMIN" "{\"into\":\"$EM_KP\"}"
expect_status 409 "the merge is refused"
expect_jq ".error | contains(\"$EM_RUN_START\")" "the refusal names the pay run"
EM_STILL=$(em_q "SELECT COALESCE(merged_into, 0) AS v FROM pay_people WHERE id = ?" "$EM_DP")
expect_eq "$EM_STILL" "0" "a refused merge changes nothing"
req DELETE "/api/payruns/$EM_RUN/timesheets/$EM_KTS" "$ACCT"
case $STATUS in 200 | 204) ok ;; *) fail "removing the kept file's sheet: $STATUS ${BODY:0:300}" ;; esac

echo "--- merge ---"
req GET "/api/employees/$EM_DP/merge-preview?into=$EM_KP" "$ADMIN"
expect_jq '.ok == true and .board == "both" and .counts.timesheets == 1 and .counts.quals == 1 and .counts.documents == 1 and .counts.details == 1 and .counts.boardDays == 2' "the counts of what moves"
expect_jq ".dup.name == \"$EM_N\" and .dup.onBoard == true and .keep.id == $EM_KP" "both names"
req POST "/api/employees/$EM_DP/merge" "$ACCT" "{\"into\":\"$EM_KP\"}"
expect_status 403 "accounts can't merge"
req POST "/api/employees/$EM_DP/merge" "$ADMIN" '{}'
expect_status 400 "into is required"
req POST "/api/employees/$EM_DP/merge" "$ADMIN" "{\"into\":\"$EM_DP\"}"
expect_status 400 "not into itself"
req POST "/api/employees/$EM_DP/merge" "$ADMIN" "{\"into\":\"$EM_KP\"}"
expect_status 200 "merge"
expect_jq ".kept == $EM_KP and .mergedFrom == $EM_DP and .counts.timesheets == 1" "the answer"

echo "--- merge: what moved ---"
EM_BK=$(docker exec "$CONTAINER" node -e 'const fs = require("fs"); console.log(fs.readdirSync(process.argv[1]).filter((f) => f.startsWith("photos-pre-employee-merge-")).length);' /data/db/backups | tr -d '\r')
[ "${EM_BK:-0}" -ge 1 ] || fail "no backup was written before the merge"
ok
# The nightly snapshot archives these by name (lib/backup/names.js), so every one must fit its rule.
EM_BAD=$(docker exec "$CONTAINER" node -e 'const fs = require("fs"); const N = require("/app/lib/backup/names"); console.log(fs.readdirSync(process.argv[1]).filter((f) => f.startsWith("photos-pre-employee-merge-") && !N.premergeArchiveName(f)).length);' /data/db/backups | tr -d '\r')
expect_eq "$EM_BAD" "0" "the backup's name is one the nightly snapshot archives, and no .partial is left"
req GET "/api/payruns/$EM_RUN" "$ACCT"
expect_jq "[.timesheets[] | select(.person.id == $EM_KP)] | length == 1" "the timesheet moved to the kept file"
expect_jq "[.timesheets[] | select(.person.id == $EM_DP)] | length == 0" "none left on the duplicate"
EM_DAYS=$(em_q "SELECT COUNT(*) AS v FROM assignments WHERE worker_id = ?" "$EM_KW")
expect_eq "$EM_DAYS" "2" "the board weeks moved to the kept worker"
req GET /api/workers "$ADMIN"
expect_jq "[.[] | select(.id == $EM_DW)][0].archived == true" "the duplicate worker is archived"
expect_jq "[.[] | select(.id == $EM_KW)][0] | .archived == false and .name == \"$EM_N\"" "the kept worker keeps its name"
req GET "/api/employees/$EM_KP" "$ADMIN"
expect_jq '.details.role == "Fitter" and .details.mobile == "0400 000 222" and .details.tfn.set == true' "kept values win, blanks filled"
expect_jq '[.quals[] | select(.name == "White card")][0] | .held == true and .number == "WC-QZ"' "the qualification moved"
req GET "/api/employees/$EM_KP/documents" "$ADMIN"
expect_jq '.documents | length == 1 and .[0].label == "Signed form"' "the document moved"
req GET "/api/employees/$EM_KP/log" "$ADMIN"
expect_jq "[.entries[] | select(.body | startswith(\"Merged from $EM_N (board)\"))][0].body | contains(\"mobile 0400 000 111\")" "the differing mobile is in one log entry"
expect_jq '[.entries[].body | select(contains("000 000 000"))] | length == 0' "no tax file number in the log"
req GET "/api/employees/$EM_DP" "$ADMIN"
expect_jq ".person.archived == true and .person.mergedInto.id == $EM_KP" "the duplicate is archived and marked merged"
EM_MI=$(em_q "SELECT merged_into AS v FROM pay_people WHERE id = ?" "$EM_DP")
expect_eq "$EM_MI" "$EM_KP" "merged_into is set"
req GET "/api/employees?filter=archived&q=$EM_N" "$ACCT"
expect_jq "[.employees[] | select(.id == $EM_DP)][0] | .archived == true and .mergedInto.id == $EM_KP" "the Archived filter reads Merged into"
req GET "/api/employees?q=$EM_N" "$ACCT"
expect_jq "[.employees[] | select(.id == $EM_DP)] | length == 0" "the duplicate left the Current list"
req GET /api/employees/duplicates "$ADMIN"
expect_jq "[.duplicates[] | select(.a.id == $EM_DP or .b.id == $EM_DP)] | length == 0" "the pair left Possible duplicates"
req GET "/api/audit?action=employee.merge&entityType=employee&entityId=$EM_KP&limit=1" "$ADMIN"
expect_jq '.total == 1' "the audit log records the merge"
req POST "/api/employees/$EM_DP/merge" "$ADMIN" "{\"into\":\"$EM_KP\"}"
expect_status 409 "merging a merged file again"
req POST "/api/employees/$EM_DP/restore" "$ADMIN"
expect_status 409 "a merged file can't be restored"
req PATCH "/api/workers/$EM_DW" "$ADMIN" '{"archived":false}'
expect_status 409 "nor its board worker"
req POST "/api/employees/$EM_BP/merge" "$ADMIN" "{\"into\":\"$EM_DP\"}"
expect_status 409 "nothing merges into a merged file"

echo "--- merge: only the duplicate on the board ---"
board_worker "Qzlink$EM"
EM_LW=$(jqr '.id')
EM_LD=$BW_PERSON
em_add "Qzlink$EM" "Linksur$EM" false
EM_LK=$EM_P
req POST "/api/employees/$EM_LD/merge" "$ADMIN" "{\"into\":\"$EM_LK\"}"
expect_status 200 "merge a board worker into an office file"
req GET "/api/employees/$EM_LK" "$ADMIN"
expect_jq ".person.workerId == $EM_LW and .person.onBoard == true and .person.surname == \"Linksur$EM\"" "the board worker moved to the kept file"
req GET /api/workers "$ADMIN"
expect_jq "[.[] | select(.id == $EM_LW)][0].archived == false" "it stays on the board"

echo "--- archive and restore ---"
em_add "Qzarch$EM" "Archsur$EM" true
EM_AP=$EM_P
EM_AW=$EM_W
req POST "/api/employees/$EM_AP/archive" "$ACCT"
expect_status 403 "accounts can't archive"
req POST "/api/employees/$EM_AP/archive" "$ADMIN"
expect_status 200 "archive"
req GET /api/workers "$ADMIN"
expect_jq "[.[] | select(.id == $EM_AW)][0].archived == true" "the board worker is archived too"
req GET "/api/employees?q=Qzarch$EM" "$ACCT"
expect_jq '.employees | length == 0' "off the Current list"
req GET "/api/employees?filter=archived&q=Qzarch$EM" "$ACCT"
expect_jq "[.employees[] | select(.id == $EM_AP)][0] | .archived == true and .mergedInto == null" "under Archived, restorable"
req GET /api/payruns/people "$ACCT"
expect_jq "[.people[] | select(.id == $EM_AP)] | length == 0" "off the pay run list"
req GET /api/bonuses/people "$ADMIN"
expect_jq "[.people[] | select(.id == $EM_AP)] | length == 0" "off the bonus pick list"
req POST "/api/employees/$EM_AP/restore" "$ADMIN"
expect_status 200 "restore"
req GET /api/workers "$ADMIN"
expect_jq "[.[] | select(.id == $EM_AW)][0].archived == false" "the board worker is back"
req GET "/api/employees?q=Qzarch$EM" "$ACCT"
expect_jq "[.employees[] | select(.id == $EM_AP)] | length == 1" "back on the Current list"

echo "--- Not the same person ---"
em_add "Qzpair$EM" "Pairsur$EM" false
EM_P1=$EM_P
em_add "Qzpaix$EM" "Pairsur$EM" false
EM_P2=$EM_P
req GET /api/employees/duplicates "$ADMIN"
expect_jq "[.duplicates[] | select((.a.id == $EM_P1 and .b.id == $EM_P2) or (.a.id == $EM_P2 and .b.id == $EM_P1))] | length == 1" "the same surname and first initial"
req POST /api/employees/not-duplicate "$ACCT" "{\"a\":\"$EM_P1\",\"b\":\"$EM_P2\"}"
expect_status 403 "accounts can't answer"
req POST /api/employees/not-duplicate "$ADMIN" "{\"a\":\"$EM_P2\",\"b\":\"$EM_P1\"}"
expect_status 200 "Not the same person"
req GET /api/employees/duplicates "$ADMIN"
expect_jq "[.duplicates[] | select((.a.id == $EM_P1 and .b.id == $EM_P2) or (.a.id == $EM_P2 and .b.id == $EM_P1))] | length == 0" "the pair stops showing"

echo "--- every table: the throwaway-database check ---"
docker cp "$(dirname "$0")/employeemerge-check.js" "$CONTAINER":/tmp/employeemerge-check.js
EM_CHECK=$(docker exec "$CONTAINER" node /tmp/employeemerge-check.js 2>&1 | tr -d '\r') || fail "employeemerge-check.js failed: ${EM_CHECK: -600}"
case $EM_CHECK in *"employeemerge-check: ok"*) ok ;; *) fail "employeemerge-check.js did not report ok: ${EM_CHECK: -600}" ;; esac

# Leave no open far-future run behind for later suites: remove its sheets, then the run.
req GET "/api/payruns/$EM_RUN" "$ACCT"
for ts in $(jqr '.timesheets[].id'); do req DELETE "/api/payruns/$EM_RUN/timesheets/$ts" "$ACCT"; done
req DELETE "/api/payruns/$EM_RUN" "$ACCT"
echo "employee merge suite passed"
