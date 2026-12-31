#!/usr/bin/env node
"use strict";
// Runs ci/smoke.sh on this Windows PC, without docker. From the repo root:
//
//   node tools/smoke-local/run.js                      every suite but backup, in groups side by side
//   node tools/smoke-local/run.js --only "amex theme"  set-up, these suites and the ones they need
//   node tools/smoke-local/run.js --changed            only the suites the changed files matter to:
//                      uncommitted changes and commits not on origin/main, or "--changed REF" for
//                      changes since REF; it says which and why (changed.js)
//
//   --jobs N       at most N groups (default: a quarter of the CPUs, 1 to 4); 1 is one run on its own.
//                  Each group has its own server, data and ports (plan.js, parallel.js)
//   --plan         only show what would run
//   --save-timings after a full pass, store the suites' times in timings.json, which balances the groups
//   --slow         the real curl and one process per jq (as CI does it), to check the fast mode
//   --skip "name"  everything but these suites
//   --app DIR, --ci DIR   test these folders instead of crosscuts/app and ci
//   --verbose      print the whole output, not only the steps
//
// It copies the app and the suites first, so edits during a run don't matter. Everything it writes is
// in .dev/smoke-local/run (smoke.log, server.log, data/, or the same in g1, g2... there); the next run
// replaces it. The exit status is
// 0 only when the script ran to its last line and every check passed.
//
// This process is the "container" too: it starts the app and the stand-in servers as its own
// children, and ends exactly those (Windows ends them if this process is killed). CI remains the real
// verification: the Backup suite, step 0 and step k need the image and don't run here.
const fs = require("fs");
const net = require("net");
const os = require("os");
const path = require("path");
const http = require("http");
const crypto = require("crypto");
const { spawn, spawnSync, execFileSync } = require("child_process");
const jq = require("./jq.js");
const { curl } = require("./http.js");
const { adapt, standInPorts } = require("./adapt.js");
const planner = require("./plan.js");

const REPO = path.resolve(__dirname, "../..");
const ROOT = path.join(REPO, ".dev/smoke-local/run");
// Set by parallel.js for a group's own run.js: { n, port, helper, movePortsBy, tools }.
const GROUP = process.env.SMOKE_LOCAL_GROUP ? JSON.parse(process.env.SMOKE_LOCAL_GROUP) : null;
const RUN = GROUP ? path.join(ROOT, "g" + GROUP.n) : ROOT;
const LOCK_PORT = 4970; // only one run can listen here
const HELPER_PORT = GROUP ? GROUP.helper : LOCK_PORT;
const PORT = GROUP ? GROUP.port : Number(process.env.SMOKE_LOCAL_PORT) || 3190;
const TIMINGS = path.join(__dirname, "timings.json");
const NEEDS_IMAGE = ["backup"];
const slash = (p) => p.replace(/\\/g, "/");
const die = (msg) => { console.error("smoke-local: " + msg); process.exit(2); };

// ------------------------------------------------------------- options ---

const opt = { only: "", skip: "", app: path.join(REPO, "crosscuts/app"), ci: path.join(REPO, "ci"), slow: false, verbose: false, jobs: "", changed: null, plan: false, "save-timings": false };
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i], k = a.replace(/^--/, "");
  if (["--slow", "--verbose", "--plan", "--save-timings"].includes(a)) opt[k] = true;
  else if (a === "--changed") opt.changed = process.argv[i + 1] && process.argv[i + 1][0] !== "-" ? process.argv[++i] : "";
  else if (["--only", "--skip", "--app", "--ci", "--jobs"].includes(a) && process.argv[i + 1]) opt[k] = process.argv[++i];
  else die(`unknown option ${a}; see the top of tools/smoke-local/run.js`);
}
opt.only = opt.only.split(/[\s,]+/).filter(Boolean).join(" ");
for (const s of opt.only.split(" ")) if (NEEDS_IMAGE.includes(s)) die(`the ${s} suite needs the real image; only CI runs it`);
if (opt.jobs && !/^[1-8]$/.test(opt.jobs)) die("--jobs takes a number from 1 to 8");
const JOBS = GROUP ? 1 : Number(opt.jobs) || Math.max(1, Math.min(4, Math.floor(os.cpus().length / 4)));
if (opt.changed !== null && opt.only) die("--changed and --only don't go together");
const skip = [...new Set([...NEEDS_IMAGE, ...opt.skip.split(/[\s,]+/).filter(Boolean)])].join(" ");

