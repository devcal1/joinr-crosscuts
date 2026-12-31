// Invoices: event hooks, the suggested split, issuing, voiding and payment
// marks. See docs/plans/m2-contracts.md sections 2 and 3.
//
// Everything is synchronous, takes the better-sqlite3 handle first and is safe
// inside a caller's db.transaction. The three event hooks (onScheduled,
// onMaterialsOrdered, onCompleted) run in their own savepoint and never throw,
// so an invoice problem can never block a board edit. The other functions
// throw HttpError ({status, message}) on a rule break; the routes map those to
// 4xx.
const audit = require("./audit");
const notify = require("./notify");
const automessages = require("./automessages");
const settings = require("./settings");
const split = require("./invoicesplit");
const { DATE_RE, sydneyToday, addDays, parseDateUTC, formatDateUTC, nowIso } = require("./time");

// jobstage.js requires this file at load time, and issue() needs jobstage's
// setStage, so jobstage is required lazily inside issue() to avoid the cycle.

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const bad = (msg) => new HttpError(400, msg);
const notFound = () => new HttpError(404, "Not found");
const conflict = (msg) => new HttpError(409, msg);

const KINDS = ["deposit", "progress", "final", "extra"];
const KIND_LABEL = { deposit: "Deposit", progress: "Progress", final: "Final", extra: "Extra" };
const DUE_BODY = {
  scheduled: "The job has been scheduled.",
  materials_ordered: "Materials have been ordered.",
  completed: "The job is complete.",
  manual: "",
};
// M24 (docs/plans/m24-contracts.md section 3): invoices.due_trigger, for reasons the due_reason
// CHECK can't hold.
const TRIGGER_BODY = {
  order_list_sent: "The order list was sent to Ordering.",
};

// --- small helpers ---------------------------------------------------------

function validDate(s) {
  if (typeof s !== "string" || !DATE_RE.test(s)) return false;
  const d = parseDateUTC(s);
  return !Number.isNaN(d.getTime()) && formatDateUTC(d) === s; // rejects 2026-02-31
}

// "2026-10-05" -> "5 Oct 2026".
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function dayLabel(s) {
  const [y, m, d] = s.split("-").map(Number);
  return `${d} ${MONTH_NAMES[m - 1]} ${y}`;
}

