// What a person pressed on their dashboard today (0.2.46, docs/plans/dashboard-actions-plan.md). The
// action itself goes through its own route (tasks, orders, invoices, ...) with that route's access and
// audit row; this only remembers the line so it can stay, struck through, with Undo until the day ends.
// A planner item has no done state of its own, so its row here is the tick, seen by that person only.
//
// Every function takes db first; nothing here requires ../db. Only the caller's own rows are touched.
const { bad } = require("./httperror");
const { sydneyToday } = require("./time");
const teamTasks = require("./team-tasks");

const KEY_RE = /^(?:(task|maint|order|invoice|inspection|booking):([1-9]\d{0,14})|stock:[a-z_]{1,20}:[^\u0000-\u001f]{1,250}|plan:e:[1-9]\d{0,14}:\d{4}-\d{2}-\d{2})$/;
const SECTIONS = ["over", "timed", "day", "undated", "rail"];
const TEXT = { kind: 20, title: 700, tm: 40, href: 300, date: 10, time: 5, said: 20, slot: 60 };
const MAX_ROWS = 200;

function keyOf(v) {
  if (typeof v !== "string" || !KEY_RE.test(v)) throw bad("Unknown dashboard item");
  return v;
}

// The line as it showed, whitelisted: text fields, the section it sat in and its sort order.
function itemOf(v) {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw bad("item must be an object");
  const out = {};
  for (const [k, max] of Object.entries(TEXT)) {
    if (v[k] === undefined || v[k] === null || v[k] === "") continue;
    if (typeof v[k] !== "string") throw bad(`${k} must be text`);
    out[k] = v[k].slice(0, max);
  }
  if (!out.title) throw bad("item needs a title");
  if (out.href && !/^\/(?!\/)/.test(out.href)) throw bad("href must be a page on this site");
  if (!SECTIONS.includes(v.section)) throw bad("Unknown section");
  out.section = v.section;
  out.order = Number.isInteger(v.order) ? v.order : 0;
  return out;
}

// Whether the thing is still done: someone may have put it back on its own page since.
function stillDone(db, key) {
  const m = KEY_RE.exec(key);
  const id = m && m[2] ? Number(m[2]) : null;
  const one = (sql, ...v) => !!db.prepare(sql).get(...(v.length ? v : [id]));
  switch (m && m[1]) {
    case "task":
    case "maint": {
      const table = !teamTasks.isTeamId(id) ? "tasks" : id >= teamTasks.DEPT_BASE ? "dept_tasks" : "team_tasks";
      return one(`SELECT 1 FROM ${table} WHERE id = ? AND status = 'done'`);
    }
    case "order":
      return one("SELECT 1 FROM orders WHERE id = ? AND status = 'received' AND deleted_at IS NULL");
    case "invoice":
      return one("SELECT 1 FROM invoices WHERE id = ? AND status = 'paid'");
    case "inspection":
      return one("SELECT 1 FROM inspections WHERE id = ? AND status = 'done'");
    case "booking":
      return one("SELECT 1 FROM vehicle_bookings WHERE id = ? AND done_at IS NOT NULL AND cancelled_at IS NULL");
    default: {
      const stock = /^stock:(stock_line|paint|drawer_stock):(\d+)$/.exec(key);
      const group = /^stock:stock:([^:]+):(.+)$/.exec(key); // "<period>:<supplier>"
      if (group) {
        return one(
          `SELECT 1 FROM stock_order_groups g JOIN stock_orders o ON o.id = g.stock_order_id
            WHERE o.period = ? AND g.supplier = ? AND g.received_date IS NOT NULL`,
          group[1],
          group[2]
        );
      }
      if (!stock) return true;
      const n = Number(stock[2]);
      if (stock[1] === "paint") return one("SELECT 1 FROM paint_orders WHERE id = ? AND status = 'received'", n);
      if (stock[1] === "drawer_stock") return one("SELECT 1 FROM drawer_orders WHERE id = ? AND stock_received_date IS NOT NULL", n);
      return one("SELECT 1 FROM stock_lines WHERE id = ? AND status = 'received' AND deleted_at IS NULL", n);
    }
  }
}

// Today's rows, oldest first: [{key, item}].
function list(db, userId, today = sydneyToday()) {
  return db
    .prepare("SELECT item_key, item_json FROM dashboard_done WHERE user_id = ? AND day = ? ORDER BY created_at, item_key")
    .all(userId, today)
    .filter((r) => stillDone(db, r.item_key))
    .map((r) => ({ key: r.item_key, item: JSON.parse(r.item_json) }));
}

function put(db, userId, body, today = sydneyToday()) {
  const b = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  const key = keyOf(b.key);
  const item = itemOf(b.item);
  if (!stillDone(db, key)) throw bad("That isn't done yet");
  const n = Number(db.prepare("SELECT COUNT(*) AS n FROM dashboard_done WHERE user_id = ? AND day = ?").get(userId, today).n);
  if (n >= MAX_ROWS) throw bad("Too many lines for one day");
  db.prepare(
    `INSERT INTO dashboard_done (user_id, day, item_key, item_json, created_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (user_id, day, item_key) DO UPDATE SET item_json = excluded.item_json`
  ).run(userId, today, key, JSON.stringify(item), new Date().toISOString());
  return { key, item };
}

function remove(db, userId, key, today = sydneyToday()) {
  db.prepare("DELETE FROM dashboard_done WHERE user_id = ? AND day = ? AND item_key = ?").run(userId, today, keyOf(key));
}

module.exports = { list, put, remove };
