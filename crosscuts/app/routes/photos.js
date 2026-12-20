const path = require("path");
const fs = require("fs");
const db = require("../db");
const { UPLOADS_DIR } = require("../lib/config");
const photostore = require("../lib/photostore");
const { suggestTagsForImage } = require("../lib/gemini");
const { defineRoutes } = require("../lib/routes");
const audit = require("../lib/audit");
const { HttpError, can, bad, forbidden, notFound, sendError } = require("../lib/httperror");
const { splitTags, normaliseTags, countTags } = require("../lib/tags");

const r = defineRoutes("/api");

// The upload limits (JPEG, PNG, WebP, 25 MB) and the storing step are in lib/photostore.js. Kept in
// sync by hand with ALLOWED_EXT/MAX_BULK_FILE_BYTES in public/admin.js — those are a client-side
// pre-filter for a better UX, this is the real check.
const upload = photostore.upload;
const suggestUpload = photostore.memoryUpload;

// Every photo query joins jobs, so toPhoto can name the job without a second query.
const SELECT_PHOTO = "SELECT p.*, j.name AS job_name FROM photos p LEFT JOIN jobs j ON j.id = p.job_id";

function selectPhoto(id) {
  return db.prepare(`${SELECT_PHOTO} WHERE p.id = ?`).get(id);
}

// The one place a photo becomes JSON. jobId and jobName are for jobs.view
// holders only: for everyone else (the showroom) the keys are absent, not null,
// so the response is exactly what it was before M3 (trap 7).
function toPhoto(req, row) {
  const out = {
    id: row.id,
    url: `/photos/${row.filename}`,
    thumbUrl: `/photos/${row.thumb_filename}`,
    width: row.width,
    height: row.height,
    tags: row.tags,
    wip: row.wip === 1,
    createdAt: row.created_at,
  };
  if (can(req, "jobs.view")) {
    out.jobId = row.job_id == null ? null : row.job_id;
    out.jobName = row.job_name == null ? null : row.job_name;
    out.review = row.review;
  }
  return out;
}

function handle(label, fn) {
  return (req, res) => {
    try {
      fn(req, res);
    } catch (e) {
      sendError(res, e, label);
    }
  };
}

function jobExists(id) {
  return !!db.prepare("SELECT 1 FROM jobs WHERE id = ?").get(id);
}

// Positive integer from a query/form string ("12"), or null.
function parseId(value) {
  const s = typeof value === "string" ? value.trim() : "";
  if (!/^\d{1,15}$/.test(s)) return null;
  const n = Number(s);
  return n > 0 ? n : null;
}

// Without jobId this is the photo library: approved photos only, for everyone. A job lists all of its own.
r.get("/photos", ["photos.search", "photos.admin"], handle("[photos]", (req, res) => {
  let jobId = null;
  if (req.query.jobId !== undefined) {
    if (!can(req, "jobs.view")) throw forbidden();
    jobId = parseId(req.query.jobId);
    if (jobId === null) throw bad("jobId must be a positive integer");
  }
  const rows =
    jobId === null
      ? db.prepare(`${SELECT_PHOTO} WHERE p.review = 'approved' ORDER BY p.created_at DESC, p.id DESC`).all()
      : db.prepare(`${SELECT_PHOTO} WHERE p.job_id = ? ORDER BY p.created_at DESC, p.id DESC`).all(jobId);
  res.json(rows.map((row) => toPhoto(req, row)));
}));

// Counted over every approved photo on every call, so the numbers are never stale.
r.get("/photos/tags", ["photos.search", "photos.admin"], handle("[photos]", (req, res) => {
  res.json(countTags(db.prepare("SELECT tags FROM photos WHERE review = 'approved'").all()));
}));

