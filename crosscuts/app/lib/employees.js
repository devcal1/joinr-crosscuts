// The Employees page (0.2.28, docs/plans/employees-plan.md and employees-contracts.md): everything on
// the Employee Details form, qualifications, an append-only admin log and documents, all keyed to the
// pay run person (pay_people, lib/payroll.js). Reading needs accounts.view and writing users.admin; the
// routes (routes/employees.js) declare that, the rules live here.
//
// Every function takes db first; nothing here requires ../db. Every write runs in one transaction with
// its audit row. Sensitive numbers (tfn, super_member, bank bsb and account number) leave the server
// only as {set, last3}, or in full through reveal and print, both audited before they answer. An audit
// row never holds a sensitive value (AUDIT_QUIET records "<changed>").
const { bad, notFound, conflict } = require("./httperror");
const { sydneyToday, parseDateUTC, formatDateUTC, addDays, nowIso } = require("./time");
const audit = require("./audit");
const notify = require("./notify");
const payroll = require("./payroll");

const THRESHOLDS = [30, 7];
const SOON_DAYS = 60; // the page's orange window
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SHORT_MAX = 200;
const LONG_MAX = 2000;
const STATUSES = ["", "full_time", "part_time", "casual", "temporary", "other"];
const LOG_KINDS = {
  note: "Note",
  review: "Review",
  pay_rise: "Pay rise",
  warning: "Warning",
  leave: "Leave",
  incident: "Incident",
  training: "Training",
  equipment: "Equipment issued",
  hours: "Hours change",
  paperwork: "Paperwork",
};

// Sensitive: masked in every answer except reveal and print. AUDIT_QUIET also covers health and
// workcover: an audit row says which field changed, never the value.
const SENSITIVE = ["tfn", "super_member", "bank.N.bsb", "bank.N.account_number"];
const AUDIT_QUIET = new Set(["tfn", "super_member", "bsb", "account_number", "health", "workcover"]);
const QUIET_MARK = "<changed>";

const files = () => require("./files"); // lazy: the file store makes its folder when first loaded

// ---------------------------------------------------------------- small helpers ---

const userId = (req) => (req && req.user ? req.user.id : null);
const camel = (k) => String(k).replace(/_([a-z])/g, (m, c) => c.toUpperCase());

function validDate(s) {
  return typeof s === "string" && DATE_RE.test(s) && formatDateUTC(parseDateUTC(s)) === s;
}
function daysBetween(a, b) {
  return Math.round((parseDateUTC(b).getTime() - parseDateUTC(a).getTime()) / 86400000);
}
function textVal(key, v, max) {
  if (v === null || v === undefined) return "";
  if (typeof v !== "string") throw bad(`${key} must be text`);
  const t = v.trim();
  if (t.length > max) throw bad(`${key} is too long (${max} characters at most)`);
  return t;
}
function dateVal(key, v) {
  if (v === null || v === undefined || v === "") return null;
  if (!validDate(v)) throw bad(`${key} must be a valid YYYY-MM-DD date`);
  return v;
}
function boolVal(key, v) {
  if (v === true || v === 1 || v === "1" || v === "true") return true;
  if (v === false || v === 0 || v === "0" || v === "false") return false;
  throw bad(`${key} must be true or false`);
}
function maskVal(v) {
  if (!v) return { set: false };
  return { set: true, last3: String(v).replace(/\s+/g, "").slice(-3) };
}
function bodyObj(b) {
  return b && typeof b === "object" && !Array.isArray(b) ? b : {};
}
// A changed-fields pair for the audit log: quiet fields log "<changed>", never a value.
function pairFor(field, from, to, before, after) {
  const quiet = AUDIT_QUIET.has(field);
  before[field] = quiet ? QUIET_MARK : from;
  after[field] = quiet ? QUIET_MARK : to;
}

// ---------------------------------------------------------------- the form's fields ---

// kind: text (200), long (2000), date, status, hours. sens: a sensitive number (keep/clear/replace).
const SECTIONS = {
  employee: [
    ["role", "role", "text"],
    ["address", "address", "long"],
    ["dob", "dob", "date"],
    ["commenced", "commenced", "date"],
    ["finished", "finished", "date"],
    ["mobile", "mobile", "text"],
    ["phone", "phone", "text"],
    ["email", "email", "text"],
    ["tfn", "tfn", "text", true],
  ],
  employment: [
    ["status", "status", "status"],
    ["statusOther", "status_other", "text"],
    ["ordinaryHours", "ordinary_hours", "hours"],
    ["payMethod", "pay_method", "text"],
    ["payPeriod", "pay_period", "text"],
  ],
  kin: [
    ["kinName", "kin_name", "text"],
    ["kinRelationship", "kin_relationship", "text"],
    ["kinMobile", "kin_mobile", "text"],
    ["kinPhone", "kin_phone", "text"],
    ["kinAddress", "kin_address", "long"],
  ],
  emergency: [
    ["emgName", "emg_name", "text"],
    ["emgRelationship", "emg_relationship", "text"],
    ["emgMobile", "emg_mobile", "text"],
    ["emgPhone", "emg_phone", "text"],
    ["emgAddress", "emg_address", "long"],
  ],
  super: [
    ["superFund", "super_fund", "text"],
    ["superMember", "super_member", "text", true],
    ["superUsi", "super_usi", "text"],
    ["superAbn", "super_abn", "text"],
  ],
  health: [["health", "health", "long"]],
  workcover: [["workcover", "workcover", "long"]],
  comments: [["comments", "comments", "long"]],
};
// The pay name fields of the employee section: written to pay_people, as the pay run does.
const NAME_KEYS = ["firstName", "surname"];

const FIELDS = [];
for (const [section, list] of Object.entries(SECTIONS)) {
  for (const [key, col, kind, sens] of list) FIELDS.push({ section, key, col, kind, sens: !!sens });
}
const DEFAULTS = { pay_method: "EFT", pay_period: "Fortnightly" };
function blankFor(f) {
  if (f.kind === "date" || f.kind === "hours") return null;
  return DEFAULTS[f.col] !== undefined ? DEFAULTS[f.col] : "";
}

