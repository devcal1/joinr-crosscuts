// Employee merge, archive, look-alike names and Possible duplicates (0.2.34, Todd 2026-12-04,
// docs/plans/employee-merge-plan.md). One file per person: a duplicate's records move to the file that
// is kept, the kept file's blank details are filled from the duplicate, anything of the duplicate's
// that differed is written into one admin log entry on the kept file, and the emptied duplicate is
// archived with merged_into set (never deleted). Merges can't be undone; a VACUUM INTO backup is
// written to data/db/backups/ first (routes/employees.js calls backup() before merge()).
//
// Every table with a pay_people reference is listed in HANDLED below. ci/employeemerge-check.js reads
// the real schema and fails if a table pointing at pay_people (or workers) is not listed, so a new one
// cannot be forgotten.
const fs = require("fs");
const path = require("path");
const { bad, notFound, conflict } = require("./httperror");
const audit = require("./audit");
const payroll = require("./payroll");
const employees = require("./employees");
const { sydneyToday, nowIso } = require("./time");

// Tables that point at pay_people, and those that point at workers, by column. The merge handles each.
const HANDLED = {
  person: {
    pay_timesheets: ["person_id"],
    pay_day_notes: ["person_id"],
    clock_punches: ["person_id"], // 0.2.62: the workshop clock
    bonus_holders: ["person_id"],
    bonus_shares: ["person_id"],
    bonuses: ["ran_by", "checked_by"],
    alarm_slots: ["person_id"],
    employee_details: ["person_id"],
    employee_bank_accounts: ["person_id"],
    employee_quals: ["person_id"],
    employee_log: ["person_id"],
    employee_documents: ["person_id"],
    employee_not_duplicate: ["a", "b"],
    pay_people: ["merged_into"],
  },
  worker: {
    assignments: ["worker_id"],
    leave: ["worker_id"],
    leave_requests: ["worker_id"], // 0.2.73: Plan leave
    users: ["worker_id"],
    pay_people: ["worker_id"],
  },
};

const LOG_MAX = 2000;
const DOT = "•••• ";
const norm = (v) => String(v == null ? "" : v).trim().toLowerCase();
const blank = (v) => v == null || v === "";
const one = (db, sql, ...a) => db.prepare(sql).get(...a);
const n = (db, sql, ...a) => (one(db, sql, ...a) || { n: 0 }).n;
const userId = (req) => (req && req.user ? req.user.id : null);

// The words used for a details field in the merge's log entry.
const LABELS = {
  role: "role", address: "address", dob: "date of birth", commenced: "start date", finished: "finish date",
  mobile: "mobile", phone: "phone", email: "email", tfn: "tax file number", status: "employment status",
  status_other: "status (other)", ordinary_hours: "ordinary hours", pay_method: "pay method", pay_period: "pay period",
  kin_name: "next of kin", kin_relationship: "next of kin relationship", kin_mobile: "next of kin mobile",
  kin_phone: "next of kin phone", kin_address: "next of kin address", emg_name: "emergency contact",
  emg_relationship: "emergency contact relationship", emg_mobile: "emergency contact mobile",
  emg_phone: "emergency contact phone", emg_address: "emergency contact address", super_fund: "super fund",
  super_member: "super member number", super_usi: "super USI", super_abn: "super ABN", health: "health",
  workcover: "WorkCover", comments: "comments",
};
const MASKED = new Set(["tfn", "super_member", "bsb", "account_number"]);
const WITHHELD = new Set(["health", "workcover"]);

// A value as the log entry may show it: sensitive numbers masked as everywhere else, health and
// WorkCover notes not copied (they stay readable on the merged file).
function shown(col, v) {
  if (MASKED.has(col)) return DOT + String(v).replace(/\s+/g, "").slice(-3);
  if (WITHHELD.has(col)) return "different (kept on the merged file)";
  const t = String(v).replace(/\s+/g, " ").trim();
  return t.length > 120 ? t.slice(0, 117) + "..." : t;
}

// ---------------------------------------------------------------- the backup ---

