// Drawers (docs/plans/m11-contracts.md section 6.1): a job's drawer grids, placed drawer orders, the
// drawer name list and the supplier settings, read only. Every route is declared with its access value;
// the handlers only parse the request and call lib/drawers.js. Literal paths come before /:id ones.
//
// 0.2.43 (Todd 2026-12-09; docs/plans/orders-materials-plan.md): drawers are ordinary material lines on
// new quotes, and an old grid line is ordered like any plain line, so the write routes are retired:
// making, filling, editing, checking and refilling a grid, placing and undoing a drawer order, and
// changing the name list, the settings and the stock row. Their tables and lib/drawers.js stay (no data
// is dropped). Receiving the stock row of a drawer order placed before 0.2.43 stays (Deliveries uses it).
const db = require("../db");
const { defineRoutes } = require("../lib/routes");
const { bad, notFound, sendError } = require("../lib/httperror");
const drawers = require("../lib/drawers");

const r = defineRoutes("/api");

function handle(fn) {
  return (req, res) => {
    try {
      fn(req, res);
    } catch (e) {
      sendError(res, e, "[drawers]");
    }
  };
}

// Positive integer path ids only; anything else is a 404.
function idOr404(v) {
  if (typeof v !== "string" || !/^[1-9]\d*$/.test(v)) throw notFound();
  const id = Number(v);
  if (!Number.isSafeInteger(id)) throw notFound();
  return id;
}

function body(req) {
  const b = req.body;
  if (!b || typeof b !== "object" || Array.isArray(b)) throw bad("JSON body required");
  return b;
}

// ?brand= as a single string ('' when absent); lib/drawers.js checks it is a known brand.
function brandParam(req) {
  const b = req.query.brand;
  if (b !== undefined && typeof b !== "string") throw bad("brand must be a single value");
  return b || "";
}

// --- a job's drawer lines --------------------------------------------------------------------

r.get("/job-records/:id/drawers", "jobs.view", handle((req, res) => {
  res.json(drawers.forJob(db, req.user, idOr404(req.params.id)));
}));

// --- the Drawer order page -------------------------------------------------------------------

r.get("/drawers/placed", "stock.order", handle((req, res) => {
  res.json({ placed: drawers.placedList(db, brandParam(req)) });
}));

r.get("/drawers/placed/:id", "stock.order", handle((req, res) => {
  res.json(drawers.placedGet(db, idOr404(req.params.id)));
}));

r.post("/drawers/placed/:id/stock-received", "orders.receive", handle((req, res) => {
  res.json(drawers.stockReceived(db, req, idOr404(req.params.id), body(req)));
}));

r.get("/drawers/names", "stock.order", handle((req, res) => {
  res.json({ names: drawers.names(db) });
}));

r.get("/drawers/unmapped", "stock.order", handle((req, res) => {
  res.json({ unmapped: drawers.unmapped(db) });
}));

r.get("/drawers/settings", "stock.order", handle((req, res) => {
  res.json(drawers.getSettings(db));
}));

r.get("/drawers", "stock.order", handle((req, res) => {
  res.json(drawers.board(db, brandParam(req)));
}));

module.exports = r.router;
