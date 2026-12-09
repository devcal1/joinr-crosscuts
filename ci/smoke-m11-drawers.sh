# M11 smoke, drawers, as they stand since 0.2.43 (Todd 2026-12-09; docs/plans/orders-materials-plan.md):
# drawers are ordinary Materials lines on new quotes, an old drawer grid line is ordered like a plain line,
# and the drawer write routes (grids, the Drawer order page, the name list, settings, stock) are retired.
# This suite checks the read routes still answer, the write routes are gone, Joinr's `drawers` field
# still imports (and a malformed one still imports without it), and accepting a quote makes no grid.
# The lanes suite (ci/smoke-jobpage-lanes.sh) orders an old grid line.
# Sourced by ci/smoke.sh after the M10 suites, so it shares that script's helpers (step, req,
# expect_status, expect_jq, expect_eq, jqr, fail, ok), the cookie jars ($ADMIN $SCHED $ACCT $DPM
# $SHOW $WSHOP $ORDR $WSMGR) and $CONTAINER. No shebang and no `set`: the caller owns both.
# Made-up names only (this repo is public). Contract: docs/plans/m11-contracts.md section 12.2.
#
# A stand-in Joinr (ci/fake-joinr.js) runs inside the container on 127.0.0.1:4996 (the M6 suite's
# runs on 4999 and is stopped by then). Crosscuts is pointed at it through files in /data/config,
# removed at the end. Quotes are pulled with the import (backfill), which doesn't depend on the
# stored sync position.

# ============================================================================
step "m11-drawers. drawers since 0.2.43: read routes, retired writes, the Joinr drawer lines"
# ============================================================================

M11_DW_TAG=$(date +%s)
M11_DW_SUPPLIER="M11 Drawer Supplier"
M11_DW_PORT=4996
M11_DW_KEY='ci-joinr-m11-drawers-key-3c9e1a7b'
M11_DW_MID="M11 Drawer Mid 500"
M11_DW_UNKNOWN="M11 Unknown"

# m11dw_day N: today (the server's) plus N days, as YYYY-MM-DD.
m11dw_day() {
  date -u -d "$M11_DW_TODAY $1 day" +%F
}

# m11dw_me JAR: sets M11_DW_ID to that user's id.
m11dw_me() {
  req GET /api/auth/me "$1"
  expect_status 200 "GET /api/auth/me"
  M11_DW_ID=$(jqr '.user.id')
}

# m11dw_job NAME [extra JSON fields]: admin makes a job -> M11_DW_JOB.
m11dw_job() {
  req POST /api/job-records "$ADMIN" "{\"name\":\"$1\",\"clientName\":\"M11 Test Client\"${2:+,$2}}"
  expect_status 201 "admin makes job $1"
  M11_DW_JOB=$(jqr '.id')
}

# m11dw_line JOB_ID: the job's drawer lines (dpm) into BODY.
m11dw_lines() {
  req GET "/api/job-records/$1/drawers" "$DPM"
  expect_status 200 "dpm GET the drawer lines of job $1"
}

# m11dw_notifs JAR KIND TITLE: sets M11_DW_N to how many KIND notifications with TITLE the user has.
m11dw_notifs() {
  req GET "/api/notifications?limit=100" "$1"
  expect_status 200 "GET /api/notifications"
  M11_DW_N=$(jqr "[.rows[] | select(.kind == \"$2\" and .title == \"$3\")] | length")
}

