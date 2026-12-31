"use strict";
// Runs the groups of plan.js side by side: each is run.js itself, told by SMOKE_LOCAL_GROUP which run
// folder (.dev/smoke-local/run/gN) and ports to use. All of them test one copy of the app and the suites,
// made here first. This process holds the lock port, and passes only if every group passed and every
// planned suite ran in the one group that owns it.
const fs = require("fs");
const net = require("net");
const path = require("path");
const { spawnSync } = require("child_process");

// Free on every address, as the app's own listen() needs.
const free = (port) => new Promise((resolve) => {
  const c = net.connect({ host: "127.0.0.1", port });
  c.on("connect", () => { c.destroy(); resolve(false); });
  c.on("error", () => {
    const s = net.createServer();
    s.once("error", () => resolve(false));
    s.listen(port, () => s.close(() => resolve(true)));
  });
});

module.exports = async function parallel({ REPO, ROOT, TIMINGS, LOCK_PORT, PORT, opt, skip, names, order, groups, clearRun, standInPorts, start, onStop, die, t0 }) {
  const lock = net.createServer((s) => s.destroy());
  await new Promise((resolve) => {
    lock.once("error", () => die(`port ${LOCK_PORT} is in use: another run is active (only one at a time)`));
    lock.listen(LOCK_PORT, "127.0.0.1", resolve);
  });

  // Ports for each group: the first free ones, so a leftover server doesn't stop the run.
  const standIns = standInPorts(opt.ci);
  let port = PORT, helper = LOCK_PORT + 1, by = 0;
  const next = async (p, last) => { while (!(await free(p))) if (++p > last) die(`no free port up to ${last}`); return p; };
  for (const [i, g] of groups.entries()) {
    port = await next(port, PORT + 99);
    helper = await next(helper, LOCK_PORT + 12);
    for (;; by += 100) {
      if (by > 900) die("no free ports for the stand-in servers");
      if ((await Promise.all(standIns.map((p) => free(p - by)))).every(Boolean)) break;
    }
    g.config = { n: i + 1, port: port++, helper: helper++, movePortsBy: by, tools: path.join(ROOT, "source/tools") };
    by += 100;
  }

  clearRun();
  const source = path.join(ROOT, "source");
  const app = path.resolve(opt.app);
  fs.cpSync(app, path.join(source, "app"), { recursive: true, filter: (p) => path.relative(app, p) !== "node_modules" });
  fs.cpSync(path.resolve(opt.ci), path.join(source, "ci"), { recursive: true });
  for (const f of ["smoke-local", "dev-env.js", "dev-sqlite-shim.js"]) fs.cpSync(path.join(REPO, "tools", f), path.join(source, "tools", f), { recursive: true });

  const log = path.join(ROOT, "smoke.log");
  const say = (text) => { console.log(text); fs.appendFileSync(log, text + "\n"); };
  const at = () => String(Math.round((Date.now() - t0) / 1000)).padStart(5) + "s";
  const running = new Set();
  // Each group ends its own bash, app and browsers with it: /T follows the tree down from its PID.
  onStop(() => { for (const p of running) spawnSync("taskkill", ["/T", "/F", "/PID", String(p.pid)], { stdio: "ignore" }); });

  const code = await Promise.all(groups.map((g) => new Promise((resolve) => {
    const n = g.config.n;
    const args = [path.join(REPO, "tools/smoke-local/run.js"), "--app", path.join(source, "app"), "--ci", path.join(source, "ci"), "--only", g.run.join(" "), "--skip", skip];
    if (opt.slow) args.push("--slow");
    if (opt.verbose) args.push("--verbose");
    const p = start(process.execPath, args, { env: { ...process.env, SMOKE_LOCAL_GROUP: JSON.stringify(g.config) }, stdio: ["ignore", "pipe", "pipe"] });
    running.add(p);
    let rest = "";
    const line = (l) => {
      const m = /^\s*\d+s --- suite ([\w-]+): (\d+) assertions, (\d+) s ---/.exec(l);
      if (m) say(`${at()} [${n}] ${m[1]}: ${m[2]} assertions, ${m[3]} s${g.own.includes(m[1]) ? "" : " (repeat)"}`);
      else if (opt.verbose || /^\s*\d+s FAIL|^smoke-local: (?!fast mode|slow mode|PASSED)/.test(l)) say(`${at()} [${n}] ${l.trim()}`);
    };
    const data = (d) => { const lines = (rest + d).split(/\r?\n/); rest = lines.pop(); lines.forEach(line); };
    p.stdout.setEncoding("utf8").on("data", data);
    p.stderr.setEncoding("utf8").on("data", data);
    p.on("error", (e) => { running.delete(p); resolve(e.message); });
    p.on("close", (c, sig) => { if (rest) line(rest); running.delete(p); resolve(c === null ? String(sig) : c); });
  })));

  // The combined result.
  const problems = [], all = {};
  let total = 0, repeated = 0, setup = null, longestSetup = 0;
  for (const [i, g] of groups.entries()) {
    const n = g.config.n, dir = path.join(ROOT, "g" + n);
    let r = null;
    try { r = JSON.parse(fs.readFileSync(path.join(dir, "result.json"), "utf8")); } catch { /* it died before the end */ }
    g.result = r;
    if (code[i] !== 0 || !r || !r.ok) {
      problems.push(`group ${n} failed (exit ${code[i]})`);
      let text = "";
      try { text = fs.readFileSync(path.join(dir, "smoke.log"), "utf8").split("=== SMOKE TEST FAILED")[0]; } catch { /* no log */ }
      say(`\n--- group ${n}, the last lines before the end (all of it: ${path.join(dir, "smoke.log").replace(/\\/g, "/")}) ---\n${text.trimEnd().split("\n").slice(-25).join("\n")}`);
      continue;
    }
    const ran = Object.keys(r.suites).filter((s) => s !== "@setup");
    if (ran.join(" ") !== g.run.join(" ")) problems.push(`group ${n} did not run what was planned: ${ran.join(" ")}`);
    let suiteSum = 0;
    for (const s of ran) {
      suiteSum += r.suites[s].assertions;
      if (!g.own.includes(s)) { repeated += r.suites[s].assertions; continue; }
      if (all[s]) problems.push(`${s} was reported twice`);
      all[s] = r.suites[s];
      total += r.suites[s].assertions;
    }
    const steps = r.assertions - suiteSum; // steps a to j and the suites' set-up
    if (setup === null) { setup = steps; total += steps; } else {
      repeated += steps;
      if (steps !== setup) problems.push(`group ${n}'s set-up had ${steps} assertions, group ${groups[0].config.n}'s ${setup}`);
    }
    longestSetup = Math.max(longestSetup, r.suites["@setup"].seconds);
  }
  const missing = names.filter((s) => !all[s]);
  if (missing.length) problems.push(`not finished: ${missing.join(" ")}`);

  const secs = Math.round((Date.now() - t0) / 1000);
  const time = `${Math.floor(secs / 60)} min ${secs % 60} s`;
  const partial = names.length + skip.split(" ").length < order.length || opt.skip ? ", PARTIAL RUN" : "";
  say(`\ngroups: ${groups.map((g) => `[${g.config.n}] ${g.result && g.result.ok ? "passed" : "FAILED"}${g.result ? ` ${g.result.seconds} s` : ""}`).join(", ")}`);
  for (const p of problems) say("smoke-local: " + p);
  if (problems.length) say(`smoke-local: FAILED, ${Object.keys(all).length} of ${names.length} suites passed in groups that finished, ${time}${partial}`);
  else say(`smoke-local: PASSED, ${total} helper assertions in ${names.length} suites (and ${repeated} in repeated set-up), ${groups.length} groups, ${time}${partial}`);
  if (!problems.length && opt["save-timings"]) require("./plan.js").saveTimings(TIMINGS, { "@setup": { seconds: longestSetup }, ...all });
  return problems.length ? 1 : 0;
};
