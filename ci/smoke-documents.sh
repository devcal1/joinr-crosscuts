# Admin > Documents smoke (0.2.48, migration 084, docs/plans/documents-plan.md): /api/documents folders
# and documents (accounts.view for everything), uploads through the private file store, the file route's
# access, soft removal taking the file with it, the audit rows and the expiry bell (one per expiry date,
# to the uploader and the admins). Sourced by ci/smoke.sh after the employees suite, so it shares that
# script's helpers (step, req, expect_status, expect_jq, expect_eq, jqr, fail, ok) and the cookie jars
# ($ADMIN $ACCT $WSHOP $SHOW). No shebang and no `set`: the caller owns both. It does not assume a
# pristine database: its names carry a run tag and it checks only its own rows.

# ============================================================================
step "documents. folders, documents, files, expiry bell"
# ============================================================================

DOC_TAG=$(date +%s)
DOC_TODAY=$(TZ=Australia/Sydney date +%F)
DOC_M5=$(date -u -d "$DOC_TODAY -5 days" +%F)
DOC_P5=$(date -u -d "$DOC_TODAY +5 days" +%F)
DOC_P10=$(date -u -d "$DOC_TODAY +10 days" +%F)
DOC_P90=$(date -u -d "$DOC_TODAY +90 days" +%F)
DOC_PDF="$WORK/doc-test.pdf"
DOC_PDF2="$WORK/doc-test2.pdf"
printf '%%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%%%EOF\n' >"$DOC_PDF"
printf '%%PDF-1.4\n%% second file\ntrailer<<>>\n%%%%EOF\n' >"$DOC_PDF2"
printf 'not a pdf at all' >"$WORK/doc-fake.pdf"

# doc_send METHOD PATH JAR FILE FIELD... : a multipart request with one file (or none, FILE empty).
doc_send() {
  local method=$1 path=$2 jar=$3 file=$4
  shift 4
  local -a args=(-s -o "$BODY_FILE" -D "$HDR_FILE" -w '%{http_code}' -X "$method" -H "Origin: $REQ_ORIGIN" -b "$jar" -c "$jar")
  if [ -n "$file" ]; then args+=(-F "file=@$file;type=application/octet-stream"); fi
  local f
  for f in "$@"; do args+=(--form-string "$f"); done
  LAST_REQ="$method $path"
  STATUS=$(curl "${args[@]}" "$BASE$path")
  BODY=$(cat "$BODY_FILE")
}

echo "--- access ---"
req GET /api/documents ""
expect_status 401 "logged out GET /api/documents"
for jar in "$WSHOP" "$SHOW"; do
  req GET /api/documents "$jar"
  expect_status 403 "no accounts.view: GET /api/documents"
  req POST /api/documents/folders "$jar" "{\"name\":\"nope $DOC_TAG\"}"
  expect_status 403 "no accounts.view: POST folder"
  doc_send POST /api/documents "$jar" "$DOC_PDF" "title=nope" "folderId=1"
  expect_status 403 "no accounts.view: POST document"
  req DELETE /api/documents/1 "$jar"
  expect_status 403 "no accounts.view: DELETE document"
done
req GET /api/documents "$ACCT"
expect_status 200 "Accounts (accounts.view) GET /api/documents"
req GET /api/documents "$ADMIN"
expect_status 200 "admin GET /api/documents"

echo "--- folders ---"
req POST /api/documents/folders "$ACCT" '{"name":"   "}'
expect_status 400 "a blank folder name is refused"
req POST /api/documents/folders "$ACCT" "{\"name\":\"Insurance $DOC_TAG\"}"
expect_status 201 "create a folder"
DOC_F1=$(jqr '.id')
req POST /api/documents/folders "$ACCT" "{\"name\":\"  insurance $DOC_TAG \"}"
expect_status 400 "the same name in another case is refused"
req POST /api/documents/folders "$ACCT" "{\"name\":\"Licences $DOC_TAG\"}"
expect_status 201 "create a second folder"
DOC_F2=$(jqr '.id')
req PATCH "/api/documents/folders/$DOC_F2" "$ACCT" "{\"name\":\"INSURANCE $DOC_TAG\"}"
expect_status 400 "renaming onto an existing name is refused"
req PATCH "/api/documents/folders/$DOC_F2" "$ACCT" "{\"name\":\"Licences and permits $DOC_TAG\"}"
expect_status 200 "rename a folder"
req PATCH "/api/documents/folders/999999" "$ACCT" '{"name":"x"}'
expect_status 404 "rename an unknown folder"

