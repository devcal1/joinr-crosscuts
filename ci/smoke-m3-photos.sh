# M3 smoke, Wave 1 C: photos and tags.
# Sourced by ci/smoke.sh after the M2 suites, so it shares that script's helpers
# (step, req, expect_*, jqr, audit_total, create_user), the cookie jars
# ($ADMIN $SCHED $ACCT $DPM $SHOW), $WORK, $BASE, $REQ_ORIGIN, $BODY_FILE and
# $CONTAINER. Not run on its own. It does not assume a pristine database: it
# creates its own job, photos and user, and checks only those.
# Step c's upload, orientation-6 and empty-list checks are not touched here.

# ============================================================================
step "m3-c. photos and tags"
# ============================================================================

# m3c_count: sets M3C_COUNT, the number of photos admin can list.
m3c_count() {
  req GET /api/photos "$ADMIN"
  expect_status 200 "GET /api/photos (count)"
  M3C_COUNT=$(jqr 'length')
}

# m3c_files: sets M3C_FILES, the number of files in the uploads directory.
m3c_files() {
  M3C_FILES=$(docker exec "$CONTAINER" sh -c 'ls /data/uploads | wc -l' | tr -d ' \r')
}

# m3c_upload JAR TAGS [JOB_ID]: multipart upload of the 1x1 test PNG from step c.
# Sets STATUS and BODY like req.
m3c_upload() {
  local jar=$1 tags=$2 job=${3:-}
  local -a args=(-s -o "$BODY_FILE" -w '%{http_code}' -H "Origin: $REQ_ORIGIN" -b "$jar" \
    -F "photos=@$WORK/test.png;type=image/png" -F "tags=$tags")
  if [ -n "$job" ]; then args+=(-F "jobId=$job"); fi
  LAST_REQ="POST /api/photos"
  STATUS=$(curl "${args[@]}" "$BASE/api/photos")
  BODY=$(cat "$BODY_FILE")
}

req POST /api/job-records "$DPM" '{"name":"CI M3 Photo Job"}'
expect_status 201 "dpm creates the photo job"
M3C_JOB=$(jqr '.id')

echo "--- who may upload, and who may read the tag counts ---"
m3c_upload "$SHOW" "m3 nope"
expect_status 403 "show POST /api/photos"
req GET /api/photos/tags "$SCHED"
expect_status 200 "sched GET /api/photos/tags"

echo "--- upload, tidy tags and the job link ---"
m3c_count
M3C_BASE=$M3C_COUNT

m3c_upload "$ADMIN" ' M3Kitchen, m3kitchen ,M3 Oak,,' "$M3C_JOB"
expect_status 201 "admin uploads with a job and untidy tags"
expect_jq '.failed | length == 0' "the upload has no failures"
expect_jq '.created[0].tags == "m3kitchen, m3 oak"' "upload tags are trimmed, lowercased and de-duplicated"
expect_jq ".created[0].jobId == $M3C_JOB and .created[0].jobName == \"CI M3 Photo Job\"" "the upload response names the job"
M3C_P1=$(jqr '.created[0].id')

echo "--- a bad job is refused before any file is processed ---"
m3c_count
M3C_BEFORE=$M3C_COUNT
m3c_files
M3C_FILES_BEFORE=$M3C_FILES
m3c_upload "$ADMIN" "m3 bad" 999999
expect_status 400 "upload with a job that does not exist"
expect_jq '.error == "No such job"' "the refusal says No such job"
m3c_upload "$ADMIN" "m3 bad" abc
expect_status 400 "upload with a job id that is not a number"
m3c_count
expect_eq "$M3C_COUNT" "$M3C_BEFORE" "the photo count is unchanged after the refused uploads"
m3c_files
expect_eq "$M3C_FILES" "$M3C_FILES_BEFORE" "the refused uploads left no files behind"

