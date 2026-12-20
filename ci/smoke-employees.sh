# Employees page smoke (0.2.28, migration 069, docs/plans/employees-plan.md and employees-contracts.md):
# /api/employees (the list, the file, details by section with the stale-stamp 409, bank accounts, masked
# sensitive numbers, reveal and print with their audit rows, qualifications with files, the settings list,
# the append-only admin log, documents), the 30 and 7 day bells, the Waiting on you line and the audit
# rules. Sourced by ci/smoke.sh after the stock orders suite, so it shares that script's helpers (step, req,
# expect_status, expect_jq, expect_eq, jqr, fail, ok, create_user, login, own_password) and the cookie jars
# ($ADMIN $ACCT $WSHOP $SHOW). No shebang and no `set`: the caller owns both. It does not assume a pristine
# database: its people carry a run tag and it checks only its own rows. Made-up names and numbers only
# (this repo is public): the TFN is 000 000 000, never a real person's.

# ============================================================================
step "employees. the Employees page, masked numbers, reveal, log, qualifications, documents, bells"
# ============================================================================

EMP_TAG=$(date +%s)
EMP_TODAY=$(TZ=Australia/Sydney date +%F)
EMP_YESTERDAY=$(date -u -d "$EMP_TODAY -1 day" +%F)
EMP_TOMORROW=$(date -u -d "$EMP_TODAY +1 day" +%F)
EMP_M5=$(date -u -d "$EMP_TODAY -5 days" +%F)
EMP_P10=$(date -u -d "$EMP_TODAY +10 days" +%F)
EMP_P20=$(date -u -d "$EMP_TODAY +20 days" +%F)
EMP_P25=$(date -u -d "$EMP_TODAY +25 days" +%F)
EMP_P200=$(date -u -d "$EMP_TODAY +200 days" +%F)
EMP_PNG="$WORK/emp-test.png"
# A one-pixel PNG for the file uploads, and a text file wearing a .png name.
printf '\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06\x00\x00\x00\x1f\x15\xc4\x89\x00\x00\x00\rIDATx\x9cc\xf8\xcf\xc0\x00\x00\x03\x01\x01\x00\xc9\xfe\x92\xef\x00\x00\x00\x00IEND\xaeB`\x82' >"$EMP_PNG"
printf 'not a picture at all' >"$WORK/emp-fake.png"

# emp_send METHOD PATH JAR FILE FIELD... : a multipart request with one file (or none, FILE empty) and
# --form-string fields. Sets STATUS and BODY as req does.
emp_send() {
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
# emp_audit_total QUERY: the total of the audit rows matching (read as the admin).
emp_audit_total() {
  req GET "/api/audit?$1&limit=1" "$ADMIN"
  expect_status 200 "GET /api/audit?$1"
  jqr '.total'
}
# emp_notes JAR: that login's bells, in BODY.
emp_notes() {
  req GET "/api/notifications?limit=100" "$1"
  expect_status 200 "notifications"
}
# emp_ondisk FILEID: "<exists under uploads/files> <files row not removed>".
emp_ondisk() {
  docker exec "$CONTAINER" node -e '
const D = require("better-sqlite3");
const fs = require("fs");
const d = new D("/data/db/photos.db", { readonly: true });
const r = d.prepare("SELECT stored_name, removed_at FROM files WHERE id = ?").get(Number(process.argv[1]));
d.close();
console.log(r ? fs.existsSync("/data/uploads/files/" + r.stored_name) + " " + (r.removed_at === null) : "nofile");' "$1" | tr -d '\r'
}

echo "--- access ---"
req GET /api/employees ""
expect_status 401 "logged out GET /api/employees"
req GET /api/employees "$WSHOP"
expect_status 403 "workshop GET /api/employees"
req GET /api/employees "$SHOW"
expect_status 403 "showroom GET /api/employees"
req GET /api/employees "$ACCT"
expect_status 200 "accounts GET /api/employees"
req GET /api/employees "$ADMIN"
expect_status 200 "admin GET /api/employees"
req GET /api/employees/qual-types "$WSHOP"
expect_status 403 "workshop GET qual-types"
req GET /api/employees/qual-types "$ACCT"
expect_status 200 "accounts GET qual-types"
expect_jq '[.types[].name] | (index("White card") != null) and (index("First aid") != null) and (index("Cert III Cabinet Making") != null)' "the seeded settings list"
for p in /employees.html /employeeprint.html; do
  req GET "$p" "$ADMIN"
  expect_status 200 "admin GET $p"
  req GET "$p" "$ACCT"
  expect_status 200 "accounts GET $p"
  req GET "$p" "$WSHOP"
  expect_status 403 "workshop GET $p"
done
req GET /shell/shell.js "$ACCT"
case $BODY in *'{ label: "People", href: "/employees.html", key: ["accounts.view", "users.admin"] }'*) ok ;; *) fail "the Admin menu has no People item" ;; esac

echo "--- People: files and logins are kept apart (0.2.61) ---"
# EMP_LG holds users.admin and nothing else: it manages logins and gets no employee data from any route.
create_user "emplg$EMP_TAG" "CI Logins $EMP_TAG" "Emp-Temp-Passw0rd" showroom
EMP_LG_ID=$CREATED_ID
req PATCH "/api/users/$EMP_LG_ID" "$ADMIN" '{"roles":[]}'
expect_status 200 "the logins-only user has no role"
req PUT "/api/users/$EMP_LG_ID/overrides/users.admin" "$ADMIN" '{"effect":"grant"}'
expect_status 200 "and is allowed users.admin"
expect_jq '.perms == ["users.admin"]' "which is all they hold"
EMP_LG="$WORK/emp-lg.jar"
login "$EMP_LG" "emplg$EMP_TAG" "Emp-Temp-Passw0rd"
expect_status 200 "the logins-only user signs in"
own_password "$EMP_LG" "Emp-Temp-Passw0rd" "Emp-Lg-Passw0rd-1"
req GET /employees.html "$EMP_LG"
expect_status 200 "People opens for users.admin alone"
req GET /api/users "$EMP_LG"
expect_status 200 "they read the logins"
req GET /api/users/meta "$EMP_LG"
expect_status 200 "and what a login can be given"
expect_jq '[.keys[] as $k | select([.keyNames[][$k] // empty | select(length > 0)] | length != 1) | $k] == []' "every permission key has one plain name (lib/permissions.js KEY_NAMES)"
expect_jq '([.keyNames[] | keys[]] | length) == (.keys | length)' "and no name is left over from a key that is gone"
req GET /employeeprint.html "$EMP_LG"
expect_status 403 "users.admin alone can't open the printed form"
for p in "" "?filter=all" /1 /1/log /1/documents /1/quals/1/file /1/documents/1 /qual-types "/lookalike?firstName=a&surname=b" /duplicates "/1/merge-preview?into=2"; do
  req GET "/api/employees$p" "$EMP_LG"
  expect_status 403 "users.admin alone GET /api/employees$p"
  expect_jq 'keys == ["error"]' "and is told nothing"
