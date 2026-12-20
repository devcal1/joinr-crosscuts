// The Employees page (0.2.28, docs/plans/employees-contracts.md section 3). Reading needs accounts.view,
// writing users.admin as well; the rules live in lib/employees.js. Static paths (/qual-types) come before the
// /:id routes. Uploads are shaped as routes/jobnotes.js: files.single stored the upload as <uuid>.part,
// and every way out either renames it (files.accept) or removes it before replying.
const fs = require("fs");
const db = require("../db");
const { defineRoutes } = require("../lib/routes");
const employees = require("../lib/employees");
const employeemerge = require("../lib/employeemerge");
const { rowToWorker } = require("../lib/schedule");
const files = require("../lib/files");
const { bad, sendError, handler } = require("../lib/httperror");

const routes = defineRoutes("/api/employees");
const VIEW = "accounts.view";
const EDIT = "users.admin";

// 0.2.61 (docs/plans/simplify-plan.md, piece 7): People also opens for a login that holds only users.admin
// (to manage logins). Every write here answers with, or is about, an employee's file, so it needs
// accounts.view too: such a login gets no employee data from any route on this file.
function alsoView(req, res, next) {
  if (!req.user.perms.has(VIEW)) return res.status(403).json({ error: "Forbidden" });
  next();
}
const r = { router: routes.router };
for (const m of ["get", "post", "put", "delete"]) {
  r[m] = (path, access, ...handlers) => routes[m](path, access, ...(access === VIEW ? [] : [alsoView]), ...handlers);
}

const handle = handler("[employees]");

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

// 0.2.34 (docs/plans/employee-merge-plan.md): look-alike names for the Add dialog, the Possible
// duplicates section and its "Not the same person".
r.get("/lookalike", VIEW, handle((req, res) => {
  const q = req.query || {};
  res.json({ matches: employeemerge.lookalike(db, { firstName: q.firstName, surname: q.surname }) });
}));

r.get("/duplicates", EDIT, handle((req, res) => {
  res.json({ duplicates: employeemerge.duplicates(db) });
}));

r.post("/not-duplicate", EDIT, handle((req, res) => {
  const b = req.body && typeof req.body === "object" ? req.body : {};
  if (b.a == null || b.b == null) throw bad("a and b (the two people) are required");
  res.json(employeemerge.notDuplicate(db, req, b.a, b.b));
}));

// --- the list and the file --------------------------------------------------------------------

// ?filter=current|attention|past|archived (default current), ?q=
r.get("/", VIEW, handle((req, res) => {
  const filter = typeof req.query.filter === "string" ? req.query.filter : "current";
  const q = typeof req.query.q === "string" ? req.query.q : "";
  res.json({ employees: employees.list(db, { filter, q }) });
}));

// {workerId} | {firstName, surname, onBoard?}: {id, workerId, worker} (worker: the board worker, or null).
r.post("/", EDIT, handle((req, res) => {
  const out = employees.create(db, req, req.body);
  const w = out.workerId == null ? null : db.prepare("SELECT * FROM workers WHERE id = ?").get(out.workerId);
  res.status(201).json({ id: out.id, workerId: out.workerId, worker: w ? rowToWorker(w) : null });
}));

r.get("/:id", VIEW, handle((req, res) => {
  res.json(employees.getFile(db, req.params.id));
}));

// Merge this file (the duplicate) into another (?into= / {into}: the file to keep). The merge writes a
// backup first, and only once the preview says it can go ahead.
r.get("/:id/merge-preview", EDIT, handle((req, res) => {
  res.json(employeemerge.preview(db, req.params.id, String(req.query.into || "")));
}));

r.post("/:id/merge", EDIT, handle((req, res) => {
  const b = req.body && typeof req.body === "object" ? req.body : {};
  if (b.into === undefined || b.into === null || b.into === "") throw bad("into (the file to keep) is required");
  const pv = employeemerge.preview(db, req.params.id, String(b.into));
  if (!pv.ok) return res.status(409).json({ error: pv.clashes.join(" ") });
  employeemerge.backup(db);
  res.json(employeemerge.merge(db, req, req.params.id, String(b.into)));
}));

r.post("/:id/archive", EDIT, handle((req, res) => {
  res.json(employeemerge.archive(db, req, req.params.id));
}));

r.post("/:id/restore", EDIT, handle((req, res) => {
  res.json(employeemerge.restore(db, req, req.params.id));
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
