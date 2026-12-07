# Department helpers smoke (0.2.38, docs/plans/agents-contracts.md section 10): the Ordering helper
# (Release 1.1: and its Projects tools and cards, check 17; Release 1.2: its Planner tool and cards, check 18)
# against a stand-in Claude. Sourced by ci/smoke.sh, so it shares that script's helpers (step, req,
# expect_status, expect_jq, expect_eq, jqr, fail, ok, create_user, login, own_password, new_jar) and
# the cookie jars ($ADMIN, the owner; $SCHED; $DPM, design_pm). No shebang and no `set`: the caller
# owns both.
#
# A stand-in Claude (ci/fake-anthropic.js) runs inside the container on 127.0.0.1:4994 (the Joinr
# stand-ins use 4999 and 4996, Resend 4987) and Crosscuts is pointed at it through the file
# anthropic-base-url in /data/config. It has no model: each question is answered from a script this
# suite loads, so the checks are about Crosscuts: who gets which tools, what is sent, what a card does.
# Nothing goes to Anthropic. Made-up names only.

# ============================================================================
step "agents. the Ordering helper (stand-in Claude)"
# ============================================================================

AG_TAG=$(date +%s)
AG_PORT=4994
AG_KEY="sk-ant-smoke-${AG_TAG}-abcdef"
AG_TODAY=$(TZ=Australia/Sydney date +%F)
AG_MARK="ZZKEEPOUT${AG_TAG}"

ag_fake() { # METHOD PATH [json]: a call to the stand-in, answer on stdout
  docker exec "$CONTAINER" node -e '
fetch("http://127.0.0.1:" + process.argv[1] + process.argv[3], { method: process.argv[2], headers: { "content-type": "application/json" }, body: process.argv[4] || undefined })
  .then((r) => r.text()).then((t) => console.log(t), (e) => { console.error(String(e)); process.exit(1); })
' "$AG_PORT" "$1" "$2" "${3:-}"
}
ag_script() { ag_fake POST /_control/script "$1" >/dev/null || fail "could not script the stand-in"; }
ag_reset() { ag_fake POST /_control/reset >/dev/null || fail "could not reset the stand-in"; }
ag_reqs() { ag_fake GET /_control/requests; }
ag_nreqs() { ag_reqs | jq -r '.requests | length'; }
ag_ask() { # JAR TEXT [conversationId]
  local body
  if [ -n "${3:-}" ]; then body=$(jq -nc --arg t "$2" --argjson c "$3" '{text:$t, conversationId:$c}'); else body=$(jq -nc --arg t "$2" '{text:$t}'); fi
  req POST /api/agents/ordering/ask "$1" "$body"
}
ag_dbjs() { # run JS against the database inside the container
  docker exec "$CONTAINER" node -e "const D = require('better-sqlite3'); const db = new D('/data/db/photos.db'); $1"
}

echo "--- two more people: an Ordering login and a Workshop Manager ---"
AG_ORD_PW="AgOrd-Passw0rd-$AG_TAG"
AG_WM_PW="AgWm-Passw0rd-$AG_TAG"
create_user "agord$AG_TAG" "CI Ag Ordering" "Tmp-$AG_ORD_PW" ordering
create_user "agwm$AG_TAG" "CI Ag Workshop" "Tmp-$AG_WM_PW" workshop_manager
AG_ORD="$WORK/jar-agord"
AG_WM="$WORK/jar-agwm"
new_jar "$AG_ORD"
new_jar "$AG_WM"
login "$AG_ORD" "agord$AG_TAG" "Tmp-$AG_ORD_PW"
expect_status 200 "login ordering"
own_password "$AG_ORD" "Tmp-$AG_ORD_PW" "$AG_ORD_PW"
login "$AG_WM" "agwm$AG_TAG" "Tmp-$AG_WM_PW"
expect_status 200 "login workshop manager"
own_password "$AG_WM" "Tmp-$AG_WM_PW" "$AG_WM_PW"

echo "--- a job with order lines, and a keep-out marker in an owner-only area ---"
req POST /api/jobs/backlog "$ADMIN" "{\"name\":\"AG $AG_TAG kitchen\"}"
expect_status 201 "a job"
AG_J=$(jqr '.jobId')
for d in "Hinges $AG_TAG" "Handles $AG_TAG" "Drawer runners $AG_TAG" "White board $AG_TAG"; do
  req POST "/api/job-records/$AG_J/orders" "$ADMIN" "$(jq -nc --arg d "$d" '{supplier:"Smoke Hardware",description:$d,quantity:4}')"
  expect_status 201 "order line $d"
done
req GET "/api/job-records/$AG_J/orders" "$ADMIN"
AG_L1=$(jqr '.[0].id'); AG_L2=$(jqr '.[1].id'); AG_L3=$(jqr '.[2].id'); AG_L4=$(jqr '.[3].id')
req PATCH "/api/orders/$AG_L3" "$ADMIN" '{"status":"ordered"}'
expect_status 200 "line 3 ordered"
req POST /api/employees "$ADMIN" "$(jq -nc --arg f "$AG_MARK" '{firstName:$f, surname:"Keepout"}')"
[ "$STATUS" = 201 ] || [ "$STATUS" = 200 ] || fail "employee marker: $STATUS ${BODY:0:300}"
ok

echo "--- 1. off, no key, then on: status, and the key never comes back ---"
docker exec "$CONTAINER" rm -f /data/config/anthropic-api-key /data/config/anthropic-base-url
req GET /api/agents/status "$DPM"
expect_status 200 "status"
expect_jq '.available == false and .reason == "off"' "helpers start switched off"
req PUT /api/agents/settings "$ADMIN" '{"enabled":true}'
expect_status 200 "owner turns helpers on"
expect_jq '.enabled == true and .ordering.enabled == true and .monthlyCapUsd == 50 and .key.configured == false' "on, Ordering on, cap 50, no key"
req GET /api/agents/status "$DPM"
expect_jq '.available == false and .reason == "no_key"' "no key yet"
ag_ask "$DPM" "hello"
expect_status 503 "asking without a key"
req PUT /api/agents/settings "$DPM" '{"enabled":false}'
expect_status 403 "design_pm can't change helper settings"
req PUT /api/agents/key "$ADMIN" "$(jq -nc --arg k "$AG_KEY" '{key:$k}')"
expect_status 200 "owner saves the key"
expect_jq ".key.configured == true and .key.last4 == \"${AG_KEY: -4}\"" "set, last four shown"
printf '%s' "$BODY" | grep -q "$AG_KEY" && fail "the key came back in a response"
req GET /api/agents/settings "$ADMIN"
printf '%s' "$BODY" | grep -q "$AG_KEY" && fail "the key is in GET settings"
ok
docker cp "$(dirname "$0")/fake-anthropic.js" "$CONTAINER":/tmp/fake-anthropic.js
docker exec -d "$CONTAINER" node /tmp/fake-anthropic.js "$AG_PORT" "$AG_KEY"
for i in $(seq 1 30); do ag_fake GET /_control/requests >/dev/null 2>&1 && break; sleep 0.3; done
ag_fake GET /_control/requests >/dev/null || fail "the stand-in Claude did not start"
docker exec "$CONTAINER" sh -c "printf '%s\n' 'http://127.0.0.1:$AG_PORT' > /data/config/anthropic-base-url"
req GET /api/agents/status "$DPM"
expect_jq '.available == true and .departments == ["ordering"] and .owner == false' "available to design_pm"
req GET /api/agents/status "$ADMIN"
expect_jq '.available == true and .owner == true' "the owner is the owner"

echo "--- 2. access: no helper key, no helper ---"
req GET /api/agents/status "$SCHED"
expect_jq '.available == false and .reason == "no_access"' "scheduling has no helper"
ag_ask "$SCHED" "hello"
expect_status 403 "scheduling can't ask"
req GET /api/agents/actions "$SCHED"
expect_status 403 "scheduling can't list cards"

echo "--- 3 and 4. a question with a lookup: what is sent ---"
ag_reset
ag_script "$(jq -nc --argjson j "$AG_J" '{responses:[{content:[{type:"tool_use",name:"job_order_lines",input:{jobId:$j}}]},{content:[{type:"text",text:"There are four lines on that job."}]}]}')"
ag_ask "$DPM" "What is on the AG kitchen order?"
expect_status 200 "design_pm asks"
printf '%s' "$BODY" | grep -q "event: done" || fail "no done event: ${BODY:0:500}"
printf '%s' "$BODY" | grep -q "four lines" || fail "the answer text didn't stream: ${BODY:0:500}"
ok
AG_C1=$(printf '%s' "$BODY" | grep -A1 '^event: done' | sed -n 's/^data: //p' | jq -r '.conversationId')
[ -n "$AG_C1" ] && [ "$AG_C1" != null ] || fail "no conversation id"
AG_R=$(ag_reqs)
[ "$(printf '%s' "$AG_R" | jq '.requests | length')" = 2 ] || fail "expected 2 requests to the stand-in, got: ${AG_R:0:300}"
printf '%s' "$AG_R" | jq -e '.requests[0] as $r | $r.body.model == "claude-sonnet-5-5" and $r.body.stream == true and $r.body.output_config.effort == "medium" and ($r.body.tool_choice == null or $r.body.tool_choice.type == "auto") and $r.body.fallbacks == "default" and ($r.headers.beta | test("server-side-fallback-2026-07-01")) and $r.headers.apiKeyMatches == true' >/dev/null \
  || fail "request shape: $(printf '%s' "$AG_R" | jq -c '.requests[0] | {model:.body.model, stream:.body.stream, oc:.body.output_config, tc:.body.tool_choice, fb:.body.fallbacks, h:.headers}')"
