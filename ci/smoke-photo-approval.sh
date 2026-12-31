# Photo approval and local tagging (0.2.57, migration 089, docs/plans/photo-approval-plan.md).
# Sourced by ci/smoke.sh after m25-shift, whose m25_q helper and shift photos ($M25_J, $M25_P1) it
# uses, with that script's helpers and jars. The LLM is a stand-in (ci/fake-ollama.js) inside the
# container on 127.0.0.1:4985. Not run on its own.

# ============================================================================
step "photo-approval. approve before photo search, and tags from the local LLM"
# ============================================================================
PA_LLM=http://127.0.0.1:4985

# pa_upload JOB [curl args...]: the test PNG to POST /api/photos as admin. Sets STATUS and BODY.
pa_upload() {
  LAST_REQ="POST /api/photos ${*:2}"
  local -a args=(-s -o "$BODY_FILE" -w '%{http_code}' -H "Origin: $REQ_ORIGIN" -b "$ADMIN" -F "photos=@$WORK/test.png;type=image/png")
  if [ -n "$1" ]; then args+=(-F "jobId=$1"); fi
  STATUS=$(curl "${args[@]}" "${@:2}" "$BASE/api/photos")
  BODY=$(cat "$BODY_FILE")
}
# pa_row ID: the photo's row as JSON in PA_ROW.
pa_row() { PA_ROW=$(m25_q "SELECT tags, wip, review, source, tag_state, tag_tries, reviewed_by IS NOT NULL AS who FROM photos WHERE id = ?" "$1" | jq -c '.[0]'); }
# pa_wait ID STATE: waits for the photo's tag_state.
pa_wait() {
  for _ in $(seq 1 40); do
    pa_row "$1"
    [ "$(jq -r .tag_state <<<"$PA_ROW")" = "$2" ] && { ok; return; }
    sleep 0.5
  done
  fail "photo $1 never became $2: $PA_ROW"
}
pa_fake() { # METHOD PATH [json] -> PA_OUT
  PA_OUT=$(docker exec "$CONTAINER" node -e 'const [m, p, b] = process.argv.slice(1); fetch("http://127.0.0.1:4985" + p, { method: m, body: b }).then(async (r) => process.stdout.write(await r.text()), () => process.exit(1))' "$@")
}

echo "--- who may open it ---"
for p in /api/photo-approval "/api/photo-approval?view=off_search" /api/photo-approval/count; do
  req GET "$p" "$SHOW"; expect_status 403 "show GET $p"
  req GET "$p" "$SCHED"; expect_status 403 "sched GET $p"
  req GET "$p" "$DPM"; expect_status 200 "dpm GET $p"
done

echo "--- one Photos page (0.2.61): everyone without photos.admin gets photo search, with no part of the rest ---"
# pa_has TEXT / pa_hasnt TEXT: whether the last body holds it.
pa_has() { case $BODY in *"$1"*) ok ;; *) fail "$LAST_REQ lacks $1" ;; esac; }
pa_hasnt() { case $BODY in *"$1"*) fail "$LAST_REQ holds $1" ;; *) ok ;; esac; }
for jar in "$SHOW" "$SCHED" "$ACCT"; do
  req GET /admin.html "$jar"; expect_status 403 "no photos.admin: GET /admin.html"
  req GET /photoapprove.html "$jar"; expect_status 403 "no photos.admin: GET /photoapprove.html"
  req GET /search.html "$jar"; expect_status 200 "no photos.admin: GET /search.html"
  expect_eq "$(sed -e 's/?v=[0-9a-f]*//g' -e 's#<head><script type="application/json" id="cc-page">{"v":{[^}]*},"answers":{}}</script><script src="/shell/page.js"></script><script type="speculationrules">[^<]*</script>\(<link rel="icon" href="/logo.png">\)\{0,1\}#<head>#' "$BODY_FILE" | tr -d '\r')" "$(docker exec "$CONTAINER" cat /app/public/search.html | tr -d '\r')" "it is search.html and nothing else"
  for pa_text in 'hero-lockup' 'id="pw-slider" role="group" aria-label="Which photos to show" data-show="finished"' 'data-show="finished" aria-pressed="true"' 'id="lightbox"' 'href="/">Dashboard'; do pa_has "$pa_text"; done
  for pa_text in cc-shell shell.js shared.js admin.js admin.css photoapprove data-tab sel-bar 'To approve' 'Kept off' 'Add photos'; do pa_hasnt "$pa_text"; done