function fieldValue(f, key, v) {
  switch (f.kind) {
    case "text":
      return textVal(key, v, SHORT_MAX);
    case "long":
      return textVal(key, v, LONG_MAX);
    case "date":
      return dateVal(key, v);
    case "status":
      if (v === null || v === undefined) return "";
      if (!STATUSES.includes(v)) throw bad("status must be full_time, part_time, casual, temporary, other or empty");
      return v;
    case "hours": {
      if (v === null || v === undefined || v === "") return null;
      const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
      if (!Number.isFinite(n) || n < 0 || n > 168) throw bad("ordinaryHours must be a number of hours a week, 0 to 168");
      return Math.round(n * 100) / 100;
    }
    default:
      throw new Error("unknown field kind");
  }
}

// ---------------------------------------------------------------- finding the person ---

// :id is a pay_people id, or "w<workerId>" for a board worker with no row yet (GET only, but a write
// given one makes the row first). Returns {pid, workerId}; pid is null for a worker with no row.
function personRef(db, raw, { write = false } = {}) {
  const s = String(raw);
  if (/^[1-9]\d*$/.test(s) && Number.isSafeInteger(Number(s))) {
    const r = db.prepare("SELECT id, worker_id FROM pay_people WHERE id = ?").get(Number(s));
    if (!r) throw notFound();
    return { pid: r.id, workerId: r.worker_id == null ? null : r.worker_id };
  }
  const m = /^w([1-9]\d*)$/.exec(s);
  if (!m || !Number.isSafeInteger(Number(m[1]))) throw notFound();
  const workerId = Number(m[1]);
  if (!db.prepare("SELECT 1 FROM workers WHERE id = ?").get(workerId)) throw notFound();
  const row = db.prepare("SELECT id FROM pay_people WHERE worker_id = ?").get(workerId);
  if (row) return { pid: row.id, workerId };
  if (write) return { pid: payroll.ensureWorkerRow(db, workerId), workerId };
  return { pid: null, workerId };
}

function personOut(db, ref) {
  let p = null;
  if (ref.pid != null) p = payroll.personById(db, ref.pid);
  else p = payroll.listPeople(db, { all: true }).find((x) => x.workerId === ref.workerId) || null;
  if (!p) throw notFound();
  const own = ref.pid == null ? null : db.prepare("SELECT archived, merged_into FROM pay_people WHERE id = ?").get(ref.pid);
  const into = own && own.merged_into != null ? payroll.personById(db, own.merged_into) : null;
  return {
    id: p.id == null ? `w${p.workerId}` : p.id,
    workerId: p.workerId,
    name: p.name,
    baseName: p.baseName,
    firstName: p.firstName,
    surname: p.surname,
    kind: p.kind,
    onBoard: p.workerId != null,
    onPayRun: p.onPayRun,
    // 0.2.34 (docs/plans/employee-merge-plan.md): archived on Employees, and the file it was merged into.
    archived: !!(own && own.archived),
    mergedInto: into ? { id: into.id, name: into.name } : null,
  };
}

// ---------------------------------------------------------------- reading one person ---

function detailRow(db, pid) {
  return pid == null ? null : db.prepare("SELECT * FROM employee_details WHERE person_id = ?").get(pid) || null;
}

function detailsOut(row, mask) {
  const out = {};
  for (const f of FIELDS) {
    let v = row ? row[f.col] : blankFor(f);
    if (v === undefined || v === null) v = blankFor(f);
    if (f.kind === "hours" && v !== null) v = Number(v);
    out[f.key] = f.sens && mask ? maskVal(v) : v;
  }
  return out;
}

function bankOut(row, slot, mask) {
  const r = row || {};
  const s = (c) => r[c] || "";
  const out = {
    slot,
    accountName: s("account_name"),
    bankName: s("bank_name"),
    branch: s("branch"),
    bsb: mask ? maskVal(s("bsb")) : s("bsb"),
    accountNumber: mask ? maskVal(s("account_number")) : s("account_number"),
  };
  if (slot !== 0) {
    out.amount = s("amount");
    out.description = s("description");
  }
  return out;
}

function bankList(db, pid, mask) {
  const rows = pid == null ? [] : db.prepare("SELECT * FROM employee_bank_accounts WHERE person_id = ? ORDER BY slot").all(pid);
  const by = new Map(rows.map((r) => [r.slot, r]));
  const out = [bankOut(by.get(0), 0, mask)];
  for (const slot of [1, 2]) if (by.has(slot)) out.push(bankOut(by.get(slot), slot, mask));
  return out;
}

function stateOf(row, today) {
  if (row.no_expiry || !row.expiry) return { state: "ok", days: null };
  const days = daysBetween(today, row.expiry);
  return { state: days < 0 ? "out" : days <= SOON_DAYS ? "soon" : "ok", days };
}

const QUAL_SELECT = `SELECT q.*, t.name AS type_name, f.original_name AS file_name, f.size AS file_size, f.mime AS file_mime
    FROM employee_quals q LEFT JOIN employee_qual_types t ON t.id = q.type_id LEFT JOIN files f ON f.id = q.file_id`;

function qualOut(r, pid, today) {
  const st = stateOf(r, today);
  return {
    id: r.id,
    typeId: r.type_id,
    name: r.type_id == null ? r.name : r.type_name,
    extra: r.type_id == null,
    held: true,
    number: r.number,
    issued: r.issued,
    expiry: r.expiry,
    noExpiry: !!r.no_expiry,
    note: r.note,
    file:
      r.file_id == null
        ? null
        : { id: r.file_id, name: r.file_name, size: r.file_size, mime: r.file_mime, url: `/api/employees/${pid}/quals/${r.id}/file` },
    state: st.state,
    days: st.days,
  };
}