ok
printf '%s' "$AG_R" | jq -e '.requests[0].body.system | length == 3 and (.[1].text | test("Ordering handbook")) and .[2].cache_control.type == "ephemeral" and (.[2].text | test("Projects handbook"))' >/dev/null \
  || fail "the handbooks (Ordering, then Projects, cached last) aren't in system"
ok
# (the handbook text itself carries a date, so look for the turn's date line, not the bare date)
printf '%s' "$AG_R" | jq -e --arg d "Today is $AG_TODAY" '(.requests[0].body.system | tostring | contains($d)) | not' >/dev/null || fail "the date is in system (breaks the cache)"
printf '%s' "$AG_R" | jq -e --arg d "$AG_TODAY" '.requests[0].body.messages[-1].content[0].text | contains($d)' >/dev/null || fail "the date isn't in the newest user turn"
ok
printf '%s' "$AG_R" | jq -e '.requests[1].body.messages[-1].content[0] | .type == "tool_result" and (.content | contains("Hinges"))' >/dev/null \
  || fail "the tool result didn't carry the job's lines"
ok
echo "--- 2 again: tools follow each person's keys ---"
AG_DPM_TOOLS=$(printf '%s' "$AG_R" | jq -c '[.requests[0].body.tools[].name]')
printf '%s' "$AG_DPM_TOOLS" | jq -e 'index("job_order_lines") != null and index("deliveries") != null and index("stock_list") == null and index("board_stock") == null and index("propose_mark_ordered") != null and index("propose_add_ordering_note") == null' >/dev/null \
  || fail "design_pm tools: $AG_DPM_TOOLS"
ok
ag_reset
ag_ask "$AG_WM" "What's due this week?"
expect_status 200 "workshop manager asks"
AG_WM_TOOLS=$(ag_reqs | jq -c '[.requests[0].body.tools[].name]')
printf '%s' "$AG_WM_TOOLS" | jq -e 'index("job_materials") == null and index("jobs_at_ordering") != null and index("stock_list") != null and index("deliveries") != null and index("propose_add_ordering_note") != null' >/dev/null \
  || fail "workshop manager tools: $AG_WM_TOOLS"
ok

echo "--- 3. keep-out: nothing from an owner-only area reaches the stand-in ---"
ag_reqs | grep -q "$AG_MARK" && fail "the keep-out marker reached the stand-in"
ok

echo "--- 5. actions: add, change, receive, stock line, note, task confirm through the normal code ---"
ag_reset
ag_script "$(jq -nc --argjson j "$AG_J" --argjson l1 "$AG_L1" --argjson l3 "$AG_L3" --arg t "$AG_TAG" '{responses:[
  {content:[
    {type:"tool_use",name:"propose_add_order_line",input:{jobId:$j,supplier:"Smoke Hardware",description:("Soft-close hinges " + $t),quantity:2}},
    {type:"tool_use",name:"propose_change_order_line",input:{orderId:$l1,quantity:6}},
    {type:"tool_use",name:"propose_receive_order_line",input:{orderId:$l3,deliveryNote:"All good"}},
    {type:"tool_use",name:"propose_add_stock_line",input:{supplier:"Smoke Fixings",item:("Screws 30mm " + $t),quantity:2}},
    {type:"tool_use",name:"propose_add_ordering_note",input:{body:("Chase Smoke Hardware " + $t)}},
    {type:"tool_use",name:"propose_add_task",input:{title:("Check hinges " + $t)}}
  ]},
  {content:[{type:"text",text:"I have put six cards below for you to confirm."}]}]}')"
ag_ask "$AG_ORD" "Add 2 soft-close hinges, make hinges 6, line 3 arrived, 2 boxes of screws, a note and a task"
expect_status 200 "ordering asks for six changes"
[ "$(printf '%s' "$BODY" | grep -c '^event: card')" = 6 ] || fail "expected 6 card events: ${BODY:0:800}"
ok
req GET "/api/job-records/$AG_J/orders" "$ADMIN"
expect_jq "length == 4 and (map(select(.id == $AG_L1))[0].quantity == 4) and (map(select(.id == $AG_L3))[0].status == \"ordered\")" "nothing changed before confirming"
req GET /api/agents/actions "$AG_ORD"
expect_status 200 "pending cards"
expect_jq '.mine | length == 6 and all(.[]; .status == "pending" and .mode == "action" and .needsTyped == false)' "six pending action cards, none typed"
expect_jq '.suggestions == []' "a non-owner sees no suggestions list"
AG_CARDS=$(jqr '[.mine[].id] | join(" ")')
for c in $AG_CARDS; do
  req POST "/api/agents/actions/$c/confirm" "$AG_ORD" '{}'
  expect_status 200 "confirm card $c"
  expect_jq '.status == "confirmed"' "card $c confirmed"
done
req GET "/api/job-records/$AG_J/orders" "$ADMIN"
expect_jq "length == 5 and (map(select(.id == $AG_L1))[0].quantity == 6) and (map(select(.id == $AG_L3))[0].status == \"received\") and (map(select(.description | startswith(\"Soft-close hinges\"))) | length == 1)" "added, changed and received"
req GET "/api/audit?entityType=order&entityId=$AG_L1" "$ADMIN"
expect_jq "any(.rows[]; .action == \"order.update\" and (.actorLabel | contains(\"agord$AG_TAG (via Ordering helper)\")))" "the audit row says via Ordering helper"
req GET "/api/stock-lines?month=${AG_TODAY:0:7}" "$ADMIN"
expect_jq "any(.lines[]; .item == \"Screws 30mm $AG_TAG\")" "the stock line exists"
req GET /api/tasks "$AG_ORD"
expect_jq "any(.rows[]; .title == \"Check hinges $AG_TAG\")" "the task exists"
req POST "/api/agents/actions/$(echo $AG_CARDS | cut -d' ' -f1)/confirm" "$AG_ORD" '{}'
expect_status 409 "a confirmed card can't be confirmed again"

echo "--- 6 and 7. remove, cancel and mark ordered need CONFIRM; one card makes one PO ---"
req POST "/api/job-records/$AG_J/orders" "$ADMIN" "{\"supplier\":\"Smoke Boards\",\"description\":\"Board A $AG_TAG\",\"quantity\":1}"
AG_B1=$(jqr '.order.id // .id')
req POST "/api/job-records/$AG_J/orders" "$ADMIN" "{\"supplier\":\"Smoke Boards\",\"description\":\"Board B $AG_TAG\",\"quantity\":1}"
AG_B2=$(jqr '.order.id // .id')
req POST "/api/job-records/$AG_J/orders" "$ADMIN" "{\"supplier\":\"Smoke Boards\",\"description\":\"Board C $AG_TAG\",\"quantity\":1}"
AG_B3=$(jqr '.order.id // .id')
req GET "/api/supplier-orders?supplier=Smoke%20Boards" "$ADMIN"
AG_PO_BEFORE=$(printf '%s' "$BODY" | jq '.orders | length')
ag_reset
ag_script "$(jq -nc --argjson b1 "$AG_B1" --argjson b2 "$AG_B2" --argjson b3 "$AG_B3" --argjson l2 "$AG_L2" '{responses:[
  {content:[
    {type:"tool_use",name:"propose_mark_ordered",input:{orderIds:[$b1,$b2,$b3],supplierRef:"REF-1"}},
    {type:"tool_use",name:"propose_remove_order_line",input:{orderId:$l2}}
  ]},
  {content:[{type:"text",text:"Two cards: type CONFIRM on each."}]}]}')"
