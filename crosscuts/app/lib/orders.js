// Supplier order lines per job, and the job's materials dates. See
// docs/plans/m3-contracts.md section 2, as changed by docs/plans/m10-contracts.md section 4
// (receiving deliveries: orders.receive, who received and last changed a line, the delivery note,
// the Deliveries list). markMaterialsOrdered is the scaffold's (the Materials ordered button calls
// it) and keeps its signature and return values. M11 (docs/plans/m11-contracts.md section 5): lines
// that are a job's drawers or a paint order's job line carry kind/drawers/paintOrderId, and plain
// calls (no opts.via) are refused the changes that belong to the paint order pages. (The Drawer order page is gone.)
const audit = require("./audit");
const invoices = require("./invoices");
const notify = require("./notify");
const links = require("./orderlinks");
const purchaseorders = require("./purchaseorders");
const joinrguard = require("./joinrguard");
const materials = require("./materials");
const { bad, notFound, conflict, forbidden, can } = require("./httperror");
const { sydneyToday, addDays, nowIso } = require("./time");

const STATUSES = ["to_order", "ordered", "received", "cancelled"];

// Set jobs.materials_ordered_date (the "done once" flag) and make the progress
// invoice due. Returns true if it was set now, false if it was already set.
// No job -> 404; invalid date -> 400. Moved from routes/jobs.js (M2).
// invoices.onMaterialsOrdered never throws: its failure is logged and the date
// is still saved (contracts section 11.7).
function markMaterialsOrdered(db, jobId, req, date = sydneyToday()) {
  if (!db.prepare("SELECT id FROM jobs WHERE id = ?").get(jobId)) throw notFound();
  if (!invoices.validDate(date)) throw bad("date must be a valid YYYY-MM-DD date");
  return db.transaction(() => {
    const job = db.prepare("SELECT materials_ordered_date FROM jobs WHERE id = ?").get(jobId);
    if (job.materials_ordered_date) return false;
    db.prepare("UPDATE jobs SET materials_ordered_date = ?, updated_at = ? WHERE id = ?").run(
      date,
      new Date().toISOString(),
      jobId
    );
    audit.log(req, {
      action: "job.update",
      entityType: "job",
      entityId: jobId,
      before: { materials_ordered_date: null },
      after: { materials_ordered_date: date },
    });
    invoices.onMaterialsOrdered(db, jobId, date, req);
    return true;
  })();
}

// --- Wave 1 B ---------------------------------------------------------------

const SUPPLIER_MAX = 200;
const DESCRIPTION_MAX = 500;
const NOTES_MAX = 2000;
const DELIVERY_NOTE_MAX = 500; // m10-contracts.md section 4.2
const NOTE_BODY_CUT = 200; // the delivery-note notification's body (section 4.3)

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// The names of who created, received and last changed a line (M10 section 4.1).
const LINE_COLUMNS = `o.*, u.display_name AS created_by_name,
  ur.display_name AS received_by_name, uu.display_name AS updated_by_name, ud.display_name AS deleted_by_name,
  ${links.COLUMNS_SQL},
  ${purchaseorders.currentPoSql()},
  (SELECT COALESCE(SUM(sr.qty), 0) FROM stock_reservations sr WHERE sr.order_id = o.id AND sr.status IN ('reserved', 'confirmed', 'cut')) AS reserved_qty,
  (SELECT COALESCE(MAX(sr.covers), 0) FROM stock_reservations sr WHERE sr.order_id = o.id AND sr.status IN ('reserved', 'confirmed', 'cut')) AS reserved_covers,
  ${materials.CHANGE_SQL}`;
const LINE_USERS = `LEFT JOIN users u ON u.id = o.created_by
  LEFT JOIN users ur ON ur.id = o.received_by
  LEFT JOIN users uu ON uu.id = o.updated_by
  LEFT JOIN users ud ON ud.id = o.deleted_by
  ${links.JOIN_SQL}`;
const SELECT_LINE = `SELECT ${LINE_COLUMNS} FROM orders o ${LINE_USERS}`;

