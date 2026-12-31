// The board stocktake (docs/plans/m11-contracts.md section 8): the board list and prices
// (Ordering) and each month's count (the Workshop Manager). A count is finished once it's counted;
// the "confirm the value" step and the Stock value page for Accounts were removed (2026-10-16 and
// 2026-10-17, at Todd's request). Wave 1 B.
//
// Prices reach only stock.order holders (withPrices), on the board list.
// Every function takes db first and nothing here requires ../db. Every write runs in one
// db.transaction with its audit row.
//
// A month (board_counts) is created on its first write and goes open -> counted. While it is open
// it lists every active board plus any board it already has a line for; once counted it lists only
// its own lines (boards added later appear in the open month only). A line copies the board's text
// when it's first written; a null qty removes the line. Rows an older version marked 'valued' (with
// their frozen figures, which stay stored and unused) read as counted.
// 0.2.6 (docs/plans/m27-contracts.md section 5): edge tape rolls join the list as a second kind
// ('edge', counted in whole rolls, with width, thickness and colour), every item carries a live
// on hand (the count sets it; cutting a job takes its confirmed reservations off), reserved and
// free (on hand - reserved), and the workshop manager (stock.count) may edit the list (prices stay
// stock.order's, checked in routes/boards.js).
const { bad, notFound, conflict } = require("./httperror");
const { sydneyToday, nowIso } = require("./time");
const audit = require("./audit");
const Periods = require("../public/periods");

const SUPPLIER_MAX = 100;
const NAME_MAX = 200;
const FINISH_MAX = 100;
const THICKNESS_MAX = 1000; // mm
const PRICE_MAX = 100000000; // $1,000,000 a sheet
const QTY_MAX = 9999;
const WIDTH_MAX = 1000; // mm
const COLOUR_MAX = 100;
const KINDS = ["board", "edge"];
const LIVE = "('reserved', 'confirmed')";
const REORDER_MAX = 5000;

// ---------------------------------------------------------------- helpers ---

function userId(req) {
  return req && req.user && req.user.id != null ? req.user.id : null;
}

function person(id, name) {
  return id == null ? null : { id, name: name || null };
}

function textField(label, v, max, { required = false } = {}) {
  if (v === undefined || v === null) {
    if (required) throw bad(`${label} is required`);
    return "";
  }
  if (typeof v !== "string") throw bad(`${label} must be text`);
  const t = v.trim();
  if (required && !t) throw bad(`${label} is required`);
  if (t.length > max) throw bad(`${label} must be ${max} characters or fewer`);
  return t;
}

function idField(label, v) {
  if (!Number.isSafeInteger(v) || v < 1) throw bad(`${label} must be a positive whole number`);
  return v;
}

// The YYYY-MM month, no later than the current one (sections 7 and 8).
function periodOk(period, today) {
  if (!Periods.validPeriod(period)) throw bad("The month must be YYYY-MM");
  if (period > Periods.currentPeriod(today)) throw bad("That month hasn't started yet");
  return period;
}

// ---------------------------------------------------------- the board list ---

// Reserved per board: the live (reserved or confirmed) reservations.
function reservedOf(db, id) {
  const r = db.prepare(`SELECT COALESCE(SUM(qty), 0) AS q FROM stock_reservations WHERE board_id = ? AND status IN ${LIVE}`).get(id);
  return Number(r.q) || 0;
}

function toBoard(r, withPrices, db) {
  const onHand = r.on_hand == null ? null : r.on_hand;
  const reserved = db ? reservedOf(db, r.id) : 0;
  const out = {
    id: r.id,
    kind: r.kind || "board",
    supplier: r.supplier,
    thickness: r.thickness,
    width: r.width == null ? null : r.width,
    name: r.name,
    finish: r.finish,
    colour: r.colour || "",
    sort: r.sort,
    active: r.active === 1,
    onHand,
    onHandAt: r.on_hand_at || null,
    reserved,
    free: Math.max((onHand || 0) - reserved, 0),
  };
  if (withPrices) out.priceCents = r.price_cents;
  return out;
}

