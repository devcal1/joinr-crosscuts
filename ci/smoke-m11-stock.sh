# M11 smoke, Wave 1 B: the monthly stock order, the board stocktake, and the stock
# part of Deliveries. Sourced by ci/smoke.sh after the M10 suites, so it shares that script's
# helpers (step, req, expect_status, expect_jq, expect_eq, jqr, fail, ok) and the cookie jars
# ($ADMIN $ORDR $WSMGR $ACCT $DPM $SCHED). No shebang and no `set`: the caller owns both.
# It does not assume a pristine database: its items and boards carry a run tag, each part works in
# a past month that has no record yet (found through the API), and it checks only its own rows
# (notifications by their link or title, deliveries by their id). Made-up names only (this repo is
# public). Today is the server's.
# Contract: docs/plans/m11-contracts.md sections 7, 8, 9, 11.8 and 12.2.
# 0.2.27 (docs/plans/stock-orders-contracts.md): the Order tab is closed (marking a group ordered, typing
# Order and "nothing to order" are 409), so the fortnights "ordered" here are made as a database from before
# the change would hold them (m11_st_ordered); ci/smoke-stock-orders.sh covers the monthly stock order.

# ============================================================================
step "m11. stock order, board stocktake, stock deliveries"
# ============================================================================

M11_ST_TAG=$(date +%s)
M11_ST_SUPA="M11 Stock Supplier A $M11_ST_TAG"
M11_ST_SUPB="M11 Stock Supplier B $M11_ST_TAG"

# m11_st_label PERIOD: "October 2026".
m11_st_label() {
  LC_ALL=C date -u -d "$1-01" '+%B %Y'
}

# m11_st_free PATH: sets M11_ST_FREE to the earliest month from 2001-01 that PATH (a list of
# {months: [{period}]}) doesn't list, so each run works in a month of its own.
m11_st_free() {
  req GET "$1" "$ORDR"
  expect_status 200 "ordr GET $1"
  local used y m p
  used=$(jqr '.months[].period')
  for y in $(seq 2001 2020); do
    for m in 01 02 03 04 05 06 07 08 09 10 11 12; do
      p="$y-$m"
      if ! printf '%s\n' "$used" | grep -qx "$p"; then
        M11_ST_FREE=$p
        return 0
      fi
    done
  done
  fail "no free month for $1"
}

# m11_st_notifs JAR KIND LINK: sets M11_ST_N to how many KIND notifications the user has with LINK.
m11_st_notifs() {
  req GET "/api/notifications?limit=100" "$1"
  expect_status 200 "GET /api/notifications"
  M11_ST_N=$(jqr "[.rows[] | select(.kind == \"$2\" and .link == \"$3\")] | length")
}

# m11_st_sql SQL: runs SQL against the database (an old ordered group can't be made through the API now).
m11_st_sql() {
  docker exec "$CONTAINER" node -e '
const D = require("better-sqlite3");
const d = new D("/data/db/photos.db");
d.pragma("busy_timeout = 5000");
d.pragma("foreign_keys = ON");
try { d.exec(process.argv[1]); process.stdout.write("ok"); }
catch (e) { process.stdout.write(String(e.message)); }
d.close();' "$1" | tr -d '\r'
}

# m11_st_ordered PERIOD SUPPLIER ORDER_QTY ITEM_ID DATE: the old Order tab's result: an order quantity on
# the item's line and the supplier's group ordered on DATE (expected the same day).
m11_st_ordered() {
  m11_st_sql "UPDATE stock_order_lines SET order_qty = $3 WHERE stock_item_id = $4 AND stock_order_id = (SELECT id FROM stock_orders WHERE period = '$1');
INSERT INTO stock_order_groups (stock_order_id, supplier, ordered_date, ordered_by, expected_date) VALUES ((SELECT id FROM stock_orders WHERE period = '$1'), '$2', '$5', (SELECT MIN(id) FROM users), '$5');" >/dev/null
}

# m11_st_me JAR: sets M11_ST_ID to that user's id.
m11_st_me() {
  req GET /api/auth/me "$1"
  expect_status 200 "GET /api/auth/me"
  M11_ST_ID=$(jqr '.user.id')
}

req GET /api/orders/deliveries "$ADMIN"
expect_status 200 "admin reads the server's today"
M11_ST_TODAY=$(jqr '.date')
M11_ST_THIS=${M11_ST_TODAY:0:7}
M11_ST_NEXT=$(date -u -d "$M11_ST_THIS-01 +1 month" +%Y-%m)
m11_st_me "$WSMGR"
M11_ST_WSMGR_ID=$M11_ST_ID