// A restorable copy of the whole database before a merge (VACUUM INTO, as the migration runner does).
// The next snapshot puts it in an encrypted archive and then removes it (lib/backup/snapshot.js), so
// it gets its name, which lib/backup/names.js reads, only once whole.
function backup(db, dbDir = require("./config").DB_DIR) {
  const dir = path.join(dbDir, "backups");
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.(\d+)Z$/, "$1Z");
  const dest = path.join(dir, `photos-pre-employee-merge-${stamp}.db`);
  const part = `${dest}.partial`;
  try {
    db.exec(`VACUUM INTO '${part.replace(/'/g, "''")}'`);
    fs.renameSync(part, dest);
  } catch (e) {
    fs.rmSync(part, { force: true });
    throw e;
  }
  return dest;
}

// ---------------------------------------------------------------- look-alike names ---

// Everyone not archived on Employees (board workers without a pay row included, as "w<id>").
function livePeople(db) {
  const archived = new Set(db.prepare("SELECT id FROM pay_people WHERE archived = 1").all().map((r) => r.id));
  return payroll.listPeople(db, { all: true }).filter((p) => !(p.id != null && archived.has(p.id)));
}

// The name parts the rule compares: the first name (else the board or own name's first word), the
// surname (a pay-only person typed before surnames existed gives the last word of their name), and
// for a board worker, the board name.
function partsOf(p) {
  const isWorker = p.workerId != null;
  const base = norm(p.baseName);
  const words = base.split(/\s+/).filter(Boolean);
  let first = norm(p.firstName);
  let sur = norm(p.surname);
  if (!first) first = isWorker ? base : words[0] || "";
  if (!sur && !isWorker && words.length > 1 && !norm(p.firstName)) sur = words[words.length - 1];
  return { first, sur, isWorker, board: isWorker ? base : "" };
}

// The rule (plan part 1): the same surname and first initial, or the first name matches a board
// worker who has no surname yet.
function looksAlike(a, b) {
  if (a.sur && b.sur) return a.sur === b.sur && !!a.first && !!b.first && a.first[0] === b.first[0];
  if (![a, b].some((x) => !x.sur && x.isWorker)) return false;
  const na = new Set([a.first, a.board].filter(Boolean));
  return [b.first, b.board].filter(Boolean).some((x) => na.has(x));
}

function refOut(p) {
  return { id: p.id == null ? `w${p.workerId}` : p.id, workerId: p.workerId, name: p.name, baseName: p.baseName, onBoard: p.workerId != null };
}

// GET /lookalike?firstName=&surname=: the people a new name may already be.
function lookalike(db, { firstName, surname } = {}) {
  const first = norm(firstName);
  if (!first) return [];
  const me = { first, sur: norm(surname), isWorker: false, board: "" };
  return livePeople(db).filter((p) => looksAlike(me, partsOf(p))).map(refOut);
}

// Pairs that look alike and haven't been answered "Not the same person": [{a, b}], b the one the
// merge would suggest keeping (a: a board worker with no surname, else the newer file).
function duplicates(db) {
  const people = livePeople(db);
  const parts = people.map(partsOf);
  const notDup = new Set(db.prepare("SELECT a, b FROM employee_not_duplicate").all().map((r) => `${r.a}:${r.b}`));
  const out = [];
  for (let i = 0; i < people.length; i++) {
    for (let j = i + 1; j < people.length; j++) {
      if (!looksAlike(parts[i], parts[j])) continue;
      const x = people[i];
      const y = people[j];
      if (x.id != null && y.id != null && notDup.has(`${Math.min(x.id, y.id)}:${Math.max(x.id, y.id)}`)) continue;
      const xLess = (parts[i].isWorker && !parts[i].sur) && !(parts[j].isWorker && !parts[j].sur);
      const yLess = (parts[j].isWorker && !parts[j].sur) && !(parts[i].isWorker && !parts[i].sur);
      let dup = x;
      let keep = y;
      if (yLess || (!xLess && (y.id == null ? Infinity : y.id) > (x.id == null ? Infinity : x.id))) {
        dup = y;
        keep = x;
      }
      out.push({ a: refOut(dup), b: refOut(keep) });
    }
  }
  return out.sort((p, q) => p.b.name.localeCompare(q.b.name, undefined, { sensitivity: "base" }));
}