// The settings-list rows first (a held:false row for each one not held; retired types only when
// held), then the person's extras.
function qualsFor(db, pid, today) {
  const types = db.prepare("SELECT * FROM employee_qual_types ORDER BY sort, id").all();
  const live = pid == null ? [] : db.prepare(`${QUAL_SELECT} WHERE q.person_id = ? AND q.removed_at IS NULL ORDER BY q.id`).all(pid);
  const byType = new Map(live.filter((r) => r.type_id != null).map((r) => [r.type_id, r]));
  const out = [];
  for (const t of types) {
    const r = byType.get(t.id);
    if (r) out.push(qualOut(r, pid, today));
    else if (!t.retired) {
      out.push({
        id: null,
        typeId: t.id,
        name: t.name,
        extra: false,
        held: false,
        number: "",
        issued: null,
        expiry: null,
        noExpiry: false,
        note: "",
        file: null,
        state: "none",
        days: null,
      });
    }
  }
  const extras = live.filter((r) => r.type_id == null).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || a.id - b.id);
  for (const r of extras) out.push(qualOut(r, pid, today));
  return out;
}

// The whole file. mask false is for print only.
function buildFile(db, ref, today, { mask = true } = {}) {
  const row = detailRow(db, ref.pid);
  return {
    person: personOut(db, ref),
    details: detailsOut(row, mask),
    bank: bankList(db, ref.pid, mask),
    quals: qualsFor(db, ref.pid, today),
    updatedAt: row ? row.updated_at : null,
  };
}

function getFile(db, rawId, today = sydneyToday()) {
  return buildFile(db, personRef(db, rawId), today);
}

// ---------------------------------------------------------------- the list ---

function isPast(finished, today) {
  return !!finished && finished <= today;
}

// [{id, workerId, name, role, finished, flags, archived, mergedInto}] for everyone the pay run knows
// (board workers with no row included, and past workers who are archived on the board). filter:
// current (default), attention, past or archived (0.2.34: files archived on Employees, merged ones
// included; they leave the other three), or all (0.2.61: the People page filters in the browser); q: a
// name or role contains.
function list(db, { filter = "current", q = "" } = {}, today = sydneyToday()) {
  if (!["current", "attention", "past", "archived", "all"].includes(filter)) throw bad("filter must be current, attention, past, archived or all");
  const people = payroll.listPeople(db, { all: true });
  const seen = new Set(people.filter((p) => p.id != null).map((p) => p.id));
  const archived = db
    .prepare("SELECT p.id FROM pay_people p JOIN workers w ON w.id = p.worker_id WHERE w.archived = 1")
    .all();
  for (const a of archived) {
    if (seen.has(a.id)) continue;
    const p = payroll.personById(db, a.id);
    if (p) people.push(p);
  }
  const own = new Map(db.prepare("SELECT id, archived, merged_into FROM pay_people").all().map((r) => [r.id, r]));
  const details = new Map(
    db.prepare("SELECT person_id, role, finished, tfn FROM employee_details").all().map((r) => [r.person_id, r])
  );
  const mainBank = new Map(
    db.prepare("SELECT person_id, account_number FROM employee_bank_accounts WHERE slot = 0").all().map((r) => [r.person_id, r])
  );
  const expiries = db
    .prepare("SELECT person_id, expiry FROM employee_quals WHERE removed_at IS NULL AND no_expiry = 0 AND expiry IS NOT NULL")
    .all();
  const quals = new Map();
  for (const e of expiries) {
    const days = daysBetween(today, e.expiry);
    const f = quals.get(e.person_id) || { expired: false, dueSoon: false };
    if (days < 0) f.expired = true;
    else if (days <= SOON_DAYS) f.dueSoon = true;
    quals.set(e.person_id, f);
  }
  const needle = String(q || "").trim().toLowerCase();
  const out = [];
  for (const p of people) {
    const d = p.id == null ? null : details.get(p.id);
    const finished = d ? d.finished : null;
    const past = isPast(finished, today);
    const qf = (p.id != null && quals.get(p.id)) || { expired: false, dueSoon: false };
    const bank = p.id == null ? null : mainBank.get(p.id);
    const flags = {
      expired: qf.expired,
      dueSoon: qf.dueSoon,
      paperworkMissing: !(d && d.tfn) || !(bank && bank.account_number),
    };
    const o = p.id == null ? null : own.get(p.id);
    const archived = !!(o && o.archived);
    if (filter === "archived") {
      if (!archived) continue;
    } else if (filter !== "all") {
      if (archived) continue;
      if (filter === "past" ? !past : past) continue;
      if (filter === "attention" && !(flags.expired || flags.dueSoon || flags.paperworkMissing)) continue;
    }
    const role = d ? d.role : "";
    if (needle && !p.name.toLowerCase().includes(needle) && !p.baseName.toLowerCase().includes(needle) && !role.toLowerCase().includes(needle)) continue;
    const into = o && o.merged_into != null ? payroll.personById(db, o.merged_into) : null;
    out.push({
      id: p.id == null ? `w${p.workerId}` : p.id,
      workerId: p.workerId,
      name: p.name,
      baseName: p.baseName,
      onBoard: p.workerId != null && !p.archived, // a worker's own: archived means off the board
      role,
      finished: finished || null,
      past,
      flags,
      archived,
      mergedInto: into ? { id: into.id, name: into.name } : null,
    });
  }
  out.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  return out;
}

// ---------------------------------------------------------------- creating ---

// A new board worker, as the Workers page always made one: the next colour, at the end of the order.
// Returns the worker id. Callers link it to a file in the same transaction (0.2.34: every new board
// worker has its pay_people row straight away).
function makeBoardWorker(db, name) {
  const total = db.prepare("SELECT COUNT(*) AS n FROM workers").get().n;
  const maxOrder = db.prepare("SELECT MAX(sort_order) AS m FROM workers").get().m;
  const hue = (total * 137) % 360;
  const info = db.prepare("INSERT INTO workers (name, hue, sort_order) VALUES (?, ?, ?)").run(name, hue, (maxOrder == null ? -1 : maxOrder) + 1);
  return Number(info.lastInsertRowid);
}

