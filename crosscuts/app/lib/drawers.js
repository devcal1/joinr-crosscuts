// Drawers (docs/plans/m11-contracts.md sections 4 and 6.1): a job's drawer lines and their grids, the
// drawer orders already placed, the drawer name list and the two supplier settings. Read only since
// 0.2.43, when drawers became ordinary material lines, except receiving the stock row of a placed
// drawer order. The functions that made, filled, changed and placed grids were removed in 0.2.55;
// the tables and their data stay.
//
// Every function takes db first and nothing here requires ../db. Sizes come from ../public/drawers.
// The write runs in one db.transaction with its audit row. The routes declare only the coarse access
// value; the write checks its own access here too.
//
// The Joinr payload is read straight from joinr_intake (the latest record tied to the job, as
// intake.forJob picks it), because intake's normalised quote leaves the drawer lines out.
const crypto = require("crypto");
const audit = require("./audit");
const invoices = require("./invoices");
const notify = require("./notify");
const orders = require("./orders");
const settings = require("./settings");
const Drawers = require("../public/drawers");
const { bad, notFound, conflict, forbidden, can } = require("./httperror");
const { sydneyToday } = require("./time");

const NAME_MAX = 200;
const DELIVERY_NOTE_MAX = 500;
const PLACED_LIMIT = 50;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const SUPPLIER_KEY = { edge: "drawers.supplier.edge", dtc: "drawers.supplier.dtc" };

// A job the Drawer order page counts (as intake's Link: not archived, not lost).
const LIVE_JOB = "j.archived = 0 AND j.stage NOT IN ('lost','archived')";

function userId(req) {
  return req && req.user && req.user.id != null ? req.user.id : null;
}

function person(id, name) {
  return id == null ? null : { id, name: name || null };
}

