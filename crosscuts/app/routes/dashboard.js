// Dashboard summary endpoints. Mounted by server.js at /api/dashboard.
const db = require("../db");
const { defineRoutes } = require("../lib/routes");
const { sydneyMonday, sydneyToday } = require("../lib/time");
const { sendError } = require("../lib/httperror");
const done = require("../lib/dashboarddone");

const r = defineRoutes("/api/dashboard");

// One-line board summary for the home page: how many rows are on each panel
// of the current Sydney week, plus how many jobs are waiting in the backlog.
r.get("/week", "board.view", (req, res) => {
  const weekStart = sydneyMonday();
  const counts = db
    .prepare("SELECT panel, COUNT(*) AS n FROM week_rows WHERE week_start = ? GROUP BY panel")
    .all(weekStart);
  const byPanel = Object.fromEntries(counts.map((c) => [c.panel, c.n]));
  const backlog = db.prepare("SELECT COUNT(*) AS n FROM backlog").get().n;
  res.json({
    weekStart,
    manufacturing: byPanel.manufacturing || 0,
    installing: byPanel.installing || 0,
    backlog,
  });
});

// 0.2.35 (docs/plans/dashboard-plan.md section 1): the routine rail. Any login; lib/routines.js
// returns only the slots the user's keys allow (none at all is an empty list).
r.get("/routines", "login", (req, res) => {
  try {
    res.json(require("../lib/routines").forUser(db, req.user));
  } catch (e) {
    // The page takes today's date and the linked worker from here, so a routine that can't be worked
    // out must not take the three days down with it.
    console.error("[dashboard] routines", e);
    const u = db.prepare("SELECT worker_id FROM users WHERE id = ?").get(req.user.id);
    res.json({ date: sydneyToday(), workerId: u && u.worker_id != null ? Number(u.worker_id) : null, routines: [], more: 0 });
  }
});

// 0.2.46 (docs/plans/dashboard-actions-plan.md): the lines this person pressed today, each kept with
// its Undo. Any login, own rows only; the actions themselves go through their own routes.
function handle(fn) {
  return (req, res) => {
    try {
      fn(req, res);
    } catch (e) {
      sendError(res, e, "[dashboard]");
    }
  };
}
r.get("/done", "login", handle((req, res) => {
  res.json({ rows: done.list(db, req.user.id) });
}));
r.put("/done", "login", handle((req, res) => {
  res.json(done.put(db, req.user.id, req.body));
}));
r.delete("/done", "login", handle((req, res) => {
  done.remove(db, req.user.id, req.query.key);
  res.status(204).end();
}));

module.exports = r.router;
