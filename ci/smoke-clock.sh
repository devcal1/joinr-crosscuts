# Workshop clock smoke (0.2.62, migrations 091 and 092, docs/plans/clock-plan.md): the clock role and
# what its login may open, PINs on People (set, lockout, unlock), the tablet API (clock in, Undo, clock
# out with lunch, the forgotten clock-out), the pay run (Clock and Check days, finalise refused until
# Looks right, the summary), Settings and the Not clocked out alert (Off), and the audit rows (private to
# accounts.view). Exact times, rounding and the OT maths are checked by ci/clock-check.js inside the image,
# where the clock's time can be given. Sourced by ci/smoke.sh last, so it shares that script's helpers
# (step, req, expect_status, expect_jq, expect_eq, jqr, fail, ok, create_user, login, own_password,
# board_worker, pay_person) and the cookie jars ($ADMIN $SCHED $ACCT $DPM $SHOW $WSHOP), $WORK and
# $CONTAINER. No shebang and no `set`: the caller owns both. Made-up names only; it does not assume a
# pristine database.

# ============================================================================
step "clock. the workshop clock: role, PINs, tablet, pay run"
# ============================================================================

CK_TAG="$(date +%s)"
# A pay fortnight far ahead on the grid (the anchor 2026-10-05 plus 310 fortnights), so no other suite's run.
CK_RUN_START=$(date -u -d "2026-10-05 + 4340 days" +%F)
CK_TUE=$(date -u -d "$CK_RUN_START + 1 day" +%F)

# ck_sql SQL [args...]: runs one statement on the database (as the suites' other direct writes do).
ck_sql() {
  docker exec "$CONTAINER" node -e '
const D = require("better-sqlite3");
const d = new D("/data/db/photos.db");
d.pragma("busy_timeout = 5000");
const [sql, ...args] = process.argv.slice(1);
const info = d.prepare(sql).run(...args.map((a) => (/^-?\d+$/.test(a) ? Number(a) : a)));
console.log(String(info.changes));
d.close();' "$@" | tr -d '\r'
}

echo "--- the inside check: rounding, PINs, punches, the pay run, the alert ---"
docker cp "$(dirname "$0")/clock-check.js" "$CONTAINER":/tmp/clock-check.js
CK_CHECK=$(docker exec "$CONTAINER" node /tmp/clock-check.js 2>&1 | tr -d '\r') || fail "clock-check.js failed: ${CK_CHECK: -600}"
case $CK_CHECK in *"clock-check: ok"*) ok ;; *) fail "clock-check.js did not report ok: ${CK_CHECK: -600}" ;; esac
echo "$CK_CHECK" | tail -n 1

echo "--- the clock role and its login ---"
CK_PW="Clock-Passw0rd-$CK_TAG"
create_user "clock$CK_TAG" "CI Workshop clock" "Tmp-$CK_PW" clock
CK_UID=$CREATED_ID
CLK="$WORK/jar-clock"
new_jar "$CLK"
login "$CLK" "clock$CK_TAG" "Tmp-$CK_PW" true
expect_status 200 "the clock login signs in (remembered)"
own_password "$CLK" "Tmp-$CK_PW" "$CK_PW"
req GET /api/auth/me "$CLK"
expect_jq '.user.roles == ["clock"] and .user.perms == ["clock.use"]' "the clock login holds only clock.use (migration 092 allows the role)"

req GET / "$CLK"
expect_status 302 "the clock login's home"
case $(hdr location) in /clock.html) ok ;; *) fail "the clock login's home goes to '$(hdr location)', not /clock.html" ;; esac
req GET /index.html "$CLK"
case $(hdr location) in /clock.html) ok ;; *) fail "/index.html for the clock login goes to '$(hdr location)'" ;; esac
req GET /clock.html "$CLK"
expect_status 200 "the clock login opens the clock page"
for p in /schedule.html /payruns.html /tasks.html /employees.html /settings.html /search.html; do
  req GET "$p" "$CLK"
  expect_status 403 "the clock login can't open $p"