// "2026-10-03" -> "3 Oct 2026".
function dayLabel(s) {
  const [y, m, d] = String(s).split("-").map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

function need(req, key) {
  if (!can(req, key)) throw forbidden();
}

function parseJson(s) {
  try {
    return JSON.parse(s);
  } catch (_) {
    return null;
  }
}

// --- sizes and counts --------------------------------------------------------------------------

function brandOr400(id) {
  const b = typeof id === "string" ? Drawers.brand(id) : null;
  if (!b) throw bad(`brand must be one of ${Drawers.BRANDS.map((x) => x.id).join(", ")}`);
  return b;
}

function countsOf(db, orderId, brandId) {
  const rows = db.prepare("SELECT height, length, qty FROM order_drawer_counts WHERE order_id = ?").all(orderId);
  return Drawers.sorted(brandId, rows.map((r) => ({ height: r.height, length: r.length, qty: r.qty })));
}

function stockDraft(db, brandId) {
  const rows = db.prepare("SELECT height, length, qty FROM drawer_stock_draft WHERE brand = ?").all(brandId);
  return Drawers.sorted(brandId, rows.map((r) => ({ height: r.height, length: r.length, qty: r.qty })));
}

// --- the drawer name list ----------------------------------------------------------------------

// lower(trim(name)), single spaces (the drawer_names.name_key rule).
function nameKey(name) {
  return String(name).trim().replace(/\s+/g, " ").toLowerCase();
}

// name_key -> {brand, height, length} | "ignored". A mapping whose size is no longer in
// public/drawers.js counts as not mapped.
function nameMap(db) {
  const map = new Map();
  for (const r of db.prepare("SELECT name_key, brand, height, length, ignored FROM drawer_names").all()) {
    if (r.ignored) map.set(r.name_key, "ignored");
    else if (Drawers.validSize(r.brand, r.height, r.length)) {
      map.set(r.name_key, { brand: r.brand, height: r.height, length: r.length });
    }
  }
  return map;
}

// --- the Joinr lines ---------------------------------------------------------------------------

// A payload's drawers, defensively: null when not reported, else [{section, name, qty}] (the
// shape lib/joinr-sync.js validateItem stores; anything else in an older payload is dropped).
function normaliseJoinr(list) {
  if (!Array.isArray(list)) return null;
  const out = [];
  for (const d of list) {
    if (!d || typeof d !== "object") continue;
    if (d.section !== "drawers" && d.section !== "innerDrawers") continue;
    if (typeof d.name !== "string" || !d.name.trim()) continue;
    if (!Number.isInteger(d.qty) || d.qty <= 0) continue;
    out.push({ section: d.section, name: d.name.trim().slice(0, NAME_MAX), qty: d.qty });
  }
  return out;
}

// The latest intake payload tied to the job (intake.forJob's record): its drawers, or null.
function payloadFor(db, jobId) {
  const row = db.prepare("SELECT payload, quote_number FROM joinr_intake WHERE job_id = ? ORDER BY id DESC LIMIT 1").get(jobId);
  if (!row) return { found: false, drawers: null, quoteNumber: null };
  const p = parseJson(row.payload);
  return {
    found: true,
    drawers: normaliseJoinr(p && typeof p === "object" ? p.drawers : null),
    quoteNumber: typeof row.quote_number === "string" && row.quote_number.trim() ? row.quote_number.trim().slice(0, 100) : null,
  };
}

// Each entry with its current mapping, and the per-brand sums of the mapped ones.
function mapEntries(db, entries) {
  const map = nameMap(db);
  const mapped = entries.map((e) => ({ ...e, map: map.get(nameKey(e.name)) || null }));
  const byBrand = {};
  for (const e of mapped) {
    if (!e.map || e.map === "ignored") continue;
    const b = (byBrand[e.map.brand] = byBrand[e.map.brand] || {});
    const k = `${e.map.height}x${e.map.length}`;
    b[k] = b[k] || { height: e.map.height, length: e.map.length, qty: 0 };
    b[k].qty += e.qty;
  }
  for (const id of Object.keys(byBrand)) {
    // A sum over the cap is held at the cap (the grid's limit); Projects checks it anyway.
    byBrand[id] = Drawers.sorted(id, Object.values(byBrand[id]).map((c) => ({ ...c, qty: Math.min(c.qty, Drawers.QTY_MAX) })));
  }
  return { mapped, byBrand };
}

// --- reading lines -----------------------------------------------------------------------------

function drawerRow(db, orderId) {
  const row = db
    .prepare(
      `SELECT o.id, o.job_id, o.status, od.brand, od.source, od.joinr_lines, od.checked_at, od.checked_by, od.drawer_order_id
       FROM orders o JOIN order_drawers od ON od.order_id = o.id WHERE o.id = ?`
    )
    .get(orderId);
  if (!row) throw notFound();
  return row;
}

// The order object (orders.present, with kind and drawers) plus counts and joinrLines.
function presentLine(db, orderId) {
  const row = drawerRow(db, orderId);
  const order = orders.listForJob(db, row.job_id, { includeCancelled: true }).find((o) => o.id === orderId);
  return { ...order, counts: countsOf(db, orderId, row.brand), joinrLines: parseJson(row.joinr_lines) };
}

function requireJob(db, jobId) {
  const job = db.prepare("SELECT id, name FROM jobs WHERE id = ?").get(jobId);
  if (!job) throw notFound();
  return job;
}

// Any live (not cancelled) drawer line of the brand on the job, ordered or received too
// (contracts section 15.18).
function liveLineOf(db, jobId, brandId) {
  return db
    .prepare(
      `SELECT o.id FROM orders o JOIN order_drawers od ON od.order_id = o.id
       WHERE o.job_id = ? AND od.brand = ? AND o.status <> 'cancelled' AND o.deleted_at IS NULL LIMIT 1`
    )
    .get(jobId, brandId);
}

// --- a job's drawer lines (section 6.1) --------------------------------------------------------

// True when a line filled from Joinr no longer matches what Joinr now sends: a stored entry gone,
// a new one, or one with another quantity. It compares Joinr's own lines (section, name, qty) and
// ignores the mapping, so remapping a name on our side is never a change (review A-m5).
function lineChanged(stored, current) {
  const sum = (list) => {
    const m = new Map();
    for (const e of list || []) {
      const k = `${e.section}\u0000${nameKey(e.name)}`;
      m.set(k, (m.get(k) || 0) + e.qty);
    }
    return m;
  };
  const had = sum(stored);
  const now = sum(current);
  if (had.size !== now.size) return true;
  for (const [k, q] of had) if (now.get(k) !== q) return true;
  return false;
}

// The brands a Fill from Joinr would create a line for: the payload's mapped counts, minus the
// brands the job already has a live drawer line for (section 15.18).
function fillable(db, jobId) {
  const p = payloadFor(db, jobId);
  if (!p.drawers) return { payload: p, brands: [] };
  const { byBrand } = mapEntries(db, p.drawers);
  const brands = Drawers.BRANDS.filter((b) => byBrand[b.id] && byBrand[b.id].length && !liveLineOf(db, jobId, b.id));
  return { payload: p, brands };
}

// GET /api/job-records/:id/drawers: {lines, joinr}.
function forJob(db, user, jobId) {
  requireJob(db, jobId);
  const ids = db
    .prepare(
      `SELECT o.id FROM orders o JOIN order_drawers od ON od.order_id = o.id
       WHERE o.job_id = ? AND o.status <> 'cancelled' AND o.deleted_at IS NULL ORDER BY o.id`
    )
    .all(jobId)
    .map((r) => r.id);
  const lines = ids.map((id) => presentLine(db, id));
  const p = payloadFor(db, jobId);
  let joinr = null;
  if (p.found) {
    if (!p.drawers) joinr = { drawers: null, unmapped: [], changedSinceFill: false };
    else {
      const { mapped } = mapEntries(db, p.drawers);
      const changedSinceFill = lines.some(
        (l) => l.drawers.source === "joinr" && lineChanged(l.joinrLines, mapped)
      );
      joinr = { drawers: mapped, unmapped: mapped.filter((e) => e.map === null), changedSinceFill };
    }
  }
  // canFill: Fill from Joinr (POST .../drawers/fill) would create at least one line, and the user may.
  const canFill = can({ user }, "orders.edit") && fillable(db, jobId).brands.length > 0;
  return { lines, joinr, canFill };
}

// --- the Drawer order page ---------------------------------------------------------------------

// The brand's to_order drawer lines on live jobs, by job name (case-blind), then order id.
function openLines(db, brandId) {
  return db
    .prepare(
      `SELECT o.id, o.job_id, o.notes, o.expected_date, j.name AS job_name, od.source,
         od.checked_at, od.checked_by, u.display_name AS checked_by_name
       FROM orders o
       JOIN order_drawers od ON od.order_id = o.id
       JOIN jobs j ON j.id = o.job_id
       LEFT JOIN users u ON u.id = od.checked_by
       WHERE o.status = 'to_order' AND o.deleted_at IS NULL AND od.brand = ? AND ${LIVE_JOB}
       ORDER BY j.name COLLATE NOCASE, o.id`
    )
    .all(brandId)
    .map((r) => {
      const counts = countsOf(db, r.id, brandId);
      return {
        orderId: r.id,
        jobId: r.job_id,
        jobName: r.job_name,
        notes: r.notes,
        expectedDate: r.expected_date || null,
        source: r.source,
        checked: r.checked_at == null ? null : { at: r.checked_at, by: person(r.checked_by, r.checked_by_name) },
        counts,
        total: Drawers.total(counts),
      };
    });
}

// A hash of what the sheet shows (line ids, counts, notes, check state, the stock row), so placing
// can tell that something changed while the page was open (contracts section 15.23).
function sheetKeyOf(brandId, rows, waiting, stock) {
  const line = (l) => [l.orderId, l.counts, l.notes || "", l.checked ? 1 : 0];
  return crypto
    .createHash("sha1")
    .update(JSON.stringify([brandId, rows.map(line), waiting.map(line), stock]))
    .digest("hex")
    .slice(0, 16);
}

// GET /api/drawers?brand=: {brand, supplier, sheetKey, rows, waiting, stock, totals, total}.
function board(db, brand) {
  const b = brandOr400(brand);
  const lines = openLines(db, b.id);
  const rows = lines.filter((l) => l.checked);
  const stock = stockDraft(db, b.id);
  const totals = Drawers.sum(b.id, [...rows.map((r) => r.counts), stock]);
  const waiting = lines.filter((l) => !l.checked);
  return {
    brand: b.id,
    supplier: settings.get(db, SUPPLIER_KEY[b.id]),
    sheetKey: sheetKeyOf(b.id, rows, waiting, stock),
    rows,
    waiting: waiting,
    stock,
    totals,
    total: Drawers.total(totals),
  };
}

function dateOrNull(label, v) {
  if (v === undefined || v === null || v === "") return null;
  if (!invoices.validDate(v)) throw bad(`${label} must be a valid YYYY-MM-DD date`);
  return v;
}

// A placed drawer order. With grid: the frozen sheet (section 4.3).
function presentPlaced(db, row, withGrid) {
  const grid = parseJson(row.grid_json) || { rows: [], stock: [], totals: [], total: 0 };
  const linked = db
    .prepare(
      `SELECT o.status FROM order_drawers od JOIN orders o ON o.id = od.order_id WHERE od.drawer_order_id = ?`
    )
    .all(row.id);
  const stock = grid.stock || [];
  const out = {
    id: row.id,
    brand: row.brand,
    supplier: row.supplier,
    orderedDate: row.ordered_date,
    expectedDate: row.expected_date || null,
    createdAt: row.created_at,
    createdBy: person(row.created_by, row.created_by_name),
    jobs: (grid.rows || []).map((r) => ({ orderId: r.orderId, jobId: r.jobId, jobName: r.jobName })),
    total: Number(grid.total) || 0,
    stockTotal: Drawers.total(stock),
    stockReceived: row.stock_received_date
      ? { date: row.stock_received_date, by: person(row.stock_received_by, row.stock_received_by_name) }
      : null,
    stockDeliveryNote: row.stock_delivery_note || "",
    linesOrdered: linked.filter((l) => l.status === "ordered").length,
    linesReceived: linked.filter((l) => l.status === "received").length,
    undoable: !row.stock_received_date && !linked.some((l) => l.status === "received"),
  };
  if (withGrid) out.grid = grid;
  return out;
}

const SELECT_PLACED = `SELECT d.*, uc.display_name AS created_by_name, ur.display_name AS stock_received_by_name
  FROM drawer_orders d
  LEFT JOIN users uc ON uc.id = d.created_by
  LEFT JOIN users ur ON ur.id = d.stock_received_by`;

function placedRow(db, id) {
  const row = db.prepare(`${SELECT_PLACED} WHERE d.id = ?`).get(id);
  if (!row) throw notFound();
  return row;
}

// GET /api/drawers/placed?brand=: newest first, 50. An empty brand lists both.
function placedList(db, brand) {
  const where = brand ? "WHERE d.brand = ?" : "";
  const args = brand ? [brandOr400(brand).id] : [];
  return db
    .prepare(`${SELECT_PLACED} ${where} ORDER BY d.ordered_date DESC, d.id DESC LIMIT ${PLACED_LIMIT}`)
    .all(...args)
    .map((r) => presentPlaced(db, r, false));
}

function placedGet(db, id) {
  return presentPlaced(db, placedRow(db, id), true);
}

// POST /api/drawers/placed/:id/stock-received: {receivedDate?, deliveryNote?} or {undo: true}.
function stockReceived(db, req, id, body) {
  need(req, "orders.receive");
  let note;
  if (body.deliveryNote !== undefined && body.deliveryNote !== null) {
    if (typeof body.deliveryNote !== "string") throw bad("The delivery note must be text");
    note = body.deliveryNote.trim();
    if (note.length > DELIVERY_NOTE_MAX) throw bad(`The delivery note must be ${DELIVERY_NOTE_MAX} characters or fewer`);
  }
  const today = sydneyToday();
  const receivedIn = dateOrNull("receivedDate", body.receivedDate);
  db.transaction(() => {
    const row = placedRow(db, id);
    const grid = parseJson(row.grid_json) || {};
    if (!(grid.stock || []).length) throw conflict("This drawer order has no stock row");
    const before = {
      stock_received_date: row.stock_received_date,
      stock_received_by: row.stock_received_by,
      stock_delivery_note: row.stock_delivery_note,
    };
    let after;
    if (body.undo === true) {
      if (!row.stock_received_date) throw conflict("The stock row hasn't been received");
      // As an order line moving back to Ordered, the delivery note stays.
      after = { stock_received_date: null, stock_received_by: null, stock_delivery_note: row.stock_delivery_note };
    } else {
      if (row.stock_received_date) {
        throw conflict(`It was already marked received on ${dayLabel(row.stock_received_date)}`);
      }
      const date = receivedIn || today;
      if (date > today) throw bad("The received date can't be in the future");
      if (date < row.ordered_date) {
        throw bad(`The received date can't be before it was ordered (${dayLabel(row.ordered_date)})`);
      }
      after = {
        stock_received_date: date,
        stock_received_by: userId(req),
        stock_delivery_note: note !== undefined ? note : row.stock_delivery_note,
      };
    }
    db.prepare(
      "UPDATE drawer_orders SET stock_received_date = ?, stock_received_by = ?, stock_delivery_note = ? WHERE id = ?"
    ).run(after.stock_received_date, after.stock_received_by, after.stock_delivery_note, id);
    audit.log(req, { action: "drawer_order.stock_received", entityType: "drawer_order", entityId: id, before, after });
    // A new non-empty delivery note tells Ordering, as an order line's does (section 15.20).
    if (after.stock_delivery_note && after.stock_delivery_note !== (row.stock_delivery_note || "")) {
      const brandRow = Drawers.brand(row.brand);
      notify.toKey(
        db,
        "orders.mark_ordered",
        {
          kind: "drawers.delivery_note",
          title: `Delivery note: Drawer stock (${brandRow ? brandRow.label : String(row.brand).toUpperCase()})`,
          body: `${row.supplier}: ${orders.cutNote(after.stock_delivery_note)}`,
          link: null, // 0.2.32: the Drawer order page was removed
          entityType: "drawer_order",
          entityId: id,
        },
        { exceptUserId: userId(req) }
      );
    }
  })();
  return placedGet(db, id);
}

// --- the drawer name list (section 6.1) --------------------------------------------------------

function presentName(r) {
  return {
    id: r.id,
    name: r.name,
    brand: r.brand,
    height: r.height,
    length: r.length,
    ignored: !!r.ignored,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    updatedBy: person(r.updated_by, r.updated_by_name),
  };
}

const SELECT_NAME = `SELECT n.*, u.display_name AS updated_by_name FROM drawer_names n
  LEFT JOIN users u ON u.id = n.updated_by`;

function names(db) {
  return db.prepare(`${SELECT_NAME} ORDER BY n.name COLLATE NOCASE, n.id`).all().map(presentName);
}

// Distinct unmapped names from the intake payloads of accepted or linked records whose job is
// live and has no ordered (or received) drawer line yet: one entry per name, with the first job
// it was seen on, the total quantity and every job ({jobId, jobName, qty}).
function unmapped(db) {
  const map = nameMap(db);
  const rows = db
    .prepare(
      `SELECT i.payload, j.id AS job_id, j.name AS job_name
       FROM joinr_intake i JOIN jobs j ON j.id = i.job_id
       WHERE i.state IN ('accepted','linked') AND ${LIVE_JOB}
         AND NOT EXISTS (SELECT 1 FROM orders o JOIN order_drawers od ON od.order_id = o.id
                         WHERE o.job_id = j.id AND o.status IN ('ordered','received'))
       ORDER BY j.name COLLATE NOCASE, j.id`
    )
    .all();
  const byKey = new Map();
  for (const r of rows) {
    const p = parseJson(r.payload);
    const entries = normaliseJoinr(p && typeof p === "object" ? p.drawers : null) || [];
    for (const e of entries) {
      const key = nameKey(e.name);
      if (map.has(key)) continue;
      let u = byKey.get(key);
      if (!u) {
        u = { name: e.name, section: e.section, qty: 0, jobId: r.job_id, jobName: r.job_name, jobs: [] };
        byKey.set(key, u);
      }
      u.qty += e.qty;
      const j = u.jobs.find((x) => x.jobId === r.job_id);
      if (j) j.qty += e.qty;
      else u.jobs.push({ jobId: r.job_id, jobName: r.job_name, qty: e.qty });
    }
  }
  return [...byKey.values()].sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
}

// --- settings ----------------------------------------------------------------------------------

function getSettings(db) {
  return { supplierEdge: settings.get(db, SUPPLIER_KEY.edge), supplierDtc: settings.get(db, SUPPLIER_KEY.dtc) };
}

// For the dashboard (section 11.8): drawer lines to order (checked) and waiting for a check, both
// brands, on live jobs.
function summary(db) {
  const r = db
    .prepare(
      `SELECT COALESCE(SUM(od.checked_at IS NOT NULL), 0) AS to_order, COALESCE(SUM(od.checked_at IS NULL), 0) AS waiting
       FROM orders o
       JOIN order_drawers od ON od.order_id = o.id
       JOIN jobs j ON j.id = o.job_id
       WHERE o.status = 'to_order' AND o.deleted_at IS NULL AND ${LIVE_JOB}`
    )
    .get();
  return { toOrder: Number(r.to_order), waiting: Number(r.waiting) };
}

module.exports = {
  forJob,
  board,
  placedList,
  placedGet,
  stockReceived,
  names,
  unmapped,
  getSettings,
  summary,
};