r.post("/photos", "photos.admin", (req, res) => {
  upload.array("photos", 100)(req, res, async (err) => {
    if (err) {
      res.status(400).json({ error: err.message });
      return;
    }
    const files = req.files || [];
    const discard = () => {
      for (const file of files) fs.rmSync(file.path, { force: true });
    };
    try {
      if (files.length === 0) {
        res.status(400).json({ error: "No files uploaded" });
        return;
      }

      // The job is checked before any file is processed; on a refusal the
      // files multer already wrote are removed.
      let jobId = null;
      const rawJob = typeof req.body.jobId === "string" ? req.body.jobId.trim() : "";
      if (rawJob !== "") {
        if (!can(req, "jobs.view")) throw forbidden();
        jobId = parseId(rawJob);
        if (jobId === null || !jobExists(jobId)) throw bad("No such job");
      }
      const tags = normaliseTags(req.body.tags);
      const rawWip = req.body.wip === undefined ? "0" : req.body.wip;
      if (rawWip !== "0" && rawWip !== "1") throw bad("wip must be 0 or 1");

      // From the job page: a WIP photo that waits for approval (Todd, 2026-12-19).
      const source = req.body.source === undefined ? null : req.body.source;
      if (source !== null && (source !== "job" || jobId === null)) throw bad("source must be job, with a jobId");

      const stored = await photostore.store(db, req, files, { tags, jobId, wip: source === "job" || rawWip === "1", source });
      const created = stored.created.map((id) => toPhoto(req, selectPhoto(id)));
      const failed = stored.failed;
      res.status(created.length > 0 ? 201 : 500).json({ created, failed });
    } catch (e) {
      discard();
      sendError(res, e, "[photos]");
    }
  });
});

r.post("/suggest-tags", "photos.admin", (req, res) => {
  suggestUpload.single("photo")(req, res, async (err) => {
    if (err) {
      res.status(400).json({ error: err.message });
      return;
    }
    if (!req.file) {
      res.status(400).json({ error: "No photo uploaded" });
      return;
    }
    try {
      const tags = await suggestTagsForImage(req.file.buffer, req.file.mimetype);
      res.json({ tags });
    } catch (e) {
      if (e.code === "NOT_CONFIGURED") {
        res.status(501).json({ error: e.message, code: e.code });
        return;
      }
      console.error("Tag suggestion failed:", e);
      res.status(502).json({ error: `Tag suggestion failed: ${e.message}` });
    }
  });
});

// The checks shared by one photo (PATCH) and many (bulk).
function readJobId(req, value) {
  if (!can(req, "jobs.view")) throw forbidden();
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) throw bad("jobId must be a positive integer or null");
  if (!jobExists(value)) throw bad("No such job");
  return value;
}

function readWip(value) {
  if (typeof value !== "boolean") throw bad("wip must be true or false");
  return value ? 1 : 0;
}

// Saves what differs from `row`, with one audit row per kind of change. Call it inside a transaction.
// It never touches review: a waiting or kept-off photo stays so. True when anything changed.
function savePhoto(req, row, { tags = row.tags, jobId = row.job_id, wip = row.wip, keepTagging = false }) {
  const id = row.id;
  const tagsChanged = tags !== row.tags;
  const jobChanged = jobId !== row.job_id;
  const wipChanged = wip !== row.wip;
  if (!tagsChanged && !jobChanged && !wipChanged) return false;
  db.prepare("UPDATE photos SET tags = ?, job_id = ?, wip = ? WHERE id = ?").run(tags, jobId, wip, id);
  if (tagsChanged) {
    // Typed tags win: the tagging machine isn't asked for this photo any more. One tag added to many photos
    // (keepTagging) isn't a photo's full tags, so those still get theirs, added to it (lib/phototagger.js).
    if (!keepTagging) db.prepare("UPDATE photos SET tag_state = 'done' WHERE id = ? AND tag_state IS NOT NULL").run(id);
    audit.log(req, {
      action: "photo.tags",
      entityType: "photo",
      entityId: id,
      before: { tags: row.tags },
      after: { tags },
    });
  }
  if (jobChanged) {
    audit.log(req, {
      action: "photo.link",
      entityType: "photo",
      entityId: id,
      before: { jobId: row.job_id },
      after: { jobId },
    });
  }
  if (wipChanged) {
    audit.log(req, {
      action: "photo.wip",
      entityType: "photo",
      entityId: id,
      before: { wip: row.wip === 1 },
      after: { wip: wip === 1 },
    });
  }
  return true;
}

