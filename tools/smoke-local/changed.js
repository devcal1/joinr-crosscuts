"use strict";
// --changed: which suites the changed files matter to. Read from the source, never from a stored list:
//   app file -> the modules that require it -> the route files -> their /api paths -> the suites that ask
//   for one of those paths (or require the module, or name the page).
// It leans to running too much: a file every request goes through, or one it can't place, runs
// everything. What it cannot see is one feature's data changing another's, so run all before a release.
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const slash = (p) => p.replace(/\\/g, "/");
const read = (p) => fs.readFileSync(p, "utf8");
function walk(dir, skip = () => false) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return skip(e.name) ? [] : e.isDirectory() ? walk(p, skip) : [p];
  });
}

function changedFiles(repo, base) {
  const git = (...a) => execFileSync("git", ["-c", "core.quotepath=off", ...a], { cwd: repo, encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "pipe"] });
  const names = (s) => s.split("\n").filter(Boolean);
  let from;
  try { from = git("merge-base", base || "origin/main", "HEAD").trim(); } catch { throw new Error(`--changed: git doesn't know ${base || "origin/main"}`); }
  // --no-renames: a moved file counts under both names. The diff is against the working folder.
  const files = [...new Set([...names(git("diff", "--name-only", "--no-renames", from)), ...names(git("ls-files", "--others", "--exclude-standard"))])].sort();
  const versionOnly = (f) => {
    const lines = git("diff", "-U0", from, "--", f).split("\n").filter((l) => /^[+-](?![+-]{2} )/.test(l));
    return lines.length > 0 && lines.every((l) => /^[+-]\s*"version": "[\d.]+",?\s*$/.test(l));
  };
  return { from, files, versionOnly };
}

// ---------------------------------------------------------------- the app ---

