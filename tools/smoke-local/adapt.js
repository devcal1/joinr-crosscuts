"use strict";
// Turns a copy of ci/smoke.sh into one that runs here, without docker. Every replacement must find
// its text, so a change to ci/smoke.sh that this file doesn't know about stops the run.
const fs = require("fs");
const path = require("path");

// The ci/smoke.sh helpers that fast.sh replaces, as they were when fast.sh was written. If one of
// them changes, change fast.sh to match, then this text.
const REPLACED = [
`req() {
  local method=$1 path=$2 jar=\${3:-} data=\${4:-}
  local -a args=(-s -o "$BODY_FILE" -D "$HDR_FILE" -w '%{http_code}' -X "$method" -H "Origin: $REQ_ORIGIN")
  if [ -n "$jar" ]; then args+=(-b "$jar" -c "$jar"); fi
  if [ -n "$data" ]; then args+=(-H 'Content-Type: application/json' --data "$data"); fi
  LAST_REQ="$method $path"
  STATUS=$(curl "\${args[@]}" "$BASE$path")
  BODY=$(<"$BODY_FILE")
}
`,
`hdr() {
  { grep -i "^$1:" "$HDR_FILE" || true; } | head -n 1 | tr -d '\\r' | sed -E 's/^[^:]*:[[:space:]]*//'
}
`,
`jqr() {
  printf '%s' "$BODY" | jq -r "$1"
}
`,
`expect_jq() {
  local filter=$1 what=\${2:-$LAST_REQ}
  printf '%s' "$BODY" | jq -e "$filter" >/dev/null \\
    || fail "$what: jq '$filter' is not true for: \${BODY:0:600}"
  ok
}
`];

// The ports the suites and their stand-in servers use, fixed in ci/ (not the Backup suite's: it doesn't run here).
const PORT_USE = /((?:127\.0\.0\.1|localhost):|\b\w*PORT=)(\d{4,5})\b/g;
const portFiles = (ciDir) => fs.readdirSync(ciDir).filter((f) => /\.(sh|js)$/.test(f) && f !== "smoke-backup.sh");
function standInPorts(ciDir) {
  const ports = new Set();
  for (const f of portFiles(ciDir)) for (const m of fs.readFileSync(path.join(ciDir, f), "utf8").matchAll(PORT_USE)) if (!(f === "smoke.sh" && m[1] === "PORT=")) ports.add(Number(m[2]));
  return [...ports].sort();
}

