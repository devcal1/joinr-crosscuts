// Settings > Away from the workshop (docs/plans/phone-access-plan.md): the Cloudflare details lib/remote.js checks
// tunnel requests against. Admins read them; only the owner changes them (lib/remote.js save).
const { defineRoutes } = require("../lib/routes");
const remote = require("../lib/remote");
const { sendError } = require("../lib/httperror");

const r = defineRoutes("/api/remote");

// {hostname, teamDomain, aud, on, keysOk}: keysOk is whether Cloudflare's signing keys answered just now.
async function view(cfg) {
  return { ...cfg, keysOk: await remote.checkKeys(cfg) };
}

r.get("/settings", "users.admin", async (req, res) => {
  try {
    res.json(await view(remote.config()));
  } catch (e) {
    sendError(res, e, "[remote]");
  }
});

r.put("/settings", "users.admin", async (req, res) => {
  try {
    res.json(await view(remote.save(req, req.body)));
  } catch (e) {
    sendError(res, e, "[remote]");
  }
});

module.exports = r.router;