done
for p in "" /qual-types /not-duplicate /1/merge /1/archive /1/restore /1/reveal /1/print /1/quals /1/log /1/documents; do
  req POST "/api/employees$p" "$EMP_LG" '{}'
  expect_status 403 "users.admin alone POST /api/employees$p"
done
for p in /1/details /1/bank/0 /qual-types/1 /1/quals/1; do
  req PUT "/api/employees$p" "$EMP_LG" '{}'
  expect_status 403 "users.admin alone PUT /api/employees$p"
done
for p in /1/bank/1 /1/quals/1 /1/documents/1; do
  req DELETE "/api/employees$p" "$EMP_LG"
  expect_status 403 "users.admin alone DELETE /api/employees$p"
done
# Accounts reads files and gets nothing about a login.
for p in /api/users /api/users/meta; do
  req GET "$p" "$ACCT"
  expect_status 403 "accounts GET $p"
  expect_jq 'keys == ["error"]' "and is told nothing"
done
req GET "/api/employees?filter=all" "$ACCT"
expect_status 200 "accounts lists every file"
expect_jq '[.employees[] | keys[]] | unique == ["archived","baseName","finished","flags","id","mergedInto","name","onBoard","past","role","workerId"]' "a line says nothing about a login"
req GET /api/alarms "$ACCT"
expect_status 403 "accounts can't read the alarm slots"
# The old Users page is a part of People.
req GET "/users.html" "$ADMIN"
expect_status 302 "the old Users page forwards"
case $(tr -d '\r' <"$HDR_FILE") in *"/employees.html?filter=login"*) ok ;; *) fail "users.html doesn't forward to the people with a login" ;; esac
req GET "/users.html" "$ACCT"
expect_status 403 "the old address is still not for Accounts"
req GET /employees.js "$ADMIN"
case $BODY in *'location.replace("/settings.html" + location.hash)'*) ok ;; *) fail "an old /users.html#backups address no longer reaches Settings" ;; esac

