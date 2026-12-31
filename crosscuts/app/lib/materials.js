// A job's Materials list (docs/plans/materials-contracts.md; migration 034_job_materials.sql).
//
// Lines are prefilled from the Joinr won-quote payload and a person can override, add and remove
// them; selected lines can be turned into to_order order lines. Every Joinr-sourced line is
// written through ONE function, fillFromJoinr(), whatever the entry point (Accept, Link, the
// automatic decision, the job page's "Fill from Joinr" and "Update materials from Joinr").
//
// Sync rules (fillFromJoinr is a merge, so it is safe to run again):
//   - a Joinr line is matched by its joinr_key;
//   - a new key is added; a removed line (removed_at) is never brought back;
//   - a line a person edited (overridden) is never touched;
//   - any other Joinr line is refreshed from the quote;
//   - a Joinr line the quote no longer has is marked gone_from_joinr ("No longer in Joinr"), never
//     deleted, unless a person has overridden it.
// Manual lines are never touched by a sync.
//
// 0.2.26 (docs/plans/jobpage-contracts.md section C; migration 067): prefill() suggests a supplier and
// details for lines that have none, from the last ordered line with the same name or the section's
// default supplier; skip_order lines are left out of the order list.
//
// 0.2.43 (docs/plans/orders-materials-plan.md; migration 080): Joinr drawer lines on new quotes are
// ordinary lines (old drawer jobs keep theirs left out, oldDrawerJob); a Joinr line records its catalogue
// item (lib/catalogue.js) and comes in left out when that item is switched off (skip_reason 'catalogue').
//
// 0.2.44 (docs/how-to-orders-materials.md; Todd 2026-12-10): missingOf() is the one rule for what a line
// still needs before it can be sent (supplier, quantity, and a colour in COLOUR_SECTIONS), and
// orderDescription() the one text an order line gets (no unit, no brand; the number is in its quantity). The Send to order card popup is
// lib/ordercard.js.
const audit = require("./audit");
const catalogue = require("./catalogue");
const joinrQuote = require("./joinr-quote");
const { HttpError, bad, notFound, conflict } = require("./httperror");
const { nowIso } = require("./time");

// The sections a typed line may use, in the order the page lists them.
const SECTIONS = [
  { id: "boards", label: "Boards" },
  { id: "edging", label: "Edging" },
  { id: "doors", label: "Doors and panels" },
  { id: "benchtop", label: "Benchtop" },
  { id: "handles", label: "Handles" },
  { id: "hardware", label: "Hardware" },
  { id: "drawers", label: "Drawers" },
  { id: "room_extras", label: "Room extras" },
  { id: "paint", label: "Paint and finish" },
  { id: "other", label: "Other" },
];
// Sections whose lines can't be sent without a colour (Todd 2026-12-10).
const COLOUR_SECTIONS = new Set(["boards", "edging", "doors", "benchtop", "handles"]);
const SECTION_IDS = new Set(SECTIONS.map((s) => s.id));
const SECTION_ORDER = new Map(SECTIONS.map((s, i) => [s.id, i]));

const NAME_MAX = 300;
const UNIT_MAX = 30;
const NOTES_MAX = 1000;
const SECTION_MAX = 40;
const QTY_MAX = 1000000;
const LINES_MAX = 500;
const KEY_MAX = 400;
const ORDER_IDS_MAX = 200;
const SUPPLIER_MAX = 200;
const DETAIL_MAX = 100;
// The project fields a person may set on any line (m22 section 3). Editing them never marks a Joinr
// line overridden: a sync doesn't write them, so it can keep refreshing the rest.
const DETAILS = [["colour", DETAIL_MAX], ["finish", DETAIL_MAX], ["brand", DETAIL_MAX], ["code", DETAIL_MAX], ["supplier", SUPPLIER_MAX]];
// The fields prefill may fill, in the order the page joins them ("Brand, code, colour, finish").
const PREFILL_FIELDS = ["supplier", "brand", "code", "colour", "finish"];

const userId = (req) => (req && req.user && req.user.id != null ? req.user.id : null);

// ---- reading ---------------------------------------------------------------------------------

function requireJob(db, jobId) {
  const job = db.prepare("SELECT id, name FROM jobs WHERE id = ?").get(jobId);
  if (!job) throw notFound();
  return job;
}

// order_lock: why a line's live order line can't change from the job any more ('ordered', 'received',
// 'stock' while stock is reserved for it, 'paint' on a paint order), or null.
const SELECT = `SELECT m.*, CASE WHEN o.deleted_at IS NOT NULL THEN 'cancelled' ELSE o.status END AS order_status, o.expected_date AS order_expected,
                       CASE WHEN o.id IS NULL OR o.deleted_at IS NOT NULL OR o.status = 'cancelled' THEN NULL
                            WHEN o.status IN ('ordered', 'received') THEN o.status
                            WHEN EXISTS (SELECT 1 FROM stock_reservations sr WHERE sr.order_id = o.id
                                          AND (sr.status IN ('reserved', 'confirmed') OR (sr.status = 'cut' AND sr.covers = 1))) THEN 'stock'
                            WHEN EXISTS (SELECT 1 FROM paint_order_jobs pj WHERE pj.order_id = o.id) THEN 'paint'
                       END AS order_lock,
                       o.description AS order_description, o.quantity AS order_quantity, o.supplier AS order_supplier, o.notes AS order_notes
                  FROM job_materials m LEFT JOIN orders o ON o.id = m.order_id`;