// Git's own bash: plain "bash" can be WSL's.
function findGit() {
  if (process.platform !== "win32") die("this runner is for Windows with Git for Windows; elsewhere run ci/smoke.sh with docker");
  try {
    const root = path.resolve(execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim(), "../../..");
    if (fs.existsSync(path.join(root, "usr/bin/bash.exe"))) return root;
  } catch { /* below */ }
  return die("Git for Windows not found (git --exec-path)");
}
const GIT = findGit();
const BASH = path.join(GIT, "usr/bin/bash.exe");

function findBrowser() {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  for (const dir of [process.env["ProgramFiles(x86)"], process.env.ProgramFiles, process.env.LOCALAPPDATA]) {
    for (const exe of ["Microsoft/Edge/Application/msedge.exe", "Google/Chrome/Application/chrome.exe"]) {
      if (dir && fs.existsSync(path.join(dir, exe))) return path.join(dir, exe);
    }
  }
  return die("no Edge or Chrome found for the PDF suites; set CHROMIUM_PATH");
}

// ------------------------------------------------------------ clean end ---

const children = new Set(); // every process this run started and that may still be alive
function start(cmd, args, options) {
  const p = spawn(cmd, args, { windowsHide: true, ...options });
  children.add(p);
  p.on("exit", () => children.delete(p));
  p.on("error", () => children.delete(p));
  return p;
}
let shell = null;
const stops = [];
const onStop = (f) => stops.push(f);
function stopAll() {
  for (const f of stops) f();
  // The shell's own children (a curl, a sleep) go with it: /T follows the tree down from its PID.
  if (shell && shell.exitCode === null && shell.signalCode === null) spawnSync("taskkill", ["/T", "/F", "/PID", String(shell.pid)], { stdio: "ignore" });
  for (const p of children) p.kill("SIGKILL"); // by handle, so never another process that got the same PID
}
process.on("exit", stopAll);
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]) {
  process.on(sig, () => { console.error(`smoke-local: stopped by ${sig}`); process.exit(130); });
}

// ------------------------------------------------------------ container ---

const container = { name: null, proc: null, env: {}, mounts: [], extra: new Set(), log: path.join(RUN, "server.log") };
const APP = path.join(RUN, "crosscuts/app");
const TOOLS = path.join(RUN, "tools");
const PRELOAD = ["-r", path.join(TOOLS, "dev-env.js")];
const running = () => Boolean(container.proc && container.proc.exitCode === null && container.proc.signalCode === null);

