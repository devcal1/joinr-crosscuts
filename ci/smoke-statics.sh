# Statics smoke (0.2.55, lib/statics.js and the compression in server.js): compressed answers, versioned
# links, long caching for the right version only, and the page gate still in front.
# Sourced by ci/smoke.sh, so it shares that script's helpers (step, req, hdr, expect_status, expect_eq,
# fail, ok) and the admin cookie jar ($ADMIN). No shebang and no `set`: the caller owns both. Read only.

# ============================================================================
step "statics. compression, versioned links and caching"
# ============================================================================

# st_gz PATH [jar]: a GET that accepts gzip. Sets STATUS and $HDR_FILE, leaves the raw body in $BODY_FILE.
st_gz() {
  LAST_REQ="GET $1 (gzip)"
  STATUS=$(curl -s -o "$BODY_FILE" -D "$HDR_FILE" -w '%{http_code}' -H 'Accept-Encoding: gzip' ${2:+-b "$2"} "$BASE$1")
  BODY="(raw body not shown)"
}

st_gz /api/workers "$ADMIN"
expect_status 200
expect_eq "$(hdr Content-Encoding)" "gzip" "a JSON answer is compressed"
ST_PLAIN=$(gzip -dc <"$BODY_FILE")
req GET /api/workers "$ADMIN"
expect_eq "$(hdr Content-Encoding)" "" "nothing is compressed for a client that doesn't ask"
expect_eq "$ST_PLAIN" "$BODY" "the compressed JSON unpacks to the plain answer"

st_gz /shared.js
expect_status 200
expect_eq "$(hdr Content-Encoding)" "gzip" "a script is compressed"

# Over 1 KB (the size compression starts at), so only the no-store rule keeps it plain.
st_gz /api/alarms "$ADMIN"
expect_status 200
expect_eq "$(hdr Cache-Control)" "no-store" "GET /api/alarms is no-store"
[ "$(wc -c <"$BODY_FILE")" -gt 1024 ] || fail "the no-store answer is too small to prove anything"
ok
expect_eq "$(hdr Content-Encoding)" "" "a no-store answer is not compressed"

req GET /schedule.html "$ADMIN"
expect_status 200
expect_eq "$(hdr Cache-Control)" "no-cache" "a page is always revalidated"
ST_V=$(sed -nE 's/.*src="shared\.js\?v=([0-9a-f]{12})".*/\1/p' "$BODY_FILE")
[ -n "$ST_V" ] || fail "schedule.html has no versioned shared.js link"
ok
# shell.js, busy.js and the page scripts find these by the end of the address: a version would load them twice.
for ST_CSS in tokens.css shell/shell.css; do
  grep -q "href=\"$ST_CSS\"" "$BODY_FILE" || fail "schedule.html: $ST_CSS must keep its plain address"
  ok
done

req GET "/shared.js?v=$ST_V"
expect_status 200
expect_eq "$(hdr Cache-Control)" "public, max-age=31536000, immutable" "the current version is kept for a year"
for ST_Q in "" "?v=" "?v=000000000000" "?v=$ST_V&v=$ST_V"; do
  req GET "/shared.js$ST_Q"
  expect_status 200
  expect_eq "$(hdr Cache-Control)" "public, max-age=0" "shared.js$ST_Q is not kept"
done

# The gate is still in front of the pages, with a version or without.
for ST_P in / /schedule.html "/schedule.html?v=$ST_V" /%73chedule.html; do
  req GET "$ST_P"
  expect_status 302 "logged out GET $ST_P"
  case $(hdr Location) in /login.html*) ok ;; *) fail "logged out GET $ST_P does not go to the login page" ;; esac
done
req GET /nosuchpage.html "$ADMIN"
expect_status 404
req GET "/..%2fserver.js?v=$ST_V" "$ADMIN"
[ "$STATUS" != 200 ] || fail "a path out of the public folder is served"
ok