echo "--- access ---"
req GET /api/stock/items "$WSMGR"
expect_status 200 "wsmgr GET /api/stock/items"
req GET /api/stock/items "$ORDR"
expect_status 200 "ordr GET /api/stock/items"
req GET /api/stock/items "$ACCT"
expect_status 403 "acct GET /api/stock/items"
req GET /api/stock/items "$DPM"
expect_status 403 "dpm GET /api/stock/items"
# 0.2.6 (m27-contracts.md section 3): the workshop manager keeps the list too; a bad item is 400, not 403.
req POST /api/stock/items "$WSMGR" "{\"supplier\":\"$M11_ST_SUPA\"}"
expect_status 400 "wsmgr may add stock items (M27): one with no item is refused as bad, not forbidden"
req GET /api/boards "$WSMGR"
expect_status 200 "wsmgr GET /api/boards"
req GET /api/boards "$ACCT"
expect_status 403 "acct GET /api/boards"
# 0.2.32: the Edge stocktake, a copy of boards with its own data.
req GET /api/edges "$WSMGR"
expect_status 200 "wsmgr GET /api/edges"
req GET /api/edges "$ACCT"
expect_status 403 "acct GET /api/edges"

echo "--- the stock list ---"
req POST /api/stock/items "$ORDR" \
  "{\"supplier\":\"$M11_ST_SUPA\",\"code\":\"M11-A\",\"item\":\"M11 Test Hinge\",\"link\":\"https://example.com/m11-hinge\"}"
expect_status 201 "ordr adds item A"
expect_jq ".supplier == \"$M11_ST_SUPA\" and .code == \"M11-A\" and .active == true" "item A as sent, active"
M11_ST_IA=$(jqr '.id')
req POST /api/stock/items "$ORDR" "{\"supplier\":\"$M11_ST_SUPB\",\"item\":\"M11 Test Screw\"}"
expect_status 201 "ordr adds item B (no code, no link)"
expect_jq '.code == "" and .link == ""' "item B has no code or link"
M11_ST_IB=$(jqr '.id')
req POST /api/stock/items "$ORDR" "{\"supplier\":\"$M11_ST_SUPA\",\"item\":\"M11 Bad Link\",\"link\":\"ftp://example.com/x\"}"
expect_status 400 "a link that isn't http(s)"
req POST /api/stock/items "$ORDR" "{\"supplier\":\"$M11_ST_SUPA\"}"
expect_status 400 "an item without its name"
req POST /api/stock/items/reorder "$ORDR" "{\"ids\":[$M11_ST_IB,$M11_ST_IA]}"
expect_status 200 "ordr swaps A and B"
expect_jq "([.items[] | .id] | index($M11_ST_IB)) < ([.items[] | .id] | index($M11_ST_IA))" "B now sorts before A"
req POST /api/stock/items/reorder "$ORDR" "{\"ids\":[$M11_ST_IA,$M11_ST_IB]}"
expect_status 200 "ordr swaps them back"

echo "--- counting ---"
m11_st_free /api/stock/orders
M11_ST_P=$M11_ST_FREE
M11_ST_PL=$(m11_st_label "$M11_ST_P")
req GET "/api/stock/orders/$M11_ST_P" "$WSMGR"
expect_status 200 "wsmgr GET the month (no record yet)"
expect_jq ".period == \"$M11_ST_P\" and .state == \"counting\" and .counted == null" "an empty month is counting"
expect_jq "[.groups[] | select(.supplier == \"$M11_ST_SUPA\") | .lines[] | select(.itemId == $M11_ST_IA)] | length == 1" \
  "item A is listed in its group"
req GET /api/stock/orders "$ORDR"
expect_jq "[.months[] | select(.period == \"$M11_ST_P\")] | length == 0" "reading a month writes nothing"
req PUT "/api/stock/orders/$M11_ST_P/have" "$WSMGR" "{\"lines\":[{\"itemId\":$M11_ST_IA,\"have\":1.5}]}"
expect_status 400 "a fractional Have"
req PUT "/api/stock/orders/$M11_ST_P/have" "$WSMGR" \
  "{\"lines\":[{\"itemId\":$M11_ST_IA,\"have\":3},{\"itemId\":$M11_ST_IB,\"have\":10}]}"
