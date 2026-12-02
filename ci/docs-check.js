#!/usr/bin/env node
// Size check for the files every session reads up front (CLAUDE.md "Where facts live"):
//
//   node ci/docs-check.js
//
// STATUS.md holds the current state only and is rewritten in place; history goes to
// docs/plans/history/YYYY-MM.md. CLAUDE.md holds lasting rules only. Both load at the
// start of every session, so their size is a cost paid every time.
//
// Runs as the pre-commit hook (.githooks/pre-commit, turned on with
// `git config core.hooksPath .githooks`) and in CI next to the style check. If it fails,
// move content out (history, decisions, a linked doc); don't raise the limit without Todd.
"use strict";
const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const LIMITS = [
  ["docs/plans/STATUS.md", 4096],
  ["CLAUDE.md", 17000],
];

let failed = false;
for (const [rel, max] of LIMITS) {
  const file = path.join(root, rel);
  if (!fs.existsSync(file)) {
    console.error(`docs-check: ${rel} is missing`);
    failed = true;
    continue;
  }
  const bytes = fs.statSync(file).size;
  if (bytes > max) {
    console.error(`docs-check: ${rel} is ${bytes} bytes, over the ${max}-byte limit. Move history to docs/plans/history/YYYY-MM.md.`);
    failed = true;
  }
}
if (failed) process.exit(1);
console.log("Docs size check passed.");