echo "--- documents ---"
doc_send POST /api/documents "$ACCT" "$DOC_PDF" "title=Policy $DOC_TAG" "folderId=$DOC_F1" "notes=Public liability" "expiry=$DOC_P90"
expect_status 201 "upload a PDF"
DOC_D1=$(jqr '.id')
DOC_FILE1=$(jqr '.file.id')
expect_jq ".title == \"Policy $DOC_TAG\" and .folderId == $DOC_F1 and .expiry == \"$DOC_P90\" and .expiryState == \"ok\" and .file.mime == \"application/pdf\"" "the document shows what was sent"
doc_send POST /api/documents "$ACCT" "$DOC_PDF" "title=" "folderId=$DOC_F1"
expect_status 400 "a blank title is refused"
doc_send POST /api/documents "$ACCT" "$DOC_PDF" "title=x" "folderId=999999"
expect_status 400 "an unknown folder is refused"
doc_send POST /api/documents "$ACCT" "$DOC_PDF" "title=x" "folderId=$DOC_F1" "expiry=2026-13-45"
expect_status 400 "a bad expiry date is refused"
doc_send POST /api/documents "$ACCT" "$WORK/doc-fake.pdf" "title=x" "folderId=$DOC_F1"
expect_status 400 "a text file wearing a .pdf name is refused"
doc_send POST /api/documents "$ACCT" "" "title=x" "folderId=$DOC_F1"
expect_status 400 "no file is refused"

req GET /api/documents "$ADMIN"
expect_jq "[.folders[] | select(.id == $DOC_F1)][0].documents | length == 1" "the list has the document in its folder"
expect_jq "[.folders[] | select(.id == $DOC_F2)][0].name == \"Licences and permits $DOC_TAG\"" "the renamed folder is listed"

echo "--- download ---"
req GET "/api/files/$DOC_FILE1" "$ADMIN"
expect_status 200 "admin downloads the file"
req GET "/api/files/$DOC_FILE1" "$ACCT"
expect_status 200 "Accounts downloads the file"
req GET "/api/files/$DOC_FILE1" "$WSHOP"
expect_status 404 "a user without accounts.view can't reach the file"
req GET "/api/files/$DOC_FILE1" ""
expect_status 401 "logged out can't reach the file"

echo "--- folder removal ---"
req DELETE "/api/documents/folders/$DOC_F1" "$ACCT"
expect_status 400 "a folder with a live document can't be removed"
expect_jq '.error | test("still has")' "with a clear message"

echo "--- edit, replace ---"
req PATCH "/api/documents/$DOC_D1" "$ACCT" "{\"title\":\"Policy renewed $DOC_TAG\",\"notes\":\"New insurer\",\"folderId\":$DOC_F2,\"expiry\":\"$DOC_P90\"}"
expect_status 200 "edit title, notes and folder"
expect_jq ".title == \"Policy renewed $DOC_TAG\" and .notes == \"New insurer\" and .folderId == $DOC_F2" "the edit shows"
req PATCH "/api/documents/$DOC_D1" "$ACCT" '{}'
expect_status 400 "an empty edit is refused"
req PATCH "/api/documents/$DOC_D1" "$ACCT" '{"folderId":999999}'
expect_status 400 "moving to an unknown folder is refused"
doc_send POST "/api/documents/$DOC_D1/file" "$ACCT" "$DOC_PDF2"
expect_status 200 "replace the file"
DOC_FILE2=$(jqr '.file.id')
[ "$DOC_FILE2" != "$DOC_FILE1" ] && ok "the replacement is a new file" || fail "replacement kept the old file id"
req GET "/api/files/$DOC_FILE1" "$ADMIN"
expect_status 404 "the old file is gone"
req GET "/api/files/$DOC_FILE2" "$ADMIN"
expect_status 200 "the new file downloads"
doc_send POST "/api/documents/$DOC_D1/file" "$ACCT" "$WORK/doc-fake.pdf"
expect_status 400 "a bad replacement is refused"
req GET "/api/files/$DOC_FILE2" "$ADMIN"
expect_status 200 "and the file is still there"