// 1234567 -> "$12,345.67" (negative: "-$12.00").
function money(cents) {
  const neg = cents < 0;
  const abs = Math.abs(cents);
  const dollars = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${neg ? "-" : ""}$${dollars}.${String(abs % 100).padStart(2, "0")}`;
}

function camel(col) {
  return col.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
}

function getInvoice(db, id) {
  const inv = db.prepare("SELECT * FROM invoices WHERE id = ?").get(id);
  if (!inv) throw notFound();
  return inv;
}

function getJob(db, id) {
  return db.prepare("SELECT * FROM jobs WHERE id = ?").get(id);
}

// --- amounts and lines -----------------------------------------------------

// The built-in 10 / 50 / 40 split of a GST-inclusive value; the three always add up to
// the value exactly. A null value gives null; extras have no suggestion. Kept for callers
// without a job row; the job's own split is partCents (0.2.37, lib/invoicesplit.js).
function suggestedCents(valueCents, kind) {
  if (valueCents == null) return null;
  const deposit = Math.round(valueCents * 0.1);
  const progress = Math.round(valueCents * 0.5);
  if (kind === "deposit") return deposit;
  if (kind === "progress") return progress;
  if (kind === "final") return valueCents - deposit - progress;
  return null;
}

// 0.2.37: the split part of an invoice row on its job ({partNo, part, n}, or null for extras).
function partOf(inv, job) {
  if (!inv || inv.kind === "extra") return null;
  const parts = split.forJob(job);
  const n = parts.length;
  let partNo = split.partNoOf(inv, n);
  if (partNo > n) partNo = n;
  return { partNo, part: parts[partNo - 1], n, parts };
}

// The suggested amount of an invoice from its job's split (null: no value, or an extra).
function partCents(db, inv, job) {
  const p = partOf(inv, job);
  if (!p || !job) return null;
  return split.centsFor(job.value_cents, p.parts, p.partNo, issuedByPart(db, inv.job_id, p.n));
}

// What each part of a job's split was issued for: Map of part number to cents (issued and paid ones only).
function issuedByPart(db, jobId, n) {
  const out = new Map();
  for (const r of db.prepare("SELECT kind, part_no, status, total_cents FROM invoices WHERE job_id = ? AND kind <> 'extra' AND status IN ('issued','paid') AND total_cents IS NOT NULL ORDER BY id").all(jobId)) {
    out.set(Math.min(split.partNoOf(r, n), n), r.total_cents);
  }
  return out;
}

// "Deposit (10%) of quote JRQ22961: Smith kitchen, 12 Rose St" (the quote part
// only when the job has a quote number). `job` is a jobs row. `inv` (optional) picks the part of
// the job's split; without it the kind's built-in label is used. `cents` (optional) is its amount: when that is not
// the part's plain share (it makes up for what is already issued), the % is left out.
function standardLine(job, kind, inv, cents) {
  let label = { deposit: "Deposit (10%)", progress: "Progress payment (50%)", final: "Final payment (40%)" }[kind];
  if (!label) return "";
  const p = inv ? partOf(inv, job) : null;
  // A part typed in dollars (0.2.59) has no % to print.
  const plain = p && (cents == null || cents === split.centsFor(job.value_cents, p.parts, p.partNo));
  if (p && p.part) label = split.isFixed(p.part) || !plain ? p.part.label : `${p.part.label} (${split.pctLabel(p.part.pct)})`;
  const name = (job && job.name) || "";
  const addr = job && (job.site_address || job.siteAddress);
  // A job named after its address prints it once.
  const site = addr && String(addr).trim().toLowerCase() !== name.trim().toLowerCase() ? addr : null;
  const quote = job && (job.quote_number || job.quoteNumber);
  return `${label}${quote ? ` of quote ${String(quote).trim()}` : ""}: ${name}${site ? `, ${site}` : ""}`;
}

// Lines of an invoice. While it is not yet issued and lines_custom = 0, this is
// one standard line with the suggested amount from the CURRENT job (a job value
// edited before issue flows through). Otherwise the stored invoice_lines.
// `job` and `stored` (the stored rows) are optional, to save queries in bulk.
function linesOf(db, inv, job, stored) {
  const live = !inv.lines_custom && (inv.status === "pending" || inv.status === "due" || inv.status === "waived");
  if (live) {
    if (inv.kind === "extra") return [];
    const j = job || getJob(db, inv.job_id);
    const cents = partCents(db, inv, j);
    return [{ id: null, description: standardLine(j, inv.kind, inv, cents), amountCents: cents == null ? 0 : cents }];
  }
  const rows =
    stored ||
    db
      .prepare("SELECT id, description, amount_cents FROM invoice_lines WHERE invoice_id = ? ORDER BY sort_order ASC, id ASC")
      .all(inv.id);
  return rows.map((l) => ({ id: l.id, description: l.description, amountCents: l.amount_cents }));
}

function linesFor(db, invoice) {
  return linesOf(db, invoice);
}

function sumLines(lines) {
  return lines.reduce((s, l) => s + l.amountCents, 0);
}

function isOverdue(inv, today) {
  return inv.status === "issued" && !!inv.due_date && inv.due_date < today;
}

// --- 0.2.49: part payments (docs/plans/invoice-lanes-plan.md) --------------------------------------
// bank_allocations (lib/bankpayments.js) spread a typed bank payment over invoices. An invoice stays
// 'issued' while it is part paid and becomes 'paid' when the allocations reach its total.

const UNDO_FIRST = "Undo the payment on Invoices > Payments and overdue first";

function allocatedCents(db, invoiceId) {
  return db.prepare("SELECT COALESCE(SUM(cents), 0) AS s FROM bank_allocations WHERE invoice_id = ?").get(invoiceId).s;
}

// Every invoice's allocated cents at once, for lists.
function allocatedMap(db) {
  return new Map(db.prepare("SELECT invoice_id, SUM(cents) AS s FROM bank_allocations GROUP BY invoice_id").all().map((r) => [r.invoice_id, r.s]));
}

// {paidCents, balanceCents} of an invoice. Paid is all of it; issued is what the allocations cover;
// a draft still owes its whole amount and a void or waived one owes nothing.
function paidFields(inv, total, allocated) {
  if (inv.status === "paid") return { paidCents: total, balanceCents: 0 };
  if (inv.status === "issued") {
    const paid = Math.min(allocated || 0, total);
    return { paidCents: paid, balanceCents: total - paid };
  }
  if (inv.status === "void" || inv.status === "waived") return { paidCents: 0, balanceCents: 0 };
  return { paidCents: 0, balanceCents: total };
}

function noAllocations(db, id, why) {
  if (allocatedCents(db, id) > 0) throw conflict(`${why}. ${UNDO_FIRST}`);
}

// The quote's description from the Joinr snapshot (the label, else the reference), or null.
function quoteDescriptionOf(db, jobId) {
  const row = db.prepare("SELECT payload FROM joinr_intake WHERE job_id = ? ORDER BY id DESC LIMIT 1").get(jobId);
  if (!row) return null;
  try {
    const p = JSON.parse(row.payload);
    const t = [p && p.label, p && p.reference].find((v) => typeof v === "string" && v.trim());
    return t ? t.trim().slice(0, 500) : null;
  } catch (e) {
    return null;
  }
}

// --- presentation ----------------------------------------------------------

function presentJob(job) {
  if (!job) return null;
  return {
    id: job.id,
    name: job.name,
    clientName: job.client_name,
    clientPhone: job.client_phone,
    clientEmail: job.client_email,
    siteAddress: job.site_address,
    clientAbn: job.client_abn,
    valueCents: job.value_cents,
    stage: job.stage,
  };
}

// The invoice object (contracts section 4).
function present(db, inv, today) {
  const t = today || sydneyToday();
  const job = getJob(db, inv.job_id);
  const lines = linesOf(db, inv, job);
  const total = inv.total_cents != null ? inv.total_cents : sumLines(lines);
  const out = {};
  for (const [col, v] of Object.entries(inv)) out[camel(col)] = v;
  const replacedBy = db
    .prepare("SELECT id FROM invoices WHERE replaces_id = ? ORDER BY id DESC LIMIT 1")
    .get(inv.id);
  out.lines = lines;
  out.totalCents = total;
  out.gstCents = inv.gst_cents != null ? inv.gst_cents : Math.round(total / 11);
  out.suggestedCents = job ? partCents(db, inv, job) : null;
  const p = partOf(inv, job);
  out.partNo = p ? p.partNo : null;
  out.partLabel = p && p.part ? p.part.label : null;
  out.partPct = p && p.part ? p.part.pct : null;
  out.partFixed = !!(p && p.part && split.isFixed(p.part));
  out.overdue = isOverdue(inv, t);
  Object.assign(out, paidFields(inv, total, allocatedCents(db, inv.id)));
  // Printed on the invoice: frozen at issue; a draft shows what it would take now.
  if (inv.status === "pending" || inv.status === "due") {
    out.clientPo = job ? job.client_po || null : null;
    out.quoteDescription = quoteDescriptionOf(db, inv.job_id);
  }
  out.job = presentJob(job);
  out.replacedById = replacedBy ? replacedBy.id : null;
  // 0.2.66: a draft that was issued before (it keeps its number), and whether this one may be un-issued.
  out.unissued = unissuedNote(db, inv);
  out.canUnissue = inv.status === "issued" && unissueProblem(db, inv) === null;
  // 0.2.7 (docs/plans/m28-contracts.md section 3): the follow-up interval in force and needs follow-up.
  delete out.followupDays;
  Object.assign(out, require("./followup").fieldsFor(db, inv, job ? job.client_name : null, t));
  return out;
}

// The table cell (contracts section 4).
function cellOf(db, inv, job, stored, today, allocated) {
  const lines = linesOf(db, inv, job, stored);
  const total = inv.total_cents != null ? inv.total_cents : sumLines(lines);
  return {
    ...paidFields(inv, total, allocated),
    origin: inv.origin,
    id: inv.id,
    kind: inv.kind,
    partNo: inv.kind === "extra" ? null : partOf(inv, job) ? partOf(inv, job).partNo : null,
    status: inv.status,
    number: inv.number,
    sentDate: inv.sent_date || null,
    totalCents: total,
    issueDate: inv.issue_date,
    dueDate: inv.due_date,
    paidDate: inv.paid_date,
    overdue: isOverdue(inv, today),
    myobEntered: !!inv.myob_entered_date,
    unissued: inv.status === "due" && !!inv.number, // 0.2.66: a draft that keeps the number it was issued with
    description: lines.length ? lines[0].description : "",
  };
}

// --- event hooks -----------------------------------------------------------

// Run `fn` in a savepoint; on any error log and return false. Never throws.
function hook(db, label, fn) {
  try {
    return db.transaction(fn)();
  } catch (e) {
    console.error(`[invoices] ${label} failed:`, e && e.message);
    return false;
  }
}

// Audit the invoice.due event and put one notification in the bell of everyone
// with invoices.edit.
function announceDue(db, invoiceId, req) {
  const inv = getInvoice(db, invoiceId);
  const job = getJob(db, inv.job_id);
  const total = sumLines(linesOf(db, inv, job));
  const hasAmount = inv.kind === "extra" || (job && job.value_cents != null);
  audit.log(req, {
    action: "invoice.due",
    entityType: "invoice",
    entityId: invoiceId,
    after: { jobId: inv.job_id, kind: inv.kind, status: "due", dueReason: inv.due_reason, dueTrigger: inv.due_trigger || null, amountCents: hasAmount ? total : null },
  });
  // Made by the Joinr pull, not a person: its switch is on Settings > Automatic messages (0.2.61).
  if (automessages.allowedFor(db, "joinr_invoice", req)) notify.toKey(db, "invoices.edit", {
    kind: "invoice.due",
    title: `${KIND_LABEL[inv.kind]} due: ${job ? job.name : "job " + inv.job_id}${hasAmount ? ", " + money(total) : ""}`,
    body: inv.ready_stage
      ? `The job reached ${split.STAGE_LABEL[inv.ready_stage] || inv.ready_stage}.`
      : DUE_BODY[inv.due_reason] || TRIGGER_BODY[inv.due_trigger] || "",
    link: `/invoices.html?invoice=${invoiceId}`,
    entityType: "invoice",
    entityId: invoiceId,
  });
}

function insertDue(db, jobId, kind, reason, trigger = null, partNo = null, readyStage = null) {
  const info = db
    .prepare(
      `INSERT INTO invoices (job_id, kind, status, became_due_date, due_reason, due_trigger, part_no, ready_stage)
       VALUES (?, ?, 'due', ?, ?, ?, ?, ?)`
    )
    .run(jobId, kind, sydneyToday(), reason, trigger, partNo, readyStage);
  return Number(info.lastInsertRowid);
}

// An invoice always has a value (Todd, 2026-10-11). A deposit, progress or final
// for a job with no value is held as 'pending' (its due_reason kept) and falls
// due in onValueSet when the job gets one; the job's value holders and accounts
// are told it is waiting. Otherwise it is due now, as before.
function raise(db, jobId, kind, reason, req, trigger = null, partNo = null, readyStage = null) {
  const job = getJob(db, jobId);
  if (job && job.value_cents == null) {
    const info = db
      .prepare(
        "INSERT INTO invoices (job_id, kind, status, due_reason, due_trigger, part_no, ready_stage, became_due_date) VALUES (?, ?, 'pending', ?, ?, ?, ?, ?)"
      )
      .run(jobId, kind, reason, trigger, partNo, readyStage, readyStage ? sydneyToday() : null);
    const id = Number(info.lastInsertRowid);
    audit.log(req, {
      action: "invoice.waiting",
      entityType: "invoice",
      entityId: id,
      after: { jobId, kind, status: "pending", dueReason: reason, ...(trigger ? { dueTrigger: trigger } : {}) },
    });
    const ids = [...notify.usersWithKey(db, "jobs.value"), ...notify.usersWithKey(db, "invoices.edit")];
    if (automessages.allowedFor(db, "joinr_invoice", req)) notify.toUsers(db, ids, {
      kind: "invoice.waiting",
      title: `${KIND_LABEL[kind]} waiting for a job value: ${job.name}`,
      body: "Set the job's value and the invoice falls due straight away.",
      link: `/job.html?id=${jobId}`,
      entityType: "invoice",
      entityId: id,
    });
    return id;
  }
  const id = insertDue(db, jobId, kind, reason, trigger, partNo, readyStage);
  announceDue(db, id, req);
  return id;
}

// --- 0.2.37: the split's ready stages and sending (docs/plans/invoices-tab-plan.md) -------------

// The part numbers of the job's split that already have a live (not void) invoice.
function livePartNos(db, job, parts) {
  const n = parts.length;
  const out = new Set();
  for (const inv of db.prepare("SELECT kind, part_no, status FROM invoices WHERE job_id = ? AND kind <> 'extra' AND status <> 'void'").all(job.id)) {
    if (split.isRemoved(inv, n)) continue;
    out.add(Math.min(split.partNoOf(inv, n), n));
  }
  return out;
}

// Raise every part of the job's split whose ready stage the job has reached and that has no live
// invoice yet (a job that skips a stage catches up). Jobs that are lost or archived raise nothing,
// and so does a job reaching Complete or later with no invoice at all (it predates invoice
// tracking, as onCompleted always had it). Returns the number raised. Never throws.
function syncReady(db, jobId, req) {
  return hook(db, "syncReady", () => {
    const job = getJob(db, jobId);
    if (!job || job.no_invoice_at) return 0; // "No invoice needed" raises nothing more
    const shown = require("./jobstage").pipelineStage(job);
    const at = split.idx(shown);
    if (at < 0) return 0;
    // A job with no invoice at all that is complete, or already has more than one board row, predates
    // invoice tracking (the old onCompleted and onScheduled rules): it gets none.
    if (!db.prepare("SELECT 1 AS x FROM invoices WHERE job_id = ? LIMIT 1").get(jobId)) {
      if (at >= split.idx("complete")) return 0;
      if (db.prepare("SELECT COUNT(*) AS n FROM week_rows WHERE job_id = ?").get(jobId).n > 1) return 0;
    }
    const parts = split.forJob(job);
    const have = livePartNos(db, job, parts);
    let made = 0;
    parts.forEach((p, i) => {
      const partNo = i + 1;
      if (have.has(partNo) || split.idx(p.ready) > at) return;
      raise(db, jobId, split.kindFor(partNo, parts.length), null, req, null, partNo, p.ready);
      made += 1;
    });
    return made;
  });
}

// An invoice was sent for the first time (email or Mark sent): move its job on to the part's
// "moves job to" stage, when the job is still before it. Never throws: a stage rule that refuses
// (e.g. the job is on the board) leaves the stage alone and the send stands.
function onSent(db, invoiceId, req) {
  return hook(db, "onSent", () => {
    // 0.2.66: the corrected copy of an un-issued invoice that was already sent never moves the job a second time.
    if (wasSentBefore(db, invoiceId)) return false;
    const inv = getInvoice(db, invoiceId);
    const job = getJob(db, inv.job_id);
    const p = partOf(inv, job);
    if (!p || !p.part || !p.part.next) return false;
    const jobstage = require("./jobstage");
    const shown = jobstage.pipelineStage(job);
    const at = split.idx(shown);
    if (at < 0 || at >= split.idx(p.part.next)) return false;
    if (p.part.next === "invoiced") return jobstage.setStage(db, job.id, "invoiced", req, null, { by: "invoice.sent", invoiceId });
    try {
      return db.transaction(() => jobstage.moveStage(db, job.id, { stage: p.part.next }, req, { override: true }).changed)();
    } catch (e) {
      console.error(`[invoices] onSent move to ${p.part.next} skipped:`, e && e.message);
      return false;
    }
  });
}

// The unsent part a hand move would leave behind: the job sits at or past the part's ready stage,
// before its "moves job to" stage, and `to` is at or past that stage. {invoiceId, label, pct, next}
// or null. Read only; for the warning on hand moves (job page, Pipeline).
function heldFor(db, jobId, to) {
  const job = getJob(db, jobId);
  if (!job) return null;
  const at = split.idx(require("./jobstage").pipelineStage(job));
  const target = split.idx(to);
  if (at < 0 || target < 0) return null;
  const parts = split.forJob(job);
  const n = parts.length;
  const invs = db
    .prepare("SELECT * FROM invoices WHERE job_id = ? AND kind <> 'extra' AND status IN ('pending','due','issued') AND sent_date IS NULL ORDER BY id")
    .all(jobId);
  for (const inv of invs) {
    const partNo = Math.min(split.partNoOf(inv, n), n);
    const part = parts[partNo - 1];
    if (!part || !part.next) continue;
    const nx = split.idx(part.next);
    if (at >= split.idx(part.ready) && at < nx && target >= nx) {
      return { invoiceId: inv.id, label: part.label, pct: part.pct, next: part.next };
    }
  }
  return null;
}

// M24 (docs/plans/m24-contracts.md section 3): Send to Ordering makes the deposit due, once: a job
// with a deposit in any status gets no second one (a re-send after revision B, or a job already
// placed on the board). The board-placement trigger (onScheduled) stays as the fallback for jobs
// that reach the board without a list. Never throws.
// 0.2.37: the split's ready stages decide (syncReady); this stays as the hook handoffs calls.
// Returns true when a deposit was raised by it (the Send to orders response's depositDue).
function onOrderListSent(db, jobId, req) {
  const count = () => db.prepare("SELECT COUNT(*) AS n FROM invoices WHERE job_id = ? AND kind = 'deposit'").get(jobId).n;
  const before = count();
  syncReady(db, jobId, req);
  return count() > before;
}

// The job now has a value: its deposit, progress and final invoices that were
// waiting for one fall due. Never throws (a savepoint, like the other hooks).
function onValueSet(db, jobId, req) {
  return hook(db, "onValueSet", () => {
    const job = getJob(db, jobId);
    if (!job || job.value_cents == null) return false;
    const waiting = db
      .prepare(
        "SELECT id FROM invoices WHERE job_id = ? AND kind IN ('deposit','progress','final') AND status = 'pending' ORDER BY id"
      )
      .all(jobId);
    for (const { id } of waiting) {
      db.prepare("UPDATE invoices SET status = 'due', became_due_date = ?, updated_at = ? WHERE id = ?").run(
        sydneyToday(),
        nowIso(),
        id
      );
      announceDue(db, id, req);
    }
    return waiting.length > 0;
  });
}

// A row was placed on the board. The first placement of a job that has no
// deposit in any status makes the deposit due, but only if that row is the
// job's only week row: the caller has already inserted it, so the count must be
// exactly 1 (a legacy job given a second row, in any week, gets no deposit).
// 0.2.37: placement on the board and "materials ordered" no longer raise invoices themselves; the
// split's ready stages do (syncReady, also run by every stage change). Kept as hooks for callers.
function onScheduled(db, jobId, weekStart, req) {
  if (typeof weekStart !== "string" || !DATE_RE.test(weekStart)) return false;
  return syncReady(db, jobId, req) > 0;
}

function onMaterialsOrdered(db, jobId, date, req) {
  return syncReady(db, jobId, req) > 0;
}

// The job is complete. Only for jobs that already have an invoice row (jobs
// that predate tracking get none): the final becomes due, and pending extras
// become due.
function onCompleted(db, jobId, req) {
  return hook(db, "onCompleted", () => {
    if (!getJob(db, jobId)) return false;
    if (!db.prepare("SELECT 1 AS x FROM invoices WHERE job_id = ? LIMIT 1").get(jobId)) return false;
    // 0.2.37: the final (and any other part ready by now) comes from the split's ready stages.
    let made = syncReady(db, jobId, req) > 0;
    const pending = db
      .prepare("SELECT id FROM invoices WHERE job_id = ? AND kind = 'extra' AND status = 'pending' ORDER BY id")
      .all(jobId);
    for (const { id } of pending) {
      db.prepare(
        "UPDATE invoices SET status = 'due', became_due_date = ?, due_reason = 'completed', updated_at = ? WHERE id = ?"
      ).run(sydneyToday(), nowIso(), id);
      announceDue(db, id, req);
      made = true;
    }
    return made;
  });
}

// --- issuing and the state changes -----------------------------------------

// The sum of the job's deposit, progress and final invoices that are issued or
// paid, leaving out invoice `exceptId` (extras and voids never count).
function invoicedBeforeCents(db, jobId, exceptId) {
  return db
    .prepare(
      `SELECT COALESCE(SUM(total_cents), 0) AS s FROM invoices
       WHERE job_id = ? AND id <> ? AND kind IN ('deposit','progress','final') AND status IN ('issued','paid')`
    )
    .get(jobId, exceptId).s;
}

// Issue a due invoice: number, frozen lines/total/GST, bill-to snapshot, dates,
// and the contract summary (job value and amount invoiced before this one).
// `opts.expectedTotalCents`, when given, must equal the live total. A due date already
// past is a 409 with needsConfirm until `opts.confirmDueDate` repeats that date. Issuing a
// final moves the job to the invoiced stage. Returns the new row.
function issue(db, id, req, opts) {
  return db.transaction(() => {
    const inv = getInvoice(db, id);
    if (inv.status !== "due") throw conflict(`Only a due invoice can be issued (this one is ${inv.status})`);
    // 0.2.42 (joinr-revision-guard-plan section 4): not while the job is out of step with Joinr.
    require("./joinrguard").assertJob(db, inv.job_id);
    if (!settings.businessReady(db)) {
      throw conflict("Business details are not set up yet (trading name, ABN and address are needed in Settings)");
    }
    const job = getJob(db, inv.job_id);
    if (!inv.lines_custom && inv.kind !== "extra") {
      const why = split.problem(split.forJob(job), job ? job.value_cents : null);
      if (why) throw conflict(why);
    }
    const lines = linesOf(db, inv, job);
    const total = sumLines(lines);
    if (!(total > 0)) throw conflict("The invoice total must be more than zero");
    const expected = opts && opts.expectedTotalCents;
    if (expected !== undefined && expected !== null && expected !== total) {
      throw conflict("The amount changed; check and issue again");
    }
    const billName = inv.bill_to_name || (job && job.client_name) || null;
    if (!billName) throw conflict("Bill-to name required");
    const today = sydneyToday();
    if (inv.due_date && inv.due_date < today && !(opts && opts.confirmDueDate === inv.due_date)) {
      const e = conflict(`This invoice is due on ${dayLabel(inv.due_date)}, before today. It will go out already overdue. Issue it anyway?`);
      e.extra = { needsConfirm: "dueDate", dueDate: inv.due_date };
      throw e;
    }
    const gst = Math.round(total / 11);

    // Take the next number (the series is locked once issuing starts). 0.2.66: an un-issued invoice keeps the
    // number it had, so issuing it again takes none and leaves the series where it is.
    const reissue = !!inv.number;
    let number = inv.number;
    if (!reissue) {
      const prefixSetting = settings.get(db, "invoice.prefix");
      const prefix = prefixSetting == null ? "CC-" : prefixSetting;
      const pad = parseInt(settings.get(db, "invoice.pad"), 10) || 4;
      let n = parseInt(settings.get(db, "invoice.next_number"), 10) || 1;
      do {
        number = prefix + String(n).padStart(pad, "0");
        n += 1;
      } while (db.prepare("SELECT 1 AS x FROM invoices WHERE number = ?").get(number));
      settings.set(db, "invoice.next_number", n, req, { audit: false });
    }

    // Materialise the lines (a live standard line becomes stored rows).
    if (!inv.lines_custom) {
      db.prepare("DELETE FROM invoice_lines WHERE invoice_id = ?").run(id);
      const ins = db.prepare(
        "INSERT INTO invoice_lines (invoice_id, sort_order, description, amount_cents) VALUES (?, ?, ?, ?)"
      );
      lines.forEach((l, i) => ins.run(id, i, l.description, l.amountCents));
    }

    const days = parseInt(settings.get(db, "invoice.default_days"), 10);
    const dueDate = inv.due_date || addDays(today, Number.isFinite(days) ? days : 10);
    const billAddress = inv.bill_to_address || (job && job.site_address) || null;
    const billAbn = inv.bill_to_abn || (job && job.client_abn) || null;
    const siteAddress = inv.site_address || (job && job.site_address) || null;
    const reference = inv.reference || (job && job.name) || null;
    const clientPo = inv.client_po || (job && job.client_po) || null;
    const quoteDescription = inv.quote_description || quoteDescriptionOf(db, inv.job_id);
    // Frozen now, before this one is marked issued, so a reprint never changes.
    const contractValue = job ? job.value_cents : null;
    const invoicedBefore = invoicedBeforeCents(db, inv.job_id, id);
    db.prepare(
      `UPDATE invoices SET status = 'issued', number = ?, total_cents = ?, gst_cents = ?,
         bill_to_name = ?, bill_to_address = ?, bill_to_abn = ?, site_address = ?, reference = ?,
         contract_value_cents = ?, invoiced_before_cents = ?, client_po = ?, quote_description = ?,
         issue_date = ?, due_date = ?, updated_at = ? WHERE id = ?`
    ).run(
      number, total, gst, billName, billAddress, billAbn, siteAddress, reference,
      contractValue, invoicedBefore, clientPo, quoteDescription,
      today, dueDate, nowIso(), id
    );

    audit.log(req, {
      action: "invoice.issue",
      entityType: "invoice",
      entityId: id,
      before: { status: "due" },
      after: { status: "issued", number, kind: inv.kind, jobId: inv.job_id, totalCents: total, gstCents: gst, issueDate: today, dueDate, ...(reissue ? { reissued: true } : {}) },
    });
    // 0.2.37: issuing no longer moves the stage; sending does (onSent).
    return getInvoice(db, id);
  })();
}

function needReason(reason) {
  const r = typeof reason === "string" ? reason.trim() : "";
  if (!r) throw bad("reason is required");
  if (r.length > 1000) throw bad("reason is too long");
  return r;
}

// The bill-to fields a person typed on an invoice: {column: value}. Issuing fills the blank ones from the job,
// so the row alone can't say which were typed; the audit log's last word on each field does.
const TYPED_COLS = ["bill_to_name", "bill_to_address", "bill_to_abn", "site_address"];
function typedBillTo(db, inv, cols = TYPED_COLS) {
  const out = {};
  const rows = db
    .prepare(
      "SELECT after_json FROM audit_log WHERE entity_type = 'invoice' AND entity_id = ? AND action IN ('invoice.create', 'invoice.update') ORDER BY id"
    )
    .all(String(inv.id));
  for (const r of rows) {
    let after = null;
    try {
      after = JSON.parse(r.after_json);
    } catch {
      continue;
    }
    for (const c of cols) {
      if (!after || after[c] === undefined) continue;
      if (after[c]) out[c] = inv[c];
      else delete out[c];
    }
  }
  return out;
}

// Void an issued (not paid) invoice. Its number is never reused. A new due
// copy (same kind, job, lines and typed bill-to, replaces_id = this one) is made for
// fixing. Its due date and client PO are worked out afresh when it is issued.
function voidInvoice(db, id, reason, req) {
  const why = needReason(reason);
  return db.transaction(() => {
    const inv = getInvoice(db, id);
    if (inv.status === "paid") throw conflict("A paid invoice can't be voided");
    if (inv.status !== "issued") throw conflict(`Only an issued invoice can be voided (this one is ${inv.status})`);
    noAllocations(db, id, "This invoice has bank payments against it");
    const lines = linesOf(db, inv);
    db.prepare("UPDATE invoices SET status = 'void', void_reason = ?, updated_at = ? WHERE id = ?").run(why, nowIso(), id);
    // The old row is void first, so the one-live-per-kind index lets the copy in.
    const info = db
      .prepare(
        `INSERT INTO invoices (job_id, kind, status, lines_custom, became_due_date, due_reason, replaces_id, part_no, ready_stage)
         VALUES (?, ?, 'due', 1, ?, 'manual', ?, ?, ?)`
      )
      .run(inv.job_id, inv.kind, sydneyToday(), id, inv.part_no, inv.ready_stage);
    const newId = Number(info.lastInsertRowid);
    const typed = typedBillTo(db, inv);
    for (const c of Object.keys(typed)) db.prepare(`UPDATE invoices SET ${c} = ? WHERE id = ?`).run(typed[c], newId);
    const ins = db.prepare(
      "INSERT INTO invoice_lines (invoice_id, sort_order, description, amount_cents) VALUES (?, ?, ?, ?)"
    );
    lines.forEach((l, i) => ins.run(newId, i, l.description, l.amountCents));
    audit.log(req, {
      action: "invoice.void",
      entityType: "invoice",
      entityId: id,
      before: { status: "issued", number: inv.number },
      after: { status: "void", reason: why, replacementId: newId },
    });
    audit.log(req, {
      action: "invoice.create",
      entityType: "invoice",
      entityId: newId,
      after: { jobId: inv.job_id, kind: inv.kind, status: "due", replacesId: id, ...typed },
    });
    return { voided: getInvoice(db, id), replacement: getInvoice(db, newId) };
  })();
}

// "Not needed": a pending or due invoice is set aside, with a reason.
function waive(db, id, reason, req) {
  const why = needReason(reason);
  return db.transaction(() => {
    const inv = getInvoice(db, id);
    if (inv.status !== "pending" && inv.status !== "due") {
      throw conflict(`Only a pending or due invoice can be waived (this one is ${inv.status})`);
    }
    // 0.2.66: an un-issued invoice keeps its number, which the client and MYOB may have; it is issued again and voided instead.
    if (inv.number) throw conflict(`${inv.number} was issued before, so it can't be waived. Issue it again and void it instead`);
    db.prepare("UPDATE invoices SET status = 'waived', waive_reason = ?, updated_at = ? WHERE id = ?").run(
      why,
      nowIso(),
      id
    );
    audit.log(req, {
      action: "invoice.waive",
      entityType: "invoice",
      entityId: id,
      before: { status: inv.status },
      after: { status: "waived", reason: why },
    });
    return getInvoice(db, id);
  })();
}

