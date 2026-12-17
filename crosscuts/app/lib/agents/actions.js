// The Ordering helper's actions and suggestions (0.2.38, docs/plans/agents-contracts.md section 6).
//
// The model calls a propose_<kind> tool. propose() checks the input against the live records, builds
// the card (preview), stores an agent_actions row (pending) and returns {actionId, mode, summary}.
// Nothing changes until a person confirms the card: confirm() re-checks the person's key, the typed
// CONFIRM for hard-to-undo kinds and the record's fingerprint, then runs the SAME lib/ function the
// page uses, as that person, with req.ccVia set so the audit row says "via Ordering helper".
//
// A person without the kind's key makes a suggestion instead (Todd 2026-12-07): it bells the owner,
// who approves (it then runs as the owner, the audit naming who suggested it) or declines.
const crypto = require("crypto");
const audit = require("../audit");
const notify = require("../notify");
const orders = require("../orders");
const purchaseorders = require("../purchaseorders");
const stock = require("../stock");
const stocklines = require("../stocklines");
const reservations = require("../reservations");
const notes = require("../notes");
const jobnotes = require("../jobnotes");
const tasks = require("../tasks");
const { sydneyToday } = require("../time");
const { HttpError, bad, notFound, forbidden, conflict } = require("../httperror");

const VIA = "Ordering helper";
const DATE = /^\d{4}-\d{2}-\d{2}$/;

// ---------- small helpers ----------

function has(req, keys) {
  const p = req && req.user && req.user.perms;
  return !!p && keys.some((k) => p.has(k));
}

function int(v, name) {
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n < 1) throw bad(`${name} must be a positive whole number`);
  return n;
}

function text(v, name, { max = 500, required = false } = {}) {
  if (v === undefined || v === null) {
    if (required) throw bad(`${name} is required`);
    return undefined;
  }
  if (typeof v !== "string") throw bad(`${name} must be text`);
  const t = v.trim();
  if (required && !t) throw bad(`${name} is required`);
  if (t.length > max) throw bad(`${name} must be at most ${max} characters`);
  return t;
}

function qty(v, name = "quantity", { required = false } = {}) {
  if (v === undefined || v === null) {
    if (required) throw bad(`${name} is required`);
    return undefined;
  }
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0 || n > 99999) throw bad(`${name} must be more than 0`);
  return Math.round(n * 100) / 100;
}

function date(v, name) {
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v !== "string" || !DATE.test(v)) throw bad(`${name} must be a date (YYYY-MM-DD)`);
  return v;
}

function hash(obj) {
  return crypto.createHash("sha256").update(JSON.stringify(obj)).digest("hex").slice(0, 32);
}

function jobRow(db, jobId) {
  const j = db.prepare("SELECT id, name, job_number, archived FROM jobs WHERE id = ?").get(jobId);
  if (!j) throw bad(`There is no job ${jobId}`);
  return j;
}

function jobLabel(j) {
  return j.job_number ? `${j.name} (${j.job_number})` : j.name;
}

function lineRow(db, orderId) {
  const l = db
    .prepare(
      `SELECT o.id, o.job_id, o.supplier, o.description, o.quantity, o.status, o.expected_date, o.notes,
              o.deleted_at, o.ordered_date, o.received_date, j.name AS job_name, j.job_number,
              (SELECT COUNT(*) FROM stock_reservations sr WHERE sr.order_id = o.id AND sr.status IN ('reserved', 'confirmed')) AS live_res
         FROM orders o JOIN jobs j ON j.id = o.job_id WHERE o.id = ?`
    )
    .get(orderId);
  if (!l) throw bad(`There is no order line ${orderId}`);
  return l;
}

function lineFp(l) {
  return hash([l.id, l.status, l.supplier, l.description, l.quantity, l.expected_date, l.notes, l.deleted_at]);
}

function lineLabel(l) {
  const q = l.quantity == null ? "" : ` x ${Number(l.quantity)}`;
  return `${l.description || "(no description)"}${q}, ${l.supplier || "no supplier"}`;
}

function lineJob(l) {
  return l.job_number ? `${l.job_name} (${l.job_number})` : l.job_name;
}

function stockLineRow(db, id) {
  const r = db.prepare("SELECT id, month, supplier, item, quantity, status FROM stock_lines WHERE id = ?").get(id);
  if (!r) throw bad(`There is no stock line ${id}`);
  return r;
}

function stockItemRow(db, id) {
  const r = db.prepare("SELECT id, supplier, code, item, link, target, active FROM stock_items WHERE id = ?").get(id);
  if (!r) throw bad(`There is no stock item ${id}`);
  return r;
}

const obj = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });

