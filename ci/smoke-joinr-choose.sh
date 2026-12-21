# Changed in Joinr: choose the right version smoke (0.2.65, docs/plans/joinr-choose-plan.md). Sourced by
# ci/smoke.sh after the joinr-guard suite, so it shares that script's helpers (step, req, expect_status,
# expect_jq, expect_eq, jqr, fail, ok, create_user, login, own_password, new_jar) and the cookie jars ($ADMIN,
# the owner; $DPM, design_pm: jobs.edit and jobs.value; $ORDR, ordering: no jobs.edit), $BASE and $CONTAINER.
# No shebang and no `set`: the caller owns both. Made-up names only; it checks only its own jobs (tagged JC).
#
# A stand-in Joinr (ci/fake-joinr.js) runs inside the container on 127.0.0.1:4999, as in the joinr-guard
# suite (whose use of the port has ended by now), and is stopped at the end. Never run two smokes at once.
#
# Covered: a different revision won -> the choices (rows with fields, a Materials row, the revision, the
# issued deposit, the alert, the event); the value row locked for a login without jobs.value and its take
# refused (403); a stale token (409); some rows taken, others kept -> the job updated, in step, the hold
# lifted, the Materials merged, the issued deposit untouched, the flag cleared, one job.joinr_choose audit
# row; All job -> still out of step, the hold stays, as Acknowledge; a login without jobs.value taking the
# Materials while the value differs -> saved, not in step (needsValue); an edited quote acknowledged ->
# the "Choose which is right" differences still reported, then taken; not won -> no table, POST refused,
# keep (Acknowledge) clears the flag; a login without jobs.edit refused; the page parts.

# ============================================================================
step "joinr-choose. Changed in Joinr: choose the right version"
# ============================================================================

JC_KEY='ci-joinr-smoke-key-jc-8e2a4c6b1d3f5a79'
JC_PORT=4999
JC_BASE_URL="http://127.0.0.1:$JC_PORT"
JC_OUT=""

