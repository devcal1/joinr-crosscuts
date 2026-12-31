// What the shared menu bar asks for on every page: the counts, where the unread alerts point, the photos waiting
// and the department helper. One place for the API routes that answer them later (the polls) and for the page
// itself, which is sent with the first answers inside it (lib/statics.js).
const db = require("../db");
const remote = require("./remote");
const tasks = require("./tasks");
const teamTasks = require("./team-tasks");
const messages = require("./messages");
const { can } = require("./httperror");
const { sydneyToday } = require("./time");

// GET /api/auth/me
function me(req) {
  return { user: require("./auth").publicUser(req.user), session: { remember: req.session.remember }, remote: remote.forClient(req) };
}

function unreadCount(userId) {
  return db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL").get(userId).n;
}

// GET /api/notifications/unread-count: the menu bar counts (one poll for all three buttons).
function menuCounts(req) {
  const t = can(req, "tasks.use") ? tasks.countsFor(db, req.user.id, sydneyToday(), { teams: teamTasks.teamsOf(req.user) }) : { open: 0, overdue: 0 };
  return { unread: unreadCount(req.user.id), tasks: t.open, tasksOverdue: t.overdue, messages: messages.unreadTotal(db, req.user) };
}

// GET /api/notifications/unread-places
function unreadPlaces(req) {
  return {
    rows: db
      .prepare(
        `SELECT id, kind, link FROM notifications
          WHERE user_id = ? AND read_at IS NULL AND link IS NOT NULL
          ORDER BY id DESC LIMIT 500`
      )
      .all(req.user.id),
  };
}

// GET /api/photo-approval/count
function photoCounts() {
  return db.prepare("SELECT COUNT(CASE review WHEN 'pending' THEN 1 END) AS pending, COUNT(CASE review WHEN 'off_search' THEN 1 END) AS offSearch FROM photos").get();
}

// GET /api/agents/status
function helperStatus(req) {
  const loop = require("./agents/loop");
  const a = loop.availability(db, req, "ordering");
  return {
    available: a.available,
    reason: a.reason || null,
    message: a.available ? null : loop.MESSAGES[a.reason] || null,
    departments: a.available ? ["ordering"] : [],
    owner: can(req, "agent.owner"),
  };
}

// The answers sent inside a page, by the address the shell would have asked. Only what this person's own
// request would have been given; anything that fails is left out, and the shell asks for it as before.
function forPage(req) {
  const out = {};
  if (!req.user || !req.session || req.session.locked) return out;
  const add = (url, fn) => {
    try {
      out[url] = fn(req);
    } catch (e) {
      console.error(`[page] ${url} left out:`, e && e.message);
    }
  };
  add("/api/auth/me", me);
  // Before a forced password change, and away on a role's short list of pages, the bar has no counts.
  if (req.user.mustChangePassword || (req.ccRemote && !remote.isFull(req.user))) return out;
  add("/api/notifications/unread-count", menuCounts);
  add("/api/notifications/unread-places", unreadPlaces);
  if (can(req, "photos.admin")) add("/api/photo-approval/count", photoCounts);
  if (can(req, "agent.ordering")) add("/api/agents/status", helperStatus);
  return out;
}

module.exports = { me, unreadCount, menuCounts, unreadPlaces, photoCounts, helperStatus, forPage };
