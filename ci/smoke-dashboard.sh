# Dashboard smoke (0.2.35, docs/plans/dashboard-plan.md): GET /api/dashboard/routines. Access 'login'
# (401 logged out); each login gets exactly the slots its keys allow, in the fixed order (owner,
# accounts and workshop logins); then the states (done, due, overdue, later) of the morning check,
# end-of-shift report, stock count, board count, pay run review, loan statements and recurring tasks
# (a person rule and a department rule), and the cap of 8 recurring-task slots with "more". The states
# are worked out by lib/routines.js at made-up instants (2035) over a throwaway copy of the database,
# because the server has no clock to set: lib/routines.js takes `now`, production always passes the
# real one. Sourced by ci/smoke.sh, so it shares that script's helpers (step, req, expect_status,
# expect_jq, expect_eq, jqr, fail, ok, create_user, login, own_password, board_worker) and $ADMIN, $BASE,
# $WORK and $CONTAINER. No shebang and no `set`: the caller owns both. Made-up names only; it does not
# assume a pristine database.

# ============================================================================
step "dashboard. routine rail: access, slots by keys, states"
# ============================================================================

DB_TAG="dash$(date +%s)"

# --- access 'login': logged out is a 401
req GET /api/dashboard/routines
expect_status 401 "GET /api/dashboard/routines logged out"

# The reminders slot shows only in approval mode; whatever an earlier suite left decides it here.
DB_MODE=$(docker exec "$CONTAINER" node -e '
const d = new (require("better-sqlite3"))("/data/db/photos.db", { readonly: true });
console.log(require("/app/lib/settings.js").get(d, "invoices.reminders_mode") || "off");' | tr -d '\r')
DB_REM=""; [ "$DB_MODE" = "approval" ] && DB_REM=",reminders"
# The system slots (no ":" in the key) of the last response, comma-separated.
db_sys() { jqr '[.routines[].key | select(contains(":") | not)] | join(",")'; }

# --- the owner: every system routine in order (end-of-shift only with a linked worker)
req GET /api/dashboard/routines "$ADMIN"
expect_status 200 "GET /api/dashboard/routines (owner)"
expect_jq '(.date | test("^[0-9]{4}-[0-9]{2}-[0-9]{2}$")) and (.routines | type == "array") and (.more | type == "number")' "routines answer shape"
expect_jq '[.routines[] | select((.state | IN("done","due","overdue","later") | not) or (.label | length) == 0 or (.href | startswith("/") | not))] | length == 0' "every slot has a known state, a label and a page link"
expect_jq '([.routines[].key] | length) == ([.routines[].key] | unique | length)' "slot keys are unique"
DB_SHIFT=""; [ "$(jqr '.workerId')" != "null" ] && DB_SHIFT=",shift"
expect_eq "$(db_sys)" "morning${DB_SHIFT},stockCount,boardCount,payRun,roundup${DB_REM},statements,loans" "the owner's system routines, in order"

# --- an accounts login: the round-up, reminders (approval mode), supplier and loan statements
DB_ACCT="$WORK/jar-dash-acct"; new_jar "$DB_ACCT"
create_user "${DB_TAG}a" "CI Dash Accounts" "Tmp-Dash-Acct-Passw0rd-1" accounts
DB_ACCT_ID=$CREATED_ID
login "$DB_ACCT" "${DB_TAG}a" "Tmp-Dash-Acct-Passw0rd-1"
expect_status 200 "accounts login"
own_password "$DB_ACCT" "Tmp-Dash-Acct-Passw0rd-1" "Dash-Acct-Passw0rd-1"
req GET /api/dashboard/routines "$DB_ACCT"
expect_status 200 "GET /api/dashboard/routines (accounts)"
expect_eq "$(db_sys)" "roundup${DB_REM},statements,loans" "the accounts login's system routines, in order"
expect_jq '[.routines[] | select(.key | test("^(task|maintenance):") | not) | .key] | all(. != "morning" and . != "payRun" and . != "stockCount")' "no owner-only or workshop slots for accounts"

# --- a workshop login: nothing until linked to a board worker, then the end-of-shift report only
DB_WS="$WORK/jar-dash-ws"; new_jar "$DB_WS"
create_user "${DB_TAG}w" "CI Dash Workshop" "Tmp-Dash-Wshop-Passw0rd-1" workshop
DB_WS_ID=$CREATED_ID
login "$DB_WS" "${DB_TAG}w" "Tmp-Dash-Wshop-Passw0rd-1"
expect_status 200 "workshop login"
own_password "$DB_WS" "Tmp-Dash-Wshop-Passw0rd-1" "Dash-Wshop-Passw0rd-1"
req GET /api/dashboard/routines "$DB_WS"
expect_status 200 "GET /api/dashboard/routines (workshop, no worker)"
expect_jq '.routines == [] and .workerId == null and .more == 0' "a workshop login with no linked worker has no slots"
board_worker "CI Dash Worker $DB_TAG"
expect_status 201 "a board worker for the workshop login"
DB_WID=$(jqr '.id')
req PUT "/api/users/$DB_WS_ID/worker" "$ADMIN" "{\"workerId\":$DB_WID}"
expect_status 200 "link the workshop login to the worker"
req GET /api/dashboard/routines "$DB_WS"
expect_status 200 "GET /api/dashboard/routines (workshop, linked)"
expect_jq "([.routines[].key] == [\"shift\"]) and .workerId == $DB_WID and .more == 0" "a linked workshop login has the end-of-shift slot only"
# The page and its script are served.
req GET /index.js "$DB_WS"
expect_status 200 "GET /index.js"
case $BODY in *"/api/dashboard/routines"*) ok ;; *) fail "index.js does not load the routine rail" ;; esac
case $BODY in *"/api/dashboard/done"*) ok ;; *) fail "index.js does not load the lines pressed today" ;; esac
req GET /index.html "$DB_WS"
case $BODY in *'id="day-today-board"'*'orderui.js'*) ok ;; *) fail "the dashboard has no board half" ;; esac
# 0.2.61: one Alerts line whose See all opens the bell's list, the messages, and no list of alerts.
case $BODY in *'id="messages-list"'*'id="alerts-section"'*'id="alerts-all"'*) ok ;; *) fail "the dashboard has no New panel with messages and alerts" ;; esac
case $BODY in *'id="alerts-list"'*) fail "the dashboard still lists the alerts" ;; *) ok ;; esac