// "2026-10-03" -> "3 Oct 2026".
function dayLabel(s) {
  const [y, m, d] = String(s).split("-").map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

function userId(req) {
  return req && req.user && req.user.id != null ? req.user.id : null;
}

function loadLine(db, orderId) {
  return db.prepare(`${SELECT_LINE} WHERE o.id = ?`).get(orderId);
}

function person(id, name) {
  return id == null ? null : { id, name: name || null };
}

// The order object. `today` is the Sydney date used for `overdue`.
function present(row, today = sydneyToday()) {
  return {
    id: row.id,
    jobId: row.job_id,
    supplier: row.supplier,
    description: row.description,
    quantity: row.quantity == null ? null : Number(row.quantity),
    status: row.status,
    orderedDate: row.ordered_date || null,
    expectedDate: row.expected_date || null,
    receivedDate: row.received_date || null,
    notes: row.notes,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    createdBy: row.created_by == null ? null : row.created_by,
    createdByName: row.created_by_name || null,
    receivedBy: person(row.received_by, row.received_by_name),
    updatedBy: person(row.updated_by, row.updated_by_name),
    // 0.2.23: a soft-deleted line (docs/plans/purchase-orders-plan.md): when and by whom, else null.
    deletedAt: row.deleted_at || null,
    deletedBy: person(row.deleted_by, row.deleted_by_name),
    deliveryNote: row.delivery_note || "",
    deliveryNoteAt: row.delivery_note_at || null,
    overdue:
      (row.status === "to_order" || row.status === "ordered") &&
      !!row.expected_date &&
      row.expected_date < today,
    // 0.2.6 (m27-contracts.md section 5, Todd 2026-10-27): stock reserved for the line. reservedFromStock:
    // wholly covered, so not to order; else reservedQty is reserved and the rest is still to order.
    reservedQty: Number(row.reserved_qty) || 0,
    reservedFromStock: Number(row.reserved_covers) === 1,
    // {ordered, now}: its line on the job was changed after it was ordered (Todd 2026-12-31), else null.
    jobChange: materials.changeForOrder(row),
    // 0.2.23: the saved supplier order the line is on now (the latest, while ordered or received), else null.
    poId: row.po_id == null ? null : row.po_id,
    poNumber: row.po_seq == null ? null : purchaseorders.poNumberOf(row.po_seq),
    // M11 section 4.2: {kind, drawers, paintOrderId}.
    ...links.presentLink(row),
  };
}

function jobState(db, jobId) {
  const j = db
    .prepare("SELECT id, materials_ordered_date, materials_in_date FROM jobs WHERE id = ?")
    .get(jobId);
  if (!j) throw notFound();
  return {
    id: j.id,
    materialsOrderedDate: j.materials_ordered_date || null,
    materialsInDate: j.materials_in_date || null,
  };
}

function requireJob(db, jobId) {
  const job = db.prepare("SELECT id, name FROM jobs WHERE id = ?").get(jobId);
  if (!job) throw notFound();
  return job;
}

function listForJob(db, jobId, { includeCancelled = false } = {}) {
  requireJob(db, jobId);
  const today = sydneyToday();
  return db
    .prepare(
      `${SELECT_LINE} WHERE o.job_id = ? AND o.deleted_at IS NULL ${includeCancelled ? "" : "AND o.status <> 'cancelled'"} ORDER BY o.id`
    )
    .all(jobId)
    .map((r) => present(r, today));
}

// status "deleted" (0.2.23) is for users.admin only: the soft-deleted lines of every job, newest deleted first.
function list(db, { status, supplier, jobId } = {}, req) {
  const st = status === undefined || status === null || status === "" ? "open" : status;
  if (st !== "open" && st !== "all" && st !== "deleted" && !STATUSES.includes(st)) {
    throw bad(`status must be one of open, all, deleted, ${STATUSES.join(", ")}`);
  }
  if (st === "deleted" && !can(req, "users.admin")) throw forbidden();
  const where = [st === "deleted" ? "o.deleted_at IS NOT NULL" : "o.deleted_at IS NULL"];
  const params = [];
  if (st === "deleted") {
    // every status filter is moot: only to_order lines can be deleted
  } else if (st === "open") where.push("o.status IN ('to_order','ordered')");
  else if (st !== "all") {
    where.push("o.status = ?");
    params.push(st);
  }
  const sup = supplier === undefined || supplier === null ? "" : String(supplier).trim().toLowerCase();
  if (jobId !== undefined && jobId !== null && jobId !== "") {
    const id = Number(jobId);
    if (!Number.isInteger(id) || id <= 0) throw bad("jobId must be a positive integer");
    where.push("o.job_id = ?");
    params.push(id);
  } else if (st !== "deleted") {
    where.push("j.archived = 0");
  }
  const rows = listRows(
    db,
    where.join(" AND "),
    params,
    st === "deleted" ? "o.deleted_at DESC, o.id DESC" : "(o.expected_date IS NULL), o.expected_date, j.name COLLATE NOCASE, o.id",
    sydneyToday()
  );
  // Compared here, as the pages group suppliers: SQLite's lower() leaves accented capitals (HÄFELE) alone.
  return sup ? rows.filter((l) => String(l.supplier || "").trim().toLowerCase() === sup) : rows;
}

// list() rows: the order object plus jobName, jobStage, jobNumber and clientName.
function listRows(db, where, params, orderBy, today) {
  return db
    .prepare(
      `SELECT ${LINE_COLUMNS}, j.name AS job_name, j.stage AS job_stage,
              j.job_number AS job_number, j.client_name AS client_name
       FROM orders o
       JOIN jobs j ON j.id = o.job_id
       ${LINE_USERS}
       WHERE ${where}
       ORDER BY ${orderBy}`
    )
    .all(...params)
    .map((r) => ({
      ...present(r, today),
      jobName: r.job_name,
      jobStage: r.job_stage,
      jobNumber: r.job_number || null,
      clientName: r.client_name || null,
    }));
}

// Up to 50 distinct supplier names (by lower(trim())), the most recent
// spelling, most-used first. `q` is a case-insensitive prefix.
function suppliers(db, q) {
  const prefix = typeof q === "string" ? q.trim().toLowerCase() : "";
  const byKey = new Map();
  for (const { id, supplier } of db.prepare("SELECT id, supplier FROM orders WHERE deleted_at IS NULL ORDER BY id").all()) {
    const name = String(supplier).trim();
    if (!name) continue;
    const key = name.toLowerCase();
    const e = byKey.get(key) || { count: 0, lastId: 0, name };
    e.count += 1;
    e.lastId = id;
    e.name = name; // later rows win: the most recent spelling
    byKey.set(key, e);
  }
  const names = [...byKey.entries()]
    .filter(([key]) => !prefix || key.startsWith(prefix))
    .sort((a, b) => b[1].count - a[1].count || b[1].lastId - a[1].lastId)
    .map(([, e]) => e.name);
  // 0.2.22: then the Supplier accounts names (not archived) not already listed, A-Z.
  const seen = new Set(byKey.keys());
  const accounts = [];
  for (const { name } of db.prepare("SELECT name FROM suppliers WHERE archived_from IS NULL").all()) {
    const t = String(name).trim();
    const key = t.toLowerCase();
    if (!t || seen.has(key) || (prefix && !key.startsWith(prefix))) continue;
    seen.add(key);
    accounts.push(t);
  }
  accounts.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()) || a.localeCompare(b));
  return [...names, ...accounts].slice(0, 50);
}

// --- validation -------------------------------------------------------------

function textField(label, v, max, { required = false } = {}) {
  if (v === undefined || v === null) {
    if (required) throw bad(`${label} is required`);
    return "";
  }
  if (typeof v !== "string") throw bad(`${label} must be a string`);
  const t = v.trim();
  if (required && !t) throw bad(`${label} is required`);
  if (t.length > max) throw bad(`${label} must be ${max} characters or fewer`);
  return t;
}

// 0.2.22: the quantity (docs/plans/jobcards-plan.md). A number, or a string like "2.4"; above 0, at
// most 99999, at most 2 decimals. null, "" or undefined -> null (no quantity). Anything else -> 400.
const QUANTITY_MSG = "Quantity must be a number above 0 and up to 99999, with at most 2 decimals";
function quantityField(v) {
  if (v === undefined || v === null || v === "") return null;
  let n;
  if (typeof v === "number") {
    if (!Number.isFinite(v) || Math.abs(Math.round(v * 100) - v * 100) > 1e-7) throw bad(QUANTITY_MSG);
    n = v;
  } else if (typeof v === "string") {
    const t = v.trim();
    if (t === "") return null;
    if (!/^\d+(\.\d{1,2})?$/.test(t)) throw bad(QUANTITY_MSG);
    n = Number(t);
  } else {
    throw bad(QUANTITY_MSG);
  }
  if (!(n > 0) || n > 99999) throw bad(QUANTITY_MSG);
  return Math.round(n * 100) / 100;
}

// null / "" -> null; a valid date -> itself; anything else -> 400.
function dateOrNull(label, v) {
  if (v === undefined || v === null || v === "") return null;
  if (!invoices.validDate(v)) throw bad(`${label} must be a valid YYYY-MM-DD date`);
  return v;
}

// The delivery note (M10 section 4.2): a string, trimmed, at most 500; "" (or null) clears it.
function deliveryNoteField(v) {
  if (v === null) return "";
  if (typeof v !== "string") throw bad("The delivery note must be text");
  const t = v.trim();
  if (t.length > DELIVERY_NOTE_MAX) throw bad(`The delivery note must be ${DELIVERY_NOTE_MAX} characters or fewer`);
  return t;
}

// The note cut for a notification body: at most NOTE_BODY_CUT characters, "…" when cut.
function cutNote(t) {
  return t.length > NOTE_BODY_CUT ? `${t.slice(0, NOTE_BODY_CUT - 1)}…` : t;
}