echo "--- adding people ---"
EMP_WN="CI Emp Worker $EMP_TAG"
board_worker "$EMP_WN"
expect_status 201 "make a board worker"
EMP_W=$(jqr '.id')
# 0.2.34: every new board worker gets its pay row at once, so a worker with none (one typed on the
# Workers page before 0.2.34) is written straight into the database.
EMP_W2=$(docker exec "$CONTAINER" node -e '
const D = require("better-sqlite3");
const d = new D("/data/db/photos.db");
const i = d.prepare("INSERT INTO workers (name, hue, sort_order) VALUES (?, 200, 990)").run(process.argv[1]);
console.log(Number(i.lastInsertRowid));
d.close();' "CI Emp NoRow $EMP_TAG" | tr -d '\r') || fail "making a board worker with no pay row failed"
[ -n "$EMP_W2" ] || fail "no id for the board worker with no pay row"
ok
req POST /api/employees "$ACCT" "{\"workerId\":$EMP_W}"
expect_status 403 "accounts can't add an employee"
req POST /api/employees "$WSHOP" "{\"workerId\":$EMP_W}"
expect_status 403 "workshop can't add an employee"
req POST /api/employees "$ADMIN" '{"firstName":"Solo"}'
expect_status 400 "a pay-only person needs a surname"
req POST /api/employees "$ADMIN" '{"workerId":999999999}'
expect_status 404 "an unknown worker"
req POST /api/employees "$ADMIN" "{\"workerId\":$EMP_W}"
expect_status 201 "add the worker as an employee"
EMP_A=$(jqr '.id')
expect_jq '.id | type == "number"' "a numeric id"
req POST /api/employees "$ADMIN" "{\"workerId\":$EMP_W}"
expect_status 201 "adding the worker again finds the same row"
expect_eq "$(jqr '.id')" "$EMP_A" "the same id"
req POST /api/employees "$ADMIN" "{\"firstName\":\"Pat\",\"surname\":\"Emp$EMP_TAG\"}"
expect_status 201 "add a pay-only person"
EMP_B=$(jqr '.id')
req GET /api/employees/999999999 "$ACCT"
expect_status 404 "an unknown person"
req GET /api/employees/abc "$ACCT"
expect_status 404 "a bad id"

echo "--- the list ---"
req GET "/api/employees?q=$EMP_TAG" "$ACCT"
expect_status 200 "list filtered by the run tag"
expect_jq "[.employees[] | select(.id == $EMP_A or .id == $EMP_B)] | length == 2" "both people are on the Current list"
expect_jq "[.employees[] | select(.id == $EMP_A)][0] | (.name == \"$EMP_WN\") and .workerId == $EMP_W and (.flags | .expired == false and .dueSoon == false and .paperworkMissing == true) and .finished == null" "the board worker's row and flags"
expect_jq "[.employees[] | select(.id == $EMP_B)][0] | .workerId == null and (.flags.paperworkMissing == true)" "the pay-only row"
req GET "/api/employees?filter=bogus" "$ACCT"
expect_status 400 "an unknown filter"
req GET "/api/employees?q=$EMP_TAG&filter=all" "$ACCT"
expect_jq "[.employees[] | select(.id == $EMP_A)][0] | .past == false and .onBoard == true" "filter=all says who is past and who is on the board"
req GET "/api/employees?q=$EMP_TAG&filter=attention" "$ACCT"
expect_jq "[.employees[] | select(.id == $EMP_A)] | length == 1" "no tax file number: Needs attention"
req GET "/api/employees?q=$EMP_TAG&filter=past" "$ACCT"
expect_jq '.employees | length == 0' "nobody has finished yet"
# A board worker with no pay row is listed as w<id>, and the first write gives them a row.
req GET "/api/employees?q=NoRow+$EMP_TAG" "$ACCT"
expect_jq ".employees | length == 1 and .[0].id == \"w$EMP_W2\" and .[0].workerId == $EMP_W2" "a worker with no row is w<id>"
req GET "/api/employees/w$EMP_W2" "$ACCT"
expect_status 200 "GET the w<id> file"
expect_jq ".person.onBoard == true and .person.workerId == $EMP_W2 and .details.tfn.set == false and .updatedAt == null and (.bank | length) == 1" "an empty file"
req PUT "/api/employees/w$EMP_W2/details" "$ACCT" '{"section":"employee","values":{"role":"x"},"updatedAt":null}'
expect_status 403 "accounts can't write to a w<id> file"
req PUT "/api/employees/w$EMP_W2/details" "$ADMIN" '{"section":"employee","values":{"role":"Helper"},"updatedAt":null}'
expect_status 200 "an admin write makes the pay row"
expect_jq '.person.id | type == "number"' "the answer carries the new numeric id"
req GET "/api/employees?q=NoRow+$EMP_TAG" "$ACCT"
expect_jq ".employees[0].id | type == \"number\"" "the list now has the numeric id"

echo "--- details: sections, keep/clear/replace, 409 ---"
req PUT "/api/employees/$EMP_A/details" "$ADMIN" "{\"section\":\"employee\",\"values\":{\"firstName\":\"Cee\",\"surname\":\"Ci$EMP_TAG\",\"role\":\"Installer\",\"mobile\":\"0400 000 000\",\"dob\":\"1990-01-31\",\"commenced\":\"2020-02-03\",\"tfn\":\"000 000 000\"},\"updatedAt\":null}"
expect_status 200 "first save of the employee section"
expect_jq '.details.role == "Installer" and .details.dob == "1990-01-31" and .details.tfn == {"set":true,"last3":"000"} and .updatedAt != null' "saved, the TFN masked"
expect_jq ".person.firstName == \"Cee\" and .person.name == \"CI$EMP_TAG, Cee\"" "the names went to the pay person"
EMP_UP=$(jqr '.updatedAt')
req PUT "/api/employees/$EMP_A/details" "$ADMIN" '{"section":"employee","values":{"role":"Stale"},"updatedAt":null}'
expect_status 409 "a stale updatedAt"
expect_jq '.updatedAt != null' "the 409 says the current stamp"
req PUT "/api/employees/$EMP_A/details" "$ADMIN" '{"section":"employee","values":{"role":"Stale"}}'
expect_status 400 "updatedAt is required"
req PUT "/api/employees/$EMP_A/details" "$ACCT" "{\"section\":\"employee\",\"values\":{\"role\":\"x\"},\"updatedAt\":\"$EMP_UP\"}"
expect_status 403 "accounts can't edit details"
req PUT "/api/employees/$EMP_A/details" "$WSHOP" "{\"section\":\"employee\",\"values\":{\"role\":\"x\"},\"updatedAt\":\"$EMP_UP\"}"
expect_status 403 "workshop can't edit details"
req PUT "/api/employees/$EMP_A/details" "$ADMIN" "{\"section\":\"bogus\",\"values\":{\"role\":\"x\"},\"updatedAt\":\"$EMP_UP\"}"
expect_status 400 "an unknown section"
req PUT "/api/employees/$EMP_A/details" "$ADMIN" "{\"section\":\"employee\",\"values\":{\"nope\":\"x\"},\"updatedAt\":\"$EMP_UP\"}"
expect_status 400 "an unknown field"
req PUT "/api/employees/$EMP_A/details" "$ADMIN" "{\"section\":\"employee\",\"values\":{\"dob\":\"1990-02-30\"},\"updatedAt\":\"$EMP_UP\"}"
expect_status 400 "an impossible date"
req PUT "/api/employees/$EMP_A/details" "$ADMIN" "{\"section\":\"employment\",\"values\":{\"status\":\"boss\"},\"updatedAt\":\"$EMP_UP\"}"
expect_status 400 "an unknown status"
req PUT "/api/employees/$EMP_A/details" "$ADMIN" "{\"section\":\"employment\",\"values\":{\"ordinaryHours\":200},\"updatedAt\":\"$EMP_UP\"}"
expect_status 400 "too many ordinary hours"
EMP_LONG=$(head -c 2001 /dev/zero | tr '\0' x)
req PUT "/api/employees/$EMP_A/details" "$ADMIN" "{\"section\":\"comments\",\"values\":{\"comments\":\"$EMP_LONG\"},\"updatedAt\":\"$EMP_UP\"}"
expect_status 400 "comments over 2,000 characters"
EMP_LONG=$(head -c 201 /dev/zero | tr '\0' x)
req PUT "/api/employees/$EMP_A/details" "$ADMIN" "{\"section\":\"employee\",\"values\":{\"role\":\"$EMP_LONG\"},\"updatedAt\":\"$EMP_UP\"}"
expect_status 400 "a short field over 200 characters"
# The empty box keeps the stored value: an absent key and null both keep; "" clears; text replaces.
req PUT "/api/employees/$EMP_A/details" "$ADMIN" "{\"section\":\"employee\",\"values\":{\"role\":\"Lead installer\"},\"updatedAt\":\"$EMP_UP\"}"
expect_status 200 "save without the TFN key"
expect_jq '.details.tfn.set == true and .details.role == "Lead installer"' "an absent key keeps the TFN"
EMP_UP=$(jqr '.updatedAt')
req PUT "/api/employees/$EMP_A/details" "$ADMIN" "{\"section\":\"employee\",\"values\":{\"tfn\":null,\"mobile\":\"0411 111 111\"},\"updatedAt\":\"$EMP_UP\"}"
expect_status 200 "save with a null TFN"
expect_jq '.details.tfn.set == true and .details.mobile == "0411 111 111"' "null keeps the TFN"
EMP_UP=$(jqr '.updatedAt')
req POST "/api/employees/$EMP_A/reveal" "$ACCT" '{"field":"tfn"}'
expect_status 200 "accounts reveals the TFN"
expect_eq "$(jqr '.value')" "000 000 000" "the kept TFN"
req PUT "/api/employees/$EMP_A/details" "$ADMIN" "{\"section\":\"employee\",\"values\":{\"tfn\":\"111 222 333\"},\"updatedAt\":\"$EMP_UP\"}"
expect_status 200 "replace the TFN"
expect_jq '.details.tfn.last3 == "333"' "the new TFN, masked"
EMP_UP=$(jqr '.updatedAt')
req POST "/api/employees/$EMP_A/reveal" "$ADMIN" '{"field":"tfn"}'
expect_eq "$(jqr '.value')" "111 222 333" "the replaced TFN"
req PUT "/api/employees/$EMP_A/details" "$ADMIN" "{\"section\":\"employee\",\"values\":{\"tfn\":\"\"},\"updatedAt\":\"$EMP_UP\"}"
expect_status 200 "clear the TFN"
expect_jq '.details.tfn == {"set":false}' "a cleared TFN is {set:false}"
EMP_UP=$(jqr '.updatedAt')
req POST "/api/employees/$EMP_A/reveal" "$ADMIN" '{"field":"tfn"}'
expect_status 404 "revealing an empty value"
req PUT "/api/employees/$EMP_A/details" "$ADMIN" "{\"section\":\"employee\",\"values\":{\"tfn\":\"000 000 000\"},\"updatedAt\":\"$EMP_UP\"}"
expect_status 200 "put the made-up TFN back"
EMP_UP=$(jqr '.updatedAt')
req PUT "/api/employees/$EMP_A/details" "$ADMIN" "{\"section\":\"super\",\"values\":{\"superFund\":\"Made-up Super\",\"superMember\":\"MEM-123-781\",\"superUsi\":\"ABC0000AU\",\"superAbn\":\"11 222 333 444\"},\"updatedAt\":\"$EMP_UP\"}"
expect_status 200 "the super section"
expect_jq '.details.superMember == {"set":true,"last3":"781"} and .details.superFund == "Made-up Super"' "the member number is masked"
EMP_UP=$(jqr '.updatedAt')
req PUT "/api/employees/$EMP_A/details" "$ADMIN" "{\"section\":\"employment\",\"values\":{\"status\":\"full_time\",\"ordinaryHours\":38},\"updatedAt\":\"$EMP_UP\"}"
expect_status 200 "the employment section"
expect_jq '.details.status == "full_time" and .details.ordinaryHours == 38 and .details.payMethod == "EFT" and .details.payPeriod == "Fortnightly"' "status, hours and the form's defaults"
EMP_UP=$(jqr '.updatedAt')
req PUT "/api/employees/$EMP_A/details" "$ADMIN" "{\"section\":\"kin\",\"values\":{\"kinName\":\"Made Up\",\"kinRelationship\":\"Friend\",\"kinMobile\":\"0400 000 001\"},\"updatedAt\":\"$EMP_UP\"}"
expect_status 200 "the next of kin section"
EMP_UP=$(jqr '.updatedAt')
req PUT "/api/employees/$EMP_A/details" "$ADMIN" "{\"section\":\"emergency\",\"values\":{\"emgName\":\"Made Up Too\",\"emgPhone\":\"02 0000 0000\"},\"updatedAt\":\"$EMP_UP\"}"
expect_status 200 "the emergency contact section"
EMP_UP=$(jqr '.updatedAt')
req PUT "/api/employees/$EMP_A/details" "$ADMIN" "{\"section\":\"health\",\"values\":{\"health\":\"HEALTHSECRET$EMP_TAG back trouble\"},\"updatedAt\":\"$EMP_UP\"}"
expect_status 200 "the health section"
EMP_UP=$(jqr '.updatedAt')
req PUT "/api/employees/$EMP_A/details" "$ADMIN" "{\"section\":\"workcover\",\"values\":{\"workcover\":\"COVERSECRET$EMP_TAG claim\"},\"updatedAt\":\"$EMP_UP\"}"
expect_status 200 "the WorkCover section"
EMP_UP=$(jqr '.updatedAt')
req PUT "/api/employees/$EMP_A/details" "$ADMIN" "{\"section\":\"comments\",\"values\":{\"comments\":\"Made-up comment\"},\"updatedAt\":\"$EMP_UP\"}"
expect_status 200 "the comments section"
expect_jq '.details.kinName == "Made Up" and .details.emgName == "Made Up Too" and (.details.health | startswith("HEALTHSECRET")) and .details.comments == "Made-up comment"' "every section reads back"

echo "--- bank accounts ---"
req PUT "/api/employees/$EMP_A/bank/0" "$ACCT" '{"bankName":"x"}'
expect_status 403 "accounts can't edit the bank"
req PUT "/api/employees/$EMP_A/bank/0" "$ADMIN" '{"accountName":"C Ci","bankName":"Made-up Bank","branch":"Nowhere","bsb":"000-000","accountNumber":"123456781"}'
expect_status 200 "the main account"
expect_jq '.bank[0].slot == 0 and .bank[0].accountNumber == {"set":true,"last3":"781"} and .bank[0].bsb.last3 == "000" and (.bank | length) == 1' "the account number is masked"
req PUT "/api/employees/$EMP_A/bank/0" "$ADMIN" '{"amount":"$10"}'
expect_status 400 "no amount on the main account"
req PUT "/api/employees/$EMP_A/bank/0" "$ADMIN" '{"description":"x"}'
expect_status 400 "no description on the main account"
req PUT "/api/employees/$EMP_A/bank/0" "$ADMIN" '{"bankName":"Made-up Bank Two"}'
expect_status 200 "save the main account without its numbers"
req POST "/api/employees/$EMP_A/reveal" "$ACCT" '{"field":"bank.0.account_number"}'
expect_eq "$(jqr '.value')" "123456781" "the empty box kept the account number"
req PUT "/api/employees/$EMP_A/bank/3" "$ADMIN" '{"bankName":"x"}'
expect_status 400 "a fourth account slot"
req PUT "/api/employees/$EMP_A/bank/1" "$ADMIN" '{"accountName":"C Ci","bankName":"Made-up Savings","bsb":"111-111","accountNumber":"987654321","amount":"$200","description":"Savings"}'
expect_status 200 "other account 1"
req PUT "/api/employees/$EMP_A/bank/2" "$ADMIN" '{"accountName":"C Ci","bankName":"Made-up Loan","bsb":"222-222","accountNumber":"555555555","amount":"10%","description":"Loan"}'
expect_status 200 "other account 2"
expect_jq '(.bank | length) == 3 and .bank[1].amount == "$200" and .bank[2].description == "Loan" and .bank[1].accountNumber.last3 == "321"' "the main account and two others"
req DELETE "/api/employees/$EMP_A/bank/0" "$ADMIN"
expect_status 400 "the main account can't be removed"
req DELETE "/api/employees/$EMP_A/bank/2" "$ACCT"
expect_status 403 "accounts can't remove an account"
req DELETE "/api/employees/$EMP_A/bank/2" "$ADMIN"
expect_status 200 "remove other account 2"
expect_jq '(.bank | length) == 2' "two left"
req DELETE "/api/employees/$EMP_A/bank/2" "$ADMIN"
expect_status 404 "removing it again"
req POST "/api/employees/$EMP_A/reveal" "$ACCT" '{"field":"bank.1.bsb"}'
expect_eq "$(jqr '.value')" "111-111" "reveal another account's BSB"
req POST "/api/employees/$EMP_A/reveal" "$ACCT" '{"field":"bank.2.bsb"}'
expect_status 404 "revealing a removed account"

echo "--- sensitive numbers never leave masked, except through reveal and print ---"
req GET "/api/employees/$EMP_A" "$ACCT"
expect_status 200 "GET the file"
expect_jq '.details.tfn.last3 == "000" and .details.superMember.last3 == "781" and .bank[0].accountNumber.last3 == "781"' "masked in the file"
EMP_FILE_BODY=$BODY
req GET "/api/employees?q=$EMP_TAG" "$ACCT"
EMP_LIST_BODY=$BODY
for s in "000 000 000" "MEM-123-781" "123456781" "987654321" "111-111" "000-000"; do
  case $EMP_FILE_BODY$EMP_LIST_BODY in *"$s"*) fail "the full number '$s' appears in a file or list answer" ;; *) ok ;; esac