done
for jar in "$DPM" "$ADMIN"; do
  req GET /search.html "$jar"; expect_status 200 "photos.admin: GET /search.html"
  for pa_text in 'id="cc-shell"' '/shell/shell.js' 'data-tab="library" aria-pressed="true"' 'data-tab="approve"' 'data-tab="off"' 'data-show="finished" aria-pressed="true"' 'id="sel-delete"' 'id="bulk-folder"' '/settings.html#connections'; do pa_has "$pa_text"; done
  pa_hasnt hero-lockup
  req GET /admin.html "$jar"; expect_status 302 "the old Photo admin address"
  expect_eq "$(hdr Location)" "/search.html" "goes to Photos"
  req GET /photoapprove.html "$jar"; expect_status 302 "the old To approve address"
  expect_eq "$(hdr Location)" "/search.html#approve" "goes to its tab"
done
req GET /search.html ""
expect_status 302 "logged out GET /search.html"

req GET /api/photo-approval ""
expect_status 401 "logged out GET /api/photo-approval"
req GET /api/photo-approval/settings "$DPM"
expect_status 403 "dpm can't read the tagging settings"
req PUT /api/photo-approval/settings "$DPM" '{"url":null,"model":"qwen3.5:9b"}'
expect_status 403 "dpm can't change the tagging settings"

echo "--- shift and job page photos wait, and the showroom never gets them ---"
pa_row "$M25_P1"
expect_eq "$(jq -r '[.review, .source, .tag_state, .wip] | join(",")' <<<"$PA_ROW")" "pending,shift,waiting,1" "a shift photo waits"
pa_upload "$M25_J" -F "source=job" -F "tags=pa typed"
expect_status 201 "a job page upload"
expect_jq '.created[0] | .wip == true and .review == "pending"' "it is WIP and waits"
PA_JOB=$(jqr '.created[0].id')
pa_upload "" -F "source=job"
expect_status 400 "source job needs a job"
pa_upload "$M25_J" -F "source=shift"
expect_status 400 "no other source is accepted"
pa_upload "$M25_J" -F "tags=pa direct"
expect_status 201 "a Photo admin upload"
expect_jq '.created[0] | .wip == false and .review == "approved"' "it goes straight to photo search"
PA_DIRECT=$(jqr '.created[0].id')
for jar in "$SHOW" "$ADMIN"; do
  req GET /api/photos "$jar"
  expect_jq "(map(.id) | index($PA_DIRECT)) != null and (map(.id) | index($PA_JOB)) == null and (map(.id) | index($M25_P1)) == null" "photo search lists approved photos only"
  req GET /api/photos/tags "$jar"
  expect_jq 'any(.[]; .tag == "pa direct") and (any(.[]; .tag == "pa typed") | not)' "the tag counts are of approved photos only"
done
req GET "/api/photos?jobId=$M25_J" "$SCHED"
expect_jq "(map(.id) | index($PA_JOB)) != null and (map(.id) | index($M25_P1)) != null" "the job still lists its waiting photos"
req GET /api/photo-approval "$DPM"
expect_jq "(.photos | map(.id) | index($PA_JOB)) != null and .pending == (.photos | length) and .tagging.state == \"off\"" "the approval page lists them"
PA_PENDING=$(jqr '.pending')

echo "--- approve, keep off search, put back ---"
req POST /api/photo-approval/review "$SHOW" "{\"ids\":[$PA_JOB],\"review\":\"approved\"}"
expect_status 403 "show can't approve"
for body in '{"ids":[],"review":"approved"}' '{"ids":["1"],"review":"approved"}' "{\"ids\":[$PA_JOB],\"review\":\"yes\"}" '{}'; do
  req POST /api/photo-approval/review "$DPM" "$body"
  expect_status 400 "refused: $body"
