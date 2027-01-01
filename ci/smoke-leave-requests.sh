# Plan leave smoke (0.2.73; Todd, 2027-01-01): a person applies for their own leave with two weeks' notice,
# Scheduling sees what is waiting, only the owner decides, and approved leave is on the board.
# Sourced by ci/smoke.sh, so it shares that script's helpers and cookie jars. No shebang and no `set`.

# ============================================================================
step "plan leave: apply, two weeks' notice, the owner approves, the board"
# ============================================================================

LR_TAG="lr$(date +%s)"
LR_TODAY=$(TZ=Australia/Sydney date +%F)
lr_day() { date -u -d "$LR_TODAY +$1 days" +%F; }
lr_apply() { req POST /api/leave-requests "$WSHOP" "{\"from\":\"$1\",\"to\":\"$2\",\"note\":\"$LR_TAG\"}"; }

req GET /planleave.html ""; expect_status 302 "signed out"
req GET /planleave.html "$WSHOP"; expect_status 200 "the page is open to every login"
req PUT "/api/users/$WSHOP_ID/worker" "$ADMIN" '{"workerId":null}'; expect_status 200 "no worker"
req GET /api/leave-requests/mine "$WSHOP"
expect_jq ".worker == null and .earliest == \"$(lr_day 14)\"" "not linked; the first day is two weeks away"
lr_apply "$(lr_day 20)" "$(lr_day 21)"; expect_status 400 "an unlinked login can't apply"
board_worker "$LR_TAG person"; expect_status 201 "a worker"; LR_W=$(jqr '.id')
req PUT "/api/users/$WSHOP_ID/worker" "$ADMIN" "{\"workerId\":$LR_W}"; expect_status 200 "linked"

echo "--- notice and dates ---"
lr_apply "$(lr_day 13)" "$(lr_day 20)"; expect_status 400 "13 days' notice"
expect_jq '.error | contains("talk to Todd in person")' "told to talk to Todd"
lr_apply "$(lr_day 20)" "$(lr_day 19)"; expect_status 400 "ends before it starts"
lr_apply "2035-02-30" "2035-03-01"; expect_status 400 "not a date"
lr_apply "$(lr_day 14)" "$(lr_day 20)"; expect_status 201 "14 days' notice is enough"
LR_ID=$(jqr '.id')
expect_jq '.status == "pending"' "waiting"
lr_apply "$(lr_day 20)" "$(lr_day 22)"; expect_status 409 "the same days twice"
expect_eq "$(req GET "/api/availability?workerId=$LR_W" "$ADMIN"; jqr '.leave | length')" "0" "nothing booked yet"

echo "--- who sees and decides ---"
req GET /api/leave-requests "$WSHOP"; expect_status 403 "the workshop can't see everyone's"
req GET /api/leave-requests "$SCHED"; expect_status 200 "Scheduling sees what is waiting"
expect_jq ".canDecide == false and ([.requests[].id] | index($LR_ID)) != null" "but doesn't decide"
req POST "/api/leave-requests/$LR_ID/decide" "$WSHOP" '{"approve":true}'; expect_status 403 "not the person"
req POST "/api/leave-requests/$LR_ID/decide" "$SCHED" '{"approve":true}'; expect_status 403 "nor Scheduling"
req DELETE "/api/leave-requests/$LR_ID" "$SCHED"; expect_status 404 "nobody else withdraws it"
req GET "/api/notifications?limit=50" "$ADMIN"
expect_jq "[.rows[] | select(.kind == \"leave.request\" and (.title | contains(\"$LR_TAG\")))] | length == 1" "the owner is told"
req POST "/api/leave-requests/$LR_ID/decide" "$ADMIN" '{"approve":"yes"}'; expect_status 400 "yes or no"
req POST "/api/leave-requests/$LR_ID/decide" "$ADMIN" '{"approve":true,"reply":"Enjoy"}'; expect_status 200 "the owner approves"
expect_jq '.status == "approved" and .reply == "Enjoy"' "approved"
req POST "/api/leave-requests/$LR_ID/decide" "$ADMIN" '{"approve":false}'; expect_status 409 "once"
req GET "/api/availability?workerId=$LR_W&to=$(lr_day 60)" "$ADMIN"
expect_jq ".leave | length == 1 and .[0].from == \"$(lr_day 14)\" and .[0].to == \"$(lr_day 20)\" and .[0].kind == \"leave\"" "booked on the board"
LR_LEAVE=$(jqr '.leave[0].id')
req GET "/api/notifications?limit=50" "$WSHOP"
expect_jq "[.rows[] | select(.kind == \"leave.answer\" and .link == \"/planleave.html\")] | length == 1" "the person is told"
lr_apply "$(lr_day 18)" "$(lr_day 30)"; expect_status 409 "over leave already booked"
req DELETE "/api/availability/leave/$LR_LEAVE" "$ADMIN"; expect_status 204 "taken off again"
req GET /api/leave-requests/mine "$WSHOP"
expect_jq "[.requests[] | select(.id == $LR_ID)][0].status == \"removed\"" "and the person's page says so"

echo "--- withdraw and decline ---"
lr_apply "$(lr_day 40)" "$(lr_day 41)"; LR_ID=$(jqr '.id')
req DELETE "/api/leave-requests/$LR_ID" "$WSHOP"; expect_status 204 "withdrawn"
req POST "/api/leave-requests/$LR_ID/decide" "$ADMIN" '{"approve":true}'; expect_status 409 "too late to approve"
lr_apply "$(lr_day 40)" "$(lr_day 41)"; expect_status 201 "the days are free again"; LR_ID=$(jqr '.id')
req POST "/api/leave-requests/$LR_ID/decide" "$ADMIN" '{"approve":false}'; expect_status 200 "declined"
req GET "/api/availability?workerId=$LR_W&to=$(lr_day 60)" "$ADMIN"; expect_jq '.leave | length == 0' "nothing booked"
req PUT "/api/users/$WSHOP_ID/worker" "$ADMIN" '{"workerId":null}'
