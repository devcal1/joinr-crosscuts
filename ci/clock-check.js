// Workshop clock check (0.2.62, docs/plans/clock-plan.md). Run by ci/smoke-clock.sh inside the image
// (cwd /app), or by hand from crosscuts/app:
//   node -r ../../tools/dev-sqlite-shim.js ../../ci/clock-check.js
//
// On a throwaway database, with the clock's time given rather than read, so every case is exact:
//  - rounding to the nearest 15 minutes, both ends, and the exact press kept;
//  - PINs: set, wrong tries, the 5-minute lock and its end, unlock, nobody named beyond the list;
//  - clock in, Undo within 30 seconds, clock out with lunch, the forgotten clock-out (filled and skipped);
//  - the pay run: clock days fill a sheet, typed days win and keep the punch, Check blocks finalise until
//    Looks right, the OT/DT maths and the summary are the typed maths, and a finalised run is frozen;
//  - the Not clocked out alert: Off by default, then once a weekday at 9:00.
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "clock-check-"));
process.env.DB_DIR = path.join(tmp, "db");
process.env.UPLOADS_DIR = path.join(tmp, "uploads");
process.env.CONFIG_DIR = path.join(tmp, "config");
const APP = process.cwd();
const lib = (p) => require(path.join(APP, "lib", p));
const db = require(path.join(APP, "db"));
const clock = lib("clock");
const payroll = lib("payroll");
const settings = lib("settings");
const audit = lib("audit");
const PayMaths = require(path.join(APP, "public", "paymaths"));