// Moves every stand-in port down by `by` in the copied ci folder, so groups can run side by side. A
// port written in a way this doesn't know stops the run, rather than reach another group's server.
function movePorts(ciDir, by) {
  const ports = standInPorts(ciDir);
  if (!by || !ports.length) return;
  const any = ports.join("|");
  const known = new RegExp(`(:|PORT=|fake-\\w+\\.js |\\|\\| )(${any})\\b`, "g");
  for (const f of portFiles(ciDir)) {
    const p = path.join(ciDir, f);
    const s = fs.readFileSync(p, "utf8").split("\n").map((l) => {
      if (/^\s*(#|\/\/)/.test(l)) return l;
      const left = new RegExp(`\\b(${any})\\b`).exec(l.replace(known, "").replace(/\s(#|\/\/) .*/, ""));
      if (left) throw new Error(`tools/smoke-local/adapt.js: ci/${f} uses port ${left[1]} in a way movePorts doesn't know (add it there, or use --jobs 1): ${l.trim().slice(0, 160)}`);
      return l.replace(known, (_, a, b) => a + (Number(b) - by));
    }).join("\n");
    fs.writeFileSync(p, s);
  }
}

const STEP_0 = 'step "0. runtime versions';
const BAR = "# ============================================================================\n";

// ciDir: the copied ci folder, changed in place. funsub: bash is 5.3 or later.
function adapt(ciDir, { fast, funsub, movePortsBy = 0 }) {
  movePorts(ciDir, movePortsBy);
  const file = path.join(ciDir, "smoke.sh");
  let s = fs.readFileSync(file, "utf8");
  const rep = (a, b) => {
    if (s.split(a).length !== 2) throw new Error(`tools/smoke-local/adapt.js: ci/smoke.sh no longer has exactly one: ${a}`);
    s = s.replace(a, () => b);
  };
  rep("\nPORT=3000\n", "\nPORT=$SMOKE_LOCAL_PORT\n");
  rep('\nWORK=$(mktemp -d)\nDATA="$WORK/data"\n', '\nWORK=$SMOKE_LOCAL_RUN/work\nDATA=$SMOKE_LOCAL_RUN/data\nAPP_SRC=$SMOKE_LOCAL_APP\nmkdir -p "$WORK"\n');
  // Step 0 reads the image's Node, better-sqlite3, 7-Zip and rsync: only the image has them.
  const a = s.indexOf(BAR + STEP_0), b = s.indexOf(BAR + 'step "a. first-run setup"');
  if (a < 0 || b < a) throw new Error("tools/smoke-local/adapt.js: step 0 of ci/smoke.sh not found");
  s = s.slice(0, a) + 'echo "(step 0 not run: it checks the image)"\n\n' + s.slice(b);
  rep(BAR + 'step "k. cutover rehearsal', 'echo\necho "LOCAL smoke test passed ($PASS helper assertions; step k not run: it needs the images)."\nexit 0\n\n' + BAR + 'step "k. cutover rehearsal');
  // Each suite's assertions and milliseconds go to suites.tsv, which run.js reads at the end; the first
  // line, @setup, is steps a to j.
  const LOOP = 'for SUITE in "${SUITES[@]}"; do\n  case $SUITE in\n';
  rep(LOOP, `printf '@setup\\t%s\\t%s\\n' "$PASS" "$((SECONDS * 1000))" >>"$SMOKE_LOCAL_RUN/suites.tsv"\n` + LOOP);
  rep("  SUITE_START=$SECONDS\n", "  SUITE_START=$SECONDS\n  SMOKE_LOCAL_T=${EPOCHREALTIME/[.,]/}\n");
  const note = (name, from) => `  printf '%s\\t%s\\t%s\\n' "${name}" "$((PASS - ${from}))" "$(((\${EPOCHREALTIME/[.,]/} - SMOKE_LOCAL_T) / 1000))" >>"$SMOKE_LOCAL_RUN/suites.tsv"\n`;
  rep('$((SECONDS - SUITE_START)) s ---"\n', '$((SECONDS - SUITE_START)) s ---"\n' + note("$SUITE", "SUITE_PASS"));
  rep("  jobpage_intake_late\n", "  SMOKE_LOCAL_P=$PASS SMOKE_LOCAL_T=${EPOCHREALTIME/[.,]/}\n  jobpage_intake_late\n" + note("jobpage-intake", "SMOKE_LOCAL_P"));
  if (fast) {
    for (const t of REPLACED) {
      if (!s.includes("\n" + t)) throw new Error("ci/smoke.sh: " + t.split("(")[0] + "() has changed. Make the same change in tools/smoke-local/fast.sh and adapt.js, or run with --slow.");
    }
    rep(BAR + "# Start the image under test\n", 'source "$SMOKE_LOCAL_TOOLS/fast.sh"\n\n' + BAR + "# Start the image under test\n");
  }
  fs.writeFileSync(file, s);
  if (!fast || !funsub) return;
  // $(jqr '.id') starts a process here; ${ jqr '.id'; } (bash 5.3) gives the same text without one.
  for (const f of fs.readdirSync(ciDir).filter((x) => /^smoke.*\.sh$/.test(x))) {
    const p = path.join(ciDir, f);
    const t = fs.readFileSync(p, "utf8");
    fs.writeFileSync(p, t.replace(/\$\(((?:jqr (?:'[^']*'|"(?:[^"\\`$]|\\.|\$[A-Za-z_{])*"))|hdr [A-Za-z-]+)\)/g, "${ $1; }"));
  }
}

module.exports = { adapt, standInPorts };