expect_status 200 "wsmgr types Have"
expect_jq "[.groups[].lines[] | select(.itemId == $M11_ST_IA) | .have] == [3]" "item A has 3"
expect_jq "[.groups[].lines[] | select(.itemId == $M11_ST_IB) | .have] == [10]" "item B has 10"
m11_st_notifs "$ORDR" stock.counted "/orders.html?stock=$M11_ST_THIS"
M11_ST_N0=$M11_ST_N
req POST "/api/stock/orders/$M11_ST_P/counted" "$WSMGR"
expect_status 200 "wsmgr finishes the count"
expect_jq ".state == \"counted\" and .counted.by.id == $M11_ST_WSMGR_ID and .nothingToOrder == null" "the month is counted, by wsmgr, and stays counted until Ordering acts (section 15.19)"
m11_st_notifs "$ORDR" stock.counted "/orders.html?stock=$M11_ST_THIS"
expect_eq "$M11_ST_N" "$((M11_ST_N0 + 1))" "ordr is told the stock is counted (0.2.27: the link is the month on the Orders page)"
expect_jq "[.rows[] | select(.kind == \"stock.counted\" and .link == \"/orders.html?stock=$M11_ST_THIS\" and .title == \"Stock counted: $M11_ST_PL\") | .body] | length == 1 and .[0] == \"Nothing to add to the stock order from the count.\"" \
  "the notice names the count and says nothing was added (the items have no targets)"
req PUT "/api/stock/orders/$M11_ST_P/have" "$WSMGR" "{\"lines\":[{\"itemId\":$M11_ST_IA,\"have\":4}]}"
expect_status 409 "wsmgr Have after counting"
expect_jq '.error == "The count is finished; ask Ordering to reopen it"' "and says who reopens it"
req POST "/api/stock/orders/$M11_ST_P/reopen" "$WSMGR"
expect_status 403 "wsmgr reopens the count"
req POST "/api/stock/orders/$M11_ST_P/reopen" "$ORDR"
expect_status 200 "ordr reopens the count"
expect_jq '.state == "counting" and .counted == null' "the month is counting again"
req PUT "/api/stock/orders/$M11_ST_P/have" "$WSMGR" "{\"lines\":[{\"itemId\":$M11_ST_IA,\"have\":4}]}"
expect_status 200 "wsmgr corrects Have"
req POST "/api/stock/orders/$M11_ST_P/counted" "$WSMGR"
expect_status 200 "wsmgr finishes the count again"
expect_jq "[.groups[].lines[] | select(.itemId == $M11_ST_IA) | .have] == [4]" "the corrected Have stands"

echo "--- ordering (closed here since 0.2.27) ---"
req PUT "/api/stock/orders/$M11_ST_P/order" "$WSMGR" "{\"lines\":[{\"itemId\":$M11_ST_IA,\"order\":5}]}"
expect_status 403 "wsmgr types Order"
req PUT "/api/stock/orders/$M11_ST_P/order" "$ORDR" \
  "{\"lines\":[{\"itemId\":$M11_ST_IA,\"order\":5},{\"itemId\":$M11_ST_IB,\"order\":0}]}"