done
req GET /api/notifications/unread-places "$CLK"
expect_status 403 "a route open to any login is closed to the clock login"
req GET /api/workers "$CLK"
expect_status 403 "the clock login can't read the board"
req GET /photos/nothing.jpg "$CLK"
expect_status 403 "the clock login sees no photos"
for j in "$SCHED" "$DPM" "$SHOW" "$WSHOP" "$ACCT"; do
  req GET /clock.html "$j"
  expect_status 403 "a login without clock.use can't open the clock page"
  req GET /api/clock/people "$j"
  expect_status 403 "a login without clock.use can't list the tablet's people"
done
req GET /api/clock/people
expect_status 401 "logged out"

echo "--- PINs on People ---"
board_worker "Clockwork$CK_TAG"
expect_status 201 "a board worker for the clock"
CK_A=$BW_PERSON
pay_person "Clockpay$CK_TAG"
expect_status 201 "a pay-only person for the clock"
CK_B=$(jqr '.id')
req GET "/api/clock/pins/$CK_A" "$ACCT"
expect_status 200 "accounts reads the Clock section"
expect_jq '.set == false and .onTablets == true and .locked == false' "no PIN yet; shows on the tablets"
req GET "/api/clock/pins/$CK_A" "$SCHED"
expect_status 403 "without accounts.view, no Clock section"
req POST "/api/clock/pins/$CK_A" "$DPM" '{}'
expect_status 403 "without invoices.edit, no PIN"
req POST "/api/clock/pins/$CK_A" "$ACCT" '{}'
expect_status 200 "accounts (invoices.edit) sets a PIN"
expect_jq '(.pin | test("^[0-9]{4}$")) and .set == true and (.setAt | length) > 0' "a 4-digit PIN, shown once, with its date"
CK_PIN_A=$(jqr '.pin')
req GET "/api/clock/pins/$CK_A" "$ACCT"
expect_jq 'has("pin") | not' "the PIN is never shown again"
req POST "/api/clock/pins/$CK_B" "$ACCT" '{}'
expect_status 200 "a PIN for the pay-only person"
CK_PIN_B=$(jqr '.pin')
CK_WRONG=$([ "$CK_PIN_A" = "0000" ] && echo 1111 || echo 0000)

echo "--- the tablet ---"
req GET /api/clock/people "$CLK"
expect_status 200 "the clock login lists the people"
expect_jq "(.people | map(select(.id == \"$CK_A\")) | length) == 1 and (.people | map(select(.id == \"$CK_B\")) | length) == 1" "both show on the tablet"
expect_jq '(.roundMin == 15) and (.lunchChoices == [0, 30, 45, 60]) and (.appVersion | length) > 0' "the rules and the version for the update reload"
expect_jq '[.people[].name] as $n | $n == ($n | sort_by(ascii_downcase))' "names in first-name order"
expect_eq "$(hdr cache-control)" "no-store" "the tablet's answers are never cached"
for i in 4 3 2 1; do
  req POST /api/clock/pin "$CLK" "{\"personId\":\"$CK_A\",\"pin\":\"$CK_WRONG\"}"
  expect_status 400 "wrong PIN"
  expect_jq ".triesLeft == $i" "$i tries left"
done
req POST /api/clock/pin "$CLK" "{\"personId\":\"$CK_A\",\"pin\":\"$CK_WRONG\"}"
expect_status 423 "the fifth wrong PIN locks the name"
req POST /api/clock/pin "$CLK" "{\"personId\":\"$CK_A\",\"pin\":\"$CK_PIN_A\"}"
expect_status 423 "the right PIN is refused while locked"
req GET "/api/clock/pins/$CK_A" "$ACCT"
expect_jq '.locked == true' "People shows the lock"
req POST "/api/clock/pins/$CK_A/unlock" "$SCHED" '{}'
expect_status 403 "only invoices.edit unlocks"
req POST "/api/clock/pins/$CK_A/unlock" "$ACCT" '{}'
expect_status 200 "accounts unlocks"
expect_jq '.locked == false' "unlocked"
req POST /api/clock/pin "$CLK" '{"personId":"999999","pin":"1234"}'
expect_status 400 "someone not on the tablet is just a wrong PIN"
expect_jq '.error == "Wrong PIN" and .triesLeft == null' "and says nothing more"

