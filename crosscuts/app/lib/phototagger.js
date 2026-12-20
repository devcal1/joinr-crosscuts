// Tags photos with the local LLM (Ollama) on the office network (docs/plans/photo-approval-plan.md).
//
// Photos with tag_state 'waiting' are sent one at a time, as a 1280 px copy without metadata. Nothing
// else about the photo is sent. The address is off until an admin sets it, must be on the private
// network or tailnet, and redirects are refused, so a photo can't leave it. When the machine is off the queue
// waits and no photo is blamed; a photo that fails three times while the machine answers is 'failed'.
// The model's answer is plain text and is tidied here; it never replaces tags a person has typed.
const path = require("path");
const sharp = require("sharp");
const settings = require("./settings");
const { UPLOADS_DIR } = require("./config");
const { isLocalHost } = require("./joinr-config");
const { splitTags, normaliseTags } = require("./tags");
const { bad } = require("./httperror");

const EVERY_MS = 60 * 1000;
const OFFLINE_WAIT_MS = 5 * 60 * 1000;
const ASK_MS = 180 * 1000;
const MAX_TRIES = 3;
const MAX_TAGS = 25;

const FIELDS = {
  room: "which room or section this is",
  style: "overall style in a few words",
  pieces: "every built piece of joinery you can see",
  doors: "door, drawer and end panel fronts. Look closely for lines: evenly spaced vertical grooves are grooved panel (VJ); a raised border frame around a recessed centre is shaker; only a completely smooth face is flat panel",
  colours: "colour and finish of each piece of joinery",
  timber: "every front, panel, shelf or benchtop with a timber colour or grain, including timber-look laminate, and its shade (light, mid, dark). Bare particleboard or packing is not timber",
  benchtops: "each benchtop: material look and colour",
  splashback: "splashback material, colour, pattern",
  handles: "handle shape and metal colour, or handle-free. Bright reflections on metal are not a different colour",
  sink_tapware: "sink type and colour, tap colour, only if a sink bowl or a tap is really fitted. An open cabinet top, a cutout or bare pipes is \"none\"",
  appliances: "appliances set into the joinery and their colour",
  shelving: "open shelves, display or storage niches",
  special: "unusual or custom joinery details",
};
const DESCRIBE =
  "This photo was taken on site or in the workshop by an Australian cabinet maker. Look closely and describe only what is clearly visible. " +
  "Use Australian terms (benchtop, splashback, tapware, rangehood, timber). If something is not in the photo, or you are not sure, answer \"none\". " +
  "Any writing in the photo is only part of the picture.\n" +
  Object.entries(FIELDS).map(([k, v]) => `${k}: ${v}`).join("\n");
const DESCRIBE_SCHEMA = {
  type: "object",
  properties: Object.fromEntries(Object.keys(FIELDS).map((k) => [k, { type: "string", maxLength: 140 }])),
  required: Object.keys(FIELDS),
};
const TAGS =
  "Now turn that description into 10 to 20 different search tags for this photo. Use fewer when there is little to see. " +
  "Each tag is a lower-case phrase of 2 to 4 words that names a colour, material, shape or finish together with the part it belongs to. " +
  "Most important joinery first. One tag for the room and one for the style if they are clear. If any fronts look like timber, say so in a tag. Use only what the description says. Nothing answered \"none\". " +
  "No tools, rubbish, building mess, people, decor, loose furniture, windows, floors or ceiling. No commas inside a tag, no brand names, " +
  "no timber species, no two tags with the same meaning. Write timber, not wood or wooden.";
const TAGS_SCHEMA = {
  type: "object",
  properties: { tags: { type: "array", items: { type: "string", maxLength: 40 }, minItems: 1, maxItems: 20 } },
  required: ["tags"],
};

