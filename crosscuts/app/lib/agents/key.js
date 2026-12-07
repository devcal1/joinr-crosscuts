// The Claude API key for the department helpers (0.2.38, docs/plans/agents-contracts.md section 4).
//
// Same pattern as lib/resend.js: the key lives in a file in CONFIG_DIR, never in the database
// (settings are audited in full and copied into backups), never in a response, a URL or a log.
// ANTHROPIC_API_KEY in the environment wins (tests). The base URL is the file anthropic-base-url in
// CONFIG_DIR (ci/smoke-agents.sh points it at ci/fake-anthropic.js), else Anthropic's own. The
// ANTHROPIC_BASE_URL environment variable is deliberately ignored, and the URL is always passed to the
// SDK, so a variable left over on a machine (a developer's tools set one) can never redirect requests.
const fs = require("fs");
const path = require("path");
const { CONFIG_DIR } = require("../config");
const { HttpError } = require("../httperror");

const KEY_FILE = path.join(CONFIG_DIR, "anthropic-api-key");
const BASE_FILE = path.join(CONFIG_DIR, "anthropic-base-url");
const KEY_OK = /^[\x21-\x7e]{8,300}$/;

function readFile(file) {
  try {
    return fs.readFileSync(file, "utf8").trim();
  } catch {
    return "";
  }
}

function envKey() {
  const v = process.env.ANTHROPIC_API_KEY;
  return v && v.trim() ? v.trim() : "";
}

function getKey() {
  return envKey() || readFile(KEY_FILE) || null;
}

const DEFAULT_BASE = "https://api.anthropic.com";

function getBaseUrl() {
  const v = readFile(BASE_FILE);
  return (v || DEFAULT_BASE).replace(/\/+$/, "");
}

// What the browser may know: whether a key is set and its last four characters.
function keyStatus() {
  const key = getKey();
  return { configured: !!key, last4: key ? key.slice(-4) : null, fromEnv: !!envKey() };
}

function setKey(value) {
  const v = typeof value === "string" ? value.trim() : "";
  if (!KEY_OK.test(v)) throw new HttpError(400, "The API key must be 8 to 300 characters with no spaces");
  if (envKey()) throw new HttpError(409, "The API key is set by the server's environment and can't be changed here");
  fs.writeFileSync(KEY_FILE, v + "\n", { mode: 0o600 });
  try {
    fs.chmodSync(KEY_FILE, 0o600);
  } catch {
    // Windows dev boxes ignore modes.
  }
}

function clearKey() {
  if (envKey()) throw new HttpError(409, "The API key is set by the server's environment and can't be removed here");
  fs.rmSync(KEY_FILE, { force: true });
}

module.exports = { getKey, getBaseUrl, keyStatus, setKey, clearKey };
