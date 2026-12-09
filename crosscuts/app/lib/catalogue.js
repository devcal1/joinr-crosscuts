// The Joinr catalogue filter (0.2.43, Todd 2026-12-09; docs/plans/orders-materials-plan.md; migration 080).
//
// Every Joinr catalogue item Crosscuts has seen on a won quote, with an on/off switch: does it become
// an order line? Joinr items have no id, so an item is its Joinr section id plus its name (name_key:
// lower case, trimmed, single spaces). The list fills only from quotes (lib/materials.js fillFromJoinr
// calls see()); there is no Joinr endpoint for the whole catalogue.
//
// Switching an item OFF drops its not-yet-ordered lines on every job, in one transaction:
//   - a line not sent (no live order line) is left out (skip_order = 1, skip_reason = 'catalogue');
//   - a line sent but still To order has its order line soft-deleted (lib/orders.js, as Delete does)
//     and is left out the same way;
//   - an ordered or received line stays, and so does a line whose order line can't be deleted (stock
//     reserved for it, a paint order line): it counts as ordered.
// Switching it back ON returns its catalogue-left-out lines as unsent lines (they go out with the next
// revision). Order lines it removed are not restored.
// Owner only (catalogue.admin, an owner-only key): the routes (routes/catalogue.js) carry the key.
const audit = require("./audit");
const { bad, notFound } = require("./httperror");

const SECTION_MAX = 100;
const NAME_MAX = 300;
const BULK_MAX = 500;

const nowIso = () => new Date().toISOString();
const userId = (req) => (req && req.user && req.user.id != null ? req.user.id : null);
const nameKey = (s) => String(s).trim().replace(/\s+/g, " ").toLowerCase();

