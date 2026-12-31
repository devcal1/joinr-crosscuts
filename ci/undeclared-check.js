#!/usr/bin/env node
// Finds names that are used but never declared: a mistake that only shows when someone presses the button
// that runs the line. CI runs it before the image is built:
//
//   node ci/undeclared-check.js [app folder]      (default crosscuts/app)
//
// Pages: each page's scripts are checked together, inline ones included, so a name must come from a script
// that page loads (a top-level declaration, or window.name = ...). vendor/ is not read. Server: server.js,
// lib/, routes/ and db/, each file on its own. Prints file:line for each name and exits 1.
//
// A new browser or Node global is not a mistake: add it to the lists below. "name", "event", "status" and the
// like are left out on purpose, because using one of those by accident is the usual mistake.
//
// The parser is the acorn inside Node, so there is nothing to install. It needs a flag, so the script starts
// itself again with it. If a later Node no longer has it, this fails and says so.
"use strict";
const fs = require("fs");
const path = require("path");

const FLAG = "--expose-internals";
if (!process.execArgv.includes(FLAG)) {
  const r = require("child_process").spawnSync(process.execPath, [FLAG, __filename, ...process.argv.slice(2)], { stdio: "inherit" });
  if (r.error) console.error("undeclared-check: could not start: " + r.error.message);
  process.exit(r.status === null ? 2 : r.status);
}
let acorn;
try {
  acorn = require("internal/deps/acorn/acorn/dist/acorn");
  acorn.parse("let a = 1", { ecmaVersion: "latest" });
} catch (e) {
  console.error(`undeclared-check: this Node (${process.version}) has no built-in acorn parser, so nothing was checked (${e.message})`);
  process.exit(2);
}

const APP = path.resolve(process.argv[2] || path.join(__dirname, "..", "crosscuts", "app"));
const PUBLIC = path.join(APP, "public");

const words = (s) => s.trim().split(/\s+/);
const LANGUAGE = words(`
  Array ArrayBuffer BigInt Boolean DataView Date Error Function Infinity Intl JSON Map Math NaN Number Object
  Promise Proxy RangeError ReferenceError Reflect RegExp Set String Symbol SyntaxError TypeError Uint8Array
  Uint8ClampedArray Uint16Array Uint32Array Int32Array Float32Array Float64Array WeakMap WeakRef WeakSet arguments
  decodeURIComponent decodeURI encodeURIComponent encodeURI globalThis isFinite isNaN parseFloat parseInt undefined`);
const BOTH = words(`
  AbortController AbortSignal Blob Event EventTarget File FormData Headers Request Response TextDecoder TextEncoder
  URL URLSearchParams WebSocket atob btoa clearInterval clearTimeout console crypto fetch performance queueMicrotask
  setInterval setTimeout structuredClone`);
const BROWSER = words(`
  CSS CustomEvent DOMParser DataTransfer Element EventSource FileReader HTMLElement HTMLInputElement Image
  IntersectionObserver MutationObserver Node Option ResizeObserver XMLHttpRequest addEventListener alert
  cancelAnimationFrame confirm createImageBitmap document getComputedStyle history innerHeight innerWidth localStorage location matchMedia
  navigator prompt removeEventListener requestAnimationFrame scrollBy scrollTo scrollX
  scrollY sessionStorage window`);
const NODE = words("Buffer __dirname __filename clearImmediate exports module process require setImmediate");

// What the libraries in vendor/ declare.
const VENDOR = { "vendor/fuse.min.js": ["Fuse"] };
// Scripts the server or another script adds, not written in the page: lib/statics.js, shell/shell.js, lib/remote.js.
const EVERY_PAGE = ["shell/page.js"];
const WITH_SHELL = ["shell/busy.js", "shell/agent-panel.js"];
const ADDED = { "search.html": ["photosaway.js", "shell/shell.js"] };

// ---------------------------------------------------------------- one script