function boardRow(db, id) {
  return db.prepare("SELECT * FROM boards WHERE id = ?").get(id);
}

// all: inactive boards too; the route allows it only to stock.order holders (section 15 nit).
function list(db, { all = false, withPrices = false } = {}) {
  const sql = all
    ? "SELECT * FROM boards ORDER BY sort, id"
    : "SELECT * FROM boards WHERE active = 1 ORDER BY sort, id";
  return db.prepare(sql).all().map((r) => toBoard(r, withPrices, db));
}

// The fields of a create (every required one) or a patch (only those sent).
function boardFields(body, { create }) {
  const b = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  const out = {};
  const has = (k) => b[k] !== undefined;
  if (create || has("name")) out.name = textField("name", b.name, NAME_MAX, { required: true });
  if (create || has("supplier")) out.supplier = textField("supplier", b.supplier, SUPPLIER_MAX);
  if (create || has("finish")) out.finish = textField("finish", b.finish, FINISH_MAX);
  if (create || has("kind")) {
    const k = b.kind === undefined ? "board" : b.kind;
    if (!KINDS.includes(k)) throw bad("kind must be board or edge");
    out.kind = k;
  }
  if (create || has("colour")) out.colour = textField("colour", b.colour, COLOUR_MAX);
  if (create || has("width")) {
    const v = b.width === undefined ? null : b.width;
    if (v !== null && (!Number.isInteger(v) || v < 1 || v > WIDTH_MAX)) throw bad(`width must be a whole number of mm from 1 to ${WIDTH_MAX}, or empty`);
    out.width = v;
  }
  if (has("onHand")) {
    const v = b.onHand;
    if (v !== null && (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > QTY_MAX || !Number.isInteger(v * 2))) {
      throw bad(`onHand must be from 0 to ${QTY_MAX} in whole or half sheets (whole rolls for edge tape), or empty`);
    }
    out.on_hand = v;
  }
  if (create || has("thickness")) {
    const v = b.thickness === undefined ? null : b.thickness;
    if (v !== null && (!Number.isInteger(v) || v < 1 || v > THICKNESS_MAX)) {
      throw bad(`thickness must be a whole number of mm from 1 to ${THICKNESS_MAX}, or empty`);
    }
    out.thickness = v;
  }
  if (create || has("priceCents")) {
    const v = b.priceCents === undefined ? null : b.priceCents;
    if (v !== null && (!Number.isInteger(v) || v < 0 || v > PRICE_MAX)) {
      throw bad("priceCents must be a whole number of cents from 0, or empty");
    }
    out.price_cents = v;
  }
  if (has("active")) {
    if (typeof b.active !== "boolean") throw bad("active must be true or false");
    out.active = b.active ? 1 : 0;
  } else if (create) out.active = 1;
  return out;
}

