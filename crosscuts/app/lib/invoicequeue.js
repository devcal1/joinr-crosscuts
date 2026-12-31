// 0.2.37 (docs/plans/invoices-tab-plan.md): the Accounts > Invoices work list and saving a job's
// invoice split.
//
// Groups:
//   held     - a part that became ready on or after the release (invoices.split_since) and is not
//              sent yet, while the job has not moved past the part's "moves job to" stage. Priority:
//              oldest wait first. Due extras of a job go with its final.
//   coming   - the next part of each live job that is not ready yet, and unsent parts left over
//              from before the release (no back-catalogue in held).
//   awaiting - issued and sent, not paid.
const audit = require("./audit");
const settings = require("./settings");
const split = require("./invoicesplit");
const invoices = require("./invoices");
const jobstage = require("./jobstage");
const { sydneyToday, parseDateUTC } = require("./time");

const conflict = (msg) => Object.assign(new Error(msg), { status: 409 });
const notFound = () => Object.assign(new Error("Not found"), { status: 404 });

const { PART_REMOVED } = split;

function daysBetween(a, b) {
  if (!a || !b) return null;
  return Math.round((parseDateUTC(b) - parseDateUTC(a)) / 86400000);
}

function presentJob(j, parts) {
  return {
    id: j.id,
    name: j.name,
    clientName: j.client_name,
    quoteNumber: j.quote_number || null,
    valueCents: j.value_cents,
    stage: jobstage.pipelineStage(j),
    split: parts,
    customSplit: j.invoice_split != null,
  };
}

function queue(db) {
  const today = sydneyToday();
  const since = settings.get(db, "invoices.split_since") || "0000-00-00";
  const jobs = db.prepare("SELECT * FROM jobs").all();
  const jobById = new Map(jobs.map((j) => [j.id, j]));
  const storedBy = new Map();
  for (const l of db.prepare("SELECT id, invoice_id, description, amount_cents FROM invoice_lines ORDER BY invoice_id, sort_order, id").all()) {
    if (!storedBy.has(l.invoice_id)) storedBy.set(l.invoice_id, []);
    storedBy.get(l.invoice_id).push(l);
  }
  const alloc = invoices.allocatedMap(db);
  const byJob = new Map();
  for (const inv of db.prepare("SELECT * FROM invoices WHERE status <> 'void' ORDER BY id").all()) {
    if (!byJob.has(inv.job_id)) byJob.set(inv.job_id, []);
    byJob.get(inv.job_id).push(inv);
  }

  const held = [];
  const coming = [];
  const awaiting = [];

  for (const job of jobs) {
    const parts = split.forJob(job);
    const n = parts.length;
    const shown = jobstage.pipelineStage(job);
    const at = split.idx(shown);
    const live = at >= 0 && !job.archived; // lost / archived are off the line
    const invs = byJob.get(job.id) || [];
    const jp = presentJob(job, parts);

    const item = (inv, extra) => {
      const lines = invoices.linesOf(db, inv, job, storedBy.get(inv.id));
      const partNo = inv.kind === "extra" ? null : Math.min(split.partNoOf(inv, n), n);
      const part = partNo ? parts[partNo - 1] : null;
      const total = inv.total_cents != null ? inv.total_cents : invoices.sumLines(lines);
      return {
        ...invoices.paidFields(inv, total, alloc.get(inv.id)), // 0.2.49: part payments
        origin: inv.origin,
        invoiceId: inv.id,
        kind: inv.kind,
        status: inv.status,
        number: inv.number,
        partNo,
        label: part ? part.label : "Extra",
        pct: part ? part.pct : null,
        description: lines.length ? lines[0].description : "",
        amountCents: total,
        needsValue: inv.status === "pending",
        readyStage: inv.ready_stage || (part ? part.ready : null),
        next: part ? part.next : null,
        becameDue: inv.became_due_date || null,
        sentDate: inv.sent_date || null,
        dueDate: inv.due_date || null,
        overdue: invoices.isOverdue(inv, today),
        job: jp,
        ...(extra || {}),
      };
    };

    // Sent, not paid.
    for (const inv of invs) {
      if (inv.status === "issued" && inv.sent_date) awaiting.push(item(inv));
    }

    if (!live && shown !== "invoiced") continue;

    const unsent = invs.filter((i) => (i.status === "pending" || i.status === "due" || i.status === "issued") && !i.sent_date);
    let heldFinal = false;
    for (const inv of unsent.filter((i) => i.kind !== "extra")) {
      const it = item(inv);
      const nx = it.next ? split.idx(it.next) : Infinity;
      const isHeld = !!inv.ready_stage && (inv.became_due_date || "") >= since && live && at < nx;
      if (isHeld) {
        it.waitingDays = Math.max(0, daysBetween(inv.became_due_date, today) || 0);
        held.push(it);
        if (inv.kind === "final") heldFinal = true;
      } else if (live) {
        coming.push({ ...it, leftOver: true });
      }
    }
    // Due extras ride with a held final; otherwise they wait in coming up.
    for (const inv of unsent.filter((i) => i.kind === "extra" && i.status !== "pending")) {
      const it = item(inv);
      if (heldFinal) held.push({ ...it, waitingDays: Math.max(0, daysBetween(inv.became_due_date, today) || 0) });
      else if (live) coming.push({ ...it, leftOver: true });
    }

    // The next part not raised yet (none for a job marked No invoice needed).
    if (live && !job.no_invoice_at) {
      const have = invoices.livePartNos(db, job, parts);
      const idxNext = parts.findIndex((p, i) => !have.has(i + 1) && split.idx(p.ready) > at);
      if (idxNext >= 0) {
        const p = parts[idxNext];
        coming.push({
          invoiceId: null,
          kind: split.kindFor(idxNext + 1, n),
          status: "not_ready",
          partNo: idxNext + 1,
          label: p.label,
          pct: p.pct,
          amountCents: split.centsFor(job.value_cents, parts, idxNext + 1, invoices.issuedByPart(db, job.id, n)),
          needsValue: job.value_cents == null,
          readyStage: p.ready,
          next: p.next,
          job: jp,
        });
      }
    }
  }

  held.sort((a, b) => (b.waitingDays || 0) - (a.waitingDays || 0) || a.job.name.localeCompare(b.job.name) || (a.partNo || 99) - (b.partNo || 99));
  // Coming up: nearest to its ready stage first.
  coming.sort(
    (a, b) =>
      split.idx(a.readyStage) - split.idx(a.job.stage) - (split.idx(b.readyStage) - split.idx(b.job.stage)) ||
      a.job.name.localeCompare(b.job.name)
  );
  awaiting.sort((a, b) => (a.dueDate || "").localeCompare(b.dueDate || "") || a.job.name.localeCompare(b.job.name));

  const sum = (list) => list.reduce((s, x) => s + (x.amountCents || 0), 0);
  const owing = (list) => list.reduce((s, x) => s + (x.balanceCents != null ? x.balanceCents : x.amountCents || 0), 0);
  return {
    since,
    totals: {
      held: { count: held.length, cents: sum(held) },
      coming: { count: coming.length, cents: sum(coming) },
      awaiting: { count: awaiting.length, cents: owing(awaiting) },
    },
    held,
    coming,
    awaiting,
    stages: split.ORDER.map((s) => ({ value: s, label: split.STAGE_LABEL[s] })),
    readyStages: split.READY_STAGES,
    nextStages: split.NEXT_STAGES,
  };
}