// --- the all-ordered and all-in rules ---------------------------------------

// 0.2.6 (docs/plans/m27-contracts.md section 5): a to_order line wholly reserved from stock (a live
// or cut reservation with covers = 1) counts as ordered, and once that reservation is confirmed (or
// cut) as received.
const COVERED_SQL = `EXISTS (SELECT 1 FROM stock_reservations r WHERE r.order_id = orders.id AND r.covers = 1
  AND r.status IN ('reserved', 'confirmed', 'cut'))`;
const COVERED_IN_SQL = `EXISTS (SELECT 1 FROM stock_reservations r WHERE r.order_id = orders.id AND r.covers = 1
  AND r.status IN ('confirmed', 'cut'))`;

// At least one non-cancelled line, and none still to order.
function allOrdered(db, jobId) {
  const c = db
    .prepare(
      `SELECT COUNT(*) AS live, SUM(CASE WHEN status = 'to_order' AND NOT ${COVERED_SQL} THEN 1 ELSE 0 END) AS open
       FROM orders WHERE job_id = ? AND status <> 'cancelled' AND deleted_at IS NULL`
    )
    .get(jobId);
  return c.live > 0 && !(c.open > 0);
}

// After a reservation changes (lib/reservations.js): the all-ordered rule (as a mark-ordered) and
// the materials-in rule.
function afterReservation(db, req, jobId) {
  if (allOrdered(db, jobId)) {
    if (markMaterialsOrdered(db, jobId, req)) require("./handoffs").onAllOrdered(db, req, jobId);
  }
  refreshMaterialsIn(db, jobId, req);
}

// Sets or clears jobs.materials_in_date. Returns 'set', 'cleared' or null.
function refreshMaterialsIn(db, jobId, req) {
  return db.transaction(() => {
    const job = db.prepare("SELECT id, name, materials_in_date FROM jobs WHERE id = ?").get(jobId);
    if (!job) throw notFound();
    const live = db
      .prepare(`SELECT status, received_date, ${COVERED_IN_SQL} AS covered FROM orders WHERE job_id = ? AND status <> 'cancelled' AND deleted_at IS NULL`)
      .all(jobId);
    const allIn = live.length > 0 && live.every((l) => l.status === "received" || (l.status === "to_order" && Number(l.covered) === 1));
    if (allIn && !job.materials_in_date) {
      const latest = live.map((l) => l.received_date).filter(Boolean).sort().pop() || sydneyToday();
      db.prepare("UPDATE jobs SET materials_in_date = ?, updated_at = ? WHERE id = ?").run(latest, nowIso(), jobId);
      audit.log(req, {
        action: "job.update",
        entityType: "job",
        entityId: jobId,
        before: { materials_in_date: null },
        after: { materials_in_date: latest },
      });
      // One materials.in notification per job: toggling lines off and on again
      // re-sets the date but does not tell anyone a second time. M10 (Decision 4): it goes to
      // Scheduling and Ordering, each user once (admin holds both keys), except the actor.
      const already = db
        .prepare("SELECT 1 AS x FROM notifications WHERE kind = ? AND entity_type = ? AND entity_id = ? LIMIT 1")
        .get("materials.in", "job", String(jobId));
      if (!already) {
        notify.toUsers(
          db,
          [...notify.usersWithKey(db, "scheduling.view"), ...notify.usersWithKey(db, "orders.mark_ordered")],
          {
            kind: "materials.in",
            title: `Materials in: ${job.name}`,
            link: `/job.html?id=${jobId}#orders`,
            entityType: "job",
            entityId: jobId,
          },
          { exceptUserId: userId(req) }
        );
      }
      return "set";
    }
    if (!allIn && job.materials_in_date) {
      db.prepare("UPDATE jobs SET materials_in_date = NULL, updated_at = ? WHERE id = ?").run(nowIso(), jobId);
      audit.log(req, {
        action: "job.update",
        entityType: "job",
        entityId: jobId,
        before: { materials_in_date: job.materials_in_date },
        after: { materials_in_date: null },
      });
      return "cleared";
    }
    return null;
  })();
}

// --- writes -----------------------------------------------------------------

// opts is accepted for symmetry with updateLine/cancelLine (M11 section 5.2); a plain call and a
// call from lib/paint.js behave the same (it writes its link row afterwards).
// opts.blankSupplier (the job's Materials list, docs/plans/materials-contracts.md): the supplier may
// be left blank, to be chosen later; the routes never pass it.
function createLine(db, jobId, { supplier, description, quantity, expectedDate, notes } = {}, req, opts = {}) {
  requireJob(db, jobId);
  const sup = textField("supplier", supplier, SUPPLIER_MAX, { required: !opts.blankSupplier });
  const desc = textField("description", description, DESCRIPTION_MAX);
  const note = textField("notes", notes, NOTES_MAX);
  const qty = quantityField(quantity);
  const expected = dateOrNull("expectedDate", expectedDate);
  return db.transaction(() => {
    const id = insertLine(db, jobId, { sup, desc, qty, expected, note }, req);
    refreshMaterialsIn(db, jobId, req);
    return { order: present(loadLine(db, id)), job: jobState(db, jobId) };
  })();
}

// The insert and its order.create audit row, for createLine and createLines. The values are already
// validated; the caller owns the transaction and refreshMaterialsIn.
function insertLine(db, jobId, { sup, desc, qty, expected, note }, req) {
  const now = nowIso();
  const info = db
    .prepare(
      `INSERT INTO orders (job_id, supplier, description, quantity, status, expected_date, notes, created_at, updated_at, created_by, updated_by)
       VALUES (?, ?, ?, ?, 'to_order', ?, ?, ?, ?, ?, ?)`
    )
    .run(jobId, sup, desc, qty, expected, note, now, now, userId(req), userId(req));
  const id = Number(info.lastInsertRowid);
  audit.log(req, {
    action: "order.create",
    entityType: "order",
    entityId: id,
    after: {
      job_id: jobId,
      supplier: sup,
      description: desc,
      quantity: qty,
      status: "to_order",
      expected_date: expected,
      notes: note,
    },
  });
  return id;
}