done
req GET "/api/employees/$EMP_A/log" "$ACCT"
case $BODY in *"123456781"*) fail "a number in the log answer" ;; *) ok ;; esac
req POST "/api/employees/$EMP_A/reveal" "$WSHOP" '{"field":"tfn"}'
expect_status 403 "workshop can't reveal"
req POST "/api/employees/$EMP_A/reveal" "" '{"field":"tfn"}'
expect_status 401 "logged out can't reveal"
req POST "/api/employees/$EMP_A/reveal" "$ACCT" '{"field":"role"}'
expect_status 400 "only the sensitive fields reveal"
req POST "/api/employees/$EMP_A/reveal" "$ACCT" '{"field":"bank.9.bsb"}'
expect_status 400 "a bad bank field"

echo "--- reveal and print are audited before they answer ---"
EMP_REV0=$(emp_audit_total "action=employee.reveal&entityType=employee&entityId=$EMP_A")
req POST "/api/employees/$EMP_A/reveal" "$ACCT" '{"field":"tfn"}'
expect_status 200 "accounts reveals the TFN again"
expect_eq "$(emp_audit_total "action=employee.reveal&entityType=employee&entityId=$EMP_A")" "$((EMP_REV0 + 1))" "one more reveal row"
req GET "/api/audit?action=employee.reveal&entityType=employee&entityId=$EMP_A&limit=1" "$ADMIN"
expect_jq '.rows[0].after.field == "tfn" and .rows[0].actorUserId != null' "the row names the field and who looked"
case $BODY in *"000 000 000"*) fail "the revealed number is in the audit row" ;; *) ok ;; esac
EMP_PR0=$(emp_audit_total "action=employee.print&entityType=employee&entityId=$EMP_A")
req POST "/api/employees/$EMP_A/print" "$WSHOP"
expect_status 403 "workshop can't print"
req POST "/api/employees/$EMP_A/print" "$ACCT"
expect_status 200 "accounts prints the file"
expect_jq '.details.tfn == "000 000 000" and .details.superMember == "MEM-123-781" and .bank[0].accountNumber == "123456781" and .bank[1].bsb == "111-111"' "print carries the full numbers"
expect_eq "$(emp_audit_total "action=employee.print&entityType=employee&entityId=$EMP_A")" "$((EMP_PR0 + 1))" "one print row"

