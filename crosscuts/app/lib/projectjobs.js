// Project jobs (0.2.1, Todd 2026-10-25; docs/plans/m22-project-jobs.md; migration 041).
//
// A job in Projects has one owner (jobs.project_owner_id) and a project page: the hours summary,
// the materials list (job_materials outside the hardware sections) with a colour and finish per line,
// the hardware list (the hardware and handles sections) with brand, code and supplier, and job notes.
// "Finalise order list" freezes the live lines as revision A, B, C... (project_order_lists); "Send to
// Ordering" turns the finalised lines into to_order order lines, grouped by supplier, and marks the
// job sent (jobs.sent_to_ordering_at: the Ordering half of design_ordering, lib/jobstage.js).
//
// Every function takes db first; nothing here requires ../db.
const crypto = require("crypto");
const audit = require("./audit");
const materials = require("./materials");
const jobstage = require("./jobstage");
const { computeEffective } = require("./permissions");
const { HttpError, bad, notFound, conflict } = require("./httperror");
const { sydneyToday } = require("./time");

const HARDWARE_SECTIONS = new Set(["hardware", "handles"]);
const NOTES_MAX = 5000;
const DAY_IDX = { mon: 0, tue: 1, wed: 2, thu: 3, fri: 4, wknd: 5 }; // Weekend counts as one person-day, dated Saturday

// The stages a job can be sent to Ordering from (send() and the send preview).
const SENDABLE_STAGES = ["won", "projects", "ordering", "on_board", "ready_to_cut"];

const nowIso = () => new Date().toISOString();
const userId = (req) => (req && req.user && req.user.id != null ? req.user.id : null);

function requireJob(db, jobId) {
  const job = db.prepare("SELECT * FROM jobs WHERE id = ?").get(jobId);
  if (!job) throw notFound();
  return job;
}

// ---- owners ----------------------------------------------------------------------------------

// Every enabled user holding design.view (the owner holds every key), A to Z, with the linked board
// worker's hue (null when none): [{id, name, hue}].
function owners(db) {
  const users = db
    .prepare(
      `SELECT u.id, u.display_name, u.is_owner, w.hue FROM users u LEFT JOIN workers w ON w.id = u.worker_id
        WHERE u.disabled = 0 ORDER BY u.display_name COLLATE NOCASE, u.id`
    )
    .all();
  const rolesOf = db.prepare("SELECT role FROM user_roles WHERE user_id = ?");
  const overridesOf = db.prepare("SELECT feature_key, effect FROM permission_overrides WHERE user_id = ?");
  return users
    .filter((u) =>
      computeEffective(rolesOf.all(u.id).map((r) => r.role), overridesOf.all(u.id), Number(u.is_owner) === 1).has("design.view")
    )
    .map((u) => ({ id: u.id, name: u.display_name, hue: u.hue == null ? null : u.hue }));
}

// null clears the owner. Anyone else must be in owners(). Throws 400 before anything is written.
function checkOwner(db, v) {
  if (v === null) return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw bad("ownerId must be a user id or null");
  const o = owners(db).find((u) => u.id === n);
  if (!o) throw bad("The owner must be an active user with Projects access");
  return o;
}

function setOwner(db, req, jobId, v) {
  const owner = checkOwner(db, v);
  return db.transaction(() => {
    const job = requireJob(db, jobId);
    const next = owner ? owner.id : null;
    if (job.project_owner_id === next) return false;
    const before = job.project_owner_id;
    db.prepare("UPDATE jobs SET project_owner_id = ?, updated_at = ? WHERE id = ?").run(next, nowIso(), jobId);
    const prev = before == null ? null : db.prepare("SELECT display_name FROM users WHERE id = ?").get(before);
    audit.log(req, {
      action: "job.owner",
      entityType: "job",
      entityId: jobId,
      before: { ownerId: before, name: prev ? prev.display_name : null },
      after: { ownerId: next, name: owner ? owner.name : null },
    });
    // jobs-tradify-contracts section 3: the new project manager is told, unless they assigned themselves.
    if (next != null && !(req && req.user && Number(req.user.id) === Number(next))) {
      require("./notify").toUser(db, next, {
        kind: "job.pm_assigned",
        title: `You are project manager for ${job.name}`,
        body: `${job.job_number || ""} · ${job.client_name || ""}`,
        link: `/job.html?id=${jobId}`,
        entityType: "job",
        entityId: jobId,
      });
    }
    // 0.2.2 (m23-contracts section 3): a Won job given an owner moves to Projects (an audited stage
    // move). A job the board holds stays where it is.
    if (owner && jobstage.pipelineStage(job) === "won") {
      try {
        jobstage.moveStage(db, jobId, { stage: "projects", from: "won" }, req);
      } catch (e) {
        if (!(e instanceof HttpError)) throw e;
      }
    }
    return true;
  })();
}