// Take a waived invoice back to due (the waive was a mistake), or back to
// pending when it is a deposit, progress or final and the job still has no value.
function unwaive(db, id, req) {
  return db.transaction(() => {
    const inv = getInvoice(db, id);
    if (inv.status !== "waived") throw conflict(`Only a waived invoice can be un-waived (this one is ${inv.status})`);
    const job = getJob(db, inv.job_id);
    if (job && job.no_invoice_at) throw conflict("This job is marked No invoice needed. Undo that first");
    // Past the end of a shortened split it would take the last part's amount and bill it twice.
    if (inv.kind !== "extra" && split.isRemoved(inv, split.forJob(job).length)) throw conflict("This part is no longer in the job's split. Change the split to bring it back");
    const to = inv.kind !== "extra" && (!job || job.value_cents == null) ? "pending" : "due";
    db.prepare("UPDATE invoices SET status = ?, waive_reason = NULL, updated_at = ? WHERE id = ?").run(to, nowIso(), id);
    audit.log(req, {
      action: "invoice.waive",
      entityType: "invoice",
      entityId: id,
      before: { status: "waived" },
      after: { status: to },
    });
    return getInvoice(db, id);
  })();
}

// The contract summary printed on an invoice. Issued, paid and void invoices
// use the figures frozen at issue (live only if those are null); drafts are live.
function contractOf(db, inv) {
  const frozen = inv.status === "issued" || inv.status === "paid" || inv.status === "void";
  if (frozen && inv.contract_value_cents != null && inv.invoiced_before_cents != null) {
    return { valueCents: inv.contract_value_cents, invoicedToDateCents: inv.invoiced_before_cents };
  }
  const job = getJob(db, inv.job_id);
  return { valueCents: job ? job.value_cents : null, invoicedToDateCents: invoicedBeforeCents(db, inv.job_id, inv.id) };
}