const healthy = () => new Promise((resolve) => {
  const r = http.get({ host: "localhost", port: PORT, path: "/healthz", agent: false, timeout: 2000 }, (res) => { res.resume(); resolve(res.statusCode === 200); });
  r.on("error", () => resolve(false));
  r.on("timeout", () => r.destroy());
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function startServer() {
  const log = fs.openSync(container.log, "a");
  container.proc = start(process.execPath, [...PRELOAD, "server.js"], { cwd: APP, env: container.env, stdio: ["ignore", log, log] });
  fs.closeSync(log);
  for (let i = 0; i < 300 && running() && !(await healthy()); i++) await sleep(100);
}
async function stopServer() {
  const gone = [];
  for (const p of [container.proc, ...container.extra]) {
    if (!p || p.exitCode !== null || p.signalCode !== null) continue;
    gone.push(new Promise((r) => p.once("exit", r)));
    p.kill("SIGKILL");
  }
  container.extra.clear();
  await Promise.all(gone);
}

// Container paths in an argument (also inside a script given to node -e) -> paths here.
function inside(text) {
  for (const [to, from] of [["/app/", slash(APP) + "/"], ...container.mounts, ["/tmp/", slash(RUN) + "/tmp/"]]) text = text.split(to).join(from);
  return text;
}

const result = (rc, out = "", err = "") => ({ rc, out: Buffer.isBuffer(out) ? out : Buffer.from(out), err: String(err) });

function collect(cmd, args, options) {
  return new Promise((resolve) => {
    const out = [], err = [];
    const p = start(cmd, args, { stdio: ["ignore", "pipe", "pipe"], ...options });
    p.stdout.on("data", (d) => out.push(d));
    p.stderr.on("data", (d) => err.push(d));
    p.on("error", (e) => resolve(result(127, "", e.message + "\n")));
    p.on("close", (code) => resolve(result(code === null ? 137 : code, Buffer.concat(out), Buffer.concat(err))));
  });
}

async function dockerExec(args) {
  let detach = false;
  const env = { ...container.env };
  while (args[0] && args[0][0] === "-") {
    const a = args.shift();
    if (a === "-d") detach = true;
    else if (a === "-e") { const v = args.shift(), i = v.indexOf("="); env[v.slice(0, i)] = v.slice(i + 1); }
    else return result(127, "", `smoke-local docker: exec ${a} is not supported\n`);
  }
  if (args.shift() !== container.name || !running()) return result(1, "", "smoke-local docker: no such container is running\n");
  const prog = args.shift();
  const a = args.map(inside);
  let cmd;
  if (prog === "node") cmd = [process.execPath, [...PRELOAD, ...a]];
  else if (prog === "rm" && a[0] === "-f" && a.slice(1).every((x) => x[0] !== "-")) {
    for (const f of a.slice(1)) fs.rmSync(f, { force: true });
    return result(0);
  } else if (prog === "stat" && a[0] === "-c" && a[1] === "%a" && a.length === 3) {
    // Windows has no file modes, so answer 600 when the file exists; CI checks the real mode.
    return fs.existsSync(a[2]) ? result(0, "600\n") : result(1, "", `stat: cannot stat ${a[2]}\n`);
  } else if (["sh", "rm", "ls", "test", "cat"].includes(prog)) cmd = [path.join(GIT, "usr/bin", prog + ".exe"), a];
  else return result(127, "", `smoke-local docker: exec ${prog} is not supported\n`);
  const options = { cwd: APP, env: { ...env, MSYS: "noglob", MSYS_NO_PATHCONV: "1" } };
  if (!detach) return collect(...cmd, options);
  const p = start(...cmd, { ...options, stdio: "ignore" });
  container.extra.add(p);
  return result(0);
}

async function docker(args) {
  const cmd = args.shift();
  switch (cmd) {
    case "run": {
      const env = {}, mounts = [];
      let name = null;
      while (args[0] && args[0][0] === "-") {
        const a = args.shift();
        if (a === "-d") continue;
        const v = args.shift();
        if (a === "--name") name = v;
        else if (a === "-p") { if (v !== `${PORT}:3000`) return result(125, "", `smoke-local docker: port ${v}\n`); }
        else if (a === "-e") env[v.slice(0, v.indexOf("="))] = v.slice(v.indexOf("=") + 1);
        else if (a === "-v") { const i = v.lastIndexOf(":"); mounts.push([v.slice(i + 1), slash(v.slice(0, i))]); }
        else return result(125, "", `smoke-local docker: run ${a} is not supported\n`);
      }
      if (running()) return result(125, "", "smoke-local docker: one container at a time\n");
      const dir = Object.fromEntries(mounts);
      Object.assign(container, { name, mounts });
      // A clean environment: no key or address from this PC may reach the app, only what the suites set.
      container.env = { ...systemEnv(), PORT: String(PORT), DB_DIR: dir["/data/db"], UPLOADS_DIR: dir["/data/uploads"], CONFIG_DIR: dir["/data/config"],
        CHROMIUM_PATH: browser, INVOICE_REMINDERS_DRY_RUN: "0", ...env }; // dry run off as in the image: the suite has its own stand-in Resend
      await startServer();
      return result(0, "local\n");
    }
    case "rm":
      if (args[0] === "-f") args.shift();
      if (args.includes(container.name)) { await stopServer(); container.name = null; }
      return result(0);
    case "restart":
      if (args[0] !== container.name) break;
      await stopServer();
      await startServer();
      return result(0, args[0] + "\n");
    case "inspect": {
      const f = args[0] === "-f" ? args.splice(0, 2)[1] : "";
      if (args[0] !== container.name || (f && f !== "{{.State.Running}}")) break;
      return result(0, running() + "\n");
    }
    case "logs": {
      const n = args[0] === "--tail" ? Number(args.splice(0, 2)[1]) : 0;
      if (args[0] !== container.name) break;
      const log = fs.readFileSync(container.log);
      return result(0, n ? log.toString().trimEnd().split("\n").slice(-n).join("\n") + "\n" : log);
    }
    case "cp": {
      const here = (p) => (p.startsWith(container.name + ":") ? inside(p.slice(container.name.length + 1)) : p);
      fs.copyFileSync(here(args[0]), here(args[1]));
      return result(0);
    }
    case "exec": return dockerExec(args);
  }
  return result(127, "", `smoke-local docker: not supported: ${cmd} ${args.join(" ").slice(0, 200)}\n`);
}

// What Windows programs and Node need, and nothing else from this PC's environment.
function systemEnv() {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|TEMP|TMP|USERPROFILE|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|ProgramData|ProgramFiles.*|CommonProgramFiles.*|NUMBER_OF_PROCESSORS|PROCESSOR_.*|OS|USERNAME|DEV_SQLITE_SHIM)$/i.test(k)) env[k] = v;
  }
  env.PATH = [path.join(TOOLS, "smoke-local/bin"), path.join(GIT, "mingw64/bin"), path.join(GIT, "usr/bin"), path.dirname(process.execPath), path.join(process.env.SystemRoot, "System32")].join(";");
  return env;
}