done
req POST /api/photo-approval/review "$DPM" "{\"ids\":[$PA_JOB,$M25_P1,99999999],\"review\":\"approved\"}"
expect_status 200 "dpm approves two, and a missing one is skipped"
expect_jq "(.changed | length) == 2 and .pending == $PA_PENDING - 2" "two changed, two fewer waiting"
req GET /api/photos "$SHOW"
expect_jq "(map(.id) | index($PA_JOB)) != null and all(.[]; has(\"review\") | not)" "the showroom now has it, in the old shape"
pa_row "$PA_JOB"
expect_eq "$(jq -r .who <<<"$PA_ROW")" "1" "who approved it is kept"
req POST /api/photo-approval/review "$DPM" "{\"ids\":[$PA_JOB],\"review\":\"off_search\"}"
expect_status 200 "kept off search"
req GET /api/photos "$SHOW"
expect_jq "(map(.id) | index($PA_JOB)) == null" "off search"
req GET "/api/photo-approval?view=off_search" "$DPM"
expect_jq "(.photos | map(.id) | index($PA_JOB)) != null" "listed under Kept off search"
audit_total photo.review
expect_eq "$AUDIT_TOTAL" "3" "each decision is audited"

echo "--- keep many off search (0.2.61) ---"
req GET /api/photo-approval/count "$DPM"
PA_OFF=$(jqr '.offSearch')
req POST /api/photo-approval/review "$SHOW" "{\"ids\":[$PA_DIRECT,$M25_P1],\"review\":\"off_search\"}"
expect_status 403 "show can't keep photos off search"
req POST /api/photo-approval/review "$DPM" "{\"ids\":[$PA_DIRECT,$M25_P1],\"review\":\"off_search\"}"
expect_status 200 "two library photos kept off at once"
expect_jq ".offSearch == $PA_OFF + 2 and (.changed | length) == 2" "both counted on the tab"
for jar in "$SHOW" "$ACCT" "$ADMIN"; do
  req GET /api/photos "$jar"
  expect_jq "(map(.id) | index($PA_DIRECT)) == null and (map(.id) | index($M25_P1)) == null" "photo search lists neither"
  req GET /api/photos/tags "$jar"
  expect_jq 'any(.[]; .tag == "pa direct") | not' "nor counts their tags"
done
req POST /api/photo-approval/review "$DPM" "{\"ids\":[$PA_DIRECT,$M25_P1],\"review\":\"approved\"}"
expect_status 200 "and both put back"
audit_total photo.review
expect_eq "$AUDIT_TOTAL" "7" "one audit row for each photo, each time"

echo "--- tagging: the address must be on the office network ---"
for url in https://example.com http://8.8.8.8:11434 http://100.63.0.7:11434 http://100.128.0.7:11434 http://user:pw@127.0.0.1:4985 http://127.0.0.1:4985/x 'http://127.0.0.1:4985/?a=1' file:///etc/passwd nonsense; do
  req PUT /api/photo-approval/settings "$ADMIN" "$(jq -nc --arg u "$url" '{url: $u, model: "qwen3.5:9b"}')"
  expect_status 400 "refused address $url"
done
req PUT /api/photo-approval/settings "$ADMIN" "{\"url\":\"$PA_LLM\",\"model\":\"qwen3.5:9b\"}"
expect_status 200 "saved while the machine is off"
expect_jq '.ok == false and (.message | test("answering"))' "and it says the machine isn't answering"
pa_row "$PA_JOB"
expect_eq "$(jq -r '[.tag_state, .tag_tries] | join(",")' <<<"$PA_ROW")" "waiting,0" "no photo is blamed for that"

docker exec "$CONTAINER" node -e 'process.exit(require("/app/lib/phototagger").cleanUrl("http://100.64.0.7:11434") === "http://100.64.0.7:11434" ? 0 : 1)' || fail "a Tailscale address is refused"
ok