echo "--- the audit log never holds a sensitive value ---"
req GET "/api/audit?entityType=employee&limit=500" "$ADMIN"
expect_status 200 "the audit rows for employees"
EMP_AUDIT=$BODY
for s in "000 000 000" "111 222 333" "MEM-123-781" "123456781" "987654321" "555555555" "111-111" "222-222" "000-000" "HEALTHSECRET" "COVERSECRET"; do
  case $EMP_AUDIT in *"$s"*) fail "'$s' appears in an audit row" ;; *) ok ;; esac
done
case $EMP_AUDIT in *"<changed>"*) ok ;; *) fail "the audit rows have no <changed> marks" ;; esac
expect_jq '[.rows[] | select(.action == "employee.details" or .action == "employee.bank")] | length >= 6' "details and bank audit rows exist"

echo "--- the audit rows are private to accounts.view ---"
create_user empaud "CI Emp Audit" "Tmp-Empaud-Passw0rd-1" showroom
EMP_AUD_ID=$CREATED_ID
EMP_AUDJ="$WORK/jar-empaud"
new_jar "$EMP_AUDJ"
login "$EMP_AUDJ" empaud "Tmp-Empaud-Passw0rd-1"; expect_status 200 "login empaud"
own_password "$EMP_AUDJ" "Tmp-Empaud-Passw0rd-1" "Empaud-Passw0rd-1"
req PUT "/api/users/$EMP_AUD_ID/overrides/audit.view" "$ADMIN" '{"effect":"grant"}'
expect_status 200 "grant audit.view to a login without accounts.view"
req GET "/api/audit?entityType=employee&limit=50" "$EMP_AUDJ"
expect_status 200 "that login reads the audit log"
expect_jq '.total == 0 and (.rows | length) == 0' "no employee rows for them"
req GET "/api/audit?limit=500" "$EMP_AUDJ"
expect_status 200 "that login reads the whole log"
case $BODY in *'"entityType":"employee"'*|*'"entityType": "employee"'*) fail "an employee row leaks in the whole log" ;; *) ok ;; esac
# 0.2.53: pay run, pay person (day notes included) and timesheet rows too.
expect_jq '[.rows[] | select(.entityType == "timesheet" or .entityType == "pay_person" or .entityType == "pay_run")] | length == 0' "no pay rows in the whole log"
for t in timesheet pay_person pay_run; do
  req GET "/api/audit?entityType=$t&limit=1" "$ADMIN"
  expect_jq '.total >= 1 and (.rows | length) == 1' "the admin reads $t rows"
  req GET "/api/audit?entityType=$t&limit=1" "$EMP_AUDJ"
  expect_status 200 "that login asks for $t rows"
  expect_jq '.total == 0 and (.rows | length) == 0' "no $t rows for them"
done
req GET /api/audit/actions "$ADMIN"
expect_jq 'any(.[]; startswith("payrun.")) and any(.[]; startswith("timesheet."))' "the admin's filter offers the pay actions"
req GET /api/audit/actions "$EMP_AUDJ"
expect_status 200 "that login reads the action names"
expect_jq 'any(.[]; startswith("payrun.") or startswith("timesheet.") or startswith("payperson.")) | not' "no pay actions in their filter"
req DELETE "/api/users/$EMP_AUD_ID/overrides/audit.view" "$ADMIN"
expect_status 200 "revoke it again"