ag_ask "$AG_ORD" "Mark the three Smoke Boards lines ordered, ref REF-1, and take the handles off"
expect_status 200 "ordering asks"
req GET /api/agents/actions "$AG_ORD"
expect_jq '.mine | length == 2 and all(.[]; .needsTyped == true and (.warning | length > 0))' "both need CONFIRM, with a warning"
AG_MO=$(jqr '.mine[] | select(.kind == "mark_ordered") | .id')
AG_RM=$(jqr '.mine[] | select(.kind == "remove_order_line") | .id')
req POST "/api/agents/actions/$AG_MO/confirm" "$AG_ORD" '{}'
expect_status 400 "mark ordered without CONFIRM"
req POST "/api/agents/actions/$AG_MO/confirm" "$AG_ORD" '{"confirmText":"confirm"}'
expect_status 400 "lower-case confirm is not CONFIRM"
req POST "/api/agents/actions/$AG_MO/confirm" "$AG_ORD" '{"confirmText":"CONFIRM"}'
expect_status 200 "mark ordered with CONFIRM"
expect_jq '.status == "confirmed" and (.result.poNumber | test("^PO-"))' "confirmed, with its PO"
req GET "/api/supplier-orders?supplier=Smoke%20Boards" "$ADMIN"
expect_eq "$(printf '%s' "$BODY" | jq '.orders | length')" "$((AG_PO_BEFORE + 1))" "exactly one new PO for the three lines"
req GET "/api/job-records/$AG_J/orders" "$ADMIN"
expect_jq "[.[] | select(.id == $AG_B1 or .id == $AG_B2 or .id == $AG_B3) | .status] == [\"ordered\",\"ordered\",\"ordered\"]" "all three ordered"
req POST "/api/agents/actions/$AG_RM/confirm" "$AG_ORD" '{"confirmText":"CONFIRM"}'
expect_status 200 "remove with CONFIRM"
req GET "/api/job-records/$AG_J/orders" "$ADMIN"
expect_jq "map(select(.id == $AG_L2)) | length == 0" "the handles line is gone"

echo "--- 8. stale: a line changed after the card was made ---"
ag_reset
ag_script "$(jq -nc --argjson l4 "$AG_L4" '{responses:[{content:[{type:"tool_use",name:"propose_change_order_line",input:{orderId:$l4,quantity:9}}]},{content:[{type:"text",text:"Card below."}]}]}')"
ag_ask "$AG_ORD" "Make the white board 9"
req GET /api/agents/actions "$AG_ORD"
AG_ST=$(jqr '.mine[0].id')
req PATCH "/api/orders/$AG_L4" "$ADMIN" '{"quantity":5}'
expect_status 200 "someone changes the line on the page"
req POST "/api/agents/actions/$AG_ST/confirm" "$AG_ORD" '{}'
expect_status 409 "the stale card refuses"
req GET "/api/agents/actions/$AG_ST" "$AG_ORD"
expect_jq '.status == "stale"' "and is marked stale"
req GET "/api/job-records/$AG_J/orders" "$ADMIN"
expect_jq "map(select(.id == $AG_L4))[0].quantity == 5" "the page's change stands"

echo "--- 9. refusals: at propose time, and from the lib at confirm ---"
ag_reset
ag_script "$(jq -nc --argjson b1 "$AG_B1" --argjson l4 "$AG_L4" '{responses:[{content:[
  {type:"tool_use",name:"propose_remove_order_line",input:{orderId:$b1}},
  {type:"tool_use",name:"propose_reserve_stock",input:{orderId:$l4,boardId:999999,qty:1}}
]},{content:[{type:"text",text:"Neither can be done."}]}]}')"
ag_ask "$AG_ORD" "Remove board A and reserve stock for the white board"
expect_status 200 "asks for two refused things"
printf '%s' "$BODY" | grep -q '^event: card' && fail "a refused proposal made a card"
ok
AG_R=$(ag_reqs)
printf '%s' "$AG_R" | jq -e '.requests[1].body.messages[-1].content | length == 2 and all(.[]; .is_error == true and (.content | contains("refused")))' >/dev/null \
  || fail "the refusals weren't sent back as tool errors: $(printf '%s' "$AG_R" | jq -c '.requests[1].body.messages[-1].content')"
ok

echo "--- 10. suggestions: design_pm asks for something only Todd's keys allow ---"
ag_reset
ag_script "$(jq -nc --arg t "$AG_TAG" '{responses:[{content:[{type:"tool_use",name:"propose_add_stock_item",input:{supplier:"Smoke Glue",item:("Titebond " + $t),target:6}}]},{content:[{type:"text",text:"I sent that to Todd."}]}]}')"
ag_ask "$DPM" "Add Titebond to the stock list, target 6"
expect_status 200 "design_pm asks"
AG_TOOLRES=$(ag_reqs | jq -r '.requests[1].body.messages[-1].content[0].content')
printf '%s' "$AG_TOOLRES" | jq -e '.mode == "suggestion"' >/dev/null || fail "the tool said: $AG_TOOLRES"
ok
req GET /api/agents/actions "$DPM"
AG_SG=$(jqr '.mine[] | select(.kind == "add_stock_item") | .id')
expect_jq '.mine | map(select(.kind == "add_stock_item"))[0].mode == "suggestion"' "it's a suggestion"
req POST "/api/agents/actions/$AG_SG/confirm" "$DPM" '{}'
expect_status 404 "a suggestion can't be confirmed by the asker"
req GET /api/notifications "$ADMIN"
expect_jq "any(.rows[]; .kind == \"agent.suggestion\" and (.link | contains(\"suggestion=$AG_SG\")))" "the owner is belled"
req GET /api/agents/actions "$ADMIN"
expect_jq "any(.suggestions[]; .id == $AG_SG)" "the owner sees it"
req POST "/api/agents/actions/$AG_SG/approve" "$AG_ORD" '{}'
expect_status 403 "an order manager can't approve"
req POST "/api/agents/actions/$AG_SG/approve" "$ADMIN" '{}'
expect_status 200 "the owner approves"
expect_jq '.status == "approved"' "approved"
req GET /api/stock/items "$ADMIN"
expect_jq "any(.items[]; .item == \"Titebond $AG_TAG\")" "the stock item exists"
req GET "/api/audit?action=stock_item.create" "$ADMIN"
expect_jq "any(.rows[]; (.actorLabel | contains(\"via Ordering helper, suggested by dpm\")))" "audited as the owner, suggested by design_pm"
req GET /api/notifications "$DPM"
expect_jq 'any(.rows[]; .kind == "agent.suggestion.decided")' "the asker is told"
ag_reset
ag_script "$(jq -nc --arg t "$AG_TAG" '{responses:[{content:[{type:"tool_use",name:"propose_add_stock_item",input:{supplier:"Smoke Glue",item:("PVA " + $t),target:2}}]},{content:[{type:"text",text:"Sent to Todd."}]}]}')"
ag_ask "$DPM" "Add PVA to stock"
req GET /api/agents/actions "$ADMIN"
AG_SG2=$(jqr '.suggestions[0].id')
req POST "/api/agents/actions/$AG_SG2/decline" "$ADMIN" '{"reason":"We have plenty"}'
expect_status 200 "the owner declines"
expect_jq '.status == "declined" and .declineReason == "We have plenty"' "declined with the reason"

echo "--- 11. a card is its owner's ---"
ag_reset
ag_script "$(jq -nc --argjson l4 "$AG_L4" '{responses:[{content:[{type:"tool_use",name:"propose_change_order_line",input:{orderId:$l4,notes:"Check colour"}}]},{content:[{type:"text",text:"Card below."}]}]}')"
ag_ask "$AG_ORD" "Note to check the colour"
req GET /api/agents/actions "$AG_ORD"
AG_OWN=$(jqr '.mine[0].id')
req POST "/api/agents/actions/$AG_OWN/confirm" "$DPM" '{}'
expect_status 404 "someone else can't confirm it"
req POST "/api/agents/actions/$AG_OWN/discard" "$AG_ORD" '{}'
expect_status 200 "the asker discards it"

echo "--- 17. Projects (Release 1.1): the handbook, tools per key, cards, CONFIRM, stale, suggestions ---"
AG_DPM_ID=$(ag_dbjs "console.log(db.prepare(\"SELECT id FROM users WHERE username = 'dpm'\").get().id)")
AG_TOMORROW=$(TZ=Australia/Sydney date -d tomorrow +%F)
req POST /api/job-records "$ADMIN" "{\"name\":\"PJ $AG_TAG bathroom\",\"stage\":\"won\",\"clientName\":\"Smoke Client $AG_TAG\"}"
expect_status 201 "a Won job with no owner"
AG_PJ=$(jqr '.id')
req POST "/api/job-records/$AG_PJ/materials" "$ADMIN" "{\"section\":\"boards\",\"name\":\"White melamine $AG_TAG\",\"qty\":3}"
expect_status 201 "a materials line"
AG_PL=$(jqr '.id')
req POST /api/job-records "$ADMIN" "{\"name\":\"PJ $AG_TAG old laundry\",\"stage\":\"lost\",\"valueCents\":1234567}"
expect_status 201 "a finished (lost) job with a value"
AG_PO=$(jqr '.id')

echo "--- 17.1 the system carries both handbooks, the cache on the last ---"
ag_reset
ag_script "$(jq -nc --argjson j "$AG_PJ" --arg t "$AG_TAG" '{responses:[{content:[
  {type:"tool_use",name:"active_jobs",input:{}},
  {type:"tool_use",name:"project_status",input:{jobId:$j}},
  {type:"tool_use",name:"project_lines",input:{jobId:$j}},
  {type:"tool_use",name:"past_jobs",input:{q:("PJ " + $t + " old")}},
  {type:"tool_use",name:"jobs_without_owner",input:{}},
  {type:"tool_use",name:"check_measures",input:{status:"all"}},
  {type:"tool_use",name:"my_projects",input:{}},
  {type:"tool_use",name:"project_owners",input:{}}
]},{content:[{type:"text",text:"The bathroom is at Won with no owner."}]}]}')"
ag_ask "$DPM" "Where is the PJ bathroom at, and which jobs have no owner?"
expect_status 200 "design_pm asks a Projects question"
AG_R=$(ag_reqs)
printf '%s' "$AG_R" | jq -e '.requests[0].body.system | length == 3 and (.[1].text | test("Ordering handbook")) and .[1].cache_control == null and (.[2].text | test("Projects handbook")) and .[2].cache_control.type == "ephemeral"' >/dev/null \
  || fail "system blocks: $(printf '%s' "$AG_R" | jq -c '[.requests[0].body.system[] | {start: .text[0:40], cache: .cache_control}]')"
