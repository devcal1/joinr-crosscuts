# Orders & materials lanes and the catalogue filter (0.2.43, migration 080, docs/plans/orders-materials-plan.md;
# Todd's decisions 2026-12-09). Sourced by ci/smoke.sh after the jobpage-materials suite, so it shares that
# script's helpers (step, req, expect_status, expect_jq, expect_eq, jqr, create_user, login, own_password,
# new_jar, fail, ok), the cookie jars ($ADMIN, the owner; $DPM design_pm; $ORDR ordering; $SCHED), $BASE,
# $WORK and $CONTAINER. No shebang and no `set`: the caller owns both. Made-up names only (tagged LN).
#
# A stand-in Joinr (ci/fake-joinr.js) runs inside the container on 127.0.0.1:4999 (no earlier suite uses
# it by now; the guard suite after this one starts its own) and is stopped at the end. Never run two
# smokes at once. Each quote carries its own tagged catalogue items, so switching them never touches
# another suite's lines.
#
# Covered: migration 080; drawers on a new quote arrive as ordinary lines (no grid); the catalogue list,
# owner only (a non-owner admin, ordering and logged out refused, page and API); switching an item off
# drops only not-yet-ordered lines (an unsent line is left out, a To order line's order line is removed,
# an ordered line stays); a quote filled while an item is off brings its line in left out; switching on
# returns the unsent lines (removed order lines are not restored); All on / All off; Mark ordered and
# Receive as the lanes do them; a line added by hand; an old drawer grid line marked ordered, edited and
# deleted like any plain line.

# ============================================================================
step "jobpage-lanes. drawers as ordinary lines, the catalogue filter, the lanes' order actions"
# ============================================================================

LN_TAG=$(date +%s)
LN_KEY='ci-joinr-smoke-key-ln-7d2a9c41e5b8f036'
LN_PORT=4999
LN_OUT=""

ln_fake() { # METHOD PATH [json] -> LN_OUT
  LN_OUT=$(docker exec "$CONTAINER" node -e '
const [m, p, b] = process.argv.slice(1);
fetch("http://127.0.0.1:4999" + p, { method: m, headers: { "content-type": "application/json" }, body: b || undefined })
  .then(async (r) => { process.stdout.write(await r.text()); if (!r.ok) process.exit(1); })
  .catch((e) => { console.error(String(e)); process.exit(1); });' "$1" "$2" "${3:-}") \
    || fail "fake joinr $1 $2 failed: ${LN_OUT:0:300}"
}

ln_sql() { # read-only SQL -> rows as JSON
  docker exec "$CONTAINER" node -e '
const D = require("better-sqlite3");
const db = new D("/data/db/photos.db", { readonly: true });
const [sql, ...args] = process.argv.slice(1);
process.stdout.write(JSON.stringify(db.prepare(sql).all(...args)));' "$@" | tr -d '\r'
}

ln_exec() { # a write -> "ok" or the error's message
  docker exec "$CONTAINER" node -e '
const D = require("better-sqlite3");
const d = new D("/data/db/photos.db");
d.pragma("busy_timeout = 5000");
d.pragma("foreign_keys = ON");
try { const [sql, ...args] = process.argv.slice(1); d.prepare(sql).run(...args); process.stdout.write("ok"); }
catch (e) { process.stdout.write(String(e.message)); }
d.close();' "$@" | tr -d '\r'
}

ln_sync() {
  req POST /api/joinr/sync "$DPM" '{}'
  expect_status 200 "$1 (first call)"
  req POST /api/joinr/sync "$DPM" '{}'
  expect_status 200 "$1"
  expect_jq '.ok == true' "$1 is ok"
}

ln_intake() { # ROOT FIELD
  ln_sql "SELECT $2 AS v FROM joinr_intake WHERE root_quote_id = '$1'" | jq -r '.[0].v // "null"'
}

# ln_line SECTION TITLE UNIT NAME QTY: one priced materials line of a quote, as Joinr sends it.
ln_line() {
  jq -nc --arg s "$1" --arg t "$2" --arg u "$3" --arg n "$4" --argjson q "$5" \
    '{section:$s, sectionTitle:$t, kind:"simple", costBucket:"materials", hoursBucket:null, unit:$u, name:$n, qty:$q, unitRateCents:1000, lineTotalCents:($q*1000)}'
}

# ln_quote ROOT QNUM SITE LINES-JSON: a won quote whose `quote` holds one room with those lines.
ln_quote() {
  ln_fake POST /_control/event "$(jq -nc --arg r "$1" --arg q "$2" --arg s "$3" --argjson lines "$4" \
    '{rootQuoteId:$r, quoteId:$r, revision:1, quoteNumber:$q, siteAddress:$s, clientName:"LN Client", wonAt:"2099-04-01T01:00:00Z",
      valueIncGstCents:500000, spec:{sheetCount:10}, quote:{rooms:[{id:"room-ln", name:"Kitchen", lines:$lines, customItems:[]}]}}')"
}