echo "--- qualifications ---"
req GET "/api/employees/$EMP_B" "$ACCT"
expect_jq '[.quals[] | select(.held == false)] | length >= 6 and all(.state == "none")' "the list rows show as not held"
EMP_WC=$(jq -r '[.quals[] | select(.name == "White card")][0].typeId' <<<"$BODY")
EMP_FA=$(jq -r '[.quals[] | select(.name == "First aid")][0].typeId' <<<"$BODY")
EMP_FK=$(jq -r '[.quals[] | select(.name == "Forklift")][0].typeId' <<<"$BODY")
req POST "/api/employees/$EMP_A/quals" "$ACCT" "{\"typeId\":$EMP_WC,\"expiry\":\"$EMP_P25\"}"
expect_status 403 "accounts can't add a qualification"
req POST "/api/employees/$EMP_A/quals" "$ADMIN" "{\"typeId\":$EMP_WC,\"number\":\"WC-0001\",\"issued\":\"2020-01-01\",\"expiry\":\"$EMP_P25\",\"note\":\"Made-up\"}"
expect_status 201 "White card, expiring in 25 days"
EMP_Q1=$(jqr '.id')
expect_jq '.state == "soon" and .days == 25 and .held == true and .number == "WC-0001" and .file == null' "due soon"
req POST "/api/employees/$EMP_A/quals" "$ADMIN" "{\"typeId\":$EMP_WC,\"expiry\":\"$EMP_P200\"}"
expect_status 409 "a second live row for the same type"
req POST "/api/employees/$EMP_A/quals" "$ADMIN" "{\"typeId\":$EMP_FK,\"name\":\"Both\"}"
expect_status 400 "a type and a name together"
req POST "/api/employees/$EMP_A/quals" "$ADMIN" '{"number":"1"}'
expect_status 400 "neither a type nor a name"
req POST "/api/employees/$EMP_A/quals" "$ADMIN" '{"typeId":999999}'
expect_status 400 "an unknown type"
req POST "/api/employees/$EMP_A/quals" "$ADMIN" "{\"name\":\"Crane ticket\",\"noExpiry\":true,\"expiry\":\"$EMP_P25\"}"
expect_status 400 "no expiry together with a date"
req POST "/api/employees/$EMP_A/quals" "$ADMIN" '{"name":"Crane ticket","expiry":"2030-02-30"}'
expect_status 400 "an impossible expiry"
req POST "/api/employees/$EMP_A/quals" "$ADMIN" '{"name":"Crane ticket","noExpiry":true,"number":"CT-1"}'
expect_status 201 "an extra with no expiry"
EMP_Q2=$(jqr '.id')
expect_jq '.state == "ok" and .noExpiry == true and .expiry == null and .extra == true and .name == "Crane ticket"' "an extra, current"
emp_send POST "/api/employees/$EMP_A/quals" "$ADMIN" "$EMP_PNG" "typeId=$EMP_FA" "number=FA-9" "expiry=$EMP_M5"
expect_status 201 "First aid, expired, with a certificate photo"
EMP_Q3=$(jqr '.id')
expect_jq '.state == "out" and .days == -5 and .file.name != null and (.file.url | endswith("/file"))' "expired, with a file"
emp_send POST "/api/employees/$EMP_A/quals" "$ADMIN" "$WORK/emp-fake.png" "typeId=$EMP_FK" "expiry=$EMP_P200"
expect_status 400 "a file that isn't a picture"
req GET "/api/employees/$EMP_A" "$ACCT"
expect_jq '([.quals[] | select(.name == "Forklift")][0].held) == false' "the refused upload made no qualification"
expect_jq '([.quals[].extra] | . == sort) and ([.quals[] | select(.extra)][0].name == "Crane ticket")' "list rows first, then extras"
req GET "/api/employees/$EMP_A/quals/$EMP_Q3/file" "$ACCT"
expect_status 200 "accounts opens the certificate"
expect_eq "$(hdr content-type)" "image/png" "served as a PNG"
req GET "/api/employees/$EMP_A/quals/$EMP_Q3/file" "$WSHOP"
expect_status 403 "workshop can't open it"
req GET "/api/employees/$EMP_B/quals/$EMP_Q3/file" "$ACCT"
expect_status 404 "another person's file URL"
req GET "/api/employees/$EMP_A/quals/$EMP_Q1/file" "$ACCT"
expect_status 404 "a qualification with no file"
req PUT "/api/employees/$EMP_A/quals/$EMP_Q1" "$ACCT" "{\"expiry\":\"$EMP_P200\"}"
expect_status 403 "accounts can't edit a qualification"
req PUT "/api/employees/$EMP_A/quals/$EMP_Q1" "$ADMIN" "{\"typeId\":$EMP_FK}"
expect_status 400 "a type can't change"
req PUT "/api/employees/$EMP_A/quals/$EMP_Q1" "$ADMIN" "{\"expiry\":\"$EMP_P200\"}"
expect_status 200 "renew the White card"
expect_jq '.state == "ok" and .days == 200 and .number == "WC-0001"' "renewed, other fields kept"
req PUT "/api/employees/$EMP_A/quals/$EMP_Q1" "$ADMIN" "{\"expiry\":\"$EMP_P25\"}"
expect_status 200 "back to 25 days (for the bell checks)"
req PUT "/api/employees/$EMP_A/quals/$EMP_Q2" "$ADMIN" "{\"expiry\":\"$EMP_P200\"}"
expect_jq '.noExpiry == false and .state == "ok"' "a date turns No expiry off"
req PUT "/api/employees/$EMP_A/quals/$EMP_Q2" "$ADMIN" '{"noExpiry":true}'
expect_jq '.noExpiry == true and .expiry == null' "No expiry clears the date"
req GET "/api/employees?q=$EMP_TAG" "$ACCT"
expect_jq "[.employees[] | select(.id == $EMP_A)][0].flags | .expired == true and .dueSoon == true" "the list flags expired and due soon"
req GET "/api/employees?q=$EMP_TAG&filter=attention" "$ACCT"
expect_jq "[.employees[] | select(.id == $EMP_A)] | length == 1" "on Needs attention"
req DELETE "/api/employees/$EMP_A/quals/$EMP_Q2" "$ACCT"
expect_status 403 "accounts can't remove a qualification"
req DELETE "/api/employees/$EMP_A/quals/$EMP_Q2" "$ADMIN"
expect_status 204 "soft remove the extra"
req GET "/api/employees/$EMP_A" "$ACCT"
expect_jq '([.quals[] | select(.name == "Crane ticket")] | length) == 0' "the removed extra is gone from the file"
req DELETE "/api/employees/$EMP_A/quals/$EMP_Q2" "$ADMIN"
expect_status 404 "removing it twice"
req DELETE "/api/employees/$EMP_A/quals/$EMP_Q1" "$ADMIN"
expect_status 204 "remove the White card"
req POST "/api/employees/$EMP_A/quals" "$ADMIN" "{\"typeId\":$EMP_WC,\"number\":\"WC-0002\",\"expiry\":\"$EMP_P25\"}"
expect_status 201 "a removed type can be added again"
EMP_Q1=$(jqr '.id')

