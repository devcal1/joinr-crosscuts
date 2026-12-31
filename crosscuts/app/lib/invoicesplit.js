// 0.2.37 (docs/plans/invoices-tab-plan.md): a job's invoice split. Pure helpers, no db writes.
//
// A split is a list of parts, in order: {label, pct, ready, next}.
//   pct   - share of the job value, > 0, up to 2 decimals; the parts add up to 100.
//   ready - the shown stage at which the part becomes due (invoice raised).
//   next  - the shown stage the job moves to once the part's invoice is sent (or null: stay put).
// Shown stages are the pipeline names (projects / ordering for the stored design_ordering).
//
// 0.2.59 (docs/plans/invoice-one-source-plan.md): a part can be typed in dollars instead. It keeps
//   fixedCents - the typed amount, GST included, which holds when the job value changes;
//   of         - the job value it was typed against.
// The % parts are shares of the job value at that time; when the value moves they share what is left after
// the fixed parts, in the same proportions, and the last of them takes the rounding. When the fixed parts no
// longer fit the value, problem() says so and nothing can be issued from the split until it is changed.
//
// Part n (1-based) maps onto the invoice kinds: one part is a final; otherwise part 1 is the
// deposit, the last part the final and the ones between progress payments. Rows made before
// 0.2.37 have no part_no: a deposit is part 1, a progress part 2 and a final the last part.

// The shown stages in pipeline order (lost and archived are off the line).
const ORDER = ["quoted", "won", "projects", "ordering", "ready_to_cut", "on_board", "complete", "invoiced"];
const READY_STAGES = ["quoted", "won", "projects", "ordering", "ready_to_cut", "on_board", "complete"];
// Where sending may move a job: the manual stages plus invoiced (on_board and complete come from the board).
const NEXT_STAGES = ["won", "projects", "ordering", "ready_to_cut", "invoiced"];
const MAX_PARTS = 6;
const MAX_LABEL = 60;

const BUILT_IN = Object.freeze([
  Object.freeze({ label: "Deposit", pct: 10, ready: "won", next: "projects" }),
  Object.freeze({ label: "Progress payment", pct: 50, ready: "ordering", next: "ready_to_cut" }),
  Object.freeze({ label: "Final payment", pct: 40, ready: "complete", next: "invoiced" }),
]);

class SplitError extends Error {
  constructor(message) {
    super(message);
    this.status = 400;
  }
}

const idx = (stage) => ORDER.indexOf(stage === "lead" ? "quoted" : stage);

const round2 = (n) => Math.round(n * 100) / 100;
const dollars = (c) => `$${String(Math.floor(c / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${String(c % 100).padStart(2, "0")}`;
const isFixed = (p) => p.fixedCents != null;