LN_BOARD="LN Board 16mm $LN_TAG"
LN_DRAWER="LN Drawer 500 $LN_TAG"
LN_INNER="LN Inner drawer 450 $LN_TAG"
LN_HINGE="LN Hinge $LN_TAG"
LN_SCREWS="LN Screws $LN_TAG"
LN_ALL=$(jq -nc --argjson a "$(ln_line boardEdge 'Board & Edge' sheets "$LN_BOARD" 10)" --argjson b "$(ln_line drawers Drawers ea "$LN_DRAWER" 6)" \
  --argjson c "$(ln_line innerDrawers 'Inner Drawers' ea "$LN_INNER" 2)" --argjson d "$(ln_line hardware Hardware ea "$LN_HINGE" 20)" \
  --argjson e "$(ln_line hardware Hardware ea "$LN_SCREWS" 1)" '[$a,$b,$c,$d,$e]')
LN_RA=e4300000-0000-4000-8000-$(printf '%012d' "$LN_TAG")
LN_RB=e4300001-0000-4000-8000-$(printf '%012d' "$LN_TAG")
LN_RC=e4300002-0000-4000-8000-$(printf '%012d' "$LN_TAG")

echo "--- migration 080 ---"
expect_eq "$(ln_sql "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'joinr_catalogue_items'" | jq -r '.[0].n')" "1" "the catalogue items table exists"
LN_COLS=$(ln_sql "SELECT group_concat(name) AS v FROM pragma_table_info('job_materials')" | jq -r '.[0].v')
for c in catalogue_item_id skip_reason; do
  case ",$LN_COLS," in *",$c,"*) ok ;; *) fail "job_materials has no column $c: $LN_COLS" ;; esac
done
LN_R=$(ln_exec "INSERT INTO job_materials (job_id, section, name, source, skip_order, skip_reason) VALUES ((SELECT MIN(id) FROM jobs), 'other', 'LN bad reason', 'manual', 1, 'whim')")
case $LN_R in *CHECK*) ok ;; *) fail "skip_reason 'whim': expected a CHECK failure, got: $LN_R" ;; esac

echo "--- the page and the menu ---"
req GET /catalogue.html "$ADMIN"
expect_status 302 "the owner opens /catalogue.html"
expect_eq "$(hdr location)" "/settings.html#catalogue" "it is a section of Settings"
req GET /settings.html "$ADMIN"
case $BODY in *'data-pane="catalogue" data-needs="catalogue.admin" hidden'*'catalogue.js'*) ok ;; *) fail "settings.html has no hidden, owner-only Catalogue filter section" ;; esac
req GET /shell/shell.js "$ADMIN"
case $BODY in *'"/catalogue.html": "/settings.html"'*) ok ;; *) fail "shell.js: the Catalogue filter does not light up Settings" ;; esac
req GET /jobmaterials.js "$ADMIN"
case $BODY in *'/api/orders/mark-ordered'*'Added by hand'*'catalogue filter'*) ok ;; *) fail "jobmaterials.js lacks the lanes' Mark ordered, Added by hand or the catalogue line" ;; esac