function readApp(app) {
  const files = walk(app, (n) => ["node_modules", "data", "uploads"].includes(n)).map((p) => slash(path.relative(app, p)));
  const text = {}, uses = {}; // file -> the app files it requires (or, for a page, loads)
  for (const f of files) if (/\.(js|html|css)$/.test(f)) text[f] = read(path.join(app, f));
  const has = new Set(files);
  const resolve = (from, spec) => {
    const p = path.posix.normalize(path.posix.join(path.posix.dirname(from), spec));
    return [p, p + ".js", p + "/index.js"].find((x) => has.has(x));
  };
  const required = (f, t) => [...t.matchAll(/\brequire\(\s*["'](\.[^"']*)["']\s*\)/g)].map((m) => resolve(f, m[1])).filter(Boolean);
  for (const f of files) {
    const t = text[f];
    if (t === undefined) { uses[f] = []; continue; }
    if (!f.startsWith("public/")) { uses[f] = required(f, t); continue; }
    // A page or its script loads scripts and stylesheets by a quoted address. (Other pages are links.)
    const named = new Set([...t.matchAll(/["'`]\/?((?:[\w-]+\/)*[\w.-]+\.(?:js|css))(?=["'`?])/g)].map((m) => "public/" + m[1]));
    uses[f] = [...named].filter((o) => o !== f && has.has(o));
  }
  // The pages the PDF maker opens in a real browser, and all they load.
  const printed = closure([...(text["lib/pdfrender.js"] || "").matchAll(/"([\w-]+\.html)"/g)].map((m) => "public/" + m[1]).filter((p) => has.has(p)), uses);

  // What every request goes through: server.js up to its routers, and all that needs.
  const server = text["server.js"], cut = server.indexOf("const routers = [");
  if (cut < 0) throw new Error("tools/smoke-local/changed.js: 'const routers = [' not found in server.js");
  const shared = closure(required("server.js", server.slice(0, cut)), uses);
  // "/api/x/:id" -> the route file that declares it.
  const routes = [];
  for (const f of files.filter((x) => /^routes\/.*\.js$/.test(x))) {
    const prefix = /defineRoutes\(\s*["']([^"']*)["']/.exec(text[f]);
    const paths = [...text[f].matchAll(/\b\w+\s*\.(?:get|post|put|patch|delete)\(\s*(["'`])(\/?[^"'`]*)\1/g)].map((m) => m[2]);
    // Paths made in a loop or by a helper aren't all readable: the whole prefix then counts as this file's.
    const open = !prefix || !paths.length || /\.(?:get|post|put|patch|delete)\(\s*(?:[a-zA-Z_`]|["'][^"']*["']\s*\+)[^)\n]*,\s*(?:["'\[A-Z])/.test(text[f]);
    for (const p of paths) routes.push({ file: f, parts: split((prefix ? prefix[1] : "") + p) });
    if (open) routes.push({ file: f, parts: split(prefix ? prefix[1] : "/api"), open: true });
  }
  return { files, has, text, uses, shared, routes, printed };
}

function closure(start, uses) {
  const seen = new Set(start);
  for (const f of seen) for (const u of uses[f] || []) seen.add(u);
  return seen;
}

const split = (p) => p.split("/").filter(Boolean);
const wild = (s) => s[0] === ":" || /[$*`]/.test(s);

// Can a request for `ref` reach `route`? A variable matches anything; a ref whose end isn't known
// (open) also matches everything below it.
function reaches(ref, route) {
  const a = ref.parts, b = route.parts;
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (!wild(a[i]) && !wild(b[i]) && a[i] !== b[i]) return false;
  return a.length === b.length || (a.length < b.length && ref.open) || (a.length > b.length && Boolean(route.open));
}

// -------------------------------------------------------------- the suites ---

// What a piece of suite script refers to: /api paths, app modules, page and script names, ci scripts.
function refsOf(script) {
  const text = script.replace(/^\s*#.*$/gm, "");
  const paths = [];
  for (const m of text.matchAll(/\/api(?:\/(?:\$\{[^}]*\}|[^\s"'`?#|;,)\\<>])*)?/g)) {
    const after = text.slice(m.index + m[0].length, m.index + m[0].length + 2);
    const parts = split(m[0]), last = parts[parts.length - 1];
    // Known to end here only at a closing quote, a space or a "?", and not in a variable a caller fills.
    const ends = /^(?:["'](?:[\s)]|$)|[?\s])/.test(after) && !/\$\{?[a-z\d_]/.test(last) && !m[0].endsWith("/");
    const assigned = /\w=["']?$/.test(text.slice(Math.max(0, m.index - 40), m.index).replace(/\$\{?\w+\}?["']?$/, ""));
    paths.push({ parts, open: !ends || assigned });
  }
  const modules = [...text.matchAll(/\/app\/((?:lib|db|routes|public)(?:\/[\w.-]+)*)/g)].map((m) => m[1]);
  const names = new Set([...text.matchAll(/[\w-]+\.(?:html|css|js|webmanifest|svg|png)\b/g)].map((m) => m[0]));
  return { paths, modules, names, quoted: new Set([...text.matchAll(/["']([\w-]+)(?:\.js)?["']/g)].map((m) => m[1])) };
}

function readSuiteRefs(ci, suites, app) {
  const main = read(path.join(ci, "smoke.sh")), scripts = {};
  for (const n of suites.order) scripts[n] = read(path.join(ci, `smoke-${n}.sh`));
  // Every function, whichever file has it: a suite is taken to do what the functions it names do.
  const FUNCTION = /^([a-z_]\w*)\(\) \{(?:([^\n]*)\}[ \t]*(?:#[^\n]*)?$|[^\n]*\n([\s\S]*?)^\})/gm, functions = {};
  for (const t of [main, ...Object.values(scripts)]) for (const m of t.matchAll(FUNCTION)) functions[m[1]] = `${functions[m[1]] || ""}\n${m[2] ?? m[3]}`;
  // The set-up is smoke.sh without its functions, and the setup_ functions it calls by name from SUITES.
  const setup = main.replace(FUNCTION, "") + Object.keys(functions).filter((f) => f.startsWith("setup_")).join("\n");
  const ciScripts = fs.readdirSync(ci).filter((f) => f.endsWith(".js"));
  const out = {};
  for (const [name, own] of [["@setup", setup], ...Object.entries(scripts)]) {
    let text = own;
    const seen = new Set();
    for (let grew = true; grew;) {
      grew = false;
      for (const w of new Set(text.match(/\b[a-z_]\w*\b/g))) if (Object.hasOwn(functions, w) && !seen.has(w)) { seen.add(w); text += "\n" + functions[w]; grew = true; }
    }
    const r = refsOf(text);
    // "/$PAGE.html" in a loop: any page or script the text names without its ending may be meant.
    for (const [, ext] of text.matchAll(/\$\{?\w+\}?\.(html|css|js)\b/g)) {
      for (const f of app.files) if (f.startsWith("public/") && f.endsWith("." + ext) && new RegExp(`\\b${path.posix.basename(f, "." + ext)}\\b`).test(text)) r.names.add(path.posix.basename(f));
    }
    r.ci = ciScripts.filter((f) => r.names.has(f));
    const direct = new Set(r.modules.flatMap((m) => app.files.filter((f) => f === m || f === m + ".js" || f === m + "/index.js")));
    for (const f of r.ci.filter((x) => !x.startsWith("fake-"))) { // a check script requires app modules by name
      const q = refsOf(read(path.join(ci, f)).replace(/^\s*\/\/.*$/gm, "")).quoted;
      for (const a of app.files) if (/^(lib|db|public)\/.*\.js$/.test(a) && (q.has(path.posix.basename(a, ".js")) || (a.endsWith("/index.js") && q.has(a.split("/").slice(-2)[0])))) direct.add(a);
    }
    const everyRoute = name !== "@setup" && r.paths.some((p) => p.parts.join("/") === "api/meta/routes");
    const files = new Set(direct);
    for (const route of app.routes) if (everyRoute || r.paths.some((p) => reaches(p, route))) files.add(route.file);
    const code = closure([...files], app.uses);
    if (/pdf/i.test(text)) for (const f of app.printed) code.add(f);
    out[name] = { ...r, code };
  }
  return out;
}

// ------------------------------------------------------------- the answer ---

module.exports = function changed({ repo, app: appDir, ci, base, suites, without = [], files: given }) {
  const git = given ? { files: given, versionOnly: () => false } : changedFiles(repo, base);
  const app = readApp(appDir), refs = readSuiteRefs(ci, suites, app);
  const chosen = new Map(), everything = [], nothing = [], lines = [];
  const add = (file, names, why) => {
    lines.push(`  ${file}: ${why}${names.length ? `: ${names.join(" ")}` : ""}`);
    for (const n of names) chosen.set(n, true);
  };
  const all = (file, why) => everything.push(`  ${file}: ${why}`);
  const loadedBy = {};
  for (const [f, us] of Object.entries(app.uses)) for (const u of us) (loadedBy[u] ||= []).push(f);
  const always = ["statics", "theme"].filter((n) => suites.order.includes(n)); // these go over the whole public folder

  for (const file of git.files) {
    let m;
    if ((m = /^ci\/smoke-([\w-]+)\.sh$/.exec(file))) {
      if (!suites.order.includes(m[1])) all(file, "a suite that is gone");
      else add(file, suites.order.filter((n) => n === m[1] || (suites.needs[n] || []).includes(m[1])), "the suite and those that need it");
    } else if (/^ci\/[\w-]+\.js$/.test(file)) {
      const names = suites.order.filter((n) => refs[n].ci.includes(path.basename(file)));
      if (names.length) add(file, names, "used by"); else nothing.push(file);
    } else if (file.startsWith("ci/")) all(file, "shared by every suite");
    else if (/^tools\/(smoke-local\/|dev-env\.js|dev-sqlite-shim\.js)/.test(file)) all(file, "the runner itself");
    else if (!file.startsWith("crosscuts/app/")) nothing.push(file); // never copied into a run
    else {
      const f = file.slice("crosscuts/app/".length);
      if (/^package(-lock)?\.json$/.test(f)) {
        if (git.versionOnly(file)) add(file, ["statics"], "only the version, which the set-up checks; run with");
        else all(file, "more than the version changed");
      } else if (!app.has.has(f)) all(file, "deleted or moved");
      else if (f.startsWith("db/")) all(file, "the database");
      else if (f === "server.js" || app.shared.has(f)) all(file, "used by code that every request goes through");
      else if (f.startsWith("public/")) {
        const users = new Set([f]);
        for (const u of users) for (const x of loadedBy[u] || []) users.add(x);
        const pages = [...users].filter((u) => u.endsWith(".html"));
        if (f.startsWith("public/shell/") || (!f.endsWith(".html") && pages.length > 20)) { all(file, `loaded by ${pages.length || "all"} pages`); continue; }
        const names = suites.order.filter((n) => always.includes(n) || refs[n].code.has(f) || [...users].some((u) => refs[n].names.has(path.posix.basename(u))));
        add(file, names, pages.length ? `on ${pages.length > 3 ? pages.length + " pages" : pages.map((p) => p.slice(7)).join(", ")}` : "a public file");
      } else {
        const names = suites.order.filter((n) => refs[n].code.has(f));
        if (names.length) add(file, names, "reached by"); else if (refs["@setup"].code.has(f)) add(file, ["statics"], "covered by the set-up; run with"); else all(file, "no suite found for it");
      }
    }
  }

  const out = [`smoke-local --changed: ${git.files.length} file${git.files.length === 1 ? "" : "s"} changed${given ? "" : ` since ${git.from.slice(0, 7)} (${base || "origin/main"}), uncommitted ones included`}`];
  if (nothing.length) out.push(`  no part in any suite: ${nothing.length > 6 ? `${nothing.slice(0, 6).join(" ")} and ${nothing.length - 6} more` : nothing.join(" ")}`);
  if (everything.length) return { all: true, names: suites.order, text: [...out, ...everything, "-> every suite"].join("\n") };
  const names = suites.order.filter((n) => chosen.has(n) && !without.includes(n));
  const left = without.filter((n) => chosen.has(n));
  if (left.length) lines.push(`  left out (${left.join(" ")}): it matters here, but it doesn't run in this one; CI runs it`);
  out.push(...lines, names.length ? `-> ${names.length} of ${suites.order.length} suites: ${names.join(" ")}` : "-> nothing to run");
  return { all: false, names, text: out.join("\n") };
};
module.exports.readApp = readApp;
module.exports.readSuiteRefs = readSuiteRefs;
