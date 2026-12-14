// Admin > Documents (0.2.48, docs/plans/documents-plan.md). Every route is accounts.view. Logic in
// lib/documents.js; the file itself is served only by GET /api/files/:id (routes/files.js).
const db = require("../db");
const { defineRoutes } = require("../lib/routes");
const files = require("../lib/files");
const documents = require("../lib/documents");
const { bad, notFound, sendError } = require("../lib/httperror");

const r = defineRoutes("/api/documents");
const KEY = "accounts.view";

function handle(fn) {
  return async (req, res) => {
    try {
      await fn(req, res);
    } catch (e) {
      sendError(res, e, "[documents]");
    }
  };
}
function idOr404(req) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) throw notFound();
  return id;
}
function jsonBody(req) {
  const b = req.body;
  if (!b || typeof b !== "object" || Array.isArray(b)) throw bad("JSON body required");
  return b;
}

r.get("/", KEY, handle((req, res) => {
  res.json(documents.list(db));
}));

// Folders
r.post("/folders", KEY, handle((req, res) => {
  res.status(201).json(documents.createFolder(db, req, jsonBody(req)));
}));
r.patch("/folders/:id", KEY, handle((req, res) => {
  res.json(documents.renameFolder(db, req, idOr404(req), jsonBody(req)));
}));
r.delete("/folders/:id", KEY, handle((req, res) => {
  documents.removeFolder(db, req, idOr404(req));
  res.status(204).end();
}));

// Documents
r.post("/", KEY, files.single("file"), handle(async (req, res) => {
  const accepted = await files.accept(req.file); // 400 and the temp file removed when refused
  let doc;
  try {
    doc = documents.create(db, req, req.body || {}, accepted);
  } catch (e) {
    files.discard(accepted);
    throw e;
  }
  res.status(201).json(doc);
}));
r.patch("/:id", KEY, handle((req, res) => {
  res.json(documents.update(db, req, idOr404(req), jsonBody(req)));
}));
r.post("/:id/file", KEY, files.single("file"), handle(async (req, res) => {
  const id = idOr404(req);
  const accepted = await files.accept(req.file);
  let doc;
  try {
    doc = documents.replaceFile(db, req, id, accepted);
  } catch (e) {
    files.discard(accepted);
    throw e;
  }
  res.json(doc);
}));
r.delete("/:id", KEY, handle((req, res) => {
  documents.remove(db, req, idOr404(req));
  res.status(204).end();
}));

module.exports = r.router;
