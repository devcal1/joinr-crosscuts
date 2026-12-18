#!/usr/bin/env node
// The part of jq the smoke suites use, for a PC without jq. It throws on anything it doesn't know,
// so an unsupported filter can't pass by accident. Used two ways: as a command (bin/jq, slow mode)
// and in process by run.js (fast mode). CI uses the real jq.
"use strict";
const fs = require("fs");

// ---------------------------------------------------------------- lexer ---
function lex(src) {
  const toks = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === "#") { while (i < src.length && src[i] !== "\n") i++; continue; }
    if (c === '"') {
      let j = i + 1, s = "";
      const parts = [];
      while (src[j] !== '"') {
        if (j >= src.length) throw new Error("unterminated string");
        if (src[j] === "\\") {
          const n = src[j + 1];
          if (n === "(") {
            // find the matching paren, skipping nested strings
            let k = j + 2, depth = 1, inStr = false;
            while (k < src.length && depth > 0) {
              const ch = src[k];
              if (inStr) { if (ch === "\\") k++; else if (ch === '"') inStr = false; }
              else if (ch === '"') inStr = true;
              else if (ch === "(") depth++;
              else if (ch === ")") depth--;
              k++;
            }
            parts.push(s); s = "";
            parts.push({ src: src.slice(j + 2, k - 1) });
            j = k;
            continue;
          }
          if (n === "u" && /^[0-9a-fA-F]{4}$/.test(src.slice(j + 2, j + 6))) { // fix9: \uXXXX as real jq
            s += String.fromCharCode(parseInt(src.slice(j + 2, j + 6), 16));
            j += 6;
            continue;
          }
          s += { n: "\n", t: "\t", r: "\r", '"': '"', "\\": "\\", "/": "/" }[n] ?? (() => { throw new Error("escape " + n); })();
          j += 2;
        } else s += src[j++];
      }
      if (parts.length) { parts.push(s); toks.push({ t: "interp", parts }); }
      else toks.push({ t: "str", v: s });
      i = j + 1;
      continue;
    }
    if (/[0-9]/.test(c)) {
      let j = i;
      while (j < src.length && /[0-9.]/.test(src[j])) j++;
      toks.push({ t: "num", v: Number(src.slice(i, j)) });
      i = j;
      continue;
    }
    if (c === "@") {
      let j = i + 1;
      while (j < src.length && /[A-Za-z0-9_]/.test(src[j])) j++;
      toks.push({ t: "fmt", v: src.slice(i + 1, j) });
      i = j;
      continue;
    }
    if (c === "$") {
      let j = i + 1;
      while (j < src.length && /[A-Za-z0-9_]/.test(src[j])) j++;
      toks.push({ t: "var", v: src.slice(i + 1, j) });
      i = j;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      let j = i;
      while (j < src.length && /[A-Za-z0-9_]/.test(src[j])) j++;
      toks.push({ t: "id", v: src.slice(i, j) });
      i = j;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (two === "..") { toks.push({ t: "id", v: "recurse" }); i += 2; continue; }
    if (["==", "!=", ">=", "<=", "//", "|="].includes(two)) { toks.push({ t: "op", v: two }); i += 2; continue; }
    if ("|,.[](){}:;<>+-*/=".includes(c)) { toks.push({ t: "op", v: c }); i++; continue; }
    throw new Error("bad char " + c);
  }
  return toks;
}

