# Phone access smoke (0.2.69, docs/plans/phone-access-plan.md section 3C): requests through the Cloudflare Tunnel.
# The gate (no settings, no token, bad tokens, spoofed headers), what each role gets, the home page, cookies, the
# audit log, separate lockouts, and that the workshop network is as it was. A stand-in for Cloudflare Access
# (ci/fake-access.js) runs inside the container on 127.0.0.1:4983; start_container points the app at it.
# Sourced by ci/smoke.sh, so it shares that script's helpers and cookie jars. No shebang and no `set`.

# ============================================================================
step "phone access: the tunnel gate, role lists, home pages, cookies, audit"
# ============================================================================

PH_AUD=$(printf 'a%.0s' $(seq 1 64))
PH_ISS="https://smoke.cloudflareaccess.com"
PH_HOST="crosscuts.example.com.au"
PH_IP="203.0.113.40"

docker cp "$(dirname "$0")/fake-access.js" "$CONTAINER":/tmp/fake-access.js
docker exec -d "$CONTAINER" node /tmp/fake-access.js 4983
ph_mint() { # extra query: a token from the stand-in
  docker exec "$CONTAINER" node -e 'fetch("http://127.0.0.1:4983/mint?" + process.argv[1]).then((r) => r.text()).then((t) => process.stdout.write(t))' "$1"
}
for ph_i in $(seq 1 20); do PH_TOK=$(ph_mint "iss=$PH_ISS&aud=$PH_AUD" 2>/dev/null) && [ -n "$PH_TOK" ] && break; sleep 0.5; done
[ -n "$PH_TOK" ] || fail "the stand-in Access did not start"

# ph_raw METHOD PATH JAR [curl args]: a request with just the headers given. Sets STATUS and BODY.
ph_raw() {
  local method=$1 path=$2 jar=$3; shift 3
  LAST_REQ="$method $path (away)"
  local a=(-s -o "$BODY_FILE" -D "$WORK/ph-headers" -w '%{http_code}' -X "$method")
  [ -n "$jar" ] && a+=(-b "$jar")
  STATUS=$(curl "${a[@]}" "$@" "$BASE$path")
  BODY=$(cat "$BODY_FILE")
}
# away METHOD PATH JAR [json]: as the tunnel sends it, with a good token.
away() {
  local method=$1 path=$2 jar=$3 json=${4:-}
  local a=(-H "Cf-Access-Jwt-Assertion: $PH_TOK" -H "Cf-Connecting-IP: $PH_IP" -H "Cf-Ray: smoke")
  [ -n "$json" ] && a+=(-H "Content-Type: application/json" -d "$json")
  ph_raw "$method" "$path" "$jar" "${a[@]}"
}
ph_loc() { tr -d '\r' < "$WORK/ph-headers" | sed -n 's/^[Ll]ocation: //p'; }

echo "--- no settings: nothing gets in from outside ---"
req GET /api/remote/settings "$ADMIN"
expect_status 200 "the settings"
expect_jq '.on == false and .hostname == null' "off to begin with"
away GET /login.html ""
expect_status 403 "a good token, but no settings"
away GET /healthz ""
expect_status 403 "nor the health check"
req GET /healthz ""
expect_status 200 "the workshop network is unaffected"

echo "--- the settings ---"
req PUT /api/remote/settings "$SCHED" '{}'
expect_status 403 "scheduling can't change them"
req PUT /api/remote/settings "$ADMIN" "{\"hostname\":\"$PH_HOST\",\"teamDomain\":\"\",\"aud\":\"\"}"
expect_status 400 "all three or none"
req PUT /api/remote/settings "$ADMIN" "{\"hostname\":\"umbrel.local\",\"teamDomain\":\"smoke\",\"aud\":\"$PH_AUD\"}"
expect_status 400 "a local name is not a public address"
req PUT /api/remote/settings "$ADMIN" "{\"hostname\":\"$PH_HOST\",\"teamDomain\":\"evil.example.com\",\"aud\":\"$PH_AUD\"}"
expect_status 400 "the team domain is Cloudflare's"
req PUT /api/remote/settings "$ADMIN" "{\"hostname\":\"$PH_HOST\",\"teamDomain\":\"smoke\",\"aud\":\"$PH_AUD\"}"
expect_status 200 "the owner saves them"
expect_jq '.on == true and .teamDomain == "smoke.cloudflareaccess.com" and .keysOk == true' "on, and the keys answer"