echo "--- owner only ---"
LN_ADM_USER="ln.admin.$LN_TAG@example.test"
LN_ADM_PW="Ln-Adm-Passw0rd-$LN_TAG"
create_user "$LN_ADM_USER" "LN Second Admin" "Tmp-$LN_ADM_PW" admin
LN_ADM_ID=$CREATED_ID
LN_ADM="$WORK/jar-ln-adm"
new_jar "$LN_ADM"
login "$LN_ADM" "$LN_ADM_USER" "Tmp-$LN_ADM_PW"
expect_status 200 "login the second admin"
own_password "$LN_ADM" "Tmp-$LN_ADM_PW" "$LN_ADM_PW"
req GET /api/auth/me "$LN_ADM"
expect_jq '.user.isOwner == false and (.user.perms | index("catalogue.admin")) == null and (.user.perms | index("users.admin")) != null' "an admin, not the owner, without catalogue.admin"
req GET /api/catalogue-items "$LN_ADM"
expect_status 403 "a non-owner admin GET /api/catalogue-items"
req GET /catalogue.html "$LN_ADM"
expect_status 403 "a non-owner admin GET /catalogue.html"

echo "--- automatic messages: an admin who isn't the owner sees the states and can't switch (0.2.61) ---"
req GET /api/settings/messages "$LN_ADM"
expect_status 200 "the second admin reads the list"
expect_jq '.canSwitch == false and ([.messages[] | select(.id == "shift_reminder")][0].on == true)' "read only"
req PUT /api/settings/messages/shift_reminder "$LN_ADM" '{"on":false}'
expect_status 403 "the second admin can't switch one off"
req PUT /api/settings/messages/task_reminder "$LN_ADM" '{"on":true}'
expect_status 403 "or on"
req PUT /api/settings "$LN_ADM" '{"shift":{"reminderTime":""}}'
expect_status 403 "clearing the shift reminder's time is switching it off, so the owner's too"
req PUT /api/settings "$LN_ADM" '{"shift":{"reminderTime":"16:05"}}'
expect_status 200 "but any admin may change the time"
req PUT /api/settings "$LN_ADM" '{"shift":{"reminderTime":"16:00"}}'
expect_status 200 "back to 16:00"
req GET /api/settings/messages "$ADMIN"
expect_jq '[.messages[] | select(.id == "shift_reminder" or .id == "task_reminder") | .on] | sort == [false, true]' "nothing was switched"
req GET /api/catalogue-items "$ORDR"
expect_status 403 "ordering GET /api/catalogue-items"
req GET /api/catalogue-items
expect_status 401 "logged out GET /api/catalogue-items"
req PATCH /api/catalogue-items/1 "$LN_ADM" '{"orderable":false}'
expect_status 403 "a non-owner admin cannot switch an item"
req POST /api/catalogue-items/bulk "$LN_ADM" '{"ids":[1],"orderable":false}'
expect_status 403 "a non-owner admin cannot switch a section"
req PUT "/api/users/$LN_ADM_ID/overrides/catalogue.admin" "$LN_ADM" '{"effect":"grant"}'
expect_status 403 "a non-owner admin cannot grant catalogue.admin"

echo "--- start the stand-in Joinr ---"
docker exec "$CONTAINER" rm -f /data/config/joinr-api-key /data/config/joinr-base-url
if docker exec "$CONTAINER" node -e 'fetch("http://127.0.0.1:4999/_control/requests").then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))' 2>/dev/null; then
  ln_fake POST /_control/stop
  sleep 1
fi
docker cp "$(dirname "$0")/fake-joinr.js" "$CONTAINER":/tmp/fake-joinr.js
docker exec -d "$CONTAINER" node /tmp/fake-joinr.js "$LN_PORT" "$LN_KEY"
ln_up=""
for _ in $(seq 1 30); do
  if docker exec "$CONTAINER" node -e 'fetch("http://127.0.0.1:4999/_control/requests").then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))' 2>/dev/null; then
    ln_up=1
    break
  fi
  sleep 0.5
done
[ -n "$ln_up" ] || fail "the stand-in Joinr did not start"
ok
docker exec "$CONTAINER" sh -c "printf '%s\n' 'http://127.0.0.1:$LN_PORT' > /data/config/joinr-base-url"
docker exec "$CONTAINER" sh -c "printf '%s\n' '$LN_KEY' > /data/config/joinr-api-key"
ln_exec "UPDATE integration_sync SET cursor = NULL WHERE name = 'joinr'" >/dev/null
ln_sync "the first sync stores a position"