function create(db, req, body) {
  const f = boardFields(body, { create: true });
  const id = db.transaction(() => {
    const now = nowIso();
    const max = db.prepare("SELECT MAX(sort) AS m FROM boards").get().m;
    const sort = max == null ? 1 : max + 1;
    const info = db
      .prepare(
        `INSERT INTO boards (supplier, thickness, name, finish, price_cents, sort, active, created_at, updated_at, updated_by,
                             kind, width, colour, on_hand, on_hand_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(f.supplier, f.thickness, f.name, f.finish, f.price_cents, sort, f.active, now, now, userId(req),
        f.kind, f.width, f.colour, f.on_hand === undefined ? null : f.on_hand, f.on_hand == null ? null : now);
    const newId = Number(info.lastInsertRowid);
    audit.log(req, { action: "board.create", entityType: "board", entityId: newId, after: { ...f, sort } });
    return newId;
  })();
  return toBoard(boardRow(db, id), true, db);
}

function update(db, req, id, body) {
  const f = boardFields(body, { create: false });
  db.transaction(() => {
    const row = boardRow(db, id);
    if (!row) throw notFound();
    const kind = f.kind || row.kind;
    const onHand = f.on_hand !== undefined ? f.on_hand : row.on_hand;
    if (kind === "edge" && onHand != null && !Number.isInteger(onHand)) throw bad("Edge tape is counted in whole rolls");
    const before = {};
    const after = {};
    for (const [k, v] of Object.entries(f)) {
      if (row[k] !== v) {
        before[k] = row[k];
        after[k] = v;
      }
    }
    if (!Object.keys(after).length) return;
    const cols = Object.keys(after);
    db.prepare(
      `UPDATE boards SET ${cols.map((c) => `${c} = ?`).join(", ")}, updated_at = ?, updated_by = ? WHERE id = ?`
    ).run(...cols.map((c) => after[c]), nowIso(), userId(req), id);
    if ("on_hand" in after) db.prepare("UPDATE boards SET on_hand_at = ? WHERE id = ?").run(nowIso(), id);
    audit.log(req, { action: "board.update", entityType: "board", entityId: id, before, after });
  })();
  return toBoard(boardRow(db, id), true, db);
}

// ids: some or all of the boards, in their new order; they take the places they held between
// them (as lib/stock.js reorderItems). Returns the whole list, inactive boards included.
function reorder(db, req, ids) {
  if (!Array.isArray(ids) || !ids.length || ids.length > REORDER_MAX) throw bad("ids must be a list of board ids");
  const seen = new Set();
  for (const [i, v] of ids.entries()) {
    idField(`ids[${i}]`, v);
    if (seen.has(v)) throw bad(`Board ${v} is listed twice`);
    seen.add(v);
  }
  db.transaction(() => {
    const rows = ids.map((id) => {
      const r = boardRow(db, id);
      if (!r) throw bad(`There is no board ${id}`);
      return r;
    });
    const slots = rows.map((r) => r.sort).sort((a, b) => a - b);
    const before = [...rows].sort((a, b) => a.sort - b.sort || a.id - b.id).map((r) => r.id);
    if (before.every((id, i) => id === ids[i])) return;
    const set = db.prepare("UPDATE boards SET sort = ?, updated_at = ?, updated_by = ? WHERE id = ?");
    const now = nowIso();
    ids.forEach((id, i) => set.run(slots[i], now, userId(req), id));
    audit.log(req, { action: "board.reorder", entityType: "board", before: { ids: before }, after: { ids } });
  })();
  return list(db, { all: true, withPrices: true });
}

// -------------------------------------------------------------- the months ---

const COUNT_SQL = `
  SELECT c.*, uc.display_name AS counted_by_name
    FROM board_counts c
    LEFT JOIN users uc ON uc.id = c.counted_by`;

function countRow(db, period) {
  return db.prepare(`${COUNT_SQL} WHERE c.period = ?`).get(period) || null;
}

function ensureCount(db, period) {
  const row = countRow(db, period);
  if (row) return row;
  const now = nowIso();
  db.prepare("INSERT INTO board_counts (period, status, created_at, updated_at) VALUES (?, 'open', ?, ?)").run(period, now, now);
  return countRow(db, period);
}

function touch(db, id) {
  db.prepare("UPDATE board_counts SET updated_at = ? WHERE id = ?").run(nowIso(), id);
}

// 'open' or 'counted'; a month an older version marked 'valued' is counted.
function statusOf(row) {
  return !row || row.status === "open" ? "open" : "counted";
}

function countedOf(row) {
  return row && row.counted_at ? { at: row.counted_at, by: person(row.counted_by, row.counted_by_name) } : null;
}

// The month's lines in list order: its own lines, plus (while open) the active boards it has no
// line for. [{boardId, supplier, thickness, name, finish, qty, sort}]
function monthLines(db, row) {
  const own = row
    ? db
        .prepare(
          `SELECT l.*, b.sort, b.kind
             FROM board_count_lines l JOIN boards b ON b.id = l.board_id
            WHERE l.board_count_id = ?`
        )
        .all(row.id)
    : [];
  const out = own.map((r) => ({
    boardId: r.board_id,
    kind: r.kind || "board",
    supplier: r.supplier,
    thickness: r.thickness,
    name: r.name,
    finish: r.finish,
    qty: r.qty,
    sort: r.sort,
  }));
  if (statusOf(row) === "open") {
    const has = new Set(out.map((l) => l.boardId));
    for (const b of db.prepare("SELECT * FROM boards WHERE active = 1").all()) {
      if (has.has(b.id)) continue;
      out.push({
        boardId: b.id,
        kind: b.kind || "board",
        supplier: b.supplier,
        thickness: b.thickness,
        name: b.name,
        finish: b.finish,
        qty: null,
        sort: b.sort,
      });
    }
  }
  return out.sort((a, b) => a.sort - b.sort || a.boardId - b.boardId);
}

// [{period, status, counted}], newest first: the months with a record.
function counts(db) {
  return db
    .prepare(`${COUNT_SQL} ORDER BY c.period DESC`)
    .all()
    .map((row) => ({ period: row.period, status: statusOf(row), counted: countedOf(row) }));
}

function count(db, period, today = sydneyToday()) {
  periodOk(period, today);
  const row = countRow(db, period);
  return {
    period,
    status: statusOf(row),
    counted: countedOf(row),
    lines: monthLines(db, row).map((l) => ({
      boardId: l.boardId,
      kind: l.kind,
      supplier: l.supplier,
      thickness: l.thickness,
      name: l.name,
      finish: l.finish,
      qty: l.qty,
    })),
  };
}

// {lines: [{boardId, qty}]}: qty 0-9999 in half sheets; null removes the line. Open only.
function saveLines(db, req, period, lines, today = sydneyToday()) {
  periodOk(period, today);
  if (!Array.isArray(lines)) throw bad("lines must be a list");
  const seen = new Set();
  const list = lines.map((l, i) => {
    if (!l || typeof l !== "object" || Array.isArray(l)) throw bad(`lines[${i}] must be an object`);
    const boardId = idField(`lines[${i}].boardId`, l.boardId);
    if (seen.has(boardId)) throw bad(`Board ${boardId} is listed twice`);
    seen.add(boardId);
    if (!("qty" in l)) throw bad(`lines[${i}].qty is required (a number or null)`);
    const q = l.qty;
    if (q !== null && (typeof q !== "number" || !Number.isFinite(q) || q < 0 || q > QTY_MAX || !Number.isInteger(q * 2))) {
      throw bad(`qty must be from 0 to ${QTY_MAX} in whole or half sheets, or empty`);
    }
    return { boardId, qty: q };
  });
  db.transaction(() => {
    const existing = countRow(db, period);
    if (existing && statusOf(existing) !== "open") throw conflict("The count is finished");
    const row = ensureCount(db, period);
    const before = {};
    const after = {};
    const lineOf = db.prepare("SELECT * FROM board_count_lines WHERE board_count_id = ? AND board_id = ?");
    for (const { boardId, qty } of list) {
      const line = lineOf.get(row.id, boardId);
      const b = boardRow(db, boardId);
      if (b && b.kind === "edge" && qty !== null && !Number.isInteger(qty)) throw bad(`${b.name} is edge tape, counted in whole rolls`);
      if (!line) {
        if (!b) throw bad(`There is no board ${boardId}`);
        if (!b.active) throw bad(`${b.name} is no longer on the board list`);
        if (qty === null) continue;
        db.prepare(
          `INSERT INTO board_count_lines (board_count_id, board_id, supplier, thickness, name, finish, qty, qty_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(row.id, boardId, b.supplier, b.thickness, b.name, b.finish, qty, nowIso());
      } else if (qty === null) {
        db.prepare("DELETE FROM board_count_lines WHERE board_count_id = ? AND board_id = ?").run(row.id, boardId);
      } else if (line.qty !== qty) {
        db.prepare("UPDATE board_count_lines SET qty = ?, qty_at = ? WHERE board_count_id = ? AND board_id = ?").run(qty, nowIso(), row.id, boardId);
      } else {
        // Counted again and still the same: anything cut before now is already in it.
        db.prepare("UPDATE board_count_lines SET qty_at = ? WHERE board_count_id = ? AND board_id = ?").run(nowIso(), row.id, boardId);
        continue;
      }
      before[boardId] = line ? line.qty : null;
      after[boardId] = qty;
    }
    if (!Object.keys(after).length) return;
    touch(db, row.id);
    audit.log(req, { action: "board_count.lines", entityType: "board_count", entityId: period, before, after });
  })();
  return count(db, period, today);
}