echo "--- expiry display and bell ---"
doc_send POST /api/documents "$ACCT" "$DOC_PDF" "title=Soon $DOC_TAG" "folderId=$DOC_F1" "expiry=$DOC_P10"
expect_status 201 "upload one expiring in 10 days"
DOC_D2=$(jqr '.id')
expect_jq '.expiryState == "soon" and .expiryDays == 10' "it shows as soon, 10 days"
doc_send POST /api/documents "$ACCT" "$DOC_PDF" "title=Past $DOC_TAG" "folderId=$DOC_F1" "expiry=$DOC_M5"
expect_status 201 "upload one expired 5 days ago"
DOC_D3=$(jqr '.id')
expect_jq '.expiryState == "out" and .expiryDays == -5' "it shows as expired"
doc_send POST /api/documents "$ACCT" "$DOC_PDF" "title=Plain $DOC_TAG" "folderId=$DOC_F1"
expect_status 201 "upload one with no expiry"
expect_jq '.expiryState == "none" and .expiry == null' "it shows nothing"

req POST /api/followup/sweep "$ACCT" '{}'
expect_status 200 "run the accounts sweep"
expect_jq '.documentBells >= 2' "the sweep counts the two document bells"
doc_bells() { # JAR: that login's document bells carrying this run's tag, in BODY
  req GET "/api/notifications?limit=100" "$1"
  expect_status 200 "notifications"
}
for jar in "$ADMIN" "$ACCT"; do
  doc_bells "$jar"
  expect_jq "[.rows[] | select(.kind == \"document.expiry\" and (.title | contains(\"Soon $DOC_TAG\")))] | length == 1" "uploader and admin each have one bell for the 10 day document"
  expect_jq "[.rows[] | select(.kind == \"document.expiry\" and (.title | contains(\"Past $DOC_TAG\")))][0] | .link == \"/documents.html\" and (.title | startswith(\"Document expired\"))" "and one for the expired document, linking to the page"
  expect_jq "[.rows[] | select(.kind == \"document.expiry\" and (.title | contains(\"Plain $DOC_TAG\") or contains(\"Policy renewed $DOC_TAG\")))] | length == 0" "none for no expiry or a far one"
done
doc_bells "$WSHOP"
expect_jq "[.rows[] | select(.kind == \"document.expiry\" and (.title | contains(\"$DOC_TAG\")))] | length == 0" "a workshop login gets none"
req POST /api/followup/sweep "$ACCT" '{}'
expect_jq '.documentBells == 0' "a second sweep sends nothing"
doc_bells "$ADMIN"
expect_jq "[.rows[] | select(.kind == \"document.expiry\" and (.title | contains(\"$DOC_TAG\")))] | length == 2" "still two bells for the admin"
# Changing the expiry re-arms the bell.
req PATCH "/api/documents/$DOC_D2" "$ACCT" "{\"expiry\":\"$DOC_P5\"}"
expect_status 200 "move the 10 day expiry to 5 days"
req POST /api/followup/sweep "$ACCT" '{}'
expect_jq '.documentBells == 1' "the changed expiry bells again"
doc_bells "$ACCT"
expect_jq "[.rows[] | select(.kind == \"document.expiry\" and (.title | contains(\"Soon $DOC_TAG\")))] | length == 2" "the uploader has the second bell"
# A removed document is not belled.
req DELETE "/api/documents/$DOC_D2" "$ACCT"
expect_status 204 "remove the soon document"

echo "--- remove ---"
req DELETE "/api/documents/$DOC_D1" "$ACCT"
expect_status 204 "remove the first document"
req GET "/api/files/$DOC_FILE2" "$ADMIN"
expect_status 404 "its file now answers 404"
req DELETE "/api/documents/$DOC_D1" "$ACCT"
expect_status 404 "removing it again is 404"
req PATCH "/api/documents/$DOC_D1" "$ACCT" '{"title":"x"}'
expect_status 404 "editing a removed document is 404"
req GET /api/documents "$ADMIN"
expect_jq "[.folders[].documents[] | select(.id == $DOC_D1)] | length == 0" "it left the list"
req DELETE "/api/documents/$DOC_D3" "$ACCT"
expect_status 204 "remove the expired document"
req DELETE "/api/documents/folders/$DOC_F2" "$ACCT"
expect_status 204 "an emptied folder can be removed"
req DELETE "/api/documents/folders/$DOC_F1" "$ACCT"
expect_status 400 "the folder with the plain document still can't"
req POST /api/documents/folders "$ACCT" "{\"name\":\"Licences and permits $DOC_TAG\"}"
expect_status 201 "a removed folder's name can be used again"

echo "--- audit ---"
for act in doc_folder.create doc_folder.rename doc_folder.remove doc.create doc.update doc.replace_file doc.remove; do
  req GET "/api/audit?action=$act&limit=1" "$ADMIN"
  expect_status 200 "audit $act"
  expect_jq '.total >= 1' "an audit row for $act"
done

echo "Documents smoke test passed."
