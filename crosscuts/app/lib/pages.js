// Page -> access table for HTML pages (used by auth.pageGate). Access values
// are the same vocabulary as route access: 'public', 'login', a feature key,
// or an array of keys (any one suffices).
const PAGE_ACCESS = {
  "/": "login",
  "/index.html": "login",
  "/login.html": "public",
  "/setup.html": "public",
  "/schedule.html": "board.view",
  "/workers.html": "workers.edit",
  // 0.2.61: photo search, or for photos.admin the Photos page with its tabs (server.js).
  "/search.html": ["photos.search", "photos.admin"],
  "/admin.html": "photos.admin",
  "/photoapprove.html": "photos.admin",
  "/jobs.html": "jobs.view",
  // The short job view for a phone (docs/plans/phone-access-plan.md); away it takes the place of the two job pages.
  "/jobview.html": "jobs.view",
  "/job.html": "jobs.view",
  "/pipeline.html": "jobs.view",
  "/orders.html": "orders.view",
  "/deliveries.html": "orders.receive",
  // 0.2.22 (docs/plans/jobcards-plan.md): the supplier order list and job card print.
  "/orderprint.html": "orders.view",
  "/users.html": "users.admin",
  // 0.2.60 (docs/plans/simplify-plan.md, B): the app's setup, split from the Users page.
  "/settings.html": "users.admin",
  "/audit.html": "audit.view",
  "/accounts.html": "accounts.view",
  "/invoice.html": "accounts.view",
  "/invoices.html": "accounts.view",
  // 0.2.49 (docs/plans/invoice-lanes-plan.md): typed bank payments, and MYOB catch-up (removed 0.2.66; kept for its forward).
  "/bankfeeds.html": "invoices.edit",
  "/invoicecatchup.html": "invoices.edit",
  // 0.2.0 (Todd, 2026-10-24): the Projects dashboard moved under the Projects notes wall; the old
  // address redirects there (server.js), still gated by design.view.
  "/design.html": "design.view",
  // 0.2.0 (docs/plans/m20-recurring-tasks.md): recurring tasks, admins only.
  "/admintasks.html": "users.admin",
  // 0.2.0 (docs/plans/m21-benchtop-designer.md): the benchtop designer, its print and its lists.
  "/benchtop.html": "jobs.view",
  "/benchtopprint.html": "jobs.view",
  "/benchtopadmin.html": "users.admin",
  // 0.2.1 (docs/plans/m22-project-jobs.md): a job's project page and its printed order list.
  "/project.html": "jobs.view",
  "/projectorder.html": "jobs.view",
  "/tasks.html": "tasks.use",
  "/messages.html": "messages.use",
  "/reports.html": "accounts.view",
  "/availability.html": "leave.edit", // 0.2.61 (Todd, 2026-12-21): Scheduling > Leave; was Admin > Availability.
  "/planleave.html": "login", // 0.2.73 (Todd, 2027-01-01): a person's own leave, from the menu under their name.
  "/intake.html": "design.view",
  "/planner.html": "planner.view",
  "/payruns.html": "accounts.view",
  "/payrun.html": "accounts.view",
  "/payprint.html": "accounts.view",
  "/bas.html": "accounts.view",
  "/suppliers.html": "accounts.view",
  // M11 (docs/plans/m11-contracts.md section 10).
  // 0.2.61: the three counts and To reserve are one page; it draws each list only for the keys its old page needed.
  "/stock.html": ["stock.count", "stock.order", "orders.mark_ordered"],
  "/boards.html": ["stock.count", "stock.order"],
  "/edges.html": ["stock.count", "stock.order"], // 0.2.32: Edge stocktake, as boards.
  // 0.2.32 (Todd, 2026-12-04): Paint order page (/paint.html) removed.
  // M12 (docs/plans/m12-contracts.md section 8).
  "/stone.html": "design.view",
  "/stoneprint.html": ["jobs.view", "design.view"],
  "/battens.html": "design.view",
  // 2026-10-18 (Todd): the Projects tools page, which links to the batten calculator.
  "/tools.html": "design.view",
  // M13 (docs/plans/m13-contracts.md section 9).
  "/bonuses.html": "bonuses.manage",
  "/bonusprint.html": "bonuses.manage",
  "/alarms.html": "alarms.manage",
  // 0.2.7: and loans.maintain (docs/plans/m28-contracts.md section 4).
  "/loans.html": ["loans.manage", "loans.maintain"],
  "/loanprint.html": ["loans.manage", "loans.maintain"],
  // 0.2.12: AMEX, the company card (same access as Loans).
  "/amex.html": ["loans.manage", "loans.maintain"],
  "/amexprint.html": ["loans.manage", "loans.maintain"],
  // 0.2.4 (docs/plans/m25-contracts.md section 3).
  "/shift.html": "shift.report",
  // 0.2.6 (docs/plans/m27-contracts.md sections 4 and 5).
  "/maintenance.html": "maintenance.manage",
  "/reserve.html": ["stock.count", "orders.mark_ordered"],
  // 0.2.7 (docs/plans/m28-contracts.md section 1).
  "/vehicles.html": ["accounts.view", "maintenance.manage"],
  // 0.2.28 (docs/plans/employees-contracts.md section 4): read access; the page hides writes without users.admin.
  // 0.2.61 (docs/plans/simplify-plan.md, piece 7): People. Files for accounts.view, logins for users.admin.
  "/employees.html": ["accounts.view", "users.admin"],
  // 0.2.48 (docs/plans/documents-plan.md): Admin > Documents.
  "/documents.html": "accounts.view",
  "/employeeprint.html": "accounts.view",
  // 0.2.38 (docs/plans/agents-contracts.md section 8): a department helper's handbook (read with the
  // helper's key; only the owner edits, checked by the API).
  "/handbook.html": "agent.ordering",
  // 0.2.41 (docs/plans/agents-digest-plan.md, Todd 2026-12-08): the Monday Ordering digest, for orders.view.
  "/digest.html": "orders.view",
  // 0.2.43 (Todd 2026-12-09; docs/plans/orders-materials-plan.md): Admin > Catalogue filter, owner only.
  "/catalogue.html": "catalogue.admin",
  // 0.2.62 (docs/plans/clock-plan.md): the workshop clock on the tablets.
  "/clock.html": "clock.use",
};