echo "--- tagging: typed tags win ---"
PA_TYPED=$(m25_q "SELECT id FROM photos WHERE job_id = ? AND source = 'shift' AND id != ?" "$M25_J" "$M25_P1" | jq -r '.[0].id')
req POST /api/photos/bulk "$DPM" "{\"ids\":[$PA_TYPED],\"set\":{\"addTag\":\"pa shared\"}}"
expect_status 200 "dpm adds a shared tag to a waiting photo (0.2.60)"
pa_row "$PA_TYPED"
expect_eq "$(jq -r .tag_state <<<"$PA_ROW")" "waiting" "a shared tag leaves it waiting for the machine"
req PATCH "/api/photos/$PA_TYPED" "$DPM" '{"tags":"my own tags"}'
expect_status 200 "dpm types tags on a waiting photo"

echo "--- tagging: the machine comes on ---"
docker cp "$(dirname "$0")/fake-ollama.js" "$CONTAINER":/tmp/fake-ollama.js
docker exec -d "$CONTAINER" node /tmp/fake-ollama.js 4985
for _ in $(seq 1 30); do pa_fake GET /_control/requests 2>/dev/null && break; sleep 0.5; done
pa_fake POST /_control/mode '{"mode":"nomodel"}'
req PUT /api/photo-approval/settings "$ADMIN" "{\"url\":\"$PA_LLM/\",\"model\":\"qwen3.5:9b\"}"
expect_jq '.ok == false and (.message | test("have the model"))' "a missing model is named"
pa_fake POST /_control/mode '{"mode":"ok"}'
req PUT /api/photo-approval/settings "$ADMIN" "{\"url\":\"$PA_LLM\",\"model\":\"qwen3.5:9b\"}"
expect_jq '.ok == true' "on and ready"
pa_wait "$PA_JOB" done
expect_eq "$(jq -r .tags <<<"$PA_ROW")" "pa typed, white shaker doors, timber benchtop, b brass b handles, light timber look panels" "tidied tags are added after the typed ones"
expect_eq "$(jq -r .review <<<"$PA_ROW")" "off_search" "tagging doesn't change the decision"
pa_row "$PA_TYPED"
expect_eq "$(jq -r '[.tags, .tag_state] | join("|")' <<<"$PA_ROW")" "my own tags|done" "the machine never touched typed tags"
pa_fake GET /_control/requests
jq -e 'length > 0 and all(.[]; .images == 1 and .model == "qwen3.5:9b")' <<<"$PA_OUT" >/dev/null || fail "what the LLM was asked: ${PA_OUT:0:300}"
ok
if grep -q "$M25_TAG" <<<"$PA_OUT"; then fail "the job's name was sent to the LLM"; fi
ok

echo "--- tagging: a photo it can't do ---"
pa_fake POST /_control/mode '{"mode":"bad"}'
pa_upload "$M25_J" -F "source=job"
PA_BAD=$(jqr '.created[0].id')
req PUT /api/photo-approval/settings "$ADMIN" "{\"url\":\"$PA_LLM\",\"model\":\"qwen3.5:9b\"}"
pa_wait "$PA_BAD" failed
expect_eq "$(jq -r .tag_tries <<<"$PA_ROW")" "3" "after three tries"
pa_fake POST /_control/mode '{"mode":"ok"}'
req POST "/api/photo-approval/$PA_BAD/retry" "$DPM" '{}'
expect_status 200 "Try again"
pa_wait "$PA_BAD" done
req POST "/api/photo-approval/$PA_BAD/retry" "$DPM" '{}'
expect_status 404 "nothing to try again"

echo "--- off again ---"
req PUT /api/photo-approval/settings "$ADMIN" '{"url":null,"model":"qwen3.5:9b"}'
expect_jq '.url == null and .ok == true' "a cleared address turns it off"
for p in "$PA_JOB" "$PA_DIRECT" "$PA_BAD"; do
  req DELETE "/api/photos/$p" "$ADMIN"
  expect_status 204 "admin deletes photo $p"
done