# m11dw_fake METHOD PATH [json] -> M11_DW_OUT (the stand-in's response body), inside the container.
m11dw_fake() {
  M11_DW_OUT=$(docker exec "$CONTAINER" node -e '
const [port, m, p, b] = process.argv.slice(1);
fetch("http://127.0.0.1:" + port + p, { method: m, headers: { "content-type": "application/json" }, body: b || undefined })
  .then(async (r) => { process.stdout.write(await r.text()); if (!r.ok) process.exit(1); })
  .catch((e) => { console.error(String(e)); process.exit(1); });' "$M11_DW_PORT" "$1" "$2" "${3:-}") \
    || fail "fake joinr $1 $2 failed: ${M11_DW_OUT:0:300}"
}

# m11dw_sql SQL -> prints the rows as JSON (read-only connection).
m11dw_sql() {
  docker exec "$CONTAINER" node -e '
const D = require("better-sqlite3");
const db = new D("/data/db/photos.db", { readonly: true });
process.stdout.write(JSON.stringify(db.prepare(process.argv[1]).all()));' "$1"
}

m11dw_intake() { # ROOT FIELD -> the field of that intake record ("null" if none)
  m11dw_sql "SELECT $2 AS v FROM joinr_intake WHERE root_quote_id = '$1'" | jq -r '.[0].v // "null"'
}

# m11dw_quote ROOT QUOTE_NO SITE [jq filter]: appends a won item to the stand-in (fixed wonAt, so
# a repeat is identical).
m11dw_quote() {
  m11dw_fake POST /_control/event "$(jq -nc --arg r "$1" --arg q "$2" --arg s "$3" \
    '{rootQuoteId: $r, quoteId: $r, quoteNumber: $q, siteAddress: $s, clientName: "M11 Test Client",
      wonAt: "2099-06-01T01:00:00Z", updatedAt: "2099-06-01T01:00:00Z"}' | jq -c "${4:-.}")"
}

# m11dw_import WHAT: admin imports every currently won quote from the stand-in.
m11dw_import() {
  req POST /api/joinr/import "$ADMIN" '{}'
  expect_status 200 "admin imports ($1)"
  expect_jq '.ok == true' "the import is ok ($1)"
}

# m11dw_root N: this run's Joinr quote id number N (a uuid made of digits).
m11dw_root() {
  printf 'c11d%04d-0000-4000-8000-%012d' "$1" "$M11_DW_TAG"
}

# A won quote becomes a job by itself on a sync or import (2026-10-18). To test the hand buttons
# (Accept, Link) a quote must be left waiting for a person, so the suite first makes a job that
# already holds the quote's root id: the automatic step then fails and the row stays `new`.
# m11dw_hold N makes that job; m11dw_release N lets go of the root id before the hand decision.
m11dw_hold() { # N
  req POST /api/job-records "$ADMIN" "$(jq -nc --arg n "M11 hold $1 $M11_DW_TAG" --arg r "$(m11dw_root "$1")" '{name: $n, externalRef: $r}')"
  expect_status 201 "a job holding quote $1's root id (keeps it for a person)"
  eval "M11_DW_HOLD_$1=$(jqr '.id')"
}
m11dw_release() { # N
  local h
  eval "h=\$M11_DW_HOLD_$1"
  req PATCH "/api/job-records/$h" "$ADMIN" '{"externalRef":null}'
  expect_status 200 "the holding job lets go of quote $1's root id"
}

# Today is the server's (Sydney) date, as the M10 suite reads it.
req GET /api/orders/deliveries "$ADMIN"
expect_status 200 "admin reads the server's today"
M11_DW_TODAY=$(jqr '.date')
M11_DW_LATER=$(m11dw_day +3)
m11dw_me "$DPM"; M11_DW_DPM_ID=$M11_DW_ID
m11dw_me "$WSMGR"; M11_DW_WSMGR_ID=$M11_DW_ID

echo "--- access: the read routes still answer ---"
req GET "/api/drawers?brand=edge" "$ORDR"
expect_status 200 "ordr GET /api/drawers?brand=edge"
req GET "/api/drawers?brand=edge" "$WSMGR"
expect_status 403 "wsmgr GET /api/drawers?brand=edge"
req GET "/api/drawers?brand=oak" "$ORDR"
expect_status 400 "an unknown brand"
req GET /api/drawers/names "$ORDR"
expect_status 200 "ordr GET /api/drawers/names"
req GET /api/drawers/names "$DPM"
expect_status 403 "dpm GET /api/drawers/names"
req GET /api/drawers/settings "$ORDR"
expect_status 200 "ordr GET /api/drawers/settings"
req GET /api/drawers/settings "$WSMGR"
expect_status 403 "wsmgr GET /api/drawers/settings"
req GET /api/drawers/placed "$ORDR"
expect_status 200 "ordr GET /api/drawers/placed"
req GET /api/drawers/unmapped "$ORDR"
expect_status 200 "ordr GET /api/drawers/unmapped"
req POST /api/drawers/placed/99999999/stock-received "$WSMGR" '{}'
expect_status 404 "receiving the stock row of a drawer order that doesn't exist (the route stays for old orders)"