// 0.2.49: the whole payment schedule of an invoice's job, for the invoice PDF: each part of the job's
// split with its amount, state and (once raised) number, dates and what is paid. Amounts come from the
// part's own invoice once it has one, else from the job value frozen on this invoice at issue (so a
// printed invoice's schedule doesn't move when the job value changes). `current` marks this invoice's part.
function scheduleOf(db, inv) {
  if (inv.kind === "extra") return null;
  const job = getJob(db, inv.job_id);
  const parts = split.forJob(job);
  const n = parts.length;
  const frozen = ["issued", "paid", "void"].includes(inv.status) && inv.contract_value_cents != null ? inv.contract_value_cents : job ? job.value_cents : null;
  const mine = partOf(inv, job);
  const alloc = allocatedMap(db);
  const byPart = new Map();
  for (const r of db.prepare("SELECT * FROM invoices WHERE job_id = ? AND kind <> 'extra' AND status <> 'void' ORDER BY id").all(inv.job_id)) {
    if (!split.isRemoved(r, n)) byPart.set(Math.min(split.partNoOf(r, n), n), r);
  }
  // Only against today's value: an older invoice's schedule stays as it was printed.
  const issued = job && frozen === job.value_cents ? issuedByPart(db, inv.job_id, n) : null;
  return parts.map((p, i) => {
    const partNo = i + 1;
    const row = byPart.get(partNo);
    const planned = split.centsFor(frozen, parts, partNo, issued);
    const cents = row && row.total_cents != null ? row.total_cents : planned;
    const paid = row ? paidFields(row, cents || 0, alloc.get(row.id)).paidCents : 0;
    return {
      partNo,
      label: p.label,
      pct: split.isFixed(p) || cents !== split.centsFor(frozen, parts, partNo) ? null : p.pct,
      cents,
      state: row ? row.status : "later",
      number: row ? row.number : null,
      issueDate: row ? row.issue_date : null,
      dueDate: row ? row.due_date : null,
      paidDate: row ? row.paid_date : null,
      paidCents: paid,
      invoiceId: row ? row.id : null,
      current: !!mine && mine.partNo === partNo,
    };
  });
}

