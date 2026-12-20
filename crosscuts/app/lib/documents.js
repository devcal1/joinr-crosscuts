// Admin > Documents (0.2.48, docs/plans/documents-plan.md): admin files kept in user-made folders
// (one level), each document with an optional expiry date. A document is one row in
// `admin_documents` plus one private file (lib/files.js). Everything (view, download, upload, edit,
// remove) needs `accounts.view`. Removal is soft and also removes the file, so GET /api/files/:id
// answers 404 afterwards. An expiry within 30 days, or already past, bells once per expiry date
// (`alerted_for_expiry`) to the uploader and every enabled admin (bellExpiries).
const audit = require("./audit");
const files = require("./files");
const notify = require("./notify");
const { bad, notFound } = require("./httperror");
const { DATE_RE, sydneyToday, parseDateUTC, formatDateUTC, nowIso } = require("./time");

const FOLDER_MAX = 100;
const TITLE_MAX = 200;
const NOTES_MAX = 2000;
const SOON_DAYS = 30;

function validDate(s) {
  return typeof s === "string" && DATE_RE.test(s) && formatDateUTC(parseDateUTC(s)) === s;
}
function daysBetween(a, b) {
  return Math.round((parseDateUTC(b).getTime() - parseDateUTC(a).getTime()) / 86400000);
}
function str(v, what) {
  if (typeof v !== "string") throw bad(`${what} must be text`);
  return v;
}

// ---------------------------------------------------------------- folders
function checkFolderName(v) {
  const name = str(v, "Folder name").trim();
  if (!name) throw bad("Folder name is required");
  if (name.length > FOLDER_MAX) throw bad(`Folder name must be at most ${FOLDER_MAX} characters`);
  return name;
}
function liveFolder(db, id) {
  return db.prepare("SELECT * FROM doc_folders WHERE id = ? AND removed_at IS NULL").get(id);
}
function nameTaken(db, name, exceptId) {
  const r = db
    .prepare("SELECT id FROM doc_folders WHERE lower(name) = lower(?) AND removed_at IS NULL AND id IS NOT ?")
    .get(name, exceptId == null ? null : exceptId);
  return !!r;
}

function createFolder(db, req, body) {
  const name = checkFolderName((body || {}).name);
  return db.transaction(() => {
    if (nameTaken(db, name)) throw bad("A folder with that name already exists");
    const info = db.prepare("INSERT INTO doc_folders (name, created_by, created_at) VALUES (?, ?, ?)").run(name, req.user.id, nowIso());
    const id = Number(info.lastInsertRowid);
    audit.log(req, { action: "doc_folder.create", entityType: "doc_folder", entityId: id, after: { name } });
    return { id, name };
  })();
}

function renameFolder(db, req, id, body) {
  const name = checkFolderName((body || {}).name);
  return db.transaction(() => {
    const row = liveFolder(db, id);
    if (!row) throw notFound();
    if (nameTaken(db, name, id)) throw bad("A folder with that name already exists");
    if (name !== row.name) {
      db.prepare("UPDATE doc_folders SET name = ? WHERE id = ?").run(name, id);
      audit.log(req, { action: "doc_folder.rename", entityType: "doc_folder", entityId: id, before: { name: row.name }, after: { name } });
    }
    return { id, name };
  })();
}

function removeFolder(db, req, id) {
  db.transaction(() => {
    const row = liveFolder(db, id);
    if (!row) throw notFound();
    const n = db.prepare("SELECT COUNT(*) AS n FROM admin_documents WHERE folder_id = ? AND removed_at IS NULL").get(id).n;
    if (n > 0) {
      throw bad(`This folder still has ${n} ${n === 1 ? "document" : "documents"}. Move or remove ${n === 1 ? "it" : "them"} first.`);
    }
    db.prepare("UPDATE doc_folders SET removed_at = ?, removed_by = ? WHERE id = ?").run(nowIso(), req.user.id, id);
    audit.log(req, { action: "doc_folder.remove", entityType: "doc_folder", entityId: id, before: { name: row.name } });
  })();
}

// ---------------------------------------------------------------- documents
const SELECT_DOC = `SELECT d.*, u.display_name AS uploaded_by_name,
    f.id AS f_id, f.original_name AS f_original_name, f.size AS f_size, f.mime AS f_mime,
    f.uploaded_by AS f_uploaded_by, f.uploaded_at AS f_uploaded_at, fu.display_name AS f_uploaded_by_name
  FROM admin_documents d
  JOIN files f ON f.id = d.file_id
  LEFT JOIN users u ON u.id = d.uploaded_by
  LEFT JOIN users fu ON fu.id = f.uploaded_by`;

// none: no expiry; ok: more than 30 days off; soon: within 30 days (today included); out: past.
function expiryState(expiry, today) {
  if (!expiry) return { state: "none", days: null };
  const days = daysBetween(today, expiry);
  return { state: days < 0 ? "out" : days <= SOON_DAYS ? "soon" : "ok", days };
}

