# Monday Ordering digest smoke (0.2.41, docs/plans/agents-digest-plan.md section 7), against the stand-in
# Claude (ci/fake-anthropic.js). Sourced by ci/smoke.sh after ci/smoke-agents.sh, so it shares that
# script's helpers (step, req, expect_status, expect_jq, expect_eq, jqr, fail, ok, create_user, login,
# own_password, new_jar) and the cookie jars ($ADMIN, the owner; $SCHED; $DPM, design_pm). No shebang and
# no `set`: the caller owns both. The stand-in runs inside the container on 127.0.0.1:4994, as in
# smoke-agents.sh (which stops its own before this suite starts). Made-up names only.

# ============================================================================
step "agents digest. the Monday Ordering digest (stand-in Claude)"
# ============================================================================

DG_TAG=$(date +%s)
DG_PORT=4994
DG_KEY="sk-ant-smoke-dg-${DG_TAG}-abcdef"
DG_DESC="ZZDGDESC${DG_TAG}"
DG_NOTE="ZZDGNOTE${DG_TAG}"

dg_fake() { # METHOD PATH [json]: a call to the stand-in, answer on stdout
  docker exec "$CONTAINER" node -e '
fetch("http://127.0.0.1:" + process.argv[1] + process.argv[3], { method: process.argv[2], headers: { "content-type": "application/json" }, body: process.argv[4] || undefined })
  .then((r) => r.text()).then((t) => console.log(t), (e) => { console.error(String(e)); process.exit(1); })
' "$DG_PORT" "$1" "$2" "${3:-}"
}
dg_script() { dg_fake POST /_control/script "$1" >/dev/null || fail "could not script the stand-in"; }
dg_reset() { dg_fake POST /_control/reset >/dev/null || fail "could not reset the stand-in"; }
dg_reqs() { dg_fake GET /_control/requests; }
dg_dbjs() { # run JS against the database inside the container
  docker exec "$CONTAINER" node -e "const D = require('better-sqlite3'); const db = new D('/data/db/photos.db'); $1"
}
dg_run() { # run the timer's own function once, with now = $1 (an ISO instant); prints its result as JSON (last line)
  docker exec "$CONTAINER" node -e "
process.env.CONFIG_DIR = process.env.CONFIG_DIR || '/data/config'; // the image sets it; a bare exec may not
const D = require('better-sqlite3'); const db = new D('/data/db/photos.db');
require('/app/lib/agents/digest').runScheduled(db, new Date('$1'))
  .then((r) => console.log(JSON.stringify({ ran: r.ran, sent: !!r.sent, reason: r.reason || null, monday: r.monday || null, source: r.digest ? r.digest.source : null })))
  .catch((e) => { console.error(String(e)); process.exit(1); });" | tail -n 1   # the timer logs a line of its own first
}
dg_n() { # SQL returning one number n
  dg_dbjs "console.log(db.prepare(\"$1\").get().n)"
}

echo "--- people: an order manager and a workshop manager (sees the channel, no bell) ---"
DG_ORD_PW="DgOrd-Passw0rd-$DG_TAG"
DG_WM_PW="DgWm-Passw0rd-$DG_TAG"
create_user "dgord$DG_TAG" "CI Dg Ordering" "Tmp-$DG_ORD_PW" ordering
DG_ORD_ID=$CREATED_ID
create_user "dgwm$DG_TAG" "CI Dg Workshop" "Tmp-$DG_WM_PW" workshop_manager
DG_WM_ID=$CREATED_ID
DG_ORD="$WORK/jar-dgord"
DG_WM="$WORK/jar-dgwm"
new_jar "$DG_ORD"
new_jar "$DG_WM"
login "$DG_ORD" "dgord$DG_TAG" "Tmp-$DG_ORD_PW"
expect_status 200 "login ordering"
own_password "$DG_ORD" "Tmp-$DG_ORD_PW" "$DG_ORD_PW"
login "$DG_WM" "dgwm$DG_TAG" "Tmp-$DG_WM_PW"
expect_status 200 "login workshop manager"
own_password "$DG_WM" "Tmp-$DG_WM_PW" "$DG_WM_PW"