// opts.via: "paint" | undefined (M11 section 5.2). Only lib/paint.js passes it; the routes never do.
// (lib/drawers.js passed "drawers" until the Drawer order page was retired.)
function updateLine(db, orderId, patch, req, opts = {}) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw bad("JSON body required");
  const has = (k) => Object.prototype.hasOwnProperty.call(patch, k) && patch[k] !== undefined;
  const line = db.prepare("SELECT * FROM orders WHERE id = ?").get(orderId);
  if (!line) throw notFound();
  if (line.deleted_at) throw conflict("This item was deleted");

  // Validate the shape of everything sent (400).
  if (has("status")) {
    if (patch.status === "cancelled") throw bad("Use cancel");
    if (!STATUSES.includes(patch.status)) throw bad(`status must be one of ${STATUSES.join(", ")}`);
  }
  const text = {};
  if (has("supplier")) text.supplier = textField("supplier", patch.supplier, SUPPLIER_MAX, { required: true });
  if (has("description")) text.description = textField("description", patch.description, DESCRIPTION_MAX);
  if (has("quantity")) text.quantity = quantityField(patch.quantity);
  if (has("notes")) text.notes = textField("notes", patch.notes, NOTES_MAX);
  if (has("expectedDate")) text.expected_date = dateOrNull("expectedDate", patch.expectedDate);
  const orderedDateIn = has("orderedDate") ? dateOrNull("orderedDate", patch.orderedDate) : undefined;
  const receivedDateIn = has("receivedDate") ? dateOrNull("receivedDate", patch.receivedDate) : undefined;
  const todayStr = sydneyToday();
  if (orderedDateIn && orderedDateIn > todayStr) throw bad("The ordered date can't be in the future");
  if (receivedDateIn && receivedDateIn > todayStr) throw bad("The received date can't be in the future");

  const noteIn = has("deliveryNote") ? deliveryNoteField(patch.deliveryNote) : undefined;

  if (line.status === "cancelled") throw conflict("Cancelled lines can't be changed");

  // M11 section 5.2: a plain call can't change what the Drawer order or a paint order owns.
  const link = links.linkOf(db, orderId);
  if (link && !opts.via) {
    if (link.kind === "paint") throw conflict(`This line is part of paint order ${link.paintOrderId}; change it there`);
    // 0.2.43 (Todd 2026-12-09): an old drawer grid line is a plain line now (the Drawer order page and the
    // grid editing are retired), so nothing more is refused for it here.
  }

  // The permission checks live here, so no caller can bypass them (plan Q1). The whole PATCH is
  // checked (every key it needs, every rule) before anything is written (M10 section 4.2).
  const changes = {}; // column -> new value
  for (const [col, v] of Object.entries(text)) {
    if (v !== line[col]) changes[col] = v;
  }
  // A call from lib/paint.js has had its own access checked (M11 section 5.2).
  if (Object.keys(changes).length && !opts.via && !can(req, "orders.edit")) throw forbidden();

  // Marking a line ordered or received a second time is refused, not turned into a date edit (a
  // second person pressing Received on a line someone already received; M10 · 4.3, review P1).
  // A to_order line sent status to_order stays as it was (nothing about it changes).
  if (has("status") && patch.status === line.status && (line.status === "ordered" || line.status === "received")) {
    const on = line.status === "ordered" ? line.ordered_date : line.received_date;
    throw conflict(`It was already marked ${line.status}${on ? ` on ${dayLabel(on)}` : ""}`);
  }
  const statusChange = has("status") && patch.status !== line.status ? patch.status : null;
  let transition = null;
  if (statusChange) {
    const key = `${line.status}>${statusChange}`;
    if (key === "to_order>received") throw conflict("Mark it ordered first");
    const needs = {
      "to_order>ordered": "orders.mark_ordered",
      "ordered>received": "orders.receive",
      "ordered>to_order": "orders.mark_ordered",
      "received>ordered": "orders.receive",
    }[key];
    if (!needs) throw conflict(`A line can't go from ${line.status} to ${statusChange}`);
    if (!can(req, needs)) throw forbidden();
    transition = key;
    // A line made from the job's Materials list may have no supplier yet; it can't be ordered until it has one.
    if (key === "to_order>ordered" && !String("supplier" in changes ? changes.supplier : line.supplier).trim()) {
      throw conflict("Choose a supplier first");
    }
    // As markOrderedMany: a line wholly covered by stock is not ordered from a supplier as well.
    if (key === "to_order>ordered" && db.prepare(`SELECT 1 FROM orders WHERE id = ? AND ${COVERED_SQL}`).get(orderId)) {
      throw conflict("This line is wholly reserved from stock");
    }
    // 0.2.42 (joinr-revision-guard-plan section 4): not while the job is out of step with Joinr.
    if (key === "to_order>ordered") joinrguard.assertJob(db, line.job_id);
    if (key === "to_order>ordered") changes.ordered_date = orderedDateIn || todayStr;
    else if (key === "ordered>received") {
      changes.received_date = receivedDateIn || todayStr;
      changes.received_by = userId(req);
    } else if (key === "ordered>to_order") {
      // Back to To order: the ordered date goes, and so does any delivery note (M10 · 4.3, B2).
      changes.ordered_date = null;
      if (line.delivery_note || line.delivery_note_at) {
        changes.delivery_note = "";
        changes.delivery_note_at = null;
      }
    } else {
      // received>ordered: the delivery note stays.
      changes.received_date = null;
      changes.received_by = null;
    }
    changes.status = statusChange;
  } else {
    // A date edit without a status change.
    if (orderedDateIn !== undefined) {
      if (orderedDateIn === null) throw bad("orderedDate must be a valid YYYY-MM-DD date");
      if (line.status !== "ordered" && line.status !== "received") throw conflict("The line hasn't been ordered yet");
      if (!can(req, "orders.mark_ordered")) throw forbidden();
      if (orderedDateIn !== line.ordered_date) changes.ordered_date = orderedDateIn;
    }
    if (receivedDateIn !== undefined) {
      if (receivedDateIn === null) throw bad("receivedDate must be a valid YYYY-MM-DD date");
      if (line.status !== "received") throw conflict("The line hasn't been received yet");
      if (!can(req, "orders.receive")) throw forbidden();
      if (receivedDateIn !== line.received_date) changes.received_date = receivedDateIn;
    }
  }

  // The two dates stay in order (as M9's paid date and issue date). Each rule applies only when its
  // date changes in this PATCH, so an unchanged date sent along with something else isn't refused.
  // A received date being set (by the move to received, or alone) can't be before the line was
  // ordered; an ordered date moved on a received line can't be after it was received (M10 · 4.3).
  const orderedFinal = "ordered_date" in changes ? changes.ordered_date : line.ordered_date;
  const receivedFinal = "received_date" in changes ? changes.received_date : line.received_date;
  if (orderedFinal && receivedFinal && receivedFinal < orderedFinal) {
    if (changes.received_date) {
      throw bad(`The received date can't be before it was ordered (${dayLabel(orderedFinal)})`);
    }
    if (changes.ordered_date) {
      throw bad(`The ordered date can't be after it was received (${dayLabel(receivedFinal)})`);
    }
  }

  // The delivery note: orders.receive to change it. A non-empty note only on a line that is (after
  // this PATCH) ordered or received; "" clears it on any line that isn't cancelled (M10 · 4.3, B2).
  // Moving a line back to To order clears it already (above), so a "" sent with that move is moot.
  const noteBefore = line.delivery_note || "";
  const noteChanged = noteIn !== undefined && noteIn !== noteBefore && transition !== "ordered>to_order";
  if (noteChanged && !can(req, "orders.receive")) throw forbidden();
  if (noteIn) {
    const statusAfter = changes.status || line.status;
    if (statusAfter !== "ordered" && statusAfter !== "received") {
      throw conflict("Only an ordered or received line takes a delivery note");
    }
  }
  const ts = nowIso();
  if (noteChanged) {
    changes.delivery_note = noteIn;
    changes.delivery_note_at = ts;
  }

  return db.transaction(() => {
    const cols = Object.keys(changes);
    if (cols.length) {
      db.prepare(
        `UPDATE orders SET ${cols.map((c) => `${c} = ?`).join(", ")}, updated_at = ?, updated_by = ? WHERE id = ?`
      ).run(...cols.map((c) => changes[c]), ts, userId(req), orderId);
      // 0.2.23: the link to a saved supplier order ends when the line goes back to To order, and a line ordered
      // by any path but a supplier order (markOrderedMany sets the link after this) has none. Received keeps it.
      if (transition === "ordered>to_order" || transition === "to_order>ordered") {
        db.prepare("UPDATE orders SET supplier_order_id = NULL WHERE id = ?").run(orderId);
      }
      // order.update: text and date fields and the delivery note; a status change's own dates and
      // received_by go in order.status.
      const plain = cols.filter(
        (c) =>
          c !== "status" &&
          c !== "received_by" &&
          c !== "delivery_note_at" &&
          !(transition && (c === "ordered_date" || c === "received_date")) &&
          !(transition === "ordered>to_order" && c === "delivery_note")
      );
      if (plain.length) {
        const before = {};
        const after = {};
        for (const c of plain) {
          before[c] = line[c];
          after[c] = changes[c];
        }
        audit.log(req, { action: "order.update", entityType: "order", entityId: orderId, before, after });
      }
      if (transition) {
        const was = (c) => (c in changes ? changes[c] : line[c]);
        const before = {
          status: line.status,
          ordered_date: line.ordered_date,
          received_date: line.received_date,
          received_by: line.received_by,
        };
        const after = {
          status: changes.status,
          ordered_date: was("ordered_date"),
          received_date: was("received_date"),
          received_by: was("received_by"),
        };
        // Back to To order with a note: the cleared note is part of the move (B2).
        if (transition === "ordered>to_order" && line.delivery_note) {
          before.delivery_note = line.delivery_note;
          after.delivery_note = changes.delivery_note;
        }
        audit.log(req, { action: "order.status", entityType: "order", entityId: orderId, before, after });
      }
    }
    // M11 section 5.2: a drawer line going back to To order leaves its placed drawer order (whose
    // frozen grid keeps it as history).
    if (transition === "ordered>to_order" && link && link.kind === "drawers") {
      db.prepare("UPDATE order_drawers SET drawer_order_id = NULL WHERE order_id = ?").run(orderId);
    }
    // The all-ordered rule: the last to_order line has just been ordered.
    if (transition === "to_order>ordered" && allOrdered(db, line.job_id)) {
      // M24 (docs/plans/m24-contracts.md section 4): the first time, Ready to cut and the install ask.
      if (markMaterialsOrdered(db, line.job_id, req, changes.ordered_date)) require("./handoffs").onAllOrdered(db, req, line.job_id);
    }
    // A new non-empty delivery note tells Ordering straight away, every time (M10 section 4.3).
    if (noteChanged && noteIn) {
      const job = db.prepare("SELECT name FROM jobs WHERE id = ?").get(line.job_id);
      notify.toKey(
        db,
        "orders.mark_ordered",
        {
          kind: "order.delivery_note",
          title: `Delivery note: ${job ? job.name : ""}`,
          body: `${"supplier" in changes ? changes.supplier : line.supplier}: ${cutNote(noteIn)}`,
          link: `/job.html?id=${line.job_id}#orders`,
          entityType: "order",
          entityId: orderId,
        },
        { exceptUserId: userId(req) }
      );
    }
    if (cols.length) refreshMaterialsIn(db, line.job_id, req);
    return { order: present(loadLine(db, orderId)), job: jobState(db, line.job_id) };
  })();
}