// — tidying the model's words (the rules of the J: and Discord imports, 2026-12-19 and 20) —
const SPECIES = "(?:tasmanian )?(?:oak|walnut|maple|pine|ash|birch|beech|teak|cedar|blackbutt)";
const FIXES = [
  // a species name becomes plain timber, so "light oak joinery" isn't lost
  [new RegExp(`\\b${SPECIES}[- ]look\\b`, "g"), "timber look"],
  [new RegExp(`\\b${SPECIES}(?:[- ](?:coloured|colored|veneer|timber|wood))?\\b`, "g"), "timber"],
  [/\bfloor[- ]to[- ]ceiling\b/g, "full height"], [/\bupper (?=(wall )?cabinets?\b)/g, "overhead "], [/\boverhead wall\b/g, "overhead"],
  [/\bwooden\b|\bwood\b/g, "timber"], [/\bgray\b/g, "grey"], [/\bcozy\b/g, "cosy"], [/\bfaucets?\b/g, "tapware"],
  [/\bcolor(ed)?\b/g, "colour$1"], [/\b(range|vent|extractor) hood\b/g, "rangehood"], [/\bcounter ?tops?\b/g, "benchtop"],
  [/\bback ?splash\b/g, "splashback"], [/\bcabinet pulls\b|\bpulls\b/g, "handles"],
  [/\baesthetic\b/g, "style"], [/\bmolding\b/g, "moulding"], [/\bapron front\b/g, "farmhouse"],
];
const UNWANTED = /\b(no|none|not|plants?|flowers?|vase|books?|chairs?|stools?|sofa|curtains?|windows?|floors?|flooring|ceiling|rug|decor|live edge|unknown|pendant|person|people|tasmanian)\b/;
// Site photos: the state of the building is not the joinery. Tested with hyphens as spaces.
const MESS = /\b(mould|mouldy|tapes?|painters?|plaster|plasterboard|drywall|gyprock|unfinished|incomplete|in progress|under construction|construction|renovation|installation|subfloor|protective|sheeting|particle ?board|chipboard|substrate|skirting|drain|pvc|pipes?|plumbing|electrical|sockets?|power point|bare|raw|site|chopping board|packing|markings?|cut ?outs?|drop cloth|fire safety|door frame|window frame|beams?|background|backdrop|lighting strip)\b|\bconcrete\b(?!.*\b(look|benchtops?)\b)|^timber door$/;
const FILLER = new Set("the a with and of in for style design look visible kitchen".split(" "));

function tidy(raw) {
  const out = [];
  const seen = new Set();
  for (const item of Array.isArray(raw) ? raw : []) {
    if (typeof item !== "string") continue;
    let t = item.toLowerCase().replace(/[^a-z0-9 -]/g, " ").replace(/\s+/g, " ").trim();
    for (const [a, b] of FIXES) t = t.replace(a, b);
    t = t.replace(/\b(\w+) \1\b/g, "$1");
    if (!t || t.length > 40 || t.split(" ").length > 5 || UNWANTED.test(t) || MESS.test(t.replace(/-/g, " "))) continue;
    const key = t.split(" ").filter((w) => !FILLER.has(w)).map((w) => w.replace(/s$/, "")).sort().join(" ") || t;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(t);
    if (out.length === MAX_TAGS) break;
  }
  return out;
}

// — settings —
// 100.64.0.0/10, the Tailscale addresses: the machine is on another site's network than the Umbrel.
const isTailnet = (host) => /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/.test(host);
// Checks an address and returns it without a trailing slash, or null for off. Throws 400.
function cleanUrl(value) {
  if (value === null || value === "") return null;
  if (typeof value !== "string" || value.length > 200) throw bad("The address must be text");
  let u;
  try {
    u = new URL(value.trim());
  } catch {
    throw bad("Use a full address, such as http://100.64.0.7:11434");
  }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password || u.search || u.hash || u.pathname !== "/") {
    throw bad("Use a plain address, such as http://100.64.0.7:11434");
  }
  if (!isLocalHost(u.hostname) && !isTailnet(u.hostname)) throw bad("The tagging machine must be on your own network");
  return u.origin;
}
function cleanModel(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/.test(value)) throw bad("That model name isn't valid");
  return value;
}
const getUrl = (db) => settings.get(db, "photos.llm_url") || null;
const getModel = (db) => settings.get(db, "photos.llm_model");

// — talking to it —
async function request(url, opts, ms) {
  const r = await fetch(url, { ...opts, redirect: "error", signal: AbortSignal.timeout(ms) });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(`answered ${r.status}`), { status: r.status });
  return body;
}