echo "--- drawers on a new quote arrive as ordinary lines ---"
ln_quote "$LN_RA" "CI-LN-$LN_TAG-A" "1 LN Lane Street $LN_TAG" "$LN_ALL"
ln_sync "sync quote A"
expect_eq "$(ln_intake "$LN_RA" state)" "accepted" "quote A made a job by itself"
LN_A=$(ln_intake "$LN_RA" job_id)
req GET "/api/job-records/$LN_A/materials" "$DPM"
expect_status 200 "job A's materials"
expect_jq "(.lines | length) == 5 and all(.lines[]; .source == \"joinr\" and .catalogueItemId != null and .skipOrder == false)" "five quote lines, each tied to its catalogue item, none left out"
expect_jq "(.lines[] | select(.name == \"$LN_DRAWER\") | .section == \"drawers\" and .qty == 6) and (.lines[] | select(.name == \"$LN_INNER\") | .section == \"drawers\" and .notes == \"Kitchen (inner drawers)\")" "the drawers and inner drawers are ordinary Drawers lines"
req GET "/api/job-records/$LN_A/drawers" "$DPM"
expect_jq '(.lines | length) == 0' "no drawer grid line was made"

echo "--- the catalogue list ---"
req GET /api/catalogue-items "$ADMIN"
expect_status 200 "the owner GET /api/catalogue-items"
expect_jq "[.items[] | select(.name | endswith(\"$LN_TAG\"))] | length == 5 and all(.orderable == true and .jobCount == 1 and .lastQuoteNumber == \"CI-LN-$LN_TAG-A\")" "the five items, all on, each on one job"
expect_jq "(.items[] | select(.name == \"$LN_INNER\") | .section == \"innerDrawers\" and .sectionTitle == \"Inner Drawers\") and (.items[] | select(.name == \"$LN_HINGE\") | .section == \"hardware\" and .openLines == 1 and .openJobs == 1)" "each item keeps its Joinr section; the hinge has one not-yet-ordered line"
LN_I_BOARD=$(jqr ".items[] | select(.name == \"$LN_BOARD\") | .id")
LN_I_HINGE=$(jqr ".items[] | select(.name == \"$LN_HINGE\") | .id")
LN_I_SCREWS=$(jqr ".items[] | select(.name == \"$LN_SCREWS\") | .id")
LN_I_DRAWER=$(jqr ".items[] | select(.name == \"$LN_DRAWER\") | .id")
req PATCH "/api/catalogue-items/$LN_I_HINGE" "$ADMIN" '{"orderable":"no"}'
expect_status 400 "orderable must be true or false"
req PATCH /api/catalogue-items/99999999 "$ADMIN" '{"orderable":false}'
expect_status 404 "an item that doesn't exist"
req POST /api/catalogue-items/bulk "$ADMIN" '{"ids":[],"orderable":false}'
expect_status 400 "bulk needs ids"

echo "--- job A: send, then order the board ---"
req GET "/api/job-records/$LN_A/materials" "$DPM"
LN_IDS=$(jqr '[.lines[].id] | map(tostring) | join(" ")')
for id in $LN_IDS; do
  req PATCH "/api/job-records/$LN_A/materials/$id" "$DPM" '{"supplier":"LN Supply Co","colour":"LN White"}'
  expect_status 200 "a supplier and a colour for line $id"
done
req PATCH "/api/job-records/$LN_A" "$DPM" '{"requestedInstallDate":"2031-07-01"}'
expect_status 200 "requested install"
req GET "/api/job-records/$LN_A/project/send-preview" "$DPM"
expect_jq '.ready == true and .lineCount == 5' "ready to send five lines"
LN_FP=$(jqr '.fingerprint')
req POST "/api/job-records/$LN_A/project/send-now" "$DPM" "{\"fingerprint\":\"$LN_FP\"}"
expect_status 200 "send revision A"
expect_jq '.created == 5' "five order lines, the drawers among them"
req GET "/api/job-records/$LN_A/materials" "$DPM"
LN_L_BOARD=$(jqr ".lines[] | select(.name == \"$LN_BOARD\") | .id")
LN_L_HINGE=$(jqr ".lines[] | select(.name == \"$LN_HINGE\") | .id")
LN_L_SCREWS=$(jqr ".lines[] | select(.name == \"$LN_SCREWS\") | .id")
LN_O_BOARD=$(jqr ".lines[] | select(.name == \"$LN_BOARD\") | .orderId")
LN_O_HINGE=$(jqr ".lines[] | select(.name == \"$LN_HINGE\") | .orderId")
LN_O_SCREWS=$(jqr ".lines[] | select(.name == \"$LN_SCREWS\") | .orderId")
LN_O_DRAWER=$(jqr ".lines[] | select(.name == \"$LN_DRAWER\") | .orderId")
req PATCH "/api/orders/$LN_O_BOARD" "$ORDR" '{"status":"ordered"}'
expect_status 200 "ordering marks the board ordered"