// Note (contracts section 11.8): a cancel by an orders.mark_ordered holder
// fires the all-ordered rule; a cancel by anyone else never does.
// opts.via as updateLine (M11 section 5.2): a paint order cancels its own job lines.
function cancelLine(db, orderId, req, opts = {}) {
  if (!opts.via && !can(req, "orders.edit")) throw forbidden();
  const line = db.prepare("SELECT * FROM orders WHERE id = ?").get(orderId);
  if (!line) throw notFound();
  if (line.deleted_at) throw conflict("This item was deleted");
  if (line.status === "cancelled") throw conflict("Already cancelled");
  const link = links.linkOf(db, orderId);
  if (link && link.kind === "paint" && !opts.via) {
    throw conflict(`This line is part of paint order ${link.paintOrderId}; change it there`);
  }
  if (hasLiveReservation(db, orderId)) throw conflict(RESERVED_MSG);
  return db.transaction(() => {
    db.prepare("UPDATE orders SET status = 'cancelled', supplier_order_id = NULL, updated_at = ?, updated_by = ? WHERE id = ?").run(
      nowIso(),
      userId(req),
      orderId
    );
    audit.log(req, {
      action: "order.cancel",
      entityType: "order",
      entityId: orderId,
      before: { status: line.status },
      after: { status: "cancelled" },
    });
    if (can(req, "orders.mark_ordered") && allOrdered(db, line.job_id)) {
      if (markMaterialsOrdered(db, line.job_id, req)) require("./handoffs").onAllOrdered(db, req, line.job_id);
    }
    refreshMaterialsIn(db, line.job_id, req);
    return { order: present(loadLine(db, orderId)), job: jobState(db, line.job_id) };
  })();
}

// --- delete and restore (0.2.23, docs/plans/purchase-orders-plan.md "Delete lines and cards") ---------

// Why a line can't be deleted (a 409 message), or null. `line` is the raw orders row.
function deleteRefusal(db, line) {
  if (line.deleted_at) return "This item was already deleted";
  if (line.status === "cancelled") return "This item was cancelled, so it can't be deleted";
  if (line.status !== "to_order") return "This item is already ordered or received. Undo ordered first.";
  const link = links.linkOf(db, line.id);
  if (link && link.kind === "paint") return `This line is part of paint order ${link.paintOrderId}; change it there`;
  if (hasLiveReservation(db, line.id)) return RESERVED_MSG;
  return null;
}

// Stock reserved (not yet cut) for a line: deleting or cancelling the line would leave it live, and
// the cut would later take that stock off for a line that no longer exists.
const RESERVED_MSG = "Stock is reserved for this line. Release the reservation first.";
function hasLiveReservation(db, orderId) {
  return !!db.prepare("SELECT 1 FROM stock_reservations WHERE order_id = ? AND status IN ('reserved', 'confirmed')").get(orderId);
}