req POST /api/clock/pin "$CLK" "{\"personId\":\"$CK_A\",\"pin\":\"$CK_PIN_A\"}"
expect_status 200 "the right PIN"
expect_jq '.mode == "in" and (.token | length) > 20 and ((.inMin / 15 | floor) * 15) == .inMin' "not in: the tablet will clock in"
CK_TOK=$(jqr '.token')
req POST /api/clock/in "$CLK" "{\"token\":\"$CK_TOK\"}"
expect_status 200 "clock in"
expect_jq '.mode == "clocked_in" and ((.inMin / 15 | floor) * 15) == .inMin and (.inMin - .pressedMin) <= 8 and (.inMin - .pressedMin) >= -8 and .undoSeconds == 30' "counted to the nearest 15 minutes, the press kept"
CK_UNDO=$(jqr '.undoToken')
req POST /api/clock/in "$CLK" "{\"token\":\"$CK_TOK\"}"
expect_status 409 "a PIN check is good for one action"
req GET /api/clock/people "$CLK"
expect_jq ".people[] | select(.id == \"$CK_A\") | .status == \"in\" and (.text | startswith(\"In since \"))" "the tile says In since"
req POST /api/clock/undo "$CLK" "{\"token\":\"$CK_UNDO\"}"
expect_status 200 "Undo within 30 seconds"
req GET /api/clock/people "$CLK"
expect_jq ".people[] | select(.id == \"$CK_A\") | .status != \"in\"" "the clock-in is taken back"

req POST /api/clock/pin "$CLK" "{\"personId\":\"$CK_A\",\"pin\":\"$CK_PIN_A\"}"
req POST /api/clock/in "$CLK" "{\"token\":\"$(jqr '.token')\"}"
expect_status 200 "clock in again"
req POST /api/clock/pin "$CLK" "{\"personId\":\"$CK_A\",\"pin\":\"$CK_PIN_A\"}"
expect_status 200 "PIN to clock out"
expect_jq '.mode == "out" and .canUndo == true' "in: the tablet will clock out (and can still undo the clock-in)"
CK_TOK=$(jqr '.token')
req POST /api/clock/out "$CLK" "{\"token\":\"$CK_TOK\",\"lunchMin\":20}"
expect_status 400 "lunch is None, 30, 45 or 1 hour"
req POST /api/clock/out "$CLK" "{\"token\":\"$CK_TOK\",\"lunchMin\":30}"
expect_status 200 "clock out with 30 min lunch"
expect_jq '.mode == "clocked_out" and .lunchMin == 30 and ((.outMin / 15 | floor) * 15) == .outMin and .workedMin == ([0, .outMin - .inMin - 30] | max)' "hours less lunch"
req POST /api/clock/pin "$CLK" "{\"personId\":\"$CK_A\",\"pin\":\"$CK_PIN_A\"}"
expect_jq '.mode == "done"' "clocked in and out today already"

echo "--- a forgotten clock-out ---"
req POST /api/clock/pin "$CLK" "{\"personId\":\"$CK_B\",\"pin\":\"$CK_PIN_B\"}"
req POST /api/clock/in "$CLK" "{\"token\":\"$(jqr '.token')\"}"
expect_status 200 "the pay-only person clocks in"
CK_PUNCH_B=$(jqr '.inAt')
# Moved to the day before, still open: they forgot to clock out.
expect_eq "$(ck_sql "UPDATE clock_punches SET date = date(date, '-1 day'), in_min = 420 WHERE person_id = ? AND in_at = ?" "$CK_B" "$CK_PUNCH_B")" "1" "the punch moved to the day before"
req GET /api/clock/people "$CLK"
expect_jq ".people[] | select(.id == \"$CK_B\") | .status == \"forgot\" and (.text | endswith(\"not clocked out\"))" "the tile says not clocked out"
req POST /api/clock/pin "$CLK" "{\"personId\":\"$CK_B\",\"pin\":\"$CK_PIN_B\"}"
expect_jq '.mode == "forgot" and .forgot.inMin == 420' "the tablet asks when they finished"
req POST /api/clock/in "$CLK" "{\"token\":\"$(jqr '.token')\"}"
expect_status 409 "no clock-in until it is answered"
req POST /api/clock/pin "$CLK" "{\"personId\":\"$CK_B\",\"pin\":\"$CK_PIN_B\"}"
req POST /api/clock/forgot "$CLK" "{\"token\":\"$(jqr '.token')\",\"finishMin\":930,\"lunchMin\":30}"
expect_status 200 "finish 15:30 and 30 min given, and clocked in"
expect_jq '.mode == "clocked_in"' "clocked in for today"

