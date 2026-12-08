// Department helpers (Claude): /api/agents. 0.2.38, docs/plans/agents-contracts.md section 7.
// Every route is wrapped: a fault in the helpers answers one plain sentence and never stops the server.
const db = require("../db");
const audit = require("../lib/audit");
const settings = require("../lib/settings");
const { defineRoutes } = require("../lib/routes");
const { bad, notFound, sendError } = require("../lib/httperror");
const keyFile = require("../lib/agents/key");
const meter = require("../lib/agents/meter");
const handbooks = require("../lib/agents/handbooks");
const actions = require("../lib/agents/actions");
const loop = require("../lib/agents/loop");
const digest = require("../lib/agents/digest");

const r = defineRoutes("/api/agents");
const DEPTS = ["ordering"];

function handle(fn) {
  return async (req, res) => {
    try {
      await fn(req, res);
    } catch (e) {
      if (res.headersSent) {
        console.error("[agents] error after headers:", e && e.name ? e.name : "unknown");
        try {
          res.end();
        } catch {
          // already closed
        }
        return;
      }
      // The helper's own "not available" answers (off, no key, cap reached) are 503 with a reason;
      // the shared sendError passes only 4xx through, so they are answered here.
      if (e && e.status === 503 && e.extra && e.extra.reason) {
        return res.status(503).json({ error: e.message, ...e.extra });
      }
      sendError(res, e, "[agents]");
    }
  };
}

function body(req) {
  const b = req.body;
  if (!b || typeof b !== "object" || Array.isArray(b)) throw bad("JSON body required");
  return b;
}

function idOr404(v) {
  const id = Number(v);
  if (!Number.isSafeInteger(id) || id < 1) throw notFound();
  return id;
}

function deptOr404(v) {
  if (!DEPTS.includes(v)) throw notFound();
  return v;
}

// Release 1.1: the handbooks the helper reads (Ordering and Projects), read with agent.ordering.
function handbookOr404(v) {
  if (!handbooks.DEPTS.includes(v)) throw notFound();
  return v;
}

function has(req, key) {
  return !!(req.user && req.user.perms && req.user.perms.has(key));
}

// ---------- status ----------

r.get("/status", "login", handle((req, res) => {
  const a = loop.availability(db, req, "ordering");
  res.json({
    available: a.available,
    reason: a.reason || null,
    message: a.available ? null : loop.MESSAGES[a.reason] || null,
    departments: a.available ? ["ordering"] : [],
    owner: has(req, "agent.owner"),
  });
}));

// ---------- asking (server-sent events) ----------

r.post("/ordering/ask", "agent.ordering", handle(async (req, res) => {
  const b = body(req);
  // Checks that can fail with a plain 4xx happen before the stream opens (inside ask, before emit).
  let opened = false;
  const open = () => {
    if (opened) return;
    opened = true;
    res.status(200);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("X-Accel-Buffering", "no");
    if (res.flushHeaders) res.flushHeaders();
  };
  // The person may leave the page (or lose the connection) mid-answer. Nothing aborts the turn on
  // purpose: it carries on, is stored, and shows on their next page (0.2.39). Writes after the client
  // has gone are skipped, so emitting to a closed response is harmless.
  let gone = false;
  res.on("close", () => {
    gone = true;
  });
  const closed = () => gone || res.writableEnded || res.destroyed;
  const emit = (event, data) => {
    if (closed()) return;
    open();
    try {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    } catch {
      gone = true;
    }
  };
  await loop.ask(db, req, { dept: "ordering", conversationId: b.conversationId, text: b.text }, (event, data) => {
    // Open the stream on the first event: validation errors above it still answer as JSON.
    emit(event, data);
  });
  if (closed()) return;
  open();
  res.end();
}));

// ---------- conversations ----------

r.get("/ordering/conversations", "agent.ordering", handle((req, res) => {
  res.json({ conversations: loop.conversations(db, req, "ordering") });
}));

r.get("/ordering/conversations/:id", "agent.ordering", handle((req, res) => {
  const out = loop.conversation(db, req, "ordering", idOr404(req.params.id));
  // turns and lastAt let the panel tell when an answer it left mid-way has been stored (0.2.39).
  const row = db.prepare("SELECT turns, last_at FROM agent_conversations WHERE id = ?").get(out.id);
  res.json({ ...out, turns: row ? row.turns : 0, lastAt: row ? row.last_at : null });
}));

// ---------- cards ----------

r.get("/actions", "agent.ordering", handle((req, res) => {
  res.json(actions.pending(db, req));
}));

r.get("/actions/:id", "agent.ordering", handle((req, res) => {
  res.json(actions.get(db, req, idOr404(req.params.id)));
}));