// The names a declaration's left side makes.
function names(p, out) {
  if (!p) return;
  if (p.type === "Identifier") out.add(p.name);
  else if (p.type === "ObjectPattern") for (const x of p.properties) names(x.type === "RestElement" ? x.argument : x.value, out);
  else if (p.type === "ArrayPattern") for (const x of p.elements) names(x, out);
  else if (p.type === "AssignmentPattern") names(p.left, out);
  else if (p.type === "RestElement") names(p.argument, out);
}
function children(n) {
  const out = [];
  for (const k of Object.keys(n)) {
    // Names that are not variables: a.name, {name: 1}, a class's name() {}, and labels.
    if (!n.computed && ((k === "property" && n.type === "MemberExpression") || (k === "key" && /^(Property|MethodDefinition|PropertyDefinition)$/.test(n.type)))) continue;
    if (k === "label" || n.type === "MetaProperty") continue;
    const v = n[k];
    if (Array.isArray(v)) { for (const x of v) if (x && typeof x.type === "string") out.push(x); }
    else if (v && typeof v.type === "string") out.push(v);
  }
  return out;
}
const isFunction = (n) => /^(FunctionDeclaration|FunctionExpression|ArrowFunctionExpression)$/.test(n.type);

// The var names of a function (or a whole script), which reach it from any block inside.
function vars(n, out) {
  for (const c of children(n)) {
    if (c.type === "VariableDeclaration" && c.kind === "var") for (const d of c.declarations) names(d.id, out);
    if (!isFunction(c)) vars(c, out);
  }
  return out;
}
// The let, const, function and class names of one block.
function lexical(list, out) {
  for (const c of list) {
    if (c.type === "VariableDeclaration" && c.kind !== "var") for (const d of c.declarations) names(d.id, out);
    if ((c.type === "FunctionDeclaration" || c.type === "ClassDeclaration") && c.id) out.add(c.id.name);
  }
  return out;
}

// {declares, uses}: the names a script gives the page, and the first line of each name it needs from elsewhere.
function read(code, firstLine) {
  const tree = acorn.parse(code, { ecmaVersion: "latest", sourceType: "script", locations: true, allowHashBang: true });
  const declares = lexical(tree.body, vars(tree, new Set()));
  const uses = new Map();
  const tested = new Set(); // typeof name: the script copes without it
  const visit = (n, scopes) => {
    if (n.type === "Identifier") {
      if (!uses.has(n.name) && !scopes.some((s) => s.has(n.name))) uses.set(n.name, n.loc.start.line + firstLine - 1);
      return;
    }
    if (n.type === "UnaryExpression" && n.operator === "typeof" && n.argument.type === "Identifier") {
      tested.add(n.argument.name);
      return;
    }
    if (n.type === "AssignmentExpression" && n.left.type === "MemberExpression" && !n.left.computed
      && n.left.object.type === "Identifier" && /^(window|globalThis)$/.test(n.left.object.name)) declares.add(n.left.property.name);
    let own = null;
    if (isFunction(n)) {
      own = new Set();
      for (const p of n.params) names(p, own);
      if (n.type === "FunctionExpression" && n.id) own.add(n.id.name);
      vars(n, own);
    } else if (n.type === "BlockStatement" || n.type === "StaticBlock") own = lexical(n.body, new Set());
    else if (n.type === "SwitchStatement") own = lexical(n.cases.flatMap((c) => c.consequent), new Set());
    else if (n.type === "ForStatement" && n.init) own = lexical([n.init], new Set());
    else if (n.type === "ForInStatement" || n.type === "ForOfStatement") own = lexical([n.left], new Set());
    else if (n.type === "CatchClause") names(n.param, (own = new Set()));
    else if (n.type === "ClassExpression" && n.id) own = new Set([n.id.name]);
    const inner = own ? [...scopes, own] : scopes;
    for (const c of children(n)) visit(c, inner);
  };
  visit(tree, [declares]);
  for (const name of tested) uses.delete(name);
  return { declares, uses };
}

// ---------------------------------------------------------------- the files

const problems = new Map(); // "file:line name" -> the pages it goes wrong on
const cache = new Map();
let scripts = 0;
const rel = (f) => path.relative(APP, f).split(path.sep).join("/");

