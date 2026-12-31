// The workshop clock (0.2.62, docs/plans/clock-plan.md): staff clock in and out on the workshop tablets
// with their name and a 4-digit PIN, and the times pre-fill the pay run for Accounts to check.
//
//  - One clock_punches row per person per Melbourne date (migration 091). The exact press is kept
//    (in_at, out_at) beside the time rounded to the nearest 15 minutes (in_min, out_min).
//  - A punch left open on an earlier day is a forgotten clock-out. The next time that person taps their
//    name the tablet asks when they finished (or they skip and leave it to the office); either way the day
//    says Check on the pay run until Accounts presses Looks right.
//  - PINs are hashed as passwords (lib/password.js). Five wrong tries lock that name for 5 minutes. A
//    PIN is set or reset on the person's People file by invoices.edit holders and shown once.
//  - The pay run reads the punches through forSheets()/sourceFor() (lib/payroll.js); nothing here writes
//    pay_days.
// Every function takes db first. Times are Melbourne (Australia/Sydney, the same zone) through lib/time.js.
const crypto = require("crypto");
const audit = require("./audit");
const notify = require("./notify");
const settings = require("./settings");
const automessages = require("./automessages");
const payroll = require("./payroll");
const password = require("./password");
const PayMaths = require("../public/paymaths");
const { HttpError, bad, notFound, conflict } = require("./httperror");
const { sydneyParts, addDays, nowIso, parseDateUTC } = require("./time");

const ROUND_MIN = 15;
const LUNCH_CHOICES = [0, 30, 45, 60];
const PIN_MAX_FAILS = 5;
const LOCK_MS = 5 * 60 * 1000;
const TOKEN_MS = 90 * 1000; // a PIN check is good for one action within this
const UNDO_MS = 30 * 1000;
const UNDO_GRACE_MS = 3 * 1000; // the tablet's tap and the network
const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MISSED_HOUR = 9;
const MISSED_LAST = "clock.missed_last";
const CHECK_MS = 60 * 1000;

// ---------------------------------------------------------------- time ---

// The nearest 15 minutes, both ways (7:07 -> 7:00, 7:08 -> 7:15), from minutes after midnight.
function roundMin(min) {
  return Math.min(1440, Math.max(0, Math.round(min / ROUND_MIN) * ROUND_MIN));
}

// {date, min, iso} for an instant: the Melbourne date, the minutes after midnight there, the UTC stamp.
function moment(now = new Date()) {
  const p = sydneyParts(now);
  return { date: p.date, min: p.hour * 60 + p.minute, iso: now.toISOString() };
}

function hm(min) {
  if (min == null) return "";
  return `${Math.floor(min / 60)}:${String(min % 60).padStart(2, "0")}`;
}

function weekdayName(date) {
  return WEEKDAY_NAMES[parseDateUTC(date).getUTCDay()];
}

// The weekday before `date` (Friday for a Monday).
function prevWeekday(date) {
  let d = addDays(date, -1);
  while ([0, 6].includes(parseDateUTC(d).getUTCDay())) d = addDays(d, -1);
  return d;
}

// --------------------------------------------------------------- people ---

// "Alex B": the first name (or the board or own name) and the surname's first letter.
function shortName(p) {
  const first = (p.firstName || p.baseName || p.name || "").trim();
  const sn = (p.surname || "").trim();
  return sn ? `${first} ${sn.charAt(0).toUpperCase()}` : first;
}

// The tablet's id for a person: the pay_people id, or "w<workerId>" for a board worker with no row yet.
function refOf(p) {
  return p.id != null ? String(p.id) : `w${p.workerId}`;
}

// Everyone on the pay run, as the tablets show them, in first-name order.
function clockPeople(db) {
  return payroll
    .listPeople(db)
    .filter((p) => p.onPayRun && !p.archived)
    .map((p) => ({ ...p, ref: refOf(p), short: shortName(p) }))
    .sort((a, b) => a.short.localeCompare(b.short, "en", { sensitivity: "base" }) || a.ref.localeCompare(b.ref));
}