// POST /not-duplicate {a, b}: the pair stops showing.
function notDuplicate(db, req, rawA, rawB) {
  return db.transaction(() => {
    const ra = employees.personRef(db, rawA, { write: true });
    const rb = employees.personRef(db, rawB, { write: true });
    if (ra.pid === rb.pid) throw bad("Pick two different people");
    const a = Math.min(ra.pid, rb.pid);
    const b = Math.max(ra.pid, rb.pid);
    db.prepare("INSERT OR IGNORE INTO employee_not_duplicate (a, b, created_by) VALUES (?, ?, ?)").run(a, b, userId(req));
    audit.log(req, { action: "employee.not_duplicate", entityType: "employee", entityId: a, after: { a, b } });
    return { a, b };
  })();
}

// ---------------------------------------------------------------- the pair ---

// {pid, wid, row, person} for a raw id. write: a board worker with no pay row gets one.
function load(db, raw, write) {
  const ref = employees.personRef(db, raw, { write });
  const row = ref.pid == null ? null : one(db, "SELECT * FROM pay_people WHERE id = ?", ref.pid);
  const person = ref.pid == null ? payroll.listPeople(db, { all: true }).find((p) => p.workerId === ref.workerId) : payroll.personById(db, ref.pid);
  if (!person) throw notFound();
  return { pid: ref.pid, wid: ref.workerId, row, person };
}

function checkPair(db, rawDup, rawKeep, write) {
  const dup = load(db, rawDup, write);
  const keep = load(db, rawKeep, write);
  if ((dup.pid != null && dup.pid === keep.pid) || (dup.wid != null && dup.wid === keep.wid)) throw bad("Pick a different file to merge into");
  if (dup.row && dup.row.merged_into != null) throw conflict("This file was already merged into another one");
  if (keep.row && keep.row.merged_into != null) throw conflict("That file was merged into another one. Merge into the file it went to.");
  return { dup, keep };
}

const label = (x) => `${x.person.name}${x.wid != null ? " (board)" : ""}`;

function summary(db, x) {
  return {
    id: x.pid == null ? `w${x.wid}` : x.pid,
    workerId: x.wid,
    name: x.person.name,
    baseName: x.person.baseName,
    onBoard: x.wid != null,
    archived: !!(x.row && x.row.archived),
    login: x.wid == null ? null : (one(db, "SELECT display_name FROM users WHERE worker_id = ?", x.wid) || {}).display_name || null,
  };
}

// What would stop the merge: a list of plain sentences, empty when it can go ahead.
function clashes(db, dup, keep) {
  const out = [];
  if (dup.pid != null && keep.pid != null) {
    for (const r of db
      .prepare(
        `SELECT r.start_date FROM pay_timesheets a JOIN pay_timesheets b ON b.pay_run_id = a.pay_run_id
           JOIN pay_runs r ON r.id = a.pay_run_id WHERE a.person_id = ? AND b.person_id = ? ORDER BY r.start_date`
      )
      .all(dup.pid, keep.pid)) {
      out.push(`Both have a timesheet in the pay run starting ${r.start_date}. Remove one of the two sheets first.`);
    }
    for (const r of db
      .prepare(
        `SELECT j.name FROM bonus_shares a JOIN bonus_shares b ON b.bonus_id = a.bonus_id
           JOIN bonuses bo ON bo.id = a.bonus_id JOIN jobs j ON j.id = bo.job_id WHERE a.person_id = ? AND b.person_id = ?`
      )
      .all(dup.pid, keep.pid)) {
      out.push(`Both have a share in the bonus for ${r.name}. Change that bonus's shares first.`);
    }
    // 0.2.62: one clock punch per person per day.
    for (const r of db
      .prepare("SELECT a.date FROM clock_punches a JOIN clock_punches b ON b.date = a.date WHERE a.person_id = ? AND b.person_id = ? ORDER BY a.date")
      .all(dup.pid, keep.pid)) {
      out.push(`Both clocked in on the workshop clock on ${r.date}. Ask the office to sort out that day first.`);
    }
  }
  if (dup.wid != null && keep.wid != null) {
    const du = one(db, "SELECT display_name FROM users WHERE worker_id = ?", dup.wid);
    const ku = one(db, "SELECT display_name FROM users WHERE worker_id = ?", keep.wid);
    if (du && ku) out.push(`Both are on the board with their own login (${du.display_name} and ${ku.display_name}). Unlink one login from its board worker on Admin > People (Login and access) first.`);
  }
  return out;
}