echo "--- the settings list ---"
EMP_TYPE="CI Licence $EMP_TAG"
req POST /api/employees/qual-types "$ACCT" "{\"name\":\"$EMP_TYPE\"}"
expect_status 403 "accounts can't add to the list"
req POST /api/employees/qual-types "$ADMIN" '{"name":""}'
expect_status 400 "an empty name"
req POST /api/employees/qual-types "$ADMIN" "{\"name\":\"$EMP_TYPE\"}"
expect_status 201 "add a qualification to the list"
EMP_T=$(jqr '.id')
req POST /api/employees/qual-types "$ADMIN" "{\"name\":\"$(printf '%s' "$EMP_TYPE" | tr 'A-Z' 'a-z')\"}"
expect_status 409 "a duplicate (any case)"
req PUT "/api/employees/qual-types/$EMP_T" "$ADMIN" '{"name":"White card"}'
expect_status 409 "renaming onto another name"
req PUT "/api/employees/qual-types/$EMP_T" "$ACCT" '{"name":"Nope"}'
expect_status 403 "accounts can't rename"
req PUT "/api/employees/qual-types/$EMP_T" "$ADMIN" "{\"name\":\"$EMP_TYPE renamed\",\"sort\":5}"
expect_status 200 "rename and reorder"
expect_jq '.sort == 5 and .retired == false' "saved"
req GET /api/employees/qual-types "$ACCT"
expect_jq "[.types[] | select(.id == $EMP_T)][0].name == \"$EMP_TYPE renamed\"" "the list shows the new name"
req GET "/api/employees/$EMP_B" "$ACCT"
expect_jq "[.quals[] | select(.typeId == $EMP_T)][0].held == false" "everyone has the new row, not held"
req POST "/api/employees/$EMP_A/quals" "$ADMIN" "{\"typeId\":$EMP_T,\"number\":\"L-1\",\"expiry\":\"$EMP_P200\"}"
expect_status 201 "A holds it"
req PUT "/api/employees/qual-types/$EMP_T" "$ADMIN" '{"retired":true}'
expect_status 200 "retire it"
req GET "/api/employees/$EMP_B" "$ACCT"
expect_jq "[.quals[] | select(.typeId == $EMP_T)] | length == 0" "retired: hidden from someone who doesn't hold it"
req GET "/api/employees/$EMP_A" "$ACCT"
expect_jq "[.quals[] | select(.typeId == $EMP_T)][0] | .held == true and .number == \"L-1\"" "retired: still shown to the holder"
req POST "/api/employees/$EMP_B/quals" "$ADMIN" "{\"typeId\":$EMP_T}"
expect_status 400 "a retired qualification can't be newly added"
req PUT "/api/employees/qual-types/$EMP_T" "$ADMIN" '{}'
expect_status 400 "nothing to update"
req PUT "/api/employees/qual-types/999999" "$ADMIN" '{"retired":false}'
expect_status 404 "an unknown list entry"

