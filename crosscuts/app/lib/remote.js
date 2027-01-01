// Crosscuts away from the workshop (docs/plans/phone-access-plan.md): requests that come in through the
// Cloudflare Tunnel. Three jobs:
//  1. gate(): first in server.js. A request is a tunnel request when it asks for the public host name or
//     carries any header Cloudflare adds. It is refused unless its Cloudflare Access token checks out
//     (signature, issuer, audience, expiry), and always while the settings are empty. Fails closed: a missing
//     or bad token is never treated as the workshop network.
//  2. The real address: req.ip becomes CF-Connecting-IP, only once the token is good, so sign-in lockouts and
//     the audit log see each phone's own address.
//  3. What each role gets (plan section 1a): its pages, its API routes and its permissions. A page or route
//     needs both the person's normal permission and a place on one of their roles' lists. The owner keeps
//     everything, and Accounts everything its role allows.
// Nothing here changes a request from the workshop network or Tailscale (req.ccRemote is null).
const crypto = require("crypto");
const net = require("net");
const { PRESETS } = require("./permissions");
const { HttpError, bad } = require("./httperror");

let _db = null;
function db() {
  if (!_db) _db = require("../db");
  return _db;
}
const settings = () => require("./settings");

const NOT_AWAY = "Not available away from the workshop";

// ---------------------------------------------------------------- settings
// None is a secret: the public host name, the Cloudflare team's sign-in domain and the Access application's
// audience tag. All three, or none (off).
const KEYS = { hostname: "remote.hostname", teamDomain: "remote.team_domain", aud: "remote.aud" };

function config() {
  const s = settings();
  const c = {};
  for (const [k, key] of Object.entries(KEYS)) c[k] = s.get(db(), key) || null;
  c.on = !!(c.hostname && c.teamDomain && c.aud);
  return c;
}

const HOST_RE = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

function cleanConfig(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw bad("JSON body required");
  const text = (k, label) => {
    const v = body[k] == null ? "" : body[k];
    if (typeof v !== "string") throw bad(`${label} must be text`);
    return v.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/+$/, "");
  };
  const c = { hostname: text("hostname", "Web address"), teamDomain: text("teamDomain", "Team domain"), aud: text("aud", "Audience tag") };
  if (!c.hostname && !c.teamDomain && !c.aud) return { hostname: null, teamDomain: null, aud: null };
  if (!c.hostname || !c.teamDomain || !c.aud) throw bad("Fill in all three, or leave all three empty to switch it off");
  if (!HOST_RE.test(c.hostname) || /\.(local|internal|localhost|test)$/.test(c.hostname)) {
    throw bad("Web address must be a public name, such as crosscuts.example.com.au");
  }
  if (/^[a-z0-9-]+$/.test(c.teamDomain)) c.teamDomain += ".cloudflareaccess.com";
  if (!/^[a-z0-9][a-z0-9-]{0,62}\.cloudflareaccess\.com$/.test(c.teamDomain)) throw bad("Team domain must end in .cloudflareaccess.com");
  if (!/^[0-9a-f]{64}$/.test(c.aud)) throw bad("Audience tag must be the 64 letters and numbers Cloudflare shows");
  return c;
}

function save(req, body) {
  if (!req.user || !req.user.isOwner) throw new HttpError(403, "Only the owner can change access away from the workshop");
  const c = cleanConfig(body);
  db().transaction(() => {
    for (const [k, key] of Object.entries(KEYS)) settings().set(db(), key, c[k], req);
  })();
  keys = { url: null, at: 0, tried: 0, byKid: new Map(), pending: null };
  return config();
}

// ---------------------------------------------------------------- Cloudflare's signing keys
const KEYS_FRESH_MS = 60 * 60 * 1000; // fetched again after an hour
const KEYS_MAX_MS = 24 * 60 * 60 * 1000; // and never used when a day old
const RETRY_MS = 30 * 1000; // an unknown key id, or a failed fetch, asks again at most this often

