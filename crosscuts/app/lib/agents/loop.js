// One question to a department helper (0.2.38, docs/plans/agents-contracts.md section 4).
//
// ask() loads the person's conversation, sends Claude the fixed instructions, the handbook (cached),
// the tools this person may use and the conversation, streams the answer back through emit(), runs the
// tools as the person, and stores the turn only when it has finished (never half-done). Every response's
// usage goes to the meter. Errors become one plain sentence for the panel; nothing here can stop the
// server.
const Anthropic = require("@anthropic-ai/sdk");
const settings = require("../settings");
const { sydneyToday } = require("../time");
const { HttpError } = require("../httperror");
const keyFile = require("./key");
const meter = require("./meter");
const handbooks = require("./handbooks");
const prompt = require("./prompt");
// Read tool sets, offered side by side by key (Release 1.1: Projects joins Ordering in one helper; 1.2: the Planner).
const TOOL_SETS = [require("./tools-ordering"), require("./tools-projects"), require("./tools-planner")];
const actions = require("./actions");

const MODEL = "claude-sonnet-5-5";
const MAX_TOOL_CALLS = 10;
const MAX_TURNS = 40;
const TEXT_MAX = 2000;
const busy = new Set(); // user ids with a question in flight

const MESSAGES = {
  off: "The Ordering helper is switched off.",
  no_key: "The Ordering helper isn't set up yet.",
  cap_reached: "Paused: this month's helper budget is used up.",
  no_access: "You don't have the Ordering helper.",
  unavailable: "The Ordering helper isn't available right now. Try again in a minute.",
  busy: "The helper is busy. Try again in a minute.",
  bad_key: "The helper's API key isn't working. An administrator needs to check it on the Settings page.",
  refusal: "The helper can't help with that one.",
  empty: "The helper gave no answer. Try asking again.",
};

function has(req, keys) {
  const p = req && req.user && req.user.perms;
  return !!p && keys.some((k) => p.has(k));
}

// {available, reason}. Checked before every question and by GET /api/agents/status.
function availability(db, req, dept = "ordering") {
  if (!has(req, [`agent.${dept}`])) return { available: false, reason: "no_access" };
  if (settings.get(db, "agents.enabled") !== "1" || settings.get(db, `agents.${dept}_enabled`) !== "1") {
    return { available: false, reason: "off" };
  }
  if (!keyFile.getKey()) return { available: false, reason: "no_key" };
  if (meter.capReached(db)) return { available: false, reason: "cap_reached" };
  return { available: true };
}

function client() {
  // Key and URL always passed: the SDK never falls back to environment variables or a login profile.
  return new Anthropic({ apiKey: keyFile.getKey(), authToken: null, baseURL: keyFile.getBaseUrl(), maxRetries: 2, timeout: 120000 });
}

function conversationFor(db, req, dept, conversationId) {
  if (conversationId === undefined || conversationId === null || conversationId === "") return null;
  const id = Number(conversationId);
  if (!Number.isSafeInteger(id) || id < 1) throw new HttpError(400, "conversationId must be a conversation id");
  const c = db.prepare("SELECT * FROM agent_conversations WHERE id = ? AND user_id = ? AND dept = ?").get(id, req.user.id, dept);
  if (!c) throw new HttpError(404, "Not found");
  return c;
}

function history(db, conversationId) {
  if (!conversationId) return [];
  return db
    .prepare("SELECT role, content_json FROM agent_messages WHERE conversation_id = ? ORDER BY seq")
    .all(conversationId)
    .map((m) => ({ role: m.role, content: JSON.parse(m.content_json) }));
}

function textOf(content) {
  return (Array.isArray(content) ? content : [])
    .filter((b) => b && b.type === "text" && typeof b.text === "string")
    .map((b) => b.text)
    .join("");
}

// The tool list for this person: read tools they hold a key for, then the propose_ tools. Fixed order
// for a given key set, so the cached prefix holds.
function readToolsFor(req) {
  return TOOL_SETS.flatMap((set) => set.toolsFor(req).map((tool) => ({ tool, set })));
}

function toolsFor(req) {
  const reads = readToolsFor(req).map(({ tool: t }) => ({ name: t.name, description: t.description, input_schema: t.input_schema }));
  return [...reads, ...actions.toolDefs(req)];
}

// The fixed instructions, then each handbook the helper reads (Ordering, then Projects), with
// cache_control on the last block so the whole prefix is cached.
function systemFor(db, dept) {
  const books = prompt.handbooksFor(dept).map((d) => ({
    type: "text",
    text: handbooks.bodyText(db, d) || `(The ${prompt.DEPT_LABELS[d] || d} handbook is empty.)`,
  }));
  books[books.length - 1].cache_control = { type: "ephemeral" };
  return [{ type: "text", text: prompt.instructions(dept) }, ...books];
}