// --- 0.2.66: un-issue (docs/plans/invoice-unissue-plan.md) -----------------------------------------------------
// An issued invoice with nothing paid goes back to a draft (due) that can be edited, keeping its number; issue()
// gives it the same number again. What it was is kept in the audit row (invoice.unissue), which also says it was
// un-issued and, if it was sent, when.

const UNISSUE_REASON_MAX = 300;

// The invoice.unissue audit rows of an invoice, oldest first: [{at, before, after}].
function unissueHistory(db, id) {
  return db
    .prepare("SELECT at, before_json, after_json FROM audit_log WHERE entity_type = 'invoice' AND entity_id = ? AND action = 'invoice.unissue' ORDER BY id")
    .all(String(id))
    .map((r) => {
      const parse = (j) => {
        try {
          return JSON.parse(j) || {};
        } catch {
          return {};
        }
      };
      return { at: r.at, before: parse(r.before_json), after: parse(r.after_json) };
    });
}

// Was this invoice sent before it was un-issued? (Then sending the corrected copy moves no stage.)
function wasSentBefore(db, id) {
  return unissueHistory(db, id).some((h) => !!h.before.sentDate);
}

// For a draft that keeps its number: {date, wasSentDate, wasInMyob, reason} from its last un-issue, else null.
function unissuedNote(db, inv) {
  if (inv.status !== "due" || !inv.number) return null;
  const h = unissueHistory(db, inv.id);
  if (!h.length) return null;
  const last = h[h.length - 1];
  const sent = h.map((x) => x.before.sentDate).filter(Boolean);
  return {
    date: sydneyToday(new Date(last.at)),
    wasSentDate: sent.length ? sent[sent.length - 1] : null,
    wasInMyob: !!last.before.myobEnteredDate,
    reason: last.after.reason || null,
  };
}

