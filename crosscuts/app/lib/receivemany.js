// "All N received" on Deliveries (0.2.61, docs/plans/simplify-plan.md piece 4): several lines of one
// supplier order received together, or taken back to ordered together.
//
// Each line goes through the same rule and permission as its own Received and Undo buttons (orders.receive,
// checked in lib/orders.js updateLine and lib/stocklines.js update), with the same audit rows, all in one
// transaction: if any line is refused, none changes and the sentence names it. A line's delivery note is
// left as it is.
const orders = require("./orders");
const stocklines = require("./stocklines");
const { HttpError, bad, conflict, forbidden, can } = require("./httperror");

const MAX = 200; // as markOrderedMany: a saved supplier order holds at most this many

function ids(label, v) {
  const list = v === undefined || v === null ? [] : v;
  if (!Array.isArray(list)) throw bad(`${label} must be a list`);
  if (!list.every((id) => Number.isSafeInteger(id) && id > 0)) throw bad(`${label} must be positive whole numbers`);
  if (new Set(list).size !== list.length) throw bad(`${label} must not repeat`);
  return list;
}

// body {orderIds, stockLineIds, receivedDate?, undo?} -> {count, undone}
function receiveMany(db, body, req) {
  if (!can(req, "orders.receive")) throw forbidden();
  const b = body && typeof body === "object" && !Array.isArray(body) ? body : null;
  if (!b) throw bad("JSON body required");
  const orderIds = ids("orderIds", b.orderIds);
  const stockLineIds = ids("stockLineIds", b.stockLineIds);
  const count = orderIds.length + stockLineIds.length;
  if (count < 1) throw bad("Name at least one line");
  if (count > MAX) throw bad(`At most ${MAX} lines at a time`);
  if (b.undo !== undefined && typeof b.undo !== "boolean") throw bad("undo must be true or false");
  const undo = b.undo === true;
  const patch = undo ? { status: "ordered" } : { status: "received", receivedDate: b.receivedDate === undefined ? null : b.receivedDate };

  const one = (row, fn) => {
    // Undo only takes back a receipt: "ordered" sent to a line still to order would mark it ordered.
    const act = () => {
      if (undo && row && row.status !== "received") throw conflict("it isn't marked received");
      fn();
    };
    const name = row ? `${row.what || "A line"} (${row.supplier || "no supplier"})` : "A line";
    try {
      act();
    } catch (e) {
      if (!(e && e.status >= 400 && e.status <= 499)) throw e;
      const why = e.status === 404 ? "it no longer exists" : e.message;
      throw new HttpError(e.status === 404 ? 409 : e.status, `${undo ? "Nothing was changed" : "Nothing was marked received"}. ${name}: ${why}`);
    }
  };
  const order = db.prepare("SELECT description AS what, supplier, status FROM orders WHERE id = ?");
  const stock = db.prepare("SELECT item AS what, supplier, status FROM stock_lines WHERE id = ?");
  db.transaction(() => {
    for (const id of orderIds) one(order.get(id), () => orders.updateLine(db, id, patch, req));
    for (const id of stockLineIds) one(stock.get(id), () => stocklines.update(db, req, id, patch));
  })();
  return { count, undone: undo };
}

module.exports = { receiveMany };