async function runTool(db, req, block, conversationId, emit) {
  const name = block.name;
  const input = block.input && typeof block.input === "object" ? block.input : {};
  try {
    if (name.startsWith("propose_")) {
      const out = actions.propose(db, req, { kind: name.slice(8), input, conversationId });
      emit("card", out.card);
      return { content: JSON.stringify({ actionId: out.actionId, mode: out.mode, summary: out.summary }) };
    }
    const found = readToolsFor(req).find(({ tool: t }) => t.name === name);
    if (!found) return { content: JSON.stringify({ error: "That tool isn't available to this person." }), is_error: true };
    const out = await found.set.run(found.tool, { db, req }, input);
    return { content: JSON.stringify(out === undefined ? null : out) };
  } catch (e) {
    if (e && typeof e.status === "number" && e.status >= 400 && e.status < 500) {
      return { content: JSON.stringify({ refused: e.message }), is_error: true };
    }
    console.error(`[agents] tool ${name} failed:`, e && e.code ? e.code : e && e.name ? e.name : "unknown");
    return { content: JSON.stringify({ error: "That lookup failed inside Crosscuts." }), is_error: true };
  }
}

function plain(err) {
  if (err instanceof Anthropic.RateLimitError) return MESSAGES.busy;
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) return MESSAGES.bad_key;
  return MESSAGES.unavailable;
}

function safeCode(e) {
  if (e && typeof e.status === "number") return `HTTP ${e.status}`;
  if (e && typeof e.name === "string" && /^[A-Za-z]{1,40}$/.test(e.name)) return e.name;
  return "unknown";
}

// emit(event, data): 'text' {text}, 'card' {...}, 'done' {conversationId}, 'error' {message}.
async function ask(db, req, { dept = "ordering", conversationId, text }, emit) {
  if (typeof text !== "string" || !text.trim()) throw new HttpError(400, "Type a question");
  if (text.length > TEXT_MAX) throw new HttpError(400, `A question can be at most ${TEXT_MAX} characters`);
  const avail = availability(db, req, dept);
  if (!avail.available) throw new HttpError(avail.reason === "no_access" ? 403 : 503, MESSAGES[avail.reason], { reason: avail.reason });
  const convo = conversationFor(db, req, dept, conversationId);
  if (convo && convo.turns >= MAX_TURNS) {
    throw new HttpError(409, "This conversation is full. Start a new chat.", { reason: "full" });
  }
  if (busy.has(req.user.id)) throw new HttpError(409, "Still answering your last question.", { reason: "busy" });
  busy.add(req.user.id);
  try {
    const past = history(db, convo && convo.id);
    const ctx = prompt.turnContext({ today: sydneyToday(), user: req.user, perms: req.user.perms });
    const fresh = [{ role: "user", content: [{ type: "text", text: `${ctx}\n\n${text.trim()}` }], display: text.trim() }];
    const tools = toolsFor(req);
    const system = systemFor(db, dept);
    const api = client();
    let toolCalls = 0;
    let shown = "";
    // Cards made during this turn need a conversation id; make the conversation first (empty) when new,
    // and delete it again if the turn fails before anything is stored.
    let cid = convo ? convo.id : null;
    let createdHere = false;
    if (!cid) {
      const now = new Date().toISOString();
      cid = Number(
        db.prepare("INSERT INTO agent_conversations (dept, user_id, started_at, last_at, turns) VALUES (?, ?, ?, ?, 0)").run(dept, req.user.id, now, now)
          .lastInsertRowid
      );
      createdHere = true;
    }
    try {
      for (let round = 0; round < MAX_TOOL_CALLS + 3; round++) {
        const messages = [...past, ...fresh].map((m) => ({ role: m.role, content: m.content }));
        const stream = api.beta.messages.stream({
          model: MODEL,
          max_tokens: 16000,
          betas: ["server-side-fallback-2026-07-01"],
          fallbacks: "default",
          output_config: { effort: "medium" },
          system,
          tools,
          messages,
        });
        // A new round's text starts a new paragraph after the previous round's text.
        let gap = shown.length > 0 && !/\n\s*$/.test(shown);
        stream.on("text", (delta) => {
          if (gap && delta) {
            shown += "\n\n";
            emit("text", { text: "\n\n" });
            gap = false;
          }
          shown += delta;
          emit("text", { text: delta });
        });
        const msg = await stream.finalMessage();
        meter.record(db, { userId: req.user.id, dept, purpose: "chat", model: msg.model || MODEL, usage: msg.usage });
        fresh.push({ role: "assistant", content: msg.content, display: textOf(msg.content) });

        if (msg.stop_reason === "refusal") {
          // An empty assistant message can't be sent back next time; keep the refusal line instead.
          // A refusal can also cut a tool call off mid-way; that call never runs and is not kept.
          const kept = (msg.content || []).filter((b) => b && b.type !== "tool_use");
          fresh[fresh.length - 1].content = kept.length ? kept : [{ type: "text", text: MESSAGES.refusal }];
          emit("text", { text: (shown ? "\n\n" : "") + MESSAGES.refusal });
          fresh[fresh.length - 1].display = (fresh[fresh.length - 1].display ? fresh[fresh.length - 1].display + "\n\n" : "") + MESSAGES.refusal;
          break;
        }
        if (msg.stop_reason === "pause_turn") continue;
        const uses = msg.content.filter((b) => b && b.type === "tool_use");
        if (msg.stop_reason === "max_tokens") {
          emit("text", { text: " (cut short)" });
          if (uses.length) {
            // A tool call cut off mid-input never runs; answer each so the history stays valid.
            fresh.push({
              role: "user",
              content: uses.map((u) => ({ type: "tool_result", tool_use_id: u.id, is_error: true, content: "Cut short; not run." })),
              display: null,
            });
          }
          break;
        }
        if (!uses.length) {
          // An answer with no words can't be sent back (the API refuses an empty message), which would
          // break every later question in this conversation: store words, and show them if nothing else was.
          if (!textOf(msg.content).trim()) {
            fresh[fresh.length - 1] = { role: "assistant", content: [{ type: "text", text: MESSAGES.empty }], display: shown ? null : MESSAGES.empty };
            if (!shown) emit("text", { text: MESSAGES.empty });
          }
          break;
        }
        const results = [];
        for (const u of uses) {
          toolCalls++;
          if (toolCalls > MAX_TOOL_CALLS) {
            results.push({
              type: "tool_result",
              tool_use_id: u.id,
              is_error: true,
              content: "The limit of lookups for one question is reached. Answer now with what you have, and say what you couldn't check.",
            });
            continue;
          }
          const r = await runTool(db, req, u, cid, emit);
          results.push({ type: "tool_result", tool_use_id: u.id, content: r.content, ...(r.is_error ? { is_error: true } : {}) });
        }
        fresh.push({ role: "user", content: results, display: null });
      }
    } catch (err) {
      // Nothing of this turn is stored. Cards already made stay (they are checked again on confirm),
      // but lose their conversation if it was made for this turn.
      if (createdHere) {
        db.transaction(() => {
          db.prepare("UPDATE agent_actions SET conversation_id = NULL WHERE conversation_id = ?").run(cid);
          db.prepare("DELETE FROM agent_conversations WHERE id = ?").run(cid);
        })();
      }
      console.error("[agents] question failed:", safeCode(err));
      emit("error", { message: plain(err) });
      return { ok: false };
    }

    // A turn must end on an assistant message; if the loop stopped on tool results (limit), drop them
    // with their tool_use turn so the stored history stays valid for the next question.
    while (fresh.length > 1 && fresh[fresh.length - 1].role === "user") {
      fresh.pop();
      if (fresh.length > 1 && fresh[fresh.length - 1].role === "assistant") fresh.pop();
    }
    if (fresh[fresh.length - 1].role === "user") {
      const note = "I ran out of lookups for that question. Try asking about one job or supplier at a time.";
      emit("text", { text: (shown ? "\n\n" : "") + note });
      fresh.push({ role: "assistant", content: [{ type: "text", text: note }], display: note });
    }
    db.transaction(() => {
      const start = (db.prepare("SELECT MAX(seq) AS m FROM agent_messages WHERE conversation_id = ?").get(cid).m || 0) + 1;
      const ins = db.prepare(
        "INSERT INTO agent_messages (conversation_id, seq, role, content_json, display_text, created_at) VALUES (?, ?, ?, ?, ?, ?)"
      );
      const now = new Date().toISOString();
      fresh.forEach((m, i) => ins.run(cid, start + i, m.role, JSON.stringify(m.content), m.display === undefined ? null : m.display, now));
      db.prepare("UPDATE agent_conversations SET last_at = ?, turns = turns + 1 WHERE id = ?").run(now, cid);
    })();
    emit("done", { conversationId: cid });
    return { ok: true, conversationId: cid };
  } finally {
    busy.delete(req.user.id);
  }
}