// The split of one job, with each part's invoice (if any) and whether it is locked.
function jobSplit(db, jobId) {
  const job = db.prepare("SELECT * FROM jobs WHERE id = ?").get(jobId);
  if (!job) throw notFound();
  const parts = split.forJob(job);
  const n = parts.length;
  const invs = db.prepare("SELECT * FROM invoices WHERE job_id = ? AND kind <> 'extra' AND status <> 'void' ORDER BY id").all(jobId);
  const issued = invoices.issuedByPart(db, jobId, n);
  const out = parts.map(({ w, of, ...p }, i) => ({
    ...p,
    fixedCents: p.fixedCents != null ? p.fixedCents : null,
    partNo: i + 1,
    // What it was issued for; else its amount now. makeUpCents: how far that is from its plain share, to make up
    // for what is already issued.
    cents: issued.has(i + 1) ? issued.get(i + 1) : split.centsFor(job.value_cents, parts, i + 1, issued),
    makeUpCents: issued.has(i + 1) ? 0 : split.centsFor(job.value_cents, parts, i + 1, issued) - split.centsFor(job.value_cents, parts, i + 1),
    invoice: null,
    locked: false,
  }));
  for (const inv of invs) {
    if (split.isRemoved(inv, n)) continue;
    const no = Math.min(split.partNoOf(inv, n), n);
    const o = out[no - 1];
    o.invoice = { id: inv.id, status: inv.status, number: inv.number, sentDate: inv.sent_date || null };
    o.locked = inv.status === "issued" || inv.status === "paid" || !!inv.sent_date || !!inv.number; // 0.2.66: an un-issued draft keeps its number
  }
  const extras = db
    .prepare("SELECT COUNT(DISTINCT i.id) AS n, COALESCE(SUM(l.amount_cents), 0) AS cents FROM invoices i LEFT JOIN invoice_lines l ON l.invoice_id = i.id WHERE i.job_id = ? AND i.kind = 'extra' AND i.status NOT IN ('void','waived')")
    .get(jobId);
  return {
    jobId: job.id,
    valueCents: job.value_cents,
    stage: jobstage.pipelineStage(job),
    custom: job.invoice_split != null,
    noInvoice: !!job.no_invoice_at,
    problem: split.problem(parts, job.value_cents),
    parts: out,
    extras: { count: extras.n, cents: extras.cents },
    defaultParts: split.parse(settings.get(db, "invoices.split_default")),
    stages: split.ORDER.map((s) => ({ value: s, label: split.STAGE_LABEL[s] })),
    readyStages: split.READY_STAGES,
    nextStages: split.NEXT_STAGES,
  };
}