let asserted = 0;
function fail(msg) {
  console.error("clock-check FAIL: " + msg);
  process.exit(1);
}
function ok(cond, msg) {
  if (!cond) fail(msg);
  asserted++;
}
const eq = (got, want, msg) => ok(JSON.stringify(got) === JSON.stringify(want), `${msg}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
const one = (sql, ...a) => db.prepare(sql).get(...a);
async function status(fn) {
  try {
    await fn();
  } catch (e) {
    return { status: e.status, message: e.message, extra: e.extra || {} };
  }
  return { status: 200 };
}
// January in Melbourne is daylight time (+11:00).
const at = (date, hms) => new Date(`${date}T${hms.length === 5 ? hms + ":00" : hms}+11:00`);
process.on("unhandledRejection", (e) => fail(e && e.stack ? e.stack : String(e)));

async function main() {
  db.pragma("foreign_keys = ON");
  const ins = (table, cols) => {
    const k = Object.keys(cols);
    return Number(db.prepare(`INSERT INTO ${table} (${k.join(", ")}) VALUES (${k.map(() => "?").join(", ")})`).run(...k.map((x) => cols[x])).lastInsertRowid);
  };
  const tablet = ins("users", { username: "clock-check", display_name: "Workshop clock", password_hash: "x" });
  const acct = ins("users", { username: "acct-check", display_name: "Accounts", password_hash: "x" });
  db.prepare("INSERT INTO user_roles (user_id, role) VALUES (?, 'clock'), (?, 'accounts')").run(tablet, acct);
  const TABLET = { user: { id: tablet, username: "clock-check", perms: new Set(["clock.use"]) }, ip: null };
  const ACCT = { user: { id: acct, username: "acct-check", perms: new Set(["accounts.view", "invoices.edit"]) }, ip: null };

  // ---- rounding ----
  eq([427, 428, 0, 7, 8, 1439, 945].map(clock.roundMin), [420, 435, 0, 0, 15, 1440, 945], "nearest 15 minutes, both ways (7:07 to 7:00, 7:08 to 7:15)");
  eq(clock.moment(at("2035-01-01", "07:08:40")), { date: "2035-01-01", min: 428, iso: "2034-12-31T20:08:40.000Z" }, "the Melbourne date and minute of a press");

  // ---- people on the tablets ----
  const wA = ins("workers", { name: "Alex", hue: 100 });
  const wGone = ins("workers", { name: "Gone", hue: 200 });
  db.prepare("INSERT INTO pay_people (worker_id, on_pay_run) VALUES (?, 0)").run(wGone);
  const pB = ins("pay_people", { name: "Bea", surname: "Zed" });
  // The first-run seed adds board workers too; only these three are looked at.
  const ours = (l) => l.people.filter((p) => ["Alex", "Bea Z", "Gone"].includes(p.name));
  const alex = (l) => l.people.find((p) => p.name === "Alex");
  let list = clock.listForTablet(db, at("2035-01-01", "06:30"));
  eq(ours(list).map((p) => p.name), ["Alex", "Bea Z"], "everyone on the pay run, first-name order, surname initial; not someone taken off it");
  const names = list.people.map((p) => p.name);
  eq(names, names.slice().sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" })), "first-name order");
  eq(ours(list).map((p) => p.status), ["none", "none"], "nobody in yet");
  eq(alex(list).id, `w${wA}`, "a board worker with no pay row has a w id");

  // ---- PINs ----
  let r = await status(() => clock.checkPin(db, TABLET, { personId: `w${wA}`, pin: "1234" }));
  eq(r.status, 409, "no PIN yet");
  const set = await clock.setPin(db, ACCT, `w${wA}`);
  ok(/^\d{4}$/.test(set.pin) && set.set === true && !!set.setAt, "a new PIN is 4 digits, shown once, with its date");
  const pA = one("SELECT id FROM pay_people WHERE worker_id = ?", wA).id;
  ok(!!pA, "setting a PIN gave the board worker a pay row");
  ok(!JSON.stringify(db.prepare("SELECT * FROM audit_log").all()).includes(`"${set.pin}"`) && one("SELECT clock_pin_hash AS h FROM pay_people WHERE id = ?", pA).h.startsWith("scrypt$"), "the PIN is stored hashed and never audited");
  eq(one("SELECT action FROM audit_log WHERE entity_type = 'pay_person' ORDER BY id DESC LIMIT 1").action, "clock.pin_set", "setting a PIN is audited");
  const PIN = set.pin;
  const WRONG = PIN === "0000" ? "1111" : "0000";
  const t0 = at("2035-01-01", "06:40");
  r = await status(() => clock.checkPin(db, TABLET, { personId: String(pA), pin: "12a4" }, t0));
  eq(r.status, 400, "a PIN must be 4 digits");
  r = await status(() => clock.checkPin(db, TABLET, { personId: "99999", pin: WRONG }, t0));
  ok(r.status === 400 && r.message === "Wrong PIN" && r.extra.triesLeft === null, "someone not on the list is just a wrong PIN");
  r = await status(() => clock.checkPin(db, TABLET, { personId: `w${wGone}`, pin: WRONG }, t0));
  ok(r.status === 400 && r.message === "Wrong PIN", "someone taken off the pay run is just a wrong PIN");
  for (let i = 4; i >= 1; i--) {
    r = await status(() => clock.checkPin(db, TABLET, { personId: String(pA), pin: WRONG }, t0));
    ok(r.status === 400 && r.extra.triesLeft === i, `wrong PIN, ${i} left (${JSON.stringify(r)})`);
  }
  r = await status(() => clock.checkPin(db, TABLET, { personId: String(pA), pin: WRONG }, t0));
  ok(r.status === 423 && !!r.extra.lockedUntil, "the fifth wrong PIN locks the name");
  r = await status(() => clock.checkPin(db, TABLET, { personId: String(pA), pin: PIN }, at("2035-01-01", "06:44")));
  eq(r.status, 423, "the right PIN is refused while locked");
  ok(clock.pinInfo(db, String(pA), at("2035-01-01", "06:44")).locked, "People shows the lock");
  r = await status(() => clock.checkPin(db, TABLET, { personId: String(pA), pin: WRONG }, at("2035-01-01", "06:46")));
  ok(r.status === 400 && r.extra.triesLeft === 4, "after 5 minutes the lock is over and the count starts again");
  clock.unlockPin(db, ACCT, String(pA));
  eq(clock.pinInfo(db, String(pA)).wrongTries, 0, "Unlock clears the wrong tries");
  eq(one("SELECT COUNT(*) AS n FROM audit_log WHERE action IN ('clock.pin_locked', 'clock.pin_unlock')").n, 2, "the lock and the unlock are audited");

  const pin = (date, hms, ref = String(pA)) => clock.checkPin(db, TABLET, { personId: ref, pin: PIN }, at(date, hms));

  // ---- Monday 1 Jan: in at 7:08 (counted 7:15), undone, in at 7:07 (7:00), out at 15:52 (15:45), 30 min lunch ----
  let st = await pin("2035-01-01", "07:08:10");
  eq([st.mode, st.inMin, st.nowMin], ["in", 435, 428], "not in: the tablet will clock in at 7:15");
  let done = clock.clockIn(db, TABLET, { token: st.token }, at("2035-01-01", "07:08:10"));
  eq([done.inMin, done.pressedMin], [435, 428], "clocked in: counted 7:15, pressed 7:08");
  let row = one("SELECT * FROM clock_punches WHERE person_id = ? AND date = '2035-01-01'", pA);
  ok(row.in_at === "2034-12-31T20:08:10.000Z" && row.in_min === 435 && row.in_by === tablet, "the exact press and the rounded time are both kept, with the tablet login");
  r = await status(() => clock.clockIn(db, TABLET, { token: st.token }, at("2035-01-01", "07:08:12")));
  eq(r.status, 409, "a PIN check is good for one action");
  list = clock.listForTablet(db, at("2035-01-01", "07:09"));
  ok(alex(list).status === "in" && alex(list).text === "In since 7:15" && list.inCount === 1, "the tile says In since 7:15");
  const undoTok = done.undoToken;
  clock.undo(db, TABLET, { token: undoTok }, at("2035-01-01", "07:08:30"));
  ok(!one("SELECT 1 AS x FROM clock_punches WHERE person_id = ? AND date = '2035-01-01'", pA), "Undo within 30 seconds takes the clock-in back");
  st = await pin("2035-01-01", "07:07:00");
  done = clock.clockIn(db, TABLET, { token: st.token }, at("2035-01-01", "07:07:00"));
  eq(done.inMin, 420, "in again at 7:07, counted 7:00");
  st = await pin("2035-01-01", "07:07:20");
  r = await status(() => clock.undo(db, TABLET, { token: st.token }, at("2035-01-01", "07:07:20")));
  ok(r.status === 200, "Undo with a fresh PIN inside 30 seconds works too");
  st = await pin("2035-01-01", "07:07:55");
  done = clock.clockIn(db, TABLET, { token: st.token }, at("2035-01-01", "07:07:55"));
  r = await status(() => clock.undo(db, TABLET, { token: done.undoToken }, at("2035-01-01", "07:08:40")));
  eq(r.status, 409, "Undo after 30 seconds is refused");
  st = await pin("2035-01-01", "15:52");
  eq([st.mode, st.inMin, st.outMin, st.canUndo], ["out", 420, 945, false], "in: the tablet will clock out at 15:45");
  r = await status(() => clock.clockOut(db, TABLET, { token: st.token, lunchMin: 20 }, at("2035-01-01", "15:52")));
  eq(r.status, 400, "lunch is one of None, 30, 45, 1 hour");
  st = await pin("2035-01-01", "15:52");
  done = clock.clockOut(db, TABLET, { token: st.token, lunchMin: 30 }, at("2035-01-01", "15:52"));
  eq([done.inMin, done.outMin, done.lunchMin, done.workedMin], [420, 945, 30, 495], "clocked out at 15:45 with 30 min lunch: 8.25 hours");
  st = await pin("2035-01-01", "16:10");
  eq(st.mode, "done", "clocked out already today");
  ok(alex(clock.listForTablet(db, at("2035-01-01", "16:10"))).text === "Out at 15:45", "the tile says Out at 15:45");

  // ---- Tuesday: in, never out; Wednesday 7:03 the tablet asks, 15:30 and 30 min given ----
  st = await pin("2035-01-02", "06:58");
  clock.clockIn(db, TABLET, { token: st.token }, at("2035-01-02", "06:58"));
  list = clock.listForTablet(db, at("2035-01-03", "06:50"));
  ok(alex(list).status === "forgot" && alex(list).text === "Yesterday not clocked out", "next morning the tile says Yesterday not clocked out");
  st = await pin("2035-01-03", "07:03");
  ok(st.mode === "forgot" && st.forgot.date === "2035-01-02" && st.forgot.inMin === 420, "the tablet asks about Tuesday before clocking in");
  r = await status(() => clock.clockIn(db, TABLET, { token: st.token }, at("2035-01-03", "07:03")));
  eq(r.status, 409, "no clock-in before the forgotten day is answered");
  st = await pin("2035-01-03", "07:03");
  r = await status(() => clock.forgot(db, TABLET, { token: st.token, finishMin: 400, lunchMin: 30 }, at("2035-01-03", "07:03")));
  eq(r.status, 400, "a finish before the clock-in is refused");
  st = await pin("2035-01-03", "07:03");
  done = clock.forgot(db, TABLET, { token: st.token, finishMin: 930, lunchMin: 30 }, at("2035-01-03", "07:03"));
  eq(done.inMin, 420, "then clocked in for Wednesday at 7:00");
  row = one("SELECT * FROM clock_punches WHERE person_id = ? AND date = '2035-01-02'", pA);
  ok(row.out_min === 930 && row.lunch_min === 30 && row.filled_next_day === 1 && row.out_at === null, "Tuesday's finish is kept as given next morning, with no press");

  // ---- Thursday: in 6:52 (6:45), out 16:38 (16:45), 30 min: 9.5 hours, 1.5 OT ----
  st = await pin("2035-01-04", "06:52");
  // Wednesday is still open (in, not out): Thursday's PIN asks about it first; skip it.
  eq(st.mode, "forgot", "Wednesday left open is asked about on Thursday");
  done = clock.forgot(db, TABLET, { token: st.token, skip: true }, at("2035-01-04", "06:52"));
  eq(done.inMin, 405, "skipped, and clocked in at 6:45");
  row = one("SELECT * FROM clock_punches WHERE person_id = ? AND date = '2035-01-03'", pA);
  ok(row.out_min === null && row.filled_next_day === 1, "a skipped day stays open, marked as asked");
  st = await pin("2035-01-04", "16:38");
  clock.clockOut(db, TABLET, { token: st.token, lunchMin: 30 }, at("2035-01-04", "16:38"));
  // Friday: in 7:00, out 13:30, no lunch.
  st = await pin("2035-01-05", "07:00");
  clock.clockIn(db, TABLET, { token: st.token }, at("2035-01-05", "07:00"));
  st = await pin("2035-01-05", "13:31");
  clock.clockOut(db, TABLET, { token: st.token, lunchMin: 0 }, at("2035-01-05", "13:31"));
  // Monday 8th: in, still in when Accounts looks.
  st = await pin("2035-01-08", "07:01");
  clock.clockIn(db, TABLET, { token: st.token }, at("2035-01-08", "07:01"));
  ok(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE entity_type = 'clock_punch'").get().n >= 10, "every punch is audited");
  ok(audit.hiddenEntityTypes(new Set(["board.view"])).includes("clock_punch") && !audit.hiddenEntityTypes(new Set(["accounts.view"])).includes("clock_punch"), "punch audit rows show only to accounts.view");

  // ---- the pay run ----
  const run = payroll.createRun(db, ACCT, { startDate: "2035-01-01" });
  const tsA = run.timesheets.find((t) => t.person.id === pA).id;
  const tsB = run.timesheets.find((t) => t.person.id === pB).id;
  let sh = payroll.getTimesheet(db, run.id, tsA);
  const day = (d) => sh.days.find((x) => x.date === d);
  const src = (d) => (sh.clock[d] || {}).source || null;
  eq([day("2035-01-01").startMin, day("2035-01-01").finishMin, day("2035-01-01").lunchMin, src("2035-01-01")], [420, 945, 30, "clock"], "Monday fills 7:00 to 15:45, 30 lunch, from the clock");
  eq([day("2035-01-02").finishMin, src("2035-01-02")], [930, "check"], "Tuesday (given next morning) fills and says Check");
  ok(sh.clock["2035-01-02"].punch.reason.includes("next morning"), "with the reason");
  eq([day("2035-01-03").startMin, src("2035-01-03")], [null, "check"], "Wednesday (not clocked out) stays blank and says Check");
  eq([day("2035-01-04").startMin, day("2035-01-04").finishMin, day("2035-01-04").workedMin, src("2035-01-04")], [405, 1005, 570, "clock"], "Thursday 6:45 to 16:45 less 30: 9.5 hours (OT is decided by the fortnight rules, as typed)");
  eq([day("2035-01-05").finishMin, day("2035-01-05").lunchMin, src("2035-01-05")], [810, 0, "clock"], "Friday 7:00 to 13:30, no lunch");
  eq(src("2035-01-08"), "check", "Monday 8th (still in) says Check");
  ok(sh.clock["2035-01-01"].punch.inAt === "2034-12-31T20:07:55.000Z", "Show punches has the exact press");
  // The same days typed on Bea's sheet give the same figures.
  const typedDays = sh.days.map((d) => ({ date: d.date, startMin: d.startMin, finishMin: d.finishMin, lunchMin: d.lunchMin, pholMin: null, sickMin: null, arlMin: null, onsiteMin: null, job: "" }));
  let shB = payroll.getTimesheet(db, run.id, tsB);
  shB = payroll.saveTimesheet(db, ACCT, run.id, tsB, { days: typedDays, updatedAt: shB.updatedAt });
  eq(sh.totals, shB.totals, "clock days and the same days typed give the same totals, OT and DT");
  eq(shB.clock["2035-01-01"].source, "typed", "Bea's days are Typed");
  const expected = PayMaths.totals((() => {
    const days = sh.days.map((d) => ({ ...d, ...PayMaths.split(d, d.day, payroll.rules(db)) }));
    PayMaths.applyFortnightMinimum(days, payroll.rules(db));
    return days;
  })());
  eq(sh.totals, expected, "the clock days go through the pay maths unchanged");
  let runNow = payroll.getRun(db, run.id);
  eq(runNow.timesheets.find((t) => t.id === tsA).totals, sh.totals, "the run list has the same totals");
  eq(runNow.clockChecks.map((c) => c.date), ["2035-01-02", "2035-01-03", "2035-01-08"], "the run lists the three days that say Check");
  const live = payroll.summary(db, run.id);
  eq(live.rows.find((x) => x.timesheetId === tsA).otMin, sh.totals.otMin, "the summary has the clock days");

  // Saving the sheet as shown keeps the clock days the clock's; a Job added stays Clock.
  const asShown = sh.days.map((d) => ({ date: d.date, startMin: d.startMin, finishMin: d.finishMin, lunchMin: d.lunchMin, pholMin: d.pholMin, sickMin: d.sickMin, arlMin: d.arlMin, onsiteMin: d.onsiteMin, job: d.date === "2035-01-04" ? "J1042" : "" }));
  sh = payroll.saveTimesheet(db, ACCT, run.id, tsA, { days: asShown, updatedAt: sh.updatedAt });
  eq(db.prepare("SELECT date FROM pay_days WHERE timesheet_id = ? ORDER BY date").all(tsA).map((x) => x.date), ["2035-01-04"], "only the day with a Job typed is stored; the others follow the clock");
  eq([src("2035-01-01"), src("2035-01-04")], ["clock", "clock"], "both still say Clock");
  // Typing over Monday keeps the punch and is audited with what the clock said.
  const over = asShown.map((d) => (d.date === "2035-01-01" ? { ...d, startMin: 390 } : d));
  sh = payroll.saveTimesheet(db, ACCT, run.id, tsA, { days: over, updatedAt: sh.updatedAt });
  eq([day("2035-01-01").startMin, src("2035-01-01")], [390, "typed"], "typed over: 6:30, Typed");
  eq(one("SELECT in_min FROM clock_punches WHERE person_id = ? AND date = '2035-01-01'", pA).in_min, 420, "the punch is kept");
  const aud = JSON.parse(one("SELECT before_json FROM audit_log WHERE action = 'timesheet.update' AND entity_id = ? ORDER BY id DESC LIMIT 1", String(tsA)).before_json);
  ok(aud.days["2035-01-01"].clock === true && aud.days["2035-01-01"].startMin === 420, "the audit row shows the clock's 7:00 before the typed 6:30");
  // Clearing a clock day keeps it clear.
  const cleared = over.map((d) => (d.date === "2035-01-05" ? { date: d.date, startMin: null, finishMin: null, lunchMin: null, pholMin: null, sickMin: null, arlMin: null, onsiteMin: null, job: "" } : d));
  sh = payroll.saveTimesheet(db, ACCT, run.id, tsA, { days: cleared, updatedAt: sh.updatedAt });
  eq([day("2035-01-05").startMin, src("2035-01-05")], [null, "typed"], "a clock day cleared on purpose stays clear");
  const back = cleared.map((d, i) => (d.date === "2035-01-05" ? asShown[i] : d));
  sh = payroll.saveTimesheet(db, ACCT, run.id, tsA, { days: back, updatedAt: sh.updatedAt });
  eq([day("2035-01-05").finishMin, src("2035-01-05")], [810, "clock"], "and typed back as the clock had it, it is the clock's again");

  // A clock-out after the page loaded the sheet is not wiped by its save; a job saved early doesn't stop the
  // clock; hours cleared from a day with a job stay clear. (The clock's 2035 stamps are later than any save.)
  const bare = (d) => ({ date: d, startMin: null, finishMin: null, lunchMin: null, pholMin: null, sickMin: null, arlMin: null, onsiteMin: null, job: "" });
  const tue9 = "2035-01-09";
  const pB9 = ins("clock_punches", { person_id: pB, date: tue9, in_at: "x", in_min: 420, in_by: tablet });
  db.prepare("UPDATE clock_punches SET out_at = 'y', out_min = 930, lunch_min = 30 WHERE id = ?").run(pB9);
  const bea = (days) => payroll.saveTimesheet(db, ACCT, run.id, tsB, { days, updatedAt: payroll.getTimesheet(db, run.id, tsB).updatedAt });
  const hrs = (s, d) => [s.days.find((x) => x.date === d).startMin, s.days.find((x) => x.date === d).job, (s.clock[d] || {}).source || null];
  const stampB = (iso) => db.prepare("UPDATE clock_punches SET updated_at = ? WHERE id = ?").run(iso, pB9);
  const beaDays = (o) => typedDays.map((d) => (d.date === tue9 ? { ...bare(tue9), ...o } : d));
  shB = bea(beaDays({ clockSeen: false, onsiteMin: null }).map((d) => (d.date === "2035-01-10" ? { ...d, job: "J7" } : d)));
  eq(hrs(shB, tue9), [420, "", "clock"], "clocked out after the sheet was opened: the save keeps the clock's hours");
  shB = bea(beaDays({ clockSeen: false, job: "J8" }));
  eq(hrs(shB, tue9), [420, "J8", "clock"], "and with a job on the day");
  stampB("2020-01-01T00:00:00.000Z");
  shB = bea(beaDays({ clockSeen: true, job: "J8" }));
  eq(hrs(shB, tue9), [null, "J8", "typed"], "hours cleared on purpose stay clear with the job left on");
  stampB("2035-01-09T04:30:00.000Z");
  shB = payroll.getTimesheet(db, run.id, tsB);
  eq(hrs(shB, tue9), [420, "J8", "clock"], "a clock-out after a save that left only a job fills the day and keeps the job");
  const beaMin = shB.totals.workedMin;

  // Clock days on no sheet are listed, and don't block finalise.
  const pE = ins("pay_people", { name: "Eve" });
  ins("clock_punches", { person_id: pE, date: tue9, in_at: "x", in_min: 420, out_at: "y", out_min: 930, lunch_min: 30, in_by: tablet });
  ins("clock_punches", { person_id: pB, date: "2035-01-13", in_at: "x", in_min: 420, out_at: "y", out_min: 720, lunch_min: 0, in_by: tablet });
  runNow = payroll.getRun(db, run.id);
  eq(runNow.waitingPunches.map((w) => [w.person.id, w.hasSheet, w.dates]), [[pE, false, [tue9]], [pB, true, ["2035-01-13"]]].sort((a, b) => (runNow.waitingPunches[0].person.id === a[0] ? -1 : 1)), "someone with no sheet, and a Saturday, are listed");

  // Check blocks finalise until Looks right.
  r = await status(() => payroll.finalise(db, ACCT, run.id));
  ok(r.status === 409 && r.message.includes("3 clock days say Check") && r.extra.clockChecks.length === 3, `finalise is refused while a day says Check (${r.message})`);
  eq(payroll.getRun(db, run.id).status, "open", "and the run stays open");
  // Accounts types Wednesday's finish, and presses Looks right on the three.
  const wed = back.map((d) => (d.date === "2035-01-03" ? { ...d, startMin: 420, finishMin: 930, lunchMin: 30 } : d));
  sh = payroll.saveTimesheet(db, ACCT, run.id, tsA, { days: wed, updatedAt: sh.updatedAt });
  eq(src("2035-01-03"), "check", "typing the day doesn't clear Check by itself");
  for (const d of ["2035-01-02", "2035-01-03", "2035-01-08"]) {
    const out = clock.markChecked(db, ACCT, String(sh.clock[d].punch.id));
    ok(out.check === false && out.checkedBy && out.checkedBy.id === acct, `Looks right on ${d}`);
  }
  sh = payroll.getTimesheet(db, run.id, tsA);
  eq([src("2035-01-02"), src("2035-01-03"), src("2035-01-08")], ["clock", "typed", null], "after Looks right: Tuesday Clock, Wednesday Typed, Monday 8th blank");
  eq(one("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'clock.check'").n, 3, "Looks right is audited");
  ok(!clock.listForTablet(db, at("2035-01-09", "06:50")).people.some((p) => p.status === "forgot"), "a day Accounts confirmed isn't asked about on the tablet");
  const before = payroll.summary(db, run.id);
  payroll.finalise(db, ACCT, run.id);
  const frozen = payroll.summary(db, run.id);
  eq(frozen.totals, before.totals, "the frozen summary is the live one");
  shB = payroll.getTimesheet(db, run.id, tsB);
  eq([shB.totals.workedMin, one("SELECT start_min AS s, job FROM pay_days WHERE timesheet_id = ? AND date = ?", tsB, tue9)], [beaMin, { s: 420, job: "J8" }], "finalise writes the clock's hours into the day that had only a job");
  ok(db.prepare("SELECT COUNT(*) AS n FROM pay_days WHERE timesheet_id = ?").get(tsA).n >= 5, "finalise copies the clock days into the sheet");
  db.prepare("UPDATE clock_punches SET out_min = 1200 WHERE person_id = ? AND date = '2035-01-04'").run(pA);
  eq(payroll.getTimesheet(db, run.id, tsA).totals, sh.totals, "a finalised run doesn't move when a punch changes");

  // ---- OT and DT: a long fortnight on the clock is paid exactly as the same fortnight typed ----
  const pC = ins("pay_people", { name: "Cal" });
  const pD = ins("pay_people", { name: "Dee" });
  const long = PayMaths.fortnightDates("2035-01-15");
  for (const d of long) {
    // 6:00 to 18:30 with 30 min lunch, Fridays 6:00 to 16:00: OT and DT every day.
    const fri = PayMaths.dayKeyOf(d) === "fri";
    ins("clock_punches", { person_id: pC, date: d, in_at: "x", in_min: 360, out_at: "y", out_min: fri ? 960 : 1110, lunch_min: 30, in_by: tablet });
  }
  const run2 = payroll.createRun(db, ACCT, { startDate: "2035-01-15" });
  const tsC = run2.timesheets.find((t) => t.person.id === pC).id;
  const tsD = run2.timesheets.find((t) => t.person.id === pD).id;
  const shC = payroll.getTimesheet(db, run2.id, tsC);
  let shD = payroll.getTimesheet(db, run2.id, tsD);
  shD = payroll.saveTimesheet(db, ACCT, run2.id, tsD, {
    days: shC.days.map((d) => ({ date: d.date, startMin: d.startMin, finishMin: d.finishMin, lunchMin: d.lunchMin, pholMin: null, sickMin: null, arlMin: null, onsiteMin: null, job: "" })),
    updatedAt: shD.updatedAt,
  });
  ok(shC.totals.otMin > 0 && shC.totals.dtMin > 0, `the clock fortnight has OT and DT (${JSON.stringify(shC.totals)})`);
  eq(shC.totals, shD.totals, "OT, DT and normal time are the same as typed");
  payroll.finalise(db, ACCT, run2.id);
  const s2 = payroll.summary(db, run2.id);
  eq(["normalMin", "otMin", "dtMin"].map((k) => s2.rows.find((x) => x.timesheetId === tsC)[k]), ["normalMin", "otMin", "dtMin"].map((k) => shD.totals[k]), "and the finalised summary carries them");

  // ---- two older days left open: answering for the latest lets them clock in ----
  const pF = ins("pay_people", { name: "Flo" });
  const pinF = (await clock.setPin(db, ACCT, String(pF))).pin;
  for (const d of ["2035-02-05", "2035-02-06"]) ins("clock_punches", { person_id: pF, date: d, in_at: "x", in_min: 420, in_by: tablet });
  st = await clock.checkPin(db, TABLET, { personId: String(pF), pin: pinF }, at("2035-02-07", "07:00"));
  eq([st.mode, st.forgot.date], ["forgot", "2035-02-06"], "the latest open day is asked about");
  done = clock.forgot(db, TABLET, { token: st.token, finishMin: 930, lunchMin: 30 }, at("2035-02-07", "07:00"));
  eq(done.mode, "clocked_in", "with two days open, one answer clocks them in");
  eq(db.prepare("SELECT out_min AS o, filled_next_day AS f FROM clock_punches WHERE person_id = ? ORDER BY date").all(pF), [{ o: null, f: 1 }, { o: 930, f: 1 }, { o: null, f: 0 }], "the older day stays open for the office");

  // ---- Not clocked out, 9:00 weekdays, Off unless switched On ----
  eq(settings.get(db, "messages.clock_missed"), "0", "Not clocked out ships Off");
  st = await pin("2035-01-09", "07:00");
  clock.clockIn(db, TABLET, { token: st.token }, at("2035-01-09", "07:00"));
  const bells = () => one("SELECT COUNT(*) AS n FROM notifications WHERE kind = 'clock.missed'").n;
  let out = clock.missedRun(db, { now: at("2035-01-10", "09:05") });
  ok(out.ran && bells() === 0, "Off: nothing is sent");
  settings.set(db, "messages.clock_missed", "1", null, { audit: false });
  out = clock.missedRun(db, { now: at("2035-01-10", "09:30") });
  ok(!out.ran, "the day Off counts as done");
  st = await pin("2035-01-10", "07:00");
  ok(st.mode === "forgot", "Wednesday 10th: Tuesday 9th is asked about");
  clock.forgot(db, TABLET, { token: st.token, skip: true }, at("2035-01-10", "07:00"));
  ok(!clock.missedRun(db, { now: at("2035-01-11", "08:59") }).ran, "not before 9:00");
  out = clock.missedRun(db, { now: at("2035-01-11", "09:00") });
  ok(out.ran && out.belled === 1 && bells() === 1, "On: one bell to Accounts at 9:00");
  const n = one("SELECT title, body FROM notifications WHERE kind = 'clock.missed'");
  ok(n.title === "Not clocked out: 1 person" && n.body.includes("Wednesday"), `it names who and which day (${n.title}: ${n.body})`);
  ok(!clock.missedRun(db, { now: at("2035-01-11", "10:00") }).ran, "once a day");
  ok(!clock.missedRun(db, { now: at("2035-01-13", "09:30") }).ran, "not at the weekend");

  console.log(`clock-check: ok (${asserted} checks)`);
  process.exit(0);
}
process.on("exit", () => {
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch {
    /* Windows may still hold the database */
  }
});
main();