// ---------- the kinds ----------
// keys: any one allows the action, unless allowed(req) is given (a pair of keys, as the page checks
// it). view: keys of which one is needed for the kind to be offered at all (Release 1.1). typed: hard
// to undo (CONFIRM). suggest: a person without the key may send it to Todd.
// prepare(db, input, req) -> {payload, preview, fingerprint, typed?}. run(db, req, payload). A `typed` in
// the result (when given) overrides the kind's own for that card.
// refingerprint(db, payload): the fingerprint as it is now (otherwise the switch below).
// A preview may carry its own warning (shown in orange on a CONFIRM card).

const KINDS = {
  add_order_line: {
    title: "Add to order",
    keys: ["orders.edit"],
    typed: false,
    suggest: true,
    description: "Propose adding one order line to a job (To order). One call per line.",
    input_schema: obj(
      {
        jobId: { type: "integer" },
        supplier: { type: "string" },
        description: { type: "string" },
        quantity: { type: "number" },
        expectedDate: { type: "string", description: "YYYY-MM-DD, optional" },
        notes: { type: "string" },
      },
      ["jobId", "supplier", "description", "quantity"]
    ),
    prepare(db, i) {
      const j = jobRow(db, int(i.jobId, "jobId"));
      if (j.archived) throw conflict("That job is archived");
      const p = {
        jobId: j.id,
        supplier: text(i.supplier, "supplier", { max: 200, required: true }),
        description: text(i.description, "description", { max: 500, required: true }),
        quantity: qty(i.quantity, "quantity", { required: true }),
        expectedDate: date(i.expectedDate, "expectedDate"),
        notes: text(i.notes, "notes", { max: 2000 }),
      };
      return {
        payload: p,
        fingerprint: null,
        preview: {
          job: jobLabel(j),
          jobId: j.id,
          lines: [`${p.description} x ${p.quantity}, ${p.supplier}${p.expectedDate ? `, expected ${p.expectedDate}` : ""}`],
        },
      };
    },
    run(db, req, p) {
      return orders.createLine(db, p.jobId, p, req);
    },
  },

  change_order_line: {
    title: "Change order line",
    keys: ["orders.edit"],
    typed: false,
    suggest: true,
    description: "Propose changing one order line: any of quantity, description, supplier, expectedDate, notes.",
    input_schema: obj(
      {
        orderId: { type: "integer" },
        quantity: { type: "number" },
        description: { type: "string" },
        supplier: { type: "string" },
        expectedDate: { type: "string", description: "YYYY-MM-DD, or empty to clear" },
        notes: { type: "string" },
      },
      ["orderId"]
    ),
    prepare(db, i) {
      const l = lineRow(db, int(i.orderId, "orderId"));
      if (l.deleted_at) throw conflict("That line was deleted");
      if (l.status === "cancelled") throw conflict("Cancelled lines can't be changed");
      const patch = {};
      const changes = [];
      const want = {
        quantity: qty(i.quantity),
        description: text(i.description, "description", { max: 500 }),
        supplier: text(i.supplier, "supplier", { max: 200 }),
        notes: text(i.notes, "notes", { max: 2000 }),
      };
      const before = { quantity: l.quantity == null ? null : Number(l.quantity), description: l.description, supplier: l.supplier, notes: l.notes || "" };
      for (const k of Object.keys(want)) {
        if (want[k] !== undefined && want[k] !== before[k]) {
          patch[k] = want[k];
          changes.push(`${k}: ${before[k] === null || before[k] === "" ? "(none)" : before[k]} -> ${want[k] === "" ? "(none)" : want[k]}`);
        }
      }
      if (i.expectedDate !== undefined) {
        const d = i.expectedDate === "" ? null : date(i.expectedDate, "expectedDate") || null;
        if ((d || null) !== (l.expected_date || null)) {
          patch.expectedDate = d;
          changes.push(`expected: ${l.expected_date || "(none)"} -> ${d || "(none)"}`);
        }
      }
      if (patch.supplier === "") throw bad("supplier can't be empty");
      if (!changes.length) throw bad("Nothing would change");
      return {
        payload: { orderId: l.id, patch },
        fingerprint: lineFp(l),
        preview: { job: lineJob(l), jobId: l.job_id, lines: [lineLabel(l)], changes },
      };
    },
    run(db, req, p) {
      return orders.updateLine(db, p.orderId, p.patch, req);
    },
  },

  remove_order_line: {
    title: "Remove from order",
    keys: ["orders.edit"],
    typed: true,
    warning: "Only an administrator can bring a removed line back.",
    suggest: true,
    description: "Propose removing (deleting) one order line that is still To order. Lines already ordered are cancelled instead.",
    input_schema: obj({ orderId: { type: "integer" } }, ["orderId"]),
    prepare(db, i) {
      const l = lineRow(db, int(i.orderId, "orderId"));
      if (l.deleted_at) throw conflict("That line is already removed");
      if (l.status !== "to_order") throw conflict("Only lines still To order can be removed; an ordered line is cancelled instead");
      if (l.live_res) throw conflict("Stock is reserved for this line; release the reservation first");
      return { payload: { orderId: l.id }, fingerprint: lineFp(l), preview: { job: lineJob(l), jobId: l.job_id, lines: [lineLabel(l)] } };
    },
    run(db, req, p) {
      return orders.deleteLine(db, p.orderId, req);
    },
  },

  cancel_order_line: {
    title: "Cancel ordered line",
    keys: ["orders.edit"],
    typed: true,
    warning: "A cancelled line can't be changed back.",
    suggest: true,
    description: "Propose cancelling one order line that is already Ordered (the supplier order stays as it was).",
    input_schema: obj({ orderId: { type: "integer" } }, ["orderId"]),
    prepare(db, i) {
      const l = lineRow(db, int(i.orderId, "orderId"));
      if (l.deleted_at) throw conflict("That line was deleted");
      if (l.status !== "ordered") {
        throw conflict(l.status === "to_order" ? "That line isn't ordered yet; remove it instead" : `That line is ${l.status}`);
      }
      if (l.live_res) throw conflict("Stock is reserved for this line; release the reservation first");
      return { payload: { orderId: l.id }, fingerprint: lineFp(l), preview: { job: lineJob(l), jobId: l.job_id, lines: [lineLabel(l)] } };
    },
    run(db, req, p) {
      return orders.cancelLine(db, p.orderId, req);
    },
  },

  mark_ordered: {
    title: "Mark ordered",
    keys: ["orders.mark_ordered"],
    typed: true,
    warning: "This saves a purchase order that can't be edited or deleted.",
    suggest: true,
    description:
      "Propose marking lines ordered with ONE supplier as one supplier order (makes one PO). List every job line (orderIds) and monthly stock line (stockLineIds) on that order.",
    input_schema: obj(
      {
        orderIds: { type: "array", items: { type: "integer" } },
        stockLineIds: { type: "array", items: { type: "integer" } },
        orderedDate: { type: "string", description: "YYYY-MM-DD, default today" },
        expectedDate: { type: "string", description: "YYYY-MM-DD, optional" },
        supplierRef: { type: "string", description: "The supplier's order or reference number, optional" },
      }
    ),
    prepare(db, i) {
      const ids = Array.isArray(i.orderIds) ? i.orderIds.map((v) => int(v, "orderIds")) : [];
      const sids = Array.isArray(i.stockLineIds) ? i.stockLineIds.map((v) => int(v, "stockLineIds")) : [];
      if (!ids.length && !sids.length) throw bad("List at least one line");
      if (ids.length + sids.length > 200) throw bad("At most 200 lines on one supplier order");
      if (new Set(ids).size !== ids.length || new Set(sids).size !== sids.length) throw bad("A line is listed twice");
      const lines = ids.map((id) => lineRow(db, id));
      const slines = sids.map((id) => stockLineRow(db, id));
      for (const l of lines) {
        if (l.deleted_at || l.status !== "to_order") throw conflict(`${lineLabel(l)} isn't To order`);
        if (!String(l.supplier || "").trim()) throw conflict(`${lineLabel(l)} has no supplier yet`);
      }
      for (const s of slines) if (s.status !== "to_order") throw conflict(`Stock line ${s.item} isn't To order`);
      const suppliers = new Set([...lines.map((l) => l.supplier), ...slines.map((s) => s.supplier)].map((s) => String(s || "").trim().toLowerCase()));
      if (suppliers.size > 1) throw bad("A supplier order is for one supplier; make one proposal per supplier");
      const orderedDate = date(i.orderedDate, "orderedDate") || sydneyToday();
      if (orderedDate > sydneyToday()) throw bad("The ordered date can't be in the future");
      const p = {
        orderIds: ids,
        stockLineIds: sids,
        orderedDate,
        expectedDate: date(i.expectedDate, "expectedDate"),
        supplierRef: text(i.supplierRef, "supplierRef", { max: 100 }),
      };
      const supplier = (lines[0] || slines[0]).supplier;
      return {
        payload: p,
        fingerprint: hash([lines.map(lineFp), slines.map((s) => [s.id, s.status, s.quantity])]),
        preview: {
          supplier,
          lines: [
            ...lines.map((l) => `${lineJob(l)}: ${lineLabel(l)}`),
            ...slines.map((s) => `Stock ${s.month}: ${s.item} x ${Number(s.quantity)}`),
          ],
          changes: [
            `Ordered ${p.orderedDate}${p.expectedDate ? `, expected ${p.expectedDate}` : ""}${p.supplierRef ? `, ref ${p.supplierRef}` : ""}`,
          ],
        },
      };
    },
    run(db, req, p) {
      return orders.markOrderedMany(
        db,
        p.orderIds,
        { orderedDate: p.orderedDate, expectedDate: p.expectedDate, supplierRef: p.supplierRef, stockLineIds: p.stockLineIds },
        req
      );
    },
    async after(db, result) {
      if (result && result.supplierOrder && result.supplierOrder.id) {
        try {
          await purchaseorders.ensurePdf(db, result.supplierOrder.id);
        } catch (e) {
          console.error("[agents] PO PDF not made yet:", e && e.code ? e.code : "unknown");
        }
      }
    },
  },

  receive_order_line: {
    title: "Receive",
    keys: ["orders.receive"],
    typed: false,
    suggest: true,
    description: "Propose receiving one Ordered line (it arrived). One call per line. Add a deliveryNote if something was wrong.",
    input_schema: obj(
      { orderId: { type: "integer" }, receivedDate: { type: "string", description: "YYYY-MM-DD, default today" }, deliveryNote: { type: "string" } },
      ["orderId"]
    ),
    prepare(db, i) {
      const l = lineRow(db, int(i.orderId, "orderId"));
      if (l.deleted_at) throw conflict("That line was deleted");
      if (l.status === "to_order") throw conflict("That line isn't ordered yet; it has to be marked ordered first");
      if (l.status !== "ordered") throw conflict(`That line is already ${l.status}`);
      const receivedDate = date(i.receivedDate, "receivedDate") || sydneyToday();
      if (receivedDate > sydneyToday()) throw bad("The received date can't be in the future");
      const deliveryNote = text(i.deliveryNote, "deliveryNote", { max: 500 });
      return {
        payload: { orderId: l.id, patch: { status: "received", receivedDate, ...(deliveryNote ? { deliveryNote } : {}) } },
        fingerprint: lineFp(l),
        preview: {
          job: lineJob(l),
          jobId: l.job_id,
          lines: [lineLabel(l)],
          changes: [`Received ${receivedDate}${deliveryNote ? `, note: ${deliveryNote}` : ""}`],
        },
      };
    },
    run(db, req, p) {
      return orders.updateLine(db, p.orderId, p.patch, req);
    },
  },

  add_stock_line: {
    title: "Add to stock order",
    keys: ["orders.view"],
    typed: false,
    suggest: true,
    description: "Propose adding one line to the monthly stock order (this month or next).",
    input_schema: obj(
      {
        month: { type: "string", description: "YYYY-MM, this month or next; default this month" },
        supplier: { type: "string" },
        item: { type: "string" },
        quantity: { type: "number" },
        notes: { type: "string" },
        stockItemId: { type: "integer", description: "The Stock list item, if it is one" },
      },
      ["supplier", "item", "quantity"]
    ),
    prepare(db, i) {
      const month = i.month ? text(i.month, "month", { max: 7 }) : sydneyToday().slice(0, 7);
      if (!/^\d{4}-\d{2}$/.test(month)) throw bad("month must be YYYY-MM");
      const p = {
        month,
        supplier: text(i.supplier, "supplier", { max: 200, required: true }),
        item: text(i.item, "item", { max: 500, required: true }),
        quantity: qty(i.quantity, "quantity", { required: true }),
        notes: text(i.notes, "notes", { max: 2000 }),
        stockItemId: i.stockItemId ? stockItemRow(db, int(i.stockItemId, "stockItemId")).id : undefined,
      };
      return { payload: p, fingerprint: null, preview: { lines: [`${p.item} x ${p.quantity}, ${p.supplier}`], changes: [`Stock order for ${month}`] } };
    },
    run(db, req, p) {
      return stocklines.create(db, req, p);
    },
  },

  add_stock_item: {
    title: "Add to Stock list",
    keys: ["stock.count", "stock.order"],
    typed: false,
    suggest: true,
    description: "Propose adding a new item to the Stock list, with its supplier and target quantity.",
    input_schema: obj(
      { supplier: { type: "string" }, item: { type: "string" }, code: { type: "string" }, target: { type: "number" }, link: { type: "string" } },
      ["supplier", "item"]
    ),
    prepare(db, i) {
      const p = {
        supplier: text(i.supplier, "supplier", { max: 200, required: true }),
        item: text(i.item, "item", { max: 500, required: true }),
        code: text(i.code, "code", { max: 100 }) || "",
        target: i.target === undefined || i.target === null ? null : qty(i.target, "target"),
        link: text(i.link, "link", { max: 500 }) || "",
      };
      const dup = db
        .prepare("SELECT id FROM stock_items WHERE lower(trim(item)) = lower(?) AND lower(trim(supplier)) = lower(?) AND active = 1")
        .get(p.item, p.supplier);
      if (dup) throw conflict(`${p.item} from ${p.supplier} is already on the Stock list (item ${dup.id})`);
      return {
        payload: p,
        fingerprint: null,
        preview: { lines: [`${p.item}${p.code ? ` (${p.code})` : ""}, ${p.supplier}`], changes: [`Target ${p.target == null ? "(none)" : p.target}`] },
      };
    },
    run(db, req, p) {
      return stock.createItem(db, req, p);
    },
  },

  change_stock_item: {
    title: "Change Stock list item",
    keys: ["stock.count", "stock.order"],
    typed: false,
    suggest: true,
    description: "Propose changing a Stock list item: any of supplier, item, code, target, link, active (false takes it off the list).",
    input_schema: obj(
      {
        id: { type: "integer" },
        supplier: { type: "string" },
        item: { type: "string" },
        code: { type: "string" },
        target: { type: "number" },
        link: { type: "string" },
        active: { type: "boolean" },
      },
      ["id"]
    ),
    prepare(db, i) {
      const r = stockItemRow(db, int(i.id, "id"));
      const want = {
        supplier: text(i.supplier, "supplier", { max: 200 }),
        item: text(i.item, "item", { max: 500 }),
        code: text(i.code, "code", { max: 100 }),
        target: i.target === undefined ? undefined : i.target === null ? null : qty(i.target, "target"),
        link: text(i.link, "link", { max: 500 }),
        active: i.active === undefined ? undefined : i.active === true,
      };
      const patch = {};
      const changes = [];
      for (const [k, v] of Object.entries(want)) {
        if (v === undefined) continue;
        const cur = k === "active" ? Number(r.active) === 1 : r[k] == null ? null : k === "target" ? Number(r[k]) : r[k];
        if (v !== cur) {
          patch[k] = v;
          changes.push(`${k}: ${cur === null || cur === "" ? "(none)" : cur} -> ${v === null || v === "" ? "(none)" : v}`);
        }
      }
      if (!changes.length) throw bad("Nothing would change");
      return {
        payload: { id: r.id, patch },
        fingerprint: hash([r.id, r.supplier, r.code, r.item, r.link, r.target, r.active]),
        preview: { lines: [`${r.item}, ${r.supplier}`], changes },
      };
    },
    run(db, req, p) {
      return stock.updateItem(db, req, p.id, p.patch);
    },
  },

  reserve_stock: {
    title: "Reserve stock",
    keys: ["orders.mark_ordered"],
    typed: false,
    suggest: true,
    description:
      "Propose covering a job's boards or edging order line from stock on the Board stocktake (boardId from board_stock). covers: true when the stock covers the whole line.",
    input_schema: obj(
      { orderId: { type: "integer" }, boardId: { type: "integer" }, qty: { type: "number" }, covers: { type: "boolean" } },
      ["orderId", "boardId", "qty"]
    ),
    prepare(db, i) {
      const l = lineRow(db, int(i.orderId, "orderId"));
      if (l.deleted_at || l.status !== "to_order") throw conflict("Only a line still To order can be covered from stock");
      const b = db.prepare("SELECT id, name, kind FROM boards WHERE id = ?").get(int(i.boardId, "boardId"));
      if (!b) throw bad(`There is no stock board ${i.boardId}`);
      const q = qty(i.qty, "qty", { required: true });
      const p = { jobId: l.job_id, orderId: l.id, boardId: b.id, qty: q, covers: i.covers === true };
      return {
        payload: p,
        fingerprint: lineFp(l),
        preview: { job: lineJob(l), jobId: l.job_id, lines: [lineLabel(l)], changes: [`Reserve ${q} of ${b.name} from stock${p.covers ? " (covers the line)" : ""}`] },
      };
    },
    run(db, req, p) {
      return reservations.reserve(db, req, p.jobId, { orderId: p.orderId, boardId: p.boardId, qty: p.qty, covers: p.covers });
    },
  },

  add_ordering_note: {
    title: "Ordering note",
    keys: ["notes.ordering"],
    typed: false,
    suggest: false,
    description: "Propose a note on the Ordering notes wall. week: a Monday (this week or later); date: a weekday to tag it with.",
    input_schema: obj({ body: { type: "string" }, week: { type: "string" }, date: { type: "string" } }, ["body"]),
    prepare(db, i) {
      const p = { body: text(i.body, "body", { max: 2000, required: true }), week: date(i.week, "week"), date: date(i.date, "date") };
      return { payload: p, fingerprint: null, preview: { lines: [p.body], changes: [p.date ? `Tagged ${p.date}` : p.week ? `Week of ${p.week}` : "This week"] } };
    },
    run(db, req, p) {
      return notes.create(db, req, "ordering", p.date, p.body, p.week);
    },
  },

  add_job_note: {
    title: "Job note",
    keys: ["jobs.view"],
    typed: false,
    suggest: false,
    description: "Propose a note on a job's page.",
    input_schema: obj({ jobId: { type: "integer" }, body: { type: "string" } }, ["jobId", "body"]),
    prepare(db, i) {
      const j = jobRow(db, int(i.jobId, "jobId"));
      const p = { jobId: j.id, body: text(i.body, "body", { max: 5000, required: true }) };
      return { payload: p, fingerprint: null, preview: { job: jobLabel(j), jobId: j.id, lines: [p.body] } };
    },
    run(db, req, p) {
      return jobnotes.add(db, req, p.jobId, { body: p.body });
    },
  },

  add_task: {
    title: "Task",
    keys: ["tasks.use"],
    typed: false,
    suggest: false,
    description: "Propose a task, for the person themselves (default) or someone else (assigneeId from users_list).",
    input_schema: obj(
      {
        title: { type: "string" },
        notes: { type: "string" },
        assigneeId: { type: "integer" },
        dueDate: { type: "string", description: "YYYY-MM-DD, optional" },
        jobId: { type: "integer" },
      },
      ["title"]
    ),
    prepare(db, i, req) {
      const assigneeId = i.assigneeId ? int(i.assigneeId, "assigneeId") : req.user.id;
      const who = db.prepare("SELECT id, display_name, username FROM users WHERE id = ? AND disabled = 0").get(assigneeId);
      if (!who) throw bad(`There is no user ${assigneeId}`);
      const j = i.jobId ? jobRow(db, int(i.jobId, "jobId")) : null;
      const p = {
        title: text(i.title, "title", { max: 200, required: true }),
        notes: text(i.notes, "notes", { max: 10000 }),
        assigneeId,
        dueDate: date(i.dueDate, "dueDate"),
        jobId: j ? j.id : undefined,
      };
      return {
        payload: p,
        fingerprint: null,
        preview: {
          job: j ? jobLabel(j) : undefined,
          jobId: j ? j.id : undefined,
          lines: [p.title],
          changes: [`For ${who.display_name || who.username}${p.dueDate ? `, due ${p.dueDate}` : ""}`],
        },
      };
    },
    run(db, req, p) {
      return tasks.create(db, req, p);
    },
  },
};