echo "--- job B: the hinge, not sent ---"
ln_quote "$LN_RB" "CI-LN-$LN_TAG-B" "2 LN Lane Street $LN_TAG" "[$(ln_line hardware Hardware ea "$LN_HINGE" 8)]"
ln_sync "sync quote B"
LN_B=$(ln_intake "$LN_RB" job_id)
req GET "/api/job-records/$LN_B/materials" "$DPM"
expect_jq "(.lines | length) == 1 and .lines[0].catalogueItemId == $LN_I_HINGE and .lines[0].ordered == false" "job B's hinge line is the same catalogue item, not sent"
LN_LB_HINGE=$(jqr '.lines[0].id')

echo "--- switching off drops only not-yet-ordered lines ---"
req PATCH "/api/catalogue-items/$LN_I_BOARD" "$ADMIN" '{"orderable":false}'
expect_status 200 "the owner switches the board off"
expect_jq '.item.orderable == false and .dropped == 0 and .ordersRemoved == 0 and .kept == 1' "the ordered board line is kept"
req PATCH "/api/catalogue-items/$LN_I_SCREWS" "$ADMIN" '{"orderable":false}'
expect_status 200 "the owner switches the screws off"
expect_jq ".dropped == 1 and .ordersRemoved == 1 and .kept == 0 and .jobIds == [$LN_A]" "the sent screws line drops, its To order line removed"
req PATCH "/api/catalogue-items/$LN_I_HINGE" "$ADMIN" '{"orderable":false}'
expect_status 200 "the owner switches the hinge off"
expect_jq ".dropped == 2 and .ordersRemoved == 1 and (.jobIds | sort) == ([$LN_A, $LN_B] | sort) and .item.leftOut == 2 and .item.openLines == 0" "both hinge lines drop: job A's sent one and job B's unsent one"
req GET "/api/job-records/$LN_A/materials" "$DPM"
expect_jq "(.lines[] | select(.id == $LN_L_BOARD) | .skipOrder == false and .orderStatus == \"ordered\") and (.lines[] | select(.id == $LN_L_SCREWS) | .skipOrder == true and .skipReason == \"catalogue\" and .ordered == false) and (.lines[] | select(.id == $LN_L_HINGE) | .skipOrder == true and .skipReason == \"catalogue\")" "job A: the board stays ordered; the screws and hinge are left out by the catalogue"
req GET "/api/job-records/$LN_B/materials" "$DPM"
expect_jq '.lines[0].skipOrder == true and .lines[0].skipReason == "catalogue"' "job B: the hinge is left out by the catalogue"
expect_eq "$(ln_sql "SELECT (deleted_at IS NOT NULL) AS d FROM orders WHERE id = ?" "$LN_O_SCREWS" | jq -r '.[0].d')" "1" "the screws' To order line is soft-deleted"
expect_eq "$(ln_sql "SELECT status, (deleted_at IS NOT NULL) AS d FROM orders WHERE id = ?" "$LN_O_BOARD" | jq -c '.[0]')" '{"status":"ordered","d":0}' "the board's order line is untouched"
req GET "/api/audit?action=catalogue.item" "$ADMIN"
expect_jq "[.rows[] | select(.entityType == \"catalogue_item\" and (.entityId | tostring) == \"$LN_I_HINGE\")] | length >= 1" "the switch is audited"