// --------------------------------------------------------------- parser ---
function parse(src) {
  const toks = lex(src);
  let p = 0;
  const peek = () => toks[p];
  const isOp = (v) => peek() && peek().t === "op" && peek().v === v;
  const isId = (v) => peek() && peek().t === "id" && peek().v === v;
  const eat = (v) => { if (!isOp(v)) throw new Error(`expected ${v} at ${p}: ${JSON.stringify(peek())}`); p++; };

  function pipe() {
    const l = comma();
    if (isId("as")) {
      p++;
      const v = peek();
      if (!v || v.t !== "var") throw new Error("expected $name after as");
      p++;
      eat("|");
      return { k: "as", src: l, name: v.v, body: pipe() };
    }
    if (isOp("|")) { p++; return { k: "pipe", l, r: pipe() }; }
    return l;
  }
  function comma() {
    let l = alt();
    while (isOp(",")) { p++; l = { k: "comma", l, r: alt() }; }
    return l;
  }
  function alt() {
    let l = assign();
    while (isOp("//")) { p++; l = { k: "alt", l, r: assign() }; }
    return l;
  }
  function assign() {
    const l = or();
    if (isOp("=")) { p++; return { k: "assign", path: l, rhs: or() }; }
    if (isOp("|=")) { p++; return { k: "update", path: l, f: or() }; }
    return l;
  }
  function or() {
    let l = and();
    while (isId("or")) { p++; l = { k: "or", l, r: and() }; }
    return l;
  }
  function and() {
    let l = cmp();
    while (isId("and")) { p++; l = { k: "and", l, r: cmp() }; }
    return l;
  }
  function cmp() {
    const l = add();
    for (const op of ["==", "!=", ">=", "<=", ">", "<"]) {
      if (isOp(op)) { p++; return { k: "cmp", op, l, r: add() }; }
    }
    return l;
  }
  function add() {
    let l = mul();
    while (isOp("+") || isOp("-")) { const op = toks[p++].v; l = { k: "arith", op, l, r: mul() }; }
    return l;
  }
  function mul() {
    let l = postfix();
    while (isOp("*") || isOp("/")) { const op = toks[p++].v; l = { k: "mul", op, l, r: postfix() }; }
    return l;
  }
  function suffixes(node) {
    for (;;) {
      if (isOp(".") && toks[p + 1] && toks[p + 1].t === "id" ) {
        p++;
        node = { k: "pipe", l: node, r: { k: "field", name: toks[p++].v } };
      } else if (isOp(".") && toks[p + 1] && toks[p + 1].t === "op" && toks[p + 1].v === "[") {
        p++;
      } else if (isOp("[")) {
        p++;
        if (isOp("]")) { p++; node = { k: "pipe", l: node, r: { k: "iter" } }; continue; }
        const idx = pipe();
        eat("]");
        node = { k: "idxof", base: node, idx };
      } else return node;
    }
  }
  function postfix() {
    return suffixes(term());
  }
  function term() {
    const t = peek();
    if (!t) throw new Error("unexpected end");
    if (t.t === "num") { p++; return { k: "lit", v: t.v }; }
    if (t.t === "str") { p++; return { k: "lit", v: t.v }; }
    if (t.t === "interp") { p++; return { k: "interp", parts: t.parts.map((x) => (typeof x === "string" ? x : parse(x.src))) }; }
    if (t.t === "var") { p++; return { k: "var", name: t.v }; }
    if (t.t === "fmt") { p++; return { k: "fmt", name: t.v }; }
    if (t.t === "op" && t.v === "-") { p++; const e = postfix(); return { k: "neg", e }; }
    if (t.t === "op" && t.v === ".") {
      p++;
      if (peek() && peek().t === "id" && !(peek().v === "as" && toks[p + 1] && toks[p + 1].t === "var")) return { k: "field", name: toks[p++].v };
      if (peek() && peek().t === "str") return { k: "field", name: toks[p++].v };
      return { k: "identity" };
    }
    if (t.t === "op" && t.v === "(") { p++; const e = pipe(); eat(")"); return e; }
    if (t.t === "op" && t.v === "[") {
      p++;
      if (isOp("]")) { p++; return { k: "lit", v: [] }; }
      const e = pipe(); eat("]"); return { k: "collect", e };
    }
    if (t.t === "op" && t.v === "{") {
      p++;
      const entries = [];
      while (!isOp("}")) {
        let key;
        if (peek().t === "id" || peek().t === "str") key = { k: "lit", v: toks[p++].v };
        else if (peek().t === "var") { const n = toks[p++].v; entries.push({ key: { k: "lit", v: n }, val: { k: "var", name: n } }); if (isOp(",")) p++; continue; }
        else if (isOp("(")) { p++; key = pipe(); eat(")"); }
        else throw new Error("object key " + JSON.stringify(peek()));
        let val;
        if (isOp(":")) { p++; val = alt(); } else val = { k: "field", name: key.v };
        entries.push({ key, val });
        if (isOp(",")) p++;
      }
      eat("}");
      return { k: "obj", entries };
    }
    if (t.t === "id") {
      p++;
      const name = t.v;
      if (name === "true") return { k: "lit", v: true };
      if (name === "false") return { k: "lit", v: false };
      if (name === "null") return { k: "lit", v: null };
      if (name === "if") {
        const cond = pipe();
        if (!isId("then")) throw new Error("expected then"); p++;
        const a = pipe();
        const branches = [[cond, a]];
        let other = null;
        for (;;) {
          if (isId("elif")) { p++; const c = pipe(); if (!isId("then")) throw new Error("expected then"); p++; branches.push([c, pipe()]); continue; }
          if (isId("else")) { p++; other = pipe(); }
          if (!isId("end")) throw new Error("expected end"); p++;
          break;
        }
        return { k: "if", branches, other };
      }
      const args = [];
      if (isOp("(")) {
        p++;
        args.push(pipe());
        while (peek() && peek().t === "op" && peek().v === ";") { p++; args.push(pipe()); }
        eat(")");
      }
      return { k: "call", name, args };
    }
    throw new Error("unexpected token " + JSON.stringify(t));
  }
  const ast = pipe();
  if (p !== toks.length) throw new Error("trailing tokens at " + p + ": " + JSON.stringify(toks.slice(p)));
  return ast;
}