expect_status 409 "ordr can't type Order any more"
expect_jq '.error == "Stock is ordered on the Orders page now"' "and is told where stock is ordered"
req POST "/api/stock/orders/$M11_ST_P/groups" "$WSMGR" "{\"supplier\":\"$M11_ST_SUPA\"}"
expect_status 403 "wsmgr marks a group ordered"
req POST "/api/stock/orders/$M11_ST_P/groups" "$ORDR" "{\"supplier\":\"$M11_ST_SUPA\"}"
expect_status 409 "ordr can't mark a group ordered any more"
expect_jq '.error == "Stock is ordered on the Orders page now"' "with the same sentence"
req POST "/api/stock/orders/$M11_ST_P/groups" "$ORDR" "{\"supplier\":\"$M11_ST_SUPA\",\"undo\":true}"
expect_status 409 "undoing a group that was never ordered"
req GET /api/orders/deliveries "$WSMGR"
expect_status 200 "wsmgr GET deliveries"
M11_ST_TODAY_N=$(jqr '.counts.today')
# An old fortnight's ordered group, as the old Order tab left it: A orders 5, expected today.
m11_st_ordered "$M11_ST_P" "$M11_ST_SUPA" 5 "$M11_ST_IA" "$M11_ST_TODAY"
req GET "/api/stock/orders/$M11_ST_P" "$WSMGR"
expect_jq ".state == \"ordered\"" "group B has no quantities, so group A alone takes the month to ordered (section 15.19)"
expect_jq "[.groups[] | select(.supplier == \"$M11_ST_SUPA\") | .ordered.date] == [\"$M11_ST_TODAY\"]" "ordered today"
req POST "/api/stock/orders/$M11_ST_P/groups" "$ORDR" "{\"supplier\":\"$M11_ST_SUPA\"}"
expect_status 409 "marking it ordered twice"
M11_ST_DID="$M11_ST_P:$M11_ST_SUPA"
req GET /api/orders/deliveries "$WSMGR"
expect_status 200 "wsmgr GET deliveries"
expect_jq "[.stock.items[] | select(.id == \"$M11_ST_DID\" and .type == \"stock\" and .label == \"Stock order $M11_ST_PL\" and .supplier == \"$M11_ST_SUPA\" and .expectedDate == \"$M11_ST_TODAY\" and .overdue == false and .link == \"/stock.html?period=$M11_ST_P\")] | length == 1" \
  "the group is waiting on Deliveries"
expect_eq "$(jqr '.counts.today')" "$((M11_ST_TODAY_N + 1))" "counts.today includes it"
expect_jq '.stock.counts.today >= 1' "and so does stock.counts.today"
req PUT "/api/stock/orders/$M11_ST_P/order" "$ORDR" "{\"lines\":[{\"itemId\":$M11_ST_IA,\"order\":6}]}"
expect_status 409 "changing a line in an ordered group"
expect_jq '.error == "Stock is ordered on the Orders page now"' "is refused with the new sentence"
req POST "/api/stock/orders/$M11_ST_P/reopen" "$ORDR"
expect_status 409 "reopening the count once a group is ordered"
req POST "/api/stock/orders/$M11_ST_P/groups" "$ORDR" "{\"supplier\":\"$M11_ST_SUPA\",\"undo\":true}"
expect_status 200 "ordr undoes group A (still allowed for an old group)"
expect_jq '.state == "counted"' "back to counted"
m11_st_ordered_again() { m11_st_sql "INSERT INTO stock_order_groups (stock_order_id, supplier, ordered_date, ordered_by, expected_date) VALUES ((SELECT id FROM stock_orders WHERE period = '$M11_ST_P'), '$M11_ST_SUPA', '$M11_ST_TODAY', (SELECT MIN(id) FROM users), '$M11_ST_TODAY');" >/dev/null; }
m11_st_ordered_again

echo "--- receiving ---"
req POST "/api/stock/orders/$M11_ST_P/groups/received" "$WSMGR" \
  "{\"supplier\":\"$M11_ST_SUPA\",\"deliveryNote\":\"M11 one box short\"}"
expect_status 200 "wsmgr receives group A"
expect_jq '.state == "received"' "the month is received on group A alone (group B has nothing to order)"
expect_jq "[.groups[] | select(.supplier == \"$M11_ST_SUPA\") | .received.by.id] == [$M11_ST_WSMGR_ID]" "received by wsmgr"
m11_st_notifs "$ORDR" stock.delivery_note "/stock.html?period=$M11_ST_P"
expect_eq "$M11_ST_N" 1 "ordr is told about the group's delivery note (section 15.20)"
expect_jq "[.rows[] | select(.kind == \"stock.delivery_note\" and .link == \"/stock.html?period=$M11_ST_P\") | [.title, .body]] == [[\"Delivery note: Stock order $M11_ST_PL\", \"$M11_ST_SUPA: M11 one box short\"]]" \
  "the notice names the month, the supplier and the note"
m11_st_notifs "$WSMGR" stock.delivery_note "/stock.html?period=$M11_ST_P"
expect_eq "$M11_ST_N" 0 "the actor (wsmgr) is not told"
req POST "/api/stock/orders/$M11_ST_P/groups/received" "$WSMGR" "{\"supplier\":\"$M11_ST_SUPA\"}"
expect_status 409 "receiving it twice"
req GET /api/orders/deliveries "$WSMGR"
expect_jq "[.stock.items[] | select(.id == \"$M11_ST_DID\")] | length == 0" "no longer waiting"
expect_jq "[.stock.recent[] | select(.id == \"$M11_ST_DID\" and .receivedDate == \"$M11_ST_TODAY\" and .receivedBy.id == $M11_ST_WSMGR_ID and .deliveryNote == \"M11 one box short\")] | length == 1" \
  "in stock.recent with the note"
