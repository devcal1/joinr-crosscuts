// The workshop clock API (0.2.62, docs/plans/clock-plan.md). The tablets' actions need clock.use (the
// clock role holds only that key); the office side is on People (invoices.edit sets PINs, accounts.view
// reads them), Settings (users.admin) and the pay run (invoices.edit presses Looks right). The rules
// live in lib/clock.js.
const db = require("../db");
const { defineRoutes } = require("../lib/routes");
const { sendError, handler } = require("../lib/httperror");
const clock = require("../lib/clock");

const r = defineRoutes("/api/clock");
const USE = "clock.use";
const VIEW = "accounts.view";
const EDIT = "invoices.edit";
const handle = handler("[clock]");

// Nothing the tablet is sent may be kept by a cache.
function noStore(req, res, next) {
  res.set("Cache-Control", "no-store");
  next();
}

function async_(fn) {
  return async (req, res) => {
    try {
      res.json(await fn(req));
    } catch (e) {
      sendError(res, e, "[clock]");
    }
  };
}

// --- the tablets ---------------------------------------------------------------------------------

r.get("/people", USE, noStore, handle((req, res) => res.json(clock.listForTablet(db))));
r.post("/pin", USE, noStore, async_((req) => clock.checkPin(db, req, req.body)));
r.post("/in", USE, noStore, handle((req, res) => res.json(clock.clockIn(db, req, req.body))));
r.post("/out", USE, noStore, handle((req, res) => res.json(clock.clockOut(db, req, req.body))));
r.post("/forgot", USE, noStore, handle((req, res) => res.json(clock.forgot(db, req, req.body))));
r.post("/undo", USE, noStore, handle((req, res) => res.json(clock.undo(db, req, req.body))));

// --- the office ----------------------------------------------------------------------------------

// A person's clock PIN (People > Clock). :id as on People: a pay_people id or "w<workerId>".
r.get("/pins/:id", VIEW, noStore, handle((req, res) => res.json(clock.pinInfo(db, req.params.id))));
r.post("/pins/:id", EDIT, noStore, async_((req) => clock.setPin(db, req, req.params.id)));
r.post("/pins/:id/unlock", EDIT, noStore, handle((req, res) => res.json(clock.unlockPin(db, req, req.params.id))));

// Settings > Workshop clock.
r.get("/settings", "users.admin", handle((req, res) => res.json(clock.settingsView(db))));

// Pay run: Looks right on a day that says Check.
r.post("/punches/:id/check", EDIT, handle((req, res) => res.json(clock.markChecked(db, req, req.params.id))));

module.exports = r.router;