// ---- the hours summary -------------------------------------------------------------------------

// Board bookings: one person on one day of a job's week row is one person-day. Days up to and
// including today are "to date", later ones "ahead". The board holds days, not hours.
function bookedDays(db, jobId) {
  const today = sydneyToday();
  const rows = db
    .prepare(
      `SELECT wr.panel, wr.week_start, a.day FROM assignments a JOIN week_rows wr ON wr.id = a.week_row_id
        WHERE wr.job_id = ?`
    )
    .all(jobId);
  const out = { manufacturing: { toDate: 0, ahead: 0 }, installing: { toDate: 0, ahead: 0 } };
  for (const r of rows) {
    const panel = out[r.panel];
    if (!panel || !(r.day in DAY_IDX)) continue;
    const [y, m, d] = r.week_start.split("-").map(Number);
    const date = new Date(Date.UTC(y, m - 1, d + DAY_IDX[r.day])).toISOString().slice(0, 10);
    if (date <= today) panel.toDate += 1;
    else panel.ahead += 1;
  }
  return out;
}

function hours(db, jobId) {
  const quoted = require("./bonuses").joinrHours(db, jobId);
  return {
    quotedFactoryMin: quoted ? quoted.quotedFactoryMin : null,
    quotedInstallMin: quoted ? quoted.quotedInstallMin : null,
    booked: bookedDays(db, jobId),
  };
}

// ---- the lines -----------------------------------------------------------------------------------

// The lines an order list is made of: live and not left out (skip_order, 0.2.26). A left-out line is
// in none of finalise, problems, the fingerprint or send; notInOrder() lists them.
function liveLines(db, jobId) {
  const rows = db.prepare(`${materials.SELECT} WHERE m.job_id = ? AND m.removed_at IS NULL AND m.skip_order = 0`).all(jobId);
  return materials.sortLines(rows.map(materials.present));
}

function notInOrder(db, jobId) {
  const rows = db.prepare(`${materials.SELECT} WHERE m.job_id = ? AND m.removed_at IS NULL AND m.skip_order = 1`).all(jobId);
  return materials.sortLines(rows.map(materials.present));
}

// The fields an order list freezes, per line.
const frozen = (l) => ({
  id: l.id,
  section: l.section,
  name: l.name,
  qty: l.qty,
  unit: l.unit,
  colour: l.colour,
  finish: l.finish,
  brand: l.brand,
  code: l.code,
  supplier: l.supplier,
  notes: l.notes,
  hardware: HARDWARE_SECTIONS.has(l.section),
});

function fingerprint(lines) {
  return crypto.createHash("sha256").update(JSON.stringify(lines.map(frozen))).digest("hex");
}

// 0.2.43: a sent revision whose live lines include one with no order line behind it (the catalogue
// filter removed its To order line, then the item was switched back on) counts as changed, so it can be
// sent again without editing a line. A line whose order line was deleted or cancelled on Orders keeps its
// order_id, so this never fires for those.
const unsentAfterSend = (latest, lines) => !!(latest && latest.sent_at && lines.some((l) => l.orderId == null));
const changedSince = (latest, lines) => latest.fingerprint !== fingerprint(lines) || unsentAfterSend(latest, lines);

// The lines a finalise or send refuses: no supplier, no quantity above 0, or (0.2.44, Todd 2026-12-10) no
// colour in a section that needs one. Ordered, received and stock-covered lines never hold anything up.
function problemsOf(lines) {
  const out = [];
  for (const l of lines) {
    if (l.orderLock) continue;
    const missing = materials.missingOf(l);
    if (missing.length) out.push({ id: l.id, name: l.name, missing });
  }
  return out;
}

const presentList = (r) => ({
  revision: r.revision,
  lineCount: r.line_count,
  finalisedAt: r.finalised_at,
  finalisedBy: r.finalised_by_name || null,
  sentAt: r.sent_at || null,
  sentBy: r.sent_by_name || null,
});