echo "--- 0.2.43: the write routes are retired ---"
m11dw_job "M11 Retired $M11_DW_TAG"
M11_DW_JR=$M11_DW_JOB
m11dw_lines "$M11_DW_JR"
expect_jq '(.lines | length) == 0' "a job's drawer lines still read (none)"
for r in "POST /api/job-records/$M11_DW_JR/drawers" "POST /api/job-records/$M11_DW_JR/drawers/fill" "PUT /api/orders/1/drawers"          "POST /api/orders/1/drawers/check" "POST /api/orders/1/drawers/refill" "POST /api/drawers/placed/1/undo"          "POST /api/drawers/names" "PATCH /api/drawers/names/1" "DELETE /api/drawers/names/1"          "PUT /api/drawers/settings" "PUT /api/drawers/stock" "POST /api/drawers/place"; do
  req ${r%% *} "${r#* }" "$ADMIN" '{}'
  expect_status 404 "retired: $r"
done

echo "--- Joinr: start the stand-in ---"
docker exec "$CONTAINER" rm -f /data/config/joinr-api-key /data/config/joinr-base-url
docker cp "$(dirname "$0")/fake-joinr.js" "$CONTAINER":/tmp/fake-joinr.js
docker exec -d "$CONTAINER" node /tmp/fake-joinr.js "$M11_DW_PORT" "$M11_DW_KEY"
M11_DW_UP=""
for _ in $(seq 1 30); do
  if docker exec "$CONTAINER" node -e 'fetch("http://127.0.0.1:" + process.argv[1] + "/_control/requests").then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))' "$M11_DW_PORT" 2>/dev/null; then
    M11_DW_UP=1
    break
  fi
  sleep 0.5
done
[ -n "$M11_DW_UP" ] || fail "the stand-in Joinr did not start"
ok
docker exec "$CONTAINER" sh -c "printf '%s\n' 'http://127.0.0.1:$M11_DW_PORT' > /data/config/joinr-base-url"
docker exec "$CONTAINER" sh -c "printf '%s\n' '$M11_DW_KEY' > /data/config/joinr-api-key"

echo "--- Joinr: accepting a quote with drawer lines makes Materials lines, no grid ---"
m11dw_hold 1
M11_DW_Q1=$(m11dw_root 1)
M11_DW_Q1_SITE="M11 Drawer Site One $M11_DW_TAG"
m11dw_quote "$M11_DW_Q1" "CI-M11-$M11_DW_TAG-1" "$M11_DW_Q1_SITE"   ". + {drawers: [{section: \"drawers\", name: \"$M11_DW_MID\", qty: 6}, {section: \"innerDrawers\", name: \"$M11_DW_UNKNOWN\", qty: 2}]}"
m11dw_import "one quote"
expect_eq "$(m11dw_intake "$M11_DW_Q1" state)" "new" "quote 1 is new"
expect_eq "$(m11dw_sql "SELECT payload FROM joinr_intake WHERE root_quote_id = '$M11_DW_Q1'" | jq -c '.[0].payload | fromjson | .drawers')"   "[{\"section\":\"drawers\",\"name\":\"$M11_DW_MID\",\"qty\":6},{\"section\":\"innerDrawers\",\"name\":\"$M11_DW_UNKNOWN\",\"qty\":2}]"   "the stored payload keeps the drawer lines"
M11_DW_I1=$(m11dw_intake "$M11_DW_Q1" id)
m11dw_release 1
req POST "/api/joinr/intake/$M11_DW_I1/accept" "$ADMIN" '{}'
expect_status 200 "admin accepts quote 1"
M11_DW_J1=$(jqr '.job.id')
m11dw_lines "$M11_DW_J1"
expect_jq '(.lines | length) == 0' "no drawer grid line was made"
req GET "/api/job-records/$M11_DW_J1/materials" "$DPM"
expect_status 200 "dpm reads the job's materials"
expect_jq "[.lines[] | select(.section == \"drawers\")] | length == 2 and all(.skipOrder == false and .source == \"joinr\" and .catalogueItemId != null)"   "the two drawer lines are ordinary Materials lines, each tied to its catalogue item"
m11dw_notifs "$DPM" drawers.check "Drawers to check: $M11_DW_Q1_SITE"
expect_eq "$M11_DW_N" "0" "nobody is asked to check a grid"

