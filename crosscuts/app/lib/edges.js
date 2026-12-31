// The edge stocktake (0.2.32, Todd 2026-12-04): a copy of the edge stocktake (lib/edges.js) with
// its own separate data (tables edges, edge_counts, edge_count_lines; migration 072). The edge
// list and prices (Ordering; the workshop manager may edit the list, prices stay stock.order's,
// checked in routes/edges.js) and each month's count (the Workshop Manager), in whole rolls.
// A month is created on its first write and goes open -> counted; while open it lists every
// active edge plus any it already has a line for, once counted only its own lines. Counting sets
// each edge's on hand. Unlike edges, edges have no job reservations (reserved is always 0).
// Every function takes db first; every write runs in one db.transaction with its audit row.
const { bad, notFound, conflict } = require("./httperror");
const { sydneyToday, nowIso } = require("./time");
const audit = require("./audit");
const Periods = require("../public/periods");

const SUPPLIER_MAX = 100;
const NAME_MAX = 200;
const FINISH_MAX = 100;
const THICKNESS_MAX = 1000; // mm
const PRICE_MAX = 100000000; // $1,000,000 a roll
const QTY_MAX = 9999;
const WIDTH_MAX = 1000; // mm
const COLOUR_MAX = 100;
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

// ---------------------------------------------------------- the edge list ---

// Edges have no job reservations (edges do, via stock_reservations).
function reservedOf() {
  return 0;
}