req POST "/api/stock/orders/$M11_ST_P/groups" "$ORDR" "{\"supplier\":\"$M11_ST_SUPA\",\"undo\":true}"
expect_status 409 "undoing the order of a received group"
req POST "/api/stock/orders/$M11_ST_P/groups/received" "$WSMGR" "{\"supplier\":\"$M11_ST_SUPA\",\"undo\":true}"
expect_status 200 "wsmgr undoes receiving"
expect_jq '.state == "ordered"' "back to ordered"
req POST "/api/stock/orders/$M11_ST_P/groups/received" "$WSMGR" "{\"supplier\":\"$M11_ST_SUPA\"}"
expect_status 200 "wsmgr receives it again"
expect_jq "[.groups[] | select(.supplier == \"$M11_ST_SUPA\") | .deliveryNote] == [\"M11 one box short\"]" "the note stayed"
m11_st_notifs "$ORDR" stock.delivery_note "/stock.html?period=$M11_ST_P"
expect_eq "$M11_ST_N" 1 "receiving again with the same note sends no second notice"

echo "--- a month that needs nothing (closing it here is gone since 0.2.27) ---"
m11_st_free /api/stock/orders
M11_ST_P2=$M11_ST_FREE
req PUT "/api/stock/orders/$M11_ST_P2/have" "$WSMGR" "{\"lines\":[{\"itemId\":$M11_ST_IA,\"have\":7}]}"
expect_status 200 "wsmgr types a Have in another month"
expect_jq '.state == "counting"' "still counting"
req POST "/api/stock/orders/$M11_ST_P2/nothing" "$ORDR" '{}'
expect_status 409 "marking nothing to order is closed"
expect_jq '.error == "Stock is ordered on the Orders page now"' "with the new sentence"
req POST "/api/stock/orders/$M11_ST_P2/counted" "$WSMGR"
expect_status 200 "wsmgr finishes the count; nothing to order from it"
expect_jq '.state == "counted" and .nothingToOrder == null and .sent.period != null and .sentResult.added == 0' "the month is counted and sent, and added nothing"
req GET /api/stock/summary "$ORDR"
expect_status 200 "ordr GET /api/stock/summary"
expect_jq "(.stockToOrder | type) == \"array\" and (.stockToSend | type) == \"array\" and ([.stockToSend[] | select(.period == \"$M11_ST_P2\")] | length == 0)" "the dashboard has no send for it (nothing to order)"
req POST "/api/stock/orders/$M11_ST_P2/nothing" "$WSMGR" '{}'
expect_status 403 "wsmgr marks nothing to order"
req POST "/api/stock/orders/$M11_ST_P2/nothing" "$ORDR" '{"undo":true}'
expect_status 409 "undoing it is closed too"
req PUT "/api/stock/orders/$M11_ST_P2/order" "$ORDR" "{\"lines\":[{\"itemId\":$M11_ST_IA,\"order\":2}]}"
expect_status 409 "typing an Order quantity is closed"
req GET /api/stock/orders "$ORDR"
expect_jq "[.months[] | select(.period == \"$M11_ST_P2\") | .state] == [\"counted\"]" "the months list shows it counted"
req GET /api/stock/orders "$WSMGR"
expect_jq "[.months[] | select(.period == \"$M11_ST_P\") | .state] == [\"received\"]" "the months list shows the old fortnight received"

echo "--- periods ---"
req GET "/api/stock/orders/$M11_ST_NEXT" "$WSMGR"
expect_status 400 "a future month"
req PUT "/api/stock/orders/$M11_ST_NEXT/have" "$WSMGR" "{\"lines\":[{\"itemId\":$M11_ST_IA,\"have\":1}]}"
expect_status 400 "Have for a future month"
req GET /api/stock/orders/2026-13 "$WSMGR"
expect_status 400 "a month that isn't YYYY-MM"
req GET "/api/stock/orders/$M11_ST_THIS" "$WSMGR"
expect_status 200 "this month"