// Release 1.1 (Todd 2026-12-07): the Projects kinds, with the same machinery.
Object.assign(
  KINDS,
  require("./actions-projects")({ int, text, date, hash, bad, conflict, jobLabel, obj })
);

// Release 1.2 (Todd 2026-12-08): the person's own Planner bookings, changes and cancels.
Object.assign(KINDS, require("./actions-planner")({ int, text, date, hash, bad, conflict, jobLabel, obj }));

function allowedFor(req, k) {
  return k.allowed ? !!k.allowed(req) : has(req, k.keys);
}

function offered(req, k) {
  return !k.view || has(req, k.view);
}

// What the person may do: which kinds are offered as tools at all. A kind with `suggest` is offered to
// everyone using the helper (it becomes a suggestion without the key); the others only with the key.
// A kind with `view` is offered only to people holding one of those keys.
function kindsFor(req) {
  return Object.entries(KINDS).filter(([, k]) => offered(req, k) && (k.suggest || allowedFor(req, k)));
}

function toolDefs(req) {
  return kindsFor(req).map(([kind, k]) => ({
    name: `propose_${kind}`,
    description: k.description,
    input_schema: k.input_schema,
  }));
}

// ---------- storing and presenting ----------

function present(db, row) {
  const k = KINDS[row.kind] || {};
  const preview = JSON.parse(row.preview_json);
  const who = (id) => {
    if (id == null) return null;
    const u = db.prepare("SELECT display_name, username FROM users WHERE id = ?").get(id);
    return u ? u.display_name || u.username : null;
  };
  return {
    id: row.id,
    kind: row.kind,
    title: k.title || row.kind,
    mode: row.mode,
    status: row.status,
    needsTyped: Number(row.needs_typed) === 1,
    warning: Number(row.needs_typed) === 1 ? preview.warning || k.warning || "This can't be undone." : preview.warning || null,
    preview,
    requestedBy: { id: row.requested_by, name: who(row.requested_by) },
    decidedBy: row.decided_by == null ? null : { id: row.decided_by, name: who(row.decided_by) },
    decidedAt: row.decided_at || null,
    declineReason: row.decline_reason || null,
    error: row.error || null,
    result: row.result_json ? JSON.parse(row.result_json) : null, // already summarized when stored
    createdAt: row.created_at,
  };
}