let keys = { url: null, at: 0, tried: 0, byKid: new Map(), pending: null };

// CF_ACCESS_CERTS_URL is for the tests' stand-in only (ci/fake-access.js); nothing in the image sets it.
function certsUrl(cfg) {
  return process.env.CF_ACCESS_CERTS_URL || `https://${cfg.teamDomain}/cdn-cgi/access/certs`;
}

async function fetchKeys(url) {
  const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(8000), headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`keys answered ${res.status}`);
  const body = await res.json();
  const byKid = new Map();
  for (const jwk of Array.isArray(body && body.keys) ? body.keys : []) {
    if (!jwk || jwk.kty !== "RSA" || typeof jwk.kid !== "string") continue;
    byKid.set(jwk.kid, crypto.createPublicKey({ key: jwk, format: "jwk" }));
  }
  if (!byKid.size) throw new Error("no signing keys");
  return byKid;
}

async function keyFor(cfg, kid) {
  const url = certsUrl(cfg);
  if (keys.url !== url) keys = { url, at: 0, tried: 0, byKid: new Map(), pending: null };
  const store = keys;
  const now = Date.now();
  const stale = now - store.at > KEYS_FRESH_MS || !store.byKid.has(kid);
  if (stale && (store.pending || now - store.tried > RETRY_MS)) {
    if (!store.pending) {
      store.tried = now;
      store.pending = fetchKeys(url)
        .then((byKid) => { store.byKid = byKid; store.at = Date.now(); })
        .catch((e) => console.error(`[remote] could not read Cloudflare's signing keys: ${e && e.message}`))
        .finally(() => { store.pending = null; });
    }
    await store.pending;
  }
  if (Date.now() - store.at > KEYS_MAX_MS) return null;
  return store.byKid.get(kid) || null;
}

