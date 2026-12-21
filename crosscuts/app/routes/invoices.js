// Invoices: the table, the invoice object, issue, paid, void, waive. Wave 1 A.
// See docs/plans/m2-contracts.md section 4. Literal paths (/table, /overdue,
// /summary, /job/:jobId) are registered before /:id.
const db = require("../db");
const { defineRoutes } = require("../lib/routes");
const audit = require("../lib/audit");
const settings = require("../lib/settings");
const invoices = require("../lib/invoices");
const invoiceSplit = require("../lib/invoicesplit");
const { sydneyToday, parseDateUTC } = require("../lib/time");

const reminders = require("../lib/invoicereminders");
const invoicePhotos = require("../lib/invoicephotos");
const photostore = require("../lib/photostore");
const { sendError } = require("../lib/httperror");

const { HttpError, KINDS } = invoices;
const r = defineRoutes("/api/invoices");

const bad = (msg) => new HttpError(400, msg);
const conflict = (msg) => new HttpError(409, msg);

function handle(fn) {
  return (req, res) => {
    try {
      fn(req, res);
    } catch (e) {
      // 0.2.7: lib/followup.js throws lib/httperror's HttpError, so match on the status as sendError does.
      if (e instanceof HttpError || (e && typeof e.status === "number" && e.status >= 400 && e.status <= 499)) {
        return res.status(e.status).json({ error: e.message, ...(e.extra || {}) });
      }
      if (e && /UNIQUE constraint failed: invoices\.number/.test(e.message)) {
        return res.status(409).json({ error: "That invoice number is already used" });
      }
      if (e && /UNIQUE constraint failed: (invoices\.job_id|index 'idx_invoices_one_live_part')/.test(e.message)) {
        return res.status(409).json({ error: "A live invoice of that kind already exists for this job" });
      }
      console.error("[invoices]", e);
      res.status(500).json({ error: "Server error" });
    }
  };
}

