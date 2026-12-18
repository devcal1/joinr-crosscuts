"use strict";
// The part of curl the smoke suites use, without a process per request. curl(args) returns
// {fallback: reason} when it meets anything it doesn't handle, before anything is sent, and the
// caller then runs the real curl. The cookie jar files are curl's own format, so the two mix freely.
const fs = require("fs");
const http = require("http");
const path = require("path");
const crypto = require("crypto");

const TYPES = { ".gif": "image/gif", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".svg": "image/svg+xml",
  ".txt": "text/plain", ".htm": "text/html", ".html": "text/html", ".pdf": "application/pdf", ".xml": "application/xml" };
const MAX_BODY = 1000 * 1000; // above this curl asks first (Expect: 100-continue)

class Fallback extends Error {}
const no = (why) => { throw new Fallback(why); };

// Only real Windows or plain absolute paths: "-", "@-", /tmp and /dev/stdin belong to the shell.
function file(p) {
  if (!/^[A-Za-z]:[\\/]/.test(p)) no("path " + p);
  return p;
}

// Exactly the options the suites use. Short flags can be joined (-sf).
function parseArgs(argv) {
  const o = { headers: [], forms: [], data: null, method: null, silent: false, fail: false, out: null, dump: null, writeOut: null, cookie: null, jar: null, timeout: 0, url: null };
  const long = { "--data": "d", "--request": "X", "--header": "H", "--output": "o", "--form": "F", "--cookie": "b", "--cookie-jar": "c", "--write-out": "w", "--dump-header": "D", "--silent": "s", "--fail": "f" };
  const set = (k, v) => {
    switch (k) {
      case "X": o.method = v; break;
      case "H": { const i = v.indexOf(":"); if (i < 1 || !v.slice(i + 1).trim()) no("header " + v); o.headers.push([v.slice(0, i), v.slice(i + 1).trim()]); break; }
      case "d": if (v.startsWith("@") || o.data !== null) no("--data form"); o.data = v; break;
      case "o": o.out = v === "/dev/null" ? "" : file(v); break;
      case "D": o.dump = file(v); break;
      case "w": o.writeOut = v; break;
      case "b": if (v.includes("=") || !v) no("-b value"); o.cookie = file(v); break;
      case "c": o.jar = file(v); break;
      case "F": o.forms.push(formPart(v)); break;
      case "S": { const i = v.indexOf("="); if (i < 1) no("--form-string"); o.forms.push({ name: v.slice(0, i), value: Buffer.from(v.slice(i + 1)) }); break; }
      case "m": if (!(Number(v) > 0)) no("--max-time"); o.timeout = Number(v) * 1000; break;
    }
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--form-string" || a === "--max-time") { if (i + 1 >= argv.length) no(a); set(a === "--max-time" ? "m" : "S", argv[++i]); continue; }
    let letters;
    if (a.startsWith("--")) { letters = long[a]; if (!letters) no("option " + a); }
    else if (a[0] === "-" && a.length > 1) letters = a.slice(1);
    else { if (o.url !== null) no("two URLs"); o.url = a; continue; }
    for (let j = 0; j < letters.length; j++) {
      const c = letters[j];
      if (c === "s") o.silent = true;
      else if (c === "f") o.fail = true;
      else if ("XHdoDwbcF".includes(c)) {
        const rest = letters.slice(j + 1);
        if (!rest && i + 1 >= argv.length) no("no value for -" + c);
        set(c, rest || argv[++i]);
        break;
      } else no("option -" + c);
    }
  }
  if (!o.silent) no("without -s");
  if (o.data !== null && o.forms.length) no("-d with -F");
  if (o.writeOut !== null) {
    const left = o.writeOut.replace(/%\{http_code\}/g, "").replace(/\\[nrt]/g, "");
    if (/[%\\]/.test(left) || o.writeOut[0] === "@") no("-w " + o.writeOut);
  }
  const m = /^http:\/\/(localhost|127\.0\.0\.1):(\d+)(\/[^#]*)?$/.exec(o.url || "");
  if (!m) no("URL " + o.url);
  o.host = m[1]; o.port = Number(m[2]); o.path = m[3] || "/";
  if (/\/\.\.?(\/|\?|$)/.test(o.path.split("?")[0]) || /[[\]{}\s]|[^\x21-\x7e]/.test(o.path)) no("URL " + o.url);
  if (o.method && !/^[A-Z]+$/.test(o.method)) no("method " + o.method);
  if (!o.method) o.method = o.data !== null || o.forms.length ? "POST" : "GET";
  if (o.method === "HEAD" || o.method === "CONNECT") no("method " + o.method);
  return o;
}

// -F name=value or name=@C:/file;type=...;filename=...
function formPart(v) {
  const i = v.indexOf("=");
  if (i < 1) no("-F " + v);
  const name = v.slice(0, i), rest = v.slice(i + 1);
  if (rest[0] === "<") no("-F name=<file");
  if (rest[0] !== "@") {
    if (/;|^["(=]/.test(rest)) no("-F value " + rest);
    return { name, value: Buffer.from(rest) };
  }
  const [p, ...opts] = rest.slice(1).split(";");
  if (/[",]/.test(p)) no("-F file " + p);
  const part = { name, file: file(p), filename: path.posix.basename(p.replace(/\\/g, "/")), type: null };
  for (const x of opts) {
    const m = /^\s*(type|filename)=([^"]*)$/.exec(x);
    if (!m) no("-F option " + x);
    part[m[1]] = m[2];
  }
  if (!part.type) part.type = TYPES[path.extname(part.filename).toLowerCase()] || "application/octet-stream";
  try { part.value = fs.readFileSync(p); } catch { no("-F file " + p); }
  return part;
}

function multipart(forms) {
  const b = "------------------------" + crypto.randomBytes(11).toString("hex");
  const q = (s) => s.replace(/"/g, "%22").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
  const out = [];
  for (const f of forms) {
    out.push(Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="${q(f.name)}"` +
      (f.file ? `; filename="${q(f.filename)}"\r\nContent-Type: ${f.type}` : "") + "\r\n\r\n"), f.value, Buffer.from("\r\n"));
  }
  out.push(Buffer.from(`--${b}--\r\n`));
  return { type: "multipart/form-data; boundary=" + b, body: Buffer.concat(out) };
}

// Jar lines: domain, tailmatch, path, secure, expires (0 = session), name, value.
function readJar(p) {
  const jar = [];
  let text;
  try { text = fs.readFileSync(p, "latin1"); } catch { return jar; }
  for (let l of text.split(/\r?\n/)) {
    const httpOnly = l.startsWith("#HttpOnly_");
    if (httpOnly) l = l.slice(10);
    if (!l || l[0] === "#") continue;
    const f = l.split("\t");
    if (f.length !== 7) no("jar line in " + p);
    const c = { httpOnly, domain: f[0], tail: f[1], path: f[2], secure: f[3], expires: Number(f[4]), name: f[5], value: f[6] };
    if (c.tail !== "FALSE" || c.secure !== "FALSE") no("jar cookie " + c.name);
    if (c.expires && c.expires <= Date.now() / 1000) continue;
    jar.push(c);
  }
  return jar;
}

const pathMatch = (cookiePath, p) => p === cookiePath || (p.startsWith(cookiePath) && (cookiePath.endsWith("/") || p[cookiePath.length] === "/"));

function takeCookies(jar, lines, o) {
  const reqPath = o.path.split("?")[0];
  for (const line of lines) {
    const [nv, ...attrs] = line.split(";").map((x) => x.trim());
    const i = nv.indexOf("=");
    if (i < 1) throw new Error("smoke-local curl: cookie " + line);
    const c = { httpOnly: false, domain: o.host, tail: "FALSE", path: null, secure: "FALSE", expires: 0, name: nv.slice(0, i), value: nv.slice(i + 1) };
    let maxAge = null;
    for (const a of attrs) {
      const j = a.indexOf("="), k = (j < 0 ? a : a.slice(0, j)).toLowerCase(), v = j < 0 ? "" : a.slice(j + 1);
      if (k === "httponly") c.httpOnly = true;
      else if (k === "path") c.path = v[0] === "/" ? v : null;
      else if (k === "max-age") maxAge = Number(v);
      else if (k === "expires") c.expires = Math.floor(Date.parse(v) / 1000) || 0;
      else if (k === "secure" || k === "domain") throw new Error("smoke-local curl: cookie attribute " + k + " is not handled; add it to tools/smoke-local/http.js");
    }
    if (c.path === null) c.path = reqPath.slice(0, reqPath.lastIndexOf("/")) || "/";
    const now = Math.floor(Date.now() / 1000);
    if (maxAge !== null) c.expires = maxAge > 0 ? now + maxAge : 1;
    const at = jar.findIndex((x) => x.name === c.name && x.domain === c.domain && x.path === c.path);
    const gone = c.expires && c.expires <= now;
    if (at >= 0 && gone) jar.splice(at, 1);
    else if (at >= 0) jar[at] = c;
    else if (!gone) jar.push(c);
  }
}

function writeJar(p, jar) {
  const lines = jar.map((c) => [(c.httpOnly ? "#HttpOnly_" : "") + c.domain, c.tail, c.path, c.secure, c.expires, c.name, c.value].join("\t") + "\n");
  fs.writeFileSync(p, "# Netscape HTTP Cookie File\n# https://curl.se/docs/http-cookies.html\n# This file was generated by libcurl! Edit at your own risk.\n\n" + lines.join(""), "latin1");
}

// -> {rc, out: Buffer} as curl would exit and print, plus status and body; or {fallback}.
function curl(argv) {
  let o, body = null, jar = [];
  const headers = [];
  try {
    o = parseArgs(argv);
    let type = null;
    if (o.forms.length) ({ type, body } = multipart(o.forms));
    else if (o.data !== null) { body = Buffer.from(o.data); type = "application/x-www-form-urlencoded"; }
    if (body && body.length > MAX_BODY) no("a body over 1 MB");
    if (o.cookie) jar = readJar(o.cookie);
    const given = new Set(o.headers.map(([k]) => k.toLowerCase()));
    if (given.has("host") || given.has("content-length") || given.has("cookie")) no("a header curl sets itself");
    headers.push(["Host", `${o.host}:${o.port}`]);
    if (!given.has("user-agent")) headers.push(["User-Agent", "curl/8.0.0"]);
    if (!given.has("accept")) headers.push(["Accept", "*/*"]);
    const sent = jar.filter((c) => c.domain === o.host && pathMatch(c.path, o.path.split("?")[0]));
    if (sent.length) headers.push(["Cookie", sent.map((c) => c.name + "=" + c.value).join("; ")]);
    headers.push(...o.headers);
    if (body) headers.push(["Content-Length", String(body.length)]);
    if (type && !given.has("content-type")) headers.push(["Content-Type", type]);
    if (!given.has("connection")) headers.push(["Connection", "keep-alive"]); // only so the answer matches curl's
  } catch (e) {
    if (e instanceof Fallback) return Promise.resolve({ fallback: e.message });
    return Promise.reject(e);
  }
  return new Promise((resolve, reject) => {
    let timer = null, done = false;
    const finish = (rc, status, buf) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        if (o.jar) writeJar(o.jar, jar);
        const out = [];
        const shown = buf && !(o.fail && status >= 400) ? buf : null;
        if (shown && o.out === null) out.push(shown);
        else if (shown && o.out) fs.writeFileSync(o.out, shown);
        if (o.writeOut !== null) out.push(Buffer.from(o.writeOut.replace(/%\{http_code\}/g, String(status).padStart(3, "0")).replace(/\\([nrt])/g, (_, c) => ({ n: "\n", r: "\r", t: "\t" })[c])));
        resolve({ rc: rc || (o.fail && status >= 400 ? 22 : 0), out: Buffer.concat(out), status, body: buf || Buffer.alloc(0) });
      } catch (e) { reject(e); }
    };
    if (o.dump) fs.writeFileSync(o.dump, "");
    const req = http.request({ host: o.host, port: o.port, path: o.path, method: o.method, agent: false, setHost: false });
    for (const [k, v] of headers) {
      const had = req.getHeader(k);
      req.setHeader(k, had === undefined ? v : [].concat(had, v));
    }
    if (!body) req.useChunkedEncodingByDefault = false; // curl -X POST with no data sends neither length nor chunks
    if (o.timeout) timer = setTimeout(() => { req.destroy(); finish(28, 0, null); }, o.timeout);
    req.on("response", (res) => {
      const chunks = [];
      let head = `HTTP/${res.httpVersion} ${res.statusCode} ${res.statusMessage}\r\n`;
      const set = [];
      for (let i = 0; i < res.rawHeaders.length; i += 2) {
        head += `${res.rawHeaders[i]}: ${res.rawHeaders[i + 1]}\r\n`;
        if (res.rawHeaders[i].toLowerCase() === "set-cookie") set.push(res.rawHeaders[i + 1]);
      }
      try {
        if (o.dump) fs.writeFileSync(o.dump, head + "\r\n", "latin1");
        if (o.cookie || o.jar) takeCookies(jar, set, o);
      } catch (e) { done = true; req.destroy(); return reject(e); }
      res.on("data", (d) => chunks.push(d));
      res.on("end", () => { finish(0, res.statusCode, Buffer.concat(chunks)); req.destroy(); });
      res.on("error", () => finish(18, res.statusCode, Buffer.concat(chunks)));
      res.on("aborted", () => finish(18, res.statusCode, Buffer.concat(chunks)));
    });
    req.on("error", (e) => finish(e.code === "ECONNREFUSED" || (e.errors && e.errors.some((x) => x.code === "ECONNREFUSED")) ? 7 : 56, 0, null));
    req.end(body || undefined);
  });
}

module.exports = { curl };