function softDelete(db, line, req) {
  const ts = nowIso();
  db.prepare("UPDATE orders SET deleted_at = ?, deleted_by = ?, updated_at = ?, updated_by = ? WHERE id = ?").run(
    ts,
    userId(req),
    ts,
    userId(req),
    line.id
  );
  const job = db.prepare("SELECT name, job_number FROM jobs WHERE id = ?").get(line.job_id);
  audit.log(req, {
    action: "order.delete",
    entityType: "order",
    entityId: line.id,
    before: { status: line.status },
    after: {
      deleted: true,
      jobId: line.job_id,
      job: job ? [job.job_number, job.name].filter(Boolean).join(" ") : null,
      supplier: line.supplier,
      description: line.description,
    },
  });
}

// What cancelLine does after a change: the all-ordered rule (for an orders.mark_ordered holder) and materials in.
function afterLineGone(db, jobId, req) {
  if (can(req, "orders.mark_ordered") && allOrdered(db, jobId)) {
    if (markMaterialsOrdered(db, jobId, req)) require("./handoffs").onAllOrdered(db, req, jobId);
  }
  refreshMaterialsIn(db, jobId, req);
}

// Soft-delete one to_order line -> {order, job: jobState}. orders.edit; 404/409 as above.
function deleteLine(db, orderId, req) {
  if (!can(req, "orders.edit")) throw forbidden();
  const line = db.prepare("SELECT * FROM orders WHERE id = ?").get(orderId);
  if (!line) throw notFound();
  const why = deleteRefusal(db, line);
  if (why) throw conflict(why);
  return db.transaction(() => {
    softDelete(db, line, req);
    afterLineGone(db, line.job_id, req);
    return { order: present(loadLine(db, orderId)), job: jobState(db, line.job_id) };
  })();
}

// Soft-delete every to_order line of a job's card in one transaction -> {count, job: jobState}.
// Lines that are cancelled or already deleted are ignored. Without onlyToOrder, a card with any ordered
// or received line is refused (409). 404 no job; 409 nothing to delete.
function deleteCard(db, jobId, { onlyToOrder = false } = {}, req) {
  if (!can(req, "orders.edit")) throw forbidden();
  requireJob(db, jobId);
  return db.transaction(() => {
    const lines = db
      .prepare("SELECT * FROM orders WHERE job_id = ? AND status <> 'cancelled' AND deleted_at IS NULL ORDER BY id")
      .all(jobId);
    const busy = lines.filter((l) => l.status !== "to_order").length;
    if (busy > 0 && !onlyToOrder) {
      throw conflict(`${busy} item${busy === 1 ? "" : "s"} on this card ${busy === 1 ? "is" : "are"} already ordered or received`);
    }
    const mine = lines.filter((l) => l.status === "to_order");
    for (const l of mine) {
      const why = deleteRefusal(db, l);
      if (why) throw conflict(why);
    }
    if (!mine.length) throw conflict("There are no To order items to delete on this card");
    for (const l of mine) softDelete(db, l, req);
    afterLineGone(db, jobId, req);
    return { count: mine.length, job: jobState(db, jobId) };
  })();
}

const SENT_AGAIN_MSG = "This item has been sent to Orders again since it was deleted, so it can't be restored";

// The job material a deleted line was made from, or null (a line typed on Orders). Taking a line off
// the order card, or switching its catalogue item off, clears the material's link, but every send
// records which material made which order line in its audit row (lib/materials.js toOrders,
// lib/projectjobs.js send). Never guessed from the text.
function materialOfDeleted(db, line) {
  const linked = db.prepare("SELECT * FROM job_materials WHERE order_id = ? AND removed_at IS NULL").get(line.id);
  if (linked) return linked;
  const rows = db
    .prepare("SELECT action, after_json FROM audit_log WHERE action IN ('project.send', 'material.to_order') AND (after_json LIKE ? OR after_json LIKE ?) ORDER BY id DESC")
    .all(`%"orderId":${line.id}}%`, `%"orderId":${line.id},%`);
  for (const r of rows) {
    let after = null;
    try {
      after = JSON.parse(r.after_json);
    } catch (_) {
      continue;
    }
    const made = (r.action === "project.send" ? after.created : after.lines) || [];
    const hit = Array.isArray(made) ? made.find((c) => c && c.orderId === line.id) : null;
    if (hit) return db.prepare("SELECT * FROM job_materials WHERE id = ? AND job_id = ? AND removed_at IS NULL").get(hit.id, line.job_id) || null;
  }
  return null;
}

// Bring a deleted line back as to_order -> {order, job: jobState}. users.admin only. Invoices and
// hand-offs the delete may have triggered are not reversed. The material it was made from is linked to it
// again (and no longer left out), so it can't be ordered a second time.
function restoreLine(db, orderId, req) {
  if (!can(req, "users.admin")) throw forbidden();
  const line = db.prepare("SELECT * FROM orders WHERE id = ?").get(orderId);
  if (!line) throw notFound();
  if (!line.deleted_at) throw conflict("This item isn't deleted");
  // Sent to Orders again since (a newer live line for the same item on the job): restoring would
  // make two lines for one item, which could be ordered twice.
  // 0.2.44: a line made before then has its brand, unit and number in the text ("Board, Polytec, White,
  // 12 sheets", no quantity) and the one sent since does not ("Board, White"), so its parts are compared.
  const partsOf = (t) => String(t || "").toLowerCase().split(",").map((p) => p.trim()).filter(Boolean);
  const mine = partsOf(line.description);
  const oldWording = line.quantity == null && mine.length > 1 && /^\d/.test(mine[mine.length - 1]);
  const again = db
    .prepare("SELECT description FROM orders WHERE job_id = ? AND id > ? AND deleted_at IS NULL AND status <> 'cancelled'")
    .all(line.job_id, line.id)
    .some((o) => {
      const theirs = partsOf(o.description);
      if (theirs.join(",") === mine.join(",")) return true;
      return oldWording && theirs[0] === mine[0] && theirs.every((p) => mine.includes(p));
    });
  if (again) throw conflict(SENT_AGAIN_MSG);
  const material = materialOfDeleted(db, line);
  if (
    material && material.order_id != null && material.order_id !== line.id &&
    db.prepare("SELECT 1 FROM orders WHERE id = ? AND deleted_at IS NULL AND status <> 'cancelled'").get(material.order_id)
  ) {
    throw conflict(SENT_AGAIN_MSG);
  }
  return db.transaction(() => {
    db.prepare("UPDATE orders SET deleted_at = NULL, deleted_by = NULL, status = 'to_order', updated_at = ?, updated_by = ? WHERE id = ?").run(
      nowIso(),
      userId(req),
      orderId
    );
    if (material && (material.order_id !== line.id || material.skip_order)) {
      db.prepare("UPDATE job_materials SET order_id = ?, skip_order = 0, skip_reason = NULL, updated_at = ?, updated_by = ? WHERE id = ?").run(
        line.id,
        nowIso(),
        userId(req),
        material.id
      );
    }
    audit.log(req, {
      action: "order.restore",
      entityType: "order",
      entityId: orderId,
      before: { deleted: true },
      after: { deleted: false, materialId: material ? material.id : null, jobId: line.job_id, supplier: line.supplier, description: line.description },
    });
    refreshMaterialsIn(db, line.job_id, req);
    return { order: present(loadLine(db, orderId)), job: jobState(db, line.job_id) };
  })();
}