// --------------------------------------------------------------- helper ---

const TOKEN = crypto.randomBytes(12).toString("hex");
const spent = {}; // command -> [calls, ms]
const fallbacks = new Map();

async function answer(cmd, args) {
  if (cmd === "jq") { const stdin = args.shift(); return jq.run(args, stdin); }
  if (cmd === "docker") return docker(args);
  if (cmd === "curl") {
    const r = await curl(args);
    if (!r.fallback) return r;
    fallbacks.set(r.fallback, (fallbacks.get(r.fallback) || 0) + 1);
    return result("fallback");
  }
  return result(127, "", "smoke-local: unknown command " + cmd + "\n");
}

// Request: token, result file, argument count, arguments. Answer: status, kind, text or the number
// of trailing newlines, "err" if there is error text. Each ends in a NUL.
function reply(sock, file, r) {
  const out = Buffer.from(r.out || "");
  let head;
  if (out.includes(0)) { fs.writeFileSync(file + ".out", out); head = `binary\0\0`; }
  else if (out.length <= 200) head = `inline\0${out}\0`;
  else { fs.writeFileSync(file + ".out", out); head = `file\0${/\n*$/.exec(out.toString("latin1"))[0]}\0`; }
  if (r.err) fs.writeFileSync(file + ".err", r.err);
  sock.end(`${r.rc}\0${head}${r.err ? "err" : ""}\0`);
}

const helper = net.createServer((sock) => {
  let buf = Buffer.alloc(0), busy = false;
  const parts = [];
  sock.on("error", () => {});
  sock.on("data", async (d) => {
    if (busy) return;
    buf = buf.length ? Buffer.concat([buf, d]) : d;
    let from = 0;
    for (let i; (i = buf.indexOf(0, from)) >= 0; from = i + 1) parts.push(buf.toString("utf8", from, i));
    buf = buf.subarray(from);
    if (parts.length < 3 || parts.length < 3 + Number(parts[2])) return;
    busy = true;
    const [token, file, , cmd, ...args] = parts;
    if (token !== TOKEN) return sock.destroy();
    const t = performance.now(), key = cmd === "docker" ? `docker ${args[0]}${args[0] === "exec" ? " " + args.find((x, i) => i > 1 && x[0] !== "-" && x !== container.name) : ""}` : cmd;
    let r;
    try { r = await answer(cmd, args); } catch (e) { r = result(96, "", `smoke-local ${cmd}: ${e.message}\n`); }
    const s = (spent[key] ||= [0, 0]);
    s[0]++; s[1] += performance.now() - t;
    reply(sock, file, r);
  });
});

// ------------------------------------------------------------------ run ---

const portFree = (port) => new Promise((resolve) => {
  const s = net.connect({ host: "127.0.0.1", port });
  s.on("connect", () => { s.destroy(); resolve(false); });
  s.on("error", () => resolve(true));
});

// Takes away the last run, whichever way it ran.
function clearRun() {
  // node_modules is a junction to the repo's: take the links away first, so nothing can follow them.
  const dirs = fs.existsSync(ROOT) ? fs.readdirSync(ROOT).filter((d) => /^g\d+$/.test(d)) : [];
  for (const d of ["", ...dirs]) {
    const modules = path.join(ROOT, d, "crosscuts/app/node_modules");
    if (fs.lstatSync(modules, { throwIfNoEntry: false })) fs.unlinkSync(modules);
  }
  fs.rmSync(ROOT, { recursive: true, force: true, maxRetries: 5 });
}