# The run's items leave the list (a later run's months don't carry them).
req PATCH "/api/stock/items/$M11_ST_IB" "$ORDR" '{"active":false}'
expect_status 200 "ordr deactivates item B"
expect_jq '.active == false' "item B is inactive"
req GET "/api/stock/items?all=1" "$WSMGR"
expect_jq "[.items[] | select(.id == $M11_ST_IB)] | length == 1" "wsmgr's ?all=1 includes it too (M27: the workshop manager keeps the list)"
req GET "/api/stock/items?all=1" "$ORDR"
expect_jq "[.items[] | select(.id == $M11_ST_IB)] | length == 1" "ordr's ?all=1 includes it"
req PATCH "/api/stock/items/$M11_ST_IA" "$ORDR" '{"active":false}'
expect_status 200 "ordr deactivates item A"
req GET "/api/stock/orders/$M11_ST_P" "$WSMGR"
expect_jq "[.groups[].lines[] | select(.itemId == $M11_ST_IA or .itemId == $M11_ST_IB)] | length == 2" \
  "the counted month keeps its own lines"

echo "--- boards ---"
req POST /api/boards "$ORDR" '{"supplier":"M","thickness":16,"name":"M11 Test Board One","finish":"Matt","priceCents":12345}'
expect_status 201 "ordr adds board 1, priced"
M11_ST_B1=$(jqr '.id')
req POST /api/boards "$ORDR" '{"supplier":"M","thickness":18,"name":"M11 Test Board Two","finish":"Gloss","priceCents":6789}'
expect_status 201 "ordr adds board 2, priced"
M11_ST_B2=$(jqr '.id')
req POST /api/boards "$ORDR" '{"supplier":"N","thickness":25,"name":"M11 Test Board Three"}'
expect_status 201 "ordr adds board 3, no price"
expect_jq '.priceCents == null' "board 3 has no price"
M11_ST_B3=$(jqr '.id')
req POST /api/boards "$WSMGR" '{"name":"M11 Test Board Four","priceCents":100}'
expect_status 403 "wsmgr can't set a board price (M27: the list yes, prices no)"
req POST /api/boards "$ORDR" '{"name":"M11 Test Board Bad","thickness":0}'
expect_status 400 "a zero thickness"
req GET /api/boards "$WSMGR"
expect_status 200 "wsmgr GET /api/boards"
expect_jq "[.boards[] | select(.id == $M11_ST_B1)] | length == 1" "wsmgr sees board 1"
expect_jq '[.boards[] | has("priceCents")] | any | not' "wsmgr sees no priceCents key"
req GET /api/boards "$ORDR"
expect_jq "[.boards[] | select(.id == $M11_ST_B1) | .priceCents] == [12345]" "ordr sees the price"

m11_st_free /api/boards/counts
M11_ST_BP=$M11_ST_FREE
M11_ST_BPL=$(m11_st_label "$M11_ST_BP")
req GET "/api/boards/counts/$M11_ST_BP" "$WSMGR"
expect_status 200 "wsmgr GET the board month (no record yet)"
expect_jq '.status == "open" and (has("valueCents") | not) and ([.lines[] | has("priceCents")] | any | not)' \
  "open, and no money for wsmgr"
req PUT "/api/boards/counts/$M11_ST_BP/lines" "$WSMGR" "{\"lines\":[{\"boardId\":$M11_ST_B1,\"qty\":0.3}]}"
expect_status 400 "qty 0.3"
req PUT "/api/boards/counts/$M11_ST_BP/lines" "$WSMGR" \
  "{\"lines\":[{\"boardId\":$M11_ST_B1,\"qty\":2.5},{\"boardId\":$M11_ST_B2,\"qty\":1},{\"boardId\":$M11_ST_B3,\"qty\":3}]}"
expect_status 200 "wsmgr sets qty 2.5, 1 and 3"
expect_jq "[.lines[] | select(.boardId == $M11_ST_B1) | .qty] == [2.5]" "board 1 counts 2.5"
expect_jq '[.lines[] | has("priceCents")] | any | not' "the answer has no prices"
req PUT "/api/boards/counts/$M11_ST_BP/lines" "$ORDR" "{\"lines\":[{\"boardId\":$M11_ST_B2,\"qty\":1}]}"
expect_status 200 "ordr (stock.count too) saves a line"
expect_jq '([.lines[] | has("priceCents")] | any | not) and (has("provisional") | not) and (has("unpriced") | not)' \
  "ordr's answer has no prices or value figures either"