printf '%s' "$AG_R" | jq -e '.requests[0].body.system[0].text | test("Projects") and test("Ordering")' >/dev/null || fail "the fixed instructions don't name both areas"
ok
AG_RES=$(printf '%s' "$AG_R" | jq -c '.requests[1].body.messages[-1].content')
printf '%s' "$AG_RES" | jq -e 'length == 8 and all(.[]; (.is_error // false) == false)' >/dev/null || fail "projects tool results: ${AG_RES:0:1500}"
printf '%s' "$AG_RES" | jq -e --arg n "PJ $AG_TAG bathroom" '[.[].content] | join(" ") | contains($n)' >/dev/null || fail "the job isn't in the results"
printf '%s' "$AG_RES" | jq -e --arg n "White melamine $AG_TAG" '.[2].content | contains($n)' >/dev/null || fail "project_lines didn't carry the line"
printf '%s' "$AG_RES" | jq -e '.[3].content | fromjson | .jobs[0].valueCents == 1234567' >/dev/null || fail "design_pm (jobs.value) should see the past job's value: $(printf '%s' "$AG_RES" | jq -r '.[3].content')"
printf '%s' "$AG_RES" | jq -e --argjson j "$AG_PJ" '.[4].content | fromjson | any(.[]; .jobId == $j)' >/dev/null || fail "jobs_without_owner misses the job"
ok
printf '%s' "$AG_R" | grep -q "$AG_MARK" && fail "the keep-out marker reached the stand-in through a Projects tool"
ok

echo "--- 17.2 tools per key: no jobs.view, no Projects tools; no jobs.value, no values ---"
AG_PT='["active_jobs","project_status","project_lines","past_jobs","jobs_without_owner","check_measures","my_projects","project_owners","propose_set_project_step","propose_book_check_measure","propose_update_check_measure","propose_add_material_line","propose_set_line_details","propose_set_project_owner","propose_move_job_stage"]'
printf '%s' "$AG_R" | jq -e --argjson pt "$AG_PT" '[.requests[0].body.tools[].name] as $n | all($pt[]; . as $t | $n | index($t) != null)' >/dev/null \
  || fail "design_pm lacks Projects tools: $(printf '%s' "$AG_R" | jq -c '[.requests[0].body.tools[].name]')"
ag_reset
ag_ask "$AG_WM" "Which jobs have no owner?"
expect_status 200 "the workshop manager (no jobs.view) asks"
ag_reqs | jq -e --argjson pt "$AG_PT" '[.requests[0].body.tools[].name] as $n | all($pt[]; . as $t | $n | index($t) == null)' >/dev/null \
  || fail "the workshop manager got Projects tools: $(ag_reqs | jq -c '[.requests[0].body.tools[].name]')"
ok
ag_reset
ag_script "$(jq -nc --arg t "$AG_TAG" '{responses:[{content:[{type:"tool_use",name:"past_jobs",input:{q:("PJ " + $t + " old")}}]},{content:[{type:"text",text:"Found it."}]}]}')"
ag_ask "$AG_ORD" "Find the old PJ laundry"
expect_status 200 "ordering (no jobs.value) looks up a past job"
AG_PAST=$(ag_reqs | jq -r '.requests[1].body.messages[-1].content[0].content')
printf '%s' "$AG_PAST" | jq -e --argjson j "$AG_PO" '.jobs[0].jobId == $j and (.jobs[0] | has("valueCents") | not)' >/dev/null || fail "the value reached ordering: $AG_PAST"
ok

echo "--- 17.3 each Projects card confirms through the normal code, via Ordering helper ---"
ag_reset
ag_script "$(jq -nc --argjson j "$AG_PJ" --argjson l "$AG_PL" --argjson o "$AG_DPM_ID" --arg d "$AG_TOMORROW" --arg t "$AG_TAG" '{responses:[
  {content:[
    {type:"tool_use",name:"propose_set_project_owner",input:{jobId:$j,ownerId:$o}},
    {type:"tool_use",name:"propose_set_project_step",input:{jobId:$j,step:"drawn",done:true}},
    {type:"tool_use",name:"propose_book_check_measure",input:{jobId:$j,date:$d,time:"09:30",notes:"Side gate"}},
    {type:"tool_use",name:"propose_add_material_line",input:{jobId:$j,section:"hardware",name:("Soft-close hinge " + $t),qty:8,brand:"Smoke",code:"H-110",supplier:"Smoke Hardware"}},
    {type:"tool_use",name:"propose_set_line_details",input:{lineId:$l,colour:"Snow white",finish:"Matt",supplier:"Smoke Boards"}}
  ]},
  {content:[{type:"text",text:"Five cards below."}]}]}')"
ag_ask "$DPM" "Make me the owner, tick drawn, book the check measure tomorrow 9:30, add 8 hinges and set the melamine colour"
expect_status 200 "design_pm asks for five Projects changes"
[ "$(printf '%s' "$BODY" | grep -c '^event: card')" = 5 ] || fail "expected 5 card events: ${BODY:0:1200}"
ok
req GET "/api/job-records/$AG_PJ" "$ADMIN"
expect_jq '.owner == null and .pipelineStage == "won"' "nothing changed before confirming"
req GET /api/agents/actions "$DPM"
AG_PCARDS=$(jqr '[.mine[] | select(.kind == "set_project_owner" or .kind == "set_project_step" or .kind == "book_check_measure" or .kind == "add_material_line" or .kind == "set_line_details") | .id] | join(" ")')
expect_eq "$(echo $AG_PCARDS | wc -w | tr -d ' ')" "5" "five pending Projects cards"
expect_jq '.mine | map(select(.kind == "set_project_owner"))[0] | .mode == "action" and (.preview.changes | any(test("Won to Projects")))' "the owner card says it moves the job to Projects"
for c in $AG_PCARDS; do
  req POST "/api/agents/actions/$c/confirm" "$DPM" '{}'
  expect_status 200 "confirm Projects card $c"
  expect_jq '.status == "confirmed"' "Projects card $c confirmed"
done
req GET "/api/job-records/$AG_PJ/project" "$ADMIN"
expect_jq "(.job.owner.id == $AG_DPM_ID) and .job.pipelineStage == \"projects\" and (.steps.drawn != null) and (.checkMeasures | any(.date == \"$AG_TOMORROW\" and .time == \"09:30\" and .status == \"booked\"))" "owner set (moved to Projects), drawn ticked, check measure booked"
expect_jq "(.hardware | any(.name == \"Soft-close hinge $AG_TAG\" and .code == \"H-110\")) and (.materials | any(.id == $AG_PL and .colour == \"Snow white\" and .finish == \"Matt\" and .supplier == \"Smoke Boards\"))" "the hardware line added, the materials details set"
req GET "/api/audit?entityType=job&entityId=$AG_PJ&limit=200" "$ADMIN"
for a in job.owner job.step check_measure.create job.stage; do
  expect_jq "any(.rows[]; .action == \"$a\" and (.actorLabel | contains(\"dpm (via Ordering helper)\")))" "audit $a via Ordering helper"
done
req GET "/api/audit?entityType=job_material&entityId=$AG_PL" "$ADMIN"
expect_jq 'any(.rows[]; .action == "material.update" and (.actorLabel | contains("dpm (via Ordering helper)")))' "audit material.update via Ordering helper"
req GET "/api/job-records/$AG_PJ/project" "$ADMIN"
AG_CM=$(jqr '.checkMeasures[0].id')

echo "--- 17.4 mark the check measure done; the stage move needs CONFIRM and says what it sets off ---"
ag_reset
ag_script "$(jq -nc --argjson j "$AG_PJ" --argjson cm "$AG_CM" '{responses:[
  {content:[
    {type:"tool_use",name:"propose_update_check_measure",input:{checkMeasureId:$cm,status:"done"}},
    {type:"tool_use",name:"propose_move_job_stage",input:{jobId:$j,to:"ordering"}}
  ]},
  {content:[{type:"text",text:"Two cards; the move needs CONFIRM."}]}]}')"