// Save a job's split. Locked parts (issued, paid or sent) keep their place, name-free fields aside:
// the same %, and the split must still have at least as many parts. Unissued invoices follow the
// new split (their kind and part number are updated). Parts now ready fall due. Returns jobSplit.
function saveJobSplit(db, jobId, input, req) {
  return db.transaction(() => {
    const job = db.prepare("SELECT * FROM jobs WHERE id = ?").get(jobId);
    if (!job) throw notFound();
    const parts = split.validate(input, { valueCents: job.value_cents });
    const before = split.forJob(job);
    const nb = before.length;
    const n = parts.length;
    const invs = db.prepare("SELECT * FROM invoices WHERE job_id = ? AND kind <> 'extra' AND status <> 'void' ORDER BY id").all(jobId).filter((inv) => !split.isRemoved(inv, nb));
    for (const inv of invs) {
      const no = Math.min(split.partNoOf(inv, nb), nb);
      const locked = inv.status === "issued" || inv.status === "paid" || !!inv.sent_date || !!inv.number;
      if (locked) {
        if (no > n) throw conflict(`Part ${no} is already invoiced, so the split needs at least ${no} parts`);
        const was = before[no - 1];
        const is = parts[no - 1];
        const same = split.isFixed(was) ? is.fixedCents === was.fixedCents : !split.isFixed(is) && Math.round(is.pct * 100) === Math.round(was.pct * 100);
        if (!same) throw conflict(`Part ${no} (${was.label}) is already invoiced, so its ${split.isFixed(was) ? "amount" : "%"} can't change`);
        if (split.kindFor(no, n) !== inv.kind) {
          throw conflict(`Part ${no} is already invoiced as a ${inv.kind}, so the number of parts can't change that way`);
        }
      }
    }
    // Unissued rows past the new end are waived (never deleted); the rest take their new kind and part.
    for (const inv of invs) {
      const no = Math.min(split.partNoOf(inv, nb), nb);
      const locked = inv.status === "issued" || inv.status === "paid" || !!inv.sent_date || !!inv.number;
      if (locked) {
        if (inv.part_no == null) db.prepare("UPDATE invoices SET part_no = ? WHERE id = ?").run(no, inv.id);
        continue;
      }
      if (no > n) {
        // A row from before 0.2.37 has no part number: without one it would stand in for the new last part.
        if (inv.part_no == null) db.prepare("UPDATE invoices SET part_no = ? WHERE id = ?").run(no, inv.id);
        if (inv.status === "pending" || inv.status === "due") {
          db.prepare("UPDATE invoices SET status = 'waived', waive_reason = ?, updated_at = ? WHERE id = ?").run(
            PART_REMOVED,
            new Date().toISOString(),
            inv.id
          );
          audit.log(req, { action: "invoice.waive", entityType: "invoice", entityId: inv.id, before: { status: inv.status }, after: { status: "waived", reason: "split changed" } });
        }
        continue;
      }
      const kind = split.kindFor(no, n);
      if (kind !== inv.kind || inv.part_no !== no) {
        db.prepare("UPDATE invoices SET kind = ?, part_no = ?, updated_at = ? WHERE id = ?").run(kind, no, new Date().toISOString(), inv.id);
      }
    }
    // A part an earlier, shorter split removed is back: its invoice goes back to waiting, as before that change.
    for (const inv of db.prepare("SELECT * FROM invoices WHERE job_id = ? AND kind <> 'extra' AND status = 'waived' AND part_no > ? AND part_no <= ?").all(jobId, nb, n)) {
      const to = inv.waive_reason !== PART_REMOVED || job.no_invoice_at ? "waived" : job.value_cents == null ? "pending" : "due";
      db.prepare("UPDATE invoices SET kind = ?, status = ?, waive_reason = ?, updated_at = ? WHERE id = ?").run(
        split.kindFor(inv.part_no, n), to, to === "waived" ? inv.waive_reason : null, new Date().toISOString(), inv.id
      );
      if (to !== "waived") audit.log(req, { action: "invoice.waive", entityType: "invoice", entityId: inv.id, before: { status: "waived" }, after: { status: to, reason: "split changed" } });
    }
    const text = JSON.stringify(parts);
    db.prepare("UPDATE jobs SET invoice_split = ?, updated_at = ? WHERE id = ?").run(text, new Date().toISOString(), jobId);
    audit.log(req, { action: "job.invoice_split", entityType: "job", entityId: jobId, before: { split: before }, after: { split: parts } });
    invoices.syncReady(db, jobId, req);
    return jobSplit(db, jobId);
  })();
}

function getDefault(db) {
  return split.parse(settings.get(db, "invoices.split_default"));
}

function saveDefault(db, input, req) {
  const parts = split.validate(input);
  settings.set(db, "invoices.split_default", JSON.stringify(parts), req);
  return parts;
}

module.exports = { queue, jobSplit, saveJobSplit, getDefault, saveDefault };
