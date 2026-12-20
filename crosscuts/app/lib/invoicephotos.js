// Photos attached to an invoice email (docs/plans/photo-approval-plan.md, stage 3): the job's own
// photos, chosen by the sender. The client gets JPEG copies of at most 1600 px with no metadata
// (so no location); the stored photo is never changed or sent.
const path = require("path");
const sharp = require("sharp");
const { UPLOADS_DIR } = require("./config");
const { bad, conflict } = require("./httperror");

const MAX_PHOTOS = 10;
const MAX_TOTAL_BYTES = 15 * 1024 * 1024;

// The email body's photoIds -> a list of different ids ([] for none). Throws 400.
function parseIds(v) {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || !v.every((n) => Number.isSafeInteger(n) && n > 0)) throw bad("photoIds must be a list of photos");
  const ids = [...new Set(v)];
  if (ids.length > MAX_PHOTOS) throw bad(`At most ${MAX_PHOTOS} photos can go with an invoice`);
  return ids;
}

// The job's photos for the Send dialog, newest first.
function list(db, jobId) {
  return db
    .prepare("SELECT id, thumb_filename, tags, wip FROM photos WHERE job_id = ? ORDER BY created_at DESC, id DESC")
    .all(jobId)
    .map((p) => ({ id: p.id, thumbUrl: `/photos/${p.thumb_filename}`, tags: p.tags, wip: p.wip === 1 }));
}

// [{filename, content}] in the order chosen. Throws 409 when one has left the job or they are too big.
async function attachments(db, jobId, ids) {
  const out = [];
  let total = 0;
  for (const id of ids) {
    const p = db.prepare("SELECT filename FROM photos WHERE id = ? AND job_id = ?").get(id, jobId);
    if (!p) throw conflict("One of the photos is no longer on this job. Close this window and open it again. Nothing was sent.");
    let content;
    try {
      content = await sharp(path.join(UPLOADS_DIR, p.filename))
        .rotate()
        .resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true })
        .flatten({ background: "#ffffff" })
        .jpeg({ quality: 82 })
        .toBuffer();
    } catch (e) {
      console.error(`[invoice-email] photo ${id}:`, e && e.message ? e.message : e);
      throw conflict("One of the photos couldn't be read. Take it off and send again. Nothing was sent.");
    }
    total += content.length;
    if (total > MAX_TOTAL_BYTES) throw conflict("Those photos are too big to email together (15 MB at most). Take some off. Nothing was sent.");
    out.push({ filename: `Photo-${out.length + 1}.jpg`, content });
  }
  return out;
}

module.exports = { MAX_PHOTOS, parseIds, list, attachments };