function parseSuggested(v) {
  try {
    const a = JSON.parse(v || "[]");
    return Array.isArray(a) ? a.filter((k) => PREFILL_FIELDS.includes(k)) : [];
  } catch (_) {
    return [];
  }
}

// ---- changed after ordering (Todd 2026-12-31) ----------------------------------------------------
// An edit to a line that has an order line never reaches an order already placed, so it is remembered:
// ordered_as holds what the line said when it was first changed. It counts as changed while a changed field
// still differs from the order line, so putting either one right clears it.

const words = (l) => ({ description: orderDescription(l), quantity: orderQuantity(l), supplier: l.supplier || "", notes: l.notes || "" });

// line: a job_materials row; order: {description, quantity, supplier, notes}. {ordered, now} as text, or null.
function changeOf(line, order) {
  if (!line.ordered_as) return null;
  const was = JSON.parse(line.ordered_as);
  if (was.orderId !== line.order_id) return null; // an earlier order line's
  const now = words(line);
  const diff = Object.keys(now).filter((k) => was[k] !== now[k] && (order[k] == null ? (k === "quantity" ? null : "") : order[k]) !== now[k]);
  if (!diff.length) return null;
  const say = (o) => diff.map((k) => (k === "description" ? o[k] : k === "quantity" ? (o[k] == null ? "no quantity" : `quantity ${o[k]}`) : `${k}: ${o[k] || "none"}`)).join(" · ");
  return { ordered: say(order), now: say(now) };
}
const orderOfRow = (r) => ({ description: r.order_description, quantity: r.order_quantity, supplier: r.order_supplier, notes: r.order_notes });

// After an edit; was: the row before it, read with SELECT.
function noteChange(db, was) {
  const row = db.prepare(`${SELECT} WHERE m.id = ?`).get(was.id);
  if (row.order_id == null || !row.order_status || row.order_status === "cancelled") return;
  const from = changeOf(was, orderOfRow(was)) ? JSON.parse(was.ordered_as) : { orderId: was.order_id, ...words(was) };
  const now = words(row);
  const changed = Object.keys(now).some((k) => from[k] !== now[k]);
  db.prepare("UPDATE job_materials SET ordered_as = ? WHERE id = ?").run(changed ? JSON.stringify(from) : null, row.id);
}

// For an order line (alias o): its material line, when that was changed after it. changeForOrder reads it.
const CHANGE_SQL = `(SELECT json_object('order_id', m.order_id, 'name', m.name, 'code', m.code, 'colour', m.colour, 'finish', m.finish,
    'qty', m.qty, 'supplier', m.supplier, 'notes', m.notes, 'ordered_as', m.ordered_as)
    FROM job_materials m WHERE m.order_id = o.id AND m.removed_at IS NULL AND m.ordered_as IS NOT NULL LIMIT 1) AS job_change`;
const changeForOrder = (o) => (o.job_change && !o.deleted_at && (o.status === "ordered" || o.status === "received") ? changeOf(JSON.parse(o.job_change), o) : null);