// For the Settings page: do Cloudflare's keys answer?
async function checkKeys(cfg) {
  if (!cfg.on) return null;
  try {
    await fetchKeys(certsUrl(cfg));
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- the Access token
const SKEW_SEC = 60;
const part = (s) => JSON.parse(Buffer.from(s, "base64url").toString("utf8"));

// The token's claims, or null for anything wrong with it.
async function verify(token, cfg) {
  try {
    if (typeof token !== "string" || token.length > 8192) return null;
    const m = /^([\w-]+)\.([\w-]+)\.([\w-]+)$/.exec(token);
    if (!m) return null;
    const head = part(m[1]);
    if (!head || head.alg !== "RS256" || typeof head.kid !== "string") return null;
    const key = await keyFor(cfg, head.kid);
    if (!key) return null;
    if (!crypto.verify("RSA-SHA256", Buffer.from(`${m[1]}.${m[2]}`), key, Buffer.from(m[3], "base64url"))) return null;
    const c = part(m[2]);
    const now = Date.now() / 1000;
    if (!c || c.iss !== `https://${cfg.teamDomain}`) return null;
    if (![].concat(c.aud).includes(cfg.aud)) return null;
    if (typeof c.exp !== "number" || c.exp + SKEW_SEC < now) return null;
    if (c.nbf !== undefined && !(typeof c.nbf === "number" && c.nbf - SKEW_SEC <= now)) return null;
    // A person who proved an email address; a Cloudflare service token has none.
    if (typeof c.email !== "string" || !c.email) return null;
    return c;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- the gate
const bareHost = (h) => String(h || "").split(",")[0].trim().toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");

function isTunnel(req, cfg) {
  for (const h of Object.keys(req.headers)) if (h.startsWith("cf-") || h === "cdn-loop") return true;
  if (!cfg.hostname) return false;
  return [req.headers.host, req.headers["x-forwarded-host"]].some((h) => bareHost(h) === cfg.hostname);
}

function refuse(req, res) {
  res.set("Cache-Control", "no-store").status(403);
  if (/^\/api(\/|$)/i.test(req.path)) return res.json({ error: "Forbidden" });
  res.type("text/plain").send("Forbidden");
}

async function gate(req, res, next) {
  req.ccRemote = null;
  let ok = false;
  try {
    const cfg = config();
    if (!isTunnel(req, cfg)) ok = true;
    else if (cfg.on) {
      const claims = await verify(req.headers["cf-access-jwt-assertion"], cfg);
      const ip = String(req.headers["cf-connecting-ip"] || "").trim();
      if (claims && net.isIP(ip)) {
        req.ccRemote = { email: claims.email };
        // An own property over Express's getter, so every reader of req.ip gets the same address.
        Object.defineProperty(req, "ip", { value: ip, configurable: true, enumerable: true });
        ok = true;
      }
    }
  } catch (e) {
    console.error(`[remote] gate failed: ${e && e.message}`);
    ok = false;
  }
  if (ok) return next();
  refuse(req, res);
}

// ---------------------------------------------------------------- what each role gets
// A tab: its page, the permissions it needs away, and the API routes its page calls, as "METHOD path" exactly
// as defineRoutes registered them (checked at boot by assertRoutes). A permission outside these lists is not
// held at all away from the workshop, whatever the person has on it.
const TABS = {
  planner: {
    label: "Planner",
    page: "/planner.html",
    api: ["GET /api/planner/layers", "GET /api/planner/events", "GET /api/planner/events/:id", "POST /api/planner/events",
      "PATCH /api/planner/events/:id", "DELETE /api/planner/events/:id"],
  },
  jobs: {
    label: "Jobs",
    page: "/jobview.html",
    api: ["GET /api/job-records/", "GET /api/job-records/:id", "GET /api/job-records/:id/notes", "POST /api/job-records/:id/notes",
      "POST /api/job-records/:id/notes/:noteId/files", "GET /api/job-records/:id/joinr-quote", "GET /api/job-records/:id/joinr-quote/pdf-status",
      "GET /api/job-records/:id/joinr-quote/pdf", "GET /api/photos", "GET /api/files/:id"],
  },
  board: {
    label: "Board",
    page: "/schedule.html",
    api: ["GET /api/schedule", "GET /api/workers", "GET /api/jobs",
      // Adding jobs and staff on the phone board (Todd, 2027-01-01): board.edit, which only Scheduling keeps away.
      "GET /api/job-records/search", "POST /api/rows", "DELETE /api/rows/:id", "POST /api/rows/:id/assignments", "DELETE /api/assignments/:id"],
  },
  photos: {
    label: "Photos",
    page: "/search.html",
    api: ["GET /api/photos", "GET /api/photos/tags", "POST /api/photos", "PATCH /api/photos/:id", "DELETE /api/photos/:id",
      "POST /api/suggest-tags", "GET /api/photo-approval/count"],
  },
  shift: {
    label: "End of shift",
    page: "/shift.html",
    api: ["GET /api/shift/today", "GET /api/shift/jobs", "POST /api/shift/report", "POST /api/shift/jobs/:id/photos",
      "GET /api/job-records/:id/issues", "POST /api/job-records/:id/issues", "GET /api/reservations", "POST /api/workshop/cut"],
  },
};

// Tabs in the order they show; the first is the person's home. Planner stays editable. On the board,
// Scheduling adds jobs and staff away and everyone else only looks (board exception 12). stock.count is for the workshop manager's Jobs cut 100% list.
const ROLE_LISTS = {
  design_pm: { tabs: ["planner", "jobs", "board", "photos"], perms: ["planner.view", "planner.edit", "jobs.view", "jobs.value", "board.view", "photos.search", "photos.admin"] },
  scheduling: { tabs: ["board", "planner", "photos", "shift"], perms: ["board.view", "board.edit", "planner.view", "planner.edit", "photos.search", "shift.report"] },
  workshop_manager: { tabs: ["board", "planner", "photos", "shift"], perms: ["board.view", "planner.view", "planner.edit", "photos.search", "shift.report", "stock.count"] },
  workshop: { tabs: ["board", "shift", "photos"], perms: ["board.view", "shift.report", "photos.search"] },
};

// Plan leave, in the menu under a person's name: for everyone with at least one tab.
const OWN = { page: "/planleave.html", api: ["GET /api/leave-requests/mine", "POST /api/leave-requests/", "DELETE /api/leave-requests/:id"] };

// Any signed-in person, and (the first four) anyone at the login page.
const AUTH_PUBLIC = ["GET /api/auth/status", "POST /api/auth/login", "POST /api/auth/logout", "POST /api/auth/unlock"];
const AUTH_API = [...AUTH_PUBLIC, "GET /api/auth/me", "PUT /api/auth/me/theme", "POST /api/auth/lock", "POST /api/auth/pin", "POST /api/auth/password"];
const AUTH_SET = new Set(AUTH_API);

// The owner and Accounts keep the whole app, within their permissions.
const isFull = (user) => !!user && (!!user.isOwner || user.roles.includes("accounts"));

// Narrows a loaded user's permissions for a tunnel request, so every check in the app agrees.
function narrow(user) {
  if (user.isOwner) return user;
  const allowed = new Set(user.roles.includes("accounts") ? PRESETS.accounts : []);
  for (const role of user.roles) for (const k of (ROLE_LISTS[role] || { perms: [] }).perms) allowed.add(k);
  user.perms = new Set([...user.perms].filter((k) => allowed.has(k)));
  return user;
}

// The person's tabs away: on one of their roles' lists, with the page's normal permission still held.
function tabIds(user) {
  const out = [];
  for (const role of Object.keys(ROLE_LISTS)) {
    if (!user.roles.includes(role)) continue;
    for (const id of ROLE_LISTS[role].tabs) if (!out.includes(id)) out.push(id);
  }
  const { pageAccess } = require("./pages");
  return out.filter((id) => [].concat(pageAccess(TABS[id].page)).some((k) => user.perms.has(k)));
}
const tabsOf = (user) => tabIds(user).map((id) => ({ label: TABS[id].label, href: TABS[id].page }));

// Whether a registered route may answer this request at all; its own permission check still follows.
function routeAllowed(req, route) {
  if (!req.ccRemote) return true;
  const name = route ? `${route.method} ${route.path}` : "";
  if (AUTH_SET.has(name)) return true;
  if (!req.user) return false;
  if (isFull(req.user)) return true;
  const ids = tabIds(req.user);
  return ids.some((id) => TABS[id].api.includes(name)) || (ids.length > 0 && OWN.api.includes(name));
}

// The app being opened on a phone, rather than Dashboard being tapped in the menu: the browser says the home
// page was asked for from outside Crosscuts (the icon, a typed address, Cloudflare's sign-in) or straight
// after the login page.
function opening(req) {
  if (!/Mobile/.test(req.get("user-agent") || "")) return false;
  const from = req.get("referer") || "";
  if (/^https?:\/\/[^/]+\/login\.html(\?|$)/.test(from)) return true;
  const site = req.get("sec-fetch-site");
  return site ? site !== "same-origin" : !from;
}

// What a page request gets: null (carry on to the normal check), {to} (go there) or {away: true}.
function pageRule(req, page) {
  if (!req.ccRemote) return null;
  if (!req.user) return null;
  const home = page === "/" || page === "/index.html";
  if (isFull(req.user)) {
    // The owner and Accounts keep the dashboard, but the phone app opens on the Planner (Todd, 2027-01-01).
    return home && req.user.perms.has("planner.view") && opening(req) ? { to: TABS.planner.page } : null;
  }
  const tabs = tabsOf(req.user);
  if (home) return tabs.length ? { to: tabs[0].href } : { away: true };
  if (tabs.some((t) => t.href === page) || (page === OWN.page && tabs.length)) return null;
  // Links to the full job pages open the short job view.
  if ((page === "/job.html" || page === "/jobs.html") && tabs.some((t) => t.href === TABS.jobs.page)) {
    const id = page === "/job.html" && /^[1-9]\d{0,8}$/.test(String(req.query.id || "")) ? "?id=" + req.query.id : "";
    return { to: TABS.jobs.page + id };
  }
  return { away: true };
}

// Library, job and shift photos (/photos/...): for people whose tabs show photos.
function photosAllowed(req) {
  if (!req.ccRemote || isFull(req.user)) return true;
  return tabIds(req.user).some((id) => id === "photos" || id === "jobs" || id === "shift");
}

// GET /api/auth/me: null on the workshop network; away, {full, tabs}. The shell draws the bar from it.
function forClient(req) {
  if (!req.ccRemote) return null;
  const full = isFull(req.user);
  return { full, tabs: full ? [] : tabsOf(req.user) };
}

// "Not available away from the workshop", with the person's own pages. The shell adds the bar.
function awayPage(req) {
  const user = req.user;
  const tabs = user && !isFull(user) ? tabsOf(user) : [];
  return require("./statics").finish(req, dressPage({ ccRemote: true, path: "" }, '<!doctype html><html lang="en"><head><script src="/shell/theme.js"></script><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1"><title>Not available - Crosscuts</title>' +
    '<link rel="icon" href="/logo.png"><link rel="stylesheet" href="/tokens.css"><link rel="stylesheet" href="/away.css"></head><body>' +
    (user ? '<div id="cc-shell"></div>' : "") +
    '<main class="aw"><div class="hs-callout hs-callout-orange"><h1>Not available away from the workshop</h1><p>This page only opens on the workshop network.' +
    (tabs.length ? " You can use these from here:" : "") + "</p></div>" +
    tabs.map((t, i) => `<a class="hs-btn${i ? "" : " hs-btn-primary"}" href="${t.href}">${t.label}</a>`).join("") +
    "<p class=\"aw-note\">Need another page while you're out? Ask Todd.</p></main>" +
    (user ? '<script src="/shell/shell.js"></script>' : "") + "</body></html>"));
}

// What a phone needs to put Crosscuts on its home screen. use-credentials: Cloudflare Access only lets the
// manifest through with the person's cookie.
const INSTALL = '<link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials">\n' +
  '<link rel="apple-touch-icon" href="/icons/icon-180.png">\n<meta name="apple-mobile-web-app-title" content="Crosscuts">\n';

// A page as it is sent (lib/statics.js): unchanged on the workshop network. Away it carries the home-screen
// links, and photo search, which has no menu bar (customers see it in the showroom), gets the bar, a heading
// and Add photos.
function dressPage(req, html) {
  if (!req.ccRemote) return html;
  let out = html.replace("</head>", INSTALL + "</head>");
  if (req.path === "/search.html" && req.user && !isFull(req.user)) {
    out = out.replace("</head>", '<link rel="stylesheet" href="/photosaway.css">\n</head>')
      .replace("<body>", '<body>\n  <div id="cc-shell"></div>')
      .replace('  <script src="search.js">', '  <script src="/photosaway.js"></script>\n  <script src="search.js">')
      .replace("</body>", '  <script src="/shell/shell.js"></script>\n</body>');
  }
  return out;
}

// Boot check: every route named above exists, so a renamed route can't quietly break a phone page.
function assertRoutes(routes) {
  const have = new Set(routes.map((r) => `${r.method} ${r.fullPath}`));
  const missing = [...AUTH_API, ...OWN.api, ...Object.values(TABS).flatMap((t) => t.api)].filter((n) => !have.has(n));
  if (missing.length) throw new Error("lib/remote.js names routes that don't exist: " + missing.join("; "));
}

module.exports = {
  NOT_AWAY, TABS, ROLE_LISTS, config, save, checkKeys, gate, narrow, tabsOf, routeAllowed, pageRule, photosAllowed, forClient, awayPage, dressPage, isFull, assertRoutes,
};