// ------------------------------------------------------------- semantics ---
const typeOf = (v) => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);
const truthy = (v) => v !== false && v !== null;
const ORDER = { null: 0, boolean: 1, number: 3, string: 4, array: 5, object: 6 };
function rank(v) { return v === false ? 1 : v === true ? 2 : ORDER[typeOf(v)]; }
function compare(a, b) {
  const ra = rank(a), rb = rank(b);
  if (ra !== rb) return ra - rb;
  const t = typeOf(a);
  if (t === "number") return a - b;
  if (t === "string") return a < b ? -1 : a > b ? 1 : 0;
  if (t === "array") {
    for (let i = 0; i < Math.min(a.length, b.length); i++) { const c = compare(a[i], b[i]); if (c) return c; }
    return a.length - b.length;
  }
  if (t === "object") {
    const ka = Object.keys(a).sort(), kb = Object.keys(b).sort();
    const c = compare(ka, kb); if (c) return c;
    for (const k of ka) { const d = compare(a[k], b[k]); if (d) return d; }
    return 0;
  }
  return 0;
}
const eq = (a, b) => compare(a, b) === 0;
function contains(a, b) {
  const t = typeOf(a);
  if (t !== typeOf(b)) throw new Error(`${t} and ${typeOf(b)} cannot have their containment checked`);
  if (t === "string") return a.includes(b);
  if (t === "array") return b.every((x) => a.some((y) => contains(y, x)));
  if (t === "object") return Object.keys(b).every((k) => k in a && contains(a[k], b[k]));
  return eq(a, b);
}