const LIST_SELECT = `SELECT l.*, uf.display_name AS finalised_by_name, us.display_name AS sent_by_name
  FROM project_order_lists l LEFT JOIN users uf ON uf.id = l.finalised_by LEFT JOIN users us ON us.id = l.sent_by`;

function revisions(db, jobId) {
  return db.prepare(`${LIST_SELECT} WHERE l.job_id = ? ORDER BY l.id ASC`).all(jobId);
}

// The lines a revision froze.
function frozenLines(rev) {
  try {
    return JSON.parse(rev.lines_json);
  } catch (_) {
    return [];
  }
}

// A, B, ... Z, then AA, AB, ...
function nextRevision(n) {
  let s = "";
  let i = n;
  do {
    s = String.fromCharCode(65 + (i % 26)) + s;
    i = Math.floor(i / 26) - 1;
  } while (i >= 0);
  return s;
}

// ---- the project page ----------------------------------------------------------------------------

// 0.2.2: the latest revision and whether the live lines changed since: {current: rev | null,
// changed: bool | null}. "Order list ready" is a current revision with no change (lib/projectsteps.js).
function listState(db, jobId) {
  const latest = db.prepare(`${LIST_SELECT} WHERE l.job_id = ? ORDER BY l.id DESC LIMIT 1`).get(jobId);
  if (!latest) return { current: null, changed: null };
  return { current: presentList(latest), changed: changedSince(latest, liveLines(db, jobId)) };
}

function summary(db, jobId) {
  const steps = require("./projectsteps");
  const job = requireJob(db, jobId);
  const lines = liveLines(db, jobId);
  const revs = revisions(db, jobId);
  const latest = revs.length ? revs[revs.length - 1] : null;
  const changed = latest ? changedSince(latest, lines) : null;
  const owner =
    job.project_owner_id == null
      ? null
      : db
          .prepare("SELECT u.id, u.display_name AS name, w.hue FROM users u LEFT JOIN workers w ON w.id = u.worker_id WHERE u.id = ?")
          .get(job.project_owner_id) || null;
  return {
    job: {
      id: job.id,
      name: job.name,
      clientName: job.client_name,
      siteAddress: job.site_address,
      quoteNumber: job.quote_number,
      stage: job.stage,
      pipelineStage: jobstage.pipelineStage(job),
      sentToOrderingAt: job.sent_to_ordering_at || null,
      projectNotes: job.project_notes || "",
      requestedInstallDate: job.requested_install_date || null,
      promisedInstallDate: job.promised_install_date || null,
      // 0.2.47: a cancelled job (stage lost) reads Cancelled, with its reason (public/jobprogress.js).
      cancelledAt: job.cancelled_at || null,
      cancelledReason: job.cancelled_reason || null,
      owner: owner ? { id: owner.id, name: owner.name, hue: owner.hue == null ? null : owner.hue } : null,
      // Job % complete (lib/jobprogress.js).
      ...require("./jobprogress").fields(require("./jobprogress").forRows(db, [job]).get(Number(job.id))),
    },
    hours: hours(db, jobId),
    // 0.2.2 (m23-contracts section 2): the steps, their marks and the check measures.
    steps: steps.stepsOf(db, jobId),
    marks: steps.marksOf(db, jobId).marks,
    checkMeasures: steps.checkMeasuresOf(db, jobId),
    materials: lines.filter((l) => !HARDWARE_SECTIONS.has(l.section)),
    hardware: lines.filter((l) => HARDWARE_SECTIONS.has(l.section)),
    sections: materials.SECTIONS,
    notInOrder: notInOrder(db, jobId),
    problems: problemsOf(lines),
    orderList: {
      current: latest ? presentList(latest) : null,
      changed,
      nextRevision: nextRevision(revs.length),
      revisions: revs.map(presentList),
    },
  };
}

function setNotes(db, req, jobId, v) {
  if (typeof v !== "string") throw bad("notes must be text");
  if (v.length > NOTES_MAX) throw bad(`notes must be ${NOTES_MAX} characters or fewer`);
  return db.transaction(() => {
    const job = requireJob(db, jobId);
    if ((job.project_notes || "") === v) return false;
    db.prepare("UPDATE jobs SET project_notes = ?, updated_at = ? WHERE id = ?").run(v, nowIso(), jobId);
    audit.log(req, {
      action: "job.project_notes",
      entityType: "job",
      entityId: jobId,
      before: { projectNotes: job.project_notes || "" },
      after: { projectNotes: v },
    });
    return true;
  })();
}