// Why this invoice can't be un-issued, as a sentence; null when it can.
function unissueProblem(db, inv) {
  if (inv.status === "paid") return "A paid invoice can't be un-issued";
  if (inv.status !== "issued") return `Only an issued invoice can be un-issued (this one is ${inv.status})`;
  if (inv.origin === "myob") return "This invoice was recorded from MYOB. Use Take back instead";
  if (inv.paid_date) return "This invoice has a paid date, so it can't be un-issued";
  if (allocatedCents(db, inv.id) > 0) return `This invoice has bank payments against it. ${UNDO_FIRST}`;
  return null;
}

// POST /api/invoices/:id/unissue {reason?}. Back to due with its number kept and its lines kept as custom lines.
// Cleared, to be worked out again on issue: the issue date, the totals, the frozen contract figures, the quote
// description, client PO and reference, and the due date unless a person typed it. The sent date is cleared too (the
// corrected copy is to be sent again; the old one is in the audit row and the email history), so is the MYOB tick,
// queued reminders are cancelled and earlier ones reopened (the sequence starts again on re-issue). Bill-to stays as it was (editable in the draft). The job's stage is untouched.
// Returns {invoice, wasSentDate, myobReminder}.
function unissue(db, id, reason, req) {
  let why = null;
  if (reason !== undefined && reason !== null) {
    if (typeof reason !== "string") throw bad("reason must be text");
    why = reason.trim() || null;
    if (why && why.length > UNISSUE_REASON_MAX) throw bad(`reason is too long (${UNISSUE_REASON_MAX} characters at most)`);
  }
  return db.transaction(() => {
    const inv = getInvoice(db, id);
    const problem = unissueProblem(db, inv);
    if (problem) throw conflict(problem);
    if (db.prepare("SELECT 1 AS x FROM invoice_reminders WHERE invoice_id = ? AND state = 'sending'").get(id)) {
      throw conflict("A reminder for this invoice is being sent right now. Try again in a minute");
    }
    const typedDue = typedBillTo(db, inv, ["due_date"]).due_date ? inv.due_date : null;
    // issue() stored the lines; a live standard line before then is stored now, so the content is kept either way.
    if (!inv.lines_custom && !db.prepare("SELECT 1 AS x FROM invoice_lines WHERE invoice_id = ? LIMIT 1").get(id)) {
      const ins = db.prepare("INSERT INTO invoice_lines (invoice_id, sort_order, description, amount_cents) VALUES (?, ?, ?, ?)");
      linesOf(db, inv).forEach((l, i) => ins.run(id, i, l.description, l.amountCents));
    }
    db.prepare(
      `UPDATE invoices SET status = 'due', issue_date = NULL, due_date = ?, total_cents = NULL, gst_cents = NULL,
         contract_value_cents = NULL, invoiced_before_cents = NULL, quote_description = NULL, client_po = NULL,
         reference = NULL, sent_date = NULL, myob_entered_date = NULL, lines_custom = 1, updated_at = ? WHERE id = ?`
    ).run(typedDue, nowIso(), id);
    const cancelled = require("./invoicereminders").cancelQueued(db, req, "invoice un-issued", "AND invoice_id = ?", [id]);
    // Todd 2026-12-21: once issued again, its overdue reminders start again from the first. invoice_reminders allows
    // one row per step (no migration), so the earlier rows are kept but reopened as cancelled (which the sequence
    // prepares afresh), with a note of what they were and a new send key; the reminder emails that went stay in
    // invoice_emails, and this audit row lists them.
    const earlier = db
      .prepare("SELECT id, step, state, email_id, updated_at FROM invoice_reminders WHERE invoice_id = ? AND state <> 'cancelled' ORDER BY step")
      .all(id);
    for (const r of earlier) {
      db.prepare("UPDATE invoice_reminders SET state = 'cancelled', idem_key = ?, tries = 0, note = ?, updated_at = ? WHERE id = ?").run(
        `crosscuts-reminder-${id}-${r.step}-${require("crypto").randomUUID()}`,
        `Was ${r.state} (${String(r.updated_at).slice(0, 10)}) before ${inv.number} was un-issued; reminders start again once it is issued again.`,
        nowIso(),
        r.id
      );
    }
    audit.log(req, {
      action: "invoice.unissue",
      entityType: "invoice",
      entityId: id,
      before: {
        status: "issued",
        number: inv.number,
        issueDate: inv.issue_date,
        dueDate: inv.due_date,
        totalCents: inv.total_cents,
        gstCents: inv.gst_cents,
        contractValueCents: inv.contract_value_cents,
        invoicedBeforeCents: inv.invoiced_before_cents,
        quoteDescription: inv.quote_description,
        clientPo: inv.client_po,
        reference: inv.reference,
        sentDate: inv.sent_date,
        myobEnteredDate: inv.myob_entered_date,
        linesCustom: inv.lines_custom,
        reminders: earlier.map((r) => ({ step: r.step, state: r.state, emailId: r.email_id, at: r.updated_at })),
      },
      after: { status: "due", number: inv.number, dueDate: typedDue, reason: why, remindersCancelled: cancelled },
    });
    return {
      invoice: getInvoice(db, id),
      wasSentDate: inv.sent_date || null,
      myobReminder: inv.myob_entered_date ? `Fix ${inv.number} in MYOB too.` : null,
    };
  })();
}