ag_ask "$DPM" "The check measure is done; move the bathroom to Ordering"
expect_status 200 "design_pm asks"
req GET /api/agents/actions "$DPM"
AG_UC=$(jqr '.mine[] | select(.kind == "update_check_measure") | .id')
AG_MV=$(jqr '.mine[] | select(.kind == "move_job_stage") | .id')
expect_jq '.mine | map(select(.kind == "update_check_measure"))[0] | .needsTyped == false and (.preview.changes | any(test("Check measured")))' "done also ticks Check measured"
expect_jq '.mine | map(select(.kind == "move_job_stage"))[0] | .needsTyped == true and (.preview.lines[0] == "Projects -> Ordering") and (.warning | test("falls due")) and (.preview.changes | any(test("No order lines")))' "the move card: from, to, the invoice falling due, no order lines"
req POST "/api/agents/actions/$AG_UC/confirm" "$DPM" '{}'
expect_status 200 "check measure done"
req POST "/api/agents/actions/$AG_MV/confirm" "$DPM" '{}'
expect_status 400 "the stage move refuses without CONFIRM"
req POST "/api/agents/actions/$AG_MV/confirm" "$DPM" '{"confirmText":"confirm"}'
expect_status 400 "lower-case confirm is not CONFIRM"
req GET "/api/job-records/$AG_PJ" "$ADMIN"
expect_jq '.pipelineStage == "projects"' "not moved yet"
req POST "/api/agents/actions/$AG_MV/confirm" "$DPM" '{"confirmText":"CONFIRM"}'
expect_status 200 "the stage move with CONFIRM"
req GET "/api/job-records/$AG_PJ/project" "$ADMIN"
expect_jq '.job.pipelineStage == "ordering" and .steps.check_measured != null and (.checkMeasures[0].status == "done")' "moved to Ordering; Check measured ticked"
ag_reset
ag_script "$(jq -nc --argjson j "$AG_PJ" '{responses:[{content:[{type:"tool_use",name:"propose_move_job_stage",input:{jobId:$j,to:"ordering"}}]},{content:[{type:"text",text:"It is already there."}]}]}')"
ag_ask "$DPM" "Move it to Ordering again"
printf '%s' "$BODY" | grep -q '^event: card' && fail "a move to the stage it is at made a card"
ok

echo "--- 17.5 stale: the materials line changed on the page after the card was made ---"
ag_reset
ag_script "$(jq -nc --argjson l "$AG_PL" '{responses:[{content:[{type:"tool_use",name:"propose_set_line_details",input:{lineId:$l,colour:"Black"}}]},{content:[{type:"text",text:"Card below."}]}]}')"
ag_ask "$DPM" "Make the melamine black"
req GET /api/agents/actions "$DPM"
AG_SL=$(jqr '.mine[] | select(.kind == "set_line_details") | .id')
req PATCH "/api/job-records/$AG_PJ/materials/$AG_PL" "$ADMIN" '{"colour":"Grey"}'
expect_status 200 "someone changes the line on the project page"
req POST "/api/agents/actions/$AG_SL/confirm" "$DPM" '{}'
expect_status 409 "the stale line card refuses"
req GET "/api/agents/actions/$AG_SL" "$DPM"
expect_jq '.status == "stale"' "and is marked stale"
req GET "/api/job-records/$AG_PJ/materials" "$ADMIN"
expect_jq ".lines | map(select(.id == $AG_PL))[0].colour == \"Grey\"" "the page's change stands"

echo "--- 17.6 an owner change from someone without the rights is a suggestion that bells the owner ---"
ag_reset
ag_script "$(jq -nc --argjson j "$AG_PJ" '{responses:[{content:[{type:"tool_use",name:"propose_set_project_owner",input:{jobId:$j,ownerId:null}}]},{content:[{type:"text",text:"I sent that to Todd."}]}]}')"
ag_ask "$AG_ORD" "Take the owner off the PJ bathroom"
expect_status 200 "ordering (no jobs.edit) asks"
ag_reqs | jq -r '.requests[1].body.messages[-1].content[0].content' | jq -e '.mode == "suggestion"' >/dev/null || fail "not a suggestion"
ok
req GET /api/agents/actions "$AG_ORD"
AG_PSG=$(jqr '.mine[] | select(.kind == "set_project_owner") | .id')
req GET /api/notifications "$ADMIN"
expect_jq "any(.rows[]; .kind == \"agent.suggestion\" and (.link | contains(\"suggestion=$AG_PSG\")))" "the owner is belled"
req POST "/api/agents/actions/$AG_PSG/decline" "$ADMIN" '{"reason":"Keep the owner"}'
expect_status 200 "the owner declines"
req GET "/api/job-records/$AG_PJ" "$ADMIN"
expect_jq ".owner.id == $AG_DPM_ID" "the owner stays"

echo "--- 17.7 the Projects handbook: read, owner-only edit, versions ---"
req GET /api/agents/handbooks/projects "$DPM"
expect_status 200 "design_pm reads the Projects handbook"
expect_jq '.body | test("Projects handbook")' "seeded by migration 077"
AG_PHB=$(jqr '.body')
req PUT /api/agents/handbooks/projects "$DPM" '{"body":"x"}'
expect_status 403 "design_pm can't edit it"
req PUT /api/agents/handbooks/projects "$ADMIN" "$(jq -nc --arg b "$AG_PHB
Smoke line $AG_TAG" '{body:$b}')"
expect_status 200 "the owner edits it"
req GET /api/agents/handbooks/projects/versions "$ADMIN"
expect_jq '.versions | length >= 1' "the old text is a version"
req POST "/api/agents/handbooks/projects/versions/$(jqr '.versions[0].id')/restore" "$ADMIN" '{}'
expect_status 200 "restore"
req GET /api/agents/handbooks/ordering "$DPM"
expect_jq '.body | test("Ordering handbook")' "the Ordering handbook is untouched"
req GET /api/agents/handbooks/nope "$DPM"
expect_status 404 "an unknown handbook"

echo "--- 18. Planner (Release 1.2): my_planner, book, cancel and change the person's own events ---"
AG_PTAG="ZZPLAN$AG_TAG"            # in the titles of events the person may see
AG_OTHER="ZZOTHERPERSONAL$AG_TAG"  # someone else's Personal event: must never reach the stand-in
AG_N7=$(date -d "$AG_TOMORROW + 7 days" +%F)
AG_N14=$(date -d "$AG_TOMORROW + 14 days" +%F)
AG_N21=$(date -d "$AG_TOMORROW + 21 days" +%F)
AG_N70=$(date -d "$AG_TOMORROW + 70 days" +%F)
ag_plist() { req GET "/api/planner/events?from=$2&to=$3" "$1"; expect_status 200 "planner list"; }
ag_pid() { jqr ".events[] | select(.title | startswith(\"$1\")) | .eventId" | head -1; }

echo "--- 18.0 setup: someone else's Personal event, a Company event only an admin can change, a login without planner.edit ---"
req POST /api/planner/events "$DPM" "$(jq -nc --arg t "$AG_OTHER" --arg d "$AG_TOMORROW" '{title:$t,layer:"personal",allDay:true,startDate:$d}')"
expect_status 201 "design_pm's own Personal event"
req POST /api/planner/events "$ADMIN" "$(jq -nc --arg t "Company shutdown $AG_PTAG" --arg d "$AG_TOMORROW" '{title:$t,layer:"company",allDay:true,startDate:$d}')"
expect_status 201 "an admin's Company event"
AG_NOPW="AgNoPlan-Passw0rd-$AG_TAG"
create_user "agnoplan$AG_TAG" "CI Ag No Planner" "Tmp-$AG_NOPW" ordering
AG_NOPID=$CREATED_ID
AG_NOP="$WORK/jar-agnop"
new_jar "$AG_NOP"
login "$AG_NOP" "agnoplan$AG_TAG" "Tmp-$AG_NOPW"
expect_status 200 "login ordering without planner.edit"
own_password "$AG_NOP" "Tmp-$AG_NOPW" "$AG_NOPW"
req PUT "/api/users/$AG_NOPID/overrides/planner.edit" "$ADMIN" '{"effect":"revoke"}'
expect_status 200 "planner.edit revoked for that login"

echo "--- 18.1 bookings: Personal by default, a shared layer, a short reminder, repeats; a layer they can't post to is refused ---"
ag_reset
ag_script "$(jq -nc --arg d "$AG_TOMORROW" --arg t "$AG_PTAG" '{responses:[
  {content:[
    {type:"tool_use",name:"propose_book_planner_event",input:{title:("Site visit " + $t),startDate:$d,startTime:"10:00",endTime:"11:00",reminder:"hour1",notes:"Take the laser"}},
    {type:"tool_use",name:"propose_book_planner_event",input:{title:("Company barbecue " + $t),startDate:$d,allDay:true,layer:"company",reminder:"morning"}},
    {type:"tool_use",name:"propose_book_planner_event",input:{title:("Ring stone supplier " + $t),startDate:$d,startTime:"14:00",endTime:"14:15",reminder:"start"}},
    {type:"tool_use",name:"propose_book_planner_event",input:{title:("Catch-up " + $t),startDate:$d,startTime:"08:00",endTime:"09:30",repeat:"weekly",reminder:"start"}},
    {type:"tool_use",name:"propose_book_planner_event",input:{title:("Stretch " + $t),startDate:$d,startTime:"07:00",endTime:"07:15",repeat:"weekly"}},
    {type:"tool_use",name:"propose_book_planner_event",input:{title:("Standup " + $t),startDate:$d,startTime:"06:30",endTime:"06:45",repeat:"weekly"}},
    {type:"tool_use",name:"propose_book_planner_event",input:{title:("Accounts only " + $t),startDate:$d,allDay:true,layer:"accounts"}}
  ]},
  {content:[{type:"text",text:"Six cards below; the Accounts one I could not do."}]}]}')"
