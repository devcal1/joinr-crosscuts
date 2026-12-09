// The job page's Send to order card popup (0.2.44, Todd 2026-12-10; docs/how-to-orders-materials.md).
//
// get() lists every line of the job (bar the quote items the catalogue filter keeps off) with the fields the
// popup edits, what state each line's order line is in, and a fingerprint. save() takes back only what the
// person changed and writes it in ONE transaction, so a refusal of any kind leaves nothing behind:
//   - a line whose order line moved on since the popup opened (marked ordered, received, reserved, cancelled,
//     taken off) refuses the save and is named; any other change to the list refuses it too (fingerprint);
//   - the fields go through materials.update / materials.create, so overriding, suggestions and the audit
//     work as on the lanes. Unit and brand are not in the popup and are never touched;
//   - unticking a line that is To order takes its order line off the card (orders.softDelete, as Delete does)
//     and leaves the line out; ticking it again later makes a new order line;
//   - with send, projectjobs.sendCard freezes the revision, makes the new order lines, updates the changed
//     ones, and does the stage move, deposit, board place and alert as any send does.
// Saving alone works on incomplete lines; sending needs a supplier, a quantity and (boards, edging, doors,
// benchtop, handles) a colour on every ticked line that isn't ordered yet, and a requested install date.
//
// Every function takes db first; nothing here requires ../db.
const crypto = require("crypto");
const audit = require("./audit");
const jobstage = require("./jobstage");
const materials = require("./materials");
const projectjobs = require("./projectjobs");
const { HttpError, bad, notFound, conflict, can } = require("./httperror");
const { validDate } = require("./invoices");

const LINES_MAX = 500;
const FIELDS = ["name", "qty", "supplier", "code", "colour", "finish", "notes"];

function requireJob(db, jobId) {
  const job = db.prepare("SELECT * FROM jobs WHERE id = ?").get(jobId);
  if (!job) throw notFound();
  return job;
}

// unsent | to_order | ordered | received | stock | paint
const stateOf = (l) => l.orderLock || (l.ordered ? "to_order" : "unsent");

function rowsOf(db, jobId) {
  const rows = db
    .prepare(`${materials.SELECT} WHERE m.job_id = ? AND m.removed_at IS NULL AND NOT (m.skip_order = 1 AND COALESCE(m.skip_reason, '') = 'catalogue')`)
    .all(jobId);
  return materials.sortLines(rows.map(materials.present));
}

// What the popup shows. The states are checked on their own, so a line that moved on can be named.
function fingerprint(job, lines) {
  const shown = lines.map((l) => [l.id, l.section, l.skipOrder, ...FIELDS.map((k) => l[k])]);
  return crypto.createHash("sha256").update(JSON.stringify([job.requested_install_date || null, shown])).digest("hex");
}

function get(db, jobId) {
  const job = requireJob(db, jobId);
  const lines = rowsOf(db, jobId);
  const { latest, sent } = projectjobs.sendPreview(db, jobId);
  return {
    job: { id: job.id, name: job.name, number: job.job_number || null },
    requestedInstallDate: job.requested_install_date || null,
    lines: lines.map((l) => ({
      id: l.id,
      section: l.section,
      ...Object.fromEntries(FIELDS.map((k) => [k, l[k]])),
      send: !l.skipOrder,
      suggested: l.suggested,
      orderId: l.ordered ? l.orderId : null,
      state: stateOf(l),
      // Its order line was cancelled or deleted on Orders: Save & send puts it back on the card.
      cancelled: !l.ordered && !l.skipOrder && l.orderId != null,
    })),
    sections: materials.SECTIONS,
    colourSections: [...materials.COLOUR_SECTIONS],
    fingerprint: fingerprint(job, lines),
    sent,
    changed: !latest || latest.changed,
    stageOk: projectjobs.SENDABLE_STAGES.includes(jobstage.pipelineStage(job)),
  };
}

const NOW = {
  ordered: "has been marked ordered",
  received: "has been received",
  stock: "now has stock reserved for it",
  paint: "is now on a paint order",
  to_order: "is back to To order on the card",
  unsent: "was cancelled or taken off the card",
};

// Refuses when a line's order line moved on since the popup opened. A line already locked then and still
// locked (ordered, now received) makes no difference to what the person could change.
function checkSeen(db, jobId, lines, seen) {
  if (!Array.isArray(seen) || seen.length > 2 * LINES_MAX) throw bad("seen must list the lines as they were opened");
  const byId = new Map(lines.map((l) => [l.id, l]));
  const moved = [];
  const open = (s) => s === "unsent" || s === "to_order";
  for (const s of seen) {
    if (!s || typeof s !== "object" || !Number.isInteger(s.id)) throw bad("seen must list line ids");
    const l = byId.get(s.id);
    if (!l) {
      const row = db.prepare("SELECT name FROM job_materials WHERE id = ? AND job_id = ?").get(s.id, jobId);
      if (row) moved.push({ id: s.id, name: row.name, what: "was removed from the job" });
      continue;
    }
    const state = stateOf(l);
    const orderId = l.ordered ? l.orderId : null;
    if (!open(s.state) && !open(state)) continue;
    if (state !== s.state || orderId !== (s.orderId == null ? null : s.orderId)) moved.push({ id: l.id, name: l.name, what: NOW[state] });
  }
  if (!moved.length) return;
  const more = moved.length > 3 ? `, and ${moved.length - 3} more changed` : "";
  const text = moved.slice(0, 3).map((m) => `${m.name} ${m.what}`).join("; ");
  throw conflict(`${text}${more} since you opened this. Nothing was saved.`, { stale: true, moved: moved.map((m) => m.id) });
}

