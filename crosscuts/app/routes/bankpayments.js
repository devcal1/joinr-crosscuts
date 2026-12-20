// 0.2.49: typed bank payments matched to invoices (docs/plans/invoice-lanes-contracts.md).
// Read: accounts.view. Write: invoices.edit.
const db = require("../db");
const { defineRoutes } = require("../lib/routes");
const bank = require("../lib/bankpayments");

const r = defineRoutes("/api/bank-payments");

function handle(fn) {
  return (req, res) => {
    try {
      fn(req, res);
    } catch (e) {
      if (e && typeof e.status === "number" && e.status >= 400 && e.status <= 499) return res.status(e.status).json({ error: e.message, ...(e.extra || {}) });
      console.error("[bank-payments]", e);
      res.status(500).json({ error: "Server error" });
    }
  };
}

const idOf = (req) => {
  const id = Number(req.params.id);
  return Number.isInteger(id) && id > 0 ? id : 0;
};
const body = (req) => (req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {});

r.get("/", "accounts.view", handle((req, res) => {
  res.json(bank.list(db, typeof req.query.state === "string" ? req.query.state : undefined));
}));

r.post("/", "invoices.edit", handle((req, res) => {
  res.status(201).json(bank.create(db, req, body(req)));
}));

// 0.2.59: invoices that could take a payment still being typed; saves nothing.
r.post("/suggest", "invoices.edit", handle((req, res) => {
  res.json(bank.suggest(db, body(req)));
}));

r.get("/:id/suggestions", "accounts.view", handle((req, res) => {
  res.json(bank.suggestions(db, idOf(req)));
}));

r.patch("/:id", "invoices.edit", handle((req, res) => {
  res.json(bank.update(db, req, idOf(req), body(req)));
}));

r.delete("/:id", "invoices.edit", handle((req, res) => {
  res.json(bank.remove(db, req, idOf(req)));
}));

r.post("/:id/not-client", "invoices.edit", handle((req, res) => {
  res.json(bank.setNotClient(db, req, idOf(req), body(req).notClient));
}));

r.post("/:id/reconcile", "invoices.edit", handle((req, res) => {
  res.json(bank.reconcile(db, req, idOf(req), body(req)));
}));

r.post("/:id/undo", "invoices.edit", handle((req, res) => {
  res.json(bank.undo(db, req, idOf(req)));
}));

module.exports = r.router;