# --- 0.2.61: a line of Waiting on you names the items it counts, so it goes only when each is a row under Today
req GET /api/my-work "$ADMIN"
expect_jq '[.items[] | select(.key == "deliveries" or .key == "vehicleBookings")] | all((.refs | length) == .count and (.refs | unique | length) == .count)' "a line that can be left out names every item it counts"
expect_jq '[.items[] | select(.key != "deliveries" and .key != "vehicleBookings" and has("refs"))] | length == 0' "no other line can be left out"
req GET /api/my-work "$DB_ACCT"
expect_jq '[.items[] | select(has("refs"))] | length == 0' "accounts gets no delivery or booking ids (no maintenance.manage)"

# --- 0.2.46 (docs/plans/dashboard-actions-plan.md): the lines a person pressed today keep their Undo.
req GET /api/dashboard/done ""
expect_status 401 "GET /api/dashboard/done logged out"
req GET /api/auth/me "$ADMIN"
DB_ME=$(jqr '.user.id')
req POST /api/tasks "$ADMIN" "{\"title\":\"CI dash press $DB_TAG\",\"assigneeId\":$DB_ME}"
expect_status 201 "a task to press"
DB_T=$(jqr '.id')
DB_PRESS="{\"key\":\"task:$DB_T\",\"item\":{\"kind\":\"Task\",\"title\":\"CI dash press\",\"section\":\"day\",\"order\":2,\"href\":\"/tasks.html?task=$DB_T\",\"said\":\"Done\"}}"
req PUT /api/dashboard/done "$ADMIN" "$DB_PRESS"
expect_status 400 "a task that isn't done can't be kept as done"
req POST "/api/tasks/$DB_T/done" "$ADMIN"
expect_status 200 "the task is done"
req PUT /api/dashboard/done "$ADMIN" "$DB_PRESS"
expect_status 200 "the pressed line is kept"
req GET /api/dashboard/done "$ADMIN"
expect_jq "[.rows[] | select(.key == \"task:$DB_T\" and .item.section == \"day\" and .item.title == \"CI dash press\")] | length == 1" "it is listed for the person who pressed it"
req GET /api/dashboard/done "$DB_ACCT"
expect_jq "[.rows[] | select(.key == \"task:$DB_T\")] | length == 0" "and for nobody else"
req POST "/api/tasks/$DB_T/reopen" "$ADMIN"
req GET /api/dashboard/done "$ADMIN"
expect_jq "[.rows[] | select(.key == \"task:$DB_T\")] | length == 0" "a task reopened elsewhere is no longer shown as done"
req DELETE "/api/dashboard/done?key=task:$DB_T" "$ADMIN"
expect_status 204 "Undo forgets the line"
DB_TICK='{"key":"plan:e:999999:2035-01-01","item":{"kind":"Planner","title":"CI tick","section":"timed","time":"07:00"}}'
req PUT /api/dashboard/done "$DB_ACCT" "$DB_TICK"
expect_status 200 "a planner line is ticked for that person"
req GET /api/dashboard/done "$DB_ACCT"
expect_jq '[.rows[].key] == ["plan:e:999999:2035-01-01"]' "the tick is kept"
req DELETE "/api/dashboard/done?key=plan:e:999999:2035-01-01" "$DB_ACCT"
req GET /api/dashboard/done "$DB_ACCT"
expect_jq '.rows == []' "and unticked"
req PUT /api/dashboard/done "$ADMIN" '{"key":"users:1","item":{"title":"x","section":"day"}}'
expect_status 400 "an unknown kind of line"
req PUT /api/dashboard/done "$ADMIN" '{"key":"plan:e:1:2035-01-01","item":{"title":"x","section":"day","href":"https://example.com"}}'
expect_status 400 "a link off this site"
req POST "/api/tasks/$DB_T/cancel" "$ADMIN"

