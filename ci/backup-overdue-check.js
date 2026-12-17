// Backup "off" alert check (0.2.53, docs/plans/backup-contracts.md section 11.1). Run by
// ci/smoke-backup.sh inside the image (cwd /app), or by hand from crosscuts/app:
//   node -r ../../tools/dev-sqlite-shim.js ../../ci/backup-overdue-check.js
//
// It works on a throwaway database and config folder in a temp folder, never the live ones, and runs
// the real service timer's check by hand: with no config files, a kind that has ever succeeded is
// overdue and rings the bell (at most once a Sydney day, and not again while unread); a kind that
// never has stays quiet; so does BACKUP_SCHEDULE_DISABLED. No backup is ever run here.
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "backup-overdue-check-"));
process.env.DB_DIR = path.join(tmp, "db");
process.env.UPLOADS_DIR = path.join(tmp, "uploads");
process.env.CONFIG_DIR = path.join(tmp, "config");
delete process.env.BACKUP_SCHEDULE_DISABLED;
delete process.env.BACKUP_DISABLED;
fs.mkdirSync(process.env.CONFIG_DIR, { recursive: true });

const APP = process.cwd();
const C = require(path.join(APP, "lib", "backup", "constants"));
// Catch the service's own timer, so its check can be run on demand.
let tick = null;
const realSetInterval = global.setInterval;
global.setInterval = (fn, ms, ...rest) => {
  if (ms !== C.CHECK_MS) return realSetInterval(fn, ms, ...rest);
  tick = fn;
  return { unref() {} };
};
const db = require(path.join(APP, "db"));
const backup = require(path.join(APP, "lib", "backup"));
const settings = require(path.join(APP, "lib", "settings"));

let asserted = 0;
function ok(cond, msg) {
  if (!cond) {
    console.error("backup-overdue-check FAIL: " + msg);
    process.exit(1);
  }
  asserted++;
}
const bells = (kind) =>
  db.prepare("SELECT title, body FROM notifications WHERE kind = 'backup.overdue' AND entity_id = ? ORDER BY id").all(kind);
const check = async () => {
  tick();
  await new Promise((r) => setTimeout(r, 50));
};
const put = (name, value) => fs.writeFileSync(path.join(C.CONFIG_DIR, name), value + "\n", { mode: 0o600 });
const succeeded = (kind) =>
  db
    .prepare("INSERT INTO backup_runs (kind, trigger, attempt, started_at, finished_at, status, detail) VALUES (?, 'manual', 1, ?, ?, 'succeeded', '{}')")
    .run(kind, new Date().toISOString(), new Date().toISOString());
const nextDay = (kind) => settings.set(db, `backup.overdue_alerted_${kind}`, "2020-01-01", null, { audit: false });

(async () => {
  db.prepare("INSERT INTO users (id, username, display_name, password_hash) VALUES (900001, 'bkcheck', 'Check', 'x')").run();
  db.prepare("INSERT INTO user_roles (user_id, role) VALUES (900001, 'admin')").run();
  await backup.start(db);
  ok(typeof tick === "function", "the timer started");

  // Never worked: quiet.
  await check();
  let s = backup.status(db);
  ok(s.snapshot.state === "off" && s.copy.state === "off", "both kinds are off");
  ok(!s.snapshot.overdue && !s.copy.overdue && bells("snapshot").length === 0 && bells("copy").length === 0, "a backup that never worked stays quiet");

  // A snapshot has worked: its bell only.
  succeeded("snapshot");
  await check();
  s = backup.status(db);
  ok(s.snapshot.overdue === true && s.copy.overdue === false, "only the snapshot is overdue");
  ok(bells("snapshot").length === 1 && bells("copy").length === 0, "one snapshot bell");
  ok(bells("snapshot")[0].title === "The nightly backup is off" && bells("snapshot")[0].body.includes("its passphrase file is missing"), "the snapshot bell says why");

  // A copy has worked too.
  succeeded("copy");
  await check();
  ok(backup.status(db).copy.overdue === true, "the copy is overdue");
  ok(bells("copy").length === 1 && bells("copy")[0].body.includes("its address and password files are missing"), "the copy bell says why");

  // The usual repeat rate: once a day, and not while the last one is unread.
  db.prepare("UPDATE notifications SET read_at = created_at").run();
  await check();
  ok(bells("snapshot").length === 1, "no second bell the same day");
  nextDay("snapshot");
  await check();
  ok(bells("snapshot").length === 2, "again the next day once read");
  nextDay("snapshot");
  await check();
  ok(bells("snapshot").length === 2, "not while the last one is unread");

  // CI's switch, and the kill switch: quiet.
  for (const name of ["BACKUP_SCHEDULE_DISABLED", "BACKUP_DISABLED"]) {
    process.env[name] = "1";
    s = backup.status(db);
    ok(!s.snapshot.overdue && !s.copy.overdue, `${name} stays quiet`);
    delete process.env[name];
  }

  // Files placed again (made-up values): no longer overdue. Only the status is read: no job runs.
  put(C.CONFIG_FILES.passphrase, "checkOnly-not-a-secret");
  put(C.CONFIG_FILES.nasUrl, "rsync://check@127.0.0.1:1/check");
  put(C.CONFIG_FILES.nasPassword, "checkOnly-not-a-secret");
  s = backup.status(db);
  ok(s.snapshot.passphrase === "set" && !s.snapshot.overdue && s.copy.state === "ready" && !s.copy.overdue, "placing the files again clears it: " + JSON.stringify([s.snapshot.state, s.copy.state]));

  console.log(`backup-overdue-check: ok (${asserted} assertions)`);
  try { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* a temp folder left behind is harmless */ }
  process.exit(0);
})().catch((e) => {
  console.error("backup-overdue-check FAIL: " + (e && e.stack));
  process.exit(1);
});
