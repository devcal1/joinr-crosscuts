const express = require("express");
const compression = require("compression");
const { UPLOADS_DIR } = require("./lib/config");
const auth = require("./lib/auth");
const remote = require("./lib/remote");
const { assertAllRoutesGuarded, listRoutes } = require("./lib/routes");

// Opening ./db also runs the migrations (and the first-run worker seed), so a
// bad migration stops the process here, before it listens.
require("./db");

const app = express();
// umbrelOS 2.0's app gateway is exactly one hop in front of us and SETS (not
// appends) X-Forwarded-For to the real client socket address, so trusting one
// hop gives req.ip = the real device (used for login rate limits and audit).
app.set("trust proxy", 1);
// NODE_ENV isn't set in the image, so without this Express's own error page (a malformed %-path,
// an unexpected throw) would send a stack trace with server paths, even to someone logged out.
app.set("env", "production");

// Middleware order is part of the contract (docs/plans/m1-contracts.md).
// First of all: a request through the Cloudflare Tunnel is refused unless its Access token checks out.
app.use(remote.gate);
// 0.2.55: text answers go out compressed. The filter runs as the headers are sent, so it sees what the
// route set: nothing marked no-store (alarms, loans, bonuses, private files) or partial (a byte range)
// is touched, and compression itself skips no-transform (the helper's event stream), images and PDFs.
app.use(
  compression({
    filter: (req, res) =>
      res.statusCode !== 206 && !/no-store/i.test(String(res.getHeader("Cache-Control") || "")) && compression.filter(req, res),
  })
);
app.use(express.json());
// A body express.json can't parse answers as the routes do, and is never logged: Express's
// default handler would log part of the body, which may hold an alarm code (M13 contracts §1).
app.use((err, req, res, next) => {
  if (err && err.type === "entity.parse.failed") return res.status(400).json({ error: "JSON body required" });
  if (err && err.type === "entity.too.large") return res.status(413).json({ error: "Request too large" });
  return next(err);
});
app.get("/healthz", (req, res) => res.json({ ok: true }));
// 0.2.13: the headless browser that prints an invoice PDF gets its one page in here, before the login
// gate, on a single-use loopback token bound to the kind and id (lib/pdfrender.js); 0.2.23: the same gate
// serves the purchase order page (/orderprint.html?mode=po) to the PDF maker.
app.use(require("./lib/pdfrender").middleware(require("./db")));
app.use(auth.originCheck);
app.use(auth.authenticate);
app.use(auth.pageGate);
// /photos serves top-level image files only (M4, docs/plans/m4-contracts.md section 8).
// UPLOADS_DIR also holds the private files/ folder, which must never be reachable here:
// anything that isn't a plain image name (subfolders, dotfiles, directories) is 404.
const PHOTO_PATH = /^\/[A-Za-z0-9][A-Za-z0-9._-]*\.(jpe?g|png|webp|gif)$/i;
app.use(
  "/photos",
  auth.requireLogin,
  // 0.2.62: the workshop tablets' login sees no photos.
  (req, res, next) => (auth.clockOnly(req.user) ? res.status(403).type("text/plain").send("Forbidden") : next()),
  (req, res, next) => (remote.photosAllowed(req) ? next() : res.status(403).type("text/plain").send("Forbidden")),
  (req, res, next) => (PHOTO_PATH.test(req.path) ? next() : res.status(404).type("text/plain").send("Not found")),
  express.static(UPLOADS_DIR, {
    cacheControl: false,
    index: false,
    redirect: false,
    dotfiles: "ignore",
    setHeaders: (res) => res.setHeader("Cache-Control", "private, max-age=2592000, immutable"),
  })
);
// 0.2.0 (Todd, 2026-10-24): the Projects dashboard now sits under the Projects notes wall.
// 0.2.32 (Todd, 2026-12-04): Projects message board hidden; both now go to /projects.html.
app.get("/design.html", (req, res) => res.redirect(302, "/projects.html"));
// 0.2.24: Intake moved to the foot of the Projects page. Old alerts and links keep working:
// /intake.html?item=N lands on that card (the page gate above has already refused anyone without design.view).
app.get("/intake.html", (req, res) => {
  const item = /^\d{1,9}$/.test(String(req.query.item || "")) ? "?item=" + req.query.item : "";
  res.redirect(302, "/projects.html" + item + "#intake");
});
// 0.2.59 (docs/plans/invoice-one-source-plan.md): an invoice opens on Accounts > Invoices, and Bank feeds is part
// of Overdue Invoices (/accounts.html). Old alerts and links keep working.
app.get("/accounts.html", (req, res, next) => {
  const id = /^\d{1,9}$/.test(String(req.query.invoice || "")) ? req.query.invoice : null;
  if (id) return res.redirect(302, "/invoices.html?invoice=" + id);
  const f = /^[a-z]{1,12}$/.test(String(req.query.filter || "")) ? req.query.filter : null;
  if (f) return res.redirect(302, "/invoices.html?view=all&filter=" + f);
  next();
});
app.get("/bankfeeds.html", (req, res) => {
  const id = /^\d{1,9}$/.test(String(req.query.invoice || "")) ? "?match=" + req.query.invoice : "";
  res.redirect(302, "/accounts.html" + id);
});
// 0.2.61: pages that became a part of another one (lib/pages.js FORWARDS).
app.use((req, res, next) => {
  const to = req.method === "GET" && require("./lib/pages").forwardFor(req.path, req.query);
  return to ? res.redirect(302, to) : next();
});
// 0.2.61: /search.html is photo search, which customers see in the showroom. Photo admin holders get the Photos page
// (public/admin.html) at the same address, so nobody else is ever sent any part of it. Away on a phone they get
// photo search with Add photos (lib/remote.js dressPage).
app.use((req, res, next) => {
  if (req.path === "/search.html" && req.user && req.user.perms.has("photos.admin") && !(req.ccRemote && !remote.isFull(req.user))) req.url = "/admin.html";
  next();
});
app.use(require("./lib/statics"));

