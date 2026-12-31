#!/usr/bin/env node
"use strict";
// Opens every Crosscuts page in headless Edge, signed in as the owner, and reports for each one:
// script errors, failed requests, and how long a repeat visit takes. About a minute. From the repo root:
//
//   node tools/pagecheck/run.js                      every page; exit 1 if any page has an error
//   node tools/pagecheck/run.js --only "jobs job"    some pages (names without .html; "index" is the dashboard)
//   --latency 40    the round trip to pretend, in ms (0 = none; 40 is about Tailscale or the tunnel)
//   --user NAME     sign in as this username of the demo data (default: the owner)
//   --data DIR      demo data folder holding db/photos.db (default .dev/phone-demo)
//   --app DIR       test this folder instead of crosscuts/app
//   --json FILE     also write the figures; --compare FILE shows them beside an earlier file
//   --detail        list what each page asks for, with its start and end
//
// It works on a copy of the demo data in .dev/pagecheck with every timer and outside call switched off,
// so nothing is sent and the demo data is not changed. It ends only the processes it started.
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const crypto = require("crypto");
const { spawn } = require("child_process");

const REPO = path.resolve(__dirname, "../..");
const opt = { only: "", latency: "40", user: "", data: path.join(REPO, ".dev/phone-demo"), app: path.join(REPO, "crosscuts/app"), json: "", compare: "", detail: false };
for (let i = 2; i < process.argv.length; i++) {
  const k = process.argv[i].replace(/^--/, "");
  if (k === "detail") opt.detail = true;
  else if (k in opt && process.argv[i + 1] !== undefined) opt[k] = process.argv[++i];
  else die("unknown option " + process.argv[i]);
}
const PORT = Number(process.env.PAGECHECK_PORT) || 3377;
const CDP = Number(process.env.PAGECHECK_CDP_PORT) || 9377;
const BASE = "http://localhost:" + PORT;
const TABS = 3; // pages open at once; more would slow each other down
const QUIET_MS = 400; // a page is finished when nothing has been asked for this long
const LIMIT_MS = 12000;
// A 404 here only means "this job has none" (or, for photos, that the demo data has no picture files).
const NO_ANSWER = [/^\/photos\//, /^\/api\/joinr\/job\/\d+$/, /^\/api\/job-records\/\d+\/joinr-quote(\/pdf-status)?$/];
const RUN = path.join(REPO, ".dev/pagecheck", String(PORT));
const Database = require(path.join(REPO, "crosscuts/app/node_modules/better-sqlite3"));
const { PAGE_ACCESS, FORWARDS } = require(path.join(path.resolve(opt.app), "lib/pages.js"));

const children = [];
function die(msg) { console.error("pagecheck: " + msg); process.exit(2); }
process.on("exit", () => { for (const p of children) p.kill("SIGKILL"); });
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(130));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const getJson = (url) => fetch(url).then((r) => r.json());

function findBrowser() {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  for (const dir of [process.env["ProgramFiles(x86)"], process.env.ProgramFiles, process.env.LOCALAPPDATA])
    for (const exe of ["Microsoft/Edge/Application/msedge.exe", "Google/Chrome/Application/chrome.exe"])
      if (dir && fs.existsSync(path.join(dir, exe))) return path.join(dir, exe);
  return die("no Edge or Chrome found; set CHROMIUM_PATH");
}

// ---------------------------------------------------------------- data

async function prepare() {
  const from = path.join(path.resolve(opt.data), "db/photos.db");
  if (!fs.existsSync(from)) die(`no demo data at ${from}; give a folder with --data`);
  fs.rmSync(RUN, { recursive: true, force: true, maxRetries: 5 });
  for (const d of ["db", "uploads", "config"]) fs.mkdirSync(path.join(RUN, d), { recursive: true });
  const src = new Database(from, { readonly: true });
  await src.backup(path.join(RUN, "db/photos.db"));
  src.close();
}