// The person on the pay run for a tablet id, or null (never says why).
function personFor(db, ref) {
  const s = String(ref == null ? "" : ref);
  if (!/^w?[1-9]\d{0,9}$/.test(s)) return null;
  return clockPeople(db).find((p) => p.ref === s) || null;
}

// A punch the person was not asked about yet: open, on an earlier day, not confirmed by Accounts.
function pendingForgot(db, pid, today) {
  if (pid == null) return null;
  return (
    db
      .prepare(
        `SELECT * FROM clock_punches WHERE person_id = ? AND date < ? AND out_min IS NULL AND filled_next_day = 0
            AND checked_at IS NULL ORDER BY date DESC LIMIT 1`
      )
      .get(pid, today) || null
  );
}

function todayPunch(db, pid, today) {
  if (pid == null) return null;
  return db.prepare("SELECT * FROM clock_punches WHERE person_id = ? AND date = ?").get(pid, today) || null;
}

// "Yesterday" or the day's name.
function dayWord(date, today) {
  return date === addDays(today, -1) ? "Yesterday" : weekdayName(date);
}

// GET /api/clock/people: the tiles. status: in | out | forgot | leave | none.
function listForTablet(db, now = new Date()) {
  const m = moment(now);
  const people = clockPeople(db);
  const pids = people.filter((p) => p.id != null).map((p) => p.id);
  const today = new Map();
  const forgot = new Map();
  if (pids.length) {
    const marks = pids.map(() => "?").join(",");
    for (const r of db.prepare(`SELECT * FROM clock_punches WHERE date = ? AND person_id IN (${marks})`).all(m.date, ...pids)) today.set(r.person_id, r);
    for (const r of db
      .prepare(
        `SELECT * FROM clock_punches WHERE date < ? AND out_min IS NULL AND filled_next_day = 0 AND checked_at IS NULL
            AND person_id IN (${marks}) ORDER BY date`
      )
      .all(m.date, ...pids)) forgot.set(r.person_id, r);
  }
  const onLeave = new Set(
    db
      .prepare("SELECT worker_id FROM leave WHERE removed_at IS NULL AND date_from <= ? AND date_to >= ?")
      .all(m.date, m.date)
      .map((r) => r.worker_id)
  );
  const out = people.map((p) => {
    const t = p.id != null ? today.get(p.id) : null;
    const f = p.id != null ? forgot.get(p.id) : null;
    let status = "none";
    let text = "Not in";
    if (t && t.out_min == null) {
      status = "in";
      text = `In since ${hm(t.in_min)}`;
    } else if (f) {
      status = "forgot";
      text = `${dayWord(f.date, m.date)} not clocked out`;
    } else if (t) {
      status = "out";
      text = `Out at ${hm(t.out_min)}`;
    } else if (p.workerId != null && onLeave.has(p.workerId)) {
      status = "leave";
      text = "On leave today";
    }
    return { id: p.ref, name: p.short, status, text };
  });
  return {
    date: m.date,
    now: m.iso,
    inCount: out.filter((p) => p.status === "in").length,
    people: out,
    roundMin: ROUND_MIN,
    lunchChoices: LUNCH_CHOICES,
    appVersion: require("../package.json").version,
  };
}

// ---------------------------------------------------------------- tokens ---
// A PIN check gives the tablet a token good for one action on that person within 90 seconds; a clock-in
// gives one good for its Undo. Kept in memory: a restart only means typing the PIN again.

const tokens = new Map(); // token -> {pid, exp, kind}

function issueToken(pid, kind, ms) {
  const now = Date.now();
  for (const [k, v] of tokens) if (v.exp < now) tokens.delete(k);
  const token = crypto.randomBytes(24).toString("base64url");
  tokens.set(token, { pid, kind, exp: now + ms });
  return token;
}

function takeToken(token, kinds) {
  const t = typeof token === "string" ? tokens.get(token) : null;
  if (!t || t.exp < Date.now() || !kinds.includes(t.kind)) {
    throw new HttpError(409, "That took too long. Tap your name and enter your PIN again.", { again: true });
  }
  tokens.delete(token);
  return t.pid;
}