// Validate and normalise a split from user input. Throws SplitError (400). Dollar parts need the job's value
// (opts.valueCents); `opts.stored` reads back a saved split, whose dollar parts carry their own `of`.
function validate(input, opts = {}) {
  if (!Array.isArray(input) || input.length < 1) throw new SplitError("The split needs at least one part");
  if (input.length > MAX_PARTS) throw new SplitError(`The split can have ${MAX_PARTS} parts at most`);
  const parts = input.map((p, i) => {
    if (!p || typeof p !== "object") throw new SplitError(`Part ${i + 1} is not valid`);
    const label = typeof p.label === "string" ? p.label.trim() : "";
    if (!label) throw new SplitError(`Part ${i + 1} needs a name`);
    if (label.length > MAX_LABEL) throw new SplitError(`Part ${i + 1}'s name is too long`);
    let fixed = null;
    if (p.fixedCents != null) {
      const of = opts.stored ? p.of : opts.valueCents;
      if (!Number.isInteger(of) || of < 1) throw new SplitError(`Part ${i + 1} is in dollars, so the job needs a value first`);
      if (!Number.isInteger(p.fixedCents) || p.fixedCents < 1) throw new SplitError(`Part ${i + 1}'s amount must be more than $0.00`);
      if (p.fixedCents > of) throw new SplitError(`Part ${i + 1}'s amount is more than the job value ${dollars(of)}`);
      fixed = { fixedCents: p.fixedCents, of };
    }
    const pct = fixed ? Math.max(0.01, round2((100 * fixed.fixedCents) / fixed.of)) : Number(p.pct);
    if (!Number.isFinite(pct) || pct <= 0 || pct > 100) throw new SplitError(`Part ${i + 1}'s % must be more than 0 and at most 100`);
    if (Math.abs(pct * 100 - Math.round(pct * 100)) > 1e-6) throw new SplitError(`Part ${i + 1}'s % can have 2 decimals at most`);
    if (!READY_STAGES.includes(p.ready)) throw new SplitError(`Part ${i + 1}'s "ready at" stage is not valid`);
    const next = p.next == null || p.next === "" ? null : p.next;
    if (next !== null && !NEXT_STAGES.includes(next)) throw new SplitError(`Part ${i + 1}'s "moves job to" stage is not valid`);
    if (next !== null && idx(next) <= idx(p.ready)) {
      throw new SplitError(`Part ${i + 1} must move the job to a stage after the one it is ready at`);
    }
    return { label, pct: Math.round(pct * 100) / 100, ready: p.ready, next, ...(fixed || {}) };
  });
  for (let i = 1; i < parts.length; i++) {
    if (idx(parts[i].ready) < idx(parts[i - 1].ready)) {
      throw new SplitError("Parts must be in stage order (each ready at the same stage as the one before, or later)");
    }
  }
  const total = Math.round(parts.reduce((s, p) => s + p.pct * 100, 0));
  const fixedParts = parts.filter(isFixed);
  if (!fixedParts.length) {
    if (total !== 10000) throw new SplitError(`The parts add up to ${total / 100}%, not 100%`);
    return parts;
  }
  const value = fixedParts[0].of;
  if (fixedParts.length === parts.length) {
    const sum = parts.reduce((s, p) => s + p.fixedCents, 0);
    if (sum !== value) throw new SplitError(`The parts add up to ${dollars(sum)}, not the job value ${dollars(value)}`);
  } else {
    // A dollar part's % is rounded, so the total may be out by that rounding; the last % part takes it up.
    if (Math.abs(total - 10000) > parts.length) throw new SplitError(`The parts add up to ${total / 100}%, not 100%`);
    if (problem(parts, value)) throw new SplitError(problem(parts, value));
  }
  return parts;
}

// Parse a stored split (jobs.invoice_split or the default setting); anything unreadable is the built-in.
function parse(text) {
  if (text == null || text === "") return BUILT_IN.map((p) => ({ ...p }));
  try {
    return validate(JSON.parse(text), { stored: true });
  } catch (e) {
    return BUILT_IN.map((p) => ({ ...p }));
  }
}

// The job's split. With dollar parts, each pct is the part's share of the job's value now, and `w` keeps the
// stored % that the amounts are worked out from.
function forJob(job) {
  const parts = parse(job ? job.invoice_split : null);
  const value = job ? job.value_cents : null;
  if (!parts.some(isFixed) || !(value > 0) || problem(parts, value)) return parts;
  const cents = amounts(value, parts);
  const out = parts.map((p, i) => ({ ...p, w: p.pct, pct: round2((100 * cents[i]) / value) }));
  const last = lastShare(out);
  if (last >= 0) out[last].pct = round2(100 - out.reduce((s, p, i) => (i === last ? s : s + p.pct), 0));
  return out;
}

// The index of the last % part (it takes the rounding), or -1 when every part is in dollars.
function lastShare(parts) {
  for (let i = parts.length - 1; i >= 0; i--) if (!isFixed(parts[i])) return i;
  return -1;
}
const weight = (p) => (p.w != null ? p.w : p.pct);