// Counts of what moves, for the confirm dialog and the audit entry.
function countsFor(db, x) {
  const c = {};
  const p = x.pid;
  const q = (sql) => (p == null ? 0 : n(db, sql, p));
  c.timesheets = q("SELECT COUNT(*) AS n FROM pay_timesheets WHERE person_id = ?");
  c.dayNotes = q("SELECT COUNT(*) AS n FROM pay_day_notes WHERE person_id = ?");
  c.clockPunches = q("SELECT COUNT(*) AS n FROM clock_punches WHERE person_id = ?");
  c.details = q("SELECT COUNT(*) AS n FROM employee_details WHERE person_id = ?");
  c.bankAccounts = q("SELECT COUNT(*) AS n FROM employee_bank_accounts WHERE person_id = ?");
  c.quals = q("SELECT COUNT(*) AS n FROM employee_quals WHERE person_id = ? AND removed_at IS NULL");
  c.logEntries = q("SELECT COUNT(*) AS n FROM employee_log WHERE person_id = ?");
  c.documents = q("SELECT COUNT(*) AS n FROM employee_documents WHERE person_id = ? AND removed_at IS NULL");
  c.bonusShares = q("SELECT COUNT(*) AS n FROM bonus_shares WHERE person_id = ?");
  c.bonusJobs = p == null ? 0 : n(db, "SELECT COUNT(*) AS n FROM bonuses WHERE ran_by = ? OR checked_by = ?", p, p);
  c.bonusHolder = q("SELECT COUNT(*) AS n FROM bonus_holders WHERE person_id = ?");
  c.alarmSlots = q("SELECT COUNT(*) AS n FROM alarm_slots WHERE person_id = ?");
  const w = x.wid;
  c.boardDays = w == null ? 0 : n(db, "SELECT COUNT(*) AS n FROM assignments WHERE worker_id = ?", w);
  c.leave = w == null ? 0 : n(db, "SELECT COUNT(*) AS n FROM leave WHERE worker_id = ?", w);
  c.login = w == null ? 0 : n(db, "SELECT COUNT(*) AS n FROM users WHERE worker_id = ?", w);
  return c;
}

// Whether the merge puts the kept file on the pay run (Todd, 2026-12-18: on if either file was): the
// duplicate is on it now and the kept file isn't. An archived kept file stays off; one whose board
// worker alone is archived counts as current when the duplicate's active worker brings it back.
function joinsPayRun(dup, keep) {
  const dupOn = dup.person.onPayRun && !dup.person.archived && !(dup.row && dup.row.archived);
  const keepArchived = !!(keep.row && keep.row.archived) || (keep.person.archived && dup.wid == null);
  return dupOn && !keep.person.onPayRun && !keepArchived;
}

// {dup, keep, counts, joinsPayRun, clashes, ok}: what the confirm dialog shows. Writes nothing.
function preview(db, rawDup, rawKeep) {
  const { dup, keep } = checkPair(db, rawDup, rawKeep, false);
  const list = clashes(db, dup, keep);
  return {
    dup: summary(db, dup),
    keep: summary(db, keep),
    counts: countsFor(db, dup),
    board: dup.wid != null && keep.wid != null ? "both" : dup.wid != null ? "link" : "none",
    joinsPayRun: joinsPayRun(dup, keep),
    clashes: list,
    ok: list.length === 0,
  };
}

// ---------------------------------------------------------------- the merge ---

function bankLine(r) {
  const bits = [r.account_name, r.bank_name, r.branch].filter((v) => !blank(v));
  if (!blank(r.bsb)) bits.push("BSB " + shown("bsb", r.bsb));
  if (!blank(r.account_number)) bits.push("account " + shown("account_number", r.account_number));
  if (!blank(r.amount)) bits.push(r.amount);
  return bits.join(", ") || "empty";
}

function workerArchived(db, wid) {
  return !!(one(db, "SELECT archived FROM workers WHERE id = ?", wid) || {}).archived;
}