echo "--- a job with a to-order line, an overdue line and an undated ordered line (typed text marked) ---"
req POST /api/jobs/backlog "$ADMIN" "{\"name\":\"DG $DG_TAG kitchen\"}"
expect_status 201 "a job"
DG_J=$(jqr '.jobId')
for d in "A $DG_DESC" "B $DG_DESC" "C $DG_DESC"; do
  req POST "/api/job-records/$DG_J/orders" "$ADMIN" "$(jq -nc --arg d "$d" --arg n "$DG_NOTE" '{supplier:"Digest Supplies",description:$d,quantity:2,notes:$n}')"
  expect_status 201 "order line $d"
done
req GET "/api/job-records/$DG_J/orders" "$ADMIN"
DG_L2=$(jqr '.[1].id'); DG_L3=$(jqr '.[2].id')
req PATCH "/api/orders/$DG_L2" "$ADMIN" '{"status":"ordered","expectedDate":"2001-01-01"}'
expect_status 200 "line 2 ordered, long overdue"
req PATCH "/api/orders/$DG_L3" "$ADMIN" '{"status":"ordered"}'
expect_status 200 "line 3 ordered, no date"
ok

echo "--- 1. access ---"
req GET /api/agents/digests ""
expect_status 401 "logged out: no digests"
req GET /api/agents/digests "$DPM"
expect_status 200 "design_pm (orders.view) lists digests"
req POST /api/agents/digests/preview "$SCHED" '{}'
expect_status 403 "scheduling can't preview"
req POST /api/agents/digests/send-now "$DG_ORD" '{}'
expect_status 403 "an order manager can't Send now"
req GET /api/agents/digests/999999 "$DPM"
expect_status 404 "no such digest"