// {workerId} or {firstName, surname, onBoard?}. Makes or finds the pay_people row. With onBoard (0.2.34,
// "Also put on the board") the board worker is made too, named by the first name, and linked. The
// answer is {id, workerId, created}.
function create(db, req, body) {
  const b = bodyObj(body);
  return db.transaction(() => {
    if (b.workerId !== undefined && b.workerId !== null) {
      const wid = Number(b.workerId);
      if (!Number.isInteger(wid) || wid < 1) throw bad("workerId must be a worker id");
      const w = db.prepare("SELECT id, archived FROM workers WHERE id = ?").get(wid);
      if (!w) throw notFound();
      const had = db.prepare("SELECT id FROM pay_people WHERE worker_id = ?").get(wid);
      if (had) return { id: had.id, workerId: wid, created: false };
      const id = payroll.ensureWorkerRow(db, wid);
      audit.log(req, { action: "employee.create", entityType: "employee", entityId: id, after: { workerId: wid } });
      return { id, workerId: wid, created: true };
    }
    const first = textVal("firstName", b.firstName, 100);
    const surname = textVal("surname", b.surname, 100);
    if (!first || !surname) throw bad("Give a first name and a surname");
    const onBoard = b.onBoard === undefined || b.onBoard === null ? false : boolVal("onBoard", b.onBoard);
    if (onBoard) {
      const wid = makeBoardWorker(db, first);
      const info = db.prepare("INSERT INTO pay_people (worker_id, on_pay_run, first_name, surname) VALUES (?, 1, ?, ?)").run(wid, first, surname);
      const id = Number(info.lastInsertRowid);
      audit.log(req, { action: "worker.create", entityType: "worker", entityId: wid, after: { name: first, personId: id } });
      audit.log(req, { action: "employee.create", entityType: "employee", entityId: id, after: { firstName: first, surname, workerId: wid, onBoard: true } });
      return { id, workerId: wid, created: true };
    }
    const display = `${first} ${surname}`;
    const info = db.prepare("INSERT INTO pay_people (name, on_pay_run, first_name, surname) VALUES (?, 1, ?, ?)").run(display, first, surname);
    const id = Number(info.lastInsertRowid);
    audit.log(req, { action: "employee.create", entityType: "employee", entityId: id, after: { name: display, kind: "pay_only" } });
    audit.log(req, {
      action: "payperson.create",
      entityType: "pay_person",
      entityId: id,
      after: { name: display, kind: "pay_only", onPayRun: true },
    });
    return { id, workerId: null, created: true };
  })();
}

// ---------------------------------------------------------------- details ---

function sectionValues(section, values) {
  const list = SECTIONS[section];
  if (!list) throw bad("section must be employee, employment, kin, emergency, super, health, workcover or comments");
  const v = bodyObj(values);
  if (!Object.keys(v).length) throw bad("values must be an object");
  const byKey = new Map(list.map((f) => [f[0], f]));
  const next = {};
  const names = {};
  for (const [rawKey, val] of Object.entries(v)) {
    const key = camel(rawKey);
    if (section === "employee" && NAME_KEYS.includes(key)) {
      if (val !== null && typeof val !== "string") throw bad(`${key} must be text`);
      const t = val === null ? "" : val.trim();
      if (t.length > 100) throw bad(`${key} is too long (100 characters at most)`);
      names[key] = t;
      continue;
    }
    const f = byKey.get(key);
    if (!f) throw bad(`${rawKey} is not a field of ${section}`);
    const [k, col, kind, sens] = f;
    if (sens) {
      // Keep (absent or null), clear ("") or replace (text).
      if (val === undefined || val === null) continue;
      next[col] = { key: k, sens: true, value: textVal(k, val, SHORT_MAX) };
    } else {
      next[col] = { key: k, sens: false, value: fieldValue({ kind }, k, val) };
    }
  }
  return { next, names };
}

// PUT /:id/details: {section, values, updatedAt}. A stale updatedAt is 409. Answers the file.
function saveDetails(db, req, rawId, body, today = sydneyToday()) {
  const b = bodyObj(body);
  if (typeof b.section !== "string") throw bad("section is required");
  const { next, names } = sectionValues(b.section, b.values);
  if (b.updatedAt === undefined) throw bad("updatedAt is required (null for a file with no details yet)");
  if (b.updatedAt !== null && typeof b.updatedAt !== "string") throw bad("updatedAt must be the stamp the file gave, or null");
  const pid = db.transaction(() => {
    const ref = personRef(db, rawId, { write: true });
    const row = detailRow(db, ref.pid);
    const cur = row ? row.updated_at : null;
    if (b.updatedAt !== cur) throw conflict("Someone else changed this file. Reload it and try again.", { updatedAt: cur });
    const before = {};
    const after = { section: b.section };
    const cols = [];
    for (const [col, x] of Object.entries(next)) {
      const f = FIELDS.find((y) => y.col === col);
      const old = row ? row[col] : blankFor(f);
      const oldN = old === undefined ? blankFor(f) : old;
      if (oldN === x.value || (oldN === null && x.value === null)) continue;
      pairFor(AUDIT_QUIET.has(col) ? col : x.key, oldN, x.value, before, after);
      cols.push([col, x.value]);
    }
    if (cols.length) {
      if (!row) db.prepare("INSERT INTO employee_details (person_id) VALUES (?)").run(ref.pid);
      db.prepare(`UPDATE employee_details SET ${cols.map(([c]) => `${c} = ?`).join(", ")}, updated_by = ?, updated_at = ? WHERE person_id = ?`).run(
        ...cols.map(([, v]) => v),
        userId(req),
        nowIso(),
        ref.pid
      );
      audit.log(req, { action: "employee.details", entityType: "employee", entityId: ref.pid, before, after });
    }
    if (Object.keys(names).length) {
      const cur2 = payroll.personById(db, ref.pid);
      const change = {};
      if (names.firstName !== undefined && names.firstName !== cur2.firstName) change.firstName = names.firstName;
      if (names.surname !== undefined && names.surname !== cur2.surname) change.surname = names.surname;
      if (Object.keys(change).length) payroll.updatePerson(db, req, ref.pid, change);
    }
    return ref.pid;
  })();
  return buildFile(db, { pid, workerId: null }, today);
}

// ---------------------------------------------------------------- bank accounts ---

const BANK_FIELDS = [
  ["accountName", "account_name", false],
  ["bankName", "bank_name", false],
  ["branch", "branch", false],
  ["bsb", "bsb", true],
  ["accountNumber", "account_number", true],
  ["amount", "amount", false],
  ["description", "description", false],
];

