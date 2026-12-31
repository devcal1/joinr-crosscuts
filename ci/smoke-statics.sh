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
expect_eq "$(hdr Cache-Control)" "private, no-cache" "a page is always revalidated"
ST_V=$(sed -nE 's/.*src="shared\.js\?v=([0-9a-f]{12})".*/\1/p' "$BODY_FILE")
[ -n "$ST_V" ] || fail "schedule.html has no versioned shared.js link"
ok
for ST_CSS in tokens.css shell/shell.css; do
  grep -qE "href=\"$ST_CSS\\?v=[0-9a-f]{12}\"" "$BODY_FILE" || fail "schedule.html: $ST_CSS has no version"
  ok
done

# 0.2.71: the page carries what its menu bar asks for first, the same as the API answers.
st_page() { sed -n 's#.*<script type="application/json" id="cc-page">\([^<]*\)</script>.*#\1#p' "$BODY_FILE"; }
ST_SENT=$(st_page)
ST_KEYS=$(jq -r '.answers | keys | join(" ")' <<<"$ST_SENT")
for ST_URL in /api/auth/me /api/notifications/unread-count /api/notifications/unread-places /api/photo-approval/count /api/agents/status; do
  case " $ST_KEYS " in *" $ST_URL "*) ok ;; *) fail "schedule.html for an admin carries no $ST_URL ($ST_KEYS)" ;; esac
  req GET "$ST_URL" "$ADMIN"
  expect_status 200
  expect_eq "$(jq -Sc --arg u "$ST_URL" '.answers[$u]' <<<"$ST_SENT")" "$(jq -Sc . <<<"$BODY")" "the page's $ST_URL is the API's answer"
done
# Nobody's answers on a page anyone can open, signed in or not.
for ST_JAR in "" "$ADMIN"; do
  req GET /login.html ${ST_JAR:+"$ST_JAR"}
  expect_status 200
  expect_eq "$(st_page | jq -c .answers)" "{}" "login.html carries nobody's answers"
done
# A name can't end the script element it is sent in.
grep -q 'replace(/</g' <<<"$(docker exec "$CONTAINER" cat /app/lib/statics.js)" || fail "the page's data is not escaped"
ok

# A stylesheet's own links are versioned too, so no import is asked about again.
req GET /index.css
expect_status 200
ST_CV=$(sed -nE "s/.*@import url\('tokens\.css\?v=([0-9a-f]{12})'\).*/\1/p" "$BODY_FILE")
[ -n "$ST_CV" ] || fail "index.css imports tokens.css without a version"
ok
req GET "/tokens.css?v=$ST_CV"
expect_status 200
expect_eq "$(hdr Cache-Control)" "public, max-age=31536000, immutable" "the imported version is kept for a year"
grep -qE "@import url\('components\.css\?v=[0-9a-f]{12}'\)" "$BODY_FILE" || fail "tokens.css imports components.css without a version"
ok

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
