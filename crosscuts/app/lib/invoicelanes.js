// 0.2.49 (docs/plans/invoice-lanes-plan.md, docs/plans/invoice-lanes-contracts.md): the Accounts > Invoices
// lanes, raising a never-raised part, "No invoice needed", and taking back a MYOB-recorded invoice.
//
// A part's state: later | not_raised | needs_value | ready | sent | overdue | paid | waived. A job sits in the
// lane of its most urgent part: overdue, then to_send (ready), then not_raised (not raised or needs value),
// then sent; a job with only paid (and waived) parts is paid, anything else none.
const audit = require("./audit");
const split = require("./invoicesplit");
const invoices = require("./invoices");
const jobstage = require("./jobstage");
const reminders = require("./invoicereminders");
const { sydneyToday, nowIso } = require("./time");

const { HttpError } = invoices;
const bad = (msg) => new HttpError(400, msg);
const conflict = (msg) => new HttpError(409, msg);
const notFound = (msg) => new HttpError(404, msg || "Not found");

const LANES = ["not_raised", "to_send", "sent", "overdue", "none", "paid"];
const LANE_STATES = { not_raised: ["not_raised", "needs_value"], to_send: ["ready"], sent: ["sent"], overdue: ["overdue"], paid: ["paid"], none: [] };
const NO_INVOICE = "No invoice needed";
const WAS_RE = /^No invoice needed \(was (pending|due)\)$/;

// The state of one invoice row.
function stateOf(inv, today) {
  switch (inv.status) {
    case "pending": return "needs_value";
    case "due": return "ready";
    case "issued": return !inv.sent_date ? "ready" : invoices.isOverdue(inv, today) ? "overdue" : "sent";
    case "paid": return "paid";
    default: return "waived";
  }
}

function laneOf(states) {
  const has = (...x) => states.some((s) => x.includes(s));
  if (has("overdue")) return "overdue";
  if (has("ready")) return "to_send";
  if (has("not_raised", "needs_value")) return "not_raised";
  if (has("sent")) return "sent";
  if (has("paid") && states.every((s) => s === "paid" || s === "waived")) return "paid";
  return "none";
}

