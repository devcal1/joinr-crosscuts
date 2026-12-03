// The edge stocktake (0.2.32, Todd 2026-12-04): a copy of routes/boards.js with its own data;
// the rules live in lib/edges.js. Literal paths are registered before /:id and /:period ones.
// Prices go only to stock.order holders (withPrices), on the edge list; the workshop manager
// (stock.count) keeps the list too.
const db = require("../db");
const { defineRoutes } = require("../lib/routes");
const { bad, notFound, forbidden, sendError, can } = require("../lib/httperror");
const Periods = require("../public/periods");
const edges = require("../lib/edges");

const r = defineRoutes("/api");

const SEE = ["stock.count", "stock.order"];

function handle(fn) {
  return (req, res) => {
    try {
      fn(req, res);
    } catch (e) {
      sendError(res, e, "[edges]");
    }
  };
}

function idOr404(v) {
  if (typeof v !== "string" || !/^[1-9]\d*$/.test(v)) throw notFound();
  const id = Number(v);
  if (!Number.isSafeInteger(id)) throw notFound();
  return id;
}

function periodOr400(v) {
  if (!Periods.validPeriod(v)) throw bad("The month must be YYYY-MM");
  return v;
}

function body(req) {
  const b = req.body;
  if (!b || typeof b !== "object" || Array.isArray(b)) throw bad("JSON body required");
  return b;
}

const withPrices = (req) => can(req, "stock.order");

function listBody(req) {
  const b = body(req);
  if (b.priceCents !== undefined && !can(req, "stock.order")) throw forbidden();
  return b;
}

r.get("/edges", SEE, handle((req, res) => {
  // ?all=1 (inactive edges too) is the List tab's, stock.order only, as for stock items.
  res.json({ edges: edges.list(db, { all: req.query.all === "1", withPrices: withPrices(req) }) });
}));

r.post("/edges/reorder", SEE, handle((req, res) => {
  const list = edges.reorder(db, req, body(req).ids);
  res.json({ edges: withPrices(req) ? list : list.map(({ priceCents, ...e }) => e) });
}));

r.post("/edges", SEE, handle((req, res) => {
  const b = edges.create(db, req, listBody(req));
  if (!withPrices(req)) delete b.priceCents;
  res.status(201).json(b);
}));

r.get("/edges/counts", SEE, handle((req, res) => {
  res.json({ months: edges.counts(db) });
}));

r.get("/edges/counts/:period", SEE, handle((req, res) => {
  res.json(edges.count(db, periodOr400(req.params.period)));
}));

r.put("/edges/counts/:period/lines", "stock.count", handle((req, res) => {
  res.json(edges.saveLines(db, req, periodOr400(req.params.period), body(req).lines));
}));

r.post("/edges/counts/:period/counted", "stock.count", handle((req, res) => {
  res.json(edges.counted(db, req, periodOr400(req.params.period)));
}));

r.post("/edges/counts/:period/reopen-count", "stock.order", handle((req, res) => {
  res.json(edges.reopenCount(db, req, periodOr400(req.params.period)));
}));

r.patch("/edges/:id", SEE, handle((req, res) => {
  const b = edges.update(db, req, idOr404(req.params.id), listBody(req));
  if (!withPrices(req)) delete b.priceCents;
  res.json(b);
}));

module.exports = r.router;