req POST "/api/boards/counts/$M11_ST_BP/counted" "$WSMGR"
expect_status 200 "wsmgr finishes the board count"
expect_jq ".status == \"counted\" and .counted.by.id == $M11_ST_WSMGR_ID" "counted by wsmgr"
expect_jq 'has("valued") | not' "no valued field"
m11_st_notifs "$ORDR" boards.counted "/stock.html?period=$M11_ST_BP#boards"
expect_eq "$M11_ST_N" 0 "no notice asks ordr to confirm a value (2026-10-17)"
req POST "/api/boards/counts/$M11_ST_BP/counted" "$WSMGR"
expect_status 409 "finishing the count twice"
req PUT "/api/boards/counts/$M11_ST_BP/lines" "$WSMGR" "{\"lines\":[{\"boardId\":$M11_ST_B1,\"qty\":3}]}"
expect_status 409 "wsmgr qty after counting"
expect_jq '.error == "The count is finished"' "with the sentence"

echo "--- no value step (removed 2026-10-17) ---"
req PUT "/api/boards/counts/$M11_ST_BP/adjustment" "$ORDR" '{"adjustmentCents":-500,"adjustmentNote":"M11 offcuts written off"}'
expect_status 404 "the adjustment route is gone"
req POST "/api/boards/counts/$M11_ST_BP/value" "$ORDR" '{}'
expect_status 404 "the value route is gone"
req POST "/api/boards/counts/$M11_ST_BP/reopen" "$ADMIN"
expect_status 404 "the reopen-value route is gone"
req GET "/api/boards/counts/$M11_ST_BP" "$ORDR"
expect_status 200 "ordr GET the counted board month"
expect_jq '.status == "counted" and ([.lines[] | has("priceCents")] | any | not) and (has("valueCents") | not) and (has("adjustmentCents") | not) and (has("provisional") | not)' \
  "counted, with no prices, value or adjustment"
req GET /api/boards/counts "$ORDR"
expect_jq "[.months[] | select(.period == \"$M11_ST_BP\") | .status] == [\"counted\"] and ([.months[] | has(\"valueCents\")] | any | not)" "the months list says counted, with no value"
req GET /api/boards/counts "$WSMGR"
expect_jq "[.months[] | select(.period == \"$M11_ST_BP\") | has(\"valueCents\")] == [false]" "and not for wsmgr"
req GET /api/stock/summary "$ORDR"
expect_jq 'has("boardValue") | not' "the dashboard summary has no board value to confirm"

echo "--- reopening ---"
req POST "/api/boards/counts/$M11_ST_BP/reopen-count" "$WSMGR"
expect_status 403 "wsmgr reopens the count"
req POST "/api/boards/counts/$M11_ST_BP/reopen-count" "$ORDR"
expect_status 200 "ordr reopens the count"
expect_jq '.status == "open" and .counted == null' "the count is open again"
req POST "/api/boards/counts/$M11_ST_BP/reopen-count" "$ORDR"
expect_status 409 "reopening a count that is open"
req PUT "/api/boards/counts/$M11_ST_BP/lines" "$WSMGR" "{\"lines\":[{\"boardId\":$M11_ST_B3,\"qty\":null}]}"
expect_status 200 "wsmgr clears board 3"
expect_jq "[.lines[] | select(.boardId == $M11_ST_B3) | .qty] == [null]" "board 3 has no count"
req GET "/api/boards/counts/$M11_ST_NEXT" "$WSMGR"
expect_status 400 "a future board month"