// Only the links the card needs, never the whole response.
function summarizeResult(r) {
  if (!r || typeof r !== "object") return null;
  const out = {};
  if (r.supplierOrder && r.supplierOrder.id) out.poId = r.supplierOrder.id;
  if (r.supplierOrder && r.supplierOrder.poNumber) out.poNumber = r.supplierOrder.poNumber;
  const o = r.order || (r.id && r.jobId ? r : null);
  if (o && o.jobId) out.jobId = o.jobId;
  if (r.job && r.job.id) out.jobId = r.job.id;
  if (r.planner && r.planner.id) out.plannerEventId = r.planner.id;
  return out;
}

function load(db, id) {
  const row = db.prepare("SELECT * FROM agent_actions WHERE id = ?").get(id);
  if (!row) throw notFound();
  return row;
}

function summaryText(k, preview) {
  const parts = [k.title];
  if (preview.job) parts.push(preview.job);
  if (preview.supplier) parts.push(preview.supplier);
  if (preview.lines && preview.lines.length) parts.push(preview.lines.length > 1 ? `${preview.lines.length} lines` : preview.lines[0]);
  return parts.join(": ");
}

// The tool handler for propose_<kind>. Throws HttpError (4xx) for a refusal the model should explain.
function propose(db, req, { kind, input, conversationId, dept = "ordering" }) {
  const k = KINDS[kind];
  if (!k) throw bad(`Unknown action ${kind}`);
  if (!offered(req, k)) throw forbidden();
  const allowed = allowedFor(req, k);
  if (!allowed && !k.suggest) throw forbidden();
  const prepared = k.prepare(db, input || {}, req);
  const mode = allowed ? "action" : "suggestion";
  const id = db.transaction(() => {
    const info = db
      .prepare(
        `INSERT INTO agent_actions (conversation_id, dept, kind, mode, status, payload_json, preview_json, fingerprint,
                                    needs_typed, requested_by, created_at)
         VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?)`
      )
      .run(
        conversationId || null,
        dept,
        kind,
        mode,
        JSON.stringify(prepared.payload),
        JSON.stringify(prepared.preview),
        prepared.fingerprint,
        // A kind may decide per card (prepare() gives `typed`): cancelling a whole repeating planner event.
        (prepared.typed !== undefined ? prepared.typed : k.typed) ? 1 : 0,
        req.user.id,
        new Date().toISOString()
      );
    const newId = Number(info.lastInsertRowid);
    if (mode === "suggestion") {
      const name = req.user.displayName || req.user.username;
      audit.log(req, { action: "agent.suggestion.create", entityType: "agent_action", entityId: newId, after: { kind, preview: prepared.preview } });
      for (const uid of notify.usersWithKey(db, "agent.owner")) {
        if (uid === req.user.id) continue;
        notify.toUser(db, uid, {
          kind: "agent.suggestion",
          title: `${name} suggests: ${summaryText(k, prepared.preview)}`.slice(0, 200),
          body: "Open it to approve or decline.",
          link: `/orders.html?suggestion=${newId}`,
          entityType: "agent_action",
          entityId: newId,
        });
      }
    }
    return newId;
  })();
  return { actionId: id, mode, summary: summaryText(k, prepared.preview), card: present(db, load(db, id)) };
}

