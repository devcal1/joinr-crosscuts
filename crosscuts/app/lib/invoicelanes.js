// 0.2.49 (docs/plans/invoice-lanes-plan.md, docs/plans/invoice-lanes-contracts.md): the Accounts > Invoices
// lanes, raising a never-raised part, "No invoice needed", and the MYOB catch-up.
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
  return { today, lanes: LANES, totals, jobs: out };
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
    const restored = [];
    for (const r of db.prepare("SELECT * FROM invoices WHERE job_id = ? AND status = 'waived' ORDER BY id").all(job.id)) {
      const m = WAS_RE.exec(r.waive_reason || "");
      if (!m) continue;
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

// --- MYOB catch-up ---------------------------------------------------------------------------------------

// GET /api/invoices/catch-up: every part MYOB may already have dealt with: never raised, waiting for a value, or
// raised here and due but not issued (state ready). An issued one is Crosscuts' own, so it is not listed. {parts: [{job, partNo, label, pct, readyStage, state, suggestedCents, invoiceId}]}.
function catchUpList(db) {
  const out = [];
  for (const e of lanes(db).jobs) {
    if (e.job.noInvoice) continue;
    for (const p of e.parts) {
      const draft = p.state === "ready" && !p.issueDate && !p.number; // 0.2.66: an un-issued draft is Crosscuts' own
      if (!draft && p.state !== "not_raised" && p.state !== "needs_value") continue;
      out.push({
        job: { id: e.job.id, name: e.job.name, clientName: e.job.clientName, jobNumber: e.job.jobNumber, stage: e.job.stage, valueCents: e.job.valueCents },
        partNo: p.partNo,
        label: p.label,
        pct: p.pct,
        readyStage: p.readyStage,
        state: p.state,
        suggestedCents: p.cents,
        invoiceId: p.invoiceId,
      });
    }
  }
  return { parts: out };
}

function dateOf(v, what, { notFuture = true } = {}) {
  if (!invoices.validDate(v)) throw bad(`${what} must be a valid YYYY-MM-DD date`);
  if (notFuture && v > sydneyToday()) throw bad(`${what} can't be in the future`);
  return v;
}

function centsOf(v) {
  if (!Number.isInteger(v) || v < 1 || v > 10_000_000_000) throw bad("amountCents must be a whole number of cents, more than zero");
  return v;
}

// POST /api/invoices/catch-up {jobId, partNo, as: 'paid' | 'sent' | 'not_sent', ...}. Records what MYOB already
// did for one part. A MYOB row keeps the number as typed, takes nothing from the CC- series, needs no business
// details, emails no one and never moves the job's stage. Returns {invoice (the row), raised}.
// 0.2.64: {as: 'paid', quick: true} is the one-click Paid (no amount, number or dates are read from the body).
function record(db, req, b) {
  const how = b.as;
  if (!["paid", "sent", "not_sent"].includes(how)) throw bad("as must be paid, sent or not_sent");
  return db.transaction(() => {
    const job = loadJob(db, b.jobId);
    if (job.no_invoice_at) throw conflict("This job is marked No invoice needed. Undo that first");
    const { part, n } = partOfJob(job, b.partNo);
    const have = liveRow(db, job, b.partNo, n);
    if (have && have.status !== "pending" && have.status !== "due") {
      throw conflict(`This part already has an invoice (${have.number || have.status}). Nothing to catch up`);
    }
    if (have && have.number) throw conflict(`This part has invoice ${have.number}, un-issued in Crosscuts. Issue it again instead`);
    if (how === "not_sent") {
      if (have) return { invoice: have, raised: false };
      if (job.archived || split.idx(jobstage.pipelineStage(job)) < 0) throw conflict("This job is lost or archived");
      const id = invoices.raise(db, job.id, split.kindFor(b.partNo, n), null, req, null, b.partNo, part.ready);
      audit.log(req, { action: "invoice.catchup", entityType: "invoice", entityId: id, after: { as: how, jobId: job.id, partNo: b.partNo } });
      return { invoice: invoices.getInvoice(db, id), raised: true };
    }

    // 0.2.64 (docs/plans/catchup-quick-plan.md): one-click Paid. The amount is the server's own suggested amount
    // for the part (never the client's), with no number and the issue and paid dates not known (NULL).
    const quick = how === "paid" && b.quick === true;
    let amount;
    if (quick) {
      const listed = catchUpList(db).parts.find((x) => x.job.id === job.id && x.partNo === b.partNo);
      if (!listed) throw conflict("This part is not waiting for MYOB catch-up");
      if (listed.suggestedCents == null || !(listed.suggestedCents > 0)) throw conflict("Needs a job value first; use Already paid and type the amount");
      amount = listed.suggestedCents;
    } else amount = centsOf(b.amountCents);
    const issueDate = quick ? null : dateOf(b.issueDate, "issueDate");
    let number = quick ? "" : typeof b.number === "string" ? b.number.trim() : "";
    if (number.length > 40) throw bad("number is too long");
    let dueDate = null;
    let paidDate = null;
    if (quick) {
      // nothing typed: the dates stay not known
    } else if (how === "sent") {
      if (!number) throw bad("number is required");
      dueDate = dateOf(b.dueDate, "dueDate", { notFuture: false });
      if (dueDate < issueDate) throw bad("dueDate can't be before issueDate");
    } else {
      paidDate = dateOf(b.paidDate, "paidDate");
    }
    if (number) {
      const clash = db.prepare("SELECT id FROM invoices WHERE number = ? COLLATE NOCASE").get(number);
      if (clash) throw conflict(`The number ${number} is already used (invoice #${clash.id})`);
    }
    const followup = require("./followup");
    const days = followup.clientDays(db, job.client_name);
    const kind = split.kindFor(b.partNo, n);
    const now = nowIso();
    const set = {
      status: how === "paid" ? "paid" : "issued",
      origin: "myob",
      number: number || null,
      total_cents: amount,
      gst_cents: Math.round(amount / 11),
      lines_custom: 1,
      issue_date: issueDate,
      due_date: dueDate,
      paid_date: paidDate,
      sent_date: issueDate,
      // It was made in MYOB, so it never counts as "Not in MYOB". With the dates not known (one-click Paid) this is
      // the day it was recorded here.
      myob_entered_date: issueDate || sydneyToday(),
      followup_days: days != null ? days : followup.defaultDays(db),
      bill_to_name: job.client_name || null,
      reference: job.name || null,
      site_address: job.site_address || null,
      became_due_date: have ? have.became_due_date || issueDate : issueDate, // NULL for one-click Paid on a never-raised part
      due_reason: have ? have.due_reason : "manual",
      part_no: b.partNo,
      ready_stage: part.ready,
      updated_at: now,
    };
    let id;
    if (have) {
      db.prepare("DELETE FROM invoice_lines WHERE invoice_id = ?").run(have.id);
      const cols = Object.keys(set);
      db.prepare(`UPDATE invoices SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE id = ?`).run(...cols.map((c) => set[c]), have.id);
      id = have.id;
    } else {
      const all = { job_id: job.id, kind, ...set };
      const cols = Object.keys(all);
      id = Number(db.prepare(`INSERT INTO invoices (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`).run(...cols.map((c) => all[c])).lastInsertRowid);
    }
    db.prepare("INSERT INTO invoice_lines (invoice_id, sort_order, description, amount_cents) VALUES (?, 0, ?, ?)").run(
      id,
      invoices.standardLine(job, kind, invoices.getInvoice(db, id)),
      amount
    );
    audit.log(req, {
      action: "invoice.catchup",
      entityType: "invoice",
      entityId: id,
      before: have ? { status: have.status } : null,
      after: { as: how, jobId: job.id, partNo: b.partNo, number: number || null, totalCents: amount, issueDate, dueDate, paidDate, ...(quick ? { quick: true } : {}) },
    });
    return { invoice: invoices.getInvoice(db, id), raised: false };
  })();
}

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

module.exports = { lanes, LANES, raisePart, setNoInvoice, undoNoInvoice, catchUpList, record, undoCatchUp };