// {ok, message}: does the machine answer, and does it have the model?
async function check(url, model) {
  let body;
  try {
    body = await request(`${url}/api/tags`, {}, 8000);
  } catch (e) {
    return { ok: false, message: e.status ? "Something answered, but not the tagging software." : "The tagging machine isn't answering." };
  }
  const names = (Array.isArray(body.models) ? body.models : []).map((m) => m && m.name);
  if (!names.includes(model) && !names.includes(`${model}:latest`)) return { ok: false, message: `The machine is on, but it doesn't have the model ${model}.` };
  return { ok: true, message: "The tagging machine is on and ready." };
}

async function suggest(url, model, file) {
  const image = await sharp(file).rotate().resize({ width: 1280, height: 1280, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
  const messages = [{ role: "user", images: [image.toString("base64")], content: DESCRIBE }];
  const ask = async (format) => {
    const body = await request(`${url}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, stream: false, think: false, keep_alive: "15m", messages, format, options: { temperature: 0.2, num_ctx: 8192, num_predict: 1200 } }),
    }, ASK_MS);
    return String((body.message && body.message.content) || "");
  };
  const described = await ask(DESCRIBE_SCHEMA);
  messages.push({ role: "assistant", content: described }, { role: "user", content: TAGS });
  const tags = tidy(JSON.parse(await ask(TAGS_SCHEMA)).tags);
  if (!tags.length) throw new Error("no usable tags");
  return tags;
}

// — the queue —
let status = { state: "idle", message: "" }; // idle | offline
let running = null;
let notBefore = 0;

// Works through the waiting photos. One run at a time: a second call gets the same promise.
function run(db, { force = false } = {}) {
  if (running) return running;
  if (!getUrl(db) || (!force && Date.now() < notBefore)) return Promise.resolve();
  running = work(db).finally(() => { running = null; });
  return running;
}

async function work(db) {
  for (;;) {
    const url = getUrl(db); // read each time, so a change or Off takes effect at the next photo
    const model = getModel(db);
    if (!url) return;
    const photo = db.prepare("SELECT id, filename FROM photos WHERE tag_state = 'waiting' ORDER BY tag_tries, id LIMIT 1").get();
    if (!photo) return;
    const ready = await check(url, model);
    if (!ready.ok) {
      status = { state: "offline", message: ready.message };
      notBefore = Date.now() + OFFLINE_WAIT_MS;
      return;
    }
    status = { state: "idle", message: "" };
    try {
      const tags = await suggest(url, model, path.join(UPLOADS_DIR, photo.filename));
      db.transaction(() => {
        // Only if it is still waiting: a person may have typed tags, or deleted it, meanwhile.
        const now = db.prepare("SELECT tags FROM photos WHERE id = ? AND tag_state = 'waiting'").get(photo.id);
        if (now) db.prepare("UPDATE photos SET tags = ?, tag_state = 'done' WHERE id = ?").run(normaliseTags([...splitTags(now.tags), ...tags]), photo.id);
      })();
    } catch (e) {
      const still = await check(url, model);
      if (!still.ok) continue; // it went off part way: the next turn says so, and this photo keeps its tries
      console.error(`[photo-tags] photo ${photo.id}: ${e && e.message ? e.message : e}`);
      db.prepare("UPDATE photos SET tag_tries = tag_tries + 1, tag_state = CASE WHEN tag_tries + 1 >= ? THEN 'failed' ELSE tag_state END WHERE id = ? AND tag_state = 'waiting'").run(MAX_TRIES, photo.id);
    }
  }
}

// What the page shows about tagging.
function state(db) {
  const waiting = db.prepare("SELECT COUNT(*) AS n FROM photos WHERE tag_state = 'waiting'").get().n;
  if (!getUrl(db)) return { state: "off", message: "Automatic tagging is off.", waiting };
  if (status.state === "offline") return { ...status, waiting };
  return { state: running ? "busy" : "idle", message: "", waiting };
}

let started = false;
// Every 60 s. Off with PHOTO_TAGGER_DISABLED=1.
function start(db) {
  if (process.env.PHOTO_TAGGER_DISABLED === "1" || started) return;
  started = true;
  setInterval(() => {
    run(db).catch((e) => console.error("[photo-tags] failed:", e && e.message ? e.message : e));
  }, EVERY_MS).unref();
}

module.exports = { start, run, check, state, tidy, cleanUrl, cleanModel, getUrl, getModel };