ag_ask "$AG_ORD" "Book a site visit tomorrow 10 to 11 with a reminder an hour before, and a few others"
expect_status 200 "ordering books"
[ "$(printf '%s' "$BODY" | grep -c '^event: card')" = 6 ] || fail "expected 6 card events: ${BODY:0:800}"
ok
AG_R=$(ag_reqs)
printf '%s' "$AG_R" | jq -e '.requests[1].body.messages[-1].content | length == 7 and ([.[] | select(.is_error == true)] | length == 1) and (.[6].content | test("can.t post to the Accounts layer"))' >/dev/null \
  || fail "the Accounts booking wasn't refused at propose time: $(printf '%s' "$AG_R" | jq -c '.requests[1].body.messages[-1].content')"
ok
ag_plist "$AG_ORD" "$AG_TOMORROW" "$AG_N21"
expect_jq "([.events[] | select(.title | contains(\"$AG_PTAG\"))] | length) == 1" "nothing booked before confirming (only the admin's Company event shows)"
req GET /api/agents/actions "$AG_ORD"
expect_jq ".mine | map(select(.kind == \"book_planner_event\")) | length == 6 and all(.[]; .mode == \"action\" and .needsTyped == false and .status == \"pending\")" "six pending booking cards, none typed"
expect_jq ".mine | map(select(.kind == \"book_planner_event\" and (.preview.lines[0] | startswith(\"Site visit\"))))[0] | (.preview.changes | any(test(\"Personal layer\")) and any(test(\"Reminder: 1 hour before\")))" "the card names the layer and the reminder in words"
expect_jq ".mine | map(select(.kind == \"book_planner_event\" and (.preview.lines[0] | startswith(\"Company barbecue\"))))[0] | (.preview.changes | any(test(\"Company-wide layer\")) and any(test(\"7:00 on the day\")))" "the shared-layer card says Company-wide and 7:00 on the day"
AG_BK=$(jqr '[.mine[] | select(.kind == "book_planner_event") | .id] | join(" ")')
for c in $AG_BK; do
  req POST "/api/agents/actions/$c/confirm" "$AG_ORD" '{}'
  expect_status 200 "confirm booking card $c"
  expect_jq '.status == "confirmed"' "booking card $c confirmed"
done
ag_plist "$AG_ORD" "$AG_TOMORROW" "$AG_N21"
expect_jq "(.events | map(select(.title == \"Site visit $AG_PTAG\"))[0] | .layer == \"personal\" and .reminder == \"hour1\" and .startTime == \"10:00\" and .endTime == \"11:00\") and (.events | map(select(.title == \"Company barbecue $AG_PTAG\"))[0] | .layer == \"company\" and .allDay == true) and (.events | map(select(.title == \"Ring stone supplier $AG_PTAG\"))[0] | .layer == \"personal\" and .reminder == \"start\") and ([.events[] | select(.title == \"Catch-up $AG_PTAG\")] | length == 4)" "booked: Personal with its reminder, a Company one, a short reminder, a weekly series (four in three weeks)"
AG_SITE=$(ag_pid "Site visit"); AG_CATCH=$(ag_pid "Catch-up"); AG_STRETCH=$(ag_pid "Stretch"); AG_STAND=$(ag_pid "Standup"); AG_BBQ=$(ag_pid "Company barbecue")
ag_plist "$ADMIN" "$AG_TOMORROW" "$AG_N21"
expect_jq "([.events[] | select(.title | contains(\"$AG_PTAG\") and (startswith(\"Company\") | not))] | length) == 0" "the owner doesn't see the person's Personal events"
req GET "/api/audit?entityType=planner_event&entityId=$AG_SITE" "$ADMIN"
expect_jq "any(.rows[]; .action == \"planner.event.create\" and (.actorLabel | endswith(\"agord$AG_TAG (via Ordering helper)\")))" "audit: the booking says via Ordering helper"
printf '%s' "$BODY" | grep -q "Site visit" && fail "a Personal event's title is in the audit log"
ok

echo "--- 18.2 the reminder rings only the owner's bell ---"
AG_AT=$(docker exec "$CONTAINER" node -e "console.log(require('/app/lib/time').sydneyInstant('$AG_TOMORROW','09:05').toISOString())")
req POST /api/planner/reminders/run "$ADMIN" "$(jq -nc --arg a "$AG_AT" '{at:$a,windowMinutes:360}')"
expect_status 200 "the reminder sweep runs for tomorrow 09:05"
expect_jq '.sent >= 2' "reminders were sent"
req GET /api/notifications "$AG_ORD"
expect_jq "any(.rows[]; .kind == \"planner.reminder\" and (.title | contains(\"Site visit $AG_PTAG\"))) and any(.rows[]; .kind == \"planner.reminder\" and (.title | contains(\"Catch-up $AG_PTAG\")))" "the person is belled for the 1-hour and the at-start reminders"
for J in "$ADMIN" "$DPM" "$AG_WM"; do
  req GET /api/notifications "$J"
  printf '%s' "$BODY" | grep -q "$AG_PTAG" && fail "someone else's bell carries the person's reminder"
done
ok

echo "--- 18.3 cancel one occurrence, then this and later ---"
ag_reset
ag_script "$(jq -nc --argjson e "$AG_CATCH" --arg d "$AG_N7" --arg bad "$(date -d "$AG_TOMORROW + 8 days" +%F)" '{responses:[{content:[
  {type:"tool_use",name:"propose_cancel_planner_event",input:{eventId:$e,scope:"one",occurrence:$d}},
  {type:"tool_use",name:"propose_cancel_planner_event",input:{eventId:$e,scope:"one",occurrence:$bad}},
  {type:"tool_use",name:"propose_cancel_planner_event",input:{eventId:$e,scope:"one"}}
]},{content:[{type:"text",text:"One card; the other two were not real."}]}]}')"
ag_ask "$AG_ORD" "Cancel next Monday's catch-up"
expect_status 200 "cancel one occurrence"
[ "$(printf '%s' "$BODY" | grep -c '^event: card')" = 1 ] || fail "expected one card (a date that isn't an occurrence, or no date, is refused): ${BODY:0:600}"
ag_reqs | jq -e '.requests[1].body.messages[-1].content | ([.[] | select(.is_error == true)] | length) == 2' >/dev/null || fail "the two bad cancels weren't refused"
ok
req GET /api/agents/actions "$AG_ORD"
AG_PC1=$(jqr '.mine[] | select(.kind == "cancel_planner_event") | .id')
expect_jq '.mine | map(select(.kind == "cancel_planner_event"))[0] | .needsTyped == false and .warning == null and (.preview.changes | any(test("Only the")))' "one occurrence: no CONFIRM"
req POST "/api/agents/actions/$AG_PC1/confirm" "$AG_ORD" '{}'
expect_status 200 "the occurrence is cancelled"
ag_plist "$AG_ORD" "$AG_TOMORROW" "$AG_N21"
expect_jq "([.events[] | select(.title == \"Catch-up $AG_PTAG\") | .start] | sort) == [\"$AG_TOMORROW\", \"$AG_N14\", \"$AG_N21\"]" "the series is otherwise whole"
expect_jq "([.events[] | select(.title == \"Catch-up $AG_PTAG\") | .start] | index(\"$AG_N7\")) == null" "next week's catch-up is gone"
req GET "/api/audit?entityType=planner_event&entityId=$AG_CATCH" "$ADMIN"
expect_jq "any(.rows[]; .action == \"planner.event.occurrence.delete\" and (.actorLabel | endswith(\"(via Ordering helper)\")))" "audit: the occurrence delete says via Ordering helper"
printf '%s' "$BODY" | grep -q "Catch-up" && fail "the Personal title is in the audit log"
ok
ag_reset
ag_script "$(jq -nc --argjson e "$AG_CATCH" --arg d "$AG_N14" '{responses:[{content:[{type:"tool_use",name:"propose_cancel_planner_event",input:{eventId:$e,scope:"later",occurrence:$d}}]},{content:[{type:"text",text:"Card below."}]}]}')"
ag_ask "$AG_ORD" "Stop the catch-up from the fortnight after"
req GET /api/agents/actions "$AG_ORD"
AG_PC2=$(jqr '.mine[] | select(.kind == "cancel_planner_event" and .status == "pending") | .id')
expect_jq '.mine | map(select(.kind == "cancel_planner_event" and .status == "pending"))[0] | .needsTyped == false' "this and later (not from the first date): no CONFIRM"
req POST "/api/agents/actions/$AG_PC2/confirm" "$AG_ORD" '{}'
expect_status 200 "this and later is cancelled"
ag_plist "$AG_ORD" "$AG_TOMORROW" "$AG_N21"
expect_jq "[.events[] | select(.title == \"Catch-up $AG_PTAG\") | .start] == [\"$AG_TOMORROW\"]" "only the first catch-up is left"