echo "--- the pay run: Clock and Check, finalise refused until Looks right ---"
# Two days for the pay-only person in a fortnight of their own: Monday open, Tuesday 7:00 to 15:30.
ck_sql "INSERT INTO clock_punches (person_id, date, in_at, in_min, in_by) VALUES (?, ?, '2026-01-01T00:00:00.000Z', 420, ?)" "$CK_B" "$CK_RUN_START" "$CK_UID" >/dev/null
ck_sql "INSERT INTO clock_punches (person_id, date, in_at, in_min, out_at, out_min, lunch_min, in_by, out_by) VALUES (?, ?, '2026-01-01T00:00:00.000Z', 420, '2026-01-01T08:30:00.000Z', 930, 30, ?, ?)" "$CK_B" "$CK_TUE" "$CK_UID" "$CK_UID" >/dev/null
req POST /api/payruns "$ACCT" "{\"startDate\":\"$CK_RUN_START\"}"
expect_status 201 "a pay run for that fortnight"
CK_RUN=$(jqr '.id')
CK_TS=$(jqr ".timesheets[] | select(.person.id == $CK_B) | .id")
[ -n "$CK_TS" ] || fail "the pay-only person has no sheet in the new run"
expect_jq ".timesheets[] | select(.id == $CK_TS) | .clockCheckCount == 1 and .totals.workedMin == 480" "their sheet: one Check day, 8 hours from the clock"
expect_jq "[.clockChecks[] | select(.timesheetId == $CK_TS)] | length == 1" "the run lists the Check day"
ck_sql "INSERT INTO clock_punches (person_id, date, in_at, in_min, out_at, out_min, lunch_min, in_by, out_by) VALUES (?, date(?, '+5 days'), '2026-01-01T00:00:00.000Z', 420, '2026-01-01T08:30:00.000Z', 720, 0, ?, ?)" "$CK_B" "$CK_RUN_START" "$CK_UID" "$CK_UID" >/dev/null
req GET "/api/payruns/$CK_RUN" "$ACCT"
expect_jq "[.waitingPunches[] | select(.person.id == $CK_B)] | length == 1 and .[0].hasSheet == true and (.[0].dates | length) == 1" "a Saturday on the clock is listed as not on their sheet"
req GET "/api/payruns/$CK_RUN/timesheets/$CK_TS" "$ACCT"
expect_status 200 "the sheet"
expect_jq ".clock[\"$CK_TUE\"].source == \"clock\" and ([.days[] | select(.date == \"$CK_TUE\")][0] | .startMin == 420 and .finishMin == 930 and .lunchMin == 30)" "Tuesday fills 7:00 to 15:30 from the clock"
expect_jq ".clock[\"$CK_RUN_START\"].source == \"check\" and .clock[\"$CK_RUN_START\"].punch.problem == \"open\" and ([.days[] | select(.date == \"$CK_RUN_START\")][0].startMin == null)" "Monday (not clocked out) says Check and stays blank"
CK_MON_PUNCH=$(jqr ".clock[\"$CK_RUN_START\"].punch.id")
# A page opened before Tuesday's clock-out sends that day blank with clockSeen false: the clock's hours stay.
req PUT "/api/payruns/$CK_RUN/timesheets/$CK_TS" "$ACCT" "{\"updatedAt\":$(jqr '.updatedAt | @json'),\"notes\":\"CI clock\",\"days\":[{\"date\":\"$CK_TUE\",\"job\":\"\",\"clockSeen\":false}]}"
expect_status 200 "save the sheet as a page opened earlier would"
expect_jq ".notes == \"CI clock\" and .clock[\"$CK_TUE\"].source == \"clock\" and .totals.workedMin == 480" "Tuesday keeps the clock's hours"
req POST "/api/payruns/$CK_RUN/finalise" "$ACCT" '{}'
expect_status 409 "finalise is refused while a day says Check"
expect_jq '(.error | test("Check")) and (.clockChecks | length) >= 1' "with a clear message"
req POST "/api/clock/punches/$CK_MON_PUNCH/check" "$SCHED" '{}'
expect_status 403 "only invoices.edit presses Looks right"
req POST "/api/clock/punches/$CK_MON_PUNCH/check" "$ACCT" '{}'
expect_status 200 "Looks right"
expect_jq '.check == false and (.checkedAt | length) > 0' "the day no longer says Check"
req GET "/api/payruns/$CK_RUN/summary" "$ACCT"
expect_jq ".rows[] | select(.timesheetId == $CK_TS) | .normalMin == 480" "the summary has the clock day"
req POST "/api/payruns/$CK_RUN/finalise" "$ACCT" '{}'
expect_status 200 "then it finalises"
req GET "/api/payruns/$CK_RUN/summary" "$ACCT"
expect_jq ".frozen == true and (.rows[] | select(.timesheetId == $CK_TS) | .normalMin == 480)" "and the frozen summary keeps it"

