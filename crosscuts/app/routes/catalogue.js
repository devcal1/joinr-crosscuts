// Admin > Catalogue filter (0.2.43, Todd 2026-12-09; docs/plans/orders-materials-plan.md): the Joinr
// catalogue items seen on won quotes, each switched on or off as an order line. Owner only: every route
// carries catalogue.admin, an owner-only key (lib/permissions.js OWNER_ONLY_KEYS). The rules (what
// switching off drops, what switching on brings back) live in lib/catalogue.js.
const db = require("../db");
const { defineRoutes } = require("../lib/routes");
const catalogue = require("../lib/catalogue");
const { sendError } = require("../lib/httperror");

const r = defineRoutes("/api");

function handle(fn) {
  return (req, res) => {
    try {
      fn(req, res);
    } catch (e) {
      sendError(res, e, "[catalogue]");
    }
  };
}

r.get("/catalogue-items", "catalogue.admin", handle((req, res) => {
  res.json(catalogue.list(db));
}));

// A section's All on / All off. Registered before /:id.
r.post("/catalogue-items/bulk", "catalogue.admin", handle((req, res) => {
  res.json(catalogue.bulk(db, req, req.body));
}));

r.patch("/catalogue-items/:id", "catalogue.admin", handle((req, res) => {
  res.json(catalogue.update(db, req, req.params.id, req.body));
}));

module.exports = r.router;