m3c_upload "$ADMIN" "M3KITCHEN"
expect_status 201 "admin uploads a second photo with no job"
expect_jq '.created[0].tags == "m3kitchen"' "second photo tags are lowercased"
expect_jq '.created[0] | has("jobId") and .jobId == null' "a photo with no job has jobId null for a jobs.view holder"
M3C_P2=$(jqr '.created[0].id')

echo "--- tag counts ---"
req GET /api/photos/tags "$SHOW"
expect_status 200 "show GET /api/photos/tags"
expect_jq 'any(.[]; .tag == "m3kitchen" and .count == 2)' "m3kitchen is counted for both photos"
expect_jq 'any(.[]; .tag == "m3 oak" and .count == 1)' "m3 oak is counted once"
expect_jq 'all(.[]; .tag == (.tag | ascii_downcase))' "no mixed-case tag is listed"

echo "--- the showroom never sees the job ---"
req GET /api/photos "$SHOW"
expect_status 200 "show GET /api/photos"
expect_jq 'length >= 2' "show lists the photos"
expect_jq 'all(.[]; (has("jobId") or has("jobName")) | not)' "show sees no jobId or jobName"
expect_jq 'all(.[]; keys == ["createdAt","height","id","tags","thumbUrl","url","width","wip"])' "show sees exactly the photo shape, with wip (0.2.56)"
req GET /api/photos "$DPM"
expect_status 200 "dpm GET /api/photos"
expect_jq "map(select(.id == $M3C_P1)) | .[0] | .jobId == $M3C_JOB and .jobName == \"CI M3 Photo Job\"" "dpm sees the linked photo's job"
req GET "/api/photos?jobId=$M3C_JOB" "$DPM"
expect_status 200 "dpm GET /api/photos?jobId="
expect_jq "length == 1 and .[0].id == $M3C_P1" "the job filter returns exactly the linked photo"
req GET "/api/photos?jobId=$M3C_JOB" "$SHOW"
expect_status 403 "show GET /api/photos?jobId="
req GET "/api/photos?jobId=abc" "$DPM"
expect_status 400 "dpm GET /api/photos?jobId=abc"
req GET "/api/photos?jobId=999999" "$DPM"
expect_status 200 "dpm GET /api/photos?jobId= for a job with no photos"
expect_jq 'length == 0' "a job with no photos lists none"

echo "--- editing the link and the tags ---"
req PATCH "/api/photos/$M3C_P1" "$DPM" '{"jobId":null}'
expect_status 200 "dpm clears the job"
expect_jq 'has("jobId") and .jobId == null and .jobName == null' "the job is cleared"
req PATCH "/api/photos/$M3C_P1" "$DPM" "{\"jobId\":$M3C_JOB}"
expect_status 200 "dpm links the job again"
expect_jq ".jobId == $M3C_JOB and .jobName == \"CI M3 Photo Job\"" "the job is linked again"
req PATCH "/api/photos/$M3C_P1" "$DPM" '{"jobId":999999}'
expect_status 400 "dpm links a job that does not exist"
req PATCH "/api/photos/$M3C_P1" "$DPM" '{"tags":"B, a, b"}'
expect_status 200 "dpm edits the tags"
expect_jq '.tags == "b, a"' "edited tags are tidied"
req PATCH "/api/photos/$M3C_P1" "$SHOW" '{"tags":"m3 show"}'
expect_status 403 "show PATCH /api/photos/:id"
req PATCH "/api/photos/$M3C_P1" "$SCHED" '{"tags":"m3 sched"}'
expect_status 403 "sched PATCH /api/photos/:id"
req PATCH "/api/photos/999999" "$DPM" '{"tags":"x"}'
expect_status 404 "dpm PATCH a photo that does not exist"