jc_fake() { # METHOD PATH [json] -> JC_OUT
  JC_OUT=$(docker exec "$CONTAINER" node -e '
const [m, p, b] = process.argv.slice(1);
fetch("http://127.0.0.1:4999" + p, { method: m, headers: { "content-type": "application/json" }, body: b || undefined })
  .then(async (r) => { process.stdout.write(await r.text()); if (!r.ok) process.exit(1); })
  .catch((e) => { console.error(String(e)); process.exit(1); });' "$1" "$2" "${3:-}") \
    || fail "fake joinr $1 $2 failed: ${JC_OUT:0:300}"
}

jc_sql() { # read-only SQL -> rows as JSON
  docker exec "$CONTAINER" node -e '
const D = require("better-sqlite3");
const db = new D("/data/db/photos.db", { readonly: true });
process.stdout.write(JSON.stringify(db.prepare(process.argv[1]).all()));' "$1" | tr -d '\r'
}

jc_exec() { # a write -> the last inserted row id
  docker exec "$CONTAINER" node -e '
const D = require("better-sqlite3");
const d = new D("/data/db/photos.db");
d.pragma("busy_timeout = 5000");
const [sql, ...args] = process.argv.slice(1);
const info = d.prepare(sql).run(...args);
console.log(String(info.lastInsertRowid));
d.close();' "$@" | tr -d '\r'
}

jc_event() { jc_fake POST /_control/event "$1"; }

jc_sync() {
  req POST /api/joinr/sync "$DPM" '{}'
  expect_status 200 "$1 (first call)"
  req POST /api/joinr/sync "$DPM" '{}'
  expect_status 200 "$1"
  expect_jq '.ok == true' "$1 is ok"
}

jc_intake() { # ROOT FIELD
  jc_sql "SELECT $2 AS v FROM joinr_intake WHERE root_quote_id = '$1'" | jq -r '.[0].v // "null"'
}

jc_choices() { # JOB JAR -> BODY; JC_TOKEN
  req GET "/api/job-records/$1/joinr/choices" "${2:-$DPM}"
  expect_status 200 "the choices for job $1"
  JC_TOKEN=$(jqr '.token')
}

JC_TAG=$(date +%s)
JC_RA=d4210000-0000-4000-8000-000000000001   # job A, revision 1
JC_QA2=d4210000-0000-4000-8000-000000000012  # job A, revision 2
JC_RB=d4210000-0000-4000-8000-000000000002   # job B, revision 1
JC_QB2=d4210000-0000-4000-8000-000000000022  # job B, revision 2
JC_RC=d4210000-0000-4000-8000-000000000003   # job C, edited in place
JC_RD=d4210000-0000-4000-8000-000000000004   # job D, then not won

jc_item() { # ROOT QUOTE REVISION LETTER SITE PHONE SHEETS VALUE QUOTE-JSON [EXTRA] -> the item
  printf '{"rootQuoteId":"%s","quoteId":"%s","revision":%s,"quoteNumber":"CI-JC-%s-%s","siteAddress":"%s","clientName":"JC Client %s","clientPhone":"%s","wonAt":"2099-04-0%sT01:00:00Z","valueIncGstCents":%s,"spec":{"sheetCount":%s,"benchtop":"stone"},"_quote":%s%s}' \
    "$1" "$2" "$3" "$JC_TAG" "$4" "$5" "$4" "$6" "$3" "$8" "$7" "$9" "${10:-}"
}

echo "--- a login with jobs.edit but not jobs.value ---"
create_user jcnv "CI JC No Value" "Tmp-Jc-Nv-Passw0rd-1" design_pm
JC_NV_ID=$CREATED_ID
req PUT "/api/users/$JC_NV_ID/overrides/jobs.value" "$ADMIN" '{"effect":"revoke"}'
expect_status 200 "revoke jobs.value"
JC_NV="$WORK/jar-jcnv"
new_jar "$JC_NV"
login "$JC_NV" jcnv "Tmp-Jc-Nv-Passw0rd-1"
expect_status 200 "login jcnv"
own_password "$JC_NV" "Tmp-Jc-Nv-Passw0rd-1" "Jc-Nv-Passw0rd-1"

echo "--- start the stand-in Joinr inside the container ---"
docker exec "$CONTAINER" rm -f /data/config/joinr-api-key /data/config/joinr-base-url
if docker exec "$CONTAINER" node -e 'fetch("http://127.0.0.1:4999/_control/requests").then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))' 2>/dev/null; then
  jc_fake POST /_control/stop
  sleep 1
fi
docker cp "$(dirname "$0")/fake-joinr.js" "$CONTAINER":/tmp/fake-joinr.js
docker exec -d "$CONTAINER" node /tmp/fake-joinr.js "$JC_PORT" "$JC_KEY"
jc_up=""
for _ in $(seq 1 30); do
  if docker exec "$CONTAINER" node -e 'fetch("http://127.0.0.1:4999/_control/requests").then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))' 2>/dev/null; then
    jc_up=1
    break
  fi
  sleep 0.5
done
[ -n "$jc_up" ] || fail "the stand-in Joinr did not start"
ok
docker exec "$CONTAINER" sh -c "printf '%s\n' '$JC_BASE_URL' > /data/config/joinr-base-url"
docker exec "$CONTAINER" sh -c "printf '%s\n' '$JC_KEY' > /data/config/joinr-api-key"
jc_exec "UPDATE integration_sync SET cursor = NULL WHERE name = 'joinr'" >/dev/null
jc_exec "DELETE FROM joinr_intake WHERE root_quote_id LIKE 'd4210000-%'" >/dev/null
jc_sync "the first sync stores a position"

# ---------------------------------------------------------------------------------------------------
echo "--- job A: revision 1 won, its deposit issued, then revision 2 won ---"
jc_event "$(jc_item "$JC_RA" "$JC_RA" 1 A "1 JC Choose St $JC_TAG" "0400 000 001" 10 1000000 true)"
jc_sync "sync job A revision 1"
JC_A=$(jc_intake "$JC_RA" job_id)
JC_IA=$(jc_intake "$JC_RA" id)
[ "$JC_A" != "null" ] || fail "revision 1 made no job"
ok
req GET "/api/invoices/job/$JC_A" "$ADMIN"
expect_status 200 "job A's invoices"
JC_DEP=$(jqr '[.[] | select(.kind == "deposit")][0].id')
[ -n "$JC_DEP" ] && [ "$JC_DEP" != "null" ] || fail "job A has no deposit invoice"
req POST "/api/invoices/$JC_DEP/issue" "$ADMIN" '{}'
expect_status 200 "the deposit is issued on revision 1"
JC_DEP_NO=$(jqr '.number')
JC_DEP_TOTAL=$(jqr '.totalCents')
req GET "/api/job-records/$JC_A/joinr/choices" "$DPM"
expect_status 200 "the choices while in step"
expect_jq '.case == "choose" and .rows == [] and .materials == null and .revision.different == false and .changed == false' "nothing differs yet"
req GET /api/joinr/job/$JC_A "$DPM"
expect_jq '.differs == null' "no Choose which is right line"

jc_event "$(jc_item "$JC_RA" "$JC_QA2" 2 A "1 JC Choose Street, Moama $JC_TAG" "0400 111 222" 14 1500000 '{"boards":16,"extraLine":true}')"
jc_sync "sync job A revision 2"
req GET "/api/job-records/$JC_A" "$ADMIN"
expect_jq '.joinrGuard.reason == "revision" and .joinrGuard.blocked == true' "job A is out of step (revision 2 won)"

echo "--- who may see the choices ---"
req GET "/api/job-records/$JC_A/joinr/choices" "$ORDR"
expect_status 403 "ordering (no jobs.edit) can't see the choices"
req POST "/api/job-records/$JC_A/joinr/choices" "$ORDR" '{"token":"x","take":[]}'
expect_status 403 "ordering can't save choices"

echo "--- the choices ---"
jc_choices "$JC_A"
expect_jq ".case == \"choose\" and .event == \"won\" and .changed == true and .intakeId == $JC_IA and (.token | type) == \"string\"" "case A, re-won, the alert is up"
expect_jq '[.rows[].field] | (index("valueCents") != null) and (index("siteAddress") != null) and (index("clientPhone") != null) and (index("sheetCount") != null)' "value, site, phone and sheets differ"
expect_jq '[.rows[] | select(.field == "valueCents")][0] | .job == "$10,000.00" and .joinr == "$15,000.00"' "the value row shows both figures"
expect_jq '[.rows[] | select(.field == "siteAddress")][0].joinr | startswith("1 JC Choose Street, Moama")' "the site row shows Joinr's site"
expect_jq '(.materials | type) == "object" and .materials.joinrLines > 0 and .materials.jobLines > 0 and .materials.editedLines == 0' "a Materials row (Joinr's lines differ)"
expect_jq '.revision.different == true and .revision.from == 1 and .revision.to == 2 and .guard.blocked == true' "a different revision is won"
expect_jq ".issued | length == 1 and .[0].number == \"$JC_DEP_NO\" and .[0].kind == \"deposit\" and .[0].contractValueCents == 1000000" "the issued deposit is named"
expect_jq '.canValue == true and (.url == null or (.url | startswith("http")))' "a value holder"
JC_TOK_A=$JC_TOKEN

echo "--- without jobs.value: the value row is locked, its take refused ---"
jc_choices "$JC_A" "$JC_NV"
expect_jq '[.rows[] | select(.field == "valueCents")][0] | .locked == true and .job == null and .joinr == null' "the value row is there, locked, no figures"
expect_jq '.canValue == false and (.issued[0].totalCents == null) and (.issued[0].contractValueCents == null)' "no invoice figures either"
expect_eq "$JC_TOKEN" "$JC_TOK_A" "the same token for everyone"
req POST "/api/job-records/$JC_A/joinr/choices" "$JC_NV" "{\"token\":\"$JC_TOK_A\",\"take\":[\"valueCents\",\"siteAddress\"],\"materials\":\"joinr\"}"
expect_status 403 "taking the value without jobs.value is refused"
req GET "/api/job-records/$JC_A" "$ADMIN"
expect_jq '.valueCents == 1000000 and (.siteAddress | startswith("1 JC Choose St "))' "nothing was changed"

echo "--- bad and stale requests ---"
req POST "/api/job-records/$JC_A/joinr/choices" "$DPM" '{"take":[]}'
expect_status 400 "the token is required"
req POST "/api/job-records/$JC_A/joinr/choices" "$DPM" "{\"token\":\"$JC_TOK_A\",\"take\":[\"name\"]}"
expect_status 400 "an unknown field is refused"
req POST "/api/job-records/$JC_A/joinr/choices" "$DPM" "{\"token\":\"$JC_TOK_A\",\"take\":[],\"materials\":\"both\"}"
expect_status 400 "materials must be joinr or job"
req POST "/api/job-records/$JC_A/joinr/choices" "$DPM" '{"token":"0123456789abcdef01234567","take":["siteAddress"]}'
expect_status 409 "a stale token is refused"
expect_jq '.error | contains("Joinr changed again")' "it says Joinr changed"
expect_eq "$(jc_intake "$JC_RA" changed)" "1" "the alert is still up"

echo "--- take value, site, sheets and the Materials; keep the phone ---"
JC_MAT0=$(jc_sql "SELECT COUNT(*) AS v FROM job_materials WHERE job_id = $JC_A AND removed_at IS NULL" | jq -r '.[0].v')
req POST "/api/job-records/$JC_A/joinr/choices" "$DPM" "{\"token\":\"$JC_TOK_A\",\"take\":[\"valueCents\",\"siteAddress\",\"sheetCount\"],\"materials\":\"joinr\"}"
expect_status 200 "Save choices"
expect_jq '.inStep == true and .needsValue == false and .state.outOfStep == false and .state.blocked == false' "the job is built from revision 2 now: in step, the hold lifted"
expect_jq '(.taken | sort) == ["sheetCount","siteAddress","valueCents"] and (.kept | index("clientPhone") != null) and (.materials | type) == "object"' "taken and kept as chosen, the Materials merged"
expect_jq ".job.valueCents == 1500000 and .job.sheetCount == 14 and (.job.siteAddress | startswith(\"1 JC Choose Street, Moama\")) and .job.clientPhone == \"0400 000 001\" and .job.joinrRevision == 2 and .job.joinrQuoteId == \"$JC_QA2\"" "the job has Joinr's value, site and sheets, its own phone, revision 2"
expect_jq ".issued | length == 1 and .[0].number == \"$JC_DEP_NO\"" "the issued deposit is listed"
expect_eq "$(jc_intake "$JC_RA" changed)" "0" "the alert is cleared"
JC_MAT1=$(jc_sql "SELECT COUNT(*) AS v FROM job_materials WHERE job_id = $JC_A AND removed_at IS NULL" | jq -r '.[0].v')
[ "$JC_MAT1" -ge "$JC_MAT0" ] || fail "materials lines were deleted ($JC_MAT0 -> $JC_MAT1)"
ok
req GET "/api/invoices/$JC_DEP" "$ADMIN"
expect_jq ".invoice.number == \"$JC_DEP_NO\" and .invoice.totalCents == $JC_DEP_TOTAL and .invoice.contractValueCents == 1000000" "the issued deposit is not changed"
req GET "/api/audit?action=job.joinr_choose&entityId=$JC_A&limit=5" "$ADMIN"
expect_jq '.rows | length == 1' "one job.joinr_choose audit row"
expect_jq '.rows[0].after.revision == {"from":1,"to":2,"inStep":true} and .rows[0].after.materials.took == "joinr"' "audited: the revision and the Materials"
expect_jq '[.rows[0].after.taken[] | select(.field == "valueCents")][0] | .from == 1000000 and .to == 1500000' "audited: the value taken, old and new"
expect_jq '[.rows[0].after.kept[] | select(.field == "clientPhone")][0] | .job == "0400 000 001" and .joinr == "0400 111 222"' "audited: the phone kept, both values"
req POST "/api/job-records/$JC_A/joinr/choices" "$DPM" "{\"token\":\"$JC_TOK_A\",\"take\":[]}"
expect_status 200 "saving again with the same token (Joinr unchanged) is fine"
req GET /api/joinr/job/$JC_A "$DPM"
expect_jq '.changed == false and .differs.count == 1 and .differs.labels == ["phone"]' "the Choose which is right line: the phone still differs"
jc_choices "$JC_A"
expect_jq '[.rows[].field] == ["clientPhone"] and .materials == null and .revision.different == false' "only the phone is left"

# ---------------------------------------------------------------------------------------------------
echo "--- job B: revision 2 won; without jobs.value, Materials only; then All job ---"
jc_event "$(jc_item "$JC_RB" "$JC_RB" 1 B "2 JC Choose St $JC_TAG" "0400 000 002" 8 800000 true)"
jc_sync "sync job B revision 1"
JC_B=$(jc_intake "$JC_RB" job_id)
jc_event "$(jc_item "$JC_RB" "$JC_QB2" 2 B "2 JC Choose St $JC_TAG" "0400 000 002" 8 900000 '{"boards":20,"extraLine":true}')"
jc_sync "sync job B revision 2"
jc_choices "$JC_B" "$JC_NV"
expect_jq '[.rows[].field] == ["valueCents"] and (.materials | type) == "object" and .revision.different == true' "only the value and the Materials differ"
req POST "/api/job-records/$JC_B/joinr/choices" "$JC_NV" "{\"token\":\"$JC_TOKEN\",\"take\":[],\"materials\":\"joinr\"}"
expect_status 200 "the Materials taken by a login without jobs.value"
expect_jq '.inStep == false and .needsValue == true and .state.reason == "revision" and .state.blocked == true' "not brought into step: the value differs and they can't see it"
expect_eq "$(jc_intake "$JC_RB" changed)" "0" "the alert is cleared"
jc_choices "$JC_B"
expect_jq '[.rows[].field] == ["valueCents"] and .materials == null' "the Materials now match; the value still differs"
req POST "/api/job-records/$JC_B/joinr/choices" "$DPM" "{\"token\":\"$JC_TOKEN\",\"take\":[]}"
expect_status 200 "All job"
expect_jq '.inStep == false and .needsValue == false and .state.outOfStep == true and .state.reason == "revision" and .state.blocked == true' "still out of step: the hold stays, as with Acknowledge"
expect_jq '.job.valueCents == 800000 and .job.joinrRevision == 1' "the job keeps its value and revision 1"
req GET /api/joinr/job/$JC_B "$DPM"
expect_jq '.differs.count == 1 and .differs.labels == ["value"]' "a value holder sees the value still differs"
req GET /api/joinr/job/$JC_B "$JC_NV"
expect_jq '.differs == null' "a login without jobs.value sees no line for the value alone"
req GET "/api/audit?action=job.joinr_choose&entityId=$JC_B&limit=5" "$ADMIN"
expect_jq '.rows | length == 2 and .[0].after.taken == [] and .[0].after.revision.inStep == false and .[1].after.materials.took == "joinr"' "both saves audited"

# ---------------------------------------------------------------------------------------------------
echo "--- job C: edited in Joinr, acknowledged, then put right with Choose which is right ---"
jc_event "$(jc_item "$JC_RC" "$JC_RC" 1 C "3 JC Choose St $JC_TAG" "0400 000 003" 6 600000 true)"
jc_sync "sync job C"
JC_C=$(jc_intake "$JC_RC" job_id)
JC_IC=$(jc_intake "$JC_RC" id)
jc_event "$(jc_item "$JC_RC" "$JC_RC" 1 C "3 JC Choose Road $JC_TAG" "0400 000 003" 6 600000 true ',"event":"changed","status":"won"')"
jc_sync "sync the edit"
expect_eq "$(jc_intake "$JC_RC" changed)" "1" "flagged Changed in Joinr"
jc_choices "$JC_C"
expect_jq '.event == "edited" and .revision.different == false and [.rows[].field] == ["siteAddress"] and .materials == null' "edited: only the site differs"
req POST "/api/joinr/intake/$JC_IC/acknowledge" "$DPM" '{}'
expect_status 200 "acknowledged (the route stays)"
req GET /api/joinr/job/$JC_C "$DPM"
expect_jq '.changed == false and .differs.count == 1 and .differs.labels == ["site"]' "after acknowledge the difference is still reported"
jc_choices "$JC_C"
expect_jq '.changed == false and [.rows[].field] == ["siteAddress"]' "the same table reopens"
req POST "/api/job-records/$JC_C/joinr/choices" "$DPM" "{\"token\":\"$JC_TOKEN\",\"take\":[\"siteAddress\"]}"
expect_status 200 "take Joinr's site"
expect_jq "(.job.siteAddress | startswith(\"3 JC Choose Road\")) and .inStep == false and .state.outOfStep == false" "the site is Joinr's; the job was in step all along"
req GET /api/joinr/job/$JC_C "$DPM"
expect_jq '.differs == null' "nothing differs any more"

# ---------------------------------------------------------------------------------------------------
echo "--- job D: no longer won in Joinr ---"
jc_event "$(jc_item "$JC_RD" "$JC_RD" 1 D "4 JC Choose St $JC_TAG" "0400 000 004" 5 500000 true)"
jc_sync "sync job D"
JC_D=$(jc_intake "$JC_RD" job_id)
JC_ID=$(jc_intake "$JC_RD" id)
jc_event "$(jc_item "$JC_RD" "$JC_RD" 1 D "4 JC Choose Avenue $JC_TAG" "0400 000 004" 5 500000 true ',"event":"unwon","status":"ready"')"
jc_sync "sync the un-won"
jc_choices "$JC_D"
expect_jq '.case == "gone" and .event == "unwon" and .joinrStatus == "ready" and .rows == [] and .materials == null and .guard.reason == "not_won"' "not won: no table"
req POST "/api/job-records/$JC_D/joinr/choices" "$DPM" "{\"token\":\"$JC_TOKEN\",\"take\":[\"siteAddress\"]}"
expect_status 409 "nothing to take from a quote that isn't won"
req GET /api/joinr/job/$JC_D "$DPM"
expect_jq '.changed == true and .differs == null' "flagged, and no differs line"
req POST "/api/joinr/intake/$JC_ID/acknowledge" "$DPM" '{}'
expect_status 200 "keep it (Acknowledge)"
expect_eq "$(jc_intake "$JC_RD" changed)" "0" "keep clears the alert"
req GET "/api/job-records/$JC_D" "$ADMIN"
expect_jq '.joinrGuard.reason == "not_won" and .joinrGuard.blocked == true and (.siteAddress | startswith("4 JC Choose St "))' "the hold stays and the job is unchanged"

echo "--- the page parts ---"
req GET /job.html "$DPM"
case $BODY in *'joinrchoose.css'*'joinrchoose.js'*'job.js'*) ok ;; *) fail "job.html does not load joinrchoose.css and joinrchoose.js before job.js" ;; esac
req GET /joinrchoose.js "$DPM"
case $BODY in *'type: "radio"'*'All Joinr'*'All job'*'Save choices'*'/joinr/choices'*) ok ;; *) fail "joinrchoose.js lacks its switches and buttons" ;; esac
req GET /job.js "$DPM"
case $BODY in *'The job is still going: keep it'*'Move the job to Lost...'*'Choose which is right...'*) ok ;; *) fail "job.js lacks the not-won choices or the Choose which is right line" ;; esac
case $BODY in *'text: "Acknowledge"'*) fail "the plain Acknowledge button is still there" ;; *) ok ;; esac
req GET /jobquote.js "$DPM"
case $BODY in *'.jo-joinr-changed, .jo-joinr-differs'*) ok ;; *) fail "From Joinr does not open for the Choose which is right line" ;; esac

# --- tidy up ---------------------------------------------------------------------------------------
echo "--- tidy up: stop the stand-in and remove the Joinr set-up ---"
jc_fake POST /_control/stop
docker exec "$CONTAINER" rm -f /data/config/joinr-api-key /data/config/joinr-base-url
req GET /api/joinr/status "$DPM"
expect_status 200 "status after the tidy-up"
expect_jq '.configured == false' "Joinr is no longer set up"
