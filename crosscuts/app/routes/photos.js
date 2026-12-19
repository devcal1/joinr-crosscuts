const path = require("path");
const fs = require("fs");
const db = require("../db");
const { UPLOADS_DIR } = require("../lib/config");
const photostore = require("../lib/photostore");
const { suggestTagsForImage } = require("../lib/gemini");
const { defineRoutes } = require("../lib/routes");
const audit = require("../lib/audit");
const { can, bad, forbidden, notFound, sendError } = require("../lib/httperror");
const { normaliseTags, countTags } = require("../lib/tags");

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

r.patch("/photos/:id", "photos.admin", handle("[photos]", (req, res) => {
  const id = Number(req.params.id);
  const row = selectPhoto(id);
  if (!row) throw notFound();
  const body = req.body || {};

  let tags = row.tags;
  if (body.tags !== undefined) {
    if (typeof body.tags !== "string" && !Array.isArray(body.tags)) throw bad("tags must be a string");
    tags = normaliseTags(body.tags);
  }

  let jobId = row.job_id;
  if (body.jobId !== undefined) {
    if (!can(req, "jobs.view")) throw forbidden();
    if (body.jobId === null) {
      jobId = null;
    } else {
      const n = body.jobId;
      if (typeof n !== "number" || !Number.isInteger(n) || n <= 0) throw bad("jobId must be a positive integer or null");
      if (!jobExists(n)) throw bad("No such job");
      jobId = n;
    }
  }

  let wip = row.wip;
  if (body.wip !== undefined) {
    if (typeof body.wip !== "boolean") throw bad("wip must be true or false");
    wip = body.wip ? 1 : 0;
  }

  const tagsChanged = tags !== row.tags;
  const jobChanged = jobId !== row.job_id;
  const wipChanged = wip !== row.wip;
  if (tagsChanged || jobChanged || wipChanged) {
    db.transaction(() => {
      db.prepare("UPDATE photos SET tags = ?, job_id = ?, wip = ? WHERE id = ?").run(tags, jobId, wip, id);
      if (tagsChanged) {
        // Typed tags win: the tagging machine isn't asked for this photo any more.
        db.prepare("UPDATE photos SET tag_state = 'done' WHERE id = ? AND tag_state IS NOT NULL").run(id);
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
    })();
  }
  res.json(toPhoto(req, selectPhoto(id)));
}));

r.delete("/photos/:id", "photos.admin", handle("[photos]", (req, res) => {
  const id = Number(req.params.id);
  const row = db.prepare("SELECT * FROM photos WHERE id = ?").get(id);
  if (!row) throw notFound();
  // Row first, files second: if the row delete fails the gallery keeps a
  // working entry, whereas files-first would leave a broken tile behind.
  // The audit row goes in the same transaction, ahead of the delete.
  db.transaction(() => {
    audit.log(req, {
      action: "photo.delete",
      entityType: "photo",
      entityId: id,
      before: { filename: row.filename, thumbFilename: row.thumb_filename, tags: row.tags, jobId: row.job_id, wip: row.wip === 1 },
    });
    db.prepare("DELETE FROM photos WHERE id = ?").run(id);
  })();
  for (const filename of [row.filename, row.thumb_filename]) {
    const filePath = path.join(UPLOADS_DIR, filename);
    fs.rm(filePath, { force: true }, () => {});
  }
  res.status(204).end();
}));

module.exports = r.router;