// ---- finalise and send -------------------------------------------------------------------------

// opts.resend: freeze a revision even though the list matches the last one (sendCard, when a ticked line
// has no live order line any more).
function finalise(db, req, jobId, opts = {}) {
  return db.transaction(() => {
    requireJob(db, jobId);
    const lines = liveLines(db, jobId);
    if (!lines.length) throw bad("Add materials or hardware before finalising");
    const problems = problemsOf(lines);
    if (problems.length) {
      throw new HttpError(400, `${materials.problemText(problems)} before finalising`, { problems });
    }
    const revs = revisions(db, jobId);
    const fp = fingerprint(lines);
    const latest = revs.length ? revs[revs.length - 1] : null;
    if (latest && latest.fingerprint === fp && !unsentAfterSend(latest, lines) && !opts.resend) {
      throw conflict(`Nothing has changed since revision ${latest.revision}`);
    }
    const revision = nextRevision(revs.length);
    const info = db
      .prepare(
        `INSERT INTO project_order_lists (job_id, revision, lines_json, line_count, fingerprint, finalised_at, finalised_by)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(jobId, revision, JSON.stringify(lines.map(frozen)), lines.length, fp, nowIso(), userId(req));
    audit.log(req, {
      action: "project.finalise",
      entityType: "job",
      entityId: jobId,
      after: { revision, listId: Number(info.lastInsertRowid), lineCount: lines.length },
    });
    return summary(db, jobId);
  })();
}

// One revision with its lines, for the print page.
function orderList(db, jobId, revision) {
  const job = requireJob(db, jobId);
  const rev = typeof revision === "string" ? revision.trim().toUpperCase() : "";
  const row = rev && db.prepare(`${LIST_SELECT} WHERE l.job_id = ? AND l.revision = ?`).get(jobId, rev);
  if (!row) throw notFound();
  const lines = frozenLines(row);
  const owner = job.project_owner_id == null ? null : db.prepare("SELECT display_name FROM users WHERE id = ?").get(job.project_owner_id);
  const latest = db.prepare("SELECT revision FROM project_order_lists WHERE job_id = ? ORDER BY id DESC LIMIT 1").get(jobId);
  return {
    job: {
      id: job.id,
      name: job.name,
      clientName: job.client_name,
      siteAddress: job.site_address,
      quoteNumber: job.quote_number,
      owner: owner ? owner.display_name : null,
    },
    ...presentList(row),
    superseded: !!(latest && latest.revision !== row.revision),
    sections: materials.SECTIONS,
    materials: lines.filter((l) => !l.hardware),
    hardware: lines.filter((l) => l.hardware),
  };
}

// What a To order line's order line must change to, given the line as it was last sent and as it is now.
// Only what the change touches: an edit made on Ordering > Orders to anything else stays. `was` and `now`
// are compared in today's wording, so an order line in the old wording (its number in the text, no
// quantity) is not a change by itself. Once its text or quantity does change, it gets the new text and
// its quantity together, so the number is never lost or in both places.
function orderPatch(was, now, order) {
  const patch = {};
  if (was.supplier !== now.supplier) patch.supplier = now.supplier;
  if ((was.notes || "") !== (now.notes || "")) patch.notes = now.notes || "";
  const text = materials.orderDescription(now);
  const textWas = materials.orderDescription(was);
  const qty = materials.orderQuantity(now);
  const qtyChanged = was.qty !== now.qty;
  if (textWas !== text) patch.description = text;
  else if (qtyChanged && order.description !== text) {
    // The old wording, or a text someone typed on Orders: drop the old number off the end, keep the rest.
    const old = materials.oldOrderDescription(was);
    const tail = [old.tail, materials.oldOrderDescription({ ...was, unit: null }).tail].find((t) => t && order.description.endsWith(", " + t));
    if (order.description === old.text) patch.description = text;
    else if (tail) patch.description = order.description.slice(0, -(tail.length + 2));
  }
  const numberWasInText = order.quantity == null && order.description !== textWas;
  if (qtyChanged || (patch.description !== undefined && numberWasInText)) {
    if (order.quantity !== qty) patch.quantity = qty;
  }
  return Object.keys(patch).length ? patch : null;
}

// Needs a finalised latest revision with no changes since. Each frozen line still live and without
// a live order line becomes a to_order order line from its supplier (suppliers A to Z, then the
// list's order). 0.2.44 (Todd 2026-12-10): a line still To order whose material line changed since it was
// last sent has its order line updated, through orders.updateLine; ordered, received, reserved and
// unchanged lines are skipped. The job moves to Ordering (from Won or Projects).
// opts.was: Map of line id -> the line before this save, for a line in no sent revision (sendCard).
function send(db, req, jobId, opts = {}) {
  const orders = require("./orders");
  return db.transaction(() => {
    const job = requireJob(db, jobId);
    const shown = jobstage.pipelineStage(job);
    // M24: a job already placed on the board (or at Ready to cut) can still send a later revision.
    if (!SENDABLE_STAGES.includes(shown)) {
      throw conflict("Only a job at Won, Projects, Ordering, Ready to cut or On board can be sent to Ordering");
    }
    // 0.2.2 (m23-contracts section 4).
    if (!job.requested_install_date) throw bad("Enter a requested install date before sending to Ordering");
    const revs = revisions(db, jobId);
    const latest = revs.length ? revs[revs.length - 1] : null;
    if (!latest) throw conflict("Finalise the order list first");
    const live = liveLines(db, jobId);
    if (latest.fingerprint !== fingerprint(live)) {
      throw conflict(`The list has changed since revision ${latest.revision}. Finalise it again first.`);
    }
    if (latest.sent_at) throw conflict(`Revision ${latest.revision} has already been sent to Ordering`);
    // A revision finalised before 0.2.44 may hold a line with no colour.
    const problems = problemsOf(live);
    if (problems.length) throw new HttpError(400, `${materials.problemText(problems)} before sending`, { problems });
    const sentBefore = revs.filter((r) => r.sent_at).pop() || null;
    const was = new Map(sentBefore ? frozenLines(sentBefore).map((l) => [l.id, l]) : []);
    // A line already ordered may have no supplier of its own (it was typed on the order).
    const lines = frozenLines(latest)
      .map((l, i) => ({ ...l, i }))
      .sort((a, b) => (a.supplier || "").localeCompare(b.supplier || "", "en", { sensitivity: "base" }) || a.i - b.i);
    const removed = [...was.values()].filter((l) => !lines.some((x) => x.id === l.id)).length;
    const created = [];
    const updated = [];
    const skipped = [];
    const now = nowIso();
    for (const l of lines) {
      const row = db.prepare(`${materials.SELECT} WHERE m.id = ? AND m.job_id = ? AND m.removed_at IS NULL`).get(l.id, jobId);
      if (!row) continue;
      const line = materials.present(row);
      if (line.ordered) {
        const before = was.get(l.id) || (opts.was && opts.was.get(l.id));
        const order = db.prepare("SELECT description, quantity FROM orders WHERE id = ?").get(line.orderId);
        const patch = line.orderLock || !before ? null : orderPatch(before, l, order);
        if (patch) {
          orders.updateLine(db, line.orderId, patch, req);
          updated.push({ id: l.id, orderId: line.orderId });
        } else skipped.push({ id: l.id, reason: "already ordered" });
        continue;
      }
      const r = orders.createLine(db, jobId, { supplier: l.supplier, description: materials.orderDescription(l), quantity: materials.orderQuantity(l), notes: l.notes || "" }, req);
      db.prepare("UPDATE job_materials SET order_id = ?, updated_at = ?, updated_by = ? WHERE id = ?").run(r.order.id, now, userId(req), l.id);
      created.push({ id: l.id, orderId: r.order.id, supplier: l.supplier });
    }
    db.prepare("UPDATE project_order_lists SET sent_at = ?, sent_by = ? WHERE id = ?").run(now, userId(req), latest.id);
    if (shown === "won" || shown === "projects") jobstage.moveStage(db, jobId, { stage: "ordering", from: job.stage }, req);
    // M24 (m24-contracts section 2 and 3): the deposit, then the board row N weeks out.
    const handoff = require("./handoffs").onSent(db, req, jobId);
    const suppliers = [...new Set(created.map((c) => c.supplier))];
    audit.log(req, {
      action: "project.send",
      entityType: "job",
      entityId: jobId,
      after: { revision: latest.revision, created, updated, removed, skipped, suppliers },
    });
    // 0.2.2 (m23-contracts section 5): the order managers are told.
    require("./projectsteps").sentAlert(db, req, jobId, {
      revision: latest.revision,
      created: created.length,
      updated: updated.length,
      removed,
      suppliers,
      again: !!sentBefore,
    });
    return {
      revision: latest.revision,
      first: !sentBefore,
      created: created.length,
      updated: updated.length,
      removed,
      skipped: skipped.length,
      suppliers,
      depositDue: !!handoff.deposit,
      placed: handoff.placed,
      ...summary(db, jobId),
    };
  })();
}

// ---- send to orders, in one step (0.2.26) -------------------------------------------------------

// Read-only: what Send to orders would do, and why it cannot yet. `fingerprint` is the live list's, the
// token send-now wants back. The rules themselves stay in finalise() and send(); `reasons` only reads
// the same facts (problemsOf, the stage list, the dates) so the page can say so before the press.
function sendPreview(db, jobId) {
  const job = requireJob(db, jobId);
  const lines = liveLines(db, jobId);
  const revs = revisions(db, jobId);
  const latest = revs.length ? revs[revs.length - 1] : null;
  const fp = fingerprint(lines);
  const changed = !latest || changedSince(latest, lines);
  const problems = problemsOf(lines);
  const shown = jobstage.pipelineStage(job);
  const reasons = [];
  if (!lines.length) reasons.push("Add materials before sending.");
  if (problems.length) reasons.push(`${materials.problemText(problems)}.`);
  if (!job.requested_install_date) reasons.push("Enter a requested install date.");
  if (!SENDABLE_STAGES.includes(shown)) reasons.push("This job's stage cannot be sent to Ordering.");
  if (!changed && latest.sent_at) reasons.push(`Revision ${latest.revision} has already been sent. Change a line to send another.`);
  const suppliers = [...new Set(lines.map((l) => l.supplier).filter(Boolean))].sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" }));
  const ready = reasons.length === 0;
  const place = require("./handoffs").previewSent(db, jobId);
  return {
    lines,
    lineCount: lines.length,
    problems,
    suppliers,
    ready,
    reasons,
    fingerprint: fp,
    latest: latest ? { revision: latest.revision, sentAt: latest.sent_at || null, changed } : null,
    sent: revs.some((r) => r.sent_at),
    revision: changed ? nextRevision(revs.length) : latest.revision,
    willFinalise: changed,
    requestedInstallDate: job.requested_install_date || null,
    depositWillBeRaised: place.deposit,
    depositWaitsForValue: place.deposit && job.value_cents == null,
    boardWeek: place.weekStart,
    stage: shown,
  };
}

// One transaction: the fingerprint must still be the live list's (409), the list is finalised when it
// changed or has no revision (finalise()), then the existing send(). Any refusal from either rolls
// everything back: no revision, no stage move, no deposit, no order lines. A repeat press with the same
// fingerprint finds the revision already sent and send() refuses it.
function sendNow(db, req, jobId, fp) {
  if (typeof fp !== "string" || !fp) throw bad("fingerprint is required");
  return db.transaction(() => {
    requireJob(db, jobId);
    const revs = revisions(db, jobId);
    const latest = revs.length ? revs[revs.length - 1] : null;
    const live = liveLines(db, jobId);
    const now = fingerprint(live);
    if (fp !== now) throw conflict("The list changed. Review it and send again.");
    if (!latest || changedSince(latest, live)) finalise(db, req, jobId);
    return send(db, req, jobId);
  })();
}

// The Send to order card popup's send (lib/ordercard.js, inside its transaction): like sendNow, but every
// ticked line ends up on the card, so a line whose order line was cancelled or deleted on Orders is sent again.
function sendCard(db, req, jobId, was) {
  return db.transaction(() => {
    const revs = revisions(db, jobId);
    const latest = revs.length ? revs[revs.length - 1] : null;
    const live = liveLines(db, jobId);
    const problems = problemsOf(live);
    if (problems.length) throw new HttpError(400, `${materials.problemText(problems)} before sending`, { problems });
    const resend = !!(latest && latest.sent_at && live.some((l) => !l.ordered));
    if (!latest || resend || changedSince(latest, live)) finalise(db, req, jobId, { resend });
    else if (latest.sent_at) throw conflict("Nothing on the order card has changed since it was sent. Press Save to keep other changes.");
    return send(db, req, jobId, { was });
  })();
}

module.exports = {
  sendCard,
  problemsOf,
  SENDABLE_STAGES,
  sendPreview,
  sendNow,
  notInOrder,
  HARDWARE_SECTIONS,
  owners,
  checkOwner,
  setOwner,
  bookedDays,
  summary,
  listState,
  setNotes,
  finalise,
  orderList,
  send,
  nextRevision,
};