# --- the states, at fixed instants over a copy of the database. Prints one line per check:
# "name=value". 2035 dates; sydneyInstant gives the Sydney wall clock whatever the season.
DB_STATES=$(docker exec "$CONTAINER" node -e '
const D = require("better-sqlite3");
const fs = require("fs");
const tmp = "/tmp/ci-dash-" + process.pid + ".db";
fs.mkdirSync(require("path").dirname(tmp), { recursive: true });
const src = new D("/data/db/photos.db", { readonly: true });
src.prepare("VACUUM INTO ?").run(tmp);
src.close();
const db = new D(tmp);
db.exec("PRAGMA foreign_keys = OFF");
const routines = require("/app/lib/routines.js");
const settings = require("/app/lib/settings.js");
const { PRESETS, KEYS } = require("/app/lib/permissions.js");
const { sydneyInstant, addDays } = require("/app/lib/time.js");
const [acctId, wsId, wid] = process.argv.slice(1).map(Number);
const owner = { id: acctId, perms: KEYS.slice() }; // every key; the accounts user stands in (no worker)
const acct = { id: acctId, perms: PRESETS.accounts.slice() };
const ws = { id: wsId, perms: PRESETS.workshop.slice() };
const at = (date, hm) => sydneyInstant(date, hm || "10:00");
const one = (u, key, date, hm) => {
  const s = routines.forUser(db, u, at(date, hm)).routines.find((r) => r.key === key);
  return s ? s.state + ":" + s.text : "none";
};
const out = [];
const put = (name, v) => out.push(name + "=" + v);
const now = new Date().toISOString();

// Morning check: Wed due, done after Done, Sat later.
settings.set(db, "board.morning_last_done", null, null, { audit: false });
put("morning.due", one(owner, "morning", "2035-03-07"));
settings.set(db, "board.morning_last_done", JSON.stringify({ date: "2035-03-06", doneOn: "2035-03-07", at: now, by: null }), null, { audit: false });
put("morning.done", one(owner, "morning", "2035-03-07"));
put("morning.later", one(owner, "morning", "2035-03-10"));

// Stock count, fortnightly from Mon 2035-01-01: the last fortnight not counted is overdue; then
// later until this fortnight'"'"'s Thursday, due from it, done once counted.
db.exec("DELETE FROM stock_orders");
settings.set(db, "stock.cycle", "fortnightly", null, { audit: false });
settings.set(db, "stock.cycle_start", "2035-01-01", null, { audit: false });
put("stock.overdue", one(owner, "stockCount", "2035-01-16"));
const counted = (p) => db.prepare("INSERT INTO stock_orders (period, counted_at, counted_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?)").run(p, now, acctId, now, now);
counted("2035-01-01");
put("stock.later", one(owner, "stockCount", "2035-01-16"));
put("stock.due", one(owner, "stockCount", "2035-01-18"));
counted("2035-01-15");
put("stock.done", one(owner, "stockCount", "2035-01-18"));

// Board count: due in the window (the 25th to the 7th), done once counted, later outside it.
db.exec("DELETE FROM board_counts");
put("board.due", one(owner, "boardCount", "2035-02-26"));
db.prepare("INSERT INTO board_counts (period, status, counted_at, counted_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)").run("2035-02", "counted", now, acctId, now, now);
put("board.done", one(owner, "boardCount", "2035-03-03"));
put("board.later", one(owner, "boardCount", "2035-03-15"));

// Pay run review: the fortnight 220 fortnights after the anchor (March 2035).
const anchor = settings.get(db, "pay.anchor");
const S = addDays(anchor, 14 * 220);
const R = addDays(S, 11);
db.prepare("DELETE FROM pay_timesheets WHERE pay_run_id IN (SELECT id FROM pay_runs WHERE start_date IN (?, ?, ?))").run(addDays(S, -14), S, addDays(S, 14));
db.prepare("DELETE FROM pay_runs WHERE start_date IN (?, ?, ?)").run(addDays(S, -14), S, addDays(S, 14));
put("pay.later", one(owner, "payRun", addDays(S, 2)));
put("pay.morning", one(owner, "payRun", R, "11:00"));
put("pay.norun", one(owner, "payRun", R, "15:00"));
const run = db.prepare("INSERT INTO pay_runs (start_date, end_date, created_at, updated_at) VALUES (?, ?, ?, ?)").run(S, R, now, now).lastInsertRowid;
db.prepare("INSERT INTO pay_timesheets (pay_run_id, person_id, name, admin_reviewed) VALUES (?, 1, ?, 1), (?, 2, ?, 0)").run(run, "CI A", run, "CI B");
put("pay.due", one(owner, "payRun", R, "15:00"));
put("pay.overdueSat", one(owner, "payRun", addDays(R, 1)));
put("pay.overdueNext", one(owner, "payRun", addDays(S, 16)));
db.prepare("UPDATE pay_timesheets SET admin_reviewed = 1 WHERE pay_run_id = ?").run(run);
put("pay.done", one(owner, "payRun", R, "15:00"));

// Loan statements: an older month unchecked is overdue; only the last full month, due; none, done.
db.exec("UPDATE loans SET archived = 1");
const loan = db.prepare("INSERT INTO loans (name, direction, opening_balance_cents, opening_date, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)").run("CI Dash Loan", "lent_to_business", 100000, "2035-01-10", now, now).lastInsertRowid;
put("loans.overdue", one(acct, "loans", "2035-04-10"));
const check = (p) => db.prepare("INSERT INTO loan_months (loan_id, period, checked_at, checked_by) VALUES (?, ?, ?, ?)").run(loan, p, now, acctId);
check("2035-01"); check("2035-02");
put("loans.due", one(acct, "loans", "2035-04-10"));
check("2035-03");
put("loans.done", one(acct, "loans", "2035-04-10"));

// End-of-shift report: not on the board, then on it (later before 16:00, due after), done once sent.
settings.set(db, "shift.reminder_time", "16:00", null, { audit: false });
put("shift.offboard", one(ws, "shift", "2035-03-07"));
const job = db.prepare("SELECT id FROM jobs LIMIT 1").get().id;
const row = db.prepare("INSERT INTO week_rows (job_id, week_start, panel) VALUES (?, ?, ?)").run(job, "2035-03-05", "installing").lastInsertRowid;
db.prepare("INSERT INTO assignments (week_row_id, day, worker_id) VALUES (?, ?, ?)").run(row, "wed", wid);
put("shift.later", one(ws, "shift", "2035-03-07", "10:00"));
put("shift.due", one(ws, "shift", "2035-03-07", "17:00"));
db.prepare("INSERT INTO shift_reports (user_id, date, sent_at) VALUES (?, ?, ?)").run(wsId, "2035-03-07", now);
put("shift.done", one(ws, "shift", "2035-03-07", "17:00"));
put("shift.weekend", one(ws, "shift", "2035-03-10"));

// Recurring tasks: a weekly rule given to the accounts login and one to the Accounts department,
// both first due Mon 2035-03-05 (made from that day, as a rule saved then would be).
// Nothing here may call audit.log (it writes the real database): plain SQL only.
db.exec("UPDATE recurring_tasks SET active = 0");
const rule = (title, assignee, dept, start) => db.prepare(
  "INSERT INTO recurring_tasks (title, assignee_id, dept, repeat, start_date, lead_days, active, created_from, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, 1, ?, ?, ?)"
).run(title, assignee, dept, "weekly", start, start, now, now).lastInsertRowid;
const rP = rule("CI Dash person rule", acctId, null, "2035-03-05");
const rD = rule("CI Dash dept rule", null, "accounts", "2035-03-05");
// The occurrences recurring.run would make on that day, written directly: run() also writes the
// audit log, which lives in the real database, not this copy.
const pTask = db.prepare("INSERT INTO tasks (title, notes, assignee_id, created_by, due_date, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
  .run("CI Dash person rule", "", acctId, acctId, "2035-03-05", now, now).lastInsertRowid;
const dTask = require("/app/lib/team-tasks.js").insertDept(db, { team: "accounts", title: "CI Dash dept rule", notes: "", dueDate: "2035-03-05", createdLabel: "CI" });
const addOcc = db.prepare("INSERT INTO recurring_occurrences (recurring_id, due_date, task_id, created_at) VALUES (?, ?, ?, ?)");
addOcc.run(rP, "2035-03-05", pTask, now);
addOcc.run(rD, "2035-03-05", dTask, now);
put("rec.person.due", one(acct, "task:" + rP, "2035-03-05"));
put("rec.dept.due", one(acct, "task:" + rD, "2035-03-05"));
put("rec.person.overdue", one(acct, "task:" + rP, "2035-03-06"));
const occ = (r) => db.prepare("SELECT task_id FROM recurring_occurrences WHERE recurring_id = ?").get(r).task_id;
db.prepare("UPDATE tasks SET status = ?, done_at = ?, done_by = ? WHERE id = ?").run("done", "2035-03-06T01:00:00.000Z", acctId, occ(rP));
db.prepare("UPDATE dept_tasks SET status = ?, done_at = ?, done_by = ? WHERE id = ?").run("done", "2035-03-06T01:00:00.000Z", acctId, occ(rD));
put("rec.person.done", one(acct, "task:" + rP, "2035-03-08"));
put("rec.dept.done", one(acct, "task:" + rD, "2035-03-08"));
put("rec.person.nextdue", one(acct, "task:" + rP, "2035-03-12"));
const rL = rule("CI Dash later rule", acctId, null, "2035-04-02");
put("rec.later", one(acct, "task:" + rL, "2035-03-08"));
const ids = routines.forUser(db, acct, at("2035-03-08")).routines.filter((r) => r.key.startsWith("task:")).map((r) => Number(r.key.slice(5)));
put("rec.order", ids.join(",") === ids.slice().sort((a, b) => a - b).join(",") && ids.length === 3);
put("rec.notForWorkshop", routines.forUser(db, ws, at("2035-03-08")).routines.filter((r) => r.key.startsWith("task:")).length);
// The cap: 10 more person rules make 13; 8 slots, 5 more.
for (let i = 0; i < 10; i++) rule("CI Dash cap rule " + i, acctId, null, "2035-04-02");
const capped = routines.forUser(db, acct, at("2035-03-08"));
put("rec.cap", capped.routines.filter((r) => r.key.startsWith("task:")).length + "/" + capped.more);
// One past the cap that is overdue is still counted.
const last = db.prepare("SELECT MAX(id) AS id FROM recurring_tasks").get().id;
const lTask = db.prepare("INSERT INTO tasks (title, notes, assignee_id, created_by, due_date, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
  .run("CI Dash cap late", "", acctId, acctId, "2035-03-05", now, now).lastInsertRowid;
addOcc.run(last, "2035-03-05", lTask, now);
put("rec.capLate", capped.moreOverdue + "/" + routines.forUser(db, acct, at("2035-03-08")).moreOverdue);
db.close();
for (const f of [tmp, tmp + "-wal", tmp + "-shm"]) { try { fs.unlinkSync(f); } catch (e) {} }
console.log(out.join("\n"));' "$DB_ACCT_ID" "$DB_WS_ID" "$DB_WID" | tr -d '\r') || fail "the dashboard routine states script failed"
echo "$DB_STATES"
db_state() { printf '%s\n' "$DB_STATES" | sed -n "s/^$1=//p"; }
db_expect() { expect_eq "$(db_state "$1")" "$2" "routine state $1"; }

db_expect morning.due "due:Due today"
db_expect morning.done "done:Done today"
db_expect morning.later "later:Next Mon 12 Mar"
db_expect stock.overdue "overdue:1–14 Jan overdue"
db_expect stock.later "later:Next Thu 18 Jan"
db_expect stock.due "due:15–28 Jan due"
db_expect stock.done "done:15–28 Jan counted"
db_expect board.due "due:Feb · by Wed 7 Mar"
db_expect board.done "done:Feb counted"
db_expect board.later "later:Next 25 Mar"
case $(db_state pay.later) in "later:Next "*", 14:00") ok ;; *) fail "pay run review before its day: $(db_state pay.later)" ;; esac
db_expect pay.morning "later:Today, 14:00"
db_expect pay.norun "due:No pay run yet"
db_expect pay.due "due:1 of 2 to tick"
case $(db_state pay.overdueSat) in "overdue:"*"1 of 2 to tick") ok ;; *) fail "pay run review the Saturday after: $(db_state pay.overdueSat)" ;; esac
case $(db_state pay.overdueNext) in "overdue:"*"1 of 2 to tick") ok ;; *) fail "pay run review in the next fortnight: $(db_state pay.overdueNext)" ;; esac
case $(db_state pay.done) in "done:"*" reviewed") ok ;; *) fail "pay run review when every sheet is ticked: $(db_state pay.done)" ;; esac
db_expect loans.overdue "overdue:3 months not checked"
db_expect loans.due "due:Mar to check"
db_expect loans.done "done:Mar checked"
db_expect shift.offboard "later:Not on today's board"
db_expect shift.later "later:Today by 16:00"
db_expect shift.due "due:Not sent yet"
db_expect shift.done "done:Sent today"
db_expect shift.weekend "later:Next Mon 12 Mar"
db_expect rec.person.due "due:Due today"
db_expect rec.dept.due "due:Due today"
db_expect rec.person.overdue "overdue:Overdue since 5 Mar"
db_expect rec.person.done "done:Done Tue 6 Mar"
db_expect rec.dept.done "done:Done Tue 6 Mar"
db_expect rec.person.nextdue "due:Due today"
db_expect rec.later "later:Next Mon 2 Apr"
db_expect rec.order "true"
db_expect rec.notForWorkshop "0"
db_expect rec.cap "8/5"
db_expect rec.capLate "0/1"