echo "--- the token ---"
away GET /login.html ""
expect_status 200 "a good token"
case $BODY in *'rel="manifest"'*'apple-touch-icon'*) ok ;; *) fail "the login page away lacks the home-screen links" ;; esac
ph_raw GET /login.html "" -H "Cf-Ray: smoke"
expect_status 403 "a Cloudflare header and no token"
ph_raw GET /tokens.css "" -H "Cf-Ray: smoke"
expect_status 403 "assets need the token too"
ph_raw GET /login.html "" -H "Host: $PH_HOST"
expect_status 403 "the public name and no token"
ph_raw GET /login.html "" -H "X-Forwarded-Host: $PH_HOST"
expect_status 403 "the public name in X-Forwarded-Host and no token"
ph_raw GET /api/auth/status "" -H "Cf-Connecting-IP: 192.168.1.10"
expect_status 403 "a spoofed address and no token"
ph_raw GET /login.html "" -H "Cf-Access-Jwt-Assertion: $PH_TOK"
expect_status 403 "a good token without an address"
ph_bad() { # what, mint query
  ph_raw GET /login.html "" -H "Cf-Access-Jwt-Assertion: $(ph_mint "$2")" -H "Cf-Connecting-IP: $PH_IP"
  expect_status 403 "$1"
}
ph_bad "an expired token" "iss=$PH_ISS&aud=$PH_AUD&exp=-600"
ph_bad "not valid yet" "iss=$PH_ISS&aud=$PH_AUD&nbf=600"
ph_bad "another application's token" "iss=$PH_ISS&aud=bbbb"
ph_bad "another team's token" "iss=https://other.cloudflareaccess.com&aud=$PH_AUD"
ph_bad "signed with another key" "iss=$PH_ISS&aud=$PH_AUD&key=other"
ph_bad "an unknown key" "iss=$PH_ISS&aud=$PH_AUD&kid=k9"
ph_bad "alg none" "iss=$PH_ISS&aud=$PH_AUD&alg=none"
ph_bad "HS256 with the public key" "iss=$PH_ISS&aud=$PH_AUD&alg=HS256"
ph_bad "a service token (no email)" "iss=$PH_ISS&aud=$PH_AUD&email="

echo "--- fresh logins, one per role ---"
# create_user's jars are signed in on the workshop network; the session is the same one away.
PH_N="ph$(date +%s)"
ph_user() { # roles-json jar
  req POST /api/users "$ADMIN" "{\"username\":\"$PH_N-$2@example.com\",\"displayName\":\"$2\",\"password\":\"Tmp-Phone-Passw0rd-1\",\"roles\":$1}"
  expect_status 201 "a login: $2"
  STATUS=$(curl -s -o "$BODY_FILE" -w '%{http_code}' -c "$WORK/$PH_N-$2" -H "Origin: $REQ_ORIGIN" -H "Content-Type: application/json" \
    -d "{\"username\":\"$PH_N-$2@example.com\",\"password\":\"Tmp-Phone-Passw0rd-1\"}" "$BASE/api/auth/login")
  BODY=$(cat "$BODY_FILE")
  expect_status 200 "$2 signs in"
  req POST /api/auth/password "$WORK/$PH_N-$2" '{"currentPassword":"Tmp-Phone-Passw0rd-1","newPassword":"Own-Phone-Passw0rd-1"}'
  [ "$STATUS" = 200 ] || [ "$STATUS" = 204 ] || fail "$2 chooses a password: $STATUS"
}
ph_user '["design_pm"]' pm
ph_user '["scheduling"]' sched
ph_user '["workshop_manager"]' wman
ph_user '["workshop"]' shop
ph_user '["accounts"]' acct
ph_user '["ordering"]' order
ph_user '["admin"]' admin2
ph_user '["workshop","design_pm"]' two
PHJ() { printf '%s' "$WORK/$PH_N-$1"; }

