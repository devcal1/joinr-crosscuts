// A stand-in for the local tagging LLM (Ollama), for ci/smoke-photo-approval.sh.
//   node fake-ollama.js PORT
// GET /_control/requests: what it was asked. POST /_control/mode {"mode": "ok" | "bad" | "nomodel"}.
const http = require("http");
let mode = "ok", asked = [];
http.createServer((req, res) => {
  let text = "";
  req.on("data", (d) => (text += d));
  req.on("end", () => {
    const send = (code, body) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); };
    if (req.url === "/_control/requests") return send(200, asked);
    if (req.url === "/_control/mode") { mode = JSON.parse(text).mode; asked = []; return send(200, { mode }); }
    if (req.url === "/api/tags") return send(200, { models: mode === "nomodel" ? [] : [{ name: "qwen3.5:9b" }] });
    if (req.url !== "/api/chat") return send(404, {});
    const b = JSON.parse(text);
    const step = b.messages.length;
    asked.push({ step, model: b.model, images: (b.messages[0].images || []).length, words: b.messages.map((m) => m.content).join(" ") });
    if (mode === "bad") return send(200, { message: { content: "not json" } });
    const content = step === 1 ? { room: "kitchen" } : { tags: ["White Shaker Doors", "white shaker door", "wooden benchtop", "no handles", "<b>brass</b> handles", "oak floor", "Light Oak-Look Panels", "unfinished plasterboard splashback", "x".repeat(60), 7] };
    send(200, { message: { content: JSON.stringify(content) } });
  });
}).listen(Number(process.argv[2]), "127.0.0.1");
