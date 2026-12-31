// The public folder (0.2.55): pages and their assets, mounted after auth.pageGate (server.js).
//  - A page's local script, stylesheet and image links get ?v=<hash of the file's content>, and the
//    page itself is always revalidated (no-cache), so a release shows on the next load. A stylesheet's own
//    @import and url() links get the same (0.2.71), and its hash covers what it links to.
//  - An asset asked for with the v that matches its content now may be kept for a year. Any other v, or
//    none, is served as before (revalidated), so an old v is never stored against new content.
//  - 0.2.71: each page is sent with the first answers its menu bar needs (lib/shellstate.js) and shell/page.js, so
//    opening a page takes one request before its own data. Scripts that add a stylesheet or script later use
//    ccPage.style() and ccPage.asset() from there, never a plain address.
// "public" is right because pageGate only ever gates pages (lib/pages.js); assets load logged out.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const express = require("express");

const PUBLIC_DIR = path.join(__dirname, "..", "public");
// Only a plain top-level page name. Anything else (an encoded or dotted path) falls through to
// express.static, which serves it without versioned links.
const PAGE_PATH = /^\/[\w-]+\.html$/;
const CSS_PATH = /^\/(?:[\w-]+\/)*[\w-]+\.css$/;
const ASSET_LINK = /(<(?:script|link|img)\b[^>]*?\s(?:src|href)=")([\w./-]+\.(?:js|css|png|svg))(?=")/g;
const CSS_LINK = /(\burl\(\s*(['"]?))([\w./-]+\.(?:css|svg|png|woff2?|ttf))(?=\2\s*\))/g;
// What scripts add to a page after it has loaded: shell/page.js is told their versions.
const LATE = ["/tokens.css", "/shell/shell.css", "/tasks.css", "/orderui.css", "/shell/busy.js", "/shell/agent-panel.js", "/shell/agent-panel.css"];

const onDisk = (p) => path.join(PUBLIC_DIR, p);
const sha = (data) => crypto.createHash("sha256").update(data).digest("hex").slice(0, 12);

const known = new Map(); // public path -> { mtimeMs, size, hash, css, links: [[public path, hash]] }

// {hash, css} of a public file, or null when there is no such file. css is the stylesheet as it is sent. Read
// again only when the file, or one it links to, has changed.
function asset(p) {
  try {
    const st = fs.statSync(onDisk(p));
    const k = known.get(p);
    if (k && k.mtimeMs === st.mtimeMs && k.size === st.size && k.links.every(([q, h]) => version(q) === h)) return k;
    const data = fs.readFileSync(onDisk(p));
    const links = [];
    let css = null;
    if (p.endsWith(".css")) {
      css = data.toString("utf8").replace(CSS_LINK, (all, before, quote, link) => {
        const q = new URL(link, "http://local" + p).pathname;
        const h = q === p ? null : version(q);
        if (!h) return all;
        links.push([q, h]);
        return `${before}${link}?v=${h}`;
      });
    }
    const made = { mtimeMs: st.mtimeMs, size: st.size, hash: sha(css === null ? data : css), css, links };
    known.set(p, made);
    return made;
  } catch {
    return null;
  }
}
const version = (p) => (asset(p) || {}).hash || null;

function versionLinks(html) {
  return html.replace(ASSET_LINK, (all, before, link) => {
    const v = version(new URL(link, "http://local/").pathname); // every page is at the top level
    return v ? `${before}${link}?v=${v}` : all;
  });
}

// Browsers that can (Chrome, Edge) fetch the next page while the pointer rests on its link or presses it. Only the
// page itself is fetched, never run: its scripts and its own requests wait for the click.
const NEXT_PAGE = JSON.stringify({
  prefetch: [{ where: { and: [{ href_matches: ["/", "/*.html", "/*.html?*"] }, { not: { href_matches: "/login.html*" } }] }, eagerness: "moderate" }],
});

// A page as it is sent: versioned links, and at the top of its head the versions, the first answers and page.js.
function finish(req, html) {
  const v = {};
  for (const p of LATE) v[p] = version(p);
  const inside = { v, answers: /\bshell\/shell\.js"/.test(html) ? require("./shellstate").forPage(req) : {} };
  // "<" is escaped so that no text in an answer can end the script element.
  const head = `<head><script type="application/json" id="cc-page">${JSON.stringify(inside).replace(/</g, "\\u003c")}</script>` +
    `<script src="/shell/page.js"></script><script type="speculationrules">${NEXT_PAGE}</script>`;
  const icon = /<link rel="icon"/.test(html) ? "" : '<link rel="icon" href="/logo.png">'; // else the browser asks for /favicon.ico
  return versionLinks(html.replace("<head>", () => head + icon));
}

function pages(req, res, next) {
  if (req.method !== "GET" && req.method !== "HEAD") return next();
  const p = req.path === "/" ? "/index.html" : req.path;
  if (!PAGE_PATH.test(p)) return next();
  let html;
  try {
    html = fs.readFileSync(onDisk(p), "utf8");
  } catch {
    return next();
  }
  // No Last-Modified: the page can change when its file has not. res.send adds the ETag. Private: it names the person.
  res.set("Cache-Control", "private, no-cache").type("html").send(finish(req, require("./remote").dressPage(req, html)));
}

const cacheFor = (req, hash) => (req.query.v && req.query.v === hash ? "public, max-age=31536000, immutable" : "public, max-age=0");

function styles(req, res, next) {
  if ((req.method !== "GET" && req.method !== "HEAD") || !CSS_PATH.test(req.path)) return next();
  const a = asset(req.path);
  if (!a) return next();
  res.set("Cache-Control", cacheFor(req, a.hash)).type("css").send(a.css);
}

const files = express.static(PUBLIC_DIR, {
  setHeaders(res, file) {
    if (file.endsWith(".html")) res.setHeader("Cache-Control", "no-cache");
    else if (res.req.query.v) res.setHeader("Cache-Control", cacheFor(res.req, version("/" + path.relative(PUBLIC_DIR, file).split(path.sep).join("/"))));
  },
});

module.exports = [pages, styles, files];
module.exports.finish = finish;