// A session of its own in the copy, so no password is needed.
function signIn() {
  const db = new Database(path.join(RUN, "db/photos.db"));
  const user = opt.user ? db.prepare("SELECT id, username FROM users WHERE username = ?").get(opt.user)
    : db.prepare("SELECT id, username FROM users WHERE disabled = 0 ORDER BY is_owner DESC, id LIMIT 1").get();
  if (!user) die("no such user in the demo data");
  db.prepare("UPDATE users SET must_change_password = 0 WHERE id = ?").run(user.id);
  const token = crypto.randomBytes(32).toString("base64url"), now = Date.now();
  db.prepare("INSERT INTO sessions (id, user_id, remember, locked, last_seen_at, expires_at) VALUES (?, ?, 0, 0, ?, ?)")
    .run(crypto.createHash("sha256").update(token).digest("hex"), user.id, new Date(now).toISOString(), new Date(now + 3600000).toISOString());
  const id = (table) => { try { const r = db.prepare(`SELECT id FROM ${table} ORDER BY id DESC LIMIT 1`).get(); return r && r.id; } catch { return null; } };
  const ids = { job: id("jobs"), invoice: id("invoices"), payrun: id("pay_runs"), employee: id("employees"), bonus: id("bonus_workers") };
  ids.orders = db.prepare("SELECT job_id, revision FROM project_order_lists ORDER BY id DESC LIMIT 1").get();
  db.close();
  return { user, token, ids };
}

// Pages that need to be told what to show. Print pages without one show a message, which is a fair test too;
// the printed order list is left out when the demo data has none.
function pageList(ids) {
  const query = {
    "/job.html": ids.job && "?id=" + ids.job, "/jobview.html": ids.job && "?id=" + ids.job,
    "/invoice.html": ids.invoice && "?id=" + ids.invoice, "/payrun.html": ids.payrun && "?id=" + ids.payrun,
    "/payprint.html": ids.payrun && "?id=" + ids.payrun, "/notes.html": "?dept=accounts", "/projectorder.html": ids.orders && `?id=${ids.orders.job_id}&rev=${ids.orders.revision}`,
  };
  const only = opt.only.split(/[\s,]+/).filter(Boolean);
  return Object.keys(PAGE_ACCESS)
    .filter((p) => p !== "/index.html" && p !== "/setup.html" && p !== "/login.html" && !(p in FORWARDS) && !/^\/(design|intake|bankfeeds)\.html$/.test(p) && (p !== "/projectorder.html" || ids.orders))
    .map((p) => ({ name: p === "/" ? "index" : p.slice(1, -5), url: p + (query[p] || "") }))
    .filter((p) => !only.length || only.includes(p.name));
}

// ------------------------------------------------------------- browser

