// 0.2.49 (docs/plans/invoice-lanes-plan.md, docs/plans/invoice-lanes-contracts.md): Bank feeds. A typed bank
// payment is spread over one or more issued invoices with bank_allocations. An invoice becomes 'paid' when its
// allocations reach its total (paid date: the latest allocated payment's date) and stays 'issued', part paid,
// before that. Undo takes the allocations away and recomputes, so the invoice goes back exactly.
// 0.2.59 (docs/plans/invoice-one-source-plan.md): typed on Overdue Invoices. suggest() ranks invoices for an
// amount before anything is saved, and create() can match the payment in the same transaction.
// Synchronous; every write is one transaction and audited. Throws HttpError (400, 404, 409).
const audit = require("./audit");
const invoices = require("./invoices");
const { sydneyToday, nowIso } = require("./time");

const { HttpError } = invoices;
const bad = (msg) => new HttpError(400, msg);
const conflict = (msg) => new HttpError(409, msg);
const money = invoices.money;
const userId = (req) => (req && req.user && req.user.id) || null;

const STATES = ["open", "matched", "not_client"];
const MAX_CENTS = 10_000_000_000;
const MAX_ALLOCATIONS = 50;

function getPayment(db, id) {
  const p = Number.isInteger(id) && id > 0 ? db.prepare("SELECT * FROM bank_payments WHERE id = ? AND removed_at IS NULL").get(id) : null;
  if (!p) throw new HttpError(404, "Payment not found");
  return p;
}

function allocationsOf(db, paymentId) {
  return db
    .prepare(
      `SELECT a.id, a.invoice_id, a.cents, i.number, i.origin, j.id AS job_id, j.name AS job_name, j.client_name
         FROM bank_allocations a JOIN invoices i ON i.id = a.invoice_id JOIN jobs j ON j.id = i.job_id
        WHERE a.payment_id = ? ORDER BY a.id`
    )
    .all(paymentId)
    .map((a) => ({ id: a.id, invoiceId: a.invoice_id, number: a.number, origin: a.origin, cents: a.cents, jobId: a.job_id, jobName: a.job_name, clientName: a.client_name }));
}

function present(db, p) {
  const allocations = allocationsOf(db, p.id);
  const allocated = allocations.reduce((s, a) => s + a.cents, 0);
  return {
    id: p.id,
    paidDate: p.paid_date,
    amountCents: p.amount_cents,
    reference: p.reference,
    note: p.note,
    state: p.state,
    allocatedCents: allocated,
    unallocatedCents: p.amount_cents - allocated,
    allocations,
    createdBy: p.created_by,
    createdAt: p.created_at,
    updatedAt: p.updated_at,
  };
}

// GET /api/bank-payments?state=open|matched|not_client|all. Newest payment first.
function list(db, state) {
  if (state !== undefined && state !== "" && state !== "all" && !STATES.includes(state)) throw bad(`state must be one of ${STATES.join(", ")}, all`);
  const rows = db
    .prepare("SELECT * FROM bank_payments WHERE removed_at IS NULL AND (? IN ('', 'all') OR state = ?) ORDER BY paid_date DESC, id DESC")
    .all(state || "", state || "");
  const counts = { open: 0, matched: 0, notClient: 0 };
  for (const r of db.prepare("SELECT state, COUNT(*) AS n FROM bank_payments WHERE removed_at IS NULL GROUP BY state").all()) {
    counts[r.state === "not_client" ? "notClient" : r.state] = r.n;
  }
  return { payments: rows.map((p) => present(db, p)), counts };
}

// --- typed fields ------------------------------------------------------------------------------------------

function paidDateOf(v) {
  if (!invoices.validDate(v)) throw bad("paidDate must be a valid YYYY-MM-DD date");
  if (v > sydneyToday()) throw bad("The payment date can't be in the future");
  return v;
}
function amountOf(v) {
  if (!Number.isInteger(v) || v < 1 || v > MAX_CENTS) throw bad("amountCents must be a whole number of cents, more than zero");
  return v;
}
function textOf(v, what, max) {
  if (v === undefined || v === null) return "";
  if (typeof v !== "string") throw bad(`${what} must be text`);
  const t = v.trim();
  if (t.length > max) throw bad(`${what} is too long (${max} characters at most)`);
  return t;
}