echo "--- finished or WIP (0.2.56) ---"
req GET /api/photos "$SHOW"
expect_jq "map(select(.id == $M3C_P1 or .id == $M3C_P2)) | length == 2 and all(.[]; .wip == false)" "a photo uploaded without wip is finished"
req PATCH "/api/photos/$M3C_P2" "$DPM" '{"wip":true}'
expect_status 200 "dpm marks a photo WIP"
expect_jq '.wip == true and .tags == "m3kitchen"' "it is WIP and its tags are kept"
req PATCH "/api/photos/$M3C_P2" "$DPM" '{"tags":"m3kitchen, m3 wip"}'
expect_jq '.wip == true' "a tag edit keeps it WIP"
req PATCH "/api/photos/$M3C_P2" "$DPM" '{"wip":1}'
expect_status 400 "wip must be true or false"
req PATCH "/api/photos/$M3C_P2" "$SHOW" '{"wip":false}'
expect_status 403 "show can't change wip"
audit_total photo.wip
expect_eq "$AUDIT_TOTAL" "1" "one photo.wip audit row"
m3c_files
M3C_FILES_BEFORE=$M3C_FILES
for m3c_wip in 1 yes; do
  STATUS=$(curl -s -o "$BODY_FILE" -w '%{http_code}' -H "Origin: $REQ_ORIGIN" -b "$ADMIN" \
    -F "photos=@$WORK/test.png;type=image/png" -F "tags=m3 wip" -F "wip=$m3c_wip" "$BASE/api/photos")
  BODY=$(cat "$BODY_FILE")
  LAST_REQ="POST /api/photos wip=$m3c_wip"
  if [ "$m3c_wip" = 1 ]; then
    expect_status 201 "upload as WIP"
    expect_jq '.created[0].wip == true' "the upload is WIP"
    req DELETE "/api/photos/$(jqr '.created[0].id')" "$ADMIN"
    expect_status 204 "delete the WIP upload"
    sleep 1
  else
    expect_status 400 "upload with a bad wip"
  fi
done
m3c_files
expect_eq "$M3C_FILES" "$M3C_FILES_BEFORE" "the refused upload left no files behind"

echo "--- photos.admin without jobs.view cannot touch jobs ---"
create_user m3cphoto "CI M3 Photo Admin" 'M3c-Passw0rd-1' showroom
M3C_USER=$CREATED_ID
req PUT "/api/users/$M3C_USER/overrides/photos.admin" "$ADMIN" '{"effect":"grant"}'
expect_status 200 "admin grants photos.admin to the m3cphoto user"
M3C_JAR="$WORK/jar-m3cphoto"
new_jar "$M3C_JAR"
login "$M3C_JAR" m3cphoto 'M3c-Passw0rd-1'
expect_status 200 "login m3cphoto"
own_password "$M3C_JAR" 'M3c-Passw0rd-1' 'M3c-Passw0rd-2'
m3c_count
M3C_BEFORE=$M3C_COUNT
m3c_files
M3C_FILES_BEFORE=$M3C_FILES
m3c_upload "$M3C_JAR" "m3 nojob" "$M3C_JOB"
expect_status 403 "upload with a job id and no jobs.view"
m3c_count
expect_eq "$M3C_COUNT" "$M3C_BEFORE" "the photo count is unchanged after the forbidden upload"
m3c_files
expect_eq "$M3C_FILES" "$M3C_FILES_BEFORE" "the forbidden upload left no files behind"
m3c_upload "$M3C_JAR" "m3 nojob"
expect_status 201 "the same user uploads with no job"
expect_jq '.created[0] | (has("jobId") or has("jobName")) | not' "the upload response has no job keys without jobs.view"
M3C_P3=$(jqr '.created[0].id')
req PATCH "/api/photos/$M3C_P3" "$M3C_JAR" "{\"jobId\":$M3C_JOB}"
expect_status 403 "PATCH jobId without jobs.view"
req PATCH "/api/photos/$M3C_P3" "$M3C_JAR" '{"tags":"m3 nojob, m3 edited"}'
expect_status 200 "PATCH tags without jobs.view"
expect_jq '(has("jobId") or has("jobName")) | not' "the PATCH response has no job keys without jobs.view"

