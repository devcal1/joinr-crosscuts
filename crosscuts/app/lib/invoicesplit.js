// 0.2.37 (docs/plans/invoices-tab-plan.md): a job's invoice split. Pure helpers, no db writes.
//
// A split is a list of parts, in order: {label, pct, ready, next}.
//   pct   - share of the job value, > 0, up to 2 decimals; the parts add up to 100.
//   ready - the shown stage at which the part becomes due (invoice raised).
//   next  - the shown stage the job moves to once the part's invoice is sent (or null: stay put).
// Shown stages are the pipeline names (projects / ordering for the stored design_ordering).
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

// Validate and normalise a split from user input. Throws SplitError (400).
function validate(input) {
  if (!Array.isArray(input) || input.length < 1) throw new SplitError("The split needs at least one part");
  if (input.length > MAX_PARTS) throw new SplitError(`The split can have ${MAX_PARTS} parts at most`);
  const parts = input.map((p, i) => {
    if (!p || typeof p !== "object") throw new SplitError(`Part ${i + 1} is not valid`);
    const label = typeof p.label === "string" ? p.label.trim() : "";
    if (!label) throw new SplitError(`Part ${i + 1} needs a name`);
    if (label.length > MAX_LABEL) throw new SplitError(`Part ${i + 1}'s name is too long`);
    const pct = Number(p.pct);
    if (!Number.isFinite(pct) || pct <= 0 || pct > 100) throw new SplitError(`Part ${i + 1}'s % must be more than 0 and at most 100`);
    if (Math.abs(pct * 100 - Math.round(pct * 100)) > 1e-6) throw new SplitError(`Part ${i + 1}'s % can have 2 decimals at most`);
    if (!READY_STAGES.includes(p.ready)) throw new SplitError(`Part ${i + 1}'s "ready at" stage is not valid`);
    const next = p.next == null || p.next === "" ? null : p.next;
    if (next !== null && !NEXT_STAGES.includes(next)) throw new SplitError(`Part ${i + 1}'s "moves job to" stage is not valid`);
    if (next !== null && idx(next) <= idx(p.ready)) {
      throw new SplitError(`Part ${i + 1} must move the job to a stage after the one it is ready at`);
    }
    return { label, pct: Math.round(pct * 100) / 100, ready: p.ready, next };
  });
  for (let i = 1; i < parts.length; i++) {
    if (idx(parts[i].ready) < idx(parts[i - 1].ready)) {
      throw new SplitError("Parts must be in stage order (each ready at the same stage as the one before, or later)");
    }
  }
  const total = Math.round(parts.reduce((s, p) => s + p.pct * 100, 0));
  if (total !== 10000) throw new SplitError(`The parts add up to ${total / 100}%, not 100%`);
  return parts;
}

// Parse a stored split (jobs.invoice_split or the default setting); anything unreadable is the built-in.
function parse(text) {
  if (text == null || text === "") return BUILT_IN.map((p) => ({ ...p }));
  try {
    return validate(JSON.parse(text));
  } catch (e) {
    return BUILT_IN.map((p) => ({ ...p }));
  }
}

function forJob(job) {
  return parse(job ? job.invoice_split : null);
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

// A row waived because the split got shorter (saveJobSplit): it keeps its old part number, past the new
// end, and stands for no part of the split now.
function isRemoved(inv, n) {
  return inv.status === "waived" && inv.part_no != null && inv.part_no > n;
}

// Cents of part partNo for a GST-inclusive value; the parts always add up to the value exactly
// (the last part takes the rounding). Null value gives null.
function centsFor(valueCents, split, partNo) {
  if (valueCents == null || !split[partNo - 1]) return null;
  const share = (p) => Math.round((valueCents * Math.round(p.pct * 100)) / 10000);
  if (partNo < split.length) return share(split[partNo - 1]);
  return valueCents - split.slice(0, -1).reduce((s, p) => s + share(p), 0);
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
  SplitError,
  idx,
  validate,
  parse,
  forJob,
  kindFor,
  partNoOf,
  isRemoved,
  centsFor,
  pctLabel,
};