// Each router module is a defineRoutes() router and carries its own prefix.
// Order matters within /api: photos first, then schedule (as in the old
// single-file server).
const routers = [
  require("./routes/photos"),
  require("./routes/photoapproval"),
  require("./routes/schedule"),
  require("./routes/auth"),
  require("./routes/users"),
  require("./routes/jobs"),
  require("./routes/jobnotes"), // jobs-tradify-contracts 4.1
  require("./routes/audit"),
  require("./routes/dashboard"),
  require("./routes/meta"),
  require("./routes/invoices"),
  // 0.2.13: the Resend key and From address for invoice emails.
  require("./routes/invoiceemail"),
  // 0.2.19: overdue invoice reminders (settings, queue, run).
  require("./routes/invoicereminders"),
  require("./routes/notifications"),
  require("./routes/settings"),
  require("./routes/orders"),
  // 0.2.23: saved supplier orders (purchase orders) and their frozen PDF (docs/plans/purchase-orders-plan.md).
  require("./routes/supplierorders"),
  require("./routes/inspections"),
  require("./routes/people"),
  require("./routes/files"),
  require("./routes/tasks"),
  require("./routes/comments"),
  require("./routes/messages"),
  require("./routes/reports"),
  require("./routes/availability"),
  require("./routes/leaverequests"),
  require("./routes/joinr"),
  require("./routes/pipeline"),
  require("./routes/backup"),
  require("./routes/planner"),
  require("./routes/payruns"),
  require("./routes/bas"),
  require("./routes/suppliers"),
  // M11 (docs/plans/m11-contracts.md sections 6-8).
  require("./routes/drawers"),
  require("./routes/stock"),
  // 0.2.27: monthly stock order lines on the Orders page (docs/plans/stock-orders-contracts.md).
  require("./routes/stocklines"),
  require("./routes/boards"),
  require("./routes/edges"), // 0.2.32: Edge stocktake, a copy of boards.
  require("./routes/paint"),
  // M12 (docs/plans/m12-contracts.md section 5).
  require("./routes/stone"),
  // M13 (docs/plans/m13-contracts.md section 7).
  require("./routes/bonuses"),
  require("./routes/alarms"),
  require("./routes/loans"),
  // 0.2.12: the AMEX company card ledger (Loans access).
  require("./routes/amex"),
  // 0.2.49: Bank feeds, typed bank payments matched to invoices (docs/plans/invoice-lanes-contracts.md).
  require("./routes/bankpayments"),
  // Department notes (docs/plans/notes-contracts.md).
  require("./routes/notes"),
  // The job's Materials list (docs/plans/materials-contracts.md).
  require("./routes/materials"),
  // 0.2.43: Admin > Catalogue filter, owner only (docs/plans/orders-materials-plan.md).
  require("./routes/catalogue"),
  // The job's "From Joinr quote" (task J4; money only for jobs.value).
  require("./routes/joinr-quote"),
  // Recurring tasks, Admin > Tasks (0.2.0, docs/plans/m20-recurring-tasks.md).
  require("./routes/recurring"),
  // Benchtop designer (0.2.0, docs/plans/m21-benchtop-designer.md).
  require("./routes/benchtop"),
  // Project jobs (0.2.1, docs/plans/m22-project-jobs.md).
  require("./routes/projectjobs"),
  // Projects steps and hand-offs (0.2.2, docs/plans/m23-contracts.md).
  require("./routes/projectsteps"),
  // Board placement and money triggers (0.2.3, docs/plans/m24-contracts.md).
  require("./routes/handoffs"),
  // Department helpers, Claude (0.2.38, docs/plans/agents-contracts.md).
  require("./routes/agents"),
  // Workshop end-of-shift report and job issues (0.2.4, docs/plans/m25-contracts.md).
  require("./routes/shift"),
  // Morning check, Confirm complete and Waiting on you (0.2.5, docs/plans/m26-contracts.md).
  require("./routes/morning"),
  // Workshop manager: maintenance, board and edge stock, reservations (0.2.6, docs/plans/m27-contracts.md).
  require("./routes/maintenance"),
  require("./routes/reservations"),
  // 0.2.7 (docs/plans/m28-contracts.md): vehicles, individual invoices, follow-up.
  require("./routes/vehicles"),
  require("./routes/payables"),
  require("./routes/followup"),
  // 0.2.28 (docs/plans/employees-contracts.md): the Employees page.
  require("./routes/employees"),
  // 0.2.48 (docs/plans/documents-plan.md): Admin > Documents.
  require("./routes/documents"),
  // 0.2.62 (docs/plans/clock-plan.md): the workshop clock.
  require("./routes/clock"),
  // Away from the workshop (docs/plans/phone-access-plan.md).
  require("./routes/remote"),
];
for (const router of routers) app.use(router.ccPrefix, router);

