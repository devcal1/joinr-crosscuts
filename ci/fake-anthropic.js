#!/usr/bin/env node
// A stand-in for the Claude Messages API, for the department helper smoke test (ci/smoke-agents.sh,
// 0.2.38). It sends nothing anywhere and has no model: it answers from a script the test loads.
// Dependency-free; listens on 127.0.0.1 only.
//
//   node fake-anthropic.js <port> <key>
//
// The API (the key as x-api-key, or as Authorization: Bearer <key> as SDK 1.x sends it; 401 otherwise):
//   POST /v1/messages      streaming (stream: true, server-sent events) or not. Each call takes the next
//                          scripted response; with none left it answers a short text, end_turn.
// Control endpoints (no auth; test use only):
//   POST /_control/script   {responses: [...]} replaces the queue. A response is one of:
//                             {content: [{type:"text", text} | {type:"tool_use", name, input}],
//                              stop_reason?: "end_turn" | "tool_use" | "refusal" | "max_tokens",
//                              usage?: {input_tokens, output_tokens, cache_read_input_tokens, ...}}
//                             {error: {status, type, message}}     an HTTP error
//                             {drop: true}                          the connection is dropped
//   GET  /_control/requests what was received, oldest first: {headers (the key shown only as present
//                           and matching or not), body}
//   POST /_control/reset    clears the queue and the requests
//   POST /_control/exit     ends the process
"use strict";
const http = require("http");

const port = Number(process.argv[2]);
const key = process.argv[3];
if (!port || !key) {
  console.error("usage: node fake-anthropic.js <port> <key>");
  process.exit(2);
}

let queue = [];
let requests = [];
let seq = 0;

function readBody(req) {
  return new Promise((resolve) => {
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => resolve(data));
  });
}

function json(res, status, obj) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(obj));
}

function message(r, model) {
  seq++;
  const content = (r.content || [{ type: "text", text: "OK (fake)" }]).map((b, i) =>
    b.type === "tool_use" ? { type: "tool_use", id: b.id || `toolu_fake_${seq}_${i}`, name: b.name, input: b.input || {} } : { type: "text", text: b.text || "" }
  );
  const stop = r.stop_reason || (content.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn");
  const usage = Object.assign({ input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, r.usage || {});
  return { id: `msg_fake_${seq}`, type: "message", role: "assistant", model, content, stop_reason: stop, stop_sequence: null, usage };
}

function sse(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function stream(res, msg) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  sse(res, "message_start", {
    type: "message_start",
    message: { ...msg, content: [], stop_reason: null, usage: { ...msg.usage, output_tokens: 1 } },
  });
  msg.content.forEach((b, index) => {
    if (b.type === "text") {
      sse(res, "content_block_start", { type: "content_block_start", index, content_block: { type: "text", text: "" } });
      const parts = b.text.match(/.{1,20}/gs) || [""];
      for (const p of parts) sse(res, "content_block_delta", { type: "content_block_delta", index, delta: { type: "text_delta", text: p } });
    } else {
      sse(res, "content_block_start", { type: "content_block_start", index, content_block: { type: "tool_use", id: b.id, name: b.name, input: {} } });
      sse(res, "content_block_delta", { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: JSON.stringify(b.input) } });
    }
    sse(res, "content_block_stop", { type: "content_block_stop", index });
  });
  sse(res, "message_delta", { type: "message_delta", delta: { stop_reason: msg.stop_reason, stop_sequence: null }, usage: { output_tokens: msg.usage.output_tokens } });
  sse(res, "message_stop", { type: "message_stop" });
  res.end();
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const raw = await readBody(req);
  if (url.pathname === "/_control/script" && req.method === "POST") {
    try {
      queue = (JSON.parse(raw || "{}").responses || []).slice();
    } catch {
      return json(res, 400, { error: "bad json" });
    }
    return json(res, 200, { queued: queue.length });
  }
  if (url.pathname === "/_control/requests" && req.method === "GET") return json(res, 200, { requests });
  if (url.pathname === "/_control/reset" && req.method === "POST") {
    queue = [];
    requests = [];
    return json(res, 200, { ok: true });
  }
  if (url.pathname === "/_control/exit" && req.method === "POST") {
    json(res, 200, { ok: true });
    return setTimeout(() => process.exit(0), 50);
  }
  if (url.pathname === "/v1/messages" && req.method === "POST") {
    let body = {};
    try {
      body = JSON.parse(raw || "{}");
    } catch {
      return json(res, 400, { type: "error", error: { type: "invalid_request_error", message: "bad json" } });
    }
    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization || "");
    const given = req.headers["x-api-key"] || (bearer ? bearer[1] : "");
    requests.push({
      headers: {
        apiKeyPresent: !!given,
        apiKeyMatches: given === key,
        beta: req.headers["anthropic-beta"] || null,
        version: req.headers["anthropic-version"] || null,
      },
      body,
    });
    if (given !== key) {
      return json(res, 401, { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } });
    }
    const r = queue.length ? queue.shift() : {};
    if (r.drop) {
      req.socket.destroy();
      return;
    }
    if (r.error) {
      return json(res, r.error.status || 500, { type: "error", error: { type: r.error.type || "api_error", message: r.error.message || "fake error" } });
    }
    const msg = message(r, body.model || "claude-sonnet-5-5");
    if (body.stream) return stream(res, msg);
    return json(res, 200, msg);
  }
  json(res, 404, { error: "not found" });
});

server.listen(port, "127.0.0.1", () => console.log(`fake-anthropic listening on 127.0.0.1:${port}`));
