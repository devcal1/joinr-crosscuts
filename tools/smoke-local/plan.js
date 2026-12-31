"use strict";
// Reads the suites and what each needs from ci/smoke.sh, and shares them out over groups that run
// side by side. A group is a normal partial run (SMOKE_ONLY), so ci/smoke.sh itself adds what a suite
// needs; such a repeat is run but counted once, in the group that owns the suite.
const fs = require("fs");
const path = require("path");

const DEFAULT_S = 4; // a suite that isn't in timings.json yet
// jobpage-intake's last check waits until 62 seconds after the suite (jobpage_intake_late).
const LATE = { "jobpage-intake": 62 };

// -> { order: [names], needs: { name: [names] } }
function readSuites(ciDir) {
  const text = fs.readFileSync(path.join(ciDir, "smoke.sh"), "utf8");
  const block = (start) => {
    const a = text.indexOf(start), b = text.indexOf("\n)\n", a);
    if (a < 0 || b < 0) throw new Error(`tools/smoke-local/plan.js: ${start.trim()} not found in ci/smoke.sh`);
    return text.slice(a + start.length, b).split("\n").map((l) => l.replace(/(^|\s)#.*/, "").trim()).filter(Boolean);
  };
  const order = block("\nSUITES=(").flatMap((l) => l.split(/\s+/)).filter((s) => s[0] !== "@");
  const needs = {};
  for (const l of block("\ndeclare -A SUITE_NEEDS=(")) {
    const m = /^\[([\w-]+)\]="([\w -]*)"$/.exec(l);
    if (!m) throw new Error("tools/smoke-local/plan.js: can't read this SUITE_NEEDS line: " + l);
    needs[m[1]] = m[2].split(/\s+/).filter(Boolean);
  }
  const files = fs.readdirSync(ciDir).map((f) => /^smoke-(.+)\.sh$/.exec(f)).filter(Boolean).map((m) => m[1]).sort();
  if (files.join() !== [...order].sort().join()) throw new Error("the SUITES array of ci/smoke.sh and the ci/smoke-*.sh files do not match");
  for (const n of [...Object.keys(needs), ...Object.values(needs).flat()]) if (!order.includes(n)) throw new Error("SUITE_NEEDS names an unknown suite: " + n);
  return { order, needs };
}

// The names and everything they need, in running order, without the skipped ones.
function withNeeds(names, suites, skip = new Set()) {
  const all = new Set();
  const add = (n) => { if (!all.has(n)) { all.add(n); (suites.needs[n] || []).forEach(add); } };
  names.forEach(add);
  return suites.order.filter((n) => all.has(n) && !skip.has(n));
}

function readTimings(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return {}; }
}

// suites: as suiteResults() in run.js gives them. Suites that didn't run keep their time.
function saveTimings(file, suites) {
  const all = readTimings(file);
  for (const [n, s] of Object.entries(suites)) all[n] = Math.round(s.seconds * 10) / 10;
  fs.writeFileSync(file, JSON.stringify(all, null, 1) + "\n");
  console.log("smoke-local: times saved in " + file);
}

// names: the suites to run, each owned by one group. -> { seconds, groups: [{ own, run, seconds }] }
// The same input always gives the same groups. Fewer than `jobs` groups when more would not help.
function plan(names, jobs, suites, skip, timings) {
  const cost = (n) => timings[n] ?? DEFAULT_S;
  const memo = new Map();
  const time = (own) => {
    const key = own.slice().sort().join();
    if (!memo.has(key)) {
      let t = timings["@setup"] ?? 20, end = 0;
      for (const n of withNeeds(own, suites, skip)) { t += cost(n); end = Math.max(end, t + (LATE[n] || 0)); }
      memo.set(key, own.length ? Math.max(t, end) : 0);
    }
    return memo.get(key);
  };
  const share = (k) => {
    const groups = Array.from({ length: k }, () => []);
    const worst = () => Math.max(...groups.map(time));
    const total = () => groups.reduce((s, g) => s + time(g), 0);
    // The longest first, each where it ends soonest.
    const alone = (n) => withNeeds([n], suites, skip).reduce((s, x) => s + cost(x), 0);
    for (const n of names.slice().sort((a, b) => alone(b) - alone(a) || (a < b ? -1 : 1))) {
      groups.reduce((best, g) => (time([...g, n]) < time([...best, n]) - 1e-9 ? g : best)).push(n);
    }
    // Then single moves for as long as they help.
    for (let better = true; better;) {
      better = false;
      for (const n of names) {
        const from = groups.find((g) => g.includes(n));
        for (const to of groups) {
          if (to === from || from.length === 1) continue;
          const before = [worst(), total()];
          from.splice(from.indexOf(n), 1); to.push(n);
          const after = [worst(), total()];
          if (after[0] < before[0] - 0.01 || (after[0] <= before[0] + 1e-9 && after[1] < before[1] - 0.01)) { better = true; break; }
          to.pop(); from.push(n);
        }
      }
    }
    return { seconds: worst(), groups: groups.filter((g) => g.length).map((g) => ({ own: suites.order.filter((n) => g.includes(n)), run: withNeeds(g, suites, skip), seconds: time(g) })) };
  };
  const tries = [];
  for (let k = 1; k <= Math.min(jobs, names.length); k++) tries.push(share(k));
  const best = Math.min(...tries.map((t) => t.seconds));
  return tries.find((t) => t.seconds <= best + 4);
}

module.exports = { readSuites, withNeeds, readTimings, saveTimings, plan };