function markPaid(db, id, paidDate, req) {
  if (paidDate != null && !validDate(paidDate)) throw bad("paidDate must be a valid YYYY-MM-DD date");
  return db.transaction(() => {
    const inv = getInvoice(db, id);
    if (inv.status !== "issued") throw conflict(`Only an issued invoice can be marked paid (this one is ${inv.status})`);
    if (allocatedCents(db, id) > 0) throw conflict("This invoice has bank payments against it. Match the rest of it on Invoices > Payments and overdue");
    const date = paidDate || sydneyToday();
    // BAS sales go by paid date (m9-contracts.md section 3), so it must be a real day of payment.
    if (inv.issue_date && date < inv.issue_date) {
      throw bad(`The paid date can't be before the invoice was issued (${dayLabel(inv.issue_date)})`);
    }
    if (date > sydneyToday()) throw bad("The paid date can't be in the future");
    db.prepare("UPDATE invoices SET status = 'paid', paid_date = ?, updated_at = ? WHERE id = ?").run(date, nowIso(), id);
    audit.log(req, {
      action: "invoice.paid",
      entityType: "invoice",
      entityId: id,
      before: { status: "issued" },
      after: { status: "paid", paidDate: date },
    });
    return getInvoice(db, id);
  })();
}

function unmarkPaid(db, id, req) {
  return db.transaction(() => {
    const inv = getInvoice(db, id);
    if (inv.status !== "paid") throw conflict(`Only a paid invoice can be marked unpaid (this one is ${inv.status})`);
    // 0.2.64: a one-click Paid from MYOB catch-up has no dates, so unpaid would leave a numberless invoice "to send".
    if (inv.origin === "myob" && !inv.issue_date) throw conflict("This was recorded as paid from MYOB with the dates not known. Use Take back instead");
    noAllocations(db, id, "This invoice was paid from bank payments");
    db.prepare("UPDATE invoices SET status = 'issued', paid_date = NULL, updated_at = ? WHERE id = ?").run(nowIso(), id);
    audit.log(req, {
      action: "invoice.paid",
      entityType: "invoice",
      entityId: id,
      before: { status: "paid", paidDate: inv.paid_date },
      after: { status: "issued" },
    });
    return getInvoice(db, id);
  })();
}