echo "--- a quote filled while an item is off brings its line in left out ---"
ln_quote "$LN_RC" "CI-LN-$LN_TAG-C" "3 LN Lane Street $LN_TAG" "[$(ln_line hardware Hardware ea "$LN_SCREWS" 3), $(ln_line drawers Drawers ea "$LN_DRAWER" 2)]"
ln_sync "sync quote C"
LN_C=$(ln_intake "$LN_RC" job_id)
req GET "/api/job-records/$LN_C/materials" "$DPM"
expect_jq "(.lines[] | select(.name == \"$LN_SCREWS\") | .skipOrder == true and .skipReason == \"catalogue\") and (.lines[] | select(.name == \"$LN_DRAWER\") | .skipOrder == false)" "the screws come in left out; the drawer is an ordinary line"
req GET "/api/job-records/$LN_C/project/send-preview" "$DPM"
expect_jq "(.lines | map(.name) | index(\"$LN_SCREWS\")) == null" "a catalogue-left-out line is not in the order"

echo "--- switching on returns the unsent lines; removed order lines stay removed ---"
req PATCH "/api/catalogue-items/$LN_I_HINGE" "$ADMIN" '{"orderable":true}'
expect_status 200 "the owner switches the hinge back on"
expect_jq ".returned == 2 and .dropped == 0 and (.jobIds | sort) == ([$LN_A, $LN_B] | sort)" "both hinge lines come back"
req GET "/api/job-records/$LN_A/materials" "$DPM"
expect_jq "(.lines[] | select(.id == $LN_L_HINGE) | .skipOrder == false and .skipReason == null and .ordered == false)" "job A's hinge is back, unsent (its old order line was removed)"
expect_eq "$(ln_sql "SELECT (deleted_at IS NOT NULL) AS d FROM orders WHERE id = ?" "$LN_O_HINGE" | jq -r '.[0].d')" "1" "the removed To order line is not restored"
req GET "/api/job-records/$LN_B/materials" "$DPM"
expect_jq '.lines[0].skipOrder == false and .lines[0].skipReason == null' "job B's hinge is back"
req POST /api/catalogue-items/bulk "$ADMIN" "{\"ids\":[$LN_I_BOARD,$LN_I_SCREWS],\"orderable\":true}"
expect_status 200 "All on for the board and screws"
expect_jq '.count == 2 and .returned == 2' "the two screws lines (jobs A and C) come back; the board had nothing left out"
req POST /api/catalogue-items/bulk "$ADMIN" "{\"ids\":[$LN_I_DRAWER],\"orderable\":false}"
expect_status 200 "All off for the drawer"
expect_jq '.count == 1 and .dropped == 2 and .ordersRemoved == 1' "job A's sent drawer line and job C's unsent one drop"
req POST /api/catalogue-items/bulk "$ADMIN" "{\"ids\":[$LN_I_DRAWER],\"orderable\":true}"
expect_jq '.returned == 2' "and come back"

echo "--- the lanes' Mark ordered and Receive ---"
req GET "/api/job-records/$LN_A/project/send-preview" "$DPM"
expect_jq '.ready == true' "job A changed: ready to send revision B"
LN_FP=$(jqr '.fingerprint')
req POST "/api/job-records/$LN_A/project/send-now" "$DPM" "{\"fingerprint\":\"$LN_FP\"}"
expect_status 200 "send revision B"
req GET "/api/job-records/$LN_A/orders" "$DPM"
LN_TO=$(jqr '[.[] | select(.status == "to_order" and .supplier == "LN Supply Co") | .id]')
expect_jq '[.[] | select(.status == "to_order" and .supplier == "LN Supply Co")] | length == 4' "four To order lines from LN Supply Co (inner drawer, plus hinge, screws and drawer sent again)"
req POST /api/orders/mark-ordered "$ORDR" "{\"orderIds\":$LN_TO,\"expectedDate\":\"2031-06-01\",\"supplierRef\":\"LN-REF-$LN_TAG\"}"
expect_status 200 "Mark 4 ordered (one supplier, one PO), as the lane's form sends it"
expect_jq '.count == 4 and (.supplierOrder.poNumber | startswith("PO-"))' "four ordered on one PO"
LN_ONE=$(printf '%s' "$LN_TO" | jq -r '.[0]')
req PATCH "/api/orders/$LN_ONE" "$ORDR" '{"status":"received"}'
expect_status 200 "Receive one line, as the lane's Receive does"
req GET "/api/job-records/$LN_A/materials" "$DPM"
expect_jq "([.lines[] | select(.orderStatus == \"received\")] | length) == 1 and ([.lines[] | select(.orderStatus == \"ordered\")] | length) == 4" "one in, four ordered (the board and three more)"
req PATCH "/api/orders/$LN_ONE" "$SCHED" '{"status":"ordered"}'
expect_status 403 "scheduling cannot change an order line"