function present(row, today) {
  const st = expiryState(row.expiry, today);
  return {
    id: row.id,
    folderId: row.folder_id,
    title: row.title,
    notes: row.notes,
    expiry: row.expiry,
    expiryState: st.state,
    expiryDays: st.days,
    file: files.toFile({
      id: row.f_id,
      original_name: row.f_original_name,
      size: row.f_size,
      mime: row.f_mime,
      uploaded_at: row.f_uploaded_at,
      uploaded_by: row.f_uploaded_by,
      uploaded_by_name: row.f_uploaded_by_name,
    }),
    uploadedBy: row.uploaded_by == null ? null : { id: row.uploaded_by, name: row.uploaded_by_name || "Unknown" },
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function loadLive(db, id) {
  return db.prepare(`${SELECT_DOC} WHERE d.id = ? AND d.removed_at IS NULL`).get(id);
}

function checkTitle(v) {
  const title = str(v, "Title").trim();
  if (!title) throw bad("Title is required");
  if (title.length > TITLE_MAX) throw bad(`Title must be at most ${TITLE_MAX} characters`);
  return title;
}
function checkNotes(v) {
  const notes = str(v, "Notes").trim();
  if (notes.length > NOTES_MAX) throw bad(`Notes must be at most ${NOTES_MAX} characters`);
  return notes;
}
// "" or null clears it.
function checkExpiry(v) {
  if (v === null || v === undefined) return null;
  const s = str(v, "Expiry").trim();
  if (s === "") return null;
  if (!validDate(s)) throw bad("Expiry must be a date like 2026-12-31");
  return s;
}
function checkFolder(db, v) {
  const id = Number(v);
  if (v === undefined || v === null || v === "" || !Number.isInteger(id) || id < 1) throw bad("Choose a folder");
  if (!liveFolder(db, id)) throw bad("That folder doesn't exist");
  return id;
}

// {folders: [{id, name, documents: [...]}]}, folders by name, documents by title.
function list(db) {
  const today = sydneyToday();
  const folders = db
    .prepare("SELECT id, name FROM doc_folders WHERE removed_at IS NULL ORDER BY lower(name), id")
    .all()
    .map((f) => ({ id: f.id, name: f.name, documents: [] }));
  const byId = new Map(folders.map((f) => [f.id, f]));
  const rows = db
    .prepare(`${SELECT_DOC} WHERE d.removed_at IS NULL AND f.removed_at IS NULL ORDER BY lower(d.title), d.id`)
    .all();
  for (const r of rows) {
    const f = byId.get(r.folder_id);
    if (f) f.documents.push(present(r, today));
  }
  return { today, folders };
}

// fields: {title, folderId, notes?, expiry?} (strings from the multipart form). `accepted` is the
// result of files.accept; the caller discards it when this throws.
function create(db, req, fields, accepted) {
  const f = fields || {};
  const title = checkTitle(f.title);
  const folderId = checkFolder(db, f.folderId);
  const notes = f.notes === undefined || f.notes === null ? "" : checkNotes(f.notes);
  const expiry = checkExpiry(f.expiry);
  const id = db.transaction(() => {
    const fileId = files.insert(db, accepted, req.user.id);
    const at = nowIso();
    const info = db
      .prepare(
        `INSERT INTO admin_documents (folder_id, title, notes, file_id, expiry, uploaded_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(folderId, title, notes, fileId, expiry, req.user.id, at, at);
    const newId = Number(info.lastInsertRowid);
    audit.log(req, {
      action: "doc.create",
      entityType: "admin_document",
      entityId: newId,
      after: { title, folderId, notes, expiry, fileId, fileName: accepted.originalName, size: accepted.size },
    });
    return newId;
  })();
  return present(loadLive(db, id), sydneyToday());
}

// fields: any of {title, folderId, notes, expiry}. A changed expiry re-arms the bell.
function update(db, req, id, fields) {
  const f = fields || {};
  return db.transaction(() => {
    const row = loadLive(db, id);
    if (!row) throw notFound();
    const next = {};
    if (f.title !== undefined) next.title = checkTitle(f.title);
    if (f.folderId !== undefined) next.folder_id = checkFolder(db, f.folderId);
    if (f.notes !== undefined) next.notes = checkNotes(f.notes);
    if (f.expiry !== undefined) next.expiry = checkExpiry(f.expiry);
    if (!Object.keys(next).length) throw bad("Nothing to change");
    const before = {};
    const after = {};
    for (const k of Object.keys(next)) {
      if (next[k] !== row[k]) {
        before[k] = row[k];
        after[k] = next[k];
      }
    }
    if (Object.keys(after).length) {
      db.prepare(
        `UPDATE admin_documents SET ${Object.keys(after).map((k) => `${k} = ?`).join(", ")}, updated_at = ? WHERE id = ?`
      ).run(...Object.values(after), nowIso(), id);
      audit.log(req, { action: "doc.update", entityType: "admin_document", entityId: id, before, after });
    }
    return present(loadLive(db, id), sydneyToday());
  })();
}

// Swaps the file. The old file is removed (404 from then on); the document keeps its row and expiry.
function replaceFile(db, req, id, accepted) {
  const out = db.transaction(() => {
    const row = loadLive(db, id);
    if (!row) throw notFound();
    const fileId = files.insert(db, accepted, req.user.id);
    db.prepare("UPDATE admin_documents SET file_id = ?, updated_at = ? WHERE id = ?").run(fileId, nowIso(), id);
    files.remove(db, row.file_id, req.user.id);
    audit.log(req, {
      action: "doc.replace_file",
      entityType: "admin_document",
      entityId: id,
      before: { fileId: row.file_id, fileName: row.f_original_name },
      after: { fileId, fileName: accepted.originalName, size: accepted.size },
    });
    return loadLive(db, id);
  })();
  return present(out, sydneyToday());
}

function remove(db, req, id) {
  db.transaction(() => {
    const row = loadLive(db, id);
    if (!row) throw notFound();
    db.prepare("UPDATE admin_documents SET removed_at = ?, removed_by = ? WHERE id = ?").run(nowIso(), req.user.id, id);
    files.remove(db, row.file_id, req.user.id);
    audit.log(req, {
      action: "doc.remove",
      entityType: "admin_document",
      entityId: id,
      before: { title: row.title, folderId: row.folder_id, expiry: row.expiry, fileName: row.f_original_name },
    });
  })();
}

// True when the file belongs to a live document (routes/files.js: reachable with accounts.view).
function fileOnLiveDocument(db, fileId) {
  return !!db.prepare("SELECT 1 FROM admin_documents WHERE file_id = ? AND removed_at IS NULL").get(fileId);
}

// ---------------------------------------------------------------- the expiry bell
// Every live document whose expiry is within 30 days or already past, and not yet belled for that
// expiry date, bells once to its uploader and every enabled admin (role admin or the owner). Then
// `alerted_for_expiry` takes the expiry, so a second run does nothing until the expiry changes.
// Returns how many documents were belled.
// send false (lib/automessages.js: switched off): marked as told, and nobody is belled.
function bellExpiries(db, today = sydneyToday(), { send = true } = {}) {
  const limit = formatDateUTC(new Date(parseDateUTC(today).getTime() + SOON_DAYS * 86400000));
  const due = db
    .prepare(
      `SELECT d.id, d.title, d.expiry, d.uploaded_by, fo.name AS folder_name
         FROM admin_documents d JOIN doc_folders fo ON fo.id = d.folder_id
        WHERE d.removed_at IS NULL AND fo.removed_at IS NULL AND d.expiry IS NOT NULL AND d.expiry <= ?
          AND (d.alerted_for_expiry IS NULL OR d.alerted_for_expiry <> d.expiry)
        ORDER BY d.id`
    )
    .all(limit);
  if (!due.length) return 0;
  const admins = db
    .prepare(
      `SELECT id FROM users WHERE disabled = 0
          AND (is_owner = 1 OR id IN (SELECT user_id FROM user_roles WHERE role = 'admin'))`
    )
    .all()
    .map((u) => u.id);
  const enabled = db.prepare("SELECT 1 FROM users WHERE id = ? AND disabled = 0");
  let n = 0;
  db.transaction(() => {
    const told = db.prepare("UPDATE admin_documents SET alerted_for_expiry = ? WHERE id = ?");
    for (const d of due) {
      told.run(d.expiry, d.id);
      if (!send) continue;
      const days = daysBetween(today, d.expiry);
      const ids = new Set(admins);
      if (d.uploaded_by != null && enabled.get(d.uploaded_by)) ids.add(d.uploaded_by);
      notify.toUsers(db, [...ids], {
        kind: "document.expiry",
        title: days < 0 ? `Document expired: ${d.title}` : `Document expires soon: ${d.title}`,
        body:
          days < 0
            ? `${d.folder_name}. Expired ${d.expiry}.`
            : `${d.folder_name}. Expires ${d.expiry}, ${days === 0 ? "today" : `in ${days} ${days === 1 ? "day" : "days"}`}.`,
        link: "/documents.html",
        entityType: "admin_document",
        entityId: d.id,
      });
      n++;
    }
  })();
  return n;
}

module.exports = {
  FOLDER_MAX,
  list,
  createFolder,
  renameFolder,
  removeFolder,
  create,
  update,
  replaceFile,
  remove,
  fileOnLiveDocument,
  bellExpiries,
};