const sameRef = (s) => String(s || "").trim().replace(/\s+/g, " ").toLowerCase();

// The same date, amount and reference as a payment already there is a 409 with needsConfirm until
// b.confirmDuplicate is true. With b.allocations it is matched at once, all or nothing: a refused match
// saves no payment.
function create(db, req, b) {
  const paidDate = paidDateOf(b.paidDate);
  const amount = amountOf(b.amountCents);
  const reference = textOf(b.reference, "reference", 500);
  const note = textOf(b.note, "note", 1000);
  return db.transaction(() => {
    if (b.confirmDuplicate !== true) {
      const twin = db
        .prepare("SELECT * FROM bank_payments WHERE paid_date = ? AND amount_cents = ? AND removed_at IS NULL ORDER BY id")
        .all(paidDate, amount)
        .find((p) => sameRef(p.reference) === sameRef(reference));
      if (twin) {
        const ref = sameRef(reference) ? "with the same reference" : "with no reference";
        const e = conflict(`A payment of ${money(amount)} on ${invoices.dayLabel(paidDate)} ${ref} is already here. Add it anyway?`);
        e.extra = { needsConfirm: "duplicate", payment: present(db, twin) };
        throw e;
      }
    }
    const id = Number(
      db
        .prepare("INSERT INTO bank_payments (paid_date, amount_cents, reference, note, created_by) VALUES (?, ?, ?, ?, ?)")
        .run(paidDate, amount, reference, note, userId(req)).lastInsertRowid
    );
    audit.log(req, { action: "bank.payment_create", entityType: "bank_payment", entityId: id, after: { paidDate, amountCents: amount, reference, note } });
    if (b.allocations !== undefined) return reconcile(db, req, id, b);
    return present(db, getPayment(db, id));
  })();
}

function update(db, req, id, b) {
  return db.transaction(() => {
    const p = getPayment(db, id);
    if (p.state === "matched") throw conflict("This payment is matched to invoices. Undo it first to change it");
    const next = {
      paid_date: b.paidDate !== undefined ? paidDateOf(b.paidDate) : p.paid_date,
      amount_cents: b.amountCents !== undefined ? amountOf(b.amountCents) : p.amount_cents,
      reference: b.reference !== undefined ? textOf(b.reference, "reference", 500) : p.reference,
      note: b.note !== undefined ? textOf(b.note, "note", 1000) : p.note,
    };
    const before = {};
    const after = {};
    for (const [c, v] of Object.entries(next)) {
      if (v !== p[c]) {
        before[c] = p[c];
        after[c] = v;
      }
    }
    if (Object.keys(after).length) {
      db.prepare("UPDATE bank_payments SET paid_date = ?, amount_cents = ?, reference = ?, note = ?, updated_at = ? WHERE id = ?").run(
        next.paid_date, next.amount_cents, next.reference, next.note, nowIso(), id
      );
      audit.log(req, { action: "bank.payment_update", entityType: "bank_payment", entityId: id, before, after });
    }
    return present(db, getPayment(db, id));
  })();
}

// A soft remove: the row stays, out of every list.
function remove(db, req, id) {
  return db.transaction(() => {
    const p = getPayment(db, id);
    if (p.state === "matched") throw conflict("This payment is matched to invoices. Undo it first to remove it");
    db.prepare("UPDATE bank_payments SET removed_at = ?, updated_at = ? WHERE id = ?").run(nowIso(), nowIso(), id);
    audit.log(req, { action: "bank.payment_remove", entityType: "bank_payment", entityId: id, before: { paidDate: p.paid_date, amountCents: p.amount_cents, reference: p.reference, state: p.state } });
    return { removed: true };
  })();
}