// M10 (docs/plans/m10-contracts.md section 4.4): every ordered line on a job that isn't archived,
// in five groups by expected date (overdue, today, the next 7 days, later, no date yet); the lines
// received in the last 14 days (today included), newest first; and the overdue and today counts.
// M11 (section 5.2 and 9): paint order job lines are left out (they're received with their paint
// order), and `stock` lists the stock groups, paint orders and drawer stock rows waiting; their
// today and overdue counts are added in.
function deliveries(db, today = sydneyToday()) {
  const weekEnd = addDays(today, 7);
  const groups = [
    { id: "overdue", label: "Overdue", lines: [] },
    { id: "today", label: "Today", lines: [] },
    { id: "week", label: "Next 7 days", lines: [] },
    { id: "later", label: "Later", lines: [] },
    { id: "nodate", label: "No date yet", lines: [] },
  ];
  const byId = Object.fromEntries(groups.map((g) => [g.id, g]));
  const ordered = listRows(
    db,
    "o.status = 'ordered' AND o.deleted_at IS NULL AND j.archived = 0 AND poj.paint_order_id IS NULL",
    [],
    "o.expected_date, j.name COLLATE NOCASE, o.id",
    today
  );
  for (const line of ordered) {
    const d = line.expectedDate;
    const id = !d ? "nodate" : d < today ? "overdue" : d === today ? "today" : d <= weekEnd ? "week" : "later";
    byId[id].lines.push(line);
  }
  const recent = listRows(
    db,
    "o.status = 'received' AND o.deleted_at IS NULL AND o.received_date >= ? AND j.archived = 0 AND poj.paint_order_id IS NULL",
    [addDays(today, -13)],
    "o.received_date DESC, o.id DESC",
    today
  );
  const stock = require("./stockdeliveries").stockDeliveries(db, today);
  // 0.2.61: the supplier's reference of each saved order on the page, by poId (Deliveries groups by order).
  const poIds = [...new Set([...ordered, ...recent, ...stock.items, ...stock.recent].map((l) => l.poId).filter(Boolean))];
  const refs = poIds.length ? db.prepare(`SELECT id, supplier_ref FROM supplier_orders WHERE id IN (${poIds.map(() => "?").join(",")})`).all(...poIds) : [];
  return {
    date: today,
    groups,
    recent,
    stock,
    poRefs: Object.fromEntries(refs.filter((r) => r.supplier_ref).map((r) => [r.id, r.supplier_ref])),
    counts: {
      overdue: byId.overdue.lines.length + stock.counts.overdue,
      today: byId.today.lines.length + stock.counts.today,
    },
  };
}

// --- 0.2.22 job cards and supplier orders (docs/plans/jobcards-plan.md) -----------------------------

const SEP = "\u001f";

// The job cards: {cards: [{jobId, jobNumber, name, client, archived, finished, toOrder, ordered,
// received, suppliers: [name...]}]}. One query over orders joined to jobs. A card shows when the job
// is open and has a to_order or ordered line; finished adds jobs whose lines are all received and
// archived jobs (cancelled lines are ignored throughout, and a job with only cancelled lines never shows).
function cards(db, { finished = false } = {}) {
  const rows = db
    .prepare(
      `SELECT j.id, j.job_number, j.name, j.client_name, j.archived,
              SUM(CASE WHEN o.status = 'to_order' THEN 1 ELSE 0 END) AS to_order,
              SUM(CASE WHEN o.status = 'ordered' THEN 1 ELSE 0 END) AS ordered,
              SUM(CASE WHEN o.status = 'received' THEN 1 ELSE 0 END) AS received,
              SUM(CASE WHEN o.status IN ('to_order','ordered') AND o.expected_date < ? THEN 1 ELSE 0 END) AS late,
              group_concat(CASE WHEN trim(o.supplier) <> '' THEN trim(o.supplier) END, '${SEP}') AS suppliers
       FROM orders o
       JOIN jobs j ON j.id = o.job_id
       WHERE o.status <> 'cancelled' AND o.deleted_at IS NULL
       GROUP BY j.id
       ${finished ? "" : "HAVING j.archived = 0 AND SUM(CASE WHEN o.status IN ('to_order','ordered') THEN 1 ELSE 0 END) > 0"}
       ORDER BY (j.job_number IS NULL), j.job_number COLLATE NOCASE, j.name COLLATE NOCASE, j.id`
    )
    .all(sydneyToday());
  return {
    cards: rows.map((r) => {
      const seen = new Map();
      for (const s of r.suppliers ? String(r.suppliers).split(SEP) : []) {
        const key = s.toLowerCase();
        if (!seen.has(key)) seen.set(key, s);
      }
      const toOrder = Number(r.to_order) || 0;
      const ordered = Number(r.ordered) || 0;
      return {
        jobId: r.id,
        jobNumber: r.job_number || null,
        name: r.name,
        client: r.client_name || null,
        archived: !!r.archived,
        finished: toOrder + ordered === 0,
        toOrder,
        ordered,
        received: Number(r.received) || 0,
        late: r.archived ? 0 : Number(r.late) || 0, // 0.2.61: lines present() calls overdue; live jobs only
        suppliers: [...seen.entries()]
          .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
          .map(([, name]) => name),
      };
    }),
  };
}

// Add 1 to 50 lines to a job, all or nothing -> {orders: [order...], job: jobState}.
// Every row is checked first (400 "Row N: ..."), then 404 (no job) and 409 (archived job).
function createLines(db, jobId, lines, req) {
  if (!Array.isArray(lines) || lines.length < 1) throw bad("Add at least one item");
  if (lines.length > 50) throw bad("Add at most 50 items at a time");
  const clean = lines.map((l, i) => {
    const row = (e) => (e && e.status === 400 ? bad(`Row ${i + 1}: ${e.message}`) : e);
    try {
      if (!l || typeof l !== "object" || Array.isArray(l)) throw bad("must be an object");
      const sup = textField("Supplier", l.supplier, SUPPLIER_MAX, { required: true });
      const desc = textField("Hardware", l.description, DESCRIPTION_MAX, { required: true });
      const note = textField("Notes", l.notes, NOTES_MAX);
      const qty = quantityField(l.quantity);
      if (qty === null) throw bad("Quantity is required");
      return { sup, desc, qty, expected: null, note };
    } catch (e) {
      throw row(e);
    }
  });
  const job = db.prepare("SELECT id, archived FROM jobs WHERE id = ?").get(jobId);
  if (!job) throw notFound();
  if (job.archived) throw conflict("This job is archived; add items to an open job");
  return db.transaction(() => {
    const ids = clean.map((c) => insertLine(db, jobId, c, req));
    refreshMaterialsIn(db, jobId, req);
    return { orders: ids.map((id) => present(loadLine(db, id))), job: jobState(db, jobId) };
  })();
}