echo "--- an older count finished late leaves on hand alone (boards and edge tape) ---"
req POST /api/edges "$ORDR" "{\"supplier\":\"$M11_ST_SUPA\",\"name\":\"M11 late tape\",\"thickness\":1,\"width\":22}"
expect_status 201 "ordr adds an edge tape"
M11_ST_E1=$(jqr '.id')
for m11_kind in "boards boardId $M11_ST_B1" "edges edgeId $M11_ST_E1"; do
  read -r m11_list m11_key m11_id <<<"$m11_kind"
  m11_old=$M11_ST_BP # still open, reopened above
  if [ "$m11_list" = edges ]; then m11_st_free /api/edges/counts; m11_old=$M11_ST_FREE; fi
  req PUT "/api/$m11_list/counts/$m11_old/lines" "$WSMGR" "{\"lines\":[{\"$m11_key\":$m11_id,\"qty\":3}]}"
  expect_status 200 "$m11_list: 3 in the older month"
  req POST "/api/$m11_list/counts/$m11_old/counted" "$WSMGR"
  expect_status 200 "$m11_list: finish the older month"
  expect_jq '.onHandSkipped == false' "$m11_list: nothing newer is counted, so on hand is set"
  m11_st_free "/api/$m11_list/counts"
  m11_new=$M11_ST_FREE
  req PUT "/api/$m11_list/counts/$m11_new/lines" "$WSMGR" "{\"lines\":[{\"$m11_key\":$m11_id,\"qty\":20}]}"
  expect_status 200 "$m11_list: 20 in the newer month"
  req POST "/api/$m11_list/counts/$m11_new/counted" "$WSMGR"
  expect_status 200 "$m11_list: finish the newer month"
  expect_jq '.onHandSkipped == false' "$m11_list: the newest count sets on hand"
  req POST "/api/$m11_list/counts/$m11_old/reopen-count" "$ORDR"
  expect_status 200 "$m11_list: reopen the older month"
  req POST "/api/$m11_list/counts/$m11_old/counted" "$WSMGR"
  expect_status 200 "$m11_list: and finish it again"
  expect_jq '.status == "counted" and .onHandSkipped == true' "$m11_list: counted, and the answer says on hand was left"
  req GET "/api/$m11_list" "$WSMGR"
  expect_jq "[.$m11_list[] | select(.id == $m11_id) | .onHand] == [20]" "$m11_list: on hand is still the newer count's 20"
done
req PATCH "/api/edges/$M11_ST_E1" "$ORDR" '{"active":false}'
expect_status 200 "ordr deactivates the edge tape"

for b in "$M11_ST_B1" "$M11_ST_B2" "$M11_ST_B3"; do
  req PATCH "/api/boards/$b" "$ORDR" '{"active":false}'
  expect_status 200 "ordr deactivates board $b"
done

req GET "/api/boards?all=1" "$WSMGR"
expect_status 200 "wsmgr GET /api/boards?all=1"
expect_jq "[.boards[] | select(.id == $M11_ST_B1)] | length == 1" "wsmgr's ?all=1 includes it too (M27: the workshop manager keeps the list)"
req GET "/api/boards?all=1" "$ORDR"
expect_jq "[.boards[] | select(.id == $M11_ST_B1)] | length == 1" "ordr's ?all=1 includes the inactive board"

echo "--- the count's boxes carry the item id (0.2.27 lost it, and no count saved) ---"
M11_ST_BOX=$(docker exec "$CONTAINER" node -e '
const src = require("fs").readFileSync("public/stockcount.js", "utf8");
const fn = (src.match(/\n    function qtyInput\(l\) \{[\s\S]*?\n    \}/) || [""])[0];
const el = (tag, props) => ({ props, dataset: {} });
const lists = [["itemId", "have"], ["boardId", "qty"], ["edgeId", "qty"]];
const good = lists.every(([idKey, qtyKey]) => {
  const cfg = { idKey, qtyKey, half: () => false, unit: "Have", lineName: () => "Screws" };
  const box = new Function("el", "cfg", fn + "; return qtyInput;")(el, cfg)({ [idKey]: 42, [qtyKey]: 3 });
  return box.props["data-item"] === "42" && box.value === "3" && box.dataset.saved === "3";
});
const page = require("fs").readFileSync("public/stock.js", "utf8");
const keys = page.includes(`idKey: "itemId", qtyKey: "have"`) && page.includes(`idKey: o.edges ? "edgeId" : "boardId", qtyKey: "qty"`);
console.log(good && keys ? "ok" : "bad");' 2>&1 | tr -d '\r' | tail -1)
expect_eq "$M11_ST_BOX" "ok" "a box knows which item, board or edge tape it counts"

echo "--- the dashboard summary ---"
req GET /api/stock/summary "$WSMGR"
expect_status 200 "wsmgr GET /api/stock/summary"
expect_jq 'has("stockCount") and has("boardCount") and (has("drawers") | not) and (has("boardValue") | not) and (has("stockToOrder") | not)' \
  "wsmgr gets the count parts only"
req GET /api/stock/summary "$ORDR"
expect_status 200 "ordr GET /api/stock/summary"
expect_jq '(.drawers.toOrder | type) == "number" and (.drawers.waiting | type) == "number" and (has("boardValue") | not) and (.stockToOrder | type) == "array"' \
  "ordr gets the drawer and order parts"
req GET /api/stock/summary "$ACCT"
expect_status 403 "acct GET /api/stock/summary"
