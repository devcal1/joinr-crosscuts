// The routes of an account kind's monthly statements (docs/plans/m9-contracts.md section 7.2;
// admin accounts, section 13). routes/suppliers.js calls build()
// with their prefix and the matching lib/suppliers.js kind, so the two APIs cannot drift apart.
// Every route is declared with its access. Literal paths (/months) are registered before /:id.
//
// accounts.view reads everything; invoices.edit writes. Logged out: 401 and without the key:
// 403 {"error":"Forbidden"}, both from the auth layer.
const fs = require("fs");
const db = require("../db");
const { defineRoutes } = require("./routes");
const { bad, notFound, sendError } = require("./httperror");
const files = require("./files");
const Periods = require("../public/periods");

const VIEW = "accounts.view";
const EDIT = "invoices.edit";

// Positive integer path ids only; anything else is a 404.
function idOr404(v) {
  if (typeof v !== "string" || !/^[1-9]\d*$/.test(v)) throw notFound();
  const id = Number(v);
  if (!Number.isSafeInteger(id)) throw notFound();
  return id;
}

// A :period that isn't 'YYYY-MM' is a 404. (The range check, HISTORY_START to MAX_AHEAD_MONTHS ahead,
// is lib/suppliers.js's, section 7.2.)
function periodOr404(v) {
  if (!Periods.validPeriod(v)) throw notFound();
  return v;
}

// Bodies that aren't objects are treated as {}.
function body(req) {
  const b = req.body;
  return b && typeof b === "object" && !Array.isArray(b) ? b : {};
}

// Folds unpaid individual invoices ([{period, cents, count}]) into an outstanding() result.
function addInvoices(out, rows) {
  for (const r of rows) {
    if (r.period === out.current) continue;
    const side = r.period < out.current ? "before" : "after";
    let e = out[side].find((x) => x.period === r.period);
    if (!e) {
      e = { period: r.period, label: Periods.longLabel(r.period), cents: 0, count: 0 };
      out[side].push(e);
    }
    e.cents += r.cents;
    e.count += r.count;
    out[side + "Cents"] += r.cents;
  }
  out.before.sort((a, b) => (a.period < b.period ? -1 : 1));
  out.after.sort((a, b) => (a.period < b.period ? -1 : 1));
}

// `suppliers` is lib/suppliers.js (suppliers) or its .admin (admin accounts); `tag` prefixes log lines.
function build(prefix, suppliers, tag) {
  const r = defineRoutes(prefix);

  function handle(fn) {
    return (req, res) => {
      try {
        fn(req, res);
      } catch (e) {
        sendError(res, e, tag);
      }
    };
  }

  r.get("/", VIEW, handle((req, res) => {
    res.json({ suppliers: suppliers.list(db, { all: req.query.all === "1" }) });
  }));

  r.post("/", EDIT, handle((req, res) => {
    res.status(201).json(suppliers.create(db, req, body(req)));
  }));

  // Money still owing in the months either side of the current one (the side panels).
  r.get("/outstanding", VIEW, handle((req, res) => {
    const out = suppliers.outstanding(db);
    // Supplier accounts also counts the unpaid individual invoices (Todd 2026-10-30).
    if (prefix === "/api/suppliers") addInvoices(out, require("./payables").unpaidByPeriod(db));
    res.json(out);
  }));

  // The monthly list (Monthly suppliers, Todd 2026-12-18) and its Save: changes apply from the
  // current month on (lib/suppliers.js saveMonthly).
  r.get("/monthly", VIEW, handle((req, res) => {
    res.json(suppliers.monthly(db));
  }));

  r.post("/monthly", EDIT, handle((req, res) => {
    res.json(suppliers.saveMonthly(db, req, body(req)));
  }));

  r.get("/months/:period", VIEW, handle((req, res) => {
    res.json(suppliers.month(db, periodOr404(req.params.period)));
  }));

  r.put("/months/:period/:supplierId", EDIT, handle((req, res) => {
    const period = periodOr404(req.params.period);
    res.json(suppliers.saveLine(db, req, period, idOr404(req.params.supplierId), body(req)));
  }));

  // Add to <month>: {supplierId} or {name}. A one-off line for this month only, or puts back a
  // supplier taken off this month (the Undo of the DELETE below). 201 with the line.
  r.post("/months/:period", EDIT, handle((req, res) => {
    const period = periodOr404(req.params.period);
    res.status(201).json(suppliers.addToMonth(db, req, period, body(req)));
  }));

  // Takes the supplier off this month's list (the line is kept, hidden). A line ticked Paid needs
  // ?confirm=paid, else 409 {paid: true}, and users.admin, else 403.
  r.delete("/months/:period/:supplierId", EDIT, handle((req, res) => {
    const period = periodOr404(req.params.period);
    const confirmPaid = req.query.confirm === "paid";
    res.json(suppliers.removeLine(db, req, period, idOr404(req.params.supplierId), { confirmPaid }));
  }));

  // files.single has stored the upload as <uuid>.part; every way out of the handler either
  // renames it (files.accept) or removes it.
  r.post("/months/:period/:supplierId/file", EDIT, files.single("file"), async (req, res) => {
    let accepted = null;
    try {
      const period = periodOr404(req.params.period);
      const supplierId = idOr404(req.params.supplierId);
      if (!req.file) throw bad("Choose a file");
      accepted = await files.accept(req.file);
      const line = suppliers.attach(db, req, period, supplierId, accepted);
      accepted = null;
      res.status(201).json(line);
    } catch (e) {
      if (accepted) files.discard(accepted);
      // Awaited, so the .part file is gone before the reply (as routes/tasks.js).
      else if (req.file && req.file.path) await fs.promises.rm(req.file.path, { force: true }).catch(() => {});
      sendError(res, e, tag);
    }
  });

  // ?fileId=<id> (optional): the file the caller saw; 409 when the line now has another (review P4).
  r.delete("/months/:period/:supplierId/file", EDIT, handle((req, res) => {
    const period = periodOr404(req.params.period);
    const supplierId = idOr404(req.params.supplierId);
    const q = req.query.fileId;
    let fileId;
    if (q !== undefined) {
      if (typeof q !== "string" || !/^[1-9]\d*$/.test(q) || !Number.isSafeInteger(Number(q))) {
        throw bad("fileId must be a positive whole number");
      }
      fileId = Number(q);
    }
    res.json(suppliers.detach(db, req, period, supplierId, fileId));
  }));

  r.patch("/:id", EDIT, handle((req, res) => {
    res.json(suppliers.update(db, req, idOr404(req.params.id), body(req)));
  }));

  return r.router;
}

module.exports = build;