// Re-check everything, then run the lib/ call. actingReq is the person whose name it runs under: the
// requester for an action, the owner for an approved suggestion.
async function execute(db, row, actingReq, { confirmText, suggestedBy } = {}) {
  const k = KINDS[row.kind];
  if (!k) throw conflict("This card is for an action Crosscuts no longer knows");
  if (!allowedFor(actingReq, k)) throw forbidden();
  if (Number(row.needs_typed) === 1 && (typeof confirmText !== "string" || confirmText.trim() !== "CONFIRM")) {
    throw bad("Type CONFIRM to go ahead.");
  }
  const payload = JSON.parse(row.payload_json);
  // The fingerprint: re-run prepare on the same input shape and compare.
  if (row.fingerprint) {
    let fresh = null;
    try {
      fresh = refingerprint(db, row.kind, payload);
    } catch (e) {
      fresh = null;
    }
    if (fresh !== row.fingerprint) {
      db.prepare("UPDATE agent_actions SET status = 'stale', decided_by = ?, decided_at = ? WHERE id = ? AND status = 'pending'").run(
        actingReq.user.id,
        new Date().toISOString(),
        row.id
      );
      audit.log(actingReq, { action: "agent.action.stale", entityType: "agent_action", entityId: row.id });
      throw conflict("This changed since the card was made. Ask the helper again.");
    }
  }
  const req = Object.create(actingReq);
  req.ccVia = VIA;
  if (suggestedBy) req.ccSuggestedBy = suggestedBy;
  let result;
  try {
    result = k.run(db, req, payload);
  } catch (e) {
    if (e && typeof e.status === "number" && e.status >= 400 && e.status < 500) {
      db.prepare("UPDATE agent_actions SET status = 'failed', error = ?, decided_by = ?, decided_at = ? WHERE id = ?").run(
        String(e.message || "Refused").slice(0, 500),
        actingReq.user.id,
        new Date().toISOString(),
        row.id
      );
      throw e;
    }
    throw e;
  }
  return result;
}