function counted(db, req, period, today = sydneyToday()) {
  periodOk(period, today);
  let cutSince = 0; // boards some of which were cut after they were counted
  const onHandSkipped = db.transaction(() => {
    const row = ensureCount(db, period);
    if (statusOf(row) !== "open") throw conflict("The count is already finished");
    const now = nowIso();
    db.prepare("UPDATE board_counts SET status = 'counted', counted_at = ?, counted_by = ?, updated_at = ? WHERE id = ?").run(
      now,
      userId(req),
      now,
      row.id
    );
    audit.log(req, { action: "board_count.counted", entityType: "board_count", entityId: period, after: { status: "counted" } });
    if (laterCounted(db, period)) return true;
    // 0.2.6: the count resets on hand to what was counted (m27-contracts.md section 5).
    // What was cut after a board was counted comes off its number (Todd 2026-12-31).
    const lines = db.prepare("SELECT board_id, qty, qty_at FROM board_count_lines WHERE board_count_id = ?").all(row.id);
    const cutAfter = db.prepare("SELECT COALESCE(SUM(qty), 0) AS n FROM stock_reservations WHERE board_id = ? AND status = 'cut' AND cut_at > ?");
    const before = {};
    const after = {};
    for (const l of lines) {
      const b = boardRow(db, l.board_id);
      const gone = l.qty_at ? Number(cutAfter.get(l.board_id, l.qty_at).n) : 0;
      if (gone) cutSince += 1;
      const left = Math.max(l.qty - gone, 0);
      if (!b || b.on_hand === left) continue;
      db.prepare("UPDATE boards SET on_hand = ?, on_hand_at = ? WHERE id = ?").run(left, now, l.board_id);
      before[l.board_id] = b.on_hand;
      after[l.board_id] = left;
    }
    if (Object.keys(after).length) {
      audit.log(req, { action: "board.on_hand", entityType: "board_count", entityId: period, before, after: { ...after, via: "count" } });
    }
    return false;
  })();
  return { ...count(db, period, today), onHandSkipped, cutSince };
}