// GET /api/invoices/lanes. With `remind` (the caller holds invoices.edit) each overdue part also carries canRemind:
// may a person send its reminder by hand now, by the same rule as manualAllowed on GET /:id/reminders.
function lanes(db, { remind = false } = {}) {
  const today = sydneyToday();
  const ctx = remind ? reminders.makeCtx(db, today) : null; // settings and paused clients read once for the whole list
  const alloc = invoices.allocatedMap(db);
  const storedBy = new Map();
  for (const l of db.prepare("SELECT id, invoice_id, description, amount_cents FROM invoice_lines ORDER BY invoice_id, sort_order, id").all()) {
    if (!storedBy.has(l.invoice_id)) storedBy.set(l.invoice_id, []);
    storedBy.get(l.invoice_id).push(l);
  }
  const byJob = new Map();
  for (const inv of db.prepare("SELECT * FROM invoices WHERE status <> 'void' ORDER BY id").all()) {
    if (!byJob.has(inv.job_id)) byJob.set(inv.job_id, []);
    byJob.get(inv.job_id).push(inv);
  }
  const totals = Object.fromEntries(LANES.map((l) => [l, { count: 0, cents: 0 }]));
  const out = [];

  for (const job of db.prepare("SELECT * FROM jobs ORDER BY id").all()) {
    const parts = split.forJob(job);
    const n = parts.length;
    const shown = jobstage.pipelineStage(job);
    const at = split.idx(shown);
    const live = at >= 0 && !job.archived;
    const invs = byJob.get(job.id) || [];
    const byPart = new Map();
    for (const inv of invs) if (inv.kind !== "extra" && !split.isRemoved(inv, n)) byPart.set(Math.min(split.partNoOf(inv, n), n), inv);

    const item = (inv) => {
      const total = inv.total_cents != null ? inv.total_cents : invoices.sumLines(invoices.linesOf(db, inv, job, storedBy.get(inv.id)));
      const state = stateOf(inv, today);
      const unknown = inv.status === "pending" && !inv.lines_custom && job.value_cents == null; // waiting for a value
      return {
        invoiceId: inv.id,
        origin: inv.origin,
        status: inv.status, // 0.2.66: a ready part with a number may be an un-issued draft (status due), not issued
        state,
        cents: unknown ? null : total,
        ...(unknown ? { paidCents: 0, balanceCents: null } : invoices.paidFields(inv, total, alloc.get(inv.id))),
        number: inv.number || null,
        issueDate: inv.issue_date || null,
        sentDate: inv.sent_date || null,
        dueDate: inv.due_date || null,
        paidDate: inv.paid_date || null,
        ...(inv.status === "due" && inv.number ? { unissued: invoices.unissuedNote(db, inv) } : {}),
        ...(ctx && state === "overdue" ? { canRemind: reminders.evaluate(db, inv, ctx, job).manualWhy === null } : {}),
      };
    };
    const none = { invoiceId: null, origin: null, number: null, issueDate: null, sentDate: null, dueDate: null, paidDate: null, paidCents: 0, balanceCents: null };

    const issued = new Map(); // what each part was issued for: the final makes up any difference
    for (const [no, inv] of byPart) if ((inv.status === "issued" || inv.status === "paid") && inv.total_cents != null) issued.set(no, inv.total_cents);
    const partsOut = parts.map((p, i) => {
      const partNo = i + 1;
      const base = { partNo, label: p.label, pct: p.pct, fixed: split.isFixed(p), kind: split.kindFor(partNo, n), readyStage: p.ready, next: p.next };
      const inv = byPart.get(partNo);
      if (inv) return { ...base, ...item(inv) };
      const cents = split.centsFor(job.value_cents, parts, partNo, issued);
      let state = "later";
      if (job.no_invoice_at) state = "waived";
      else if (live && at >= split.idx(p.ready)) state = job.value_cents == null ? "needs_value" : "not_raised";
      return { ...base, ...none, state, cents, balanceCents: state === "waived" ? 0 : cents };
    });
    const extras = invs
      .filter((i) => i.kind === "extra")
      .map((inv) => {
        const it = item(inv);
        const lines = invoices.linesOf(db, inv, job, storedBy.get(inv.id));
        return { ...it, state: inv.status === "pending" ? "later" : it.state, description: lines.length ? lines[0].description : "" };
      });

    const states = [...partsOut, ...extras].map((x) => x.state);
    if (!live && !states.some((s) => s === "sent" || s === "overdue")) continue; // lost and archived jobs only while they are owed money
    const lane = laneOf(states);
    const sum = (x) => (x.state === "sent" || x.state === "overdue" ? x.balanceCents : x.cents) || 0;
    const laneCents = [...partsOut, ...extras].filter((x) => LANE_STATES[lane].includes(x.state)).reduce((s, x) => s + sum(x), 0);
    totals[lane].count += 1;
    totals[lane].cents += laneCents;
    out.push({
      job: {
        id: job.id,
        name: job.name,
        clientName: job.client_name,
        jobNumber: job.job_number || null,
        quoteNumber: job.quote_number || null,
        stage: shown,
        valueCents: job.value_cents,
        clientPo: job.client_po || null,
        noInvoice: !!job.no_invoice_at,
        noInvoiceAt: job.no_invoice_at || null,
        splitProblem: split.problem(parts, job.value_cents),
      },
      lane,
      laneCents,
      parts: partsOut,
      extras,
    });
  }
  const URGENCY = ["overdue", "to_send", "not_raised", "sent", "none", "paid"];
  const rank = (e) => URGENCY.indexOf(e.lane);
  const firstDue = (e) => [...e.parts, ...e.extras].filter((x) => x.state === "overdue").map((x) => x.dueDate).sort()[0] || "";
  out.sort((a, b) => rank(a) - rank(b) || firstDue(a).localeCompare(firstDue(b)) || a.job.name.localeCompare(b.job.name, undefined, { sensitivity: "base" }) || a.job.id - b.job.id);
  return {
    today,
    lanes: LANES,
    totals,
    jobs: out,
    // The stage lists for the page's split bars.
    stages: split.ORDER.map((s) => ({ value: s, label: split.STAGE_LABEL[s] })),
    readyStages: split.READY_STAGES,
    nextStages: split.NEXT_STAGES,
  };
}