function slotParam(v) {
  const s = String(v);
  if (!/^[012]$/.test(s)) throw bad("slot must be 0 (main account), 1 or 2");
  return Number(s);
}

function saveBank(db, req, rawId, rawSlot, body, today = sydneyToday()) {
  const slot = slotParam(rawSlot);
  const b = bodyObj(body);
  const next = {};
  for (const [rawKey, val] of Object.entries(b)) {
    const key = camel(rawKey);
    const f = BANK_FIELDS.find((x) => x[0] === key);
    if (!f) throw bad(`${rawKey} is not a bank account field`);
    const [k, col, sens] = f;
    if ((k === "amount" || k === "description") && slot === 0) {
      if (val === undefined || val === null || val === "") continue;
      throw bad("The main account has no amount or description");
    }
    if (sens && (val === undefined || val === null)) continue; // keep
    next[col] = { key: k, value: textVal(k, val, k === "description" ? LONG_MAX : SHORT_MAX) };
  }
  if (!Object.keys(next).length) throw bad("Nothing to save");
  const pid = db.transaction(() => {
    const ref = personRef(db, rawId, { write: true });
    const row = db.prepare("SELECT * FROM employee_bank_accounts WHERE person_id = ? AND slot = ?").get(ref.pid, slot);
    const before = {};
    const after = { slot };
    const cols = [];
    for (const [col, x] of Object.entries(next)) {
      const old = row ? row[col] : "";
      if (old === x.value) continue;
      pairFor(col, old, x.value, before, after);
      cols.push([col, x.value]);
    }
    if (!row) {
      db.prepare("INSERT INTO employee_bank_accounts (person_id, slot, updated_by) VALUES (?, ?, ?)").run(ref.pid, slot, userId(req));
      after.created = true;
    }
    if (cols.length || !row) {
      if (cols.length) {
        db.prepare(
          `UPDATE employee_bank_accounts SET ${cols.map(([c]) => `${c} = ?`).join(", ")}, updated_by = ?, updated_at = ? WHERE person_id = ? AND slot = ?`
        ).run(...cols.map(([, v]) => v), userId(req), nowIso(), ref.pid, slot);
      }
      audit.log(req, { action: "employee.bank", entityType: "employee", entityId: ref.pid, before, after });
    }
    return ref.pid;
  })();
  return buildFile(db, { pid, workerId: null }, today);
}

function removeBank(db, req, rawId, rawSlot, today = sydneyToday()) {
  const slot = slotParam(rawSlot);
  if (slot === 0) throw bad("The main account can be edited but not removed");
  const pid = db.transaction(() => {
    const ref = personRef(db, rawId, { write: true });
    const row = db.prepare("SELECT 1 FROM employee_bank_accounts WHERE person_id = ? AND slot = ?").get(ref.pid, slot);
    if (!row) throw notFound();
    db.prepare("DELETE FROM employee_bank_accounts WHERE person_id = ? AND slot = ?").run(ref.pid, slot);
    audit.log(req, { action: "employee.bank_remove", entityType: "employee", entityId: ref.pid, after: { slot } });
    return ref.pid;
  })();
  return buildFile(db, { pid, workerId: null }, today);
}

// ---------------------------------------------------------------- reveal and print ---

const REVEAL_RE = /^(tfn|super_member|bank\.[012]\.(?:bsb|account_number))$/;

// POST /:id/reveal {field}: writes the audit row first, then answers {value}. Empty is 404.
function reveal(db, req, rawId, field) {
  const f = typeof field === "string" ? field.replace(/superMember/, "super_member").replace(/accountNumber/, "account_number") : "";
  if (!REVEAL_RE.test(f)) throw bad("field must be tfn, super_member, bank.N.bsb or bank.N.account_number");
  const ref = personRef(db, rawId);
  if (ref.pid == null) throw notFound();
  let value = "";
  if (f === "tfn" || f === "super_member") {
    const row = detailRow(db, ref.pid);
    value = row ? row[f] : "";
  } else {
    const [, slot, col] = f.split(".");
    const row = db.prepare("SELECT * FROM employee_bank_accounts WHERE person_id = ? AND slot = ?").get(ref.pid, Number(slot));
    value = row ? row[col] : "";
  }
  if (!value) throw notFound();
  audit.log(req, { action: "employee.reveal", entityType: "employee", entityId: ref.pid, after: { field: f } });
  return { value };
}

// POST /:id/print: writes the audit row, then answers the whole file unmasked.
function printFile(db, req, rawId, today = sydneyToday()) {
  const ref = personRef(db, rawId);
  audit.log(req, {
    action: "employee.print",
    entityType: "employee",
    entityId: ref.pid == null ? `w${ref.workerId}` : ref.pid,
  });
  return { ...buildFile(db, ref, today, { mask: false }), printedAt: nowIso() };
}

// ---------------------------------------------------------------- qualifications ---

function liveQual(db, pid, qid) {
  if (!Number.isSafeInteger(qid) || qid < 1) throw notFound();
  const r = db.prepare(`${QUAL_SELECT} WHERE q.id = ? AND q.person_id = ? AND q.removed_at IS NULL`).get(qid, pid);
  if (!r) throw notFound();
  return r;
}

function resolveExpiry(b, row) {
  const has = (k) => b[k] !== undefined;
  let expiry = has("expiry") ? dateVal("expiry", b.expiry) : row ? row.expiry : null;
  let noExpiry;
  if (has("noExpiry")) noExpiry = boolVal("noExpiry", b.noExpiry);
  else if (has("expiry") && expiry !== null) noExpiry = false;
  else noExpiry = row ? !!row.no_expiry : false;
  if (noExpiry) {
    if (has("expiry") && expiry !== null) throw bad("A qualification with no expiry can't have an expiry date");
    expiry = null;
  }
  return { expiry, noExpiry };
}

function qualFields(b, row) {
  const out = {};
  if (b.number !== undefined) out.number = textVal("number", b.number, SHORT_MAX);
  if (b.note !== undefined) out.note = textVal("note", b.note, LONG_MAX);
  if (b.issued !== undefined) out.issued = dateVal("issued", b.issued);
  const e = resolveExpiry(b, row);
  out.expiry = e.expiry;
  out.no_expiry = e.noExpiry ? 1 : 0;
  return out;
}

