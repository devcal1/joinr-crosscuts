// Plan leave (0.2.73; Todd, 2027-01-01): a person applies for their own leave from their menu, with at least
// two weeks' notice (sooner than that, they are told to talk to Todd). Only the owner approves or declines,
// on Scheduling > Leave, where anyone with leave.edit sees what is waiting. Approving makes an ordinary leave
// row (lib/availability.js), so the board shows the days away.
//
// Every function takes db first; nothing here requires ../db.
const audit = require("./audit");
const notify = require("./notify");
const availability = require("./availability");
const { bad, notFound, conflict, HttpError } = require("./httperror");
const { DATE_RE, sydneyToday, addDays, parseDateUTC, formatDateUTC, nowIso } = require("./time");

const NOTICE_DAYS = 14;
const MAX_DAYS = 366;
const TEXT_MAX = 500;
const TOO_SOON = "Leave needs at least two weeks' notice. Please talk to Todd in person.";

const workerOf = (db, uid) => db.prepare("SELECT w.id, w.name FROM users u JOIN workers w ON w.id = u.worker_id WHERE u.id = ? AND w.archived = 0").get(uid) || null;
const ownerIds = (db) => db.prepare("SELECT id FROM users WHERE is_owner = 1 AND disabled = 0").all().map((u) => u.id);

function text(v, label) {
  if (v === undefined || v === null) return "";
  if (typeof v !== "string") throw bad(`${label} must be text`);
  const t = v.trim();
  if (t.length > TEXT_MAX) throw bad(`${label} is ${TEXT_MAX} characters at most`);
  return t;
}

function dateOf(v, label) {
  if (typeof v !== "string" || !DATE_RE.test(v) || formatDateUTC(parseDateUTC(v)) !== v) throw bad(`Choose the ${label} day`);
  return v;
}

// "4 Jan", "4 Jan to 8 Jan 2027"
function days(from, to) {
  const f = (s, year) => parseDateUTC(s).toLocaleDateString("en-AU", { day: "numeric", month: "short", ...(year ? { year: "numeric" } : {}), timeZone: "UTC" });
  return from === to ? f(from, true) : `${f(from)} to ${f(to, true)}`;
}

const SQL = `SELECT r.*, w.name AS worker_name, d.display_name AS decided_name, l.removed_at AS leave_removed
  FROM leave_requests r JOIN workers w ON w.id = r.worker_id
  LEFT JOIN users d ON d.id = r.decided_by LEFT JOIN leave l ON l.id = r.leave_id`;

const out = (r) => ({
  id: r.id,
  worker: { id: r.worker_id, name: r.worker_name },
  from: r.date_from,
  to: r.date_to,
  note: r.note,
  // Approved leave taken off the Leave page later is no longer booked.
  status: r.status === "approved" && r.leave_removed ? "removed" : r.status,
  createdAt: r.created_at,
  decidedBy: r.decided_name || null,
  reply: r.reply,
});
const get = (db, id) => db.prepare(`${SQL} WHERE r.id = ?`).get(id);

// The person's own page: who they are on the board, the first day they can ask for, and their requests
// that are still to come (or ended in the last month).
function mine(db, req, today = sydneyToday()) {
  const worker = workerOf(db, req.user.id);
  return {
    worker,
    earliest: addDays(today, NOTICE_DAYS),
    requests: db.prepare(`${SQL} WHERE r.user_id = ? AND r.status <> 'withdrawn' AND r.date_to >= ? ORDER BY r.date_from, r.id`)
      .all(req.user.id, addDays(today, -30)).map(out),
  };
}

const pending = (db) => db.prepare(`${SQL} WHERE r.status = 'pending' ORDER BY r.date_from, r.id`).all().map(out);