// --- raise a never-raised part ---------------------------------------------------------------------------

function loadJob(db, jobId) {
  const job = Number.isInteger(jobId) && jobId > 0 ? invoices.getJob(db, jobId) : null;
  if (!job) throw notFound("Job not found");
  return job;
}

function partOfJob(job, partNo) {
  const parts = split.forJob(job);
  if (!Number.isInteger(partNo) || partNo < 1 || partNo > parts.length) throw bad(`partNo must be from 1 to ${parts.length} for this job`);
  return { parts, part: parts[partNo - 1], n: parts.length };
}

function liveRow(db, job, partNo, n) {
  return db
    .prepare("SELECT * FROM invoices WHERE job_id = ? AND kind <> 'extra' AND status <> 'void' ORDER BY id")
    .all(job.id)
    .find((r) => !split.isRemoved(r, n) && Math.min(split.partNoOf(r, n), n) === partNo);
}

// POST /api/invoices/raise {jobId, partNo}. Idempotent: a part that already has a live invoice is returned as it is.
// Returns {raised, invoice (the row)}.
function raisePart(db, req, jobId, partNo) {
  return db.transaction(() => {
    const job = loadJob(db, jobId);
    if (job.no_invoice_at) throw conflict("This job is marked No invoice needed. Undo that first");
    if (job.archived || split.idx(jobstage.pipelineStage(job)) < 0) throw conflict("This job is lost or archived");
    const { part, n } = partOfJob(job, partNo);
    const have = liveRow(db, job, partNo, n);
    if (have) return { raised: false, invoice: have };
    const id = invoices.raise(db, job.id, split.kindFor(partNo, n), null, req, null, partNo, part.ready);
    audit.log(req, { action: "invoice.raise", entityType: "invoice", entityId: id, after: { jobId: job.id, partNo, byRequest: true } });
    return { raised: true, invoice: invoices.getInvoice(db, id) };
  })();
}

// --- No invoice needed -----------------------------------------------------------------------------------

// Waives the job's unissued parts and extras and stops anything more being raised. Refused when anything is
// issued or paid. Each waived row remembers what it was ("(was due)") so the undo puts it back exactly.
function setNoInvoice(db, req, jobId) {
  return db.transaction(() => {
    const job = loadJob(db, jobId);
    if (job.no_invoice_at) return job;
    const rows = db.prepare("SELECT * FROM invoices WHERE job_id = ? AND status <> 'void' ORDER BY id").all(job.id);
    // 0.2.66: an un-issued draft keeps its number, so it was issued before and blocks this too.
    const blocking = rows.find((r) => r.status === "issued" || r.status === "paid" || (r.status === "due" && r.number));
    if (blocking) throw conflict(`This job already has an issued invoice${blocking.number ? " (" + blocking.number + ")" : ""}, so it can't be marked No invoice needed`);
    const now = nowIso();
    const waived = [];
    for (const r of rows) {
      if (r.status !== "pending" && r.status !== "due") continue;
      db.prepare("UPDATE invoices SET status = 'waived', waive_reason = ?, updated_at = ? WHERE id = ?").run(`${NO_INVOICE} (was ${r.status})`, now, r.id);
      audit.log(req, { action: "invoice.waive", entityType: "invoice", entityId: r.id, before: { status: r.status }, after: { status: "waived", reason: NO_INVOICE } });
      waived.push(r.id);
    }
    db.prepare("UPDATE jobs SET no_invoice_at = ?, no_invoice_by = ?, updated_at = ? WHERE id = ?").run(now, (req && req.user && req.user.id) || null, now, job.id);
    audit.log(req, { action: "job.no_invoice", entityType: "job", entityId: job.id, before: { noInvoice: false }, after: { noInvoice: true, waivedInvoiceIds: waived } });
    return invoices.getJob(db, job.id);
  })();
}