function readFile(file) {
  if (!cache.has(file)) cache.set(file, attempt(rel(file), fs.readFileSync(file, "utf8"), 1));
  return cache.get(file);
}
function attempt(label, code, firstLine) {
  scripts++;
  try {
    return { label, ...read(code, firstLine) };
  } catch (e) {
    problems.set(`${label}:${(e.loc ? e.loc.line : 1) + firstLine - 1} does not parse: ${e.message}`, []);
    return { label, declares: new Set(), uses: new Map() };
  }
}
function check(script, known, page) {
  for (const [name, line] of script.uses) {
    if (known.has(name)) continue;
    const key = `${script.label}:${line} ${name} is not declared`;
    if (!problems.has(key)) problems.set(key, []);
    if (page) problems.get(key).push(page);
  }
}
function filesIn(dir, ext) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((f) => {
    const p = path.join(dir, f.name);
    if (f.isDirectory()) return f.name === "vendor" || f.name === "node_modules" ? [] : filesIn(p, ext);
    return f.name.endsWith(ext) ? [p] : [];
  });
}

const loaded = new Set();
const htmlFiles = filesIn(PUBLIC, ".html");
for (const html of htmlFiles) {
  const page = path.relative(PUBLIC, html).split(path.sep).join("/");
  const text = fs.readFileSync(html, "utf8").replace(/<!--[\s\S]*?-->/g, (c) => c.replace(/[^\n]/g, " "));
  const srcs = new Set([...EVERY_PAGE, ...(ADDED[page] || [])]);
  const here = [];
  const known = new Set([...LANGUAGE, ...BOTH, ...BROWSER]);
  for (const m of text.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const src = /\ssrc="([^"]+)"/i.exec(m[1]);
    const type = /\stype="([^"]+)"/i.exec(m[1]);
    if (src) srcs.add(src[1].replace(/[?#].*$/, "").replace(/^\//, ""));
    else if (!type || /javascript/i.test(type[1])) here.push(attempt("public/" + page, m[2], text.slice(0, m.index + m[0].indexOf(">")).split("\n").length));
  }
  if (srcs.has("shell/shell.js")) for (const s of WITH_SHELL) srcs.add(s);
  for (const src of srcs) {
    if (src.startsWith("vendor/")) {
      if (!VENDOR[src]) problems.set(`public/${page}:1 loads ${src}, which ci/undeclared-check.js does not know: add what it declares to VENDOR`, []);
      for (const n of VENDOR[src] || []) known.add(n);
      continue;
    }
    const file = path.join(PUBLIC, src);
    if (!fs.existsSync(file)) { problems.set(`public/${page}:1 loads ${src}, which is not there`, []); continue; }
    loaded.add(file);
    here.push(readFile(file));
  }
  for (const s of here) for (const n of s.declares) known.add(n);
  for (const s of here) check(s, known, page);
}
// A script no page names is checked on its own.
for (const file of filesIn(PUBLIC, ".js")) {
  if (!loaded.has(file)) check(readFile(file), new Set([...LANGUAGE, ...BOTH, ...BROWSER]), null);
}

const server = [path.join(APP, "server.js"), ...["lib", "routes", "db"].flatMap((d) => filesIn(path.join(APP, d), ".js"))];
const serverKnown = new Set([...LANGUAGE, ...BOTH, ...NODE]);
for (const file of server) check(readFile(file), serverKnown, null);

if (!htmlFiles.length || server.length < 2) {
  console.error(`undeclared-check: no pages or no server files under ${APP}`);
  process.exit(2);
}
if (problems.size) {
  for (const [what, pages] of problems) console.error(what + (pages.length ? ` (on ${pages.slice(0, 3).join(", ")}${pages.length > 3 ? ` and ${pages.length - 3} more` : ""})` : ""));
  console.error(`undeclared-check: ${problems.size} to fix`);
  process.exit(1);
}
console.log(`undeclared-check: ok (${htmlFiles.length} pages, ${scripts} scripts)`);