// body: {from, to, note?}
function apply(db, req, body, today = sydneyToday()) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw bad("JSON body required");
  const from = dateOf(body.from, "first");
  const to = dateOf(body.to, "last");
  const note = text(body.note, "The note");
  if (to < from) throw bad("The last day can't be before the first day");
  if (addDays(from, MAX_DAYS - 1) < to) throw bad(`Leave can't be longer than ${MAX_DAYS} days`);
  if (from < addDays(today, NOTICE_DAYS)) throw bad(TOO_SOON);
  return db.transaction(() => {
    const worker = workerOf(db, req.user.id);
    if (!worker) throw bad("Your login isn't linked to your name on the board yet. Please ask the office to link it.");
    if (db.prepare("SELECT 1 FROM leave WHERE worker_id = ? AND removed_at IS NULL AND date_from <= ? AND date_to >= ?").get(worker.id, to, from)) {
      throw conflict("You already have leave booked on some of those days");
    }
    if (db.prepare("SELECT 1 FROM leave_requests WHERE worker_id = ? AND status = 'pending' AND date_from <= ? AND date_to >= ?").get(worker.id, to, from)) {
      throw conflict("You have already applied for some of those days");
    }
    const id = Number(db.prepare("INSERT INTO leave_requests (worker_id, user_id, date_from, date_to, note, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(worker.id, req.user.id, from, to, note, nowIso()).lastInsertRowid);
    audit.log(req, { action: "leave_request.apply", entityType: "leave_request", entityId: id, after: { workerId: worker.id, from, to, note } });
    notify.toUsers(db, ownerIds(db), {
      kind: "leave.request", title: `${worker.name} has applied for leave: ${days(from, to)}`, body: note,
      link: "/availability.html#requests", entityType: "leave_request", entityId: id,
    }, { exceptUserId: req.user.id });
    return out(get(db, id));
  })();
}

function open(db, id) {
  const r = get(db, id);
  if (!r) throw notFound();
  if (r.status !== "pending") throw conflict("That request has already been answered or withdrawn");
  return r;
}

function settle(db, req, r, status, reply, leaveId) {
  db.prepare("UPDATE leave_requests SET status = ?, decided_by = ?, decided_at = ?, reply = ?, leave_id = ? WHERE id = ?")
    .run(status, req.user.id, nowIso(), reply, leaveId, r.id);
  for (const id of ownerIds(db)) notify.retractUnread(db, id, "leave.request", "leave_request", r.id);
  audit.log(req, { action: `leave_request.${status}`, entityType: "leave_request", entityId: r.id, before: { status: "pending" }, after: { status, reply, leaveId } });
}

// The person takes back their own request while it is waiting.
function withdraw(db, req, id) {
  db.transaction(() => {
    const r = open(db, id);
    if (Number(r.user_id) !== Number(req.user.id)) throw notFound();
    settle(db, req, r, "withdrawn", "", null);
  })();
}

// body: {approve: true | false, reply?}. The owner only.
function decide(db, req, id, body) {
  if (!req.user.isOwner) throw new HttpError(403, "Only the owner approves leave");
  if (!body || typeof body !== "object" || typeof body.approve !== "boolean") throw bad("approve must be true or false");
  const reply = text(body.reply, "The reply");
  return db.transaction(() => {
    const r = open(db, id);
    const leave = body.approve ? availability.addLeave(db, req, { workerId: r.worker_id, from: r.date_from, to: r.date_to, kind: "leave", note: r.note }) : null;
    settle(db, req, r, body.approve ? "approved" : "declined", reply, leave && leave.id);
    notify.toUsers(db, [r.user_id], {
      kind: "leave.answer", title: `Your leave ${days(r.date_from, r.date_to)} is ${body.approve ? "approved" : "declined"}`, body: reply,
      link: "/planleave.html", entityType: "leave_request", entityId: r.id,
    }, { exceptUserId: req.user.id });
    return out(get(db, r.id));
  })();
}

module.exports = { NOTICE_DAYS, TOO_SOON, mine, pending, apply, withdraw, decide };