// {notClient: true} sets the payment aside (it is not money for an invoice); false puts it back to open.
function setNotClient(db, req, id, notClient) {
  if (typeof notClient !== "boolean") throw bad("notClient must be true or false");
  return db.transaction(() => {
    const p = getPayment(db, id);
    if (p.state === "matched") throw conflict("This payment is matched to invoices. Undo it first");
    const to = notClient ? "not_client" : "open";
    if (p.state !== to) {
      db.prepare("UPDATE bank_payments SET state = ?, updated_at = ? WHERE id = ?").run(to, nowIso(), id);
      audit.log(req, { action: "bank.payment_not_client", entityType: "bank_payment", entityId: id, before: { state: p.state }, after: { state: to } });
    }
    return present(db, getPayment(db, id));
  })();
}

// --- reconcile and undo -----------------------------------------------------------------------------------

// Bring an invoice's status in line with its allocations: paid (with the latest payment's date) once they reach
// the total, else issued with no paid date. Audited when the status changes.
function settle(db, req, invoiceId, paymentId) {
  const inv = invoices.getInvoice(db, invoiceId);
  const sum = invoices.allocatedCents(db, invoiceId);
  const last = db
    .prepare("SELECT MAX(p.paid_date) AS d FROM bank_allocations a JOIN bank_payments p ON p.id = a.payment_id WHERE a.invoice_id = ?")
    .get(invoiceId).d;
  const total = inv.total_cents;
  let status = inv.status;
  let date = inv.paid_date;
  if (sum >= total && total > 0) {
    status = "paid";
    date = last;
  } else if (inv.status === "paid") {
    status = "issued";
    date = null;
  }
  if (status !== inv.status || date !== inv.paid_date) {
    db.prepare("UPDATE invoices SET status = ?, paid_date = ?, updated_at = ? WHERE id = ?").run(status, date, nowIso(), invoiceId);
    audit.log(req, {
      action: "invoice.paid",
      entityType: "invoice",
      entityId: invoiceId,
      before: { status: inv.status, paidDate: inv.paid_date },
      after: { status, paidDate: date, viaPaymentId: paymentId },
    });
  }
}

// POST /:id/reconcile {allocations: [{invoiceId, cents}]}. The allocations add up to the payment exactly; each is
// no more than its invoice's balance; only issued invoices; all or nothing.
function reconcile(db, req, id, b) {
  const list = b && b.allocations;
  if (!Array.isArray(list) || list.length < 1 || list.length > MAX_ALLOCATIONS) throw bad(`allocations must be a list of 1 to ${MAX_ALLOCATIONS} entries`);
  const seen = new Set();
  const wanted = list.map((a, i) => {
    if (!a || typeof a !== "object") throw bad(`allocation ${i + 1} must be an object`);
    if (!Number.isInteger(a.invoiceId) || a.invoiceId < 1) throw bad(`allocation ${i + 1} needs an invoiceId`);
    if (!Number.isInteger(a.cents) || a.cents < 1 || a.cents > MAX_CENTS) throw bad(`allocation ${i + 1} cents must be a whole number of cents, more than zero`);
    if (seen.has(a.invoiceId)) throw bad("An invoice can only appear once in a payment's allocations");
    seen.add(a.invoiceId);
    return { invoiceId: a.invoiceId, cents: a.cents };
  });
  return db.transaction(() => {
    const p = getPayment(db, id);
    if (p.state === "matched") throw conflict("This payment is already matched. Undo it first");
    if (p.state === "not_client") throw conflict("This payment is marked as not a client payment. Put it back first");
    const sum = wanted.reduce((s, a) => s + a.cents, 0);
    if (sum !== p.amount_cents) throw bad(`The allocations add up to ${money(sum)}, but the payment is ${money(p.amount_cents)}. They must match exactly`);
    for (const a of wanted) {
      const inv = db.prepare("SELECT * FROM invoices WHERE id = ?").get(a.invoiceId);
      if (!inv) throw new HttpError(404, `Invoice ${a.invoiceId} not found`);
      const name = inv.number || `#${inv.id}`;
      if (inv.status !== "issued") throw conflict(`Invoice ${name} is ${inv.status}, so it can't take a payment (only issued invoices can)`);
      const balance = inv.total_cents - invoices.allocatedCents(db, inv.id);
      if (a.cents > balance) throw conflict(`Invoice ${name} only owes ${money(balance)}, so ${money(a.cents)} is too much`);
    }
    const ins = db.prepare("INSERT INTO bank_allocations (payment_id, invoice_id, cents, created_by) VALUES (?, ?, ?, ?)");
    for (const a of wanted) ins.run(id, a.invoiceId, a.cents, userId(req));
    db.prepare("UPDATE bank_payments SET state = 'matched', updated_at = ? WHERE id = ?").run(nowIso(), id);
    for (const a of wanted) settle(db, req, a.invoiceId, id);
    audit.log(req, { action: "bank.reconcile", entityType: "bank_payment", entityId: id, before: { state: p.state }, after: { state: "matched", allocations: wanted } });
    return present(db, getPayment(db, id));
  })();
}