// The slow follow-up (the PO's PDF), once the card is marked done: a second click, a discard or a
// restart while it runs finds the card already decided.
async function runAfter(db, row, result) {
  const k = KINDS[row.kind];
  if (k.after) await k.after(db, result);
}

// The fingerprint of the records an action depends on, as they are now.
function refingerprint(db, kind, p) {
  switch (kind) {
    case "change_order_line":
    case "remove_order_line":
    case "cancel_order_line":
    case "receive_order_line":
    case "reserve_stock":
      return lineFp(lineRow(db, p.orderId));
    case "mark_ordered":
      return hash([p.orderIds.map((id) => lineFp(lineRow(db, id))), p.stockLineIds.map((id) => {
        const s = stockLineRow(db, id);
        return [s.id, s.status, s.quantity];
      })]);
    case "change_stock_item": {
      const r = stockItemRow(db, p.id);
      return hash([r.id, r.supplier, r.code, r.item, r.link, r.target, r.active]);
    }
    default:
      return KINDS[kind] && KINDS[kind].refingerprint ? KINDS[kind].refingerprint(db, p) : null;
  }
}

function pendingOr409(row) {
  if (row.status !== "pending") throw conflict(`This card is already ${row.status}`);
}

async function confirm(db, req, id, { confirmText } = {}) {
  const row = load(db, id);
  if (row.requested_by !== req.user.id || row.mode !== "action") throw notFound();
  pendingOr409(row);
  const result = await execute(db, row, req, { confirmText });
  db.prepare("UPDATE agent_actions SET status = 'confirmed', decided_by = ?, decided_at = ?, result_json = ? WHERE id = ?").run(
    req.user.id,
    new Date().toISOString(),
    JSON.stringify(summarizeResult(result) || {}),
    id
  );
  audit.log(req, { action: "agent.action.confirm", entityType: "agent_action", entityId: id, after: { kind: row.kind } });
  await runAfter(db, row, result);
  return present(db, load(db, id));
}