// Bring an archived board worker back as part of a merge. Returns whether it was archived.
function restoreWorker(db, wid) {
  return db.prepare("UPDATE workers SET archived = 0 WHERE id = ? AND archived = 1").run(wid).changes > 0;
}

// Merge the duplicate into the kept file. Throws HttpError (404 / 400 / 409 with the clash sentence).
// Returns {kept, mergedFrom, counts}.
function merge(db, req, rawDup, rawKeep, today = sydneyToday()) {
  return db.transaction(() => {
    const { dup, keep } = checkPair(db, rawDup, rawKeep, true);
    const list = clashes(db, dup, keep);
    if (list.length) throw conflict(list.join(" "));
    const D = dup.pid;
    const K = keep.pid;
    const counts = countsFor(db, dup);
    const dupLabel = label(dup);
    const lines = []; // for the kept file's log entry
    const dropped = []; // kinds only, for the audit row
    const now = nowIso();

    // 1. Details: the kept file's values win, its blank fields are filled from the duplicate.
    const dd = one(db, "SELECT * FROM employee_details WHERE person_id = ?", D);
    const kd = one(db, "SELECT * FROM employee_details WHERE person_id = ?", K);
    const filled = [];
    // A finish date is never filled in: the kept file may be the person's file since they came back, and
    // it would make them Past. It goes in the log entry.
    if (dd && !blank(dd.finished) && blank(kd && kd.finished)) {
      lines.push(`${LABELS.finished} (not moved) ${shown("finished", dd.finished)}`);
      dropped.push("finished");
    }
    if (dd && !kd) {
      db.prepare("UPDATE employee_details SET person_id = ?, finished = NULL, updated_by = ?, updated_at = ? WHERE person_id = ?").run(K, userId(req), now, D);
      filled.push("all");
    } else if (dd && kd) {
      const sets = [];
      for (const f of employees.FIELDS) {
        const dv = dd[f.col];
        const kv = kd[f.col];
        if (blank(dv) || dv === employees.blankFor(f)) continue;
        if (blank(kv)) {
          if (f.col === "finished") continue;
          sets.push([f.col, dv]);
          filled.push(f.col);
        } else if (String(dv).trim() !== String(kv).trim()) {
          lines.push(`${LABELS[f.col] || f.col} ${shown(f.col, dv)}`);
        }
      }
      if (sets.length) {
        db.prepare(`UPDATE employee_details SET ${sets.map(([c]) => `${c} = ?`).join(", ")}, updated_by = ?, updated_at = ? WHERE person_id = ?`).run(
          ...sets.map(([, v]) => v),
          userId(req),
          now,
          K
        );
      }
    }

    // 2. Bank accounts: a slot the kept file already holds stays; the duplicate's stays on the duplicate.
    for (const r of db.prepare("SELECT * FROM employee_bank_accounts WHERE person_id = ? ORDER BY slot").all(D)) {
      if (one(db, "SELECT 1 AS x FROM employee_bank_accounts WHERE person_id = ? AND slot = ?", K, r.slot)) {
        lines.push(`${r.slot === 0 ? "main bank account" : `other bank account ${r.slot}`} (not moved) ${bankLine(r)}`);
        dropped.push(`bank.${r.slot}`);
      } else {
        db.prepare("UPDATE employee_bank_accounts SET person_id = ? WHERE person_id = ? AND slot = ?").run(K, D, r.slot);
      }
    }

    // 3. Qualifications: the same settings-list one on both, the kept file's stays and the duplicate's
    // is removed (it stays on the duplicate). Expiry alert records follow their qualification.
    const keepQ = [];
    for (const r of db
      .prepare(
        `SELECT q.*, t.name AS type_name FROM employee_quals q LEFT JOIN employee_qual_types t ON t.id = q.type_id
          WHERE q.person_id = ? AND q.removed_at IS NULL AND q.type_id IS NOT NULL`
      )
      .all(D)) {
      if (one(db, "SELECT 1 AS x FROM employee_quals WHERE person_id = ? AND type_id = ? AND removed_at IS NULL", K, r.type_id)) {
        db.prepare("UPDATE employee_quals SET removed_at = ?, removed_by = ? WHERE id = ?").run(now, userId(req), r.id);
        keepQ.push(r.id);
        const bits = [r.number ? `number ${r.number}` : "", r.expiry ? `expiry ${r.expiry}` : r.no_expiry ? "no expiry" : ""].filter(Boolean);
        lines.push(`${r.type_name} (not moved)${bits.length ? " " + bits.join(", ") : ""}`);
        dropped.push("qual");
      }
    }
    const qm = keepQ.length
      ? db.prepare(`UPDATE employee_quals SET person_id = ? WHERE person_id = ? AND id NOT IN (${keepQ.map(() => "?").join(", ")})`).run(K, D, ...keepQ)
      : db.prepare("UPDATE employee_quals SET person_id = ? WHERE person_id = ?").run(K, D);

    // 4. The admin log can only be added to, so its entries are copied (the originals stay on the duplicate).
    db.prepare(
      `INSERT INTO employee_log (person_id, date, kind, body, created_by, created_at)
       SELECT ?, date, kind, body, created_by, created_at FROM employee_log WHERE person_id = ? ORDER BY id`
    ).run(K, D);

    // 5. Documents, timesheets (a clash was refused), day notes, bonuses and alarm codes.
    db.prepare("UPDATE employee_documents SET person_id = ? WHERE person_id = ?").run(K, D);
    db.prepare("UPDATE pay_timesheets SET person_id = ? WHERE person_id = ?").run(K, D);
    db.prepare("UPDATE clock_punches SET person_id = ? WHERE person_id = ?").run(K, D); // a clash was refused
    // The clock PIN moves when the kept file has none, or they couldn't clock in.
    if (blank(keep.row.clock_pin_hash) && !blank(dup.row.clock_pin_hash)) {
      db.prepare("UPDATE pay_people SET clock_pin_hash = ?, clock_pin_set_at = ? WHERE id = ?").run(dup.row.clock_pin_hash, dup.row.clock_pin_set_at, K);
      db.prepare("UPDATE pay_people SET clock_pin_hash = NULL, clock_pin_set_at = NULL WHERE id = ?").run(D);
      filled.push("clock_pin");
    }
    for (const r of db.prepare("SELECT date, note FROM pay_day_notes WHERE person_id = ? AND date IN (SELECT date FROM pay_day_notes WHERE person_id = ?)").all(D, K)) {
      lines.push(`pay run note for ${r.date} (not moved) ${shown("note", r.note)}`);
      dropped.push("day_note");
    }
    db.prepare("DELETE FROM pay_day_notes WHERE person_id = ? AND date IN (SELECT date FROM pay_day_notes WHERE person_id = ?)").run(D, K);
    db.prepare("UPDATE pay_day_notes SET person_id = ? WHERE person_id = ?").run(K, D);
    const holder = one(db, "SELECT points FROM bonus_holders WHERE person_id = ?", D);
    if (holder && one(db, "SELECT 1 AS x FROM bonus_holders WHERE person_id = ?", K)) {
      db.prepare("DELETE FROM bonus_holders WHERE person_id = ?").run(D);
      lines.push(`bonus holder points ${holder.points} (not moved)`);
      dropped.push("bonus_holder");
    } else {
      db.prepare("UPDATE bonus_holders SET person_id = ? WHERE person_id = ?").run(K, D);
    }
    db.prepare("UPDATE bonus_shares SET person_id = ? WHERE person_id = ?").run(K, D);
    db.prepare("UPDATE bonuses SET ran_by = ? WHERE ran_by = ?").run(K, D);
    db.prepare("UPDATE bonuses SET checked_by = ? WHERE checked_by = ?").run(K, D);
    db.prepare("UPDATE alarm_slots SET person_id = ? WHERE person_id = ?").run(K, D);

    // 6. The board.
    let board = "none";
    let workerRestored = false;
    if (dup.wid != null && keep.wid != null) {
      // Both on the board: board weeks, leave and a login move to the kept worker; the duplicate
      // worker is archived. The kept worker keeps its name and colour.
      board = "both";
      db.prepare(
        `DELETE FROM assignments WHERE worker_id = ? AND EXISTS
           (SELECT 1 FROM assignments k WHERE k.worker_id = ? AND k.week_row_id = assignments.week_row_id AND k.day = assignments.day)`
      ).run(dup.wid, keep.wid);
      db.prepare("UPDATE assignments SET worker_id = ? WHERE worker_id = ?").run(keep.wid, dup.wid);
      db.prepare("UPDATE leave SET worker_id = ? WHERE worker_id = ?").run(keep.wid, dup.wid);
      db.prepare("UPDATE leave_requests SET worker_id = ? WHERE worker_id = ?").run(keep.wid, dup.wid);
      db.prepare("UPDATE users SET worker_id = ? WHERE worker_id = ?").run(keep.wid, dup.wid);
      // Merging an active worker into an archived one: the kept worker comes back, or a current
      // employee would leave the board and the pay run (both need an active worker).
      if (!keep.row.archived && !workerArchived(db, dup.wid)) workerRestored = restoreWorker(db, keep.wid);
      db.prepare("UPDATE workers SET archived = 1 WHERE id = ?").run(dup.wid);
    } else if (dup.wid != null) {
      // Only the duplicate is on the board: its worker link moves to the kept file. The duplicate
      // keeps the board name as its own (a pay row needs a worker or a name).
      board = "link";
      const w = one(db, "SELECT name FROM workers WHERE id = ?", dup.wid);
      db.prepare("UPDATE pay_people SET worker_id = NULL, name = ?, updated_at = ? WHERE id = ?").run(w.name, now, D);
      const k = one(db, "SELECT * FROM pay_people WHERE id = ?", K);
      let first = k.first_name;
      let sur = k.surname;
      if (blank(first) && blank(sur) && !blank(k.name)) {
        // A pay-only name typed before surnames existed: keep it as the pay name.
        const words = String(k.name).trim().split(/\s+/);
        if (words.length > 1) {
          sur = words.pop();
          first = words.join(" ");
        } else first = words[0];
      }
      db.prepare("UPDATE pay_people SET worker_id = ?, name = NULL, first_name = ?, surname = ?, updated_at = ? WHERE id = ?").run(dup.wid, first || null, sur || null, now, K);
      // A current employee linked to an archived worker would drop off the pay run.
      if (!k.archived) workerRestored = restoreWorker(db, dup.wid);
    }

    // The pay names are details too: a kept file with no surname takes the duplicate's.
    const names = one(db, "SELECT name, first_name, surname FROM pay_people WHERE id = ?", K);
    if (blank(names.surname) && blank(names.name) && !blank(dup.row.surname)) {
      db.prepare("UPDATE pay_people SET first_name = ?, surname = ?, updated_at = ? WHERE id = ?").run(
        blank(names.first_name) ? dup.row.first_name || null : names.first_name,
        dup.row.surname,
        now,
        K
      );
      filled.push("surname");
    }

    // 7. The duplicate is archived and marked merged, and taken off the pay run. The kept file goes on
    // it if the duplicate was.
    const payRunAdded = joinsPayRun(dup, keep);
    if (payRunAdded) db.prepare("UPDATE pay_people SET on_pay_run = 1, updated_at = ? WHERE id = ?").run(now, K);
    db.prepare("DELETE FROM employee_not_duplicate WHERE a = ? OR b = ?").run(D, D);
    db.prepare("UPDATE pay_people SET archived = 1, on_pay_run = 0, merged_into = ?, updated_at = ? WHERE id = ?").run(K, now, D);

    // 8. One admin log entry on the kept file, so nothing of the duplicate's is lost silently.
    let body = `Merged from ${dupLabel}` + (payRunAdded ? ". Put on the pay run, because the merged file was on it" : "") + (lines.length ? `. Values that differed or were not moved: ${lines.join("; ")}.` : ". Nothing differed.");
    if (workerRestored) body += " The archived board worker was restored.";
    if (body.length > LOG_MAX) body = body.slice(0, LOG_MAX - 3) + "...";
    db.prepare("INSERT INTO employee_log (person_id, date, kind, body, created_by) VALUES (?, ?, 'note', ?, ?)").run(K, today, body, userId(req));

    audit.log(req, {
      action: "employee.merge",
      entityType: "employee",
      entityId: K,
      before: { merged: { id: D, name: dup.person.name, workerId: dup.wid } },
      after: {
        summary: `merged employee #${D} '${dup.person.name}' into #${K} '${keep.person.name}'`,
        keptId: K,
        mergedFromId: D,
        counts,
        board,
        workerRestored,
        payRunAdded,
        filled,
        dropped,
        qualsMoved: qm.changes,
      },
    });
    return { kept: K, mergedFrom: D, counts };
  })();
}