echo "--- 18.4 cancelling a whole repeating event needs CONFIRM ---"
ag_reset
ag_script "$(jq -nc --argjson a "$AG_STRETCH" --argjson b "$AG_STAND" --arg d "$AG_TOMORROW" '{responses:[{content:[
  {type:"tool_use",name:"propose_cancel_planner_event",input:{eventId:$a,scope:"all"}},
  {type:"tool_use",name:"propose_cancel_planner_event",input:{eventId:$b,scope:"later",occurrence:$d}}
]},{content:[{type:"text",text:"Two cards; both need CONFIRM."}]}]}')"
ag_ask "$AG_ORD" "Cancel my stretch and standup for good"
expect_status 200 "cancel two whole series"
req GET /api/agents/actions "$AG_ORD"
AG_ALL=$(jqr ".mine[] | select(.kind == \"cancel_planner_event\" and .status == \"pending\" and (.preview.lines[0] | startswith(\"Stretch\"))) | .id")
AG_LAT=$(jqr ".mine[] | select(.kind == \"cancel_planner_event\" and .status == \"pending\" and (.preview.lines[0] | startswith(\"Standup\"))) | .id")
expect_jq '.mine | map(select(.kind == "cancel_planner_event" and .status == "pending")) | length == 2 and all(.[]; .needsTyped == true and (.warning | test("whole repeating")))' "scope all, and later from the first date, both ask for CONFIRM with the warning"
req POST "/api/agents/actions/$AG_ALL/confirm" "$AG_ORD" '{}'
expect_status 400 "cancel-all refuses without CONFIRM"
req POST "/api/agents/actions/$AG_ALL/confirm" "$AG_ORD" '{"confirmText":"confirm"}'
expect_status 400 "lower-case confirm is not CONFIRM"
ag_plist "$AG_ORD" "$AG_TOMORROW" "$AG_N21"
expect_jq "any(.events[]; .title == \"Stretch $AG_PTAG\")" "still there before CONFIRM"
req POST "/api/agents/actions/$AG_ALL/confirm" "$AG_ORD" '{"confirmText":"CONFIRM"}'
expect_status 200 "cancel-all with CONFIRM"
req POST "/api/agents/actions/$AG_LAT/confirm" "$AG_ORD" '{"confirmText":"CONFIRM"}'
expect_status 200 "later from the first date with CONFIRM"
ag_plist "$AG_ORD" "$AG_TOMORROW" "$AG_N21"
expect_jq "([.events[] | select(.title | startswith(\"Stretch\") or startswith(\"Standup\"))] | length) == 0" "both series are gone"
req GET "/api/audit?entityType=planner_event&entityId=$AG_STRETCH" "$ADMIN"
expect_jq "any(.rows[]; .action == \"planner.event.delete\" and (.actorLabel | endswith(\"(via Ordering helper)\")))" "audit: via Ordering helper"

echo "--- 18.5 change a reminder, clear one; refusals at propose time ---"
ag_reset
ag_script "$(jq -nc --argjson s "$AG_SITE" --argjson b "$AG_BBQ" --argjson c "$AG_CATCH" --arg d "$AG_TOMORROW" '{responses:[{content:[
  {type:"tool_use",name:"propose_change_planner_event",input:{eventId:$s,reminder:"min15"}},
  {type:"tool_use",name:"propose_change_planner_event",input:{eventId:$b,reminder:""}},
  {type:"tool_use",name:"propose_change_planner_event",input:{eventId:$s,reminder:"morning"}},
  {type:"tool_use",name:"propose_change_planner_event",input:{eventId:$s,reminder:"hour1"}},
  {type:"tool_use",name:"propose_change_planner_event",input:{eventId:$s}}
]},{content:[{type:"text",text:"Two cards; the rest could not be done."}]}]}')"
ag_ask "$AG_ORD" "Make the site visit reminder 15 minutes before, and drop the barbecue reminder"
expect_status 200 "change reminders"
[ "$(printf '%s' "$BODY" | grep -c '^event: card')" = 2 ] || fail "expected 2 cards (an all-day reminder on a timed event, an unchanged value and an empty change are refused): ${BODY:0:600}"
ag_reqs | jq -e '.requests[1].body.messages[-1].content | ([.[] | select(.is_error == true)] | length) == 3' >/dev/null || fail "the three bad changes weren't refused"
ok
req GET /api/agents/actions "$AG_ORD"
expect_jq '.mine | map(select(.kind == "change_planner_event" and .status == "pending")) | length == 2 and any(.[]; .preview.changes | any(test("1 hour before -> 15 minutes before"))) and any(.[]; .preview.changes | any(test("7:00 on the day -> none")))' "the cards show before and after in words"
for c in $(jqr '[.mine[] | select(.kind == "change_planner_event" and .status == "pending") | .id] | join(" ")'); do
  req POST "/api/agents/actions/$c/confirm" "$AG_ORD" '{}'
  expect_status 200 "confirm change card $c"
done
req GET "/api/planner/events/$AG_SITE" "$AG_ORD"
expect_jq '.reminder == "min15"' "the reminder is 15 minutes before"
req GET "/api/planner/events/$AG_BBQ" "$AG_ORD"
expect_jq '.reminder == null' "the barbecue's reminder is cleared"
req GET "/api/audit?entityType=planner_event&entityId=$AG_SITE" "$ADMIN"
expect_jq "any(.rows[]; .action == \"planner.event.update\" and (.actorLabel | endswith(\"agord$AG_TAG (via Ordering helper)\")))" "audit: the change says via Ordering helper"
ag_reset
ag_script "$(jq -nc --argjson c "$AG_CATCH" --arg d "$AG_TOMORROW" '{responses:[{content:[{type:"tool_use",name:"propose_change_planner_event",input:{eventId:$c,scope:"one",occurrence:$d,reminder:"min15"}}]},{content:[{type:"text",text:"I cannot do that."}]}]}')"
ag_ask "$AG_ORD" "Change the reminder on just this catch-up"
printf '%s' "$BODY" | grep -q '^event: card' && fail "a one-occurrence reminder change made a card"
ok

echo "--- 18.6 stale: the event changed on the Planner after the card was made ---"
ag_reset
ag_script "$(jq -nc --argjson s "$AG_SITE" '{responses:[{content:[{type:"tool_use",name:"propose_change_planner_event",input:{eventId:$s,title:"Site visit moved"}}]},{content:[{type:"text",text:"Card below."}]}]}')"
ag_ask "$AG_ORD" "Rename the site visit"
req GET /api/agents/actions "$AG_ORD"
AG_ST=$(jqr '.mine[] | select(.kind == "change_planner_event" and .status == "pending") | .id')
req GET "/api/planner/events/$AG_SITE" "$AG_ORD"
AG_UPD=$(jqr '.updatedAt')
req PATCH "/api/planner/events/$AG_SITE" "$AG_ORD" "$(jq -nc --arg u "$AG_UPD" --arg n "Changed on the page" '{updatedAt:$u,notes:$n}')"
expect_status 200 "the person edits the event on the Planner page"
req POST "/api/agents/actions/$AG_ST/confirm" "$AG_ORD" '{}'
expect_status 409 "the stale card refuses"
req GET "/api/agents/actions/$AG_ST" "$AG_ORD"
expect_jq '.status == "stale"' "and is marked stale"
req GET "/api/planner/events/$AG_SITE" "$AG_ORD"
expect_jq '.title | startswith("Site visit ZZPLAN")' "the page's version stands"
ag_reset
ag_script "$(jq -nc --argjson s "$AG_SITE" '{responses:[{content:[{type:"tool_use",name:"propose_cancel_planner_event",input:{eventId:$s}}]},{content:[{type:"text",text:"Card below."}]}]}')"
ag_ask "$AG_ORD" "Cancel the site visit"
req GET /api/agents/actions "$AG_ORD"
AG_ST2=$(jqr '.mine[] | select(.kind == "cancel_planner_event" and .status == "pending") | .id')
expect_jq '.mine | map(select(.kind == "cancel_planner_event" and .status == "pending"))[0] | .needsTyped == false' "a single event: no CONFIRM"
req GET "/api/planner/events/$AG_SITE" "$AG_ORD"
req PATCH "/api/planner/events/$AG_SITE" "$AG_ORD" "$(jq -nc --arg u "$(jqr '.updatedAt')" '{updatedAt:$u,notes:"Again"}')"
expect_status 200 "changed again on the page"
req POST "/api/agents/actions/$AG_ST2/confirm" "$AG_ORD" '{}'
expect_status 409 "the stale cancel refuses"
req GET "/api/planner/events/$AG_SITE" "$AG_ORD"
expect_status 200 "the event is still there"