echo "--- Joinr: malformed drawer lines import without drawers (section 15.22) ---"
M11_DW_LOG_CURSORS=""
m11dw_bad() { # N DRAWERS-JSON
  local root
  root=$(m11dw_root "$1")
  m11dw_quote "$root" "CI-M11-$M11_DW_TAG-$1" "M11 Drawer Site Bad $1 $M11_DW_TAG" ". + {drawers: $2}"
  M11_DW_LOG_CURSORS="$M11_DW_LOG_CURSORS $1:$(printf '%s' "$M11_DW_OUT" | jq -r '.cursor')"
}
for n in 4 5 6 8; do m11dw_hold "$n"; done
m11dw_bad 4 '[{"section":"drawers","name":"M11 Drawer Bad","qty":-1}]'
m11dw_bad 5 "[{\"section\":\"drawers\",\"name\":\"$(printf 'x%.0s' $(seq 1 201))\",\"qty\":1}]"
m11dw_bad 6 '[{"section":"doors","name":"M11 Drawer Bad","qty":1}]'
m11dw_bad 8 '"not a list"'
m11dw_import "four malformed quotes"
M11_DW_LOGS=$(docker logs "$CONTAINER" 2>&1)
for entry in $M11_DW_LOG_CURSORS; do
  n=${entry%%:*}; cur=${entry#*:}
  expect_eq "$(m11dw_intake "$(m11dw_root "$n")" state)" "new" "malformed quote $n is imported"
  expect_eq "$(m11dw_sql "SELECT payload FROM joinr_intake WHERE root_quote_id = '$(m11dw_root "$n")'" | jq -c '.[0].payload | fromjson | .drawers')" \
    "null" "quote $n is stored with drawers not reported"
  grep -qF "[joinr] item $cur: drawers not read (drawers" <<<"$M11_DW_LOGS" \
    || fail "malformed quote $n is logged as drawers not read"
  ok
  m11dw_notifs "$ADMIN" joinr.drawers "Drawers not read from Joinr: CI-M11-$M11_DW_TAG-$n M11 Drawer Site Bad $n $M11_DW_TAG"
  expect_eq "$M11_DW_N" "1" "admin is told about quote $n's drawers"
done
case $M11_DW_LOGS in *"M11 Drawer Bad"*) fail "a refused drawer line's value appears in the logs" ;; *) ok ;; esac
m11dw_import "the same malformed quotes again"
m11dw_notifs "$ADMIN" joinr.drawers "Drawers not read from Joinr: CI-M11-$M11_DW_TAG-4 M11 Drawer Site Bad 4 $M11_DW_TAG"
expect_eq "$M11_DW_N" "1" "a repeat of the same item sends no second notice"
req GET "/api/notifications?limit=100" "$DPM"
expect_jq "[.rows[] | select(.kind == \"joinr.drawers\")] | length == 0" "dpm (no users.admin) isn't told"
M11_DW_I4=$(m11dw_intake "$(m11dw_root 4)" id)
m11dw_release 4
req POST "/api/joinr/intake/$M11_DW_I4/accept" "$ADMIN" '{}'
expect_status 200 "admin accepts a quote whose drawers were malformed"
M11_DW_J4=$(jqr '.job.id')
m11dw_lines "$M11_DW_J4"
expect_jq '(.lines | length) == 0 and .joinr.drawers == null and .canFill == false' "no drawer line, nothing reported"

echo "--- tidy up: stop the stand-in and remove the Joinr set-up ---"
m11dw_fake POST /_control/stop
docker exec "$CONTAINER" rm -f /data/config/joinr-api-key /data/config/joinr-base-url
req GET /api/joinr/status "$DPM"
expect_status 200 "status after the tidy-up"
expect_jq '.configured == false' "Joinr is no longer set up"