echo "--- Settings and the Not clocked out alert ---"
req GET /api/clock/settings "$ADMIN"
expect_status 200 "Settings > Workshop clock"
expect_jq ".roundMin == 15 and .lunchChoices == [0, 30, 45, 60] and ([.logins[] | select(.username == \"clock$CK_TAG\")] | length) == 1 and .missedAlertOn == false" "rounding, lunch choices, the tablet login, the alert Off"
req GET /api/clock/settings "$ACCT"
expect_status 403 "Settings is users.admin"
req GET /api/settings/messages "$ADMIN"
expect_jq '.messages[] | select(.id == "clock_missed") | .on == false and .name == "Not clocked out"' "Not clocked out is listed under Automatic messages, Off"

echo "--- the audit rows ---"
req GET "/api/audit?entityType=clock_punch&limit=50" "$ADMIN"
expect_status 200 "the admin reads the clock rows"
expect_jq '[.rows[].action] | (index("clock.in") != null) and (index("clock.out") != null) and (index("clock.undo") != null) and (index("clock.forgot_fill") != null) and (index("clock.check") != null)' "clock in, out, undo, the forgotten day and Looks right are audited"
req GET "/api/audit?entityType=pay_person&limit=50" "$ADMIN"
expect_jq '[.rows[].action] | (index("clock.pin_set") != null) and (index("clock.pin_locked") != null) and (index("clock.pin_unlock") != null)' "PIN set, lock and unlock are audited"
case $BODY in *"\"$CK_PIN_A\""*) fail "a PIN is in an audit row" ;; *) ok ;; esac
create_user "ckaud$CK_TAG" "CI Clock Audit" "Tmp-Ckaud-Passw0rd-1" showroom
CK_AUD_ID=$CREATED_ID
CK_AUDJ="$WORK/jar-ckaud"
new_jar "$CK_AUDJ"
login "$CK_AUDJ" "ckaud$CK_TAG" "Tmp-Ckaud-Passw0rd-1"
expect_status 200 "login ckaud"
own_password "$CK_AUDJ" "Tmp-Ckaud-Passw0rd-1" "Ckaud-Passw0rd-1"
req PUT "/api/users/$CK_AUD_ID/overrides/audit.view" "$ADMIN" '{"effect":"grant"}'
expect_status 200 "grant audit.view to a login without accounts.view"
req GET "/api/audit?entityType=clock_punch&limit=50" "$CK_AUDJ"
expect_status 200 "that login reads the audit log"
expect_jq '.total == 0' "but no clock rows"