// Department notes (docs/plans/notes-contracts.md): anyone holding any of the five department keys
// may open the page; the API checks the key for the department asked for.
// 0.2.0: design.view too, as the Projects page (dept=design) also carries the Projects dashboard.
// 0.2.61: board.edit too, as the Scheduling page (dept=scheduling) also carries the Morning check.
PAGE_ACCESS["/notes.html"] = [...require("./notes").DEPT_KEYS, "design.view", "board.edit"];
// 0.2.32 (Todd, 2026-12-04): Projects message board hidden; /projects.html holds the Projects
// dashboard and Intake, with the old Projects home's access.
PAGE_ACCESS["/projects.html"] = ["notes.design", "design.view"];

// 0.2.61 (docs/plans/simplify-plan.md): pages that became a part of another page. The old address goes to
// the new one (server.js), so bookmarks, alerts and emails keep working. Each value is the new address, or
// a function of the old query that returns it; a plain string keeps the old query. The gate above has already
// refused anyone who may not open the old page, so its PAGE_ACCESS line stays.
const FORWARDS = {
  // Stock (no hash here, so the browser carries over an old link's own #list or #cut).
  "/boards.html": "/stock.html?list=boards",
  "/edges.html": "/stock.html?list=edges",
  "/reserve.html": "/stock.html?list=reserved",
  // A job's project page is on the job page; the browser carries over an old link's #steps or #confirmComplete.
  "/project.html": (q) => (/^[1-9]\d*$/.test(String(q.id)) ? "/job.html?id=" + q.id : "/jobs.html"),
  "/admin.html": "/search.html", // the Photos page, whose file is still public/admin.html (server.js)
  "/photoapprove.html": "/search.html#approve",
  "/benchtopadmin.html": "/settings.html#benchtop",
  "/catalogue.html": "/settings.html#catalogue",
  "/users.html": "/employees.html?filter=login", // People; the page sends #backups and the like on to Settings
  "/invoicecatchup.html": () => "/invoices.html", // 0.2.66: MYOB catch-up removed (Todd 2026-12-21); its ?job= is dropped
};

// Any .html page not listed above.
const DEFAULT_PAGE_ACCESS = "login";

function normalise(pathname) {
  let p = String(pathname || "/");
  try {
    p = decodeURIComponent(p);
  } catch {
    // leave undecodable paths as they are; they will not match the table
  }
  return p.toLowerCase();
}

// True for the paths pageGate applies to: "/" or anything ending in .html.
function isPagePath(pathname) {
  const p = normalise(pathname);
  return p === "/" || p.endsWith(".html");
}

// Access required for a page path. Returns null for non-page paths (static
// assets and the like), which are never gated.
function pageAccess(pathname) {
  if (!isPagePath(pathname)) return null;
  const p = normalise(pathname);
  return Object.prototype.hasOwnProperty.call(PAGE_ACCESS, p) ? PAGE_ACCESS[p] : DEFAULT_PAGE_ACCESS;
}

// The new address for an old page, or null.
function forwardFor(pathname, query) {
  const p = normalise(pathname);
  if (!Object.prototype.hasOwnProperty.call(FORWARDS, p)) return null;
  const to = FORWARDS[p];
  if (typeof to === "function") return to(query || {});
  const q = new URLSearchParams(query || {}).toString();
  if (!q) return to;
  const [base, hash] = to.split("#");
  return base + (base.includes("?") ? "&" : "?") + q + (hash ? "#" + hash : "");
}

module.exports = { FORWARDS, forwardFor, PAGE_ACCESS, DEFAULT_PAGE_ACCESS, isPagePath, pageAccess };