// Mark 1 to 200 to_order lines ordered in one transaction, each through updateLine's mark-ordered
// path (so its audit, the progress invoice and the hand-offs fire as for a single Mark ordered)
// -> {count, jobCount, orders: [order...], supplierOrder: {id, poNumber}} (0.2.23: the saved order that
// lib/purchaseorders.js create makes in this same transaction). 409 and nothing changed if any line is no longer to order.
// 0.2.27 (docs/plans/stock-orders-contracts.md): stockLineIds are monthly stock lines (lib/stocklines.js)
// ordered in the same transaction on the same saved order; orderIds may then be empty or missing, but at
// least one of the two is needed and the two together are at most 200. The result adds stockLines and
// stockCount; count stays the number of job items. Stock lines never touch a job's materials or invoices.
function markOrderedMany(db, orderIdsIn, { orderedDate, expectedDate, supplierRef, stockLineIds } = {}, req) {
  if (!can(req, "orders.mark_ordered")) throw forbidden();
  const stockIds = stockLineIds === undefined || stockLineIds === null ? [] : stockLineIds;
  if (!Array.isArray(stockIds)) throw bad("stockLineIds must be a list");
  const orderIds = orderIdsIn === undefined || orderIdsIn === null ? [] : orderIdsIn;
  if (!Array.isArray(orderIds)) throw bad("Tick at least one item");
  if (orderIds.length + stockIds.length < 1) throw bad("Tick at least one item");
  if (orderIds.length + stockIds.length > 200) throw bad("Mark at most 200 items at a time");
  if (!orderIds.every((id) => Number.isInteger(id) && id > 0)) throw bad("orderIds must be positive whole numbers");
  if (new Set(orderIds).size !== orderIds.length) throw bad("orderIds must not repeat");
  if (!stockIds.every((id) => Number.isInteger(id) && id > 0)) throw bad("stockLineIds must be positive whole numbers");
  if (new Set(stockIds).size !== stockIds.length) throw bad("stockLineIds must not repeat");
  const todayStr = sydneyToday();
  const ordered = dateOrNull("orderedDate", orderedDate) || todayStr;
  if (ordered > todayStr) throw bad("The ordered date can't be in the future");
  const expected = dateOrNull("expectedDate", expectedDate);
  if (supplierRef !== undefined && supplierRef !== null && typeof supplierRef !== "string") {
    throw bad("supplierRef must be text");
  }
  const ref = typeof supplierRef === "string" ? supplierRef.trim() : "";
  if (ref.length > 100) throw bad("The supplier reference must be 100 characters or fewer");

  return db.transaction(() => {
    const poNumber = purchaseorders.poNumberOf(purchaseorders.nextPoSeq(db));
    // Every check before any write.
    const plan = orderIds.map((id) => {
      const row = loadLine(db, id);
      const o = row && present(row);
      if (o && o.deletedAt) throw conflict("This item was deleted. Reload and try again.");
      if (!o || o.status !== "to_order" || o.reservedFromStock || o.kind === "paint") {
        if (!o) throw conflict("An item you ticked no longer exists. Reload and try again.");
        const job = db.prepare("SELECT name, job_number FROM jobs WHERE id = ?").get(o.jobId);
        const where = [job && job.job_number, job && job.name].filter(Boolean).join(" ");
        throw conflict(
          `${o.description || "An item"} (${o.supplier}) on ${where} is no longer to order. Reload and try again.`
        );
      }
      const patch = { status: "ordered", orderedDate: ordered };
      if (expected) patch.expectedDate = expected;
      // 0.2.23: every supplier order is a saved order; its PO number (and the Ref, when given) goes in the notes.
      const noteLine = ref ? `${poNumber} · Ref: ${ref}` : poNumber;
      const notes = o.notes ? `${o.notes}\n${noteLine}` : noteLine;
      if (notes.length > NOTES_MAX) {
        throw bad(`${o.description || "An item"} (${o.supplier}): the notes would be over ${NOTES_MAX} characters with the PO number`);
      }
      patch.notes = notes;
      return { id, jobId: o.jobId, patch, supplier: o.supplier };
    });
    // 0.2.42: a job out of step with Joinr can't be ordered for; every such job is named. Stock lines never are.
    joinrguard.assertJobs(db, plan.map((p) => p.jobId));
    const stocklines = require("./stocklines");
    const stockRows = stocklines.planOrder(db, stockIds);
    // 0.2.23: one saved order is for one supplier (compared trimmed, any case). Checked before any write.
    if (new Set([...plan.map((p) => p.supplier), ...stockRows.map((r) => r.supplier)].map((s) => String(s || "").trim().toLowerCase())).size > 1) {
      throw bad("A supplier order is for one supplier");
    }
    for (const p of plan) updateLine(db, p.id, p.patch, req);
    const saved = purchaseorders.create(
      db,
      {
        orderedDate: ordered,
        expectedDate: expected || null,
        supplierRef: ref,
        lines: plan.map((p) => ({ orderId: p.id })),
        stockLines: stockRows.map((r) => ({ stockLineId: r.id })),
      },
      req
    );
    const link = db.prepare("UPDATE orders SET supplier_order_id = ? WHERE id = ?");
    for (const p of plan) link.run(saved.id, p.id);
    stocklines.markOrdered(db, req, stockRows, { ordered, expected }, saved.id);
    const today = sydneyToday();
    return {
      count: plan.length,
      jobCount: new Set(plan.map((p) => p.jobId)).size,
      orders: plan.map((p) => present(loadLine(db, p.id), today)),
      stockCount: stockRows.length,
      stockLines: stockRows.map((r) => stocklines.loadLine(db, r.id, today)),
      supplierOrder: { id: saved.id, poNumber: saved.poNumber },
    };
  })();
}


// The helpers lib/stocklines.js shares with the order lines (0.2.27): the same field rules and limits.
const fields = {
  textField,
  quantityField,
  dateOrNull,
  deliveryNoteField,
  SUPPLIER_MAX,
  DESCRIPTION_MAX,
  NOTES_MAX,
};

module.exports = {
  fields,
  dayLabel,
  cards,
  createLines,
  markOrderedMany,
  STATUSES,
  markMaterialsOrdered,
  present,
  jobState,
  listForJob,
  list,
  suppliers,
  createLine,
  updateLine,
  deliveries,
  cancelLine,
  deleteLine,
  deleteCard,
  restoreLine,
  refreshMaterialsIn,
  cutNote,
  allOrdered,
  afterReservation,
  COVERED_SQL,
  // 0.2.43: the catalogue filter (lib/catalogue.js) removes To order lines as Delete does, in its own transaction.
  deleteRefusalOf: deleteRefusal,
  softDeleteOf: softDelete,
  afterLinesGone: afterLineGone,
};