// ---------------------------------------------------------------- archive and restore ---

// Archive: the file leaves the lists, and a board worker leaves the board's worker list too.
function archive(db, req, raw) {
  return db.transaction(() => {
    const x = load(db, raw, true);
    if (x.row.merged_into != null) throw conflict("This file was merged into another one");
    if (!x.row.archived) {
      db.prepare("UPDATE pay_people SET archived = 1, updated_at = ? WHERE id = ?").run(nowIso(), x.pid);
      if (x.wid != null) db.prepare("UPDATE workers SET archived = 1 WHERE id = ?").run(x.wid);
      audit.log(req, { action: "employee.archive", entityType: "employee", entityId: x.pid, after: { archived: true, workerId: x.wid } });
    }
    return { id: x.pid, archived: true };
  })();
}

// Restore brings both back. A merged file can't come back.
function restore(db, req, raw) {
  return db.transaction(() => {
    const x = load(db, raw, true);
    if (x.row.merged_into != null) throw conflict("This file was merged into another one and can't be restored");
    const workerArchived = x.wid != null && !!(one(db, "SELECT archived FROM workers WHERE id = ?", x.wid) || {}).archived;
    if (x.row.archived || workerArchived) {
      db.prepare("UPDATE pay_people SET archived = 0, updated_at = ? WHERE id = ?").run(nowIso(), x.pid);
      if (x.wid != null) db.prepare("UPDATE workers SET archived = 0 WHERE id = ?").run(x.wid);
      audit.log(req, { action: "employee.restore", entityType: "employee", entityId: x.pid, after: { archived: false, workerId: x.wid } });
    }
    return { id: x.pid, archived: false };
  })();
}