// Tick or untick "Entered in MYOB" (dateOrNull: the date, or null to clear).
function setMyob(db, id, dateOrNull, req) {
  if (dateOrNull != null && !validDate(dateOrNull)) throw bad("date must be a valid YYYY-MM-DD date");
  return db.transaction(() => {
    const inv = getInvoice(db, id);
    if (inv.status !== "issued" && inv.status !== "paid") {
      throw conflict(`Only an issued or paid invoice can be entered in MYOB (this one is ${inv.status})`);
    }
    db.prepare("UPDATE invoices SET myob_entered_date = ?, updated_at = ? WHERE id = ?").run(
      dateOrNull || null,
      nowIso(),
      id
    );
    audit.log(req, {
      action: "invoice.myob",
      entityType: "invoice",
      entityId: id,
      before: { myobEnteredDate: inv.myob_entered_date },
      after: { myobEnteredDate: dateOrNull || null },
    });
    return getInvoice(db, id);
  })();
}

// Has anyone worked on this invoice? (Shared by lib/jobmerge.js and lib/jobdelete.js, 0.2.63.) An invoice
// Crosscuts raised by itself (deposit, progress or final, pending a value or due) that nobody has touched
// is not: no number, never issued, sent, paid, waived or voided, no custom lines, notes, typed bill-to or
// dates, no MYOB entry, no emails, contacts, reminders or bank payments. Losing one of those loses nothing.
const HAND_COLS = [
  "number", "issue_date", "due_date", "paid_date", "total_cents", "bill_to_name", "bill_to_address", "bill_to_abn",
  "site_address", "myob_entered_date", "external_id", "last_contacted_date", "followup_days", "sent_date",
  "replaces_id", "reference", "client_po", "void_reason", "waive_reason",
];
function workedOn(db, inv) {
  if (!["pending", "due"].includes(inv.status) || inv.kind === "extra") return true;
  if ((inv.origin || "crosscuts") !== "crosscuts" || inv.lines_custom || inv.notes || inv.follow_up_notes || inv.reminders_paused) return true;
  if (HAND_COLS.some((c) => inv[c] != null && inv[c] !== "")) return true;
  const any = (t) => !!db.prepare(`SELECT 1 AS x FROM ${t} WHERE invoice_id = ? LIMIT 1`).get(inv.id);
  return ["bank_allocations", "invoice_lines", "invoice_contacts", "invoice_emails", "invoice_reminders"].some(any);
}

module.exports = {
  workedOn,
  // contract
  onScheduled,
  onOrderListSent,
  onMaterialsOrdered,
  onCompleted,
  onValueSet,
  suggestedCents,
  partOf,
  partCents,
  issuedByPart,
  syncReady,
  onSent,
  heldFor,
  livePartNos,
  standardLine,
  linesFor,
  issue,
  voidInvoice,
  unissue,
  unissueProblem,
  unissuedNote,
  wasSentBefore,
  waive,
  unwaive,
  markPaid,
  unmarkPaid,
  setMyob,
  isOverdue,
  scheduleOf,
  allocatedCents,
  allocatedMap,
  paidFields,
  quoteDescriptionOf,
  UNDO_FIRST,
  // shared with routes/invoices.js
  HttpError,
  KINDS,
  validDate,
  dayLabel,
  money,
  getInvoice,
  getJob,
  linesOf,
  contractOf,
  sumLines,
  present,
  presentJob,
  cellOf,
  insertDue,
  raise,
};