echo "--- a line added by hand ---"
req POST "/api/job-records/$LN_A/orders" "$ADMIN" '{"supplier":"LN Hire Co","description":"LN trolley hire","quantity":1}'
expect_status 201 "an order line typed straight into Orders"
LN_HAND=$(jqr '.order.id // .id')
req GET "/api/job-records/$LN_A/materials" "$DPM"
expect_jq "[.lines[] | select(.orderId == $LN_HAND)] | length == 0" "no material line points at it (the Added by hand group)"
req PATCH "/api/orders/$LN_HAND" "$ORDR" '{"status":"ordered"}'
expect_status 200 "it is marked ordered from the group"

echo "--- an old drawer grid line is ordered like any plain line ---"
req POST /api/job-records "$DPM" "{\"name\":\"LN old drawers $LN_TAG\",\"stage\":\"won\"}"
expect_status 201 "an old job"
LN_D=$(jqr '.id')
req POST "/api/job-records/$LN_D/orders" "$ADMIN" '{"supplier":"LN Drawer Co","description":"Drawers (EDGE): 4 x Mid 126/500","quantity":4}'
LN_G1=$(jqr '.order.id // .id')
req POST "/api/job-records/$LN_D/orders" "$ADMIN" '{"supplier":"LN Drawer Co","description":"Drawers (DTC): 2 x 178/450","quantity":2}'
LN_G2=$(jqr '.order.id // .id')
req POST "/api/job-records/$LN_D/orders" "$ADMIN" '{"supplier":"LN Drawer Co","description":"Drawers (EDGE): 1 x Low 93/450","quantity":1}'
LN_G3=$(jqr '.order.id // .id')
for g in "$LN_G1:edge" "$LN_G2:dtc" "$LN_G3:edge"; do
  expect_eq "$(ln_exec "INSERT INTO order_drawers (order_id, brand, source) VALUES (${g%%:*}, '${g#*:}', 'manual')")" "ok" "drawer grid link for order ${g%%:*}, as 0.2.42 made it"
done
req GET "/api/job-records/$LN_D/orders" "$DPM"
expect_jq "[.[] | select(.kind == \"drawers\")] | length == 3" "the three lines are drawer grid lines"
req PATCH "/api/orders/$LN_G1" "$ORDR" '{"status":"ordered"}'
expect_status 200 "an old grid line is marked ordered on its own"
req POST /api/orders/mark-ordered "$ORDR" "{\"orderIds\":[$LN_G2]}"
expect_status 200 "and another with Mark ordered (a PO)"
req PATCH "/api/orders/$LN_G1" "$ADMIN" '{"supplier":"LN Drawer Co 2","description":"Drawers (EDGE): 4 x Mid 126/500, recut"}'
expect_status 200 "its supplier and description can be edited"
req PATCH "/api/orders/$LN_G1" "$ORDR" '{"status":"to_order"}'
expect_status 200 "Undo ordered on an old grid line"
req POST "/api/orders/$LN_G3/delete" "$ADMIN" '{}'
expect_status 200 "an old To order grid line can be deleted"

echo "--- tidy up: stop the stand-in, remove the Joinr set-up and the second admin ---"
ln_fake POST /_control/stop
docker exec "$CONTAINER" rm -f /data/config/joinr-api-key /data/config/joinr-base-url
req PATCH "/api/users/$LN_ADM_ID" "$ADMIN" '{"disabled":true}'
expect_status 200 "the owner disables the second admin"
req GET /api/joinr/status "$DPM"
expect_jq '.configured == false' "Joinr is no longer set up"

echo "Lanes and catalogue filter smoke test passed."