// The undo: the rows this waived go back to what they were, the flag clears, and parts that have no row
// are raised as the job's stage calls for.
function undoNoInvoice(db, req, jobId) {
  return db.transaction(() => {
    const job = loadJob(db, jobId);
    if (!job.no_invoice_at) return job;
    const n = split.forJob(job).length;
    const restored = [];
    for (const r of db.prepare("SELECT * FROM invoices WHERE job_id = ? AND status = 'waived' ORDER BY id").all(job.id)) {
      const m = WAS_RE.exec(r.waive_reason || "");
      if (!m) continue;
      if (r.kind !== "extra" && split.isRemoved(r, n)) {
        // The split got shorter meanwhile: it stays waived as a removed part, and a longer split brings it back.
        db.prepare("UPDATE invoices SET waive_reason = ?, updated_at = ? WHERE id = ?").run(split.PART_REMOVED, nowIso(), r.id);
        continue;
      }
      db.prepare("UPDATE invoices SET status = ?, waive_reason = NULL, updated_at = ? WHERE id = ?").run(m[1], nowIso(), r.id);
      audit.log(req, { action: "invoice.waive", entityType: "invoice", entityId: r.id, before: { status: "waived" }, after: { status: m[1] } });
      restored.push(r.id);
    }
    db.prepare("UPDATE jobs SET no_invoice_at = NULL, no_invoice_by = NULL, updated_at = ? WHERE id = ?").run(nowIso(), job.id);
    audit.log(req, { action: "job.no_invoice", entityType: "job", entityId: job.id, before: { noInvoice: true }, after: { noInvoice: false, restoredInvoiceIds: restored } });
    invoices.onValueSet(db, job.id, req);
    invoices.syncReady(db, job.id, req);
    return invoices.getJob(db, job.id);
  })();
}

// --- MYOB-recorded invoices ------------------------------------------------------------------------------
// 0.2.66: the MYOB catch-up page and its catchUpList / record were removed (Todd 2026-12-21). The invoices it
// recorded (origin 'myob') stay, and a wrong one can still be taken back.

// POST /api/invoices/:id/undo-catch-up: takes a wrong MYOB entry away again (the part is then never raised once
// more). Refused once bank payments are against it or it has follow-up history.
function undoCatchUp(db, req, id) {
  return db.transaction(() => {
    const inv = invoices.getInvoice(db, id);
    if (inv.origin !== "myob") throw conflict("Only an invoice recorded from MYOB can be taken back this way");
    if (invoices.allocatedCents(db, id) > 0) throw conflict(`This invoice has bank payments against it. ${invoices.UNDO_FIRST}`);
    const history = ["invoice_contacts", "invoice_emails", "invoice_reminders"].find((t) => db.prepare(`SELECT 1 AS x FROM ${t} WHERE invoice_id = ?`).get(id));
    if (history) throw conflict("This invoice has follow-up history, so it can't be taken back");
    db.prepare("DELETE FROM invoice_lines WHERE invoice_id = ?").run(id);
    db.prepare("DELETE FROM invoices WHERE id = ?").run(id);
    audit.log(req, { action: "invoice.catchup_undo", entityType: "invoice", entityId: id, before: inv, after: null });
    return inv;
  })();
}

module.exports = { lanes, LANES, raisePart, setNoInvoice, undoNoInvoice, undoCatchUp };
