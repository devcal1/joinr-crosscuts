// The Ordering helper's read tools (0.2.38, docs/plans/agents-contracts.md section 5).
//
// Each tool calls an existing lib/ function as the person asking. A tool is offered only when the
// person holds one of its keys at the time of the question. Results pass through strip(): prices only
// for stock.order holders, nothing from the keep-out areas (none of these functions return them; strip
// is a second fence), and lists capped at MAX_ROWS.
const orders = require("../orders");
const purchaseorders = require("../purchaseorders");
const materials = require("../materials");
const projectjobs = require("../projectjobs");
const stock = require("../stock");
const stocklines = require("../stocklines");
const boards = require("../boards");
const edges = require("../edges");
const reservations = require("../reservations");
const handoffs = require("../handoffs");
const notes = require("../notes");
const tasks = require("../tasks");
const jobsearch = require("../jobsearch");
const { HttpError } = require("../httperror");
const { sydneyParts } = require("../time");

const MAX_ROWS = 200;
// Field names that never leave Crosscuts through a helper (second fence; docs/plans/agents-plan.md).
const KEEP_OUT = /^(pay|payroll|payrun|bonus|alarm|loan|amex|wage|salary|bank|bsb|tfn|super_?fund|account_number|password|pin)/i;
const PRICE = /(price|cents|cost|value|rate)$/i;