function parseId(v) {
  const id = Number(v);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function body(req) {
  const b = req.body;
  return b && typeof b === "object" && !Array.isArray(b) ? b : {};
}

// The invoice, or a 404.
function load(req) {
  const id = parseId(req.params.id);
  const inv = id && db.prepare("SELECT * FROM invoices WHERE id = ?").get(id);
  if (!inv) throw new HttpError(404, "Not found");
  return inv;
}

// --- the table ---------------------------------------------------------------

const FILTERS = new Set(["all", "due", "unpaid", "overdue", "notmyob", "month"]);

r.get("/table", "accounts.view", handle((req, res) => {
  const filter = req.query.filter === undefined || req.query.filter === "" ? "all" : req.query.filter;
  if (!FILTERS.has(filter)) throw bad(`filter must be one of ${[...FILTERS].join(", ")}`);
  const ajq = req.query.allJobs;
  if (ajq !== undefined && ajq !== "" && ajq !== "0" && ajq !== "1") throw bad("allJobs must be 0 or 1");
  const allJobs = ajq === "1";
  const q = typeof req.query.q === "string" ? req.query.q.trim().toLowerCase() : "";

  const today = sydneyToday();
  const month = today.slice(0, 7);
  const jobs = db
    .prepare("SELECT id, name, client_name, site_address, value_cents, stage, archived, quote_number, invoice_split FROM jobs")
    .all();
  const jobById = new Map(jobs.map((j) => [j.id, j]));
  const storedBy = new Map();
  for (const l of db
    .prepare("SELECT id, invoice_id, description, amount_cents FROM invoice_lines ORDER BY invoice_id, sort_order, id")
    .all()) {
    if (!storedBy.has(l.invoice_id)) storedBy.set(l.invoice_id, []);
    storedBy.get(l.invoice_id).push(l);
  }
  const byJob = new Map();
  for (const inv of db.prepare("SELECT * FROM invoices WHERE status <> 'void' ORDER BY id").all()) {
    if (!byJob.has(inv.job_id)) byJob.set(inv.job_id, []);
    byJob.get(inv.job_id).push(inv);
  }
  const alloc = invoices.allocatedMap(db);

  // Does this invoice match the filter? A job is listed when any of its
  // invoices does, and is then shown whole.
  const live = (inv) => inv.status === "issued" || inv.status === "paid";
  const matches = {
    all: () => true,
    due: (inv) => inv.status === "due",
    unpaid: (inv) => inv.status === "issued",
    overdue: (inv) => invoices.isOverdue(inv, today),
    notmyob: (inv) => live(inv) && !inv.myob_entered_date,
    month: (inv) =>
      (inv.issue_date && inv.issue_date.startsWith(month)) || (inv.paid_date && inv.paid_date.startsWith(month)),
  }[filter];

  const totals = { outstandingCents: 0, overdueCents: 0, dueCount: 0, overdueCount: 0, notInMyobCount: 0 };
  const rows = [];
  for (const job of jobs) {
    const invs = byJob.get(job.id) || [];
    if (invs.length === 0 && !(allJobs && filter === "all" && !job.archived)) continue;
    if (filter !== "all" && !invs.some(matches)) continue;
    if (q) {
      const hay = [job.name, job.client_name, job.site_address, ...invs.map((i) => i.number)]
        .filter(Boolean)
        .join("\n")
        .toLowerCase();
      if (!hay.includes(q)) continue;
    }
    const row = {
      job: { id: job.id, name: job.name, clientName: job.client_name, valueCents: job.value_cents, stage: job.stage },
      deposit: null,
      progress: null,
      final: null,
      extras: [],
    };
    const n = invoiceSplit.forJob(job).length;
    for (const inv of invs) {
      if (invoiceSplit.isRemoved(inv, n)) continue;
      const cell = invoices.cellOf(db, inv, job, storedBy.get(inv.id), today, alloc.get(inv.id));
      if (inv.kind === "extra") row.extras.push(cell);
      // 0.2.37: a split with more than one progress part lists the others after the first.
      else if (inv.kind === "progress" && row.progress) (row.progressMore = row.progressMore || []).push(cell);
      else row[inv.kind] = cell;
      if (inv.status === "due") totals.dueCount += 1;
      // 0.2.49: what is still owing (a part paid invoice owes its balance).
      if (inv.status === "issued") totals.outstandingCents += cell.balanceCents;
      if (cell.overdue) {
        totals.overdueCount += 1;
        totals.overdueCents += cell.balanceCents;
      }
      if (live(inv) && !inv.myob_entered_date) totals.notInMyobCount += 1;
    }
    rows.push(row);
  }
  rows.sort((a, b) => a.job.name.localeCompare(b.job.name, undefined, { sensitivity: "base" }) || a.job.id - b.job.id);
  res.json({ rows, totals });
}));

r.get("/overdue", "accounts.view", handle((req, res) => {
  const today = sydneyToday();
  const todayMs = parseDateUTC(today).getTime();
  const list = db
    .prepare("SELECT * FROM invoices WHERE status = 'issued' AND due_date IS NOT NULL AND due_date < ? ORDER BY due_date ASC, id ASC")
    .all(today);
  const ctx = reminders.makeCtx(db, today); // settings and paused clients read once for the whole list
  const edit = req.user.perms.has("invoices.edit");
  res.json(
    list.map((inv) => ({
      invoice: invoices.present(db, inv, today),
      daysOverdue: Math.round((todayMs - parseDateUTC(inv.due_date).getTime()) / 86400000),
      reminder: reminders.reminderSummary(db, inv, today, ctx),
      // 0.2.59: may a person send a reminder by hand now (the Remind button), as on the lanes.
      ...(edit ? { canRemind: reminders.evaluate(db, inv, ctx, invoices.getJob(db, inv.job_id)).manualWhy === null } : {}),
    }))
  );
}));

r.get("/summary", "accounts.view", handle((req, res) => {
  const today = sydneyToday();
  const dueCount = db.prepare("SELECT COUNT(*) AS n FROM invoices WHERE status = 'due'").get().n;
  const overdueCount = db
    .prepare("SELECT COUNT(*) AS n FROM invoices WHERE status = 'issued' AND due_date IS NOT NULL AND due_date < ?")
    .get(today).n;
  res.json({ dueCount, overdueCount });
}));

// --- 0.2.37: Accounts > Invoices and invoice splits (docs/plans/invoices-tab-plan.md) -------------

const invoiceQueue = require("../lib/invoicequeue");

r.get("/queue", "accounts.view", handle((req, res) => {
  res.json(invoiceQueue.queue(db));
}));

// 0.2.49 (docs/plans/invoice-lanes-contracts.md): the lanes, raising a part, No invoice needed, MYOB catch-up.
const lanes = require("../lib/invoicelanes");

r.get("/lanes", "accounts.view", handle((req, res) => {
  res.json(lanes.lanes(db, { remind: req.user.perms.has("invoices.edit") }));
}));

r.post("/raise", "invoices.edit", handle((req, res) => {
  const b = body(req);
  const out = lanes.raisePart(db, req, b.jobId, b.partNo);
  res.status(out.raised ? 201 : 200).json({ raised: out.raised, invoice: invoices.present(db, out.invoice) });
}));

r.post("/job/:jobId/no-invoice", "invoices.edit", handle((req, res) => {
  const jobId = parseId(req.params.jobId);
  if (!jobId) throw new HttpError(404, "Not found");
  lanes.setNoInvoice(db, req, jobId);
  res.json({ jobId, noInvoice: true });
}));

r.post("/job/:jobId/no-invoice/undo", "invoices.edit", handle((req, res) => {
  const jobId = parseId(req.params.jobId);
  if (!jobId) throw new HttpError(404, "Not found");
  lanes.undoNoInvoice(db, req, jobId);
  res.json({ jobId, noInvoice: false });
}));

r.get("/catch-up", "accounts.view", handle((req, res) => {
  res.json(lanes.catchUpList(db));
}));

r.post("/catch-up", "invoices.edit", handle((req, res) => {
  const out = lanes.record(db, req, body(req));
  res.status(201).json({ raised: out.raised, invoice: invoices.present(db, out.invoice) });
}));

// 0.2.64 (docs/plans/catchup-quick-plan.md): Archive job from MYOB catch-up. The Projects archive (lib/jobclose.js)
// with catchUp set, so invoices.edit may archive here as well as jobs.edit; a job with board days still needs an
// administrator, and /api/job-records/:id/close is unchanged. Archive only: no other close-out action.
const jobclose = require("../lib/jobclose");
const ARCHIVERS = ["invoices.edit", "jobs.edit"];
r.get("/catch-up/archive/:jobId/preview", ARCHIVERS, handle((req, res) => {
  const jobId = parseId(req.params.jobId);
  if (!jobId) throw new HttpError(404, "Not found");
  res.json(jobclose.preview(db, req, jobId, "archive", { catchUp: true }));
}));

r.post("/catch-up/archive/:jobId", ARCHIVERS, handle((req, res) => {
  const jobId = parseId(req.params.jobId);
  if (!jobId) throw new HttpError(404, "Not found");
  res.json(jobclose.close(db, req, jobId, { action: "archive" }, { catchUp: true }));
}));

r.post("/catch-up/archive/:jobId/undo/:closeoutId", ARCHIVERS, handle((req, res) => {
  const jobId = parseId(req.params.jobId);
  if (!jobId) throw new HttpError(404, "Not found");
  res.json(jobclose.undo(db, req, jobId, req.params.closeoutId, { catchUp: true }));
}));

r.get("/split-default", "accounts.view", handle((req, res) => {
  res.json({ parts: invoiceQueue.getDefault(db) });
}));

// The company default for NEW jobs (Todd 2026-12-06: existing jobs keep theirs).
r.put("/split-default", "invoices.edit", handle((req, res) => {
  const b = body(req);
  const parts = db.transaction(() => invoiceQueue.saveDefault(db, b.parts, req))();
  res.json({ parts });
}));

r.get("/split/:jobId", "accounts.view", handle((req, res) => {
  const jobId = parseId(req.params.jobId);
  if (!jobId) throw new HttpError(404, "Not found");
  res.json(invoiceQueue.jobSplit(db, jobId));
}));

r.put("/split/:jobId", "invoices.edit", handle((req, res) => {
  const jobId = parseId(req.params.jobId);
  if (!jobId) throw new HttpError(404, "Not found");
  const b = body(req);
  // {reset: true} goes back to the company default.
  const parts = b.reset === true ? invoiceQueue.getDefault(db) : b.parts;
  res.json(invoiceQueue.saveJobSplit(db, jobId, parts, req));
}));

r.get("/job/:jobId", "accounts.view", handle((req, res) => {
  const jobId = parseId(req.params.jobId);
  if (!jobId || !invoices.getJob(db, jobId)) throw new HttpError(404, "Not found");
  const today = sydneyToday();
  res.json(
    db
      .prepare("SELECT * FROM invoices WHERE job_id = ? ORDER BY id")
      .all(jobId)
      .map((inv) => invoices.present(db, inv, today))
  );
}));

r.get("/:id", "accounts.view", handle((req, res) => {
  const inv = load(req);
  res.json({
    invoice: invoices.present(db, inv),
    business: settings.business(db),
    contract: invoices.contractOf(db, inv),
    // 0.2.49: every part of the job's payment schedule, and the bank payments against this invoice.
    schedule: invoices.scheduleOf(db, inv),
    payments: db
      .prepare(
        `SELECT p.id, p.paid_date, p.reference, a.cents FROM bank_allocations a JOIN bank_payments p ON p.id = a.payment_id
          WHERE a.invoice_id = ? ORDER BY p.paid_date, p.id`
      )
      .all(inv.id)
      .map((p) => ({ paymentId: p.id, paidDate: p.paid_date, reference: p.reference, cents: p.cents })),
  });
}));

// --- creating ----------------------------------------------------------------

function parseLineText(v, what) {
  if (typeof v !== "string" || !v.trim()) throw bad(`${what} is required`);
  if (v.length > 500) throw bad(`${what} is too long (500 characters at most)`);
  return v.trim();
}
function parseCents(v, what) {
  if (!Number.isInteger(v) || Math.abs(v) > 10_000_000_000) throw bad(`${what} must be a whole number of cents`);
  return v;
}

function insertLines(invoiceId, lines) {
  const ins = db.prepare(
    "INSERT INTO invoice_lines (invoice_id, sort_order, description, amount_cents) VALUES (?, ?, ?, ?)"
  );
  lines.forEach((l, i) => ins.run(invoiceId, i, l.description, l.amountCents));
}

r.post("/", "invoices.edit", handle((req, res) => {
  const b = body(req);
  const jobId = b.jobId;
  if (!Number.isInteger(jobId) || jobId < 1) throw bad("jobId is required");
  if (!KINDS.includes(b.kind)) throw bad(`kind must be one of ${KINDS.join(", ")}`);
  const hasDesc = b.description !== undefined && b.description !== null;
  const hasAmount = b.amountCents !== undefined && b.amountCents !== null;
  const description = hasDesc ? parseLineText(b.description, "description") : null;
  const amount = hasAmount ? parseCents(b.amountCents, "amountCents") : null;
  if (b.kind === "extra" && (!hasDesc || !hasAmount)) throw bad("An extra needs a description and an amountCents");

  const id = db.transaction(() => {
    const job = invoices.getJob(db, jobId);
    if (!job) throw new HttpError(404, "Job not found");
    if (job.no_invoice_at) throw conflict("This job is marked No invoice needed. Undo that first");
    const today = sydneyToday();
    let newId;
    if (b.kind === "extra") {
      const status = job.stage === "complete" || job.stage === "invoiced" ? "due" : "pending";
      newId = Number(
        db
          .prepare(
            `INSERT INTO invoices (job_id, kind, status, lines_custom, became_due_date, due_reason)
             VALUES (?, 'extra', ?, 1, ?, ?)`
          )
          .run(jobId, status, status === "due" ? today : null, status === "due" ? "manual" : null).lastInsertRowid
      );
      insertLines(newId, [{ description, amountCents: amount }]);
    } else {
      // 0.2.37: the first part of the job's split of this kind that has no live invoice.
      const parts = invoiceSplit.forJob(job);
      const have = invoices.livePartNos(db, job, parts);
      const partNo = parts.map((p, i) => i + 1).find((no) => invoiceSplit.kindFor(no, parts.length) === b.kind && !have.has(no));
      if (!partNo) throw conflict(`This job already has a ${b.kind} invoice for every ${b.kind} part of its split`);
      newId = invoices.insertDue(db, jobId, b.kind, "manual", null, partNo, null);
      if (hasDesc || hasAmount) {
        // A hand-typed line instead of the standard one.
        const sug = invoices.partCents(db, invoices.getInvoice(db, newId), job);
        db.prepare("UPDATE invoices SET lines_custom = 1 WHERE id = ?").run(newId);
        insertLines(newId, [
          {
            description: description || invoices.standardLine(job, b.kind, invoices.getInvoice(db, newId), hasAmount ? amount : sug),
            amountCents: hasAmount ? amount : sug == null ? 0 : sug,
          },
        ]);
      }
    }
    const inv = invoices.getInvoice(db, newId);
    audit.log(req, {
      action: "invoice.create",
      entityType: "invoice",
      entityId: newId,
      after: { jobId, kind: b.kind, status: inv.status, dueReason: inv.due_reason },
    });
    return newId;
  })();
  res.status(201).json(invoices.present(db, invoices.getInvoice(db, id)));
}));

// --- editing -----------------------------------------------------------------

// Draft-only fields: editable while pending or due.
const DRAFT_FIELDS = {
  dueDate: { col: "due_date", kind: "date" },
  billToName: { col: "bill_to_name", kind: "text" },
  billToAddress: { col: "bill_to_address", kind: "text" },
  billToAbn: { col: "bill_to_abn", kind: "text" },
  siteAddress: { col: "site_address", kind: "text" },
};
// Editable in any status.
const ANY_FIELDS = {
  notes: { col: "notes", kind: "notes" },
  lastContactedDate: { col: "last_contacted_date", kind: "date" },
  followUpNotes: { col: "follow_up_notes", kind: "notes" },
  externalId: { col: "external_id", kind: "text" },
  // 0.2.7 (m28-contracts.md section 3): the follow-up interval for this invoice (null: the client's
  // terms, else the default).
  followUpDays: { col: "followup_days", kind: "days" },
};

function coerceField(key, f, v) {
  const empty = v === null || (typeof v === "string" && v.trim() === "");
  if (f.kind === "notes") {
    if (v === null) return "";
    if (typeof v !== "string") throw bad(`${key} must be a string`);
    if (v.length > 5000) throw bad(`${key} is too long`);
    return v;
  }
  if (empty) return null;
  if (f.kind === "days") {
    if (!Number.isInteger(v) || v < 1 || v > 365) throw bad(`${key} must be a whole number of days from 1 to 365, or null`);
    return v;
  }
  if (typeof v !== "string") throw bad(`${key} must be a string`);
  if (f.kind === "date") {
    if (!invoices.validDate(v)) throw bad(`${key} must be a valid YYYY-MM-DD date`);
    return v;
  }
  if (v.length > 500) throw bad(`${key} is too long`);
  return v.trim();
}

function parseLines(v) {
  if (!Array.isArray(v) || v.length > 50) throw bad("lines must be an array of at most 50 lines");
  return v.map((l, i) => {
    if (!l || typeof l !== "object") throw bad(`line ${i + 1} must be an object`);
    return {
      description: parseLineText(l.description, `line ${i + 1} description`),
      amountCents: parseCents(l.amountCents, `line ${i + 1} amountCents`),
    };
  });
}

r.patch("/:id", "invoices.edit", handle((req, res) => {
  const b = body(req);
  const existing = load(req);
  const draftKeys = Object.keys(DRAFT_FIELDS).concat("lines").filter((k) => b[k] !== undefined);
  const anyKeys = Object.keys(ANY_FIELDS).filter((k) => b[k] !== undefined);
  if (draftKeys.length + anyKeys.length === 0) throw bad("Nothing to update");

  const isDraft = existing.status === "pending" || existing.status === "due";
  if (draftKeys.length && !isDraft) {
    throw conflict(`${draftKeys.join(", ")} can only be edited while the invoice is pending or due (this one is ${existing.status})`);
  }
  const lines = b.lines !== undefined ? parseLines(b.lines) : null;
  const values = {};
  for (const k of draftKeys) if (k !== "lines") values[DRAFT_FIELDS[k].col] = coerceField(k, DRAFT_FIELDS[k], b[k]);
  for (const k of anyKeys) values[ANY_FIELDS[k].col] = coerceField(k, ANY_FIELDS[k], b[k]);

  db.transaction(() => {
    const before = {};
    const after = {};
    for (const col of Object.keys(values)) {
      if (values[col] !== existing[col]) {
        before[col] = existing[col];
        after[col] = values[col];
      }
    }
    if (lines) {
      before.lines = invoices.linesFor(db, existing);
      db.prepare("DELETE FROM invoice_lines WHERE invoice_id = ?").run(existing.id);
      insertLines(existing.id, lines);
      after.lines = lines;
    }
    const cols = Object.keys(after).filter((c) => c !== "lines");
    if (cols.length === 0 && !lines) return; // nothing actually changed
    const sets = cols.map((c) => `${c} = ?`);
    if (lines) sets.push("lines_custom = 1");
    db.prepare(`UPDATE invoices SET ${sets.join(", ")}, updated_at = ? WHERE id = ?`).run(
      ...cols.map((c) => after[c]),
      new Date().toISOString(),
      existing.id
    );
    audit.log(req, { action: "invoice.update", entityType: "invoice", entityId: existing.id, before, after });
  })();
  res.json(invoices.present(db, invoices.getInvoice(db, existing.id)));
}));

// --- state changes -----------------------------------------------------------

r.post("/:id/issue", "invoices.edit", handle((req, res) => {
  const inv = load(req);
  const b = body(req);
  const expected = b.expectedTotalCents;
  if (expected !== undefined && expected !== null && !Number.isInteger(expected)) {
    throw bad("expectedTotalCents must be a whole number of cents");
  }
  const out = db.transaction(() => invoices.issue(db, inv.id, req, { expectedTotalCents: expected, confirmDueDate: b.confirmDueDate }))();
  res.json(invoices.present(db, out));
}));

r.post("/:id/paid", "invoices.edit", handle((req, res) => {
  const inv = load(req);
  const b = body(req);
  const paidDate = b.paidDate === undefined || b.paidDate === null || b.paidDate === "" ? null : b.paidDate;
  const out = db.transaction(() => invoices.markPaid(db, inv.id, paidDate, req))();
  res.json(invoices.present(db, out));
}));

r.post("/:id/unpaid", "invoices.edit", handle((req, res) => {
  const inv = load(req);
  const out = db.transaction(() => invoices.unmarkPaid(db, inv.id, req))();
  res.json(invoices.present(db, out));
}));

// Takes a wrong MYOB catch-up entry away again (refused once bank payments are against it).
r.post("/:id/undo-catch-up", "invoices.edit", handle((req, res) => {
  const inv = load(req);
  lanes.undoCatchUp(db, req, inv.id);
  res.json({ undone: true });
}));

r.post("/:id/myob", "invoices.edit", handle((req, res) => {
  const inv = load(req);
  const b = body(req);
  if (typeof b.entered !== "boolean") throw bad("entered must be true or false");
  const out = db.transaction(() => invoices.setMyob(db, inv.id, b.entered ? sydneyToday() : null, req))();
  res.json(invoices.present(db, out));
}));

r.post("/:id/void", "invoices.edit", handle((req, res) => {
  const inv = load(req);
  const out = db.transaction(() => invoices.voidInvoice(db, inv.id, body(req).reason, req))();
  res.json({ voided: invoices.present(db, out.voided), replacement: invoices.present(db, out.replacement) });
}));

// 0.2.66 (docs/plans/invoice-unissue-plan.md): back to an editable draft, keeping its number. {reason?} up to 300.
r.post("/:id/unissue", "invoices.edit", handle((req, res) => {
  const inv = load(req);
  const out = invoices.unissue(db, inv.id, body(req).reason, req);
  res.json({ invoice: invoices.present(db, out.invoice), wasSentDate: out.wasSentDate, myobReminder: out.myobReminder });
}));

r.post("/:id/waive", "invoices.edit", handle((req, res) => {
  const inv = load(req);
  const out = db.transaction(() => invoices.waive(db, inv.id, body(req).reason, req))();
  res.json(invoices.present(db, out));
}));

r.post("/:id/unwaive", "invoices.edit", handle((req, res) => {
  const inv = load(req);
  const out = db.transaction(() => invoices.unwaive(db, inv.id, req))();
  res.json(invoices.present(db, out));
}));

// --- sent and follow-up (0.2.7, docs/plans/m28-contracts.md section 3) ---------------------------

const followup = require("../lib/followup");

r.post("/:id/sent", "invoices.edit", handle((req, res) => {
  const inv = load(req);
  followup.markSent(db, req, inv.id, body(req));
  res.json(invoices.present(db, invoices.getInvoice(db, inv.id)));
}));

r.get("/:id/contacts", "accounts.view", handle((req, res) => {
  res.json({ contacts: followup.contacts(db, load(req).id) });
}));

r.post("/:id/contacts", "invoices.edit", handle((req, res) => {
  const inv = load(req);
  const list = followup.addContact(db, req, inv.id, body(req));
  res.status(201).json({ contacts: list, invoice: invoices.present(db, invoices.getInvoice(db, inv.id)) });
}));

// --- email (0.2.13): send an issued invoice with its PDF through Resend ------------------------------

const invoiceEmail = require("../lib/invoiceemail");
const invoicePdf = require("../lib/invoicepdf");

function handleAsync(fn) {
  return async (req, res) => {
    try {
      await fn(req, res);
    } catch (e) {
      if (e && typeof e.status === "number" && e.status >= 400 && e.status <= 599 && e.status !== 500) {
        return res.status(e.status).json({ error: e.message });
      }
      console.error("[invoices]", e);
      res.status(500).json({ error: "Server error" });
    }
  };
}

r.get("/:id/email", "accounts.view", handle((req, res) => {
  res.json(invoiceEmail.overview(db, load(req)));
}));

r.post("/:id/email", "invoices.edit", handleAsync(async (req, res) => {
  const inv = load(req);
  const out = await invoiceEmail.send(db, req, inv.id, body(req));
  res.status(201).json({ ...out, invoice: invoices.present(db, invoices.getInvoice(db, inv.id)), ...invoiceEmail.overview(db, invoices.getInvoice(db, inv.id)) });
}));

// The job's photos, for Attach photos in the Send dialog, and adding new ones from there. A new one is
// Finished and waits on Photos > To approve before photo search.
r.get("/:id/photos", "invoices.edit", handle((req, res) => {
  res.json({ photos: invoicePhotos.list(db, load(req).job_id), max: invoicePhotos.MAX_PHOTOS });
}));

r.post("/:id/photos", "invoices.edit", (req, res) => {
  photostore.upload.array("photos", invoicePhotos.MAX_PHOTOS)(req, res, async (err) => {
    if (err) return res.status(400).json({ error: err.message });
    const files = req.files || [];
    try {
      const jobId = load(req).job_id;
      if (!files.length) throw bad("No photos uploaded");
      const stored = await photostore.store(db, req, files, { tags: "", jobId, wip: false, source: "invoice" });
      res.status(stored.created.length ? 201 : 500).json({ created: stored.created, failed: stored.failed, photos: invoicePhotos.list(db, jobId) });
    } catch (e) {
      photostore.discard(files);
      sendError(res, e, "[invoices]");
    }
  });
});

// Ask Resend now about this invoice's emails that are still in flight.
r.post("/:id/email/check", "invoices.edit", handleAsync(async (req, res) => {
  const inv = load(req);
  await invoiceEmail.pollInFlight(db, { invoiceId: inv.id });
  res.json(invoiceEmail.overview(db, inv));
}));

// --- overdue reminders (0.2.19, docs/plans/invoice-reminders-plan.md section 9) ---------------------

r.get("/:id/reminders", "accounts.view", handle((req, res) => {
  res.json(reminders.overviewFor(db, load(req)));
}));

// A person sends the next reminder now, with the dialog's {to, cc, subject, body}.
r.post("/:id/reminders", "invoices.edit", handleAsync(async (req, res) => {
  const inv = load(req);
  const out = await reminders.sendManual(db, req, inv.id, body(req));
  const fresh = invoices.getInvoice(db, inv.id);
  res.status(201).json({ ...out, reminders: reminders.overviewFor(db, fresh), ...invoiceEmail.overview(db, fresh) });
}));

r.put("/:id/reminders/pause", "invoices.edit", handle((req, res) => {
  const inv = load(req);
  res.json(reminders.setInvoicePause(db, req, inv.id, body(req)));
}));

// The PDF that is attached to the email: the same print layout as the invoice page.
r.get("/:id/pdf", "accounts.view", handleAsync(async (req, res) => {
  const inv = load(req);
  let pdf;
  try {
    pdf = await invoicePdf.renderInvoicePdf(db, inv.id);
  } catch (e) {
    if (e && typeof e.status === "number") throw e;
    console.error("[invoices] PDF failed:", e && e.message ? e.message : e);
    return res.status(502).json({ error: "The invoice PDF couldn't be made (" + (e && e.message ? e.message : "unknown problem") + ")." });
  }
  res.set({
    "Content-Type": "application/pdf",
    "Content-Disposition": `inline; filename="${invoicePdf.fileName(inv)}"`,
    "Cache-Control": "no-store",
  });
  res.send(pdf);
}));

module.exports = r.router;