echo "--- 18.7 my_planner: only what the person sees; what they can't change can't be proposed ---"
ag_reset
ag_script "$(jq -nc --arg a "$AG_TOMORROW" --arg z "$AG_N70" '{responses:[{content:[
  {type:"tool_use",name:"my_planner",input:{from:$a,to:$a}},
  {type:"tool_use",name:"my_planner",input:{from:$a,to:$z}}
]},{content:[{type:"text",text:"That is your day."}]}]}')"
ag_ask "$AG_ORD" "What is on my planner tomorrow?"
expect_status 200 "my_planner"
AG_R=$(ag_reqs)
AG_RES=$(printf '%s' "$AG_R" | jq -c '.requests[1].body.messages[-1].content')
printf '%s' "$AG_RES" | jq -e --argjson s "$AG_SITE" '.[0].is_error != true and (.[0].content | fromjson | .events | any(.[]; .eventId == $s and .canChange == true and .layerName == "Personal" and .reminder == "min15" and .reminderLabel == "15 minutes before" and (.updatedAt | length > 0)))' >/dev/null \
  || fail "my_planner didn't carry the person's event: ${AG_RES:0:1200}"
printf '%s' "$AG_RES" | jq -e '.[0].content | fromjson | .events | any(.[]; (.title | startswith("Company shutdown")) and .canChange == false)' >/dev/null || fail "an admin's Company event should show as not changeable"
printf '%s' "$AG_RES" | jq -e '.[1].is_error == true and (.[1].content | contains("62 days"))' >/dev/null || fail "a 71-day range wasn't refused"
ok
printf '%s' "$AG_R" | grep -q "$AG_OTHER" && fail "someone else's Personal event reached the stand-in"
ag_plist "$AG_ORD" "$AG_TOMORROW" "$AG_TOMORROW"
AG_CO=$(ag_pid "Company shutdown")
ag_reset
ag_script "$(jq -nc --argjson e "$AG_CO" '{responses:[{content:[{type:"tool_use",name:"propose_change_planner_event",input:{eventId:$e,title:"Nope"}},{type:"tool_use",name:"propose_cancel_planner_event",input:{eventId:$e}}]},{content:[{type:"text",text:"You cannot change that one."}]}]}')"
ag_ask "$AG_ORD" "Rename the company shutdown"
printf '%s' "$BODY" | grep -q '^event: card' && fail "a card for an event the person can't change"
ag_reqs | jq -e '.requests[1].body.messages[-1].content | length == 2 and all(.[]; .is_error == true)' >/dev/null || fail "not refused"
ok

echo "--- 18.8 a login without planner.edit gets no Planner cards ---"
ag_reset
ag_ask "$AG_NOP" "Book me a haircut tomorrow at 3"
expect_status 200 "ordering without planner.edit asks"
AG_NT=$(ag_reqs | jq -c '[.requests[0].body.tools[].name]')
printf '%s' "$AG_NT" | jq -e 'index("my_planner") != null and (map(select(test("planner_event"))) | length == 0) and index("propose_add_task") != null' >/dev/null || fail "tools without planner.edit: $AG_NT"
ok
ag_reset
ag_ask "$AG_ORD" "What's on?"
AG_OT=$(ag_reqs | jq -c '[.requests[0].body.tools[].name]')
printf '%s' "$AG_OT" | jq -e 'index("my_planner") != null and index("propose_book_planner_event") != null and index("propose_cancel_planner_event") != null and index("propose_change_planner_event") != null' >/dev/null || fail "ordering tools lack Planner: $AG_OT"
ok
ag_reqs | jq -e '.requests[0].body.system[0].text | test("Planner") and test("Personal")' >/dev/null || fail "the fixed instructions don't cover the Planner"
ag_reqs | jq -e --arg d "$AG_TODAY" '.requests[0].body.messages[-1].content[0].text | contains($d)' >/dev/null || fail "the date isn't in the newest turn"
ok

echo "--- 12. the cap: at the cap nothing is sent ---"
ag_dbjs "db.prepare(\"INSERT INTO agent_usage (at, user_id, dept, purpose, model, cost_micro_usd) VALUES (?, NULL, 'ordering', 'chat', 'smoke', 60000000)\").run(new Date().toISOString());"
req GET /api/agents/status "$DPM"
expect_jq '.available == false and .reason == "cap_reached"' "paused at the cap"
ag_reset
ag_ask "$DPM" "hello"
expect_status 503 "asking at the cap"
expect_eq "$(ag_nreqs)" "0" "nothing reached the stand-in"
ag_dbjs "db.prepare(\"DELETE FROM agent_usage WHERE model = 'smoke'\").run();"
req GET /api/agents/status "$DPM"
expect_jq '.available == true' "available again"

echo "--- 13. errors: a server error, a dropped connection, a refusal ---"
ag_reset
ag_script '{"responses":[{"error":{"status":500}},{"error":{"status":500}},{"error":{"status":500}}]}'
AG_MSGS_BEFORE=$(ag_dbjs "console.log(db.prepare('SELECT COUNT(*) AS n FROM agent_messages').get().n)")
ag_ask "$DPM" "hello"
expect_status 200 "the stream opens"
printf '%s' "$BODY" | grep -q '^event: error' || fail "no error event: ${BODY:0:300}"
printf '%s' "$BODY" | grep -q "isn't available right now" || fail "not the plain message: ${BODY:0:300}"
ok
expect_eq "$(ag_dbjs "console.log(db.prepare('SELECT COUNT(*) AS n FROM agent_messages').get().n)")" "$AG_MSGS_BEFORE" "nothing of the failed turn is stored"
ag_reset
ag_script '{"responses":[{"drop":true},{"drop":true},{"drop":true}]}'
ag_ask "$DPM" "hello"
printf '%s' "$BODY" | grep -q '^event: error' || fail "a dropped connection: ${BODY:0:300}"
ok
ag_reset
ag_script '{"responses":[{"content":[],"stop_reason":"refusal"}]}'
ag_ask "$DPM" "something it won't do"
printf '%s' "$BODY" | grep -q "can't help with that one" || fail "the refusal line: ${BODY:0:300}"
ok

echo "--- conversations: history, and only your own ---"
req GET /api/agents/ordering/conversations "$DPM"
expect_status 200 "design_pm's chats"
expect_jq "any(.conversations[]; .id == $AG_C1)" "the first chat is listed"
req GET "/api/agents/ordering/conversations/$AG_C1" "$DPM"
expect_jq '.messages | length >= 2 and .[0].role == "user" and (.[0].text | contains("AG kitchen"))' "it shows the question, not the context line"
req GET "/api/agents/ordering/conversations/$AG_C1" "$AG_ORD"
expect_status 404 "someone else's chat"
ag_reset
ag_script '{"responses":[{"content":[{"type":"text","text":"Still four."}]}]}'
ag_ask "$DPM" "And now?" "$AG_C1"
expect_status 200 "a follow-up in the same chat"
ag_reqs | jq -e '.requests[0].body.messages | length == 5' >/dev/null || fail "the follow-up didn't carry the history"
ok

echo "--- 14. the handbook ---"
req GET /api/agents/handbooks/ordering "$DPM"
expect_status 200 "design_pm reads it"
expect_jq '.body | test("Ordering handbook")' "seeded"
AG_HB=$(jqr '.body')
req PUT /api/agents/handbooks/ordering "$AG_ORD" '{"body":"x"}'
expect_status 403 "an order manager can't edit it"
req PUT /api/agents/handbooks/ordering "$ADMIN" "$(jq -nc --arg b "$AG_HB
Smoke line $AG_TAG" '{body:$b}')"
expect_status 200 "the owner edits it"
req GET /api/agents/handbooks/ordering/versions "$ADMIN"
expect_jq '.versions | length >= 1' "the old text is a version"
AG_V=$(jqr '.versions[0].id')
req POST "/api/agents/handbooks/ordering/versions/$AG_V/restore" "$ADMIN" '{}'
expect_status 200 "restore"
expect_jq "(.body | contains(\"Smoke line $AG_TAG\")) | not" "back to the seeded text"
req GET "/handbook.html?dept=ordering" "$SCHED"
[ "$STATUS" = 302 ] || [ "$STATUS" = 403 ] || fail "scheduling opened the handbook page: $STATUS"
ok

echo "--- 15. the 90-day sweep keeps the cards ---"
ag_dbjs "db.prepare(\"UPDATE agent_conversations SET last_at = '2000-01-01T00:00:00.000Z' WHERE id = ?\").run($AG_C1);"
ag_dbjs "const s = require('/app/lib/agents/sweep'); console.log(s.sweep(db));" >/dev/null
req GET "/api/agents/ordering/conversations/$AG_C1" "$DPM"
expect_status 404 "the old chat is gone"
req GET "/api/agents/actions/$AG_SG" "$DPM"
expect_status 200 "its suggestion card stays"

echo "--- 16. every route is guarded (the boot check passed); clean up ---"
req PUT /api/agents/settings "$ADMIN" '{"enabled":false}'
expect_status 200 "helpers off again"
ag_fake POST /_control/exit >/dev/null 2>&1 || true
docker exec "$CONTAINER" rm -f /data/config/anthropic-base-url
req DELETE /api/agents/key "$ADMIN"
expect_status 200 "key removed"
expect_jq '.key.configured == false' "no key"