// Every part's cents for a value where the dollar parts fit (the % parts add up to exactly what is left).
function shares(value, parts) {
  const fixed = parts.filter(isFixed);
  const rest = value - fixed.reduce((s, p) => s + p.fixedCents, 0);
  const asTyped = fixed.every((p) => p.of === value); // the plain % of the value, to the cent
  const left = 100 - fixed.reduce((s, p) => s + (100 * p.fixedCents) / p.of, 0);
  const last = lastShare(parts);
  let used = 0;
  const out = parts.map((p, i) => {
    if (isFixed(p)) return p.fixedCents;
    if (i === last) return null;
    const c = asTyped ? Math.round((value * Math.round(weight(p) * 100)) / 10000) : Math.round((rest * weight(p)) / left);
    used += c;
    return c;
  });
  if (last >= 0) out[last] = rest - used;
  return out;
}

// Why the split's dollar parts don't fit the job value, as a sentence, or null when they do.
function problem(parts, value) {
  const fixed = parts.filter(isFixed);
  if (!fixed.length || value == null) return null;
  const sum = fixed.reduce((s, p) => s + p.fixedCents, 0);
  const ok = fixed.length === parts.length ? sum === value : sum < value && shares(value, parts).every((c) => c > 0);
  return ok ? null : `The dollar amounts in this job's invoice split (${dollars(sum)}) don't fit its value (${dollars(value)}). Change the split or the job value first`;
}

// All the parts' cents: null each without a value; with a problem only the dollar parts have one.
function amounts(value, parts) {
  if (value == null) return parts.map(() => null);
  if (problem(parts, value)) return parts.map((p) => (isFixed(p) ? p.fixedCents : null));
  return shares(value, parts);
}

function kindFor(partNo, n) {
  if (n === 1 || partNo === n) return "final";
  if (partNo === 1) return "deposit";
  return "progress";
}

// The part number of an invoice row (extras have none).
function partNoOf(inv, n) {
  if (inv.kind === "extra") return null;
  if (inv.part_no != null) return inv.part_no;
  if (inv.kind === "deposit") return 1;
  if (inv.kind === "final") return n;
  return Math.min(2, n);
}

// The reason on a row waived because the split got shorter; a longer split brings such a row back.
const PART_REMOVED = "Split changed: this part was removed";

// A row waived because the split got shorter (saveJobSplit): it keeps its old part number, past the new
// end, and stands for no part of the split now.
function isRemoved(inv, n) {
  return inv.status === "waived" && inv.part_no != null && inv.part_no > n;
}

// Cents of part partNo for a GST-inclusive value; the parts always add up to the value exactly
// (the last part takes the rounding). Null value gives null. `issued` (optional, a Map of part number to the
// cents it was issued for) makes the last % part the value less what is issued and what the others will be, so a
// job whose value changed after an invoice went out still bills in full (Todd, 2026-12-20).
function centsFor(valueCents, split, partNo, issued) {
  if (valueCents == null || !split[partNo - 1]) return null;
  const cents = amounts(valueCents, split);
  const last = lastShare(split);
  if (!issued || !issued.size || partNo - 1 !== last || issued.has(partNo) || cents[last] == null) return cents[partNo - 1];
  return valueCents - cents.reduce((s, c, i) => (i === last ? s : s + (issued.has(i + 1) ? issued.get(i + 1) : c)), 0);
}

function pctLabel(pct) {
  return `${Number(pct.toFixed(2))}%`;
}

const STAGE_LABEL = {
  quoted: "Quoted", won: "Won", projects: "Projects", ordering: "Ordering", ready_to_cut: "Ready to cut",
  on_board: "On board", complete: "Complete", invoiced: "Invoiced", lost: "Lost", archived: "Archived",
};

module.exports = {
  ORDER,
  READY_STAGES,
  NEXT_STAGES,
  MAX_PARTS,
  BUILT_IN,
  STAGE_LABEL,
  PART_REMOVED,
  SplitError,
  idx,
  validate,
  parse,
  forJob,
  kindFor,
  partNoOf,
  isRemoved,
  isFixed,
  problem,
  centsFor,
  pctLabel,
};
