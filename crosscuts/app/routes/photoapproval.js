// Photos > To approve (docs/plans/photo-approval-plan.md). Photos from End of shift and from a job's
// page wait here; only approved photos are in photo search. Tags, Finished or WIP and Delete use
// routes/photos.js.
const db = require("../db");
const audit = require("../lib/audit");
const settings = require("../lib/settings");
const tagger = require("../lib/phototagger");
const { defineRoutes } = require("../lib/routes");
const { can, bad, handler, sendError, notFound } = require("../lib/httperror");
const { nowIso } = require("../lib/time");

const r = defineRoutes("/api");
const handle = handler("[photo-approval]");
const REVIEWS = ["pending", "approved", "off_search"];
// For the tabs and the menu: {pending, offSearch}.
const counts = () =>
  db.prepare("SELECT COUNT(CASE review WHEN 'pending' THEN 1 END) AS pending, COUNT(CASE review WHEN 'off_search' THEN 1 END) AS offSearch FROM photos").get();
const background = () => tagger.run(db, { force: true }).catch((e) => console.error("[photo-tags] failed:", e && e.message ? e.message : e));

r.get("/photo-approval", "photos.admin", handle((req, res) => {
  const view = req.query.view === undefined ? "pending" : req.query.view;
  if (view !== "pending" && view !== "off_search") throw bad("view must be pending or off_search");
  const jobs = can(req, "jobs.view");
  const onIssue = new Set();
  for (const { photo_ids } of db.prepare("SELECT photo_ids FROM job_issues WHERE photo_ids IS NOT NULL").all()) {
    try {
      for (const id of JSON.parse(photo_ids)) onIssue.add(Number(id));
    } catch {
      // an unreadable list names no photo
    }
  }
  const photos = db
    .prepare(
      `SELECT p.*, j.name AS job_name, u.display_name AS by_name FROM photos p
         LEFT JOIN jobs j ON j.id = p.job_id LEFT JOIN users u ON u.id = p.uploaded_by
        WHERE p.review = ? ORDER BY p.created_at DESC, p.id DESC`
    )
    .all(view)
    .map((p) => ({
      id: p.id,
      url: `/photos/${p.filename}`,
      thumbUrl: `/photos/${p.thumb_filename}`,
      width: p.width,
      height: p.height,
      tags: p.tags,
      wip: p.wip === 1,
      source: p.source,
      tagState: p.tag_state,
      createdAt: p.created_at,
      by: p.by_name || null,
      onIssue: onIssue.has(p.id),
      ...(jobs ? { jobId: p.job_id, jobName: p.job_name } : {}),
    }));
  res.json({ photos, ...counts(), tagging: tagger.state(db) });
}));

r.get("/photo-approval/count", "photos.admin", handle((req, res) => {
  res.json(counts());
}));

// {ids, review}: approve, keep off search, or put back to waiting. Photos deleted meanwhile are skipped.
r.post("/photo-approval/review", "photos.admin", handle((req, res) => {
  const { ids, review } = req.body || {};
  if (!REVIEWS.includes(review)) throw bad("review must be pending, approved or off_search");
  if (!Array.isArray(ids) || !ids.length || ids.length > 500 || !ids.every((n) => Number.isSafeInteger(n) && n > 0)) {
    throw bad("ids must be a list of 1 to 500 photos");
  }
  const changed = [];
  db.transaction(() => {
    for (const id of new Set(ids)) {
      const row = db.prepare("SELECT review FROM photos WHERE id = ?").get(id);
      if (!row || row.review === review) continue;
      db.prepare("UPDATE photos SET review = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ?").run(review, req.user.id, nowIso(), id);
      audit.log(req, { action: "photo.review", entityType: "photo", entityId: id, before: { review: row.review }, after: { review } });
      changed.push(id);
    }
  })();
  res.json({ changed, ...counts() });
}));

// Ask the tagging machine again for a photo it failed on.
r.post("/photo-approval/:id/retry", "photos.admin", handle((req, res) => {
  const id = Number(req.params.id);
  const done = db.prepare("UPDATE photos SET tag_state = 'waiting', tag_tries = 0 WHERE id = ? AND tag_state = 'failed'").run(id);
  if (!done.changes) throw notFound();
  background();
  res.json({ ok: true });
}));

const llm = () => ({ url: tagger.getUrl(db), model: tagger.getModel(db) });

r.get("/photo-approval/settings", "users.admin", handle((req, res) => {
  res.json(llm());
}));

// {url, model}: saves, then says whether the server can reach the machine.
r.put("/photo-approval/settings", "users.admin", async (req, res) => {
  try {
    const body = req.body || {};
    const url = tagger.cleanUrl(body.url === undefined ? null : body.url);
    const model = tagger.cleanModel(body.model);
    db.transaction(() => {
      settings.set(db, "photos.llm_url", url, req);
      settings.set(db, "photos.llm_model", model, req);
    })();
    const result = url ? await tagger.check(url, model) : { ok: true, message: "Automatic tagging is off." };
    if (url && result.ok) background();
    res.json({ ...llm(), ...result });
  } catch (e) {
    sendError(res, e, "[photo-approval]");
  }
});

module.exports = r.router;
