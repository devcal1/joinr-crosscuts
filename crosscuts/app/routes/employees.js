// The Employees page (0.2.28, docs/plans/employees-contracts.md section 3). Reading needs accounts.view,
// writing users.admin; the rules live in lib/employees.js. Static paths (/qual-types) come before the
// /:id routes. Uploads are shaped as routes/jobnotes.js: files.single stored the upload as <uuid>.part,
// and every way out either renames it (files.accept) or removes it before replying.
const fs = require("fs");
const db = require("../db");
const { defineRoutes } = require("../lib/routes");
const employees = require("../lib/employees");
const files = require("../lib/files");
const { bad, sendError } = require("../lib/httperror");

const r = defineRoutes("/api/employees");
const VIEW = "accounts.view";
const EDIT = "users.admin";

function handle(fn) {
  return (req, res) => {
    try {
      fn(req, res);
    } catch (e) {
      sendError(res, e, "[employees]");
    }
  };
}

// A route that may carry one uploaded file: fn(req, res, accepted|null) -> the JSON answer (and status).
function withUpload(required, check, fn) {
  return async (req, res) => {
    let accepted = null;
    try {
      if (check) check(req);
      if (req.file) accepted = await files.accept(req.file);
      else if (required) {
        throw bad("Choose a file");
      }
      const out = fn(req, accepted);
      accepted = null; // stored: it now belongs to the row
      res.status(out.status || 200).json(out.body);
    } catch (e) {
      if (accepted) files.discard(accepted);
      else if (req.file && req.file.path) await fs.promises.rm(req.file.path, { force: true }).catch(() => {});
      sendError(res, e, "[employees]");
    }
  };
}

// --- static paths first -----------------------------------------------------------------------

r.get("/qual-types", VIEW, handle((req, res) => {
  res.json({ types: employees.listTypes(db) });
}));

r.post("/qual-types", EDIT, handle((req, res) => {
  res.status(201).json(employees.addType(db, req, req.body));
}));

r.put("/qual-types/:tid", EDIT, handle((req, res) => {
  res.json(employees.updateType(db, req, req.params.tid, req.body));
}));

// --- the list and the file --------------------------------------------------------------------

// ?filter=current|attention|past (default current), ?q=
r.get("/", VIEW, handle((req, res) => {
  const filter = typeof req.query.filter === "string" ? req.query.filter : "current";
  const q = typeof req.query.q === "string" ? req.query.q : "";
  res.json({ employees: employees.list(db, { filter, q }) });
}));

r.post("/", EDIT, handle((req, res) => {
  const out = employees.create(db, req, req.body);
  res.status(201).json({ id: out.id });
}));

r.get("/:id", VIEW, handle((req, res) => {
  res.json(employees.getFile(db, req.params.id));
}));

r.put("/:id/details", EDIT, handle((req, res) => {
  res.json(employees.saveDetails(db, req, req.params.id, req.body));
}));

r.put("/:id/bank/:slot", EDIT, handle((req, res) => {
  res.json(employees.saveBank(db, req, req.params.id, req.params.slot, req.body));
}));

r.delete("/:id/bank/:slot", EDIT, handle((req, res) => {
  res.json(employees.removeBank(db, req, req.params.id, req.params.slot));
}));

r.post("/:id/reveal", VIEW, handle((req, res) => {
  const b = req.body && typeof req.body === "object" ? req.body : {};
  res.json(employees.reveal(db, req, req.params.id, b.field));
}));

r.post("/:id/print", VIEW, handle((req, res) => {
  res.json(employees.printFile(db, req, req.params.id));
}));

// --- qualifications ---------------------------------------------------------------------------

r.post(
  "/:id/quals",
  EDIT,
  files.single("file"),
  withUpload(false, (req) => employees.assertPerson(db, req.params.id), (req, accepted) => ({
    status: 201,
    body: employees.addQual(db, req, req.params.id, req.body, accepted),
  }))
);

r.put(
  "/:id/quals/:qid",
  EDIT,
  files.single("file"),
  withUpload(false, (req) => employees.assertPerson(db, req.params.id), (req, accepted) => ({
    body: employees.updateQual(db, req, req.params.id, req.params.qid, req.body, accepted),
  }))
);

r.delete("/:id/quals/:qid", EDIT, handle((req, res) => {
  employees.removeQual(db, req, req.params.id, req.params.qid);
  res.status(204).end();
}));

r.get("/:id/quals/:qid/file", VIEW, handle((req, res) => {
  files.send(res, employees.qualFileRow(db, req.params.id, req.params.qid));
}));

// --- the admin log (add only: no PUT or DELETE exists) ----------------------------------------

r.get("/:id/log", VIEW, handle((req, res) => {
  res.json({ entries: employees.listLog(db, req.params.id) });
}));

r.post("/:id/log", EDIT, handle((req, res) => {
  res.status(201).json(employees.addLog(db, req, req.params.id, req.body));
}));

// --- documents --------------------------------------------------------------------------------

r.get("/:id/documents", VIEW, handle((req, res) => {
  res.json({ documents: employees.listDocuments(db, req.params.id) });
}));

r.post(
  "/:id/documents",
  EDIT,
  files.single("file"),
  withUpload(true, (req) => employees.assertPerson(db, req.params.id), (req, accepted) => ({
    status: 201,
    body: employees.addDocument(db, req, req.params.id, req.body, accepted),
  }))
);

r.get("/:id/documents/:docId", VIEW, handle((req, res) => {
  files.send(res, employees.documentFileRow(db, req.params.id, req.params.docId));
}));

r.delete("/:id/documents/:docId", EDIT, handle((req, res) => {
  employees.removeDocument(db, req, req.params.id, req.params.docId);
  res.status(204).end();
}));

module.exports = r.router;