// Stored times are UTC; the model reads the date off them, so it gets Sydney's ("2026-12-14 07:05").
const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
function sydneyStamp(iso) {
  const p = sydneyParts(new Date(iso));
  return `${p.date} ${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
}

function strip(value, canPrice, depth = 0) {
  if (depth > 8) return null;
  if (Array.isArray(value)) {
    const rows = value.slice(0, MAX_ROWS).map((v) => strip(v, canPrice, depth + 1));
    if (value.length > MAX_ROWS) rows.push({ truncated: true, shown: MAX_ROWS, total: value.length });
    return rows;
  }
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (KEEP_OUT.test(k)) continue;
      if (!canPrice && PRICE.test(k)) continue;
      out[k] = strip(v, canPrice, depth + 1);
    }
    return out;
  }
  if (typeof value === "string" && STAMP.test(value) && !Number.isNaN(Date.parse(value))) return sydneyStamp(value);
  return value;
}

function has(req, keys) {
  const p = req.user && req.user.perms;
  return !!p && keys.some((k) => p.has(k));
}

function int(v, name) {
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n < 1) throw new HttpError(400, `${name} must be a positive whole number`);
  return n;
}

function str(v, max = 200) {
  return typeof v === "string" ? v.trim().slice(0, max) : undefined;
}

const obj = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });
const NONE = obj({});

const TOOLS = [
  {
    name: "jobs_at_ordering",
    description: "Jobs at the Ordering stage (order list sent, not everything ordered yet), with requested install dates.",
    keys: ["jobs.view", "orders.view"],
    input_schema: NONE,
    run: ({ db }) =>
      db
        .prepare(
          `SELECT id, name, job_number, client_name, requested_install_date, sent_to_ordering_at
             FROM jobs WHERE stage = 'design_ordering' AND sent_to_ordering_at IS NOT NULL AND archived = 0
            ORDER BY sent_to_ordering_at`
        )
        .all()
        .map((j) => ({
          jobId: j.id,
          name: j.name,
          jobNumber: j.job_number,
          client: j.client_name,
          requestedInstall: j.requested_install_date,
          sentToOrdering: j.sent_to_ordering_at,
        })),
  },
  {
    name: "find_jobs",
    description: "Find live jobs by name, job number, quote number, client or address. Use this to turn what the person says into a job id.",
    keys: ["jobs.view", "orders.view"],
    input_schema: obj({ q: { type: "string", description: "Words to search for" } }, ["q"]),
    run: ({ db }, i) => jobsearch.searchJobs(db, str(i.q) || "", { limit: 10 }),
  },
  {
    name: "job_order_lines",
    description: "Every order line on one job (to order, ordered, received; cancelled only if asked), with supplier, quantity, dates, PO and stock reservation.",
    keys: ["orders.view"],
    input_schema: obj({ jobId: { type: "integer" }, includeCancelled: { type: "boolean" } }, ["jobId"]),
    run: ({ db }, i) => orders.listForJob(db, int(i.jobId, "jobId"), { includeCancelled: i.includeCancelled === true }),
  },
  {
    name: "job_materials",
    description: "A job's materials list (by section) and whether it is ready to send to Ordering.",
    keys: ["jobs.view"],
    input_schema: obj({ jobId: { type: "integer" } }, ["jobId"]),
    run: ({ db }, i) => {
      const jobId = int(i.jobId, "jobId");
      let preview = null;
      try {
        preview = projectjobs.sendPreview(db, jobId);
      } catch (e) {
        preview = { unavailable: e && e.message ? e.message : "not available" };
      }
      return { materials: materials.list(db, jobId), sendPreview: preview };
    },
  },
  {
    name: "search_order_lines",
    description: "Order lines across all jobs. status: open (default: to order and ordered), to_order, ordered, received, cancelled or all. Filter by supplier name and/or jobId.",
    keys: ["orders.view"],
    input_schema: obj({
      status: { type: "string", enum: ["open", "to_order", "ordered", "received", "cancelled", "all"] },
      supplier: { type: "string" },
      jobId: { type: "integer" },
    }),
    run: ({ db, req }, i) =>
      orders.list(db, { status: i.status || "open", supplier: str(i.supplier), jobId: i.jobId ? String(int(i.jobId, "jobId")) : undefined }, req),
  },
  {
    name: "job_cards",
    description: "The Orders page job cards: each job with order lines, counts by status and its suppliers. finished: true adds jobs whose lines are all received.",
    keys: ["orders.view"],
    input_schema: obj({ finished: { type: "boolean" } }),
    run: ({ db }, i) => orders.cards(db, { finished: i.finished === true }),
  },
  {
    name: "supplier_names",
    description: "Supplier names used on order lines and in Supplier accounts, most used first.",
    keys: ["orders.view"],
    input_schema: obj({ q: { type: "string" } }),
    run: ({ db }, i) => orders.suppliers(db, str(i.q) || ""),
  },
  {
    name: "supplier_orders",
    description: "Saved supplier orders (purchase orders, PO-0001...), newest first. Filter by words or supplier.",
    keys: ["orders.view"],
    input_schema: obj({ q: { type: "string" }, supplier: { type: "string" } }),
    run: ({ db }, i) => purchaseorders.list(db, { q: str(i.q), supplier: str(i.supplier) }),
  },
  {
    name: "supplier_order_detail",
    description: "One supplier order (PO) with each item's current state.",
    keys: ["orders.view"],
    input_schema: obj({ id: { type: "integer" } }, ["id"]),
    run: ({ db }, i) => purchaseorders.detail(db, int(i.id, "id")),
  },
  {
    name: "deliveries",
    description: "What is on order and when it's due (overdue, today, next 7 days, later, no date), what arrived in the last 14 days, and stock deliveries.",
    keys: ["orders.receive"],
    input_schema: NONE,
    run: ({ db }) => orders.deliveries(db),
  },
  {
    name: "stock_order_lines",
    description: "The monthly stock order. Without a month: the months that have lines. With month (YYYY-MM): that month's lines; status to_order, ordered or received optional.",
    keys: ["orders.view"],
    input_schema: obj({ month: { type: "string" }, status: { type: "string", enum: ["to_order", "ordered", "received"] } }),
    run: ({ db }, i) => (i.month ? stocklines.list(db, { month: str(i.month, 7), status: i.status }) : stocklines.months(db)),
  },
  {
    name: "stock_list",
    description: "The Stock list: every workshop stock item with its supplier, code and target quantity.",
    keys: ["stock.count", "stock.order"],
    input_schema: NONE,
    run: ({ db }) => stock.items(db, { all: true }),
  },
  {
    name: "stock_count_state",
    description: "Whether a stock count is due or overdue, the next count, and what is waiting to be ordered or sent.",
    keys: ["stock.count", "stock.order"],
    input_schema: NONE,
    run: ({ db, req }) => ({
      due: stock.stockCountDue(db),
      next: stock.stockCountNext(db),
      summary: stock.summary(db, req.user),
    }),
  },
  {
    name: "board_stock",
    description: "Boards (and older edge tape rolls) on Stock > Boards: on hand, reserved and free.",
    keys: ["stock.count", "stock.order"],
    input_schema: NONE,
    run: ({ db, req }) => boards.list(db, { withPrices: has(req, ["stock.order"]) }),
  },
  {
    name: "edge_stock",
    description: "Edge tape rolls on Stock > Edge tape (a separate list, counted in whole rolls).",
    keys: ["stock.count", "stock.order"],
    input_schema: NONE,
    run: ({ db, req }) => edges.list(db, { withPrices: has(req, ["stock.order"]) }),
  },
  {
    name: "reservations",
    description: "Stock reserved for jobs. With jobId: that job's reservations; without: the Stock > Reserved for jobs list.",
    keys: ["stock.count", "orders.mark_ordered", "jobs.view"],
    input_schema: obj({ jobId: { type: "integer" } }),
    run: ({ db, req }, i) => {
      if (i.jobId) return reservations.forJob(db, req, int(i.jobId, "jobId"));
      if (!has(req, ["stock.count", "orders.mark_ordered"])) throw new HttpError(403, "Give a jobId: the Reserved for jobs list needs stock or ordering access");
      return reservations.page(db, req);
    },
  },
  {
    name: "all_ordered_no_install",
    description: "Jobs with everything ordered that have no promised install date yet.",
    keys: ["orders.view"],
    input_schema: NONE,
    run: ({ db }) => handoffs.needsInstall(db),
  },
  {
    name: "ordering_notes",
    description: "The Ordering notes wall: five weeks of notes around this week.",
    keys: ["notes.ordering"],
    input_schema: NONE,
    run: ({ db, req }) => notes.list(db, req, "ordering", {}),
  },
  {
    name: "my_tasks",
    description: "The person's own open tasks.",
    keys: ["tasks.use"],
    input_schema: NONE,
    run: ({ db, req }) => tasks.list(db, req.user, { view: "mine" }),
  },
  {
    name: "section_default_suppliers",
    description: "The usual (default) supplier for each materials section, as set on the Settings page.",
    keys: ["jobs.view", "orders.view"],
    input_schema: NONE,
    run: ({ db }) => materials.listSectionSuppliers(db),
  },
  {
    name: "users_list",
    description: "People who use Crosscuts (id and name), for giving someone a task.",
    keys: ["tasks.use"],
    input_schema: NONE,
    run: ({ db }) =>
      db
        .prepare("SELECT id, display_name, username FROM users WHERE disabled = 0 ORDER BY display_name, username")
        .all()
        .map((u) => ({ id: u.id, name: u.display_name || u.username })),
  },
];

function toolsFor(req) {
  return TOOLS.filter((t) => has(req, t.keys));
}

async function run(tool, ctx, input) {
  const out = await tool.run(ctx, input || {});
  return strip(out, has(ctx.req, ["stock.order"]));
}

module.exports = { TOOLS, toolsFor, run, strip, has };