echo "--- many photos at once (0.2.60) ---"
# m3c_audit ACTION VAR: sets VAR to the number of audit rows for ACTION.
m3c_audit() {
  audit_total "$1"
  printf -v "$2" '%s' "$AUDIT_TOTAL"
}
M3C_IDS="$M3C_P1,$M3C_P2,$M3C_P3"
m3c_audit photo.wip M3C_WIP_ROWS
req POST /api/photos/bulk "$DPM" "{\"ids\":[$M3C_IDS],\"set\":{\"wip\":true}}"
expect_status 200 "dpm marks three photos WIP at once"
expect_jq '.changed == 2 and (.photos | length == 3 and all(.[]; .wip == true))' "two changed, one was WIP already, all three are WIP"
audit_total photo.wip
expect_eq "$AUDIT_TOTAL" "$((M3C_WIP_ROWS + 2))" "one photo.wip audit row for each photo that changed"

m3c_audit photo.tags M3C_TAG_ROWS
req POST /api/photos/bulk "$DPM" "{\"ids\":[$M3C_P1,$M3C_P2,$M3C_P2],\"set\":{\"addTag\":\" M3 Bulk \"}}"
expect_status 200 "dpm adds a tag to two photos, one named twice"
expect_jq ".changed == 2 and (.photos | map({id, tags})) == [{id: $M3C_P1, tags: \"b, a, m3 bulk\"}, {id: $M3C_P2, tags: \"m3kitchen, m3 wip, m3 bulk\"}]" "the tidied tag goes after the tags already there"
req POST /api/photos/bulk "$DPM" "{\"ids\":[$M3C_P1],\"set\":{\"addTag\":\"m3 bulk\"}}"
expect_jq '.changed == 0 and .photos[0].tags == "b, a, m3 bulk"' "a tag it already has changes nothing"
audit_total photo.tags
expect_eq "$AUDIT_TOTAL" "$((M3C_TAG_ROWS + 2))" "one photo.tags audit row for each photo that changed"

m3c_audit photo.link M3C_LINK_ROWS
req POST /api/photos/bulk "$DPM" "{\"ids\":[$M3C_P1,$M3C_P2],\"set\":{\"jobId\":$M3C_JOB}}"
expect_status 200 "dpm links two photos to a job"
expect_jq ".changed == 1 and (.photos | all(.[]; .jobId == $M3C_JOB and .jobName == \"CI M3 Photo Job\"))" "both are on the job; one was already"
req POST /api/photos/bulk "$DPM" "{\"ids\":[$M3C_P2],\"set\":{\"jobId\":null}}"
expect_jq '.changed == 1 and .photos[0].jobId == null' "the job link comes off again"
audit_total photo.link
expect_eq "$AUDIT_TOTAL" "$((M3C_LINK_ROWS + 2))" "one photo.link audit row for each photo that changed"

# Every refusal, then proof that none of them changed anything.
m3c_audit photo. M3C_ALL_ROWS
req POST /api/photos/bulk "$DPM" "{\"ids\":[$M3C_IDS],\"set\":{\"wip\":false,\"addTag\":\"m3 two\"}}"
expect_status 400 "two things at once are refused"
for m3c_set in '{}' '{"tags":"m3 x"}' '{"review":"approved"}' '{"wip":1}' '{"addTag":" , "}' '{"jobId":999999}'; do
  req POST /api/photos/bulk "$DPM" "{\"ids\":[$M3C_IDS],\"set\":$m3c_set}"
  expect_status 400 "bulk set $m3c_set"