r.post("/actions/:id/confirm", "agent.ordering", handle(async (req, res) => {
  const b = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
  res.json(await actions.confirm(db, req, idOr404(req.params.id), { confirmText: b.confirmText }));
}));

r.post("/actions/:id/discard", "agent.ordering", handle((req, res) => {
  res.json(actions.discard(db, req, idOr404(req.params.id)));
}));

r.post("/actions/:id/approve", "agent.owner", handle(async (req, res) => {
  const b = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
  res.json(await actions.approve(db, req, idOr404(req.params.id), { confirmText: b.confirmText }));
}));

r.post("/actions/:id/decline", "agent.owner", handle((req, res) => {
  const b = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
  res.json(actions.decline(db, req, idOr404(req.params.id), { reason: b.reason }));
}));

// ---------- handbooks ----------

r.get("/handbooks/:dept", "agent.ordering", handle((req, res) => {
  res.json(handbooks.get(db, handbookOr404(req.params.dept)));
}));

r.put("/handbooks/:dept", "agent.owner", handle((req, res) => {
  res.json(handbooks.put(db, req, handbookOr404(req.params.dept), body(req)));
}));

r.get("/handbooks/:dept/versions", "agent.owner", handle((req, res) => {
  res.json({ versions: handbooks.versions(db, handbookOr404(req.params.dept)) });
}));

r.post("/handbooks/:dept/versions/:id/restore", "agent.owner", handle((req, res) => {
  res.json(handbooks.restore(db, req, handbookOr404(req.params.dept), idOr404(req.params.id)));
}));

// ---------- the Monday Ordering digest (0.2.41, docs/plans/agents-digest-plan.md) ----------

r.get("/digests", "orders.view", handle((req, res) => {
  res.json({ digests: digest.list(db) });
}));

r.get("/digests/:id", "orders.view", handle((req, res) => {
  const d = digest.get(db, idOr404(req.params.id));
  if (!d) throw notFound();
  res.json(d);
}));

r.post("/digests/preview", "agent.manage", handle(async (req, res) => {
  res.json(await digest.preview(db));
}));

r.post("/digests/send-now", "agent.manage", handle(async (req, res) => {
  const out = await digest.sendNow(db, req);
  if (out.sent) audit.log(req, { action: "agent.digest.send_now", entityType: "agent_digest", entityId: out.digest.id, after: { bells: out.digest.bells, source: out.digest.source } });
  res.json(out);
}));

// ---------- settings and key ----------

function settingsOut() {
  const spent = meter.monthToDateMicro(db);
  const cap = meter.capUsd(db);
  return {
    key: keyFile.keyStatus(),
    enabled: settings.get(db, "agents.enabled") === "1",
    ordering: { enabled: settings.get(db, "agents.ordering_enabled") === "1" },
    monthlyCapUsd: cap,
    monthToDateUsd: Math.round(spent / 1e4) / 100,
    warnAt80: spent >= cap * 0.8 * 1e6,
  };
}

r.get("/settings", "agent.manage", handle((req, res) => {
  res.json(settingsOut());
}));

r.put("/settings", "agent.manage", handle((req, res) => {
  const b = body(req);
  const changes = [];
  if (b.enabled !== undefined) {
    if (typeof b.enabled !== "boolean") throw bad("enabled must be true or false");
    changes.push(["agents.enabled", b.enabled ? "1" : "0"]);
  }
  if (b.ordering !== undefined) {
    if (!b.ordering || typeof b.ordering !== "object" || typeof b.ordering.enabled !== "boolean") throw bad("ordering.enabled must be true or false");
    changes.push(["agents.ordering_enabled", b.ordering.enabled ? "1" : "0"]);
  }
  if (b.monthlyCapUsd !== undefined) {
    const v = Number(b.monthlyCapUsd);
    if (!Number.isFinite(v) || v < 1 || v > 500 || Math.round(v * 100) !== v * 100) throw bad("The monthly cap must be US$1 to US$500");
    changes.push(["agents.monthly_cap_usd", String(v)]);
  }
  if (!changes.length) throw bad("Nothing to change");
  db.transaction(() => {
    for (const [k, v] of changes) settings.set(db, k, v, req);
  })();
  res.json(settingsOut());
}));

r.put("/key", "agent.manage", handle((req, res) => {
  const b = body(req);
  keyFile.setKey(b.key);
  audit.log(req, { action: "agent.key.set", entityType: "settings", entityId: "anthropic-api-key" });
  res.json(settingsOut());
}));

r.delete("/key", "agent.manage", handle((req, res) => {
  keyFile.clearKey();
  audit.log(req, { action: "agent.key.clear", entityType: "settings", entityId: "anthropic-api-key" });
  res.json(settingsOut());
}));

module.exports = r.router;