function toEdge(r, withPrices, db) {
  const onHand = r.on_hand == null ? null : r.on_hand;
  const reserved = db ? reservedOf(db, r.id) : 0;
  const out = {
    id: r.id,
    kind: "edge",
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

function edgeRow(db, id) {
  return db.prepare("SELECT * FROM edges WHERE id = ?").get(id);
}

// all: inactive edges too; the route allows it only to stock.order holders (section 15 nit).
function list(db, { all = false, withPrices = false } = {}) {
  const sql = all
    ? "SELECT * FROM edges ORDER BY sort, id"
    : "SELECT * FROM edges WHERE active = 1 ORDER BY sort, id";
  return db.prepare(sql).all().map((r) => toEdge(r, withPrices, db));
}

// The fields of a create (every required one) or a patch (only those sent).
function edgeFields(body, { create }) {
  const b = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  const out = {};
  const has = (k) => b[k] !== undefined;
  if (create || has("name")) out.name = textField("name", b.name, NAME_MAX, { required: true });
  if (create || has("supplier")) out.supplier = textField("supplier", b.supplier, SUPPLIER_MAX);
  if (create || has("finish")) out.finish = textField("finish", b.finish, FINISH_MAX);
  if (create || has("colour")) out.colour = textField("colour", b.colour, COLOUR_MAX);
  if (create || has("width")) {
    const v = b.width === undefined ? null : b.width;
    if (v !== null && (!Number.isInteger(v) || v < 1 || v > WIDTH_MAX)) throw bad(`width must be a whole number of mm from 1 to ${WIDTH_MAX}, or empty`);
    out.width = v;
  }
  if (has("onHand")) {
    const v = b.onHand;
    if (v !== null && (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > QTY_MAX || !Number.isInteger(v))) {
      throw bad(`onHand must be a whole number of rolls from 0 to ${QTY_MAX}, or empty`);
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
  const f = edgeFields(body, { create: true });
  const id = db.transaction(() => {
    const now = nowIso();
    const max = db.prepare("SELECT MAX(sort) AS m FROM edges").get().m;
    const sort = max == null ? 1 : max + 1;
    const info = db
      .prepare(
        `INSERT INTO edges (supplier, thickness, name, finish, price_cents, sort, active, created_at, updated_at, updated_by,
                             width, colour, on_hand, on_hand_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(f.supplier, f.thickness, f.name, f.finish, f.price_cents, sort, f.active, now, now, userId(req),
        f.width, f.colour, f.on_hand === undefined ? null : f.on_hand, f.on_hand == null ? null : now);
    const newId = Number(info.lastInsertRowid);
    audit.log(req, { action: "edge.create", entityType: "edge", entityId: newId, after: { ...f, sort } });
    return newId;
  })();
  return toEdge(edgeRow(db, id), true, db);
}

function update(db, req, id, body) {
  const f = edgeFields(body, { create: false });
  db.transaction(() => {
    const row = edgeRow(db, id);
    if (!row) throw notFound();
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
      `UPDATE edges SET ${cols.map((c) => `${c} = ?`).join(", ")}, updated_at = ?, updated_by = ? WHERE id = ?`
    ).run(...cols.map((c) => after[c]), nowIso(), userId(req), id);
    if ("on_hand" in after) db.prepare("UPDATE edges SET on_hand_at = ? WHERE id = ?").run(nowIso(), id);
    audit.log(req, { action: "edge.update", entityType: "edge", entityId: id, before, after });
  })();
  return toEdge(edgeRow(db, id), true, db);
}

// ids: some or all of the edges, in their new order; they take the places they held between
// them (as lib/stock.js reorderItems). Returns the whole list, inactive edges included.
function reorder(db, req, ids) {
  if (!Array.isArray(ids) || !ids.length || ids.length > REORDER_MAX) throw bad("ids must be a list of edge ids");
  const seen = new Set();
  for (const [i, v] of ids.entries()) {
    idField(`ids[${i}]`, v);
    if (seen.has(v)) throw bad(`Board ${v} is listed twice`);
    seen.add(v);
  }
  db.transaction(() => {
    const rows = ids.map((id) => {
      const r = edgeRow(db, id);
      if (!r) throw bad(`There is no edge ${id}`);
      return r;
    });
    const slots = rows.map((r) => r.sort).sort((a, b) => a - b);
    const before = [...rows].sort((a, b) => a.sort - b.sort || a.id - b.id).map((r) => r.id);
    if (before.every((id, i) => id === ids[i])) return;
    const set = db.prepare("UPDATE edges SET sort = ?, updated_at = ?, updated_by = ? WHERE id = ?");
    const now = nowIso();
    ids.forEach((id, i) => set.run(slots[i], now, userId(req), id));
    audit.log(req, { action: "edge.reorder", entityType: "edge", before: { ids: before }, after: { ids } });
  })();
  return list(db, { all: true, withPrices: true });
}

// -------------------------------------------------------------- the months ---

const COUNT_SQL = `
  SELECT c.*, uc.display_name AS counted_by_name
    FROM edge_counts c
    LEFT JOIN users uc ON uc.id = c.counted_by`;

function countRow(db, period) {
  return db.prepare(`${COUNT_SQL} WHERE c.period = ?`).get(period) || null;
}

function ensureCount(db, period) {
  const row = countRow(db, period);
  if (row) return row;
  const now = nowIso();
  db.prepare("INSERT INTO edge_counts (period, status, created_at, updated_at) VALUES (?, 'open', ?, ?)").run(period, now, now);
  return countRow(db, period);
}

function touch(db, id) {
  db.prepare("UPDATE edge_counts SET updated_at = ? WHERE id = ?").run(nowIso(), id);
}

// 'open' or 'counted'.
function statusOf(row) {
  return !row || row.status === "open" ? "open" : "counted";
}

function countedOf(row) {
  return row && row.counted_at ? { at: row.counted_at, by: person(row.counted_by, row.counted_by_name) } : null;
}

// The month's lines in list order: its own lines, plus (while open) the active edges it has no
// line for. [{edgeId, supplier, thickness, name, finish, qty, sort}]
function monthLines(db, row) {
  const own = row
    ? db
        .prepare(
          `SELECT l.*, b.sort, b.width
             FROM edge_count_lines l JOIN edges b ON b.id = l.edge_id
            WHERE l.edge_count_id = ?`
        )
        .all(row.id)
    : [];
  const out = own.map((r) => ({
    edgeId: r.edge_id,
    kind: "edge",
    supplier: r.supplier,
    thickness: r.thickness,
    width: r.width == null ? null : r.width, // 0.2.61: from the list, shown beside the thickness
    name: r.name,
    finish: r.finish,
    qty: r.qty,
    sort: r.sort,
  }));
  if (statusOf(row) === "open") {
    const has = new Set(out.map((l) => l.edgeId));
    for (const b of db.prepare("SELECT * FROM edges WHERE active = 1").all()) {
      if (has.has(b.id)) continue;
      out.push({
        edgeId: b.id,
        kind: "edge",
        supplier: b.supplier,
        thickness: b.thickness,
        width: b.width == null ? null : b.width,
        name: b.name,
        finish: b.finish,
        qty: null,
        sort: b.sort,
      });
    }
  }
  return out.sort((a, b) => a.sort - b.sort || a.edgeId - b.edgeId);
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
      edgeId: l.edgeId,
      kind: l.kind,
      supplier: l.supplier,
      thickness: l.thickness,
      width: l.width,
      name: l.name,
      finish: l.finish,
      qty: l.qty,
    })),
  };
}

// {lines: [{edgeId, qty}]}: qty 0-9999 whole rolls; null removes the line. Open only.
function saveLines(db, req, period, lines, today = sydneyToday()) {
  periodOk(period, today);
  if (!Array.isArray(lines)) throw bad("lines must be a list");
  const seen = new Set();
  const list = lines.map((l, i) => {
    if (!l || typeof l !== "object" || Array.isArray(l)) throw bad(`lines[${i}] must be an object`);
    const edgeId = idField(`lines[${i}].edgeId`, l.edgeId);
    if (seen.has(edgeId)) throw bad(`Board ${edgeId} is listed twice`);
    seen.add(edgeId);
    if (!("qty" in l)) throw bad(`lines[${i}].qty is required (a number or null)`);
    const q = l.qty;
    if (q !== null && (typeof q !== "number" || !Number.isFinite(q) || q < 0 || q > QTY_MAX || !Number.isInteger(q))) {
      throw bad(`qty must be a whole number of rolls from 0 to ${QTY_MAX}, or empty`);
    }
    return { edgeId, qty: q };
  });
  db.transaction(() => {
    const existing = countRow(db, period);
    if (existing && statusOf(existing) !== "open") throw conflict("The count is finished");
    const row = ensureCount(db, period);
    const before = {};
    const after = {};
    const lineOf = db.prepare("SELECT * FROM edge_count_lines WHERE edge_count_id = ? AND edge_id = ?");
    for (const { edgeId, qty } of list) {
      const line = lineOf.get(row.id, edgeId);
      const b = edgeRow(db, edgeId);
      if (!line) {
        if (!b) throw bad(`There is no edge ${edgeId}`);
        if (!b.active) throw bad(`${b.name} is no longer on the edge list`);
        if (qty === null) continue;
        db.prepare(
          `INSERT INTO edge_count_lines (edge_count_id, edge_id, supplier, thickness, name, finish, qty)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(row.id, edgeId, b.supplier, b.thickness, b.name, b.finish, qty);
      } else if (qty === null) {
        db.prepare("DELETE FROM edge_count_lines WHERE edge_count_id = ? AND edge_id = ?").run(row.id, edgeId);
      } else if (line.qty !== qty) {
        db.prepare("UPDATE edge_count_lines SET qty = ? WHERE edge_count_id = ? AND edge_id = ?").run(qty, row.id, edgeId);
      } else {
        continue;
      }
      before[edgeId] = line ? line.qty : null;
      after[edgeId] = qty;
    }
    if (!Object.keys(after).length) return;
    touch(db, row.id);
    audit.log(req, { action: "edge_count.lines", entityType: "edge_count", entityId: period, before, after });
  })();
  return count(db, period, today);
}

function counted(db, req, period, today = sydneyToday()) {
  periodOk(period, today);
  const onHandSkipped = db.transaction(() => {
    const row = ensureCount(db, period);
    if (statusOf(row) !== "open") throw conflict("The count is already finished");
    const now = nowIso();
    db.prepare("UPDATE edge_counts SET status = 'counted', counted_at = ?, counted_by = ?, updated_at = ? WHERE id = ?").run(
      now,
      userId(req),
      now,
      row.id
    );
    audit.log(req, { action: "edge_count.counted", entityType: "edge_count", entityId: period, after: { status: "counted" } });
    if (laterCounted(db, period)) return true;
    // 0.2.6: the count resets on hand to what was counted (m27-contracts.md section 5).
    const lines = db.prepare("SELECT edge_id, qty FROM edge_count_lines WHERE edge_count_id = ?").all(row.id);
    const before = {};
    const after = {};
    for (const l of lines) {
      const b = edgeRow(db, l.edge_id);
      if (!b || b.on_hand === l.qty) continue;
      db.prepare("UPDATE edges SET on_hand = ?, on_hand_at = ? WHERE id = ?").run(l.qty, now, l.edge_id);
      before[l.edge_id] = b.on_hand;
      after[l.edge_id] = l.qty;
    }
    if (Object.keys(after).length) {
      audit.log(req, { action: "edge.on_hand", entityType: "edge_count", entityId: period, before, after: { ...after, via: "count" } });
    }
    return false;
  })();
  return { ...count(db, period, today), onHandSkipped };
}

// A later month already counted: its on hand is the newer one, so an older count finished now must not replace it.
function laterCounted(db, period) {
  return !!db.prepare("SELECT 1 AS x FROM edge_counts WHERE period > ? AND status <> 'open' LIMIT 1").get(period);
}

// counted -> open (Ordering).
function reopenCount(db, req, period) {
  const today = sydneyToday();
  periodOk(period, today);
  db.transaction(() => {
    const row = countRow(db, period);
    if (statusOf(row) === "open") throw conflict("The count isn't finished");
    db.prepare(
      `UPDATE edge_counts SET status = 'open', counted_at = NULL, counted_by = NULL,
              updated_at = ? WHERE id = ?`
    ).run(nowIso(), row.id);
    audit.log(req, {
      action: "edge_count.reopen_count",
      entityType: "edge_count",
      entityId: period,
      before: {
        status: row.status,
        counted_at: row.counted_at,
        counted_by: row.counted_by,
      },
    });
  })();
  return count(db, period, today);
}

module.exports = { list, create, update, reorder, counts, count, saveLines, counted, reopenCount, edgeRow, reservedOf, toEdge };