// A 400 about one line says which line.
function onLine(name, fn) {
  try {
    return fn();
  } catch (e) {
    if (e && e.status === 400) throw new HttpError(400, `${name}: ${e.message}`, e.extra);
    throw e;
  }
}

const patchOf = (l) => Object.fromEntries(FIELDS.filter((k) => l[k] !== undefined).map((k) => [k, l[k]]));

function setInstall(db, req, job, v) {
  const next = v === null || v === "" ? null : v;
  if (next !== null && !validDate(next)) throw bad("Requested install must be a real date");
  if (next === (job.requested_install_date || null)) return;
  db.prepare("UPDATE jobs SET requested_install_date = ?, updated_at = ? WHERE id = ?").run(next, new Date().toISOString(), job.id);
  audit.log(req, {
    action: "job.update",
    entityType: "job",
    entityId: job.id,
    before: { requested_install_date: job.requested_install_date || null },
    after: { requested_install_date: next },
  });
}

// body: {fingerprint, seen: [{id, state, orderId}], requestedInstallDate?, lines: [{id, send?, name?, qty?,
// supplier?, code?, colour?, finish?, notes?}] (only what changed), added: [{section?, send?, ...}], send}.
function save(db, req, jobId, body) {
  if (typeof body.fingerprint !== "string" || !body.fingerprint) throw bad("fingerprint is required");
  const send = body.send === true;
  if (send && !can(req, "orders.edit")) throw new HttpError(403, "Forbidden");
  const listOf = (k) => {
    const v = body[k] === undefined ? [] : body[k];
    if (!Array.isArray(v) || v.length > LINES_MAX || v.some((l) => !l || typeof l !== "object" || Array.isArray(l))) throw bad(`${k} must be a list of lines`);
    if (v.some((l) => l.send !== undefined && typeof l.send !== "boolean")) throw bad("send must be true or false");
    return v;
  };
  const edits = listOf("lines");
  const added = listOf("added");
  if (new Set(edits.map((l) => l.id)).size !== edits.length) throw bad("lines must not repeat");

  return db.transaction(() => {
    const orders = require("./orders");
    const job = requireJob(db, jobId);
    const stageBefore = jobstage.pipelineStage(job);
    const lines = rowsOf(db, jobId);
    checkSeen(db, jobId, lines, body.seen);
    if (body.fingerprint !== fingerprint(job, lines)) {
      throw conflict("Someone else changed this list since you opened it. Nothing was saved.", { stale: true, moved: [] });
    }
    if (body.requestedInstallDate !== undefined) setInstall(db, req, job, body.requestedInstallDate);

    const was = new Map();
    let takenOff = 0;
    for (const e of edits) {
      const l = lines.find((x) => x.id === e.id);
      if (!l) throw notFound();
      if (l.orderLock) throw conflict(`${l.name} ${NOW[l.orderLock]}, so it can't be changed here`);
      was.set(l.id, l);
      const patch = patchOf(e);
      if (e.send !== undefined && e.send === l.skipOrder) {
        if (!e.send && l.ordered) {
          if (!can(req, "orders.edit")) throw new HttpError(403, `${l.name} is on the order card. Only someone who can send orders can take it off.`);
          const line = db.prepare("SELECT * FROM orders WHERE id = ?").get(l.orderId);
          const refusal = orders.deleteRefusalOf(db, line);
          if (refusal) throw conflict(`${l.name}: ${refusal}`);
          orders.softDeleteOf(db, line, req);
          // As lib/catalogue.js: unsent again, so ticking it later makes a new order line.
          db.prepare("UPDATE job_materials SET order_id = NULL WHERE id = ?").run(l.id);
          takenOff += 1;
        }
        patch.skipOrder = !e.send;
      }
      if (Object.keys(patch).length) onLine(l.name, () => materials.update(db, req, jobId, l.id, patch));
    }
    for (const a of added) {
      const name = typeof a.name === "string" && a.name.trim() ? a.name.trim() : "New line";
      const made = onLine(name, () => materials.create(db, req, jobId, { ...patchOf(a), section: a.section }, { prefill: false }));
      if (a.send === false) materials.update(db, req, jobId, made.id, { skipOrder: true });
    }

    const r = send ? projectjobs.sendCard(db, req, jobId, was) : null;
    // After the send, so the order lines it makes keep the all-ordered rule from firing by mistake.
    if (takenOff) orders.afterLinesGone(db, jobId, req);
    return {
      saved: true,
      takenOff,
      sent: r && {
        revision: r.revision,
        first: r.first,
        created: r.created,
        updated: r.updated,
        removed: r.removed,
        suppliers: r.suppliers,
        depositDue: r.depositDue,
        boardWeek: r.placed ? r.placed.weekStart : null,
        stageMoved: r.job.pipelineStage !== stageBefore,
      },
    };
  })();
}

module.exports = { get, save };