// Throws 404 when the person doesn't exist (so a route can check before it takes an upload).
function assertPerson(db, rawId) {
  personRef(db, rawId);
}

// accepted: a files.accept() result, or null. The caller discards the file if this throws.
function addQual(db, req, rawId, body, accepted, today = sydneyToday()) {
  const b = bodyObj(body);
  const hasType = b.typeId !== undefined && b.typeId !== null && b.typeId !== "";
  const hasName = b.name !== undefined && b.name !== null && b.name !== "";
  if (hasType === hasName) throw bad("Give either typeId (a qualification from the list) or a name for an extra");
  return db.transaction(() => {
    const ref = personRef(db, rawId, { write: true });
    let typeId = null;
    let name = null;
    if (hasType) {
      typeId = Number(b.typeId);
      const t = Number.isInteger(typeId) ? db.prepare("SELECT * FROM employee_qual_types WHERE id = ?").get(typeId) : null;
      if (!t) throw bad("Unknown qualification type");
      if (t.retired) throw bad("That qualification has been retired");
      if (db.prepare("SELECT 1 FROM employee_quals WHERE person_id = ? AND type_id = ? AND removed_at IS NULL").get(ref.pid, typeId)) {
        throw conflict("This person already holds that qualification. Edit it instead.");
      }
    } else {
      name = textVal("name", b.name, SHORT_MAX);
      if (!name) throw bad("Give the qualification a name");
    }
    const f = qualFields(b, null);
    const fileId = accepted ? files().insert(db, accepted, userId(req)) : null;
    const now = nowIso();
    const info = db
      .prepare(
        `INSERT INTO employee_quals (person_id, type_id, name, number, issued, expiry, no_expiry, note, file_id, created_by, created_at, updated_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(ref.pid, typeId, name, f.number || "", f.issued || null, f.expiry, f.no_expiry, f.note || "", fileId, userId(req), now, userId(req), now);
    const qid = Number(info.lastInsertRowid);
    const row = liveQual(db, ref.pid, qid);
    audit.log(req, {
      action: "employee.qual_add",
      entityType: "employee",
      entityId: ref.pid,
      after: { qualId: qid, name: row.type_id == null ? row.name : row.type_name, number: row.number, issued: row.issued, expiry: row.expiry, noExpiry: !!row.no_expiry, file: fileId != null },
    });
    return qualOut(row, ref.pid, today);
  })();
}

function updateQual(db, req, rawId, rawQid, body, accepted, today = sydneyToday()) {
  const b = bodyObj(body);
  return db.transaction(() => {
    const ref = personRef(db, rawId, { write: true });
    const row = liveQual(db, ref.pid, Number(rawQid));
    if (b.typeId !== undefined && b.typeId !== null && b.typeId !== "" && Number(b.typeId) !== row.type_id) {
      throw bad("A qualification's type can't change. Remove it and add the other one.");
    }
    const f = qualFields(b, row);
    if (b.name !== undefined && b.name !== null && b.name !== "") {
      const n = textVal("name", b.name, SHORT_MAX);
      if (row.type_id != null) {
        if (n.toLowerCase() !== String(row.type_name).toLowerCase()) throw bad("The name of a listed qualification is changed in the Qualifications list");
      } else f.name = n;
    }
    let removeFile = false;
    if (b.removeFile !== undefined) removeFile = boolVal("removeFile", b.removeFile);
    let fileId;
    if (accepted) fileId = files().insert(db, accepted, userId(req));
    else if (removeFile) fileId = null;
    if (fileId !== undefined) f.file_id = fileId;
    const before = { qualId: row.id };
    const after = { qualId: row.id };
    const cols = [];
    for (const [col, v] of Object.entries(f)) {
      const old = row[col] === undefined ? null : row[col];
      if (old === v || (old === "" && v === "")) continue;
      before[col === "no_expiry" ? "noExpiry" : camel(col)] = col === "no_expiry" ? !!old : old;
      after[col === "no_expiry" ? "noExpiry" : camel(col)] = col === "no_expiry" ? !!v : v;
      cols.push([col, v]);
    }
    if (cols.length) {
      db.prepare(`UPDATE employee_quals SET ${cols.map(([c]) => `${c} = ?`).join(", ")}, updated_by = ?, updated_at = ? WHERE id = ?`).run(
        ...cols.map(([, v]) => v),
        userId(req),
        nowIso(),
        row.id
      );
      audit.log(req, { action: "employee.qual_edit", entityType: "employee", entityId: ref.pid, before, after });
    }
    return qualOut(liveQual(db, ref.pid, row.id), ref.pid, today);
  })();
}

function removeQual(db, req, rawId, rawQid) {
  db.transaction(() => {
    const ref = personRef(db, rawId, { write: true });
    const row = liveQual(db, ref.pid, Number(rawQid));
    db.prepare("UPDATE employee_quals SET removed_at = ?, removed_by = ?, updated_at = ?, updated_by = ? WHERE id = ?").run(
      nowIso(),
      userId(req),
      nowIso(),
      userId(req),
      row.id
    );
    audit.log(req, {
      action: "employee.qual_remove",
      entityType: "employee",
      entityId: ref.pid,
      before: { qualId: row.id, name: row.type_id == null ? row.name : row.type_name, number: row.number, expiry: row.expiry },
    });
  })();
}

// The stored file of a qualification, as the row files.send takes (404 when there is none).
function qualFileRow(db, rawId, rawQid) {
  const ref = personRef(db, rawId);
  if (ref.pid == null) throw notFound();
  const q = liveQual(db, ref.pid, Number(rawQid));
  if (q.file_id == null) throw notFound();
  const f = db.prepare("SELECT * FROM files WHERE id = ?").get(q.file_id);
  if (!f || f.removed_at) throw notFound();
  return f;
}

// ---------------------------------------------------------------- the settings list ---

function typeOut(r, held) {
  return { id: r.id, name: r.name, sort: r.sort, retired: !!r.retired, held };
}

function listTypes(db) {
  const held = new Map(
    db
      .prepare("SELECT type_id, COUNT(*) AS n FROM employee_quals WHERE removed_at IS NULL AND type_id IS NOT NULL GROUP BY type_id")
      .all()
      .map((r) => [r.type_id, r.n])
  );
  return db
    .prepare("SELECT * FROM employee_qual_types ORDER BY sort, id")
    .all()
    .map((r) => typeOut(r, held.get(r.id) || 0));
}

function typeName(v) {
  const t = textVal("name", v, 100);
  if (!t) throw bad("Give the qualification a name");
  return t;
}

function addType(db, req, body) {
  const name = typeName(bodyObj(body).name);
  return db.transaction(() => {
    if (db.prepare("SELECT 1 FROM employee_qual_types WHERE name = ?").get(name)) throw conflict("That qualification is already on the list");
    const max = db.prepare("SELECT COALESCE(MAX(sort), 0) AS m FROM employee_qual_types").get().m;
    const info = db.prepare("INSERT INTO employee_qual_types (name, sort) VALUES (?, ?)").run(name, Number(max) + 10);
    const id = Number(info.lastInsertRowid);
    audit.log(req, { action: "employee_qual_type.add", entityType: "employee_qual_type", entityId: id, after: { name, sort: Number(max) + 10 } });
    return typeOut(db.prepare("SELECT * FROM employee_qual_types WHERE id = ?").get(id), 0);
  })();
}

function updateType(db, req, rawTid, body) {
  const b = bodyObj(body);
  const tid = Number(rawTid);
  if (!Number.isSafeInteger(tid) || tid < 1) throw notFound();
  return db.transaction(() => {
    const row = db.prepare("SELECT * FROM employee_qual_types WHERE id = ?").get(tid);
    if (!row) throw notFound();
    const next = {};
    if (b.name !== undefined) next.name = typeName(b.name);
    if (b.sort !== undefined) {
      if (!Number.isInteger(b.sort) || b.sort < -100000 || b.sort > 100000) throw bad("sort must be a whole number");
      next.sort = b.sort;
    }
    if (b.retired !== undefined) next.retired = boolVal("retired", b.retired) ? 1 : 0;
    if (!Object.keys(next).length) throw bad("Nothing to update");
    if (next.name !== undefined && next.name.toLowerCase() !== row.name.toLowerCase()) {
      if (db.prepare("SELECT 1 FROM employee_qual_types WHERE name = ? AND id <> ?").get(next.name, tid)) {
        throw conflict("That qualification is already on the list");
      }
    }
    const before = {};
    const after = {};
    for (const [c, v] of Object.entries(next)) {
      if (row[c] !== v) {
        before[c] = c === "retired" ? !!row[c] : row[c];
        after[c] = c === "retired" ? !!v : v;
      }
    }
    const cols = Object.keys(after).map((c) => [c, next[c]]);
    if (cols.length) {
      db.prepare(`UPDATE employee_qual_types SET ${cols.map(([c]) => `${c} = ?`).join(", ")} WHERE id = ?`).run(...cols.map(([, v]) => v), tid);
      audit.log(req, { action: "employee_qual_type.edit", entityType: "employee_qual_type", entityId: tid, before, after });
    }
    const held = db.prepare("SELECT COUNT(*) AS n FROM employee_quals WHERE type_id = ? AND removed_at IS NULL").get(tid).n;
    return typeOut(db.prepare("SELECT * FROM employee_qual_types WHERE id = ?").get(tid), held);
  })();
}

// ---------------------------------------------------------------- the admin log ---

function logOut(r) {
  return {
    id: r.id,
    date: r.date,
    kind: r.kind,
    kindLabel: LOG_KINDS[r.kind],
    body: r.body,
    createdAt: r.created_at,
    createdBy: r.created_by == null ? null : { id: r.created_by, name: r.created_by_name || "Unknown" },
  };
}

function listLog(db, rawId) {
  const ref = personRef(db, rawId);
  if (ref.pid == null) return [];
  return db
    .prepare(
      `SELECT l.*, u.display_name AS created_by_name FROM employee_log l LEFT JOIN users u ON u.id = l.created_by
        WHERE l.person_id = ? ORDER BY l.date DESC, l.id DESC`
    )
    .all(ref.pid)
    .map(logOut);
}

function addLog(db, req, rawId, body, today = sydneyToday()) {
  const b = bodyObj(body);
  if (!validDate(b.date)) throw bad("date must be a valid YYYY-MM-DD date");
  if (b.date > today) throw bad("The date can't be in the future");
  if (typeof b.kind !== "string" || !Object.prototype.hasOwnProperty.call(LOG_KINDS, b.kind)) {
    throw bad(`kind must be one of ${Object.keys(LOG_KINDS).join(", ")}`);
  }
  if (typeof b.body !== "string") throw bad("Write the log entry");
  const text = b.body.trim();
  if (!text) throw bad("Write the log entry");
  if (text.length > LONG_MAX) throw bad(`The entry is too long (${LONG_MAX} characters at most)`);
  return db.transaction(() => {
    const ref = personRef(db, rawId, { write: true });
    const info = db
      .prepare("INSERT INTO employee_log (person_id, date, kind, body, created_by) VALUES (?, ?, ?, ?, ?)")
      .run(ref.pid, b.date, b.kind, text, userId(req));
    const id = Number(info.lastInsertRowid);
    audit.log(req, { action: "employee.log_add", entityType: "employee", entityId: ref.pid, after: { entryId: id, date: b.date, kind: b.kind } });
    return logOut(
      db.prepare("SELECT l.*, u.display_name AS created_by_name FROM employee_log l LEFT JOIN users u ON u.id = l.created_by WHERE l.id = ?").get(id)
    );
  })();
}

// ---------------------------------------------------------------- documents ---

const DOC_SELECT = `SELECT d.*, f.original_name, f.size, f.mime, u.display_name AS created_by_name
    FROM employee_documents d JOIN files f ON f.id = d.file_id LEFT JOIN users u ON u.id = d.created_by`;

function docOut(r) {
  return {
    id: r.id,
    label: r.label,
    file: { id: r.file_id, name: r.original_name, size: r.size, mime: r.mime },
    url: `/api/employees/${r.person_id}/documents/${r.id}`,
    createdAt: r.created_at,
    createdBy: r.created_by == null ? null : { id: r.created_by, name: r.created_by_name || "Unknown" },
  };
}

function listDocuments(db, rawId) {
  const ref = personRef(db, rawId);
  if (ref.pid == null) return [];
  return db.prepare(`${DOC_SELECT} WHERE d.person_id = ? AND d.removed_at IS NULL ORDER BY d.id DESC`).all(ref.pid).map(docOut);
}

function liveDoc(db, pid, docId) {
  const id = Number(docId);
  if (!Number.isSafeInteger(id) || id < 1) throw notFound();
  const r = db.prepare(`${DOC_SELECT} WHERE d.id = ? AND d.person_id = ? AND d.removed_at IS NULL`).get(id, pid);
  if (!r) throw notFound();
  return r;
}

function addDocument(db, req, rawId, body, accepted) {
  const label = textVal("label", bodyObj(body).label, SHORT_MAX);
  if (!accepted) throw bad("Choose a file");
  return db.transaction(() => {
    const ref = personRef(db, rawId, { write: true });
    const fileId = files().insert(db, accepted, userId(req));
    const info = db
      .prepare("INSERT INTO employee_documents (person_id, file_id, label, created_by) VALUES (?, ?, ?, ?)")
      .run(ref.pid, fileId, label, userId(req));
    const id = Number(info.lastInsertRowid);
    audit.log(req, {
      action: "employee.document_add",
      entityType: "employee",
      entityId: ref.pid,
      after: { documentId: id, label, file: accepted.originalName },
    });
    return docOut(liveDoc(db, ref.pid, id));
  })();
}

// The stored file of a document, as the row files.send takes.
function documentFileRow(db, rawId, docId) {
  const ref = personRef(db, rawId);
  if (ref.pid == null) throw notFound();
  const d = liveDoc(db, ref.pid, docId);
  const f = db.prepare("SELECT * FROM files WHERE id = ?").get(d.file_id);
  if (!f || f.removed_at) throw notFound();
  return f;
}

// Soft remove: the stored file stays.
function removeDocument(db, req, rawId, docId) {
  db.transaction(() => {
    const ref = personRef(db, rawId, { write: true });
    const d = liveDoc(db, ref.pid, docId);
    db.prepare("UPDATE employee_documents SET removed_at = ?, removed_by = ? WHERE id = ?").run(nowIso(), userId(req), d.id);
    audit.log(req, {
      action: "employee.document_remove",
      entityType: "employee",
      entityId: ref.pid,
      before: { documentId: d.id, label: d.label, file: d.original_name },
    });
  })();
}

// ---------------------------------------------------------------- bells and counts ---

// Live qualifications with an expiry held by people who haven't finished and aren't archived (0.2.34).
function expiringRows(db, today) {
  return db
    .prepare(
      `SELECT q.id, q.person_id, q.expiry, COALESCE(t.name, q.name) AS qual_name
         FROM employee_quals q
         LEFT JOIN employee_qual_types t ON t.id = q.type_id
         JOIN pay_people p ON p.id = q.person_id
         LEFT JOIN employee_details d ON d.person_id = q.person_id
        WHERE q.removed_at IS NULL AND q.expiry IS NOT NULL AND (d.finished IS NULL OR d.finished > ?)
          AND p.archived = 0`
    )
    .all(today);
}

// Bells users.admin holders (who hold accounts.view too: 0.2.61, the bell names an employee) when a current employee's qualification is 30 or fewer, and again 7 or
// fewer, days from expiring (once per qualification, threshold and expiry date). The tightest
// threshold reached bells and the looser one is marked too; an expiry already past bells nothing.
// Returns how many bells were made.
// send false (lib/automessages.js: switched off): marked as told, and nobody is belled.
function bellExpiries(db, today = sydneyToday(), { send = true } = {}) {
  const had = db.prepare("SELECT 1 FROM employee_qual_bells WHERE qual_id = ? AND threshold = ? AND expiry = ?");
  const mark = db.prepare("INSERT INTO employee_qual_bells (qual_id, threshold, expiry, belled_at) VALUES (?, ?, ?, ?)");
  let n = 0;
  const readers = new Set(notify.usersWithKey(db, "accounts.view").map(Number));
  const who = notify.usersWithKey(db, "users.admin").filter((id) => readers.has(Number(id)));
  db.transaction(() => {
    for (const q of expiringRows(db, today)) {
      const days = daysBetween(today, q.expiry);
      if (days < 0) continue;
      const reached = THRESHOLDS.filter((t) => days <= t);
      if (!reached.length) continue;
      const t = Math.min(...reached);
      if (had.get(q.id, t, q.expiry)) continue;
      for (const x of reached) if (!had.get(q.id, x, q.expiry)) mark.run(q.id, x, q.expiry, nowIso());
      if (!send) continue;
      const p = payroll.personById(db, q.person_id);
      n += notify.toUsers(db, who, {
        kind: "employee.qual_expiry",
        title: `${q.qual_name} due: ${p ? p.name : "an employee"}`,
        body: `Expires ${q.expiry}, in ${days} ${days === 1 ? "day" : "days"}.`,
        link: `/employees.html?id=${q.person_id}#quals`,
        entityType: "employee",
        entityId: q.person_id,
      });
    }
  })();
  return n;
}

// Qualifications expiring within 30 days, or already expired, held by current employees.
function dueCount(db, today = sydneyToday()) {
  const lim = addDays(today, 30);
  return expiringRows(db, today).filter((q) => q.expiry <= lim).length;
}

module.exports = {
  SENSITIVE,
  SECTIONS,
  FIELDS,
  blankFor,
  maskVal,
  personRef,
  makeBoardWorker,
  AUDIT_QUIET,
  LOG_KINDS,
  list,
  getFile,
  create,
  saveDetails,
  saveBank,
  removeBank,
  reveal,
  printFile,
  assertPerson,
  addQual,
  updateQual,
  removeQual,
  qualFileRow,
  listTypes,
  addType,
  updateType,
  listLog,
  addLog,
  listDocuments,
  addDocument,
  documentFileRow,
  removeDocument,
  bellExpiries,
  dueCount,
};