class Tab {
  static async open() {
    const t = await fetch(`http://127.0.0.1:${CDP}/json/new?about:blank`, { method: "PUT" }).then((r) => r.json());
    const tab = new Tab();
    tab.ws = new WebSocket(t.webSocketDebuggerUrl);
    tab.next = 1; tab.waiting = new Map(); tab.on = () => {};
    await new Promise((res, rej) => { tab.ws.onopen = res; tab.ws.onerror = rej; });
    tab.ws.onmessage = (m) => {
      const d = JSON.parse(m.data);
      if (d.id) { const w = tab.waiting.get(d.id); tab.waiting.delete(d.id); d.error ? w.rej(new Error(d.error.message)) : w.res(d.result); }
      else tab.on(d.method, d.params);
    };
    for (const c of ["Page.enable", "Network.enable", "Runtime.enable", "Log.enable"]) await tab.send(c);
    await tab.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await tab.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    if (Number(opt.latency)) await tab.send("Network.emulateNetworkConditions", { offline: false, latency: Number(opt.latency), downloadThroughput: -1, uploadThroughput: -1 });
    return tab;
  }
  send(method, params) {
    const id = this.next++;
    this.ws.send(JSON.stringify({ id, method, params: params || {} }));
    return new Promise((res, rej) => this.waiting.set(id, { res, rej }));
  }
  // Loads one page and waits until it is quiet.
  async visit(url) {
    const reqs = new Map(), problems = [];
    let start = 0, last = Date.now(), loaded = false;
    this.on = (method, p) => {
      if (method === "Network.requestWillBeSent") {
        if (p.request.url.startsWith("data:") || p.request.url.startsWith("about:")) return;
        if (!start) start = p.timestamp;
        last = Date.now();
        const before = reqs.get(p.requestId);
        reqs.set(p.requestId, { url: p.request.url.replace(BASE, ""), method: p.request.method, from: before ? before.from : (p.timestamp - start) * 1000, to: null, cached: false, status: 0 });
      } else if (method === "Network.requestServedFromCache") { const r = reqs.get(p.requestId); if (r) r.cached = true; }
      else if (method === "Network.responseReceived") {
        const r = reqs.get(p.requestId);
        if (r) { r.status = p.response.status; if (p.response.fromDiskCache || p.response.fromPrefetchCache) r.cached = true; }
      } else if (method === "Network.loadingFinished" || method === "Network.loadingFailed") {
        const r = reqs.get(p.requestId);
        if (!r) return;
        r.to = (p.timestamp - start) * 1000; r.bytes = p.encodedDataLength || 0; last = Date.now();
        if (method === "Network.loadingFailed" && !p.canceled) problems.push(`${r.url} failed: ${p.errorText}`);
      } else if (method === "Page.loadEventFired") loaded = true;
      else if (method === "Page.javascriptDialogOpening") this.send("Page.handleJavaScriptDialog", { accept: true });
      else if (method === "Runtime.exceptionThrown") {
        const e = p.exceptionDetails;
        problems.push("script error: " + ((e.exception && e.exception.description) || e.text).split("\n").slice(0, 2).join(" "));
      } else if (method === "Runtime.consoleAPICalled" && p.type === "error") problems.push("console.error: " + p.args.map((a) => a.value || a.description || "").join(" ").slice(0, 200));
      else if (method === "Log.entryAdded" && p.entry.level === "error" && p.entry.source !== "network") problems.push(p.entry.text.slice(0, 200));
    };
    const t0 = Date.now();
    await this.send("Page.navigate", { url: BASE + url });
    while (Date.now() - t0 < LIMIT_MS) {
      await sleep(40);
      if (loaded && Date.now() - last > QUIET_MS && [...reqs.values()].every((r) => r.to !== null)) break;
    }
    const list = [...reqs.values()];
    for (const r of list) {
      if (r.status >= 400 && !(r.status === 404 && NO_ANSWER.some((x) => x.test(r.url)))) problems.push(`${r.status} ${r.method} ${r.url}`);
      if (r.to === null && !/\/stream/.test(r.url)) problems.push(`no answer to ${r.url}`);
    }
    const { result } = await this.send("Runtime.evaluate", { returnByValue: true, expression: `({ at: location.pathname, w: document.documentElement.scrollWidth,
      fcp: (performance.getEntriesByName("first-contentful-paint")[0] || {}).startTime || 0, bar: (performance.getEntriesByName("cc-bar")[0] || {}).startTime || 0 })` });
    if (result.value && result.value.at === "/login.html") problems.push("sent to the login page");
    const api = list.filter((r) => /^\/api\//.test(r.url)).sort((a, b) => a.from - b.from);
    // How many answers had to arrive one after another before the last call could start.
    const depth = (r) => (r.d ||= 1 + Math.max(0, ...api.filter((x) => x !== r && x.to !== null && x.to <= r.from).map(depth)));
    return {
      problems: [...new Set(problems)],
      ready: Math.round(Math.max(0, ...list.filter((r) => r.to !== null && !r.cached).map((r) => r.to))),
      fcp: Math.round(result.value ? result.value.fcp : 0),
      sent: list.filter((r) => !r.cached).length, api: api.length, chain: Math.max(0, ...api.map(depth)), kb: Math.round(list.reduce((n, r) => n + (r.cached ? 0 : r.bytes || 0), 0) / 1024),
      calls: list.filter((r) => !r.cached || r.d).sort((a, b) => a.from - b.from).map((r) => ({ url: r.url, from: Math.round(r.from), to: r.to === null ? null : Math.round(r.to), chain: r.d || "-" })),
    };
  }
}

async function main() {
  await prepare();
  const off = Object.fromEntries(["ROUNDUP", "REMINDER", "SHIFT_REMINDER", "RECURRING", "ACCOUNTS_SWEEP", "PAYRUN_PING", "INVOICE_EMAIL_SWEEP", "INVOICE_REMINDERS_SWEEP", "OWNER_SWEEP",
    "JOINR_SYNC", "BACKUP", "AGENT_SWEEP", "AGENT_DIGEST", "PHOTO_TAGGER", "CLOCK_MISSED", "PLANNER_REMINDER"].map((n) => [n + "_DISABLED", "1"]));
  const log = fs.openSync(path.join(RUN, "server.log"), "a");
  const server = spawn(process.execPath, ["-r", path.join(REPO, "tools/dev-env.js"), "server.js"], {
    cwd: path.resolve(opt.app), windowsHide: true, stdio: ["ignore", log, log],
    env: { ...process.env, ...off, INVOICE_REMINDERS_DRY_RUN: "1", PORT: String(PORT), DB_DIR: path.join(RUN, "db"), UPLOADS_DIR: path.join(RUN, "uploads"), CONFIG_DIR: path.join(RUN, "config") },
  });
  children.push(server);
  for (let i = 0; ; i++) {
    if (server.exitCode !== null || i > 150) die("the server did not start; see " + path.join(RUN, "server.log"));
    if (await fetch(BASE + "/healthz").then((r) => r.ok, () => false)) break;
    await sleep(100);
  }
  const { user, token, ids } = signIn();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "crosscuts-pagecheck-"));
  children.push(spawn(findBrowser(), ["--headless=new", "--remote-debugging-port=" + CDP, "--user-data-dir=" + profile, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "about:blank"], { windowsHide: true, stdio: "ignore" }));
  for (let i = 0; !(await getJson(`http://127.0.0.1:${CDP}/json/version`).catch(() => null)); i++) { if (i > 100) die("the browser did not start"); await sleep(100); }

  const pages = pageList(ids), out = {};
  const t0 = Date.now();
  const tabs = await Promise.all(Array.from({ length: Math.min(TABS, pages.length) }, () => Tab.open()));
  await tabs[0].send("Network.setCookie", { name: "crosscuts_sid", value: token, url: BASE, httpOnly: true });
  const queue = [...pages];
  await Promise.all(tabs.map(async (tab) => {
    for (let p; (p = queue.shift()); ) {
      const first = await tab.visit(p.url); // fills the browser's cache
      const again = await tab.visit(p.url); // the visit that is timed
      again.problems = [...new Set([...first.problems, ...again.problems])];
      out[p.name] = again;
    }
  }));

  const before = opt.compare ? JSON.parse(fs.readFileSync(opt.compare, "utf8")) : null;
  const names = pages.map((p) => p.name).sort((a, b) => out[b].ready - out[a].ready);
  const cell = (n, k) => String(before && before[n] ? `${before[n][k]}>${out[n][k]}` : out[n][k]).padStart(before ? 11 : 7);
  console.log(`Signed in as ${user.username}, ${opt.latency} ms round trip, repeat visit. ready = last answer in (ms), paint = first paint (ms), chain = calls that waited for each other.`);
  console.log("page".padEnd(16) + ["ready", "paint", "sent", "api", "chain", "KB"].map((x) => x.padStart(before ? 11 : 7)).join(""));
  for (const n of names) {
    console.log(n.padEnd(16) + ["ready", "fcp", "sent", "api", "chain", "kb"].map((k) => cell(n, k)).join(""));
    if (opt.detail) for (const c of out[n].calls) console.log(`      ${String(c.from).padStart(5)} ${String(c.to).padStart(5)}  ${c.chain}  ${c.url}`);
  }
  const mean = (o, k) => Math.round(names.reduce((s, n) => s + (o[n] ? o[n][k] : 0), 0) / names.length);
  console.log(`mean: ready ${before ? mean(before, "ready") + " > " : ""}${mean(out, "ready")} ms, paint ${before ? mean(before, "fcp") + " > " : ""}${mean(out, "fcp")} ms, requests sent ${before ? mean(before, "sent") + " > " : ""}${mean(out, "sent")}`);
  if (opt.json) fs.writeFileSync(opt.json, JSON.stringify(out, null, 1));
  const bad = names.filter((n) => out[n].problems.length);
  for (const n of bad) console.log(`FAIL ${n}\n` + out[n].problems.map((p) => "     " + p).join("\n"));
  console.log(`pagecheck: ${bad.length ? "FAILED, " + bad.length + " of" : "PASSED,"} ${names.length} pages, ${Math.round((Date.now() - t0) / 1000)} s`);
  for (const p of children) p.kill("SIGKILL");
  await sleep(300);
  try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 }); } catch { /* Edge still letting go */ }
  process.exit(bad.length ? 1 : 0);
}
main().catch((e) => { console.error("pagecheck: " + e.stack); process.exit(2); });