function snapshot() {
  const modules = path.join(APP, "node_modules");
  if (!GROUP) clearRun();
  for (const d of ["tmp", "r", "work"]) fs.mkdirSync(path.join(RUN, d), { recursive: true });
  const from = path.resolve(opt.app);
  fs.cpSync(from, APP, { recursive: true, filter: (p) => path.relative(from, p) !== "node_modules" });
  fs.symlinkSync(path.join(REPO, "crosscuts/app/node_modules"), modules, "junction");
  fs.cpSync(path.resolve(opt.ci), path.join(RUN, "ci"), { recursive: true });
  for (const f of ["smoke-local", "dev-env.js", "dev-sqlite-shim.js"]) fs.cpSync(path.join(GROUP ? GROUP.tools : path.join(REPO, "tools"), f), path.join(TOOLS, f), { recursive: true });
}

// The suites that ran, in order: { name: { assertions, seconds } }, and @setup for steps a to j.
function suiteResults() {
  const out = {};
  let text = "";
  try { text = fs.readFileSync(path.join(RUN, "suites.tsv"), "utf8"); } catch { /* none finished */ }
  for (const l of text.split("\n").filter(Boolean)) {
    const [name, n, ms] = l.split("\t");
    const s = (out[name] ||= { assertions: 0, seconds: 0 });
    s.assertions += Number(n);
    if (!s.seconds) s.seconds = Number(ms) / 1000; // the late check's wait is not the suite's time
  }
  return out;
}

// "AUS-11" today: what TZ must be for `date` to give Sydney time in Git Bash.
function sydneyOffset() {
  const d = new Date();
  const at = (timeZone) => new Date(d.toLocaleString("en-US", { timeZone }));
  return "AUS-" + Math.round((at("Australia/Sydney") - at("UTC")) / 3600000);
}