done
req POST /api/photos/bulk "$DPM" "{\"ids\":[$M3C_IDS,999999],\"set\":{\"wip\":false}}"
expect_status 404 "an unknown id refuses the whole request"
req POST /api/photos/bulk "$DPM" '{"ids":[],"set":{"wip":false}}'
expect_status 400 "no ids"
req POST /api/photos/bulk "$DPM" "{\"ids\":[$(seq -s, 1 501)],\"set\":{\"wip\":false}}"
expect_status 400 "more than 500 ids"
req POST /api/photos/bulk "$SHOW" "{\"ids\":[$M3C_IDS],\"set\":{\"wip\":false}}"
expect_status 403 "show can't change many photos"
req POST /api/photos/bulk "$SCHED" "{\"ids\":[$M3C_IDS],\"set\":{\"wip\":false}}"
expect_status 403 "sched can't change many photos"
req POST /api/photos/bulk "$M3C_JAR" "{\"ids\":[$M3C_P3],\"set\":{\"jobId\":$M3C_JOB}}"
expect_status 403 "bulk jobId without jobs.view"
audit_total photo.
expect_eq "$AUDIT_TOTAL" "$M3C_ALL_ROWS" "the refused requests left no audit rows"
req GET /api/photos "$DPM"
expect_jq "map(select(.id == $M3C_P1 or .id == $M3C_P2 or .id == $M3C_P3)) | length == 3 and all(.[]; .wip == true)" "the refused requests changed no photo"
req POST /api/photos/bulk "$M3C_JAR" "{\"ids\":[$M3C_P3],\"set\":{\"wip\":false}}"
expect_status 200 "photos.admin without jobs.view marks one Finished"
expect_jq '.photos[0] | .wip == false and ((has("jobId") or has("jobName") or has("review")) | not)' "and is sent no job or approval details"

echo "--- a waiting photo stays off search (0.2.60) ---"
STATUS=$(curl -s -o "$BODY_FILE" -w '%{http_code}' -H "Origin: $REQ_ORIGIN" -b "$ADMIN" \
  -F "photos=@$WORK/test.png;type=image/png" -F "tags=m3 waits" -F "jobId=$M3C_JOB" -F "source=job" "$BASE/api/photos")
BODY=$(cat "$BODY_FILE")
LAST_REQ="POST /api/photos source=job"
expect_status 201 "a photo from the job page waits for approval"
M3C_P4=$(jqr '.created[0].id')
for m3c_set in '{"wip":false}' '{"addTag":"m3 still waits"}' '{"jobId":null}'; do
  req POST /api/photos/bulk "$ADMIN" "{\"ids\":[$M3C_P4],\"set\":$m3c_set}"
  expect_status 200 "bulk $m3c_set on a waiting photo"
  expect_jq '.changed == 1 and .photos[0].review == "pending"' "it changed and still waits"
done
req GET /api/photos "$ADMIN"
expect_jq "any(.[]; .id == $M3C_P4) | not" "the library doesn't show it"
req GET /api/photos "$SHOW"
expect_jq "any(.[]; .id == $M3C_P4) | not" "nor does the showroom's search"
req DELETE "/api/photos/$M3C_P4" "$ADMIN"
expect_status 204 "delete the waiting photo"

echo "--- delete many photos at once (0.2.61) ---"
m3c_files
M3C_FILES_BEFORE=$M3C_FILES
m3c_upload "$ADMIN" "m3 gone" "$M3C_JOB"
M3C_D1=$(jqr '.created[0].id')
m3c_upload "$ADMIN" "m3 gone"
M3C_D2=$(jqr '.created[0].id')
m3c_files
M3C_FILES_FULL=$M3C_FILES
expect_eq "$M3C_FILES_FULL" "$((M3C_FILES_BEFORE + 4))" "two photos, each with its thumbnail"
m3c_audit photo.delete M3C_DEL_ROWS
for jar in "$SHOW" "$SCHED" "$ACCT"; do
  req POST /api/photos/bulk-delete "$jar" "{\"ids\":[$M3C_D1,$M3C_D2]}"
  expect_status 403 "no photos.admin: bulk delete"