// ---------------------------------------------------------------- the Workers page ---

// Current employees not on the board, for the Workers page's "Put on board" pick list.
function boardCandidates(db, today = sydneyToday()) {
  const finished = new Map(db.prepare("SELECT person_id, finished FROM employee_details").all().map((r) => [r.person_id, r.finished]));
  return db
    .prepare("SELECT id FROM pay_people WHERE worker_id IS NULL AND archived = 0 AND merged_into IS NULL")
    .all()
    .filter((r) => !(finished.get(r.id) && finished.get(r.id) <= today))
    .map((r) => payroll.personById(db, r.id))
    .map((p) => ({ personId: p.id, name: p.name, boardName: (p.firstName || p.baseName || "").trim() }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}

// POST /api/workers {personId}: the employee goes on the board, the board name their first name.
// Returns the new worker id.
function putOnBoard(db, req, personId) {
  return db.transaction(() => {
    const pid = Number.isSafeInteger(personId) && personId > 0 ? personId : null;
    if (!pid) throw bad("Pick an employee to put on the board. New people are added on Admin > People.");
    const row = one(db, "SELECT * FROM pay_people WHERE id = ?", pid);
    if (!row) throw notFound();
    if (row.worker_id != null) throw conflict("That employee is already on the board");
    if (row.archived || row.merged_into != null) throw conflict("That employee is archived");
    const name = (row.first_name || row.name || "").trim();
    if (!name) throw bad("That employee has no first name");
    let first = row.first_name;
    let sur = row.surname;
    if (blank(first) && blank(sur)) first = row.name;
    const wid = employees.makeBoardWorker(db, name);
    db.prepare("UPDATE pay_people SET worker_id = ?, name = NULL, first_name = ?, surname = ?, updated_at = ? WHERE id = ?").run(wid, first || null, sur || null, nowIso(), pid);
    audit.log(req, { action: "worker.create", entityType: "worker", entityId: wid, after: { name, personId: pid } });
    return wid;
  })();
}

module.exports = {
  HANDLED,
  backup,
  lookalike,
  duplicates,
  notDuplicate,
  preview,
  merge,
  archive,
  restore,
  boardCandidates,
  putOnBoard,
  looksAlike,
  partsOf,
};