function undo(db, req, id) {
  return db.transaction(() => {
    const p = getPayment(db, id);
    if (p.state !== "matched") throw conflict(`Only a matched payment can be undone (this one is ${p.state})`);
    const rows = db.prepare("SELECT invoice_id, cents FROM bank_allocations WHERE payment_id = ?").all(id);
    db.prepare("DELETE FROM bank_allocations WHERE payment_id = ?").run(id);
    db.prepare("UPDATE bank_payments SET state = 'open', updated_at = ? WHERE id = ?").run(nowIso(), id);
    for (const r of rows) settle(db, req, r.invoice_id, id);
    audit.log(req, {
      action: "bank.undo",
      entityType: "bank_payment",
      entityId: id,
      before: { state: "matched", allocations: rows.map((r) => ({ invoiceId: r.invoice_id, cents: r.cents })) },
      after: { state: "open" },
    });
    return present(db, getPayment(db, id));
  })();
}

// --- suggestions -------------------------------------------------------------------------------------------

const STOP = new Set(["pty", "ltd", "the", "and", "mrs", "family", "trust", "transfer", "payment", "deposit", "invoice", "inv"]);
const norm = (s) => String(s || "").toUpperCase().replace(/[^A-Z0-9]+/g, "");
// The normalised number n as a whole in a reference: any punctuation inside it, no more digits either side
// (CC-0012 is not in "CC-00123", and MYOB's 1234 is not in "TFR 0012345").
const wholeNumberRe = (n) => new RegExp("(?<![0-9])" + n.split("").join("[^A-Z0-9]*") + "(?![0-9])");
const words = (s, min) => [...new Set(String(s || "").toLowerCase().match(/[a-z0-9]+/g) || [])].filter((w) => w.length >= min && !STOP.has(w));

// Does the reference name this invoice number? The number itself (any punctuation), or its digits as a whole
// number of three or more digits ("0012" or "012" for CC-0012).
function namesNumber(reference, number) {
  if (!number) return false;
  const n = norm(number);
  if (n.length >= 3 && wholeNumberRe(n).test(String(reference).toUpperCase())) return true;
  const digits = (/(\d+)$/.exec(number) || [])[1];
  if (!digits || digits.length < 3) return false;
  return (String(reference).match(/\d+/g) || []).some((t) => t.length >= 3 && Number(t) === Number(digits));
}

// Ranked invoices that could take this payment, with the reasons, and the combinations of invoices named in the
// reference that add up to it. Only issued invoices with something owing are candidates.
function suggestions(db, id) {
  const p = getPayment(db, id);
  if (p.state !== "open") throw conflict(`Suggestions are for open payments (this one is ${p.state})`);
  return { paymentId: p.id, ...rank(db, p) };
}

// The same, for a payment still being typed: {amountCents, reference}. `partial`: when nothing owes exactly the
// amount, the invoices owing more than it, oldest due first (it could be a part payment).
function suggest(db, b) {
  const amount = amountOf(b.amountCents);
  const out = rank(db, { amount_cents: amount, reference: textOf(b.reference, "reference", 500) });
  const exact = out.suggestions.some((s) => s.balanceCents === amount);
  const listed = new Set(out.suggestions.map((s) => s.invoiceId));
  const partial = exact
    ? []
    : owing(db)
        .filter((c) => c.balance > amount && !listed.has(c.inv.id))
        .sort((a, b) => (a.inv.due_date || "9999").localeCompare(b.inv.due_date || "9999") || a.inv.id - b.inv.id)
        .slice(0, 5)
        .map((c) => presentCandidate({ ...c, score: 0, reasons: [] }, amount));
  return { ...out, partial };
}