echo "--- each role's tabs, home page and pages ---"
ph_role() { # who, tabs (labels), home, allowed pages, refused pages
  away GET /api/auth/me "$(PHJ "$1")"
  expect_status 200 "$1 /me"
  expect_jq "[.remote.tabs[].label] == $2 and .remote.full == false" "$1: the tabs, in order"
  away GET / "$(PHJ "$1")"
  if [ -n "$3" ]; then
    expect_status 302 "$1: the home page"
    expect_eq "$(ph_loc)" "$3" "$1: opens on"
  else
    expect_status 403 "$1: nothing to open"
  fi
  local p
  for p in $4; do away GET "$p" "$(PHJ "$1")"; expect_status 200 "$1 away: $p"; done
  for p in $5; do
    away GET "$p" "$(PHJ "$1")"
    expect_status 403 "$1 away: $p"
    case $BODY in *"Not available away from the workshop"*) ok ;; *) fail "$1 $p: not the away page" ;; esac
  done
}
ph_role pm '["Planner","Jobs","Board","Photos"]' /planner.html "/planner.html /jobview.html /schedule.html /search.html" "/shift.html /orders.html /tasks.html /messages.html /workers.html /settings.html /pipeline.html /setup.html"
ph_role sched '["Board","Planner","Photos","End of shift"]' /schedule.html "/schedule.html /planner.html /search.html /shift.html" "/jobview.html /jobs.html /orders.html /tasks.html /workers.html"
ph_role wman '["Board","Planner","Photos","End of shift"]' /schedule.html "/schedule.html /planner.html /search.html /shift.html" "/jobview.html /orders.html /tasks.html"
ph_role shop '["Board","End of shift","Photos"]' /schedule.html "/schedule.html /shift.html /search.html /planleave.html" "/planner.html /jobview.html /orders.html"
ph_role order '[]' "" "" "/schedule.html /orders.html /planner.html /search.html /planleave.html"
ph_role admin2 '[]' "" "" "/schedule.html /users.html /settings.html"
ph_role two '["Planner","Jobs","Board","Photos","End of shift"]' /planner.html "/planner.html /shift.html /jobview.html" "/orders.html"

echo "--- the API follows the lists ---"
away GET "/api/job-records?archived=0" "$(PHJ pm)"; expect_status 200 "a project manager's jobs"
away GET "/api/schedule?week=$D_WEEK" "$(PHJ shop)"; expect_status 200 "the workshop's board"
away GET /api/shift/today "$(PHJ sched)"; expect_status 200 "scheduling's End of shift"
away GET /api/photos "$(PHJ wman)"; expect_status 200 "the workshop manager's photos"
for ph_c in "pm /api/notifications" "pm /api/tasks" "pm /api/orders" "pm /api/shift/today" "sched /api/job-records" "shop /api/planner/events" \
  "shop /api/orders" "sched /api/tasks" "order /api/schedule" "admin2 /api/users" "admin2 /api/audit" "admin2 /api/remote/settings"; do
  away GET "${ph_c#* }" "$(PHJ "${ph_c%% *}")"; expect_status 403 "away: $ph_c"
done
# The phone board (Todd, 2027-01-01): Scheduling adds jobs and staff; everyone else only looks.
for ph_w in pm wman shop; do
  away POST /api/rows "$(PHJ $ph_w)" "{\"weekStart\":\"$D_WEEK\",\"panel\":\"manufacturing\",\"jobId\":$D_JOB}"
  expect_status 403 "the board is view only away: $ph_w"