function discard(db, req, id) {
  const row = load(db, id);
  if (row.requested_by !== req.user.id) throw notFound();
  pendingOr409(row);
  db.prepare("UPDATE agent_actions SET status = 'discarded', decided_by = ?, decided_at = ? WHERE id = ?").run(req.user.id, new Date().toISOString(), id);
  audit.log(req, { action: "agent.action.discard", entityType: "agent_action", entityId: id, after: { kind: row.kind, mode: row.mode } });
  return present(db, load(db, id));
}

function requesterName(db, row) {
  const u = db.prepare("SELECT display_name, username FROM users WHERE id = ?").get(row.requested_by);
  return u ? u.username : `user ${row.requested_by}`;
}

function tellRequester(db, row, req, approved, reason) {
  if (row.requested_by === req.user.id) return;
  const k = KINDS[row.kind] || { title: row.kind };
  const preview = JSON.parse(row.preview_json);
  const name = req.user.displayName || req.user.username;
  notify.toUser(db, row.requested_by, {
    kind: "agent.suggestion.decided",
    title: `${name} ${approved ? "approved" : "declined"}: ${summaryText(k, preview)}`.slice(0, 200),
    body: approved ? "" : reason || "",
    link: "/orders.html?helper=1",
    entityType: "agent_action",
    entityId: row.id,
  });
}