let browser;
async function main() {
  const t0 = Date.now();
  if (!GROUP) {
    const suites = planner.readSuites(path.resolve(opt.ci));
    for (const s of `${opt.only} ${skip}`.split(" ").filter(Boolean)) if (!suites.order.includes(s)) die("no suite called " + s);
    if (opt.changed !== null) {
      let c;
      try { c = require("./changed.js")({ repo: REPO, app: path.resolve(opt.app), ci: path.resolve(opt.ci), base: opt.changed, suites, without: skip.split(" ") }); } catch (e) { die(e.message); }
      console.log(c.text);
      if (!c.all && !c.names.length) return;
      if (!c.all) opt.only = c.names.join(" ");
    }
    const names = planner.withNeeds(opt.only ? opt.only.split(" ") : suites.order, suites, new Set(skip.split(" ")));
    if (!names.length) die("nothing left to run");
    const timings = planner.readTimings(TIMINGS);
    const shared = planner.plan(names, JOBS, suites, new Set(skip.split(" ")), timings);
    if (opt.plan || shared.groups.length > 1) {
      console.log(`smoke-local: ${names.length} suites in ${shared.groups.length} group${shared.groups.length > 1 ? "s" : ""}, about ${Math.round(shared.seconds)} s`);
      for (const [i, g] of shared.groups.entries()) console.log(`  [${i + 1}] about ${Math.round(g.seconds)} s: ${g.run.map((n) => (g.own.includes(n) ? n : `(${n})`)).join(" ")}`);
      if (shared.groups.some((g) => g.run.length > g.own.length)) console.log("  (in brackets: repeated only because a suite in that group needs it)");
    }
    if (opt.plan) return;
    if (shared.groups.length > 1) {
      const code = await require("./parallel.js")({ REPO, ROOT, TIMINGS, LOCK_PORT, PORT, opt, skip, names, order: suites.order, groups: shared.groups, clearRun, standInPorts, start, onStop, die, t0 });
      process.exit(code);
    }
  }
  browser = findBrowser();
  await new Promise((resolve) => {
    helper.once("error", () => die(`port ${HELPER_PORT} is in use: another run is active (only one at a time, the stand-in servers use fixed ports)`));
    helper.listen(HELPER_PORT, "127.0.0.1", resolve);
  });
  const movePortsBy = GROUP ? GROUP.movePortsBy : 0;
  const ports = new Set([PORT, ...standInPorts(opt.ci).map((p) => p - movePortsBy)]);
  for (const p of ports) if (!(await portFree(p))) die(`port ${p} is in use (an older harness, or a leftover stand-in server?); nothing was started`);

  snapshot();
  const version = spawnSync(BASH, ["-c", "echo ${BASH_VERSINFO[0]} ${BASH_VERSINFO[1]}"], { encoding: "utf8" }).stdout.trim().split(" ").map(Number);
  adapt(path.join(RUN, "ci"), { movePortsBy, fast: !opt.slow, funsub: version[0] > 5 || (version[0] === 5 && version[1] >= 3) });

  const log = path.join(RUN, "smoke.log");
  const fd = fs.openSync(log, "w"); // not "a": Git Bash cannot write to a Windows append-only handle
  const env = { ...systemEnv(), HOME: process.env.HOME || process.env.USERPROFILE, LC_CTYPE: "C.UTF-8",
    SMOKE_LOCAL_HELPER: String(HELPER_PORT), SMOKE_LOCAL_TOKEN: TOKEN, SMOKE_LOCAL_PORT: String(PORT), SMOKE_LOCAL_RUN: slash(RUN), SMOKE_LOCAL_APP: slash(APP),
    SMOKE_LOCAL_TOOLS: slash(path.join(TOOLS, "smoke-local")), SMOKE_LOCAL_SYDNEY: sydneyOffset(), SMOKE_ONLY: opt.only, SMOKE_SKIP: skip };
  console.log(`smoke-local: ${opt.slow ? "slow" : "fast"} mode${opt.only ? `, only: ${opt.only}` : ""}, without: ${skip}. Log: ${slash(log)}`);
  shell = start(BASH, [slash(path.join(RUN, "ci/smoke.sh")), "local"], { cwd: RUN, env, stdio: ["ignore", fd, fd] });
  const ended = new Promise((r) => { shell.once("exit", (code, sig) => r(code === null ? String(sig) : code)); shell.once("error", (e) => r(e.message)); });

  // The steps as they come, with the time since the start.
  let seen = 0, rest = "";
  const inFd = fs.openSync(log, "r");
  const show = () => {
    const b = Buffer.alloc(1 << 20);
    for (let n; (n = fs.readSync(inFd, b, 0, b.length, seen)) > 0; seen += n) {
      const lines = (rest + b.toString("latin1", 0, n)).split("\n");
      rest = lines.pop();
      for (const l of lines) {
        if (opt.verbose || /^(=== |--- suite |\(step |FAIL|PARTIAL|LOCAL|Suites (that|NOT) run)/.test(l)) console.log(`${String(Math.round((Date.now() - t0) / 1000)).padStart(5)}s ${Buffer.from(l, "latin1")}`);
      }
    }
  };
  const timer = setInterval(show, 500);
  const code = await ended;
  clearInterval(timer);
  show();

  const text = fs.readFileSync(log, "utf8");
  const end = /^(?:LOCAL|PARTIAL) smoke test passed \((\d+) helper assertions.*$/m.exec(text);
  const ok = code === 0 && end;
  const secs = Math.round((Date.now() - t0) / 1000);
  const summary = [];
  summary.push("time in the helper: " + Object.entries(spent).sort((a, b) => b[1][1] - a[1][1]).map(([k, [n, ms]]) => `${k} ${n}x ${(ms / 1000).toFixed(1)}s`).join(", "));
  if (fallbacks.size) summary.push("real curl used for: " + [...fallbacks].map(([k, n]) => `${k} (${n}x)`).join(", "));
  const suites = suiteResults();
  if (!ok) {
    console.log("\n--- the last lines before the end ---\n" + text.split("=== SMOKE TEST FAILED")[0].trimEnd().split("\n").slice(-25).join("\n"));
    if (code === 0) summary.push("the script ended early: its last line was never reached");
  }
  summary.push(`smoke-local: ${ok ? `PASSED, ${end[1]} helper assertions` : `FAILED (exit ${code})`}, ${Math.floor(secs / 60)} min ${secs % 60} s${opt.only || opt.skip ? ", PARTIAL RUN" : ""}`);
  fs.appendFileSync(log, "\n" + summary.join("\n") + "\n");
  console.log("\n" + summary.join("\n"));
  if (GROUP) fs.writeFileSync(path.join(RUN, "result.json"), JSON.stringify({ ok: Boolean(ok), code, seconds: secs, assertions: end ? Number(end[1]) : null, suites }));
  else if (ok && opt["save-timings"]) planner.saveTimings(TIMINGS, suites);
  process.exit(ok ? 0 : 1);
}

main().catch((e) => { console.error("smoke-local: " + e.stack); process.exit(1); });
