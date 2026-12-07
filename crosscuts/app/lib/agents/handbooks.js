// Department handbooks (0.2.38, docs/plans/agents-contracts.md sections 5 and 7): the reference text a
// helper reads before every answer. Only the owner edits them (Todd 2026-12-07); every save keeps the
// previous text as a version.
const audit = require("../audit");
const { bad, notFound } = require("../httperror");

// Release 1.1: the Ordering helper also reads the Projects handbook (Todd 2026-12-07).
const DEPTS = ["ordering", "projects"];
const BODY_MAX = 30000;

function deptOr404(dept) {
  if (!DEPTS.includes(dept)) throw notFound();
  return dept;
}

function userId(req) {
  return req && req.user && req.user.id != null ? req.user.id : null;
}

function get(db, dept) {
  deptOr404(dept);
  const row = db
    .prepare(
      `SELECT h.body, h.updated_at, u.display_name AS name, u.username
         FROM agent_handbooks h LEFT JOIN users u ON u.id = h.updated_by WHERE h.dept = ?`
    )
    .get(dept);
  if (!row) return { dept, body: "", updatedAt: null, updatedBy: null };
  return { dept, body: row.body, updatedAt: row.updated_at, updatedBy: row.name || row.username || null };
}

function bodyText(db, dept) {
  const row = db.prepare("SELECT body FROM agent_handbooks WHERE dept = ?").get(dept);
  return row ? row.body : "";
}

function saveVersion(db, dept, body, req) {
  db.prepare("INSERT INTO agent_handbook_versions (dept, body, saved_by, saved_at) VALUES (?, ?, ?, ?)").run(
    dept,
    body,
    userId(req),
    new Date().toISOString()
  );
}

function put(db, req, dept, input) {
  deptOr404(dept);
  const b = input && typeof input === "object" && !Array.isArray(input) ? input : null;
  if (!b) throw bad("JSON body required");
  if (typeof b.body !== "string") throw bad("body must be text");
  const body = b.body.replace(/\r\n/g, "\n");
  if (!body.trim()) throw bad("The handbook can't be empty");
  if (body.length > BODY_MAX) throw bad(`The handbook can be at most ${BODY_MAX} characters`);
  db.transaction(() => {
    const before = bodyText(db, dept);
    if (before === body) return;
    if (before) saveVersion(db, dept, before, req);
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO agent_handbooks (dept, body, updated_by, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(dept) DO UPDATE SET body = excluded.body, updated_by = excluded.updated_by, updated_at = excluded.updated_at`
    ).run(dept, body, userId(req), now);
    audit.log(req, {
      action: "agent.handbook.save",
      entityType: "agent_handbook",
      entityId: dept,
      before: { length: before.length },
      after: { length: body.length },
    });
  })();
  return get(db, dept);
}

function versions(db, dept) {
  deptOr404(dept);
  return db
    .prepare(
      `SELECT v.id, v.saved_at, length(v.body) AS length, u.display_name AS name, u.username
         FROM agent_handbook_versions v LEFT JOIN users u ON u.id = v.saved_by
        WHERE v.dept = ? ORDER BY v.id DESC LIMIT 100`
    )
    .all(dept)
    .map((r) => ({ id: r.id, savedAt: r.saved_at, length: r.length, savedBy: r.name || r.username || null }));
}

function restore(db, req, dept, versionId) {
  deptOr404(dept);
  const v = db.prepare("SELECT body FROM agent_handbook_versions WHERE id = ? AND dept = ?").get(versionId, dept);
  if (!v) throw notFound();
  const out = put(db, req, dept, { body: v.body });
  audit.log(req, { action: "agent.handbook.restore", entityType: "agent_handbook", entityId: dept, after: { versionId } });
  return out;
}

module.exports = { DEPTS, BODY_MAX, get, bodyText, put, versions, restore };