async function approve(db, req, id, { confirmText } = {}) {
  const row = load(db, id);
  if (row.mode !== "suggestion") throw notFound();
  pendingOr409(row);
  const result = await execute(db, row, req, { confirmText, suggestedBy: requesterName(db, row) });
  db.transaction(() => {
    db.prepare("UPDATE agent_actions SET status = 'approved', decided_by = ?, decided_at = ?, result_json = ? WHERE id = ?").run(
      req.user.id,
      new Date().toISOString(),
      JSON.stringify(summarizeResult(result) || {}),
      id
    );
    audit.log(req, { action: "agent.suggestion.approve", entityType: "agent_action", entityId: id, after: { kind: row.kind } });
    tellRequester(db, row, req, true);
  })();
  await runAfter(db, row, result);
  return present(db, load(db, id));
}

function decline(db, req, id, { reason } = {}) {
  const row = load(db, id);
  if (row.mode !== "suggestion") throw notFound();
  pendingOr409(row);
  const r = reason === undefined || reason === null ? "" : text(reason, "reason", { max: 500 }) || "";
  db.transaction(() => {
    db.prepare("UPDATE agent_actions SET status = 'declined', decided_by = ?, decided_at = ?, decline_reason = ? WHERE id = ?").run(
      req.user.id,
      new Date().toISOString(),
      r || null,
      id
    );
    audit.log(req, { action: "agent.suggestion.decline", entityType: "agent_action", entityId: id, after: { kind: row.kind, reason: r } });
    tellRequester(db, row, req, false, r);
  })();
  return present(db, load(db, id));
}

// The person's own pending cards; with agent.owner also every pending suggestion.
function pending(db, req) {
  const own = db
    .prepare("SELECT * FROM agent_actions WHERE requested_by = ? AND status = 'pending' ORDER BY id")
    .all(req.user.id);
  const out = { mine: own.map((r) => present(db, r)), suggestions: [] };
  if (has(req, ["agent.owner"])) {
    out.suggestions = db
      .prepare("SELECT * FROM agent_actions WHERE mode = 'suggestion' AND status = 'pending' ORDER BY id")
      .all()
      .map((r) => present(db, r));
  }
  return out;
}

function get(db, req, id) {
  const row = load(db, id);
  if (row.requested_by !== req.user.id && !(row.mode === "suggestion" && has(req, ["agent.owner"]))) throw notFound();
  return present(db, row);
}

module.exports = { KINDS, VIA, kindsFor, toolDefs, propose, confirm, discard, approve, decline, pending, get, present, load };
// HttpError is re-exported for callers that build their own refusals.
module.exports.HttpError = HttpError;