// ------------------------------------------------------------------ PINs ---

function pinRow(db, pid) {
  return db
    .prepare("SELECT id, clock_pin_hash, clock_pin_set_at, clock_pin_fails, clock_locked_until FROM pay_people WHERE id = ?")
    .get(pid);
}

function lockedUntil(row, nowMs = Date.now()) {
  const at = row && row.clock_locked_until ? Date.parse(row.clock_locked_until) : NaN;
  return Number.isFinite(at) && at > nowMs ? at : null;
}

function minutesWord(ms) {
  const n = Math.max(1, Math.ceil(ms / 60000));
  return `${n} minute${n === 1 ? "" : "s"}`;
}

// What the tablet does next for this person.
function stateFor(db, p, now = new Date()) {
  const m = moment(now);
  const t = todayPunch(db, p.id, m.date);
  const f = pendingForgot(db, p.id, m.date);
  const person = { id: p.ref, name: p.short, firstName: (p.firstName || p.baseName || "").trim() || p.short };
  if (t && t.out_min == null) {
    const sinceIn = now.getTime() - Date.parse(t.in_at);
    return {
      mode: "out",
      person,
      inMin: t.in_min,
      inAt: t.in_at,
      nowMin: m.min,
      outMin: roundMin(m.min),
      canUndo: sinceIn <= UNDO_MS,
    };
  }
  if (t) return { mode: "done", person, inMin: t.in_min, outMin: t.out_min, lunchMin: t.lunch_min };
  if (f) {
    return {
      mode: "forgot",
      person,
      forgot: { date: f.date, day: dayWord(f.date, m.date), weekday: weekdayName(f.date), inMin: f.in_min },
      nowMin: m.min,
      inMin: roundMin(m.min),
    };
  }
  return { mode: "in", person, nowMin: m.min, inMin: roundMin(m.min) };
}

// POST /api/clock/pin {personId, pin}: checks the PIN. Answers {token, ...state}; 400 for a wrong PIN
// (and for anyone not on the list, so the API never says more than the tiles do), 423 while locked.
async function checkPin(db, req, body, now = new Date()) {
  const b = body && typeof body === "object" ? body : {};
  const pin = typeof b.pin === "string" ? b.pin : "";
  if (!/^\d{4}$/.test(pin)) throw bad("Enter your 4-digit PIN");
  const p = personFor(db, b.personId);
  if (!p) throw new HttpError(400, "Wrong PIN", { triesLeft: null });
  const row = p.id == null ? null : pinRow(db, p.id);
  if (!row || !row.clock_pin_hash) throw conflict("You don't have a PIN yet. Ask the office to set one.");
  const lock = lockedUntil(row, now.getTime());
  if (lock) {
    throw new HttpError(423, `Too many wrong tries. Your name is locked for ${minutesWord(lock - now.getTime())}.`, {
      lockedUntil: new Date(lock).toISOString(),
    });
  }
  const auth = require("./auth");
  if (!auth.tryAcquireScrypt()) throw new HttpError(429, "Busy, try again", { retryAfterSec: 2 });
  let good;
  try {
    good = await password.verifySecret(pin, row.clock_pin_hash);
  } finally {
    auth.releaseScrypt();
  }
  if (!good) {
    const out = db.transaction(() => {
      const r = pinRow(db, p.id);
      // A lock that has run out starts the count again.
      const fails = (r.clock_locked_until && !lockedUntil(r, now.getTime()) ? 0 : Number(r.clock_pin_fails) || 0) + 1;
      if (fails >= PIN_MAX_FAILS) {
        const until = new Date(now.getTime() + LOCK_MS).toISOString();
        db.prepare("UPDATE pay_people SET clock_pin_fails = 0, clock_locked_until = ? WHERE id = ?").run(until, p.id);
        audit.log(req, { action: "clock.pin_locked", entityType: "pay_person", entityId: p.id, after: { name: p.name, lockedUntil: until } });
        return { locked: until };
      }
      db.prepare("UPDATE pay_people SET clock_pin_fails = ?, clock_locked_until = NULL WHERE id = ?").run(fails, p.id);
      return { triesLeft: PIN_MAX_FAILS - fails };
    })();
    if (out.locked) {
      throw new HttpError(423, "Too many wrong tries. Your name is locked for 5 minutes.", { lockedUntil: out.locked });
    }
    throw new HttpError(400, "Wrong PIN", { triesLeft: out.triesLeft });
  }
  if (Number(row.clock_pin_fails) || row.clock_locked_until) {
    db.prepare("UPDATE pay_people SET clock_pin_fails = 0, clock_locked_until = NULL WHERE id = ?").run(p.id);
  }
  return { token: issueToken(p.id, "pin", TOKEN_MS), ...stateFor(db, p, now) };
}