// The line as the API shows it. `ordered` is true while its order line is not cancelled.
function present(r) {
  const ordered = r.order_id != null && r.order_status != null && r.order_status !== "cancelled";
  return {
    id: r.id,
    jobId: r.job_id,
    position: r.position,
    section: r.section,
    name: r.name,
    qty: r.qty,
    unit: r.unit,
    notes: r.notes,
    // 0.2.1 (docs/plans/m22-project-jobs.md section 3): Crosscuts-only fields; a sync never writes them.
    colour: r.colour || null,
    finish: r.finish || null,
    brand: r.brand || null,
    code: r.code || null,
    supplier: r.supplier || null,
    // 0.2.26: the detail fields still shown as a suggestion, when prefill looked, and "left out of the order".
    suggested: parseSuggested(r.suggested),
    prefilledAt: r.prefilled_at || null,
    skipOrder: !!r.skip_order,
    // 0.2.43: why it is left out: "catalogue" (its Joinr item is switched off), "person" (Leave out), or
    // null (not left out, or left out before 0.2.43); and the Joinr catalogue item it came from.
    skipReason: r.skip_order ? r.skip_reason || null : null,
    catalogueItemId: r.catalogue_item_id == null ? null : r.catalogue_item_id,
    source: r.source,
    overridden: !!r.overridden,
    // JOINR (as the quote has it), EDITED (a Joinr line a person changed) or TYPED (added by hand).
    origin: r.source === "manual" ? "typed" : r.overridden ? "edited" : "joinr",
    goneFromJoinr: !!r.gone_from_joinr,
    orderId: r.order_id,
    orderStatus: r.order_status || null,
    orderExpected: r.order_expected || null,
    ordered,
    // 0.2.44: ordered, received, stock or paint once its order line can't be changed from the job, else null.
    orderLock: r.order_lock || null,
    // {ordered, now}: changed on the job after it was ordered or received, and the order doesn't say so.
    changedSinceOrdered: r.order_lock === "ordered" || r.order_lock === "received" ? changeOf(r, orderOfRow(r)) : null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function sortLines(rows) {
  const rank = (s) => (SECTION_ORDER.has(s) ? SECTION_ORDER.get(s) : SECTIONS.length);
  return rows.sort((a, b) => rank(a.section) - rank(b.section) || a.position - b.position || a.id - b.id);
}

// The job's latest decided Joinr record, if any: what the page needs to offer Fill/Update.
function joinrRecord(db, jobId) {
  return db
    .prepare(
      `SELECT id, quote_number, changed, state, joinr_status, last_event FROM joinr_intake
        WHERE job_id = ? AND state IN ('accepted','linked') ORDER BY id DESC LIMIT 1`
    )
    .get(jobId);
}

function list(db, jobId) {
  requireJob(db, jobId);
  const rows = db.prepare(`${SELECT} WHERE m.job_id = ? AND m.removed_at IS NULL`).all(jobId);
  const lines = sortLines(rows.map(present));
  const rec = joinrRecord(db, jobId);
  const hasJoinrLines = lines.some((l) => l.source === "joinr");
  return {
    lines,
    sections: SECTIONS,
    joinr: {
      linked: !!rec,
      quoteNumber: rec ? rec.quote_number : null,
      changed: !!(rec && rec.changed),
      hasJoinrLines,
    },
  };
}

// ---- validation ------------------------------------------------------------------------------

function textOf(label, v, max, { required = false } = {}) {
  if (v === undefined || v === null) {
    if (required) throw bad(`${label} is required`);
    return "";
  }
  if (typeof v !== "string") throw bad(`${label} must be text`);
  const t = v.trim();
  if (required && !t) throw bad(`${label} is required`);
  if (t.length > max) throw bad(`${label} must be ${max} characters or fewer`);
  return t;
}

function qtyOf(v) {
  if (v === undefined || v === null || v === "") return null;
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  if (!Number.isFinite(n) || n < 0 || n > QTY_MAX) throw bad(`qty must be a number from 0 to ${QTY_MAX}`);
  return Math.round(n * 1000) / 1000;
}

function sectionOf(v) {
  if (typeof v !== "string" || !SECTION_IDS.has(v)) {
    throw bad(`section must be one of ${SECTIONS.map((s) => s.id).join(", ")}`);
  }
  return v;
}

function parseId(v) {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function loadLine(db, jobId, id) {
  const n = parseId(id);
  const row = n && db.prepare(`${SELECT} WHERE m.id = ? AND m.job_id = ? AND m.removed_at IS NULL`).get(n, jobId);
  if (!row) throw notFound();
  return row;
}

function nextPosition(db, jobId) {
  return db.prepare("SELECT COALESCE(MAX(position), 0) + 1 AS p FROM job_materials WHERE job_id = ?").get(jobId).p;
}

function liveCount(db, jobId) {
  return db.prepare("SELECT COUNT(*) AS n FROM job_materials WHERE job_id = ? AND removed_at IS NULL").get(jobId).n;
}

const auditShape = (r) => ({
  section: r.section,
  name: r.name,
  qty: r.qty,
  unit: r.unit,
  notes: r.notes,
});

// ---- typed lines -----------------------------------------------------------------------------

// opts.prefill false (the Send to order card popup): what the person left empty stays empty.
function create(db, req, jobId, body, opts = {}) {
  requireJob(db, jobId);
  if (!body || typeof body !== "object" || Array.isArray(body)) throw bad("JSON body required");
  const section = body.section === undefined || body.section === null ? "other" : sectionOf(body.section);
  const name = textOf("name", body.name, NAME_MAX, { required: true });
  const qty = qtyOf(body.qty);
  const unit = textOf("unit", body.unit, UNIT_MAX) || null;
  const notes = textOf("notes", body.notes, NOTES_MAX);
  const det = {};
  for (const [k, max] of DETAILS) det[k] = textOf(k, body[k], max) || null;
  return db.transaction(() => {
    if (liveCount(db, jobId) >= LINES_MAX) throw bad(`A job's materials list holds at most ${LINES_MAX} lines`);
    const now = nowIso();
    const info = db
      .prepare(
        `INSERT INTO job_materials (job_id, position, section, name, qty, unit, notes, colour, finish, brand, code, supplier, source, created_at, updated_at, created_by, updated_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual', ?, ?, ?, ?)`
      )
      .run(jobId, nextPosition(db, jobId), section, name, qty, unit, notes, det.colour, det.finish, det.brand, det.code, det.supplier, now, now, userId(req), userId(req));
    const id = Number(info.lastInsertRowid);
    audit.log(req, {
      action: "material.create",
      entityType: "job_material",
      entityId: id,
      after: { jobId, ...auditShape({ section, name, qty, unit, notes }), ...det },
    });
    if (opts.prefill !== false) prefill(db, req, jobId);
    return present(db.prepare(`${SELECT} WHERE m.id = ?`).get(id));
  })();
}

// patch: any of section, name, qty, unit, notes. Editing a Joinr line marks it overridden.
function update(db, req, jobId, id, patch) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw bad("JSON body required");
  const has = (k) => Object.prototype.hasOwnProperty.call(patch, k) && patch[k] !== undefined;
  const line = loadLine(db, jobId, id);
  const next = {};
  if (has("section")) {
    // A Joinr line may carry a section the typed list does not offer; sending it back unchanged is fine.
    next.section = patch.section === line.section ? line.section : sectionOf(patch.section);
  }
  if (has("name")) next.name = textOf("name", patch.name, NAME_MAX, { required: true });
  if (has("qty")) next.qty = qtyOf(patch.qty);
  if (has("unit")) next.unit = textOf("unit", patch.unit, UNIT_MAX) || null;
  if (has("notes")) next.notes = textOf("notes", patch.notes, NOTES_MAX);
  const det = {};
  for (const [k, max] of DETAILS) if (has(k)) det[k] = textOf(k, patch[k], max) || null;
  // 0.2.26: Include / Leave out. Not a quote field, so it never marks a Joinr line overridden.
  let skip;
  if (has("skipOrder")) {
    if (typeof patch.skipOrder !== "boolean") throw bad("skipOrder must be true or false");
    skip = patch.skipOrder ? 1 : 0;
    if (skip && present(line).ordered) throw conflict("This line has already been ordered");
  }
  const changes = {};
  for (const [k, v] of Object.entries(next)) if (v !== line[k]) changes[k] = v;
  for (const [k, v] of Object.entries(det)) if (v !== (line[k] || null)) changes[k] = v;
  if (skip !== undefined && skip !== (line.skip_order ? 1 : 0)) {
    changes.skip_order = skip;
    changes.skip_reason = skip ? "person" : null; // 0.2.43: Include clears a catalogue skip too
  }
  if (!Object.keys(changes).length) return present(line);
  return db.transaction(() => {
    const sets = Object.keys(changes);
    const isDetail = (c) => DETAILS.some(([k]) => k === c);
    const makeOverridden = line.source === "joinr" && !line.overridden && sets.some((c) => !isDetail(c) && c !== "skip_order" && c !== "skip_reason");
    const cols = [...sets.map((c) => `${c} = ?`), "updated_at = ?", "updated_by = ?"];
    const args = [...sets.map((c) => changes[c]), nowIso(), userId(req)];
    if (makeOverridden) cols.push("overridden = 1");
    // A person's edit to a detail field ends its suggestion, and prefill never looks at the line again.
    const edited = sets.filter(isDetail);
    if (edited.length) {
      const left = parseSuggested(line.suggested).filter((k) => !edited.includes(k));
      cols.push("suggested = ?");
      args.push(JSON.stringify(left));
      if (!line.prefilled_at) {
        cols.push("prefilled_at = ?");
        args.push(nowIso());
      }
    }
    db.prepare(`UPDATE job_materials SET ${cols.join(", ")} WHERE id = ?`).run(...args, line.id);
    noteChange(db, line);
    const before = {};
    const after = {};
    for (const c of sets) {
      before[c] = c === "skip_order" ? !!line[c] : line[c];
      after[c] = c === "skip_order" ? !!changes[c] : changes[c];
    }
    if (makeOverridden) {
      before.overridden = false;
      after.overridden = true;
    }
    audit.log(req, { action: "material.update", entityType: "job_material", entityId: line.id, before, after });
    return present(db.prepare(`${SELECT} WHERE m.id = ?`).get(line.id));
  })();
}

// A soft remove. A line whose order line is still live stays: cancel the order line first.
function remove(db, req, jobId, id) {
  const line = loadLine(db, jobId, id);
  if (present(line).ordered) throw conflict("This line has been turned into an order line. Cancel that order line first.");
  db.transaction(() => {
    const now = nowIso();
    db.prepare("UPDATE job_materials SET removed_at = ?, updated_at = ?, updated_by = ? WHERE id = ?").run(
      now,
      now,
      userId(req),
      line.id
    );
    audit.log(req, {
      action: "material.remove",
      entityType: "job_material",
      entityId: line.id,
      before: { jobId, source: line.source, ...auditShape(line) },
    });
  })();
  return { ok: true };
}

// ---- Joinr lines -----------------------------------------------------------------------------

function parsePayload(payload) {
  let p = payload;
  if (typeof p === "string") {
    try {
      p = JSON.parse(p);
    } catch (_) {
      p = null;
    }
  }
  return p && typeof p === "object" && !Array.isArray(p) ? p : {};
}

const cut = (s, n) => (s.length > n ? s.slice(0, n) : s);
const textList = (v) => {
  const seen = new Set();
  const out = [];
  if (!Array.isArray(v)) return out;
  for (const s of v) {
    if (typeof s !== "string") continue;
    const t = s.trim();
    const k = t.toLowerCase();
    if (!t || seen.has(k)) continue;
    seen.add(k);
    out.push(cut(t, NAME_MAX));
    if (out.length >= 60) break;
  }
  return out;
};

// What the won-quote payload (contract version 1/2) carries today, as materials lines:
// [{key, section, name, qty, unit, notes}]. The key is stable for the same content, so a re-sync
// matches the line it made before.
//
// J4 (contract version 4, 2026-10-18): when the job's Joinr record has a quote snapshot
// (lib/joinr-quote.js), its materials lines (boards and edging, benchtops, handles, hardware, room
// extras, drawers and the additional items; never labour) replace the thin "Board sheets" and
// `drawers` stand-ins below, one line per room, section and item. The text lines for doors,
// benchtops and two-pac stay: the quote's lines do not carry them. Money figures never go into this
// table; they have their own job-page section, shown only to jobs.value holders. With no quote
// (quote null, an older Joinr) the thin mapping is used as before.
function linesFromPayload(payload, quote) {
  const p = parsePayload(payload);
  const spec = p.spec && typeof p.spec === "object" ? p.spec : {};
  const raw = p.raw && typeof p.raw === "object" ? p.raw : {};
  const out = [];
  const byKey = new Map();
  // A quantity over the cap (alone or summed over lines with the same key) can't be stored: the line
  // keeps no quantity and says so in its notes, so the fill never fails on migration 034's CHECK.
  const TOO_BIG = "Quantity too large from Joinr";
  const flagBig = (line) => {
    line.qty = null;
    line.big = true;
    if (!line.notes.includes(TOO_BIG)) line.notes = cut(line.notes ? line.notes + "; " + TOO_BIG : TOO_BIG, NOTES_MAX);
  };
  const add = (key, section, name, qty, unit, notes, cat) => {
    const k = cut(key, KEY_MAX);
    const isNum = typeof qty === "number" && Number.isFinite(qty) && qty >= 0;
    const big = isNum && qty > QTY_MAX;
    const q = isNum && !big ? Math.round(qty * 1000) / 1000 : null;
    const have = byKey.get(k);
    if (have) {
      if (have.big) return;
      if (big) flagBig(have);
      else if (q !== null) {
        const sum = Math.round(((have.qty || 0) + q) * 1000) / 1000;
        if (sum > QTY_MAX) flagBig(have);
        else have.qty = sum;
      }
      return;
    }
    const line = { key: k, section, name: cut(name, NAME_MAX), qty: q, unit: unit || null, notes: notes || "", cat: cat || null };
    byKey.set(k, line);
    out.push(line);
    if (big) flagBig(line);
  };

  // Sheets: spec.sheetCount, a whole number (the sum of the quote's board sheets, rounded up).
  const sheets = typeof spec.sheetCount === "number" && Number.isFinite(spec.sheetCount) && spec.sheetCount > 0 ? Math.ceil(spec.sheetCount) : null;
  if (sheets !== null && !quote) add("sheets", "boards", "Board sheets", sheets, "sheets", "");

  // Doors/panels, as typed in each room.
  for (const t of textList(raw.doorsPanels)) add("doors:" + t.toLowerCase(), "doors", t, null, null, "");

  // The benchtop kind, then each room's benchtop as typed.
  if (spec.benchtop === "laminate" || spec.benchtop === "stone") {
    add("benchtop-kind", "benchtop", "Benchtop: " + (spec.benchtop === "stone" ? "stone" : "laminate"), null, null, "");
  }
  for (const t of textList(raw.benchtops)) add("benchtop:" + t.toLowerCase(), "benchtop", t, null, null, "");

  // A two-pac finish.
  if (spec.twoPac === true) add("twopac", "paint", "Two-pac finish", 1, "job", "");

  // Drawer lines (contract version 2): the quote's drawers and inner drawers, with their counts.
  if (Array.isArray(p.drawers) && !quote) {
    for (const d of p.drawers) {
      if (!d || typeof d !== "object") continue;
      const sec = d.section === "innerDrawers" ? "innerDrawers" : d.section === "drawers" ? "drawers" : null;
      const name = typeof d.name === "string" ? d.name.trim() : "";
      const qty = typeof d.qty === "number" && Number.isFinite(d.qty) && d.qty > 0 ? d.qty : null;
      if (!sec || !name || qty === null) continue;
      add(`drawers:${sec}:${name.toLowerCase()}`, "drawers", name, qty, "each", sec === "innerDrawers" ? "Inner drawers" : "", { section: sec, name });
    }
  }

  // The whole quote: one line per room, section and item (joinr-quote.materialLines).
  if (quote) {
    for (const l of joinrQuote.materialLines(quote)) add(l.key, l.section, l.name, l.qty, l.unit, l.notes, l.cat);
  }
  return out;
}

// Merges the quote's lines into the job's list (see the rules at the top). `payload` is the
// stored joinr_intake.payload (a JSON string) or its parsed object. `req` may be a request or
// intake.SYSTEM_REQ. Returns {added, updated, gone, kept, removedKept} counts.
function fillFromJoinr(db, jobId, payload, req, opts = {}) {
  const desired = linesFromPayload(payload, opts.quote || null);
  const action = opts.action || "material.fill";
  return db.transaction(() => {
    requireJob(db, jobId);
    const existing = db.prepare(`${SELECT} WHERE m.job_id = ? AND m.source = 'joinr'`).all(jobId);
    const byKey = new Map(existing.map((r) => [r.joinr_key, r]));
    const seen = new Set();
    const stat = { added: 0, updated: 0, gone: 0, kept: 0, removedKept: 0 };
    const ids = { added: [], updated: [], gone: [] };
    const now = nowIso();
    const uid = userId(req);
    let pos = nextPosition(db, jobId);
    let total = liveCount(db, jobId);
    // 0.2.43: the catalogue items the quote holds (lib/catalogue.js); a line whose item is switched off
    // comes in left out (skip_reason 'catalogue') and never becomes an order line.
    const items = catalogue.see(db, desired.map((d) => d.cat).filter(Boolean), parsePayload(payload).quoteNumber);
    const itemOf = (d) => (d.cat ? items.get(catalogue.keyOf(d.cat)) || null : null);
    for (const d of desired) {
      seen.add(d.key);
      const ex = byKey.get(d.key);
      const item = itemOf(d);
      if (ex && item && ex.catalogue_item_id == null) {
        db.prepare("UPDATE job_materials SET catalogue_item_id = ? WHERE id = ?").run(item.id, ex.id);
      }
      if (!ex) {
        if (total >= LINES_MAX) continue;
        const off = item && !item.orderable;
        const info = db
          .prepare(
            `INSERT INTO job_materials (job_id, position, section, name, qty, unit, notes, source, joinr_key, created_at, updated_at, created_by, updated_by,
                                        catalogue_item_id, skip_order, skip_reason)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'joinr', ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(jobId, pos++, d.section, d.name, d.qty, d.unit, d.notes, d.key, now, now, uid, uid, item ? item.id : null, off ? 1 : 0, off ? "catalogue" : null);
        stat.added += 1;
        total += 1;
        ids.added.push(Number(info.lastInsertRowid));
      } else if (ex.removed_at) {
        stat.removedKept += 1;
      } else if (ex.overridden) {
        stat.kept += 1;
      } else if (
        ex.section !== d.section || ex.name !== d.name || ex.qty !== d.qty || ex.unit !== d.unit || ex.notes !== d.notes || ex.gone_from_joinr
      ) {
        db.prepare(
          `UPDATE job_materials SET section = ?, name = ?, qty = ?, unit = ?, notes = ?, gone_from_joinr = 0, updated_at = ?, updated_by = ? WHERE id = ?`
        ).run(d.section, d.name, d.qty, d.unit, d.notes, now, uid, ex.id);
        noteChange(db, ex);
        stat.updated += 1;
        ids.updated.push(ex.id);
      }
    }
    for (const ex of existing) {
      if (seen.has(ex.joinr_key) || ex.removed_at || ex.overridden || ex.gone_from_joinr) continue;
      db.prepare("UPDATE job_materials SET gone_from_joinr = 1, updated_at = ?, updated_by = ? WHERE id = ?").run(now, uid, ex.id);
      stat.gone += 1;
      ids.gone.push(ex.id);
    }
    if (stat.added || stat.updated || stat.gone) {
      audit.log(req, {
        action,
        entityType: "job",
        entityId: jobId,
        after: { ...stat, lineIds: ids },
      });
    }
    prefill(db, req, jobId);
    return stat;
  })();
}

// 0.2.65 (docs/plans/joinr-choose-plan.md): would fillFromJoinr change anything? Read only, the same
// rules as the merge above (a removed or overridden line is never touched, a gone line stays gone), so
// the "Changed in Joinr" choice offers a Materials row only when Joinr's lines differ from the job's.
// Returns null when they don't, else {jobLines, editedLines, joinrLines, add, update, gone}.
function joinrDifference(db, jobId, payload, quote) {
  const desired = linesFromPayload(payload, quote || null);
  const existing = db.prepare("SELECT * FROM job_materials WHERE job_id = ? AND source = 'joinr'").all(jobId);
  const byKey = new Map(existing.map((r) => [r.joinr_key, r]));
  const seen = new Set();
  const n = { add: 0, update: 0, gone: 0 };
  for (const d of desired) {
    seen.add(d.key);
    const ex = byKey.get(d.key);
    if (!ex) n.add += 1;
    else if (ex.removed_at || ex.overridden) continue;
    else if (ex.section !== d.section || ex.name !== d.name || ex.qty !== d.qty || ex.unit !== d.unit || ex.notes !== d.notes || ex.gone_from_joinr) n.update += 1;
  }
  for (const ex of existing) {
    if (!seen.has(ex.joinr_key) && !ex.removed_at && !ex.overridden && !ex.gone_from_joinr) n.gone += 1;
  }
  if (!n.add && !n.update && !n.gone) return null;
  const edited = existing.filter((r) => !r.removed_at && r.overridden).length;
  return { jobLines: liveCount(db, jobId), editedLines: edited, joinrLines: desired.length, ...n };
}

// The job page's "Fill from Joinr" and "Update materials from Joinr": merges the job's Joinr
// record (its latest stored payload) into the list.
function syncFromJoinr(db, req, jobId, { action = "material.fill" } = {}) {
  requireJob(db, jobId);
  const rec = db
    .prepare("SELECT id, payload FROM joinr_intake WHERE job_id = ? AND state IN ('accepted','linked') ORDER BY id DESC LIMIT 1")
    .get(jobId);
  if (!rec) throw conflict("This job is not tied to a Joinr quote");
  // J4: the latest quote snapshot (null when Joinr sent none or too large a one: the thin mapping).
  const snap = joinrQuote.latest(db, rec.id);
  const summary = fillFromJoinr(db, jobId, rec.payload, req, { action, quote: snap ? snap.quote : null });
  return { summary, ...list(db, jobId) };
}

// ---- prefill (0.2.26) ------------------------------------------------------------------------

function sectionDefaults(db) {
  return new Map(db.prepare("SELECT section, supplier FROM material_section_suppliers").all().map((r) => [r.section, r.supplier]));
}

// The most recent line on ANOTHER job with the same section and name (trimmed, case-folded) that has a
// supplier and a live order line (sent or ordered, not cancelled or deleted). Its details come together.
function historyFor(db, jobId, line) {
  return db
    .prepare(
      `SELECT m.supplier, m.brand, m.code, m.colour, m.finish
         FROM job_materials m JOIN orders o ON o.id = m.order_id
        WHERE m.job_id <> ? AND m.section = ? AND lower(trim(m.name)) = ?
          AND m.supplier IS NOT NULL AND trim(m.supplier) <> ''
          AND o.deleted_at IS NULL AND o.status <> 'cancelled'
        ORDER BY m.updated_at DESC, m.id DESC LIMIT 1`
    )
    .get(jobId, line.section, String(line.name).trim().toLowerCase());
}

// 0.2.43 (Todd 2026-12-09): drawers are ordinary lines for new quotes only. A job is an old drawer job,
// whose Joinr drawer lines stay left out as before, when it has a drawer grid order line (not deleted)
// or a Joinr drawers line prefill already left out before 0.2.43 (skip_reason NULL).
function oldDrawerJob(db, jobId) {
  const grid = db
    .prepare("SELECT 1 FROM order_drawers od JOIN orders o ON o.id = od.order_id WHERE o.job_id = ? AND o.deleted_at IS NULL LIMIT 1")
    .get(jobId);
  if (grid) return true;
  return !!db
    .prepare(
      `SELECT 1 FROM job_materials WHERE job_id = ? AND source = 'joinr' AND section = 'drawers' AND skip_order = 1
          AND skip_reason IS NULL AND prefilled_at IS NOT NULL LIMIT 1`
    )
    .get(jobId);
}

// Fills only EMPTY supplier, brand, code, colour and finish on live, unordered lines prefill has not
// looked at (prefilled_at NULL), then stamps them, so a field a person later clears is never refilled
// and an edit is never overwritten. History first (see historyFor), else the section's default
// supplier. A history line is used only when the line has no supplier, or the same one (a typed
// supplier is never joined to another supplier's brand and code). On an old drawer job (0.2.43) Joinr drawers lines are left out of
// the order (skip_order = 1): they are on the drawer order. It does nothing while the latest revision
// is current and unchanged, because it would change that revision's fingerprint.
function prefill(db, req, jobId) {
  return db.transaction(() => {
    requireJob(db, jobId);
    const todo = db
      .prepare(`${SELECT} WHERE m.job_id = ? AND m.removed_at IS NULL AND m.prefilled_at IS NULL`)
      .all(jobId)
      .filter((r) => !present(r).ordered);
    if (!todo.length) return { filled: 0, lines: 0, held: false };
    const st = require("./projectjobs").listState(db, jobId);
    if (st.current && st.changed === false) return { filled: 0, lines: 0, held: true };
    const defaults = sectionDefaults(db);
    const now = nowIso();
    const uid = userId(req);
    const touched = [];
    const oldDrawers = oldDrawerJob(db, jobId);
    for (const r of todo) {
      const sets = {};
      const suggested = parseSuggested(r.suggested);
      if (r.source === "joinr" && r.section === "drawers" && oldDrawers) {
        sets.skip_order = 1;
      } else {
        const hist = historyFor(db, jobId, r);
        const sameSupplier = hist && (!r.supplier || String(r.supplier).trim().toLowerCase() === String(hist.supplier).trim().toLowerCase());
        if (hist && sameSupplier) {
          for (const k of PREFILL_FIELDS) if (!r[k] && hist[k] && String(hist[k]).trim()) sets[k] = String(hist[k]).trim();
        } else if (!r.supplier && defaults.has(r.section)) {
          sets.supplier = defaults.get(r.section);
        }
        for (const k of Object.keys(sets)) if (!suggested.includes(k)) suggested.push(k);
      }
      const cols = Object.keys(sets);
      db.prepare(
        `UPDATE job_materials SET ${[...cols.map((c) => `${c} = ?`), "suggested = ?", "prefilled_at = ?", "updated_at = ?", "updated_by = ?"].join(", ")} WHERE id = ?`
      ).run(...cols.map((c) => sets[c]), JSON.stringify(suggested), now, now, uid, r.id);
      if (cols.length) touched.push({ id: r.id, fields: cols });
    }
    if (touched.length) {
      audit.log(req, { action: "material.prefill", entityType: "job", entityId: jobId, after: { lines: touched } });
    }
    return { filled: touched.length, lines: todo.length, held: false };
  })();
}

// ---- section default suppliers (0.2.26) -------------------------------------------------------

function listSectionSuppliers(db) {
  const have = new Map(db.prepare("SELECT section, supplier FROM material_section_suppliers").all().map((r) => [r.section, r.supplier]));
  return { sections: SECTIONS.map((s) => ({ section: s.id, label: s.label, supplier: have.get(s.id) || null })) };
}

// body: {sections: {boards: "Supplier A", handles: ""}}: a blank clears the default.
function setSectionSuppliers(db, req, body) {
  if (!body || typeof body !== "object" || Array.isArray(body) || !body.sections || typeof body.sections !== "object" || Array.isArray(body.sections)) {
    throw bad("sections must be an object of section: supplier");
  }
  const entries = Object.entries(body.sections);
  for (const [sec, v] of entries) {
    sectionOf(sec);
    if (v !== null) textOf(sec, v, SUPPLIER_MAX);
  }
  return db.transaction(() => {
    const now = nowIso();
    const before = listSectionSuppliers(db).sections;
    const changed = {};
    for (const [sec, v] of entries) {
      const sup = v === null ? "" : v.trim();
      const was = (before.find((b) => b.section === sec) || {}).supplier || "";
      if (sup === was) continue;
      if (!sup) db.prepare("DELETE FROM material_section_suppliers WHERE section = ?").run(sec);
      else
        db.prepare(
          `INSERT INTO material_section_suppliers (section, supplier, updated_at, updated_by) VALUES (?, ?, ?, ?)
           ON CONFLICT(section) DO UPDATE SET supplier = excluded.supplier, updated_at = excluded.updated_at, updated_by = excluded.updated_by`
        ).run(sec, sup, now, userId(req));
      changed[sec] = { from: was || null, to: sup || null };
    }
    if (Object.keys(changed).length) {
      audit.log(req, { action: "material.section_suppliers", entityType: "settings", entityId: 0, after: changed });
    }
    return listSectionSuppliers(db);
  })();
}

// ---- feeding Ordering ------------------------------------------------------------------------

function fmtQty(q) {
  return String(Math.round(q * 1000) / 1000);
}

// An order line's quantity: the line's own, to 2 decimals as orders.quantity holds it (a tiny one becomes
// 0.01, never nothing). null when there is none, or it is past what an order line can hold.
const ORDER_QTY_MAX = 99999;
function orderQuantity(l) {
  if (l.qty == null || !(l.qty > 0) || l.qty > ORDER_QTY_MAX) return null;
  return Math.max(Math.round(l.qty * 100) / 100, 0.01);
}

// An order line's text: "Edging 1mm ABS, Natural Oak" (the item, its code, colour and finish). No unit and no
// brand, and the number is in orders.quantity, not here (Todd 2026-12-10). Only a quantity orderQuantity
// can't carry stays in the text, so it is never lost.
function orderDescription(l) {
  const parts = [l.name];
  for (const k of ["code", "colour", "finish"]) if (l[k]) parts.push(l[k]);
  if (l.qty != null && orderQuantity(l) == null) parts.push(fmtQty(l.qty));
  return cut(parts.join(", "), 500);
}

// The same line's text as it was made before 0.2.44: "Edging 1mm ABS, Polytec, Natural Oak, 120 m".
// `tail` is its last part, the quantity and unit.
function oldOrderDescription(l) {
  const parts = [l.name];
  for (const k of ["brand", "code", "colour", "finish"]) if (l[k]) parts.push(l[k]);
  const tail = l.qty == null ? "" : fmtQty(l.qty) + (l.unit ? " " + l.unit : "");
  if (tail) parts.push(tail);
  return { text: cut(parts.join(", "), 500), tail };
}

// What a line still needs before it can go to Orders: "supplier", "quantity", "colour".
function missingOf(l) {
  const missing = [];
  if (!l.supplier) missing.push("supplier");
  if (l.qty == null || !(l.qty > 0)) missing.push("quantity");
  if (COLOUR_SECTIONS.has(l.section) && !String(l.colour || "").trim()) missing.push("colour");
  return missing;
}

// problems [{id, name, missing}] in words: "2 lines need a supplier and a quantity and 1 line needs a colour".
function problemText(problems) {
  const n = (c) => `${c} line${c === 1 ? " needs" : "s need"}`;
  const must = problems.filter((p) => p.missing.includes("supplier") || p.missing.includes("quantity")).length;
  const colour = problems.filter((p) => p.missing.includes("colour")).length;
  return [must ? `${n(must)} a supplier and a quantity` : "", colour ? `${n(colour)} a colour` : ""].filter(Boolean).join(" and ");
}

// Turns the chosen, not-yet-ordered lines into to_order order lines on the job (never automatic).
// body: {ids: [line id], supplier?: text (blank leaves the supplier to be chosen on the order)}.
// A line that already has a live order line is skipped (so a second press adds nothing); a line
// whose order line was cancelled gets a new one. Each new order line is a plain to_order line: it
// never marks anything ordered (the all-ordered rule runs only when a line is marked ordered, and
// a new to_order line stops it holding). 0.2.44: a line that needs a colour and has none refuses the lot.
function toOrders(db, req, jobId, body) {
  const orders = require("./orders");
  requireJob(db, jobId);
  if (!body || typeof body !== "object" || Array.isArray(body)) throw bad("JSON body required");
  if (!Array.isArray(body.ids) || !body.ids.length) throw bad("ids must list the lines to order");
  if (body.ids.length > ORDER_IDS_MAX) throw bad(`Order at most ${ORDER_IDS_MAX} lines at a time`);
  const ids = [];
  for (const v of body.ids) {
    const n = parseId(v);
    if (!n) throw bad("ids must be line ids");
    if (!ids.includes(n)) ids.push(n);
  }
  const supplier = textOf("supplier", body.supplier, SUPPLIER_MAX);
  // 0.2.42 (joinr-revision-guard-plan section 4): not while the job is out of step with Joinr.
  require("./joinrguard").assertJob(db, jobId);
  return db.transaction(() => {
    const created = [];
    const skipped = [];
    let state = null;
    const problems = [];
    for (const id of ids) {
      const row = db.prepare(`${SELECT} WHERE m.id = ? AND m.job_id = ? AND m.removed_at IS NULL`).get(id, jobId);
      if (row && !row.skip_order && !present(row).ordered && missingOf(row).includes("colour")) {
        problems.push({ id: row.id, name: row.name, missing: ["colour"] });
      }
    }
    if (problems.length) throw new HttpError(400, `${problemText(problems)} before ordering`, { problems });
    for (const id of ids) {
      const row = db.prepare(`${SELECT} WHERE m.id = ? AND m.job_id = ? AND m.removed_at IS NULL`).get(id, jobId);
      if (!row) throw notFound();
      if (present(row).ordered) {
        skipped.push({ id, reason: "already ordered" });
        continue;
      }
      if (row.skip_order) {
        skipped.push({ id, reason: "left out of the order" });
        continue;
      }
      const r = orders.createLine(
        db,
        jobId,
        { supplier, description: orderDescription(row), quantity: orderQuantity(row), notes: row.notes },
        req,
        { blankSupplier: true }
      );
      db.prepare("UPDATE job_materials SET order_id = ?, updated_at = ?, updated_by = ? WHERE id = ?").run(
        r.order.id,
        nowIso(),
        userId(req),
        id
      );
      created.push({ id, orderId: r.order.id });
      state = r.job;
    }
    if (created.length) {
      audit.log(req, {
        action: "material.to_order",
        entityType: "job",
        entityId: jobId,
        after: { supplier: supplier || null, lines: created },
      });
    }
    return { created, skipped, job: state, ...list(db, jobId) };
  })();
}

module.exports = {
  SECTIONS,
  DETAILS,
  SELECT,
  present,
  sortLines,
  list,
  create,
  update,
  remove,
  fillFromJoinr,
  joinrDifference,
  syncFromJoinr,
  toOrders,
  prefill,
  listSectionSuppliers,
  setSectionSuppliers,
  linesFromPayload,
  CHANGE_SQL,
  changeForOrder,
  orderDescription,
  orderQuantity,
  oldOrderDescription,
  missingOf,
  problemText,
  COLOUR_SECTIONS,
};