function conversations(db, req, dept) {
  return db
    .prepare(
      `SELECT c.id, c.started_at, c.last_at, c.turns,
              (SELECT display_text FROM agent_messages m WHERE m.conversation_id = c.id AND m.role = 'user' ORDER BY seq LIMIT 1) AS first
         FROM agent_conversations c WHERE c.user_id = ? AND c.dept = ? AND c.turns > 0 ORDER BY c.last_at DESC LIMIT 20`
    )
    .all(req.user.id, dept)
    .map((c) => ({ id: c.id, startedAt: c.started_at, lastAt: c.last_at, turns: c.turns, first: c.first || "" }));
}

function conversation(db, req, dept, id) {
  const c = conversationFor(db, req, dept, id);
  const messages = db
    .prepare("SELECT role, display_text FROM agent_messages WHERE conversation_id = ? AND display_text IS NOT NULL AND display_text <> '' ORDER BY seq")
    .all(c.id)
    .map((m) => ({ role: m.role, text: m.display_text }));
  const cards = db
    .prepare("SELECT * FROM agent_actions WHERE conversation_id = ? ORDER BY id")
    .all(c.id)
    .map((r) => actions.present(db, r));
  return { id: c.id, full: c.turns >= MAX_TURNS, messages, cards };
}

module.exports = { MODEL, MESSAGES, MAX_TOOL_CALLS, MAX_TURNS, availability, ask, conversations, conversation, toolsFor, systemFor };
