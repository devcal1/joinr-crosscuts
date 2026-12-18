// Local dev only: preload for running the app on this PC (node -r ../../tools/dev-env.js server.js).
// It lives outside crosscuts/app so it never enters the Docker build context.
//
// 1. Local runs never email: overdue reminders (0.2.19) go to the log only, unless the caller says otherwise.
// 2. The real better-sqlite3 from crosscuts/app/node_modules is used when it loads here. When it doesn't,
//    tools/dev-sqlite-shim.js (node:sqlite) takes its place and a line on stderr says so.
//    DEV_SQLITE_SHIM=1 asks for the shim.
"use strict";
if (process.env.INVOICE_REMINDERS_DRY_RUN === undefined) process.env.INVOICE_REMINDERS_DRY_RUN = "1";

function realLoads() {
  if (process.env.DEV_SQLITE_SHIM === "1") return false;
  try {
    const Database = require("module").createRequire(require("path").join(process.cwd(), "package.json"))("better-sqlite3");
    new Database(":memory:").close(); // the native part loads here, not at require
    return true;
  } catch (e) {
    console.error("[dev-env] better-sqlite3 does not load (" + String(e.message).split("\n")[0] + "): using tools/dev-sqlite-shim.js");
    return false;
  }
}

if (!realLoads()) require("./dev-sqlite-shim.js");
