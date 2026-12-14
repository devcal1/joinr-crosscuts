-- 0.2.48 (Todd 2026-12-14, docs/plans/documents-plan.md): Admin > Documents. Admin files kept in
-- user-made folders (one level), each with an optional expiry date and one Alerts bell per expiry.
-- Removal is soft. Additive only.
CREATE TABLE doc_folders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  removed_at TEXT,
  removed_by INTEGER REFERENCES users(id)
);
CREATE UNIQUE INDEX idx_doc_folders_name ON doc_folders(lower(name)) WHERE removed_at IS NULL;

CREATE TABLE admin_documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  folder_id INTEGER NOT NULL REFERENCES doc_folders(id),
  title TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  file_id INTEGER NOT NULL REFERENCES files(id),
  expiry TEXT,                 -- YYYY-MM-DD, optional
  alerted_for_expiry TEXT,     -- the expiry the bell was last sent for; changing the expiry re-arms it
  uploaded_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  removed_at TEXT,
  removed_by INTEGER REFERENCES users(id)
);
CREATE INDEX idx_admin_documents_folder ON admin_documents(folder_id, removed_at);
CREATE INDEX idx_admin_documents_file ON admin_documents(file_id);
CREATE INDEX idx_admin_documents_expiry ON admin_documents(expiry) WHERE removed_at IS NULL AND expiry IS NOT NULL;