// Issued invoices with something still owing: {inv (with job_name and job_client), paid, balance}.
function owing(db) {
  const alloc = invoices.allocatedMap(db);
  return db
    .prepare(`SELECT i.*, j.name AS job_name, j.client_name AS job_client FROM invoices i JOIN jobs j ON j.id = i.job_id WHERE i.status = 'issued'`)
    .all()
    .map((inv) => ({ inv, paid: alloc.get(inv.id) || 0, balance: inv.total_cents - (alloc.get(inv.id) || 0) }))
    .filter((c) => c.balance > 0);
}

const presentCandidate = (c, amount) => ({
  invoiceId: c.inv.id,
  number: c.inv.number,
  origin: c.inv.origin,
  jobId: c.inv.job_id,
  jobName: c.inv.job_name,
  clientName: c.inv.bill_to_name || c.inv.job_client,
  totalCents: c.inv.total_cents,
  paidCents: c.paid,
  balanceCents: c.balance,
  dueDate: c.inv.due_date,
  score: c.score,
  reasons: c.reasons,
  suggestedCents: Math.min(c.balance, amount),
});

function rank(db, p) {
  const ref = p.reference || "";
  const refWords = new Set(words(ref, 3));
  const cands = [];
  for (const { inv: i, paid, balance } of owing(db)) {
    const reasons = [];
    let score = 0;
    const named = namesNumber(ref, i.number);
    if (named) {
      reasons.push(`Invoice number ${i.number} is in the reference`);
      score += 100;
    }
    if (balance === p.amount_cents) {
      reasons.push(paid ? "Matches the balance exactly" : "Matches the amount exactly");
      score += 40;
    } else if (i.total_cents === p.amount_cents) {
      reasons.push("Matches the invoice total");
      score += 15;
    }
    const jobWords = words(i.job_name, 4);
    if ((i.job_name && ref.toLowerCase().includes(String(i.job_name).toLowerCase().trim()) && String(i.job_name).trim().length >= 4) || jobWords.some((w) => refWords.has(w))) {
      reasons.push(`Job name ${i.job_name} is in the reference`);
      score += 25;
    }
    const clientName = i.bill_to_name || i.job_client;
    if (words(clientName, 3).some((w) => refWords.has(w))) {
      reasons.push(`Client name ${clientName} is in the reference`);
      score += 20;
    }
    if (score > 0) cands.push({ inv: i, named, balance, paid, reasons, score });
  }

  // Several invoices named in the reference whose balances add up to the payment.
  const named = cands.filter((c) => c.named).slice(0, 12);
  const combinations = [];
  if (named.length >= 2) {
    for (let mask = 1; mask < 1 << named.length; mask++) {
      const pick = named.filter((_, k) => mask & (1 << k));
      if (pick.length < 2 || pick.reduce((s, c) => s + c.balance, 0) !== p.amount_cents) continue;
      combinations.push({
        invoiceIds: pick.map((c) => c.inv.id),
        numbers: pick.map((c) => c.inv.number),
        totalCents: p.amount_cents,
        reason: `${pick.map((c) => c.inv.number).join(", ")} are all in the reference and their balances add up to the payment`,
      });
      for (const c of pick) {
        if (!c.reasons.includes("Part of a combination in the reference that adds up to the payment")) {
          c.reasons.push("Part of a combination in the reference that adds up to the payment");
          c.score += 60;
        }
      }
    }
  }
  cands.sort((a, b) => b.score - a.score || (a.inv.due_date || "").localeCompare(b.inv.due_date || "") || a.inv.id - b.inv.id);
  return {
    suggestions: cands.slice(0, 20).map((c) => presentCandidate(c, p.amount_cents)),
    combinations: combinations.slice(0, 5),
  };
}

module.exports = { list, create, update, remove, setNotClient, reconcile, undo, suggestions, suggest, getPayment, present };