echo "--- the admin log: add only ---"
req POST "/api/employees/$EMP_A/log" "$ACCT" "{\"date\":\"$EMP_TODAY\",\"kind\":\"note\",\"body\":\"x\"}"
expect_status 403 "accounts can't add to the log"
req POST "/api/employees/$EMP_A/log" "$ADMIN" "{\"date\":\"$EMP_TODAY\",\"kind\":\"note\",\"body\":\"Made-up note, today\"}"
expect_status 201 "an entry dated today"
expect_jq '.kind == "note" and .kindLabel == "Note" and .createdBy.name != null' "the entry"
req POST "/api/employees/$EMP_A/log" "$ADMIN" '{"date":"2020-01-01","kind":"warning","body":"Made-up backdated warning"}'
expect_status 201 "a backdated entry is allowed"
req POST "/api/employees/$EMP_A/log" "$ADMIN" "{\"date\":\"$EMP_TOMORROW\",\"kind\":\"note\",\"body\":\"From the future\"}"
expect_status 400 "a future date (Sydney)"
req POST "/api/employees/$EMP_A/log" "$ADMIN" "{\"date\":\"$EMP_TODAY\",\"kind\":\"gossip\",\"body\":\"x\"}"
expect_status 400 "an unknown kind"
req POST "/api/employees/$EMP_A/log" "$ADMIN" "{\"date\":\"$EMP_TODAY\",\"kind\":\"note\",\"body\":\"  \"}"
expect_status 400 "an empty body"
req POST "/api/employees/$EMP_A/log" "$ADMIN" '{"date":"2020-02-30","kind":"note","body":"x"}'
expect_status 400 "an impossible date"
EMP_LONG=$(head -c 2001 /dev/zero | tr '\0' x)
req POST "/api/employees/$EMP_A/log" "$ADMIN" "{\"date\":\"$EMP_TODAY\",\"kind\":\"note\",\"body\":\"$EMP_LONG\"}"
expect_status 400 "a body over 2,000 characters"
req GET "/api/employees/$EMP_A/log" "$ACCT"
expect_status 200 "accounts reads the log"
expect_jq ".entries | length == 2 and .[0].date == \"$EMP_TODAY\" and .[1].date == \"2020-01-01\" and .[1].kind == \"warning\"" "newest first"
EMP_LOGID=$(jqr '.entries[0].id')
req GET "/api/employees/$EMP_A/log" "$WSHOP"
expect_status 403 "workshop can't read the log"
req PUT "/api/employees/$EMP_A/log/$EMP_LOGID" "$ADMIN" '{"body":"changed"}'
expect_status 404 "no PUT route for a log entry"
req PATCH "/api/employees/$EMP_A/log/$EMP_LOGID" "$ADMIN" '{"body":"changed"}'
expect_status 404 "no PATCH route for a log entry"
req DELETE "/api/employees/$EMP_A/log/$EMP_LOGID" "$ADMIN"
expect_status 404 "no DELETE route for a log entry"
# The database itself refuses: direct SQL against a VACUUM INTO copy of the live database.
EMP_TRIG=$(docker exec "$CONTAINER" node -e '
const D = require("better-sqlite3");
const fs = require("fs");
const tmp = "/tmp/ci-employees-" + process.pid + ".db";
fs.mkdirSync(require("path").dirname(tmp), { recursive: true });
const live = new D("/data/db/photos.db", { readonly: true });
live.prepare("VACUUM INTO ?").run(tmp);
live.close();
const copy = new D(tmp);
const id = Number(process.argv[1]);
const tried = (sql) => { try { copy.prepare(sql).run(id); return "allowed"; } catch (e) { return /append-only/.test(String(e.message)) ? "refused" : "other:" + e.message; } };
const out = [tried("UPDATE employee_log SET body = body || 1 WHERE id = ?"), tried("DELETE FROM employee_log WHERE id = ?")];
out.push(copy.prepare("SELECT COUNT(*) AS n FROM employee_log WHERE id = ?").get(id).n);
console.log(out.join(" "));
copy.close();
for (const f of [tmp, tmp + "-wal", tmp + "-shm"]) { try { fs.unlinkSync(f); } catch (e) {} }' "$EMP_LOGID" | tr -d '\r') || fail "the log trigger script failed"
expect_eq "$EMP_TRIG" "refused refused 1" "the database refuses an UPDATE and a DELETE of a log row"

echo "--- documents ---"
req GET "/api/employees/$EMP_A/documents" "$ACCT"
expect_status 200 "accounts lists documents"
expect_jq '.documents | length == 0' "none yet"
emp_send POST "/api/employees/$EMP_A/documents" "$ACCT" "$EMP_PNG" "label=Signed form"
expect_status 403 "accounts can't upload"
emp_send POST "/api/employees/$EMP_A/documents" "$ADMIN" "" "label=No file"
expect_status 400 "a document needs a file"
emp_send POST "/api/employees/$EMP_A/documents" "$ADMIN" "$WORK/emp-fake.png" "label=Fake"
expect_status 400 "a file that isn't a picture"
emp_send POST "/api/employees/$EMP_A/documents" "$ADMIN" "$EMP_PNG" "label=Signed form"
expect_status 201 "an admin uploads a document"
EMP_D=$(jqr '.id')
EMP_DFILE=$(jqr '.file.id')
expect_jq '.label == "Signed form" and .file.name != null and .createdBy.name != null' "the document"
req GET "/api/employees/$EMP_A/documents" "$ACCT"
expect_jq '.documents | length == 1' "listed"
req GET "/api/employees/$EMP_A/documents/$EMP_D" "$ACCT"
expect_status 200 "accounts opens it"
expect_eq "$(hdr content-type)" "image/png" "served as a PNG"
req GET "/api/employees/$EMP_A/documents/$EMP_D" "$WSHOP"
expect_status 403 "workshop can't open it"
req GET "/api/employees/$EMP_B/documents/$EMP_D" "$ACCT"
expect_status 404 "another person's document URL"
expect_eq "$(emp_ondisk "$EMP_DFILE")" "true true" "the file is under uploads/files"
req DELETE "/api/employees/$EMP_A/documents/$EMP_D" "$ACCT"
expect_status 403 "accounts can't remove a document"
req DELETE "/api/employees/$EMP_A/documents/$EMP_D" "$ADMIN"
expect_status 204 "an admin removes it"
req GET "/api/employees/$EMP_A/documents" "$ACCT"
expect_jq '.documents | length == 0' "gone from the list"
req GET "/api/employees/$EMP_A/documents/$EMP_D" "$ACCT"
expect_status 404 "a removed document won't open"
expect_eq "$(emp_ondisk "$EMP_DFILE")" "true true" "a soft remove keeps the stored file"

echo "--- bells at 30 and 7 days, Waiting on you ---"
# A is current and holds: White card (25 days, live), First aid (expired), the retired-list licence
# (200 days). B is a past employee holding a qualification that would bell (10 days).
req POST "/api/employees/$EMP_B/quals" "$ADMIN" "{\"typeId\":$EMP_FK,\"expiry\":\"$EMP_P10\"}"
expect_status 201 "B holds a Forklift expiring in 10 days"
req PUT "/api/employees/$EMP_B/details" "$ADMIN" "{\"section\":\"employee\",\"values\":{\"finished\":\"$EMP_YESTERDAY\"},\"updatedAt\":null}"
expect_status 200 "B finished yesterday"
req GET "/api/employees?q=$EMP_TAG" "$ACCT"
expect_jq "[.employees[] | select(.id == $EMP_B)] | length == 0" "B left the Current list"
req GET "/api/employees?q=$EMP_TAG&filter=past" "$ACCT"
expect_jq "[.employees[] | select(.id == $EMP_B)][0].finished == \"$EMP_YESTERDAY\"" "B is on the Past list"
req GET "/api/employees?q=$EMP_TAG&filter=attention" "$ACCT"
expect_jq "[.employees[] | select(.id == $EMP_B)] | length == 0" "a past employee is not on Needs attention"
req POST /api/followup/sweep "$ACCT" '{}'
expect_status 200 "run the accounts sweep"
expect_jq '.employeeBells >= 1' "the sweep counts qualification bells"
emp_notes "$ADMIN"
expect_jq "[.rows[] | select((.title | startswith(\"White card due:\")) and (.title | contains(\"$EMP_TAG\")))] | length == 1" "the admin has one White card bell"
expect_jq "[.rows[] | select((.title | startswith(\"White card due:\")) and (.title | contains(\"$EMP_TAG\")))][0] | .link == \"/employees.html?id=$EMP_A#quals\" and .kind == \"employee.qual_expiry\"" "linking to the Qualifications tab"
expect_jq "[.rows[] | select((.title | contains(\"$EMP_TAG\")) and (.title | startswith(\"First aid due:\")))] | length == 0" "no bell for an expired qualification"
expect_jq "[.rows[] | select((.title | contains(\"$EMP_TAG\")) and (.title | startswith(\"Forklift due:\")))] | length == 0" "no bell for a past employee"
req POST /api/followup/sweep "$ACCT" '{}'
emp_notes "$ADMIN"
expect_jq "[.rows[] | select((.title | startswith(\"White card due:\")) and (.title | contains(\"$EMP_TAG\")))] | length == 1" "sent once, not again on the next sweep"
emp_notes "$ACCT"
expect_jq "[.rows[] | select(.title | contains(\"$EMP_TAG\"))] | length == 0" "Accounts (no users.admin) gets no qualification bell"
emp_notes "$EMP_LG"
expect_jq "[.rows[] | select(.kind == \"employee.qual_expiry\")] | length == 0" "users.admin alone gets no bell about an employee"
req GET /api/my-work "$EMP_LG"
expect_jq '[.items[] | select(.key == "employeeQuals")] | length == 0' "nor a count of them"
req POST /api/followup/sweep "$ACCT" "{\"today\":\"$EMP_P20\"}"
expect_status 200 "sweep as of 20 days on (the White card is then 5 days out)"
emp_notes "$ADMIN"
expect_jq "[.rows[] | select((.title | startswith(\"White card due:\")) and (.title | contains(\"$EMP_TAG\")))] | length == 2" "bells again at 7 days"
req POST /api/followup/sweep "$ACCT" "{\"today\":\"$EMP_P20\"}"
emp_notes "$ADMIN"
expect_jq "[.rows[] | select((.title | startswith(\"White card due:\")) and (.title | contains(\"$EMP_TAG\")))] | length == 2" "the 7 day bell is sent once"
req GET /api/my-work "$ADMIN"
expect_status 200 "admin's Waiting on you"
expect_jq '[.items[] | select(.key == "employeeQuals")][0] | .count >= 2 and .href == "/employees.html?filter=attention" and (.text | test("qualification"))' "the count has the White card and the expired First aid"
EMP_N0=$(jqr '[.items[] | select(.key == "employeeQuals")][0].count')
req GET /api/my-work "$ACCT"
expect_jq '[.items[] | select(.key == "employeeQuals")] | length == 0' "Accounts has no such line"
# The count follows the data: removing the expired First aid takes one off.
req DELETE "/api/employees/$EMP_A/quals/$EMP_Q3" "$ADMIN"
expect_status 204 "remove the expired First aid"
req GET /api/my-work "$ADMIN"
expect_eq "$(jqr '[.items[] | select(.key == "employeeQuals")][0].count // 0')" "$((EMP_N0 - 1))" "the Waiting on you count dropped by one"

req PATCH "/api/users/$EMP_LG_ID" "$ADMIN" '{"disabled":true}'
expect_status 200 "the logins-only user is disabled again"

echo "Employees smoke test passed."