function personByPid(db, pid) {
  const p = payroll.personById(db, pid);
  if (!p) throw notFound();
  return { ...p, ref: refOf(p), short: shortName(p) };
}

function punchAudit(row) {
  return {
    date: row.date,
    inAt: row.in_at,
    inMin: row.in_min,
    outAt: row.out_at,
    outMin: row.out_min,
    lunchMin: row.lunch_min,
    filledNextDay: !!row.filled_next_day,
  };
}

function userId(req) {
  return (req && req.user && req.user.id) || null;
}

function insertIn(db, req, p, now) {
  const m = moment(now);
  if (todayPunch(db, p.id, m.date)) throw conflict("You are already clocked in today.");
  if (pendingForgot(db, p.id, m.date)) throw conflict("Tell us when you finished last time first.");
  const inMin = roundMin(m.min);
  const info = db
    .prepare("INSERT INTO clock_punches (person_id, date, in_at, in_min, in_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(p.id, m.date, m.iso, inMin, userId(req), m.iso, m.iso);
  const id = Number(info.lastInsertRowid);
  audit.log(req, { action: "clock.in", entityType: "clock_punch", entityId: id, after: { person: p.name, personId: p.id, date: m.date, inAt: m.iso, inMin } });
  return { id, date: m.date, inAt: m.iso, inMin, pressedMin: m.min };
}

function clockedIn(db, p, punch) {
  return {
    mode: "clocked_in",
    person: { id: p.ref, name: p.short, firstName: (p.firstName || p.baseName || "").trim() || p.short },
    inMin: punch.inMin,
    pressedMin: punch.pressedMin,
    inAt: punch.inAt,
    undoToken: issueToken(p.id, "undo", UNDO_MS + UNDO_GRACE_MS),
    undoSeconds: UNDO_MS / 1000,
  };
}

// POST /api/clock/in {token}.
function clockIn(db, req, body, now = new Date()) {
  const pid = takeToken(body && body.token, ["pin"]);
  const p = personByPid(db, pid);
  const punch = db.transaction(() => insertIn(db, req, p, now))();
  return clockedIn(db, p, punch);
}

function lunchOf(v) {
  if (!Number.isInteger(v) || !LUNCH_CHOICES.includes(v)) throw bad("Choose how long your lunch was");
  return v;
}

// POST /api/clock/out {token, lunchMin}.
function clockOut(db, req, body, now = new Date()) {
  const b = body && typeof body === "object" ? body : {};
  const lunch = lunchOf(b.lunchMin);
  const pid = takeToken(b.token, ["pin"]);
  const p = personByPid(db, pid);
  const m = moment(now);
  const out = db.transaction(() => {
    const t = todayPunch(db, p.id, m.date);
    if (!t || t.out_min != null) throw conflict("You aren't clocked in today.");
    const outMin = roundMin(m.min);
    db.prepare("UPDATE clock_punches SET out_at = ?, out_min = ?, lunch_min = ?, out_by = ?, updated_at = ? WHERE id = ?").run(
      m.iso,
      outMin,
      lunch,
      userId(req),
      m.iso,
      t.id
    );
    audit.log(req, {
      action: "clock.out",
      entityType: "clock_punch",
      entityId: t.id,
      after: { person: p.name, personId: p.id, date: m.date, outAt: m.iso, outMin, lunchMin: lunch },
    });
    return { inMin: t.in_min, outMin, pressedMin: m.min };
  })();
  return {
    mode: "clocked_out",
    person: { id: p.ref, name: p.short, firstName: (p.firstName || p.baseName || "").trim() || p.short },
    inMin: out.inMin,
    outMin: out.outMin,
    pressedMin: out.pressedMin,
    lunchMin: lunch,
    workedMin: Math.max(0, out.outMin - out.inMin - lunch),
  };
}

// POST /api/clock/forgot {token, finishMin, lunchMin} or {token, skip: true}: answers the forgotten
// clock-out, then clocks the person in. Either way the day stays Check on the pay run.
function forgot(db, req, body, now = new Date()) {
  const b = body && typeof body === "object" ? body : {};
  const skip = b.skip === true;
  let finish = null;
  let lunch = null;
  if (!skip) {
    lunch = lunchOf(b.lunchMin);
    if (!Number.isInteger(b.finishMin) || b.finishMin % ROUND_MIN !== 0 || b.finishMin < 0 || b.finishMin > 1440) {
      throw bad("Choose the time you finished");
    }
    finish = b.finishMin;
  }
  const pid = takeToken(b.token, ["pin"]);
  const p = personByPid(db, pid);
  const m = moment(now);
  const punch = db.transaction(() => {
    const f = pendingForgot(db, p.id, m.date);
    if (!f) throw conflict("There's nothing to fill in. Tap your name again.");
    if (!skip && finish <= f.in_min) throw bad(`Your finish has to be after ${hm(f.in_min)}, when you clocked in`);
    db.prepare("UPDATE clock_punches SET out_min = ?, lunch_min = ?, out_by = ?, filled_next_day = 1, updated_at = ? WHERE id = ?").run(
      finish,
      lunch,
      skip ? null : userId(req),
      m.iso,
      f.id
    );
    audit.log(req, {
      action: skip ? "clock.forgot_skip" : "clock.forgot_fill",
      entityType: "clock_punch",
      entityId: f.id,
      before: punchAudit(f),
      after: { person: p.name, personId: p.id, date: f.date, outMin: finish, lunchMin: lunch, filledNextDay: true, givenAt: m.iso },
    });
    // Only the latest day is asked about. Any older open day is left for the office (Check on the pay run),
    // or it would stop this clock-in and every one after it.
    for (let o = pendingForgot(db, p.id, m.date); o; o = pendingForgot(db, p.id, m.date)) {
      db.prepare("UPDATE clock_punches SET filled_next_day = 1, updated_at = ? WHERE id = ?").run(m.iso, o.id);
      audit.log(req, {
        action: "clock.forgot_skip",
        entityType: "clock_punch",
        entityId: o.id,
        before: punchAudit(o),
        after: { person: p.name, personId: p.id, date: o.date, outMin: null, lunchMin: null, filledNextDay: true, givenAt: m.iso },
      });
    }
    return insertIn(db, req, p, now);
  })();
  return clockedIn(db, p, punch);
}

// POST /api/clock/undo {token}: takes back a clock-in made in the last 30 seconds (the token from the
// clock-in, or a fresh PIN check).
function undo(db, req, body, now = new Date()) {
  const pid = takeToken(body && body.token, ["undo", "pin"]);
  const p = personByPid(db, pid);
  const m = moment(now);
  db.transaction(() => {
    const t = todayPunch(db, p.id, m.date);
    if (!t || t.out_min != null) throw conflict("There's no clock-in to undo.");
    if (now.getTime() - Date.parse(t.in_at) > UNDO_MS + UNDO_GRACE_MS) {
      throw conflict("It's more than 30 seconds since you clocked in, so it can't be undone here. Tell the office.");
    }
    db.prepare("DELETE FROM clock_punches WHERE id = ?").run(t.id);
    audit.log(req, { action: "clock.undo", entityType: "clock_punch", entityId: t.id, before: { person: p.name, personId: p.id, ...punchAudit(t) } });
  })();
  return { mode: "undone", person: { id: p.ref, name: p.short } };
}

// --------------------------------------------------------- the office side ---

// GET /api/clock/pins/:id: the Clock section of a People file.
function pinInfo(db, rawId, now = new Date()) {
  const employees = require("./employees");
  const ref = employees.personRef(db, rawId);
  const row = ref.pid == null ? null : pinRow(db, ref.pid);
  const p = ref.pid == null ? payroll.listPeople(db, { all: true }).find((x) => x.workerId === ref.workerId) : payroll.personById(db, ref.pid);
  if (!p) throw notFound();
  const lock = row ? lockedUntil(row, now.getTime()) : null;
  return {
    set: !!(row && row.clock_pin_hash),
    setAt: row && row.clock_pin_hash ? row.clock_pin_set_at : null,
    locked: !!lock,
    lockedUntil: lock ? new Date(lock).toISOString() : null,
    wrongTries: row && !lock ? Number(row.clock_pin_fails) || 0 : 0,
    onTablets: !!(p.onPayRun && !p.archived),
    tabletName: shortName(p),
  };
}

// POST /api/clock/pins/:id: a new random 4-digit PIN, answered once and stored hashed. Gives a board
// worker with no pay_people row one first (as pay-run writes do).
async function setPin(db, req, rawId) {
  const employees = require("./employees");
  const ref0 = employees.personRef(db, rawId);
  const p0 = ref0.pid == null ? null : payroll.personById(db, ref0.pid);
  if (p0 && p0.archived) throw conflict("This person is archived");
  const pin = String(crypto.randomInt(0, 10000)).padStart(4, "0");
  const hash = await password.hashSecret(pin);
  const setAt = nowIso();
  db.transaction(() => {
    const ref = employees.personRef(db, rawId, { write: true });
    const before = pinRow(db, ref.pid);
    db.prepare("UPDATE pay_people SET clock_pin_hash = ?, clock_pin_set_at = ?, clock_pin_fails = 0, clock_locked_until = NULL, updated_at = ? WHERE id = ?").run(
      hash,
      setAt,
      setAt,
      ref.pid
    );
    const p = payroll.personById(db, ref.pid);
    audit.log(req, {
      action: before && before.clock_pin_hash ? "clock.pin_reset" : "clock.pin_set",
      entityType: "pay_person",
      entityId: ref.pid,
      before: { pinSetAt: before ? before.clock_pin_set_at : null },
      after: { name: p ? p.name : null, pinSetAt: setAt },
    });
  })();
  return { pin, ...pinInfo(db, rawId) };
}

// POST /api/clock/pins/:id/unlock.
function unlockPin(db, req, rawId) {
  const employees = require("./employees");
  const ref = employees.personRef(db, rawId);
  if (ref.pid == null) return pinInfo(db, rawId);
  db.transaction(() => {
    const row = pinRow(db, ref.pid);
    if (!row.clock_locked_until && !Number(row.clock_pin_fails)) return;
    db.prepare("UPDATE pay_people SET clock_pin_fails = 0, clock_locked_until = NULL WHERE id = ?").run(ref.pid);
    const p = payroll.personById(db, ref.pid);
    audit.log(req, { action: "clock.pin_unlock", entityType: "pay_person", entityId: ref.pid, before: { lockedUntil: row.clock_locked_until, wrongTries: row.clock_pin_fails }, after: { name: p ? p.name : null } });
  })();
  return pinInfo(db, rawId);
}

// GET /api/clock/settings: Settings > Workshop clock (read only).
function settingsView(db) {
  const logins = db
    .prepare(
      `SELECT u.id, u.username, u.display_name, u.disabled, u.last_login_at FROM users u
         JOIN user_roles r ON r.user_id = u.id AND r.role = 'clock' ORDER BY u.display_name COLLATE NOCASE`
    )
    .all()
    .map((u) => ({ id: u.id, username: u.username, displayName: u.display_name, disabled: !!u.disabled, lastLoginAt: u.last_login_at || null }));
  const withPin = db.prepare("SELECT COUNT(*) AS n FROM pay_people WHERE clock_pin_hash IS NOT NULL").get().n;
  return {
    roundMin: ROUND_MIN,
    lunchChoices: LUNCH_CHOICES,
    logins,
    onTablets: clockPeople(db).length,
    withPin: Number(withPin),
    missedAlertOn: automessages.allowed(db, "clock_missed"),
  };
}

// ------------------------------------------------------------- the pay run ---

// Check: not clocked out, given next morning, or times that don't make a day; until Looks right.
function punchProblem(r) {
  if (r.out_min == null) return "open";
  if (PayMaths.dayProblem({ startMin: r.in_min, finishMin: r.out_min, lunchMin: r.lunch_min })) return "times";
  if (r.filled_next_day) return "next_day";
  return null;
}

function needsCheck(r) {
  return !r.checked_at && punchProblem(r) !== null;
}

// The Start, Finish and Lunch a punch fills, or null when its times don't make a day (open, or out at or
// before in): those days stay blank for Accounts.
function fillOf(r) {
  if (r.out_min == null) return null;
  const d = { startMin: r.in_min, finishMin: r.out_min, lunchMin: r.lunch_min == null ? null : r.lunch_min };
  return PayMaths.dayProblem(d) ? null : d;
}

// The sentence beside a Check day.
function checkReason(r, name) {
  const who = (name || "").trim() || "They";
  if (r.out_min == null) return r.filled_next_day ? `Not clocked out; ${who} left it for the office` : `In at ${hm(r.in_min)}, not clocked out`;
  if (PayMaths.dayProblem({ startMin: r.in_min, finishMin: r.out_min, lunchMin: r.lunch_min })) {
    return `The clock times don't make a day (in ${hm(r.in_min)}, out ${hm(r.out_min)}, lunch ${r.lunch_min || 0} min)`;
  }
  return `Not clocked out; ${who} gave ${hm(r.out_min)} at the tablet next morning`;
}

function punchOut(db, r, name) {
  const checkedBy = r.checked_by ? db.prepare("SELECT display_name FROM users WHERE id = ?").get(r.checked_by) : null;
  return {
    id: r.id,
    date: r.date,
    inAt: r.in_at,
    inMin: r.in_min,
    outAt: r.out_at,
    outMin: r.out_min,
    lunchMin: r.lunch_min,
    filledNextDay: !!r.filled_next_day,
    problem: punchProblem(r),
    check: needsCheck(r),
    reason: punchProblem(r) ? checkReason(r, name) : null,
    checkedAt: r.checked_at || null,
    checkedBy: r.checked_by ? { id: r.checked_by, name: checkedBy ? checkedBy.display_name : "" } : null,
  };
}

// Map(person_id -> Map(date -> punch row)) for these people over the run's ten weekdays.
function forSheets(db, startDate, personIds) {
  const out = new Map();
  const ids = [...new Set(personIds.filter((x) => x != null))];
  if (!ids.length) return out;
  const dates = PayMaths.fortnightDates(startDate);
  const rows = db
    .prepare(
      `SELECT * FROM clock_punches WHERE person_id IN (${ids.map(() => "?").join(",")})
          AND date IN (${dates.map(() => "?").join(",")})`
    )
    .all(...ids, ...dates);
  for (const r of rows) {
    if (!out.has(r.person_id)) out.set(r.person_id, new Map());
    out.get(r.person_id).set(r.date, r);
  }
  return out;
}

// The day's source on the pay run: check | clock | typed | null.
function sourceFor(punch, stored) {
  if (punch && needsCheck(punch)) return "check";
  if (punch) {
    const f = fillOf(punch);
    if (!stored) return f ? "clock" : null;
    if (f && stored.startMin === f.startMin && stored.finishMin === f.finishMin && stored.lunchMin === f.lunchMin) return "clock";
    return "typed";
  }
  return stored ? "typed" : null;
}

// POST /api/clock/punches/:id/check: Accounts' "Looks right".
function markChecked(db, req, rawId) {
  const id = typeof rawId === "string" && /^[1-9]\d{0,12}$/.test(rawId) ? Number(rawId) : null;
  if (!id) throw notFound();
  return db.transaction(() => {
    const r = db.prepare("SELECT * FROM clock_punches WHERE id = ?").get(id);
    if (!r) throw notFound();
    const p = payroll.personById(db, r.person_id);
    if (r.checked_at) return punchOut(db, r, p && shortName(p));
    const at = nowIso();
    // updated_at stays: it says when the times last changed, which the pay run compares with a sheet's save.
    db.prepare("UPDATE clock_punches SET checked_by = ?, checked_at = ? WHERE id = ?").run(userId(req), at, id);
    audit.log(req, {
      action: "clock.check",
      entityType: "clock_punch",
      entityId: id,
      before: punchAudit(r),
      after: { person: p ? p.name : null, personId: r.person_id, date: r.date, checked: true },
    });
    return punchOut(db, db.prepare("SELECT * FROM clock_punches WHERE id = ?").get(id), p && shortName(p));
  })();
}

// ------------------------------------------------- Not clocked out (9:00 alert) ---

// The weekday 9:00 bell to accounts.view holders listing who didn't clock out on the last weekday (and
// any weekend day since). Behind its switch (Settings > Automatic messages), which ships Off.
function missedDue(now, lastRun) {
  const p = sydneyParts(now);
  if (p.weekday > 5 || p.hour < MISSED_HOUR || p.date === lastRun) return null;
  return p.date;
}

function missedRun(db, { force = false, now = new Date() } = {}) {
  const today = sydneyParts(now).date;
  if (!force) {
    if (!missedDue(now, settings.get(db, MISSED_LAST))) return { date: today, ran: false, belled: 0 };
    settings.set(db, MISSED_LAST, today, null, { audit: false });
    // Off: today counts as done, so it never comes late.
    if (!automessages.allowed(db, "clock_missed")) return { date: today, ran: true, belled: 0 };
  }
  const from = prevWeekday(today);
  const rows = db
    .prepare(
      `SELECT c.date, c.person_id FROM clock_punches c
        WHERE c.date >= ? AND c.date < ? AND c.out_min IS NULL AND c.checked_at IS NULL ORDER BY c.date, c.person_id`
    )
    .all(from, today);
  if (!rows.length) return { date: today, ran: true, belled: 0 };
  const names = rows.map((r) => {
    const p = payroll.personById(db, r.person_id);
    return `${p ? p.name : "Someone"} (${weekdayName(r.date)})`;
  });
  const start = payroll.currentStart(db, from);
  const pr = db.prepare("SELECT id FROM pay_runs WHERE start_date = ?").get(start);
  const belled = notify.toKey(db, "accounts.view", {
    kind: "clock.missed",
    title: `Not clocked out: ${rows.length} ${rows.length === 1 ? "person" : "people"}`,
    body: `${names.join(", ")}. The day says Check on the pay run.`,
    link: pr ? `/payrun.html?id=${pr.id}` : "/payruns.html",
  });
  return { date: today, ran: true, belled };
}

let started = false;
function start(db) {
  if (process.env.CLOCK_MISSED_DISABLED === "1" || started) return;
  started = true;
  try {
    // A fresh install or the upgrade itself doesn't send on the day it starts (as the pay run ping).
    if (settings.get(db, MISSED_LAST) == null) settings.set(db, MISSED_LAST, sydneyParts().date, null, { audit: false });
  } catch (e) {
    console.error("[clock] seeding the not-clocked-out alert's last run failed:", e && e.message ? e.message : e);
  }
  const timer = setInterval(() => {
    try {
      const out = missedRun(db);
      if (out.ran && out.belled) console.log(`[clock] not clocked out for ${out.date}: ${out.belled} bell(s)`);
    } catch (e) {
      console.error("[clock] not-clocked-out alert failed:", e && e.message ? e.message : e);
    }
  }, CHECK_MS);
  timer.unref();
}

module.exports = {
  ROUND_MIN,
  LUNCH_CHOICES,
  roundMin,
  moment,
  shortName,
  listForTablet,
  checkPin,
  clockIn,
  clockOut,
  forgot,
  undo,
  pinInfo,
  setPin,
  unlockPin,
  settingsView,
  forSheets,
  fillOf,
  needsCheck,
  punchOut,
  sourceFor,
  markChecked,
  missedDue,
  missedRun,
  start,
};