// Records the items a fill saw and returns a Map "section\u0000name_key" -> {id, orderable}.
// cats: [{section, sectionTitle?, name}]. quoteNumber: the quote they were on (or null).
function see(db, cats, quoteNumber) {
  const out = new Map();
  if (!Array.isArray(cats) || !cats.length) return out;
  const now = nowIso();
  const find = db.prepare("SELECT id, orderable FROM joinr_catalogue_items WHERE section = ? AND name_key = ?");
  const make = db.prepare(
    `INSERT INTO joinr_catalogue_items (section, section_title, name, name_key, first_seen_at, last_seen_at, last_quote_number)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  );
  const touch = db.prepare(
    `UPDATE joinr_catalogue_items SET last_seen_at = ?, name = ?, section_title = COALESCE(?, section_title),
            last_quote_number = COALESCE(?, last_quote_number) WHERE id = ?`
  );
  const qn = typeof quoteNumber === "string" && quoteNumber.trim() ? quoteNumber.trim().slice(0, 100) : null;
  for (const c of cats) {
    if (!c || typeof c.section !== "string" || typeof c.name !== "string") continue;
    const section = c.section.trim().slice(0, SECTION_MAX);
    const name = c.name.trim().slice(0, NAME_MAX);
    if (!section || !name || section === "custom") continue;
    const k = nameKey(name);
    const mapKey = section + "\u0000" + k;
    if (out.has(mapKey)) continue;
    const title = typeof c.sectionTitle === "string" && c.sectionTitle.trim() ? c.sectionTitle.trim().slice(0, 200) : null;
    let row = find.get(section, k);
    if (!row) {
      const info = make.run(section, title, name, k, now, now, qn);
      row = { id: Number(info.lastInsertRowid), orderable: 1 };
    } else {
      touch.run(now, name, title, qn, row.id);
    }
    out.set(mapKey, { id: row.id, orderable: !!row.orderable });
  }
  return out;
}

const keyOf = (c) => (c && typeof c.section === "string" && typeof c.name === "string" ? c.section.trim() + "\u0000" + nameKey(c.name) : null);

// The material lines of an item that are live (not removed), with their order line's state.
function linesOf(db, itemId) {
  return db
    .prepare(
      `SELECT m.id, m.job_id, m.skip_order, m.skip_reason, m.order_id, o.status AS o_status, o.deleted_at AS o_deleted
         FROM job_materials m LEFT JOIN orders o ON o.id = m.order_id
        WHERE m.catalogue_item_id = ? AND m.removed_at IS NULL`
    )
    .all(itemId);
}

// "unsent" (no live order line), "to_order", "ordered", "received".
function stateOf(r) {
  if (r.order_id == null || r.o_status == null || r.o_deleted || r.o_status === "cancelled") return "unsent";
  return r.o_status;
}

function present(db, r) {
  const lines = linesOf(db, r.id);
  const jobs = (pred) => new Set(lines.filter(pred).map((l) => l.job_id)).size;
  const open = (l) => l.skip_order === 0 && (stateOf(l) === "unsent" || stateOf(l) === "to_order");
  return {
    id: r.id,
    section: r.section,
    sectionTitle: r.section_title || null,
    name: r.name,
    orderable: !!r.orderable,
    firstSeenAt: r.first_seen_at,
    lastSeenAt: r.last_seen_at,
    lastQuoteNumber: r.last_quote_number || null,
    jobCount: jobs(() => true),
    // What switching it off would drop: lines not yet ordered (and not already left out).
    openLines: lines.filter(open).length,
    openJobs: jobs(open),
    leftOut: lines.filter((l) => l.skip_reason === "catalogue").length,
    updatedAt: r.updated_at || null,
  };
}

// GET /api/catalogue-items -> {items, sections, lastQuote}.
function list(db) {
  const rows = db.prepare("SELECT * FROM joinr_catalogue_items ORDER BY section, name_key").all();
  const items = rows.map((r) => present(db, r));
  const last = db.prepare("SELECT name, last_quote_number, last_seen_at FROM joinr_catalogue_items ORDER BY last_seen_at DESC, id DESC LIMIT 1").get();
  return {
    items,
    lastQuote: last ? { quoteNumber: last.last_quote_number || null, at: last.last_seen_at } : null,
  };
}

function loadItem(db, id) {
  const n = Number(id);
  const row = Number.isInteger(n) && n > 0 ? db.prepare("SELECT * FROM joinr_catalogue_items WHERE id = ?").get(n) : null;
  if (!row) throw notFound();
  return row;
}

// Applies an item's switch to its lines (in the caller's transaction). Returns
// {dropped, ordersRemoved, kept, returned, jobIds}.
function applySwitch(db, req, item, orderable) {
  const orders = require("./orders");
  const now = nowIso();
  const uid = userId(req);
  const stat = { dropped: 0, ordersRemoved: 0, kept: 0, returned: 0, jobIds: [] };
  const jobs = new Set();
  const leaveOut = db.prepare("UPDATE job_materials SET skip_order = 1, skip_reason = 'catalogue', updated_at = ?, updated_by = ? WHERE id = ?");
  for (const l of linesOf(db, item.id)) {
    if (!orderable) {
      if (l.skip_order) continue;
      const st = stateOf(l);
      if (st === "ordered" || st === "received") {
        stat.kept += 1;
        continue;
      }
      if (st === "to_order") {
        const line = db.prepare("SELECT * FROM orders WHERE id = ?").get(l.order_id);
        if (orders.deleteRefusalOf(db, line)) {
          stat.kept += 1; // stock reserved for it, or part of a paint order: it counts as ordered
          continue;
        }
        orders.softDeleteOf(db, line, req);
        // The line is unsent again: no order line behind it, so switching the item back on lets the
        // next Send make a new one (lib/projectjobs.js unsentAfterSend), even with the list unchanged.
        db.prepare("UPDATE job_materials SET order_id = NULL WHERE id = ?").run(l.id);
        stat.ordersRemoved += 1;
      }
      leaveOut.run(now, uid, l.id);
      stat.dropped += 1;
      jobs.add(l.job_id);
    } else if (l.skip_order && l.skip_reason === "catalogue") {
      db.prepare("UPDATE job_materials SET skip_order = 0, skip_reason = NULL, updated_at = ?, updated_by = ? WHERE id = ?").run(now, uid, l.id);
      stat.returned += 1;
      jobs.add(l.job_id);
    }
  }
  for (const j of jobs) if (stat.ordersRemoved) orders.afterLinesGone(db, j, req);
  stat.jobIds = [...jobs].sort((a, b) => a - b);
  return stat;
}

function setOne(db, req, row, orderable) {
  if (!!row.orderable === orderable) return { item: present(db, row), dropped: 0, ordersRemoved: 0, kept: 0, returned: 0, jobIds: [] };
  db.prepare("UPDATE joinr_catalogue_items SET orderable = ?, updated_at = ?, updated_by = ? WHERE id = ?").run(orderable ? 1 : 0, nowIso(), userId(req), row.id);
  const stat = applySwitch(db, req, row, orderable);
  audit.log(req, {
    action: "catalogue.item",
    entityType: "catalogue_item",
    entityId: row.id,
    before: { orderable: !!row.orderable },
    after: { orderable, section: row.section, name: row.name, ...stat },
  });
  return { item: present(db, db.prepare("SELECT * FROM joinr_catalogue_items WHERE id = ?").get(row.id)), ...stat };
}

// PATCH /api/catalogue-items/:id {orderable} -> {item, dropped, ordersRemoved, kept, returned, jobIds}.
function update(db, req, id, body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw bad("JSON body required");
  if (typeof body.orderable !== "boolean") throw bad("orderable must be true or false");
  return db.transaction(() => setOne(db, req, loadItem(db, id), body.orderable))();
}

// POST /api/catalogue-items/bulk {ids, orderable} (a section's All on / All off) -> totals.
function bulk(db, req, body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw bad("JSON body required");
  if (typeof body.orderable !== "boolean") throw bad("orderable must be true or false");
  if (!Array.isArray(body.ids) || !body.ids.length) throw bad("ids must list the items");
  if (body.ids.length > BULK_MAX) throw bad(`At most ${BULK_MAX} items at a time`);
  return db.transaction(() => {
    const tot = { count: 0, dropped: 0, ordersRemoved: 0, kept: 0, returned: 0, jobIds: [] };
    const jobs = new Set();
    for (const id of [...new Set(body.ids)]) {
      const r = setOne(db, req, loadItem(db, id), body.orderable);
      tot.count += 1;
      for (const k of ["dropped", "ordersRemoved", "kept", "returned"]) tot[k] += r[k];
      for (const j of r.jobIds) jobs.add(j);
    }
    tot.jobIds = [...jobs].sort((a, b) => a - b);
    return tot;
  })();
}

module.exports = { see, keyOf, nameKey, list, update, bulk };
