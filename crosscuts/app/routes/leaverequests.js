// Plan leave: /api/leave-requests. A person's own requests are open to any login; the waiting list is
// leave.edit, and only the owner decides (checked in lib/leaverequests.js, where every rule lives).
const db = require("../db");
const { defineRoutes } = require("../lib/routes");
const requests = require("../lib/leaverequests");
const { notFound, handler } = require("../lib/httperror");

const r = defineRoutes("/api/leave-requests");
const handle = handler("[leave-requests]");

function idOr404(req) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw notFound();
  return id;
}

r.get("/mine", "login", handle((req, res) => {
  res.json(requests.mine(db, req));
}));

r.post("/", "login", handle((req, res) => {
  res.status(201).json(requests.apply(db, req, req.body));
}));

r.delete("/:id", "login", handle((req, res) => {
  requests.withdraw(db, req, idOr404(req));
  res.status(204).end();
}));

r.get("/", "leave.edit", handle((req, res) => {
  res.json({ requests: requests.pending(db), canDecide: !!req.user.isOwner });
}));

r.post("/:id/decide", "leave.edit", handle((req, res) => {
  res.json(requests.decide(db, req, idOr404(req), req.body));
}));

module.exports = r.router;