done
for m3c_body in '{}' '{"ids":[]}' '{"ids":["1"]}' "{\"ids\":$M3C_D1}" "{\"ids\":[$(seq -s, 1 501)]}"; do
  req POST /api/photos/bulk-delete "$DPM" "$m3c_body"
  expect_status 400 "bulk delete ${m3c_body:0:30}"
done
req POST /api/photos/bulk-delete "$DPM" "{\"ids\":[$M3C_D1,$M3C_D2,999999]}"
expect_status 404 "an unknown id refuses the whole delete"
sleep 1
m3c_files
expect_eq "$M3C_FILES" "$M3C_FILES_FULL" "no file was removed"
audit_total photo.delete
expect_eq "$AUDIT_TOTAL" "$M3C_DEL_ROWS" "and no audit row was written"
req GET /api/photos "$DPM"
expect_jq "map(select(.id == $M3C_D1 or .id == $M3C_D2)) | length == 2" "both photos are still there"
req POST /api/photos/bulk-delete "$DPM" "{\"ids\":[$M3C_D1,$M3C_D2,$M3C_D2]}"
expect_status 200 "dpm deletes two photos, one named twice"
expect_jq '.deleted == 2' "two deleted"
req GET /api/photos "$DPM"
expect_jq "map(select(.id == $M3C_D1 or .id == $M3C_D2)) | length == 0" "both are gone"
audit_total photo.delete
expect_eq "$AUDIT_TOTAL" "$((M3C_DEL_ROWS + 2))" "one photo.delete audit row for each"
req GET "/api/audit?action=photo.delete&limit=2" "$ADMIN"
expect_jq "[.rows[] | {id: .entityId, job: .before.jobId, tags: .before.tags}] | sort_by(.id | tonumber) == [{id: \"$M3C_D1\", job: $M3C_JOB, tags: \"m3 gone\"}, {id: \"$M3C_D2\", job: null, tags: \"m3 gone\"}]" "saying what each photo was"
sleep 1
m3c_files
expect_eq "$M3C_FILES" "$M3C_FILES_BEFORE" "and their files went too"

echo "--- the Photos page opens with photos.admin alone (0.2.61) ---"
req PUT "/api/users/$M3C_USER/overrides/photos.search" "$ADMIN" '{"effect":"revoke"}'
expect_status 200 "admin takes photos.search from the m3cphoto user"
req GET /search.html "$M3C_JAR"
expect_status 200 "photos.admin without photos.search GET /search.html"
case $BODY in *'data-tab="approve"'*) ok ;; *) fail "it isn't the Photos page" ;; esac

echo "--- audit rows ---"
audit_total photo.upload
[ "$AUDIT_TOTAL" -ge 3 ] || fail "expected at least 3 photo.upload audit rows, got $AUDIT_TOTAL"
ok
audit_total photo.tags
[ "$AUDIT_TOTAL" -ge 2 ] || fail "expected at least 2 photo.tags audit rows, got $AUDIT_TOTAL"
ok
audit_total photo.link
[ "$AUDIT_TOTAL" -ge 2 ] || fail "expected at least 2 photo.link audit rows, got $AUDIT_TOTAL"
ok

echo "--- delete ---"
for p in "$M3C_P1" "$M3C_P2" "$M3C_P3"; do
  req DELETE "/api/photos/$p" "$ADMIN"
  expect_status 204 "admin deletes photo $p"
done
req DELETE "/api/photos/$M3C_P1" "$ADMIN"
expect_status 404 "deleting a photo twice"
audit_total photo.delete
[ "$AUDIT_TOTAL" -ge 3 ] || fail "expected at least 3 photo.delete audit rows, got $AUDIT_TOTAL"
ok
m3c_count
expect_eq "$M3C_COUNT" "$M3C_BASE" "the photo count is back to where it started"
req GET /api/photos/tags "$ADMIN"
expect_status 200 "GET /api/photos/tags after the deletes"
expect_jq 'all(.[]; (.tag | contains("m3")) | not)' "the deleted photos' tags are no longer counted"
