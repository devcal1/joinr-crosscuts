// 080_catalogue_filter: the Joinr catalogue filter (0.2.43, Todd 2026-12-09; docs/plans/orders-materials-plan.md).
// Additive only: one new table and two new columns on job_materials; no existing value is changed.
//
// joinr_catalogue_items: every Joinr catalogue item Crosscuts has seen on a won quote. Joinr items have
// no id, so an item is its Joinr section id plus its name, compared as name_key (lower case, trimmed,
// single spaces: the rule drawer_names.name_key already uses). orderable 0 means its lines never become
// order lines (lib/catalogue.js). New items start orderable.
//
// job_materials.catalogue_item_id: the item a Joinr line came from (NULL for typed lines, the thin
// mapping's text lines and additional items). job_materials.skip_reason: why a left-out line is left
// out: 'catalogue' (its item is switched off) or 'person' (Leave out); NULL for lines left out before
// 0.2.43 (old jobs' Joinr drawer lines).
//
// The backfill reads only existing job_materials rows: each live-or-removed Joinr line whose key is a
// quote line (q:<room>:<section>:<name>) or a contract-2 drawers line (drawers:<section>:<name>) is
// linked to its item, made on first sight. Additional items (section 'custom') are not catalogue items.
// The runner has written its VACUUM INTO backup and wraps up(db) in a transaction. Never require app code here.

const nameKey = (s) => String(s).trim().replace(/\s+/g, " ").toLowerCase();

// "q:r:abc:hardware:blum hinge" with name "Blum hinge" -> "hardware"; null when the key doesn't end
// with the line's own name (a person renamed it) or isn't a catalogue line.
function sectionOf(key, name) {
  if (typeof key !== "string" || typeof name !== "string") return null;
  const tail = ":" + String(name).trim().toLowerCase();
  if (!key.endsWith(tail)) return null;
  const head = key.slice(0, key.length - tail.length);
  let section = null;
  if (key.startsWith("q:")) section = head.slice(head.lastIndexOf(":") + 1);
  else if (key.startsWith("drawers:")) section = head.slice("drawers:".length);
  if (!section || section === "custom" || section.includes(":")) return null;
  return section;
}

function up(db) {
  db.exec(`
    CREATE TABLE joinr_catalogue_items (
      id INTEGER PRIMARY KEY,
      section TEXT NOT NULL CHECK (length(section) > 0 AND length(section) <= 100),
      section_title TEXT,
      name TEXT NOT NULL CHECK (length(trim(name)) > 0 AND length(name) <= 300),
      name_key TEXT NOT NULL,
      orderable INTEGER NOT NULL DEFAULT 1 CHECK (orderable IN (0, 1)),
      first_seen_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      last_quote_number TEXT,
      updated_at TEXT,
      updated_by INTEGER REFERENCES users(id),
      UNIQUE (section, name_key)
    );
    ALTER TABLE job_materials ADD COLUMN catalogue_item_id INTEGER REFERENCES joinr_catalogue_items(id);
    ALTER TABLE job_materials ADD COLUMN skip_reason TEXT CHECK (skip_reason IS NULL OR skip_reason IN ('catalogue', 'person'));
    CREATE INDEX idx_job_materials_catalogue ON job_materials(catalogue_item_id);
  `);

  const rows = db
    .prepare(
      `SELECT m.id, m.job_id, m.name, m.joinr_key, m.created_at,
              (SELECT quote_number FROM joinr_intake i WHERE i.job_id = m.job_id AND i.state IN ('accepted','linked') ORDER BY i.id DESC LIMIT 1) AS qn
         FROM job_materials m WHERE m.source = 'joinr' AND m.joinr_key IS NOT NULL ORDER BY m.id`
    )
    .all();
  const find = db.prepare("SELECT id, last_seen_at FROM joinr_catalogue_items WHERE section = ? AND name_key = ?");
  const make = db.prepare(
    "INSERT INTO joinr_catalogue_items (section, name, name_key, first_seen_at, last_seen_at, last_quote_number) VALUES (?, ?, ?, ?, ?, ?)"
  );
  const seen = db.prepare("UPDATE joinr_catalogue_items SET last_seen_at = ?, last_quote_number = COALESCE(?, last_quote_number), name = ? WHERE id = ?");
  const link = db.prepare("UPDATE job_materials SET catalogue_item_id = ? WHERE id = ?");
  let linked = 0;
  for (const r of rows) {
    const section = sectionOf(r.joinr_key, r.name);
    if (!section) continue;
    const name = String(r.name).trim();
    const k = nameKey(name);
    const at = r.created_at || new Date().toISOString();
    let item = find.get(section, k);
    if (!item) {
      const info = make.run(section, name, k, at, at, r.qn || null);
      item = { id: Number(info.lastInsertRowid), last_seen_at: at };
    } else if (at >= item.last_seen_at) {
      seen.run(at, r.qn || null, name, item.id);
    }
    link.run(item.id, r.id);
    linked += 1;
  }
  const items = db.prepare("SELECT COUNT(*) AS n FROM joinr_catalogue_items").get().n;
  console.log(`[migrate] 080: ${items} catalogue item(s), ${linked} Joinr line(s) linked`);
}

module.exports = { up };
