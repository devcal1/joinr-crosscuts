# Light / dark mode smoke (0.2.30, migration 070, docs/plans/theme-plan.md): the per-user theme.
# Sourced by ci/smoke.sh after the Employees suite, so it shares that script's helpers (step, req,
# expect_status, expect_jq, jqr, fail, ok) and the admin cookie jar ($ADMIN). No shebang and no `set`:
# the caller owns both. It only changes the admin's own theme, and puts it back to dark at the end.

# ============================================================================
step "theme. per-user light / dark mode"
# ============================================================================

req GET /api/auth/me "$ADMIN"
expect_status 200 "theme: me before any choice"
expect_jq '.user.theme == "dark"' "a fresh user is on dark"

req PUT /api/auth/me/theme "$ADMIN" '{"theme":"light"}'
expect_status 200 "theme: PUT light"
expect_jq '.theme == "light"' "theme: PUT echoes light"
req GET /api/auth/me "$ADMIN"
expect_jq '.user.theme == "light"' "theme: /me returns light"

req PUT /api/auth/me/theme "$ADMIN" '{"theme":"teal"}'
expect_status 200 "theme: PUT teal"
expect_jq '.theme == "teal"' "theme: PUT echoes teal"
req GET /api/auth/me "$ADMIN"
expect_jq '.user.theme == "teal"' "theme: /me returns teal"

req PUT /api/auth/me/theme "$ADMIN" '{"theme":"light"}'
expect_status 200 "theme: PUT light after teal"
req GET /api/auth/me "$ADMIN"
expect_jq '.user.theme == "light"' "theme: /me returns light (variant cleared)"

req PUT /api/auth/me/theme "$ADMIN" '{"theme":"purple"}'
expect_status 400 "theme: PUT purple is refused"
req PUT /api/auth/me/theme "$ADMIN" '{}'
expect_status 400 "theme: PUT with no theme is refused"
req GET /api/auth/me "$ADMIN"
expect_jq '.user.theme == "light"' "theme: a refused PUT changes nothing"

req PUT /api/auth/me/theme "" '{"theme":"light"}'
expect_status 401 "theme: PUT without login"

req PUT /api/auth/me/theme "$ADMIN" '{"theme":"dark"}'
expect_status 200 "theme: PUT dark puts it back"
req GET /api/auth/me "$ADMIN"
expect_jq '.user.theme == "dark"' "theme: /me returns dark again"

req GET /shell/theme.js
expect_status 200 "logged out GET /shell/theme.js"
printf '%s' "$BODY" | grep -q 'window.ccTheme' || fail "theme.js does not define window.ccTheme"
ok

req GET /login.html
expect_status 200 "logged out GET /login.html"
printf '%s' "$BODY" | grep -qE '<script src="/shell/theme\.js(\?v=[0-9a-f]+)?"></script>' || fail "login.html does not load /shell/theme.js"
ok
