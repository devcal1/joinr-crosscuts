// The helpers' 90-day sweep (0.2.38, docs/plans/agents-contracts.md section 3; Todd 2026-12-07: keep
// conversations 90 days). Deletes conversations last used more than 90 days ago with their messages.
// Cards (agent_actions) are the audit trail and stay; their conversation_id is set to null by the
// foreign key. Runs once at boot and every 6 hours; never throws.
const KEEP_DAYS = 90;
const EVERY_MS = 6 * 60 * 60 * 1000;

function sweep(db, now = Date.now()) {
  const cutoff = new Date(now - KEEP_DAYS * 86400000).toISOString();
  return db.transaction(() => {
    const ids = db.prepare("SELECT id FROM agent_conversations WHERE last_at < ?").all(cutoff).map((r) => r.id);
    for (const id of ids) {
      db.prepare("UPDATE agent_actions SET conversation_id = NULL WHERE conversation_id = ?").run(id);
      db.prepare("DELETE FROM agent_messages WHERE conversation_id = ?").run(id);
      db.prepare("DELETE FROM agent_conversations WHERE id = ?").run(id);
    }
    return ids.length;
  })();
}

function start(db) {
  if (process.env.AGENT_SWEEP_DISABLED === "1") return;
  const run = () => {
    try {
      sweep(db);
    } catch (e) {
      console.error("[agents] sweep failed:", e && e.code ? e.code : "unknown");
    }
  };
  run();
  const t = setInterval(run, EVERY_MS);
  if (t.unref) t.unref();
}

module.exports = { KEEP_DAYS, sweep, start };