echo "--- 2. helpers off: Send now refuses, the timer sends nothing and still marks the Monday ---"
docker exec "$CONTAINER" rm -f /data/config/anthropic-api-key /data/config/anthropic-base-url
req PUT /api/agents/settings "$ADMIN" '{"enabled":false}'
expect_status 200 "helpers off"
req POST /api/agents/digests/send-now "$ADMIN" '{}'
expect_status 409 "Send now while off"
DG_N0=$(dg_n "SELECT COUNT(*) AS n FROM agent_digests")
dg_dbjs "db.prepare(\"INSERT INTO app_settings (key, value) VALUES ('agents.digest_last_run', '2000-01-03') ON CONFLICT(key) DO UPDATE SET value = excluded.value\").run();"
DG_R=$(dg_run "2030-01-07T00:30:00Z")   # Mon 7 Jan 2030, 11:30 Sydney
printf '%s' "$DG_R" | jq -e '.ran == true and .sent == false and .reason == "off" and .monday == "2030-01-07"' >/dev/null || fail "off run: $DG_R"
[ "$(dg_n "SELECT COUNT(*) AS n FROM agent_digests")" = "$DG_N0" ] || fail "a digest was stored while off"
[ "$(dg_dbjs "console.log(db.prepare(\"SELECT value FROM app_settings WHERE key = 'agents.digest_last_run'\").get().value)")" = "2030-01-07" ] || fail "the Monday wasn't marked"
ok
DG_R=$(dg_run "2030-01-07T06:00:00Z")
printf '%s' "$DG_R" | jq -e '.ran == false' >/dev/null || fail "ran twice in one Monday: $DG_R"
DG_R=$(dg_run "2030-01-13T19:00:00Z")   # Mon 14 Jan 2030, 06:00 Sydney: before 07:00
printf '%s' "$DG_R" | jq -e '.ran == false' >/dev/null || fail "ran before 07:00: $DG_R"
ok

echo "--- 3. helpers on, no key: the figures alone, nothing sent to Claude ---"
req PUT /api/agents/settings "$ADMIN" '{"enabled":true}'
expect_status 200 "helpers on"
req POST /api/agents/digests/preview "$ADMIN" '{}'
expect_status 200 "preview without a key"
expect_jq '.empty == false and .source == "figures" and .helpersOn == true and (.summary | test("overdue"))' "figures-only summary"
expect_jq '.figures.overdue.lines >= 1 and .figures.noExpectedDate.lines >= 1 and .figures.toOrder.lines >= 1' "the figures count the job's lines"
expect_jq '.title | test("^Monday Ordering digest: ")' "a headline"

echo "--- 4. with the stand-in: what is sent, and the keep-out check ---"
req PUT /api/agents/key "$ADMIN" "$(jq -nc --arg k "$DG_KEY" '{key:$k}')"
expect_status 200 "key saved"
docker cp "$(dirname "$0")/fake-anthropic.js" "$CONTAINER":/tmp/fake-anthropic.js
docker exec -d "$CONTAINER" node /tmp/fake-anthropic.js "$DG_PORT" "$DG_KEY"
for i in $(seq 1 30); do dg_fake GET /_control/requests >/dev/null 2>&1 && break; sleep 0.3; done
dg_fake GET /_control/requests >/dev/null || fail "the stand-in Claude did not start"
docker exec "$CONTAINER" sh -c "printf '%s\n' 'http://127.0.0.1:$DG_PORT' > /data/config/anthropic-base-url"
dg_reset
dg_script '{"responses":[{"content":[{"type":"text","text":"Chase the overdue deliveries first, then place the open orders."}]}]}'
req POST /api/agents/digests/preview "$ADMIN" '{}'
expect_status 200 "preview with the stand-in"
expect_jq '.source == "claude" and .summary == "Chase the overdue deliveries first, then place the open orders."' "Claude's summary"
DG_RQ=$(dg_reqs)
printf '%s' "$DG_RQ" | jq -e '.requests | length == 1' >/dev/null || fail "expected one request: ${DG_RQ:0:300}"
printf '%s' "$DG_RQ" | jq -e '.requests[0].body as $b | $b.model == "claude-sonnet-5-5" and $b.output_config.effort == "low" and $b.max_tokens == 1500 and $b.tools == null and ($b.stream == null or $b.stream == false) and .requests[0].headers.apiKeyMatches == true' >/dev/null \
  || fail "request shape: ${DG_RQ:0:600}"
printf '%s' "$DG_RQ" | jq -e '.requests[0].body.messages[0].content[0].text | test("Digest Supplies")' >/dev/null || fail "the supplier names weren't sent"
printf '%s' "$DG_RQ" | grep -q "$DG_DESC" && fail "an order line description was sent to Claude"
printf '%s' "$DG_RQ" | grep -q "$DG_NOTE" && fail "an order line note was sent to Claude"
printf '%s' "$DG_RQ" | grep -q "CI Dg Ordering" && fail "a person's name was sent to Claude"
# (the system prompt itself says not to mention prices, so look in the figures only)
printf '%s' "$DG_RQ" | jq -r '.requests[0].body.messages[0].content[0].text' | grep -qi "price\|cost\|cents\|amount" && fail "a price field was sent to Claude"
ok
DG_USAGE=$(dg_n "SELECT COUNT(*) AS n FROM agent_usage WHERE purpose = 'digest'")
[ "$DG_USAGE" -ge 1 ] || fail "the digest's tokens weren't metered"
ok

echo "--- 5. the guards: a number not in the figures, an error, a refusal ---"
dg_reset
dg_script '{"responses":[{"content":[{"type":"text","text":"There are 987654 lines to order and 4 Feb is the deadline."}]}]}'
req POST /api/agents/digests/preview "$ADMIN" '{}'
expect_jq '.source == "figures" and (.summary | test("987654") | not)' "an invented number falls back to the figures"
dg_reset
dg_script '{"responses":[{"error":{"status":500,"type":"api_error","message":"boom"}},{"error":{"status":500,"type":"api_error","message":"boom"}}]}'
req POST /api/agents/digests/preview "$ADMIN" '{}'
expect_status 200 "an API error still answers"
expect_jq '.source == "figures"' "an API error falls back to the figures"
dg_reset
dg_script '{"responses":[{"content":[{"type":"text","text":"No."}],"stop_reason":"refusal"}]}'
req POST /api/agents/digests/preview "$ADMIN" '{}'
expect_jq '.source == "figures"' "a refusal falls back to the figures"

echo "--- 6. skip when every figure is zero; which Monday ---"
DG_EMPTY=$(docker exec "$CONTAINER" node -e "
const d = require('/app/lib/agents/digest');
const z = { toOrder: { lines: 0 }, stockToOrder: { lines: 0 }, overdue: { lines: 0 }, dueThisWeek: { lines: 0 }, noExpectedDate: { lines: 0 }, stockCount: null, countsNotSent: [], needsInstall: { jobs: 0 } };
const one = JSON.parse(JSON.stringify(z)); one.needsInstall.jobs = 1;
console.log(d.isEmpty(z) + ' ' + d.isEmpty(one));")
[ "$DG_EMPTY" = "true false" ] || fail "isEmpty: $DG_EMPTY"
# Mon 14 Jan 2030 is AEDT (UTC+11): 06:59 Sydney = Sun 19:59 UTC, 07:00 = 20:00 UTC. Sat 19 Jan. Mon 8 Apr 2030 is AEST (UTC+10).
DG_WHEN=$(docker exec "$CONTAINER" node -e "
const d = require('/app/lib/agents/digest');
console.log([d.latestMondaySeven(new Date('2030-01-13T19:59:00Z')), d.latestMondaySeven(new Date('2030-01-13T20:00:00Z')), d.latestMondaySeven(new Date('2030-01-19T12:00:00Z')), d.latestMondaySeven(new Date('2030-04-07T21:00:00Z'))].join(' '));")
[ "$DG_WHEN" = "2030-01-07 2030-01-14 2030-01-14 2030-04-08" ] || fail "latestMondaySeven: $DG_WHEN"
ok

echo "--- 7. Send now: stored, bells to order managers only, the channel post as Ordering helper ---"
dg_reset
dg_script '{"responses":[{"content":[{"type":"text","text":"Chase the overdue deliveries first."}]}]}'
DG_MONDAY=$(dg_dbjs "console.log(db.prepare(\"SELECT value FROM app_settings WHERE key = 'agents.digest_last_run'\").get().value)")
req POST /api/agents/digests/send-now "$ADMIN" '{}'
expect_status 200 "Send now"
expect_jq '.sent == true and .digest.forced == true and .digest.source == "claude" and .digest.bells >= 2 and .digest.messageId > 0' "sent"
DG_D1=$(jqr '.digest.id')
DG_M1=$(jqr '.digest.messageId')
[ "$(dg_dbjs "console.log(db.prepare(\"SELECT value FROM app_settings WHERE key = 'agents.digest_last_run'\").get().value)")" = "$DG_MONDAY" ] || fail "Send now moved the Monday marker"
[ "$(dg_n "SELECT COUNT(*) AS n FROM notifications WHERE kind = 'agent.digest' AND entity_id = '$DG_D1' AND user_id = $DG_ORD_ID")" = 1 ] || fail "the order manager got no bell"
[ "$(dg_n "SELECT COUNT(*) AS n FROM notifications WHERE kind = 'agent.digest' AND entity_id = '$DG_D1' AND user_id = $DG_WM_ID")" = 0 ] || fail "the workshop manager got a bell"
[ "$(dg_n "SELECT COUNT(*) AS n FROM notifications WHERE kind = 'agent.digest' AND entity_id = '$DG_D1' AND link = '/digest.html?id=$DG_D1'")" -ge 1 ] || fail "the bell doesn't link to the digest"
[ "$(dg_n "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'agent.digest.send_now' AND entity_id = '$DG_D1'")" = 1 ] || fail "Send now isn't audited"
ok
req GET /api/messages/channels "$DG_WM"
expect_status 200 "channels for the workshop manager"
DG_CH=$(jqr '[.rows[] | select(.slug == "ordering")][0].id')
[ -n "$DG_CH" ] && [ "$DG_CH" != null ] || fail "no Ordering channel: ${BODY:0:300}"
req GET "/api/messages/channels/$DG_CH?limit=5" "$DG_WM"
expect_status 200 "the Ordering channel"
expect_jq "[.rows[] | select(.id == $DG_M1)][0] | .author.name == \"Ordering helper\" and .author.id == null and .link == \"/digest.html?id=$DG_D1\" and .canRemove == false and (.body | test(\"Monday Ordering digest\"))" "the post shows as Ordering helper"
req GET "/api/messages/channels/$DG_CH?limit=5" "$ADMIN"
expect_jq "[.rows[] | select(.id == $DG_M1)][0] | .canRemove == true" "an admin can remove it"

echo "--- 8. reading it back ---"
req GET "/api/agents/digests/$DG_D1" "$DPM"
expect_status 200 "design_pm reads it"
expect_jq '.summary == "Chase the overdue deliveries first." and .figures.overdue.lines >= 1 and (.title | test("overdue"))' "summary and figures"
req GET /api/agents/digests "$DPM"
expect_jq ".digests[0].id == $DG_D1 and .digests[0].figures == null" "listed, without figures"
req GET "/digest.html?id=$DG_D1" "$DPM"
expect_status 200 "the digest page opens for orders.view"

echo "--- 9. the timer: once a week, never twice, even after a reset of the marker ---"
dg_reset
dg_script '{"responses":[{"content":[{"type":"text","text":"Chase the overdue deliveries first."}]}]}'
DG_N1=$(dg_n "SELECT COUNT(*) AS n FROM agent_digests WHERE forced = 0")
DG_R=$(dg_run "2030-01-14T00:30:00Z")   # Mon 14 Jan 2030, 11:30 Sydney
printf '%s' "$DG_R" | jq -e '.ran == true and .sent == true and .monday == "2030-01-14" and .source == "claude"' >/dev/null || fail "the Monday run: $DG_R"
DG_R=$(dg_run "2030-01-15T00:30:00Z")   # Tuesday: same week
printf '%s' "$DG_R" | jq -e '.ran == false' >/dev/null || fail "ran again on Tuesday: $DG_R"
dg_dbjs "db.prepare(\"UPDATE app_settings SET value = '2030-01-07' WHERE key = 'agents.digest_last_run'\").run();"
DG_R=$(dg_run "2030-01-14T01:00:00Z")
printf '%s' "$DG_R" | jq -e '.ran == true and .sent == false and .reason == "already"' >/dev/null || fail "a second send for the same week: $DG_R"
[ "$(dg_n "SELECT COUNT(*) AS n FROM agent_digests WHERE forced = 0")" = "$((DG_N1 + 1))" ] || fail "expected exactly one timer digest for the week"
ok

echo "--- 10. clean up ---"
req PUT /api/agents/settings "$ADMIN" '{"enabled":false}'
expect_status 200 "helpers off again"
dg_fake POST /_control/exit >/dev/null 2>&1 || true
docker exec "$CONTAINER" rm -f /data/config/anthropic-base-url
req DELETE /api/agents/key "$ADMIN"
expect_status 200 "key removed"
dg_dbjs "db.prepare(\"UPDATE app_settings SET value = '2000-01-03' WHERE key = 'agents.digest_last_run'\").run();"
ok