// Refuse to start if any /api route was registered without an access rule.
try {
  assertAllRoutesGuarded(app);
  remote.assertRoutes(listRoutes());
} catch (e) {
  console.error(e.message);
  process.exit(1);
}

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Crosscuts web listening on port ${PORT}`);
  // The Friday invoice round-up timer (ROUNDUP_DISABLED=1 turns it off).
  require("./lib/roundup").start(require("./db"));
  // The weekday 7:00 Sydney task reminder (REMINDER_DISABLED=1 turns it off).
  require("./lib/tasks").startReminder(require("./db"));
  // The weekday end-of-shift reminder (SHIFT_REMINDER_DISABLED=1 turns it off).
  require("./lib/shift").start(require("./db"));
  // Recurring tasks: make the due occurrences at boot and hourly (RECURRING_DISABLED=1 turns it off).
  try {
    require("./lib/recurring").start(require("./db"));
  } catch (e) {
    console.error(`[recurring] failed to start (${safeCode(e)})`);
  }
  // 0.2.7: the 7:00 weekday accounts sweep (ACCOUNTS_SWEEP_DISABLED=1 turns it off).
  try {
    require("./lib/accountsweep").start(require("./db"));
  } catch (e) {
    console.error(`[accounts] sweep failed to start (${safeCode(e)})`);
  }
  // 0.2.11: the 2pm pay-run review ping on a fortnight's last Friday (PAYRUN_PING_DISABLED=1 turns it off).
  try {
    require("./lib/payrunping").start(require("./db"));
  } catch (e) {
    console.error(`[payrun] review ping failed to start (${safeCode(e)})`);
  }
  // 0.2.13: the delivery check for invoice emails, every 3 minutes (INVOICE_EMAIL_SWEEP_DISABLED=1 turns it off).
  try {
    require("./lib/invoiceemail").start(require("./db"));
  } catch (e) {
    console.error(`[invoice-email] delivery check failed to start (${safeCode(e)})`);
  }
  // 0.2.19: overdue invoice reminders, checked every minute (INVOICE_REMINDERS_SWEEP_DISABLED=1 turns it off).
  try {
    require("./lib/invoicereminders").start(require("./db"));
  } catch (e) {
    console.error(`[invoice-reminders] failed to start (${safeCode(e)})`);
  }
  // The "needs a project owner" sweep, at boot and every 5 minutes (OWNER_SWEEP_DISABLED=1 turns it off).
  require("./lib/projectsteps").start(require("./db"));
  // The Joinr intake pull, every 5 minutes once a key is set (JOINR_SYNC_DISABLED=1 turns it off).
  require("./lib/joinr-sync").start(require("./db"));
  // Joinr's open-quotes list (sent and won quotes for the Pipeline), same schedule (J3, 0.1.20).
  require("./lib/joinr-open-quotes").start(require("./db"));
  // Backups: the nightly snapshot and the Saturday copy to the NAS (BACKUP_DISABLED=1 turns it
  // all off). Wrapped so nothing it does at start can ever stop the board: only a safe error code
  // is logged (docs/plans/backup-contracts.md section 11.3).
  try {
    Promise.resolve(require("./lib/backup").start(require("./db"))).catch((e) =>
      console.error(`[backup] start failed (${safeCode(e)})`)
    );
  } catch (e) {
    console.error(`[backup] start failed (${safeCode(e)})`);
  }
  // 0.2.38: the department helpers' 90-day conversation sweep (AGENT_SWEEP_DISABLED=1 turns it off).
  try {
    require("./lib/agents/sweep").start(require("./db"));
  } catch (e) {
    console.error(`[agents] sweep failed to start (${safeCode(e)})`);
  }
  // 0.2.41: the Monday Ordering digest (AGENT_DIGEST_DISABLED=1 turns it off; docs/plans/agents-digest-plan.md).
  try {
    require("./lib/agents/digest").start(require("./db"));
  } catch (e) {
    console.error(`[agents] digest failed to start (${safeCode(e)})`);
  }
  // 0.2.57: tags waiting photos with the local LLM, once its address is set (PHOTO_TAGGER_DISABLED=1 turns it off).
  try {
    require("./lib/phototagger").start(require("./db"));
  } catch (e) {
    console.error(`[photo-tags] failed to start (${safeCode(e)})`);
  }
  // 0.2.62: the 9:00 weekday "Not clocked out" alert (CLOCK_MISSED_DISABLED=1 turns it off; ships Off).
  try {
    require("./lib/clock").start(require("./db"));
  } catch (e) {
    console.error(`[clock] alert failed to start (${safeCode(e)})`);
  }
  // The planner reminder sweep, every 60 s (PLANNER_REMINDER_DISABLED=1 turns it off). Wrapped so a
  // fault at start can never stop the board (docs/plans/m7-contracts.md section 10).
  try {
    require("./lib/planner/reminders").startReminders(require("./db"));
  } catch (e) {
    console.error(`[planner] reminder sweep failed to start: ${e && e.message ? e.message : safeCode(e)}`);
  }
});

// An error's system code or class name when it has that shape, else "unknown": never a message.
function safeCode(e) {
  if (e && typeof e.code === "string" && /^[A-Z][A-Z0-9_]{0,39}$/.test(e.code)) return e.code;
  if (e && typeof e.name === "string" && /^[A-Z][A-Za-z]{0,38}Error$/.test(e.name)) return e.name;
  return "unknown";
}