done
away GET "/api/job-records/search?q=a&kind=jobs" "$(PHJ sched)"; expect_status 200 "Scheduling finds a job away"
away POST /api/rows "$(PHJ sched)" '{"weekStart":"2035-06-04","panel":"manufacturing","jobName":"No such job in Crosscuts"}'
expect_status 400 "the board never makes a job"
away POST /api/rows "$(PHJ sched)" "{\"weekStart\":\"2035-06-04\",\"panel\":\"manufacturing\",\"jobId\":$D_JOB}"
expect_status 201 "Scheduling adds a job away"; PH_ROW=$(jqr '.rowId')
away GET /api/workers "$(PHJ sched)"; PH_WORKER=$(jqr '[.[] | select(.archived | not)][0].id')
away POST "/api/rows/$PH_ROW/assignments" "$(PHJ sched)" "{\"day\":\"tue\",\"workerId\":$PH_WORKER}"
expect_status 201 "and staff"; PH_AS=$(jqr '.assignmentId')
away DELETE "/api/assignments/$PH_AS" "$(PHJ wman)"; expect_status 403 "the workshop manager can't"
away PATCH "/api/rows/$PH_ROW/move" "$(PHJ sched)" '{"week":"next"}'; expect_status 403 "moving jobs stays at the workshop"
away DELETE "/api/assignments/$PH_AS" "$(PHJ sched)"; expect_status 204 "staff off again"
away DELETE "/api/rows/$PH_ROW" "$(PHJ sched)"; expect_status 204 "and the job"
away GET /api/leave-requests/mine "$(PHJ shop)"; expect_status 200 "the workshop's Plan leave"
away GET /api/leave-requests "$(PHJ sched)"; expect_status 403 "the waiting list isn't on the phone"
away POST /api/job-records "$(PHJ pm)" '{"name":"no"}'
expect_status 403 "no new jobs away"
away GET /photos/nothing.jpg "$(PHJ order)"; expect_status 403 "no photo files for a login with no pages"
away POST /api/auth/setup "" '{"username":"x@example.com"}'
[ "$STATUS" = 401 ] || [ "$STATUS" = 403 ] || fail "set-up answered $STATUS away"
ok
away GET "/job.html?id=$D_JOB" "$(PHJ pm)"
expect_status 302 "the full job page"
expect_eq "$(ph_loc)" "/jobview.html?id=$D_JOB" "opens the short view"
away GET /search.html "$(PHJ pm)"
case $BODY in *'id="cc-shell"'*photosaway.js*) ok ;; *) fail "photo search away has no menu bar" ;; esac

echo "--- the owner and Accounts keep the whole app ---"
away GET /api/auth/me "$ADMIN"; expect_jq '.remote.full == true' "the owner"
for ph_p in / /employees.html /orders.html /settings.html; do away GET "$ph_p" "$ADMIN"; expect_status 200 "the owner away: $ph_p"; done
away GET /api/audit "$ADMIN"; expect_status 200 "the owner's audit log"
away GET /invoices.html "$(PHJ acct)"; expect_status 200 "Accounts away: invoices"
away GET / "$(PHJ acct)"; expect_status 200 "Accounts away: the dashboard"
away GET /audit.html "$(PHJ acct)"; expect_status 403 "but not what the role doesn't allow"
# The phone app opens on the Planner; Dashboard in the menu still works, and a computer gets the dashboard.
PH_UA="Mozilla/5.0 (Linux; Android 16; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Mobile Safari/537.36"
ph_home() { # jar, expected status, what, curl args
  local jar=$1 want=$2 what=$3; shift 3
  ph_raw GET / "$jar" -H "Cf-Access-Jwt-Assertion: $PH_TOK" -H "Cf-Connecting-IP: $PH_IP" "$@"
  expect_status "$want" "$what"
  [ "$want" = 200 ] || expect_eq "$(ph_loc)" /planner.html "$what: the Planner"
}
ph_home "$ADMIN" 302 "the owner opens the phone app" -A "$PH_UA" -H "Sec-Fetch-Site: none"
ph_home "$(PHJ acct)" 302 "Accounts opens the phone app" -A "$PH_UA" -H "Sec-Fetch-Site: none"
ph_home "$ADMIN" 302 "after Cloudflare's sign-in" -A "$PH_UA" -H "Sec-Fetch-Site: cross-site"
ph_home "$ADMIN" 302 "after the login page" -A "$PH_UA" -H "Sec-Fetch-Site: same-origin" -H "Referer: https://$PH_HOST/login.html?next=/"
ph_home "$ADMIN" 200 "Dashboard in the menu" -A "$PH_UA" -H "Sec-Fetch-Site: same-origin" -H "Referer: https://$PH_HOST/planner.html"
ph_home "$ADMIN" 200 "a computer away" -H "Sec-Fetch-Site: none"
ph_raw GET / "$ADMIN" -A "$PH_UA" -H "Sec-Fetch-Site: none"; expect_status 200 "a phone on the workshop network"

