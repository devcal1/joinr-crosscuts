// The public folder (0.2.55): pages and their assets, mounted after auth.pageGate (server.js).
//  - A page's local script, stylesheet and image links get ?v=<hash of the file's content>, and the
//    page itself is always revalidated (no-cache), so a release shows on the next load.
//  - An asset asked for with the v that matches its content now may be kept for a year. Any other v, or
//    none, is served as before (revalidated), so an old v is never stored against new content.
// "public" is right because pageGate only ever gates pages (lib/pages.js); assets load logged out.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const express = require("express");

const PUBLIC_DIR = path.join(__dirname, "..", "public");
// Only a plain top-level page name. Anything else (an encoded or dotted path) falls through to
// express.static, which serves it without versioned links.
const PAGE_PATH = /^\/[\w-]+\.html$/;
const ASSET_LINK = /(<(?:script|link|img)\b[^>]*?\s(?:src|href)=")([\w./-]+\.(?:js|css|png|svg))(?=")/g;
// Page scripts look for these stylesheets by the end of their address and add a second copy, late in the
// cascade, when it doesn't match (shell/shell.js, shell/busy.js, taskui.js, comments.js, orderui.js).
const UNVERSIONED = new Set(["/tokens.css", "/shell/shell.css", "/tasks.css", "/orderui.css"]);

const hashes = new Map(); // file -> { mtimeMs, size, hash }

// The content hash of a file, or null when there is no such file. Read again only when it has changed.
function version(file) {
  try {
    const st = fs.statSync(file);
    const known = hashes.get(file);
    if (known && known.mtimeMs === st.mtimeMs && known.size === st.size) return known.hash;
    const hash = crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex").slice(0, 12);
    hashes.set(file, { mtimeMs: st.mtimeMs, size: st.size, hash });
    return hash;
  } catch {
    return null;
  }
}

function versionLinks(html) {
  return html.replace(ASSET_LINK, (all, before, link) => {
    const p = new URL(link, "http://local/").pathname; // every page is at the top level
    const v = UNVERSIONED.has(p) ? null : version(path.join(PUBLIC_DIR, p));
    return v ? `${before}${link}?v=${v}` : all;
  });
}

function pages(req, res, next) {
  if (req.method !== "GET" && req.method !== "HEAD") return next();
  const p = req.path === "/" ? "/index.html" : req.path;
  if (!PAGE_PATH.test(p)) return next();
  let html;
  try {
    html = fs.readFileSync(path.join(PUBLIC_DIR, p), "utf8");
  } catch {
    return next();
  }
  // No Last-Modified: the links can change when the page file has not. res.send adds the ETag.
  res.set("Cache-Control", "no-cache").type("html").send(versionLinks(require("./remote").dressPage(req, html)));
}

const files = express.static(PUBLIC_DIR, {
  setHeaders(res, file) {
    if (file.endsWith(".html")) res.setHeader("Cache-Control", "no-cache");
    else if (res.req.query.v && res.req.query.v === version(file)) res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
  },
});

module.exports = [pages, files];