function ev(n, input, env) {
  switch (n.k) {
    case "identity": return [input];
    case "lit": return [n.v];
    case "var": if (!(n.name in env)) throw new Error("$" + n.name + " is not defined"); return [env[n.name]];
    case "field": {
      if (input === null) return [null];
      if (typeOf(input) !== "object") throw new Error(`Cannot index ${typeOf(input)} with "${n.name}"`);
      return [n.name in input ? input[n.name] : null];
    }
    case "iter": {
      if (Array.isArray(input)) return input.slice();
      if (typeOf(input) === "object") return Object.values(input);
      throw new Error(`Cannot iterate over ${typeOf(input)}`);
    }
    case "index": {
      const out = [];
      for (const i of ev(n.idx, input, env)) {
        if (input === null) { out.push(null); continue; }
        if (typeof i === "number") {
          if (!Array.isArray(input)) throw new Error(`Cannot index ${typeOf(input)} with number`);
          const j = i < 0 ? input.length + i : i;
          out.push(j in input ? input[j] : null);
        } else if (typeof i === "string") {
          if (typeOf(input) !== "object") throw new Error(`Cannot index ${typeOf(input)} with string`);
          out.push(i in input ? input[i] : null);
        } else throw new Error("bad index");
      }
      return out;
    }
    case "pipe": return ev(n.l, input, env).flatMap((x) => ev(n.r, x, env));
    case "comma": return [...ev(n.l, input, env), ...ev(n.r, input, env)];
    case "collect": return [ev(n.e, input, env)];
    case "neg": return ev(n.e, input, env).map((x) => -x);
    case "alt": {
      const l = (() => { try { return ev(n.l, input, env).filter(truthy); } catch { return []; } })();
      return l.length ? l : ev(n.r, input, env);
    }
    case "and": {
      const out = [];
      for (const l of ev(n.l, input, env)) {
        if (!truthy(l)) { out.push(false); continue; }
        for (const r of ev(n.r, input, env)) out.push(truthy(r));
      }
      return out;
    }
    case "or": {
      const out = [];
      for (const l of ev(n.l, input, env)) {
        if (truthy(l)) { out.push(true); continue; }
        for (const r of ev(n.r, input, env)) out.push(truthy(r));
      }
      return out;
    }
    case "cmp": {
      const out = [];
      for (const r of ev(n.r, input, env)) for (const l of ev(n.l, input, env)) {
        const c = compare(l, r);
        out.push({ "==": c === 0, "!=": c !== 0, ">": c > 0, "<": c < 0, ">=": c >= 0, "<=": c <= 0 }[n.op]);
      }
      return out;
    }
    case "arith": {
      const out = [];
      for (const r of ev(n.r, input, env)) for (const l of ev(n.l, input, env)) {
        if (n.op === "+") {
          if (l === null) out.push(r); else if (r === null) out.push(l);
          else if (typeof l === "number" && typeof r === "number") out.push(l + r);
          else if (typeof l === "string" && typeof r === "string") out.push(l + r);
          else if (Array.isArray(l) && Array.isArray(r)) out.push([...l, ...r]);
          else if (typeOf(l) === "object" && typeOf(r) === "object") out.push({ ...l, ...r });
          else throw new Error("cannot add");
        } else {
          if (typeof l === "number" && typeof r === "number") out.push(l - r);
          else if (Array.isArray(l) && Array.isArray(r)) out.push(l.filter((x) => !r.some((y) => eq(x, y))));
          else throw new Error("cannot subtract");
        }
      }
      return out;
    }
    case "obj": {
      let acc = [{}];
      for (const { key, val } of n.entries) {
        const next = [];
        for (const o of acc) for (const k of ev(key, input, env)) for (const v of ev(val, input, env)) {
          if (typeof k !== "string") throw new Error("object keys must be strings");
          next.push({ ...o, [k]: v });
        }
        acc = next;
      }
      return acc;
    }
    case "call": return call(n, input, env);
    case "idxof": {
      // jq evaluates the index expression against the original input, not the indexed value.
      const idxs = ev(n.idx, input, env);
      return ev(n.base, input, env).flatMap((b) => idxs.flatMap((i) => ev({ k: "index", idx: { k: "lit", v: i } }, b, env)));
    }
    case "assign": {
      const paths = pathsOf(n.path, input, env);
      return ev(n.rhs, input, env).map((v) => paths.reduce((acc, pth) => setPath(acc, pth, v), input));
    }
    case "update": {
      const paths = pathsOf(n.path, input, env);
      return [paths.reduce((acc, pth) => setPath(acc, pth, ev(n.f, getPath(acc, pth), env)[0]), input)];
    }
    case "as": return ev(n.src, input, env).flatMap((v) => ev(n.body, input, { ...env, [n.name]: v }));
    case "if": {
      const go = (i) => {
        if (i >= n.branches.length) return n.other ? ev(n.other, input, env) : [input];
        const [c, a] = n.branches[i];
        return ev(c, input, env).flatMap((v) => (truthy(v) ? ev(a, input, env) : go(i + 1)));
      };
      return go(0);
    }
    case "fmt": {
      const str = (x) => (typeof x === "string" ? x : JSON.stringify(x));
      switch (n.name) {
        case "text": return [str(input)];
        case "json": return [JSON.stringify(input)];
        case "uri": return [encodeURIComponent(str(input)).replace(/[!*()']/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase())];
        case "tsv": { if (!Array.isArray(input)) throw new Error("@tsv needs an array"); const BS = String.fromCharCode(92); const esc = (x) => x.split(BS).join(BS + BS).split("\t").join(BS + "t").split("\r").join(BS + "r").split("\n").join(BS + "n"); return [input.map((x) => (x === null ? "" : typeof x === "string" ? esc(x) : str(x))).join("\t")]; }
        case "csv": if (!Array.isArray(input)) throw new Error("@csv needs an array"); return [input.map((x) => (x === null ? "" : typeof x === "string" ? '"' + x.replace(/"/g, '""') + '"' : str(x))).join(",")];
        case "base64": return [Buffer.from(str(input)).toString("base64")];
      }
      throw new Error("format @" + n.name);
    }
    case "interp": {
      let acc = [""];
      for (const part of n.parts) {
        if (typeof part === "string") { acc = acc.map((a) => a + part); continue; }
        const vals = ev(part, input, env);
        const next = [];
        for (const a of acc) for (const v of vals) next.push(a + (typeof v === "string" ? v : JSON.stringify(v)));
        acc = next;
      }
      return acc;
    }
    case "mul": {
      const out = [];
      for (const r of ev(n.r, input, env)) for (const l of ev(n.l, input, env)) {
        if (n.op === "*") {
          if (typeof l === "number" && typeof r === "number") out.push(l * r);
          else if (typeof l === "string" && typeof r === "number") out.push(r > 0 ? l.repeat(Math.ceil(r)) : null);
          else if (typeof r === "string" && typeof l === "number") out.push(l > 0 ? r.repeat(Math.ceil(l)) : null);
          else throw new Error("cannot multiply");
        } else {
          if (typeof l === "number" && typeof r === "number") { if (r === 0) throw new Error("division by zero"); out.push(l / r); }
          else if (typeof l === "string" && typeof r === "string") out.push(l.split(r));
          else throw new Error("cannot divide");
        }
      }
      return out;
    }
  }
  throw new Error("node " + n.k);
}

function getPath(v, pth) { for (const k of pth) { if (v === null || v === undefined) return null; v = v[k]; } return v === undefined ? null : v; }
function setPath(v, pth, val) {
  if (!pth.length) return val;
  const [k, ...rest] = pth;
  if (typeof k === "number") { const a = Array.isArray(v) ? v.slice() : []; a[k < 0 ? a.length + k : k] = setPath(a[k], rest, val); return a; }
  const o = v && typeof v === "object" && !Array.isArray(v) ? { ...v } : {};
  o[k] = setPath(o[k], rest, val); return o;
}
function pathsOf(n, input, env) {
  switch (n.k) {
    case "identity": return [[]];
    case "field": return [[n.name]];
    case "index": return ev(n.idx, input, env).map((i) => [i]);
    case "idxof": { const out = []; const idxs = ev(n.idx, input, env); for (const a of pathsOf(n.base, input, env)) for (const i of idxs) out.push([...a, i]); return out; }
    case "iter": { const v = input; return (Array.isArray(v) ? v.map((_, i) => i) : Object.keys(v || {})).map((k) => [k]); }
    case "pipe": {
      const out = [];
      for (const a of pathsOf(n.l, input, env)) for (const b of pathsOf(n.r, getPath(input, a), env)) out.push([...a, ...b]);
      return out;
    }
  }
  throw new Error("unsupported path expression " + n.k);
}
function call(n, input, env) {
  const a = n.args;
  const one = (i = 0) => { const r = ev(a[i], input, env); if (r.length !== 1) throw new Error(n.name + ": arg not single"); return r[0]; };
  switch (`${n.name}/${a.length}`) {
    case "select/1": return ev(a[0], input, env).filter(truthy).map(() => input);
    case "type/0": return [typeOf(input)];
    case "length/0": {
      const t = typeOf(input);
      if (t === "null") return [0];
      if (t === "string") return [[...input].length];
      if (t === "array") return [input.length];
      if (t === "object") return [Object.keys(input).length];
      if (t === "number") return [Math.abs(input)];
      throw new Error("boolean has no length");
    }
    case "has/1": {
      const k = one();
      if (typeOf(input) === "object" && typeof k === "string") return [k in input];
      if (Array.isArray(input) && typeof k === "number") return [k >= 0 && k < input.length];
      throw new Error("Cannot check whether " + typeOf(input) + " has a key");
    }
    case "contains/1": return [contains(input, one())];
    case "all/0": return [input.every(truthy)];
    case "all/1": return [(Array.isArray(input) ? input : Object.values(input)).every((x) => ev(a[0], x, env).every(truthy))];
    case "all/2": return [ev(a[0], input, env).every((x) => ev(a[1], x, env).every(truthy))];
    case "any/2": return [ev(a[0], input, env).some((x) => ev(a[1], x, env).some(truthy))];
    case "isempty/1": return [ev(a[0], input, env).length === 0];
    case "limit/2": return ev(a[1], input, env).slice(0, one(0));
    case "IN/1": return [ev(a[0], input, env).some((x) => eq(x, input))];
    case "IN/2": { const srcs = ev(a[0], input, env); const set = ev(a[1], input, env); return [srcs.some((x) => set.some((y) => eq(x, y)))]; }
    case "recurse/0": { const out = []; const walk = (v) => { out.push(v); if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === "object") Object.values(v).forEach(walk); }; walk(input); return out; }
    case "objects/0": return typeOf(input) === "object" ? [input] : [];
    case "arrays/0": return Array.isArray(input) ? [input] : [];
    case "strings/0": return typeof input === "string" ? [input] : [];
    case "numbers/0": return typeof input === "number" ? [input] : [];
    case "booleans/0": return typeof input === "boolean" ? [input] : [];
    case "nulls/0": return input === null ? [input] : [];
    case "scalars/0": return input === null || typeof input !== "object" ? [input] : [];
    case "iterables/0": return input && typeof input === "object" ? [input] : [];
    case "any/0": return [input.some(truthy)];
    case "any/1": return [(Array.isArray(input) ? input : Object.values(input)).some((x) => ev(a[0], x, env).some(truthy))];
    case "index/1": {
      const s = one();
      if (input === null) return [null];
      if (Array.isArray(input)) {
        if (Array.isArray(s)) throw new Error("index(array) unsupported");
        const i = input.findIndex((x) => eq(x, s));
        return [i < 0 ? null : i];
      }
      if (typeof input === "string") { const i = input.indexOf(s); return [i < 0 ? null : i]; }
      throw new Error("index on " + typeOf(input));
    }
    case "tojson/0": return [JSON.stringify(input)];
    case "keys/0": return [Array.isArray(input) ? input.map((_, i) => i) : Object.keys(input).sort()];
    case "sort/0": return [input.slice().sort(compare)];
    case "not/0": return [!truthy(input)];
    case "map/1": {
      if (!Array.isArray(input) && typeOf(input) !== "object") throw new Error("map over " + typeOf(input));
      return [(Array.isArray(input) ? input : Object.values(input)).flatMap((x) => ev(a[0], x, env))];
    }
    case "add/0": {
      const xs = Array.isArray(input) ? input : Object.values(input);
      if (!xs.length) return [null];
      return [xs.reduce((s, x) => ev({ k: "arith", op: "+", l: { k: "lit", v: s }, r: { k: "lit", v: x } }, null, env)[0])];
    }
    case "empty/0": return [];
    case "tostring/0": return [typeof input === "string" ? input : JSON.stringify(input)];
    case "tonumber/0": return [Number(input)];
    case "values/0": return input === null ? [] : [input];
    case "join/1": { const s = one(); return [input.map((x) => (x === null ? "" : String(x))).join(s)]; }
    case "split/1": { const s = one(); return [input.split(s)]; }
    case "test/1": return [new RegExp(one()).test(input)];
    case "to_entries/0": return [Object.entries(input).map(([key, value]) => ({ key, value }))];
    case "unique/0": { const s = input.slice().sort(compare); return [s.filter((x, i) => i === 0 || !eq(x, s[i - 1]))]; }
    case "min/0": return [input.length ? input.slice().sort(compare)[0] : null];
    case "max/0": return [input.length ? input.slice().sort(compare)[input.length - 1] : null];
    case "first/1": { const r = ev(a[0], input, env); return r.length ? [r[0]] : []; }
    case "error/1": throw new Error(String(one()));
    case "ascii_downcase/0": if (typeof input !== "string") throw new Error("ascii_downcase input must be a string"); return [input.replace(/[A-Z]/g, (c) => c.toLowerCase())];
    case "ascii_upcase/0": if (typeof input !== "string") throw new Error("ascii_upcase input must be a string"); return [input.replace(/[a-z]/g, (c) => c.toUpperCase())];
    case "startswith/1": { const x = one(); if (typeof input !== "string" || typeof x !== "string") throw new Error("startswith() requires string inputs"); return [input.startsWith(x)]; }
    case "endswith/1": { const x = one(); if (typeof input !== "string" || typeof x !== "string") throw new Error("endswith() requires string inputs"); return [input.endsWith(x)]; }
    case "last/0": return [Array.isArray(input) ? (input.length ? input[input.length - 1] : null) : (() => { throw new Error("last on " + typeOf(input)); })()];
    case "first/0": return [Array.isArray(input) ? (input.length ? input[0] : null) : (() => { throw new Error("first on " + typeOf(input)); })()];
    case "sort_by/1": { const keyed = input.map((x) => [ev(a[0], x, env), x]); keyed.sort((p, q) => compare(p[0], q[0])); return [keyed.map((k) => k[1])]; }
    case "fromjson/0": return [JSON.parse(input)];
    case "reverse/0": return [typeof input === "string" ? [...input].reverse().join("") : input === null ? [] : input.slice().reverse()];
    case "range/1": { const out = []; for (let i = 0; i < one(); i++) out.push(i); return out; }
    case "range/2": { const out = []; const lo = one(0), hi = one(1); for (let i = lo; i < hi; i++) out.push(i); return out; }
    case "map_values/1": { if (Array.isArray(input)) return [input.map((x) => ev(a[0], x, env)[0])]; const o = {}; for (const [k, v] of Object.entries(input)) { const r = ev(a[0], v, env); if (r.length) o[k] = r[0]; } return [o]; }
    case "inside/1": return [contains(one(), input)];
    case "splits/1": return input.split(new RegExp(one()));
    case "ltrimstr/1": { const x = one(); return [typeof input === "string" && typeof x === "string" && input.startsWith(x) ? input.slice(x.length) : input]; }
    case "rtrimstr/1": { const x = one(); return [typeof input === "string" && typeof x === "string" && input.endsWith(x) && x.length ? input.slice(0, -x.length) : input]; }
    case "floor/0": return [Math.floor(input)];
    case "round/0": return [Math.sign(input) * Math.round(Math.abs(input))];
    case "ceil/0": return [Math.ceil(input)];
    case "abs/0": return [Math.abs(input)];
  }
  throw new Error(`unknown function ${n.name}/${a.length}`);
}

// ------------------------------------------------------------------ cli ---
const parsed = new Map(); // filter text -> tree, for the long-lived helper
function parseCached(src) {
  let ast = parsed.get(src);
  if (!ast) parsed.set(src, (ast = parse(src)));
  return ast;
}

// Runs jq with these arguments. stdin: the input text, or a function that reads it when it is needed.
function run(argv, stdin) {
  try {
    return main(argv, stdin);
  } catch (e) {
    return { rc: 5, out: "", err: "jq: error: " + e.message + "\n" };
  }
}

function main(argv, stdin) {
  let raw = false, exitStatus = false, nullInput = false, compact = false, sortKeys = false, filter = null;
  const env = {};
  const files = [];
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i];
    if (x === "--arg") { env[argv[i + 1]] = argv[i + 2]; i += 2; continue; }
    if (x === "--argjson") { env[argv[i + 1]] = JSON.parse(argv[i + 2]); i += 2; continue; }
    if (x === "--") continue;
    if (/^-[a-zA-Z]+$/.test(x)) {
      for (const f of x.slice(1)) {
        if (f === "r") raw = true; else if (f === "e") exitStatus = true; else if (f === "n") nullInput = true;
        else if (f === "c") compact = true; else if (f === "S") sortKeys = true;
        else throw new Error("flag -" + f);
      }
      continue;
    }
    if (filter === null) filter = x; else files.push(x);
  }
  const ast = parseCached(filter);
  let inputs;
  if (nullInput) inputs = [null];
  else {
    const text = files.length ? files.map((f) => fs.readFileSync(f, "utf8")).join("\n") : typeof stdin === "function" ? stdin() : stdin;
    inputs = parseStream(text);
  }
  const sortDeep = (v) => (Array.isArray(v) ? v.map(sortDeep) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortDeep(v[k])])) : v);
  let last, any = false;
  const out = [];
  for (const inp of inputs) {
    for (const v of ev(ast, inp, env)) {
      any = true; last = v;
      const w = sortKeys ? sortDeep(v) : v;
      out.push(raw && typeof w === "string" ? w : JSON.stringify(w, null, compact ? undefined : 2));
    }
  }
  return { rc: !exitStatus ? 0 : !any ? 4 : truthy(last) ? 0 : 1, out: out.length ? out.join("\n") + "\n" : "", err: "" };
}

function parseStream(text) {
  const t = text.trim();
  if (!t) return [];
  try { return [JSON.parse(t)]; } catch {}
  // several values, one per line
  return t.split(/\n(?=[\[{"0-9tfn-])/).map((s) => JSON.parse(s));
}

module.exports = { run };

if (require.main === module) {
  const r = run(process.argv.slice(2), () => fs.readFileSync(0, "utf8"));
  if (r.err) fs.writeSync(2, r.err);
  process.stdout.write(r.out, () => process.exit(r.rc));
}