echo "--- sign-in through the tunnel: Secure, marked remote, its own address, its own lockout ---"
away GET /planner.html ""
expect_status 302 "signed out away goes to the login page"
away POST /api/auth/login "" "{\"username\":\"$PH_N-pm@example.com\",\"password\":\"Own-Phone-Passw0rd-1\"}"
expect_status 200 "signs in away"
grep -i '^set-cookie: crosscuts_sid=' "$WORK/ph-headers" | grep -q '; Secure' || fail "the cookie away is not Secure"
ok
req GET /api/audit?limit=20 "$ADMIN"
expect_jq "[.rows[] | select(.action == \"auth.login\" and .ip == \"$PH_IP\")] | length >= 1" "the audit log has the phone's address"
expect_jq "[.rows[] | select(.action == \"auth.login\" and .ip == \"$PH_IP\" and .after.remote == true)] | length >= 1" "and marks it remote"
PH_IP=203.0.113.66
for ph_i in $(seq 1 12); do away POST /api/auth/login "" "{\"username\":\"$PH_N-shop@example.com\",\"password\":\"wrong\"}"; done
expect_status 429 "one phone is locked out"
PH_IP=203.0.113.67
away POST /api/auth/login "" "{\"username\":\"$PH_N-sched@example.com\",\"password\":\"Own-Phone-Passw0rd-1\"}"
expect_status 200 "another phone is not"

echo "--- the workshop network is as it was ---"
req GET /api/auth/me "$(PHJ pm)"; expect_jq '.remote == null' "no tabs on the workshop network"
req GET /shift.html "$(PHJ order)"; expect_status 403 "the usual page rules"
case $BODY in *"away from the workshop"*) fail "the away page on the workshop network" ;; *) ok ;; esac
req GET /orders.html "$(PHJ order)"; expect_status 200 "ordering's own page"
case $BODY in *'rel="manifest"'*) fail "home-screen links on the workshop network" ;; *) ok ;; esac
STATUS=$(curl -s -o "$BODY_FILE" -D "$WORK/ph-headers" -w '%{http_code}' -H "Origin: $REQ_ORIGIN" -H "Content-Type: application/json" \
  -d "{\"username\":\"$PH_N-pm@example.com\",\"password\":\"Own-Phone-Passw0rd-1\"}" "$BASE/api/auth/login")
expect_status 200 "signs in on the workshop network"
grep -i '^set-cookie: crosscuts_sid=' "$WORK/ph-headers" | grep -q 'Secure' && fail "a Secure cookie on http"
ok

echo "--- switched off again ---"
req PUT /api/remote/settings "$ADMIN" '{"hostname":"","teamDomain":"","aud":""}'
expect_status 200 "cleared"
away GET /login.html ""
expect_status 403 "nothing gets in"