r.patch("/photos/:id", "photos.admin", handle("[photos]", (req, res) => {
  const id = Number(req.params.id);
  const row = selectPhoto(id);
  if (!row) throw notFound();
  const body = req.body || {};
  const next = {};
  if (body.tags !== undefined) {
    if (typeof body.tags !== "string" && !Array.isArray(body.tags)) throw bad("tags must be a string");
    next.tags = normaliseTags(body.tags);
  }
  if (body.jobId !== undefined) next.jobId = readJobId(req, body.jobId);
  if (body.wip !== undefined) next.wip = readWip(body.wip);
  db.transaction(() => savePhoto(req, row, next))();
  res.json(toPhoto(req, selectPhoto(id)));
}));

// {ids, set}: one change to many photos (simplify-plan.md, piece A), all or nothing. `set` holds exactly
// one of wip, addTag or jobId. Answers how many changed, and every photo asked about as it now is.
// Keeping many off search is POST /photo-approval/review (routes/photoapproval.js).
const MAX_BULK = 500; // BULK_SIZE in public/admin.js sends no more than this at a time
const BULK_KEYS = ["wip", "addTag", "jobId"];
const GONE = "Some of these photos have been deleted, so none of them were changed. Reload the page and try again.";

// The photos a bulk request names, each once.
function readIds(body) {
  const ids = body && body.ids;
  if (!Array.isArray(ids) || !ids.length || ids.length > MAX_BULK || !ids.every((n) => Number.isSafeInteger(n) && n > 0)) {
    throw bad(`ids must be a list of 1 to ${MAX_BULK} photos`);
  }
  return [...new Set(ids)];
}

r.post("/photos/bulk", "photos.admin", handle("[photos]", (req, res) => {
  const unique = readIds(req.body);
  const { set } = req.body;
  const keys = set && typeof set === "object" ? Object.keys(set) : [];
  if (keys.length !== 1 || !BULK_KEYS.includes(keys[0])) throw bad("set must hold exactly one of wip, addTag or jobId");

  const next = {};
  let addTags = null;
  if (keys[0] === "wip") next.wip = readWip(set.wip);
  else if (keys[0] === "jobId") next.jobId = readJobId(req, set.jobId);
  else {
    addTags = typeof set.addTag === "string" ? splitTags(set.addTag) : [];
    if (!addTags.length) throw bad("addTag must be a tag");
  }

  let changed = 0;
  db.transaction(() => {
    for (const id of unique) {
      const row = selectPhoto(id);
      if (!row) throw new HttpError(404, GONE);
      const own = addTags ? { tags: normaliseTags([row.tags, ...addTags]), keepTagging: true } : next;
      if (savePhoto(req, row, own)) changed += 1;
    }
  })();
  res.json({ changed, photos: unique.map((id) => toPhoto(req, selectPhoto(id))) });
}));

// Deletes photos, or none of them when one is missing (`missing` makes the error).
// Rows first, files second: if a row delete fails the gallery keeps working entries, whereas files-first
// would leave broken tiles behind. Each audit row goes in the same transaction, ahead of its delete.
function deletePhotos(req, ids, missing) {
  const files = [];
  db.transaction(() => {
    for (const id of ids) {
      const row = db.prepare("SELECT * FROM photos WHERE id = ?").get(id);
      if (!row) throw missing();
      audit.log(req, {
        action: "photo.delete",
        entityType: "photo",
        entityId: id,
        before: { filename: row.filename, thumbFilename: row.thumb_filename, tags: row.tags, jobId: row.job_id, wip: row.wip === 1 },
      });
      db.prepare("DELETE FROM photos WHERE id = ?").run(id);
      files.push(row.filename, row.thumb_filename);
    }
  })();
  for (const filename of files) fs.rm(path.join(UPLOADS_DIR, filename), { force: true }, () => {});
}

r.delete("/photos/:id", "photos.admin", handle("[photos]", (req, res) => {
  deletePhotos(req, [Number(req.params.id)], notFound);
  res.status(204).end();
}));

// {ids}: deletes many photos for good, all or nothing (simplify-plan.md, piece 6). The page asks first.
r.post("/photos/bulk-delete", "photos.admin", handle("[photos]", (req, res) => {
  const ids = readIds(req.body);
  deletePhotos(req, ids, () => new HttpError(404, GONE));
  res.json({ deleted: ids.length });
}));

module.exports = r.router;