// A later month already counted: its on hand is the newer one, so an older count finished now must not replace it.
function laterCounted(db, period) {
  return !!db.prepare("SELECT 1 AS x FROM board_counts WHERE period > ? AND status <> 'open' LIMIT 1").get(period);
}

// counted -> open (Ordering). A month an older version marked 'valued' reopens the same way; its
// valued_at/valued_by are cleared (the table's CHECK ties them to that status) and its other stored
// figures are left as they are.
function reopenCount(db, req, period) {
  const today = sydneyToday();
  periodOk(period, today);
  db.transaction(() => {
    const row = countRow(db, period);
    if (statusOf(row) === "open") throw conflict("The count isn't finished");
    db.prepare(
      `UPDATE board_counts SET status = 'open', counted_at = NULL, counted_by = NULL,
              valued_at = NULL, valued_by = NULL, updated_at = ? WHERE id = ?`
    ).run(nowIso(), row.id);
    audit.log(req, {
      action: "board_count.reopen_count",
      entityType: "board_count",
      entityId: period,
      // What was really there, including the valued_at/valued_by of a legacy 'valued' month that
      // this wipes.
      before: {
        status: row.status,
        counted_at: row.counted_at,
        counted_by: row.counted_by,
        valued_at: row.valued_at,
        valued_by: row.valued_by,
      },
    });
  })();
  return count(db, period, today);
}

module.exports = { list, create, update, reorder, counts, count, saveLines, counted, reopenCount, boardRow, reservedOf, toBoard };
