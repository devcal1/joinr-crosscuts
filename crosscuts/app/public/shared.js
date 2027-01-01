// Shared helpers for the schedule/workers pages (plain global functions, no
// build step — load this before the page's own script).

// Identical plain GETs in progress share one request; each caller parses its own copy of the answer.
// A request over 10 s old is not joined, so one that has stalled can't hold up a later reload.
const apiGets = new Map(); // path -> { at, answer }

// Nothing is shared across a write: any request but a GET or HEAD, from api() or a page's own fetch(),
// empties the list when it starts and when it is answered. Otherwise fetch is passed straight through
// (here to shell/busy.js's wrapper, which every page loads first).
(function () {
  const inner = window.fetch;
  const clear = () => apiGets.clear();
  window.fetch = function (input, init) {
    const method = (init && init.method) || (input && input.method) || "GET";
    if (/^(GET|HEAD)$/i.test(method)) return inner.apply(this, arguments);
    clear();
    const answer = inner.apply(this, arguments);
    answer.then(clear, clear); // registered first, so it runs before the caller sees the answer
    return answer;
  };
})();

async function api(path, options) {
  const send = async () => {
    const r = await fetch(path, {
      ...options,
      headers: { "Content-Type": "application/json", ...(options && options.headers) },
    });
    return { status: r.status, ok: r.ok, text: r.status === 204 ? "" : await r.text() };
  };
  let res;
  if (options) {
    res = await send();
  } else {
    const sent = window.ccPage && window.ccPage.answer(path); // it came with the page (shell/page.js)
    if (sent) return sent;
    let get = apiGets.get(path);
    if (!get || Date.now() - get.at > 10000) {
      get = { at: Date.now(), answer: send() };
      apiGets.set(path, get);
    }
    try {
      res = await get.answer;
    } finally {
      if (apiGets.get(path) === get) apiGets.delete(path);
    }
  }
  const errorBody = () => {
    try {
      return JSON.parse(res.text);
    } catch {
      return {};
    }
  };
  if (res.status === 401 && !location.pathname.startsWith("/login.html")) {
    const body = errorBody();
    const next = encodeURIComponent(location.pathname + location.search);
    location.href = (body.locked ? "/login.html?locked=1&next=" : "/login.html?next=") + next;
    return new Promise(() => {}); // never resolves: the page is navigating away, so callers must not toast
  }
  if (!res.ok) {
    const body = errorBody();
    throw Object.assign(new Error(body.error || `Request failed (${res.status})`), { status: res.status, body });
  }
  if (res.status === 204) return null;
  return JSON.parse(res.text);
}

// Issue an invoice. One whose due date has already passed is issued only once the person says so (null: they said no).
async function issueInvoice(id, body) {
  const post = (b) => api("/api/invoices/" + id + "/issue", { method: "POST", body: JSON.stringify(b) });
  try {
    return await post(body);
  } catch (e) {
    if (!e.body || e.body.needsConfirm !== "dueDate") throw e;
    return confirm(e.message) ? post({ ...body, confirmDueDate: e.body.dueDate }) : null;
  }
}

function toast(msg, ms) {
  const el = document.createElement("div");
  el.textContent = msg;
  el.style.cssText =
    "position:fixed;bottom:20px;left:50%;transform:translateX(-50%);background:var(--surface);" +
    "color:var(--body);border:1px solid var(--hairline);border-radius:var(--r-card);padding:8px 14px;" +
    "font-family:var(--font);font-size:13px;z-index:50";
  document.body.appendChild(el);
  setTimeout(() => el.remove(), ms || 1800);
}

function guarded(fn) {
  return async (...args) => {
    try {
      await fn(...args);
    } catch (e) {
      toast(`Error: ${e.message}`);
    }
  };
}

// Kept in sync by hand with hueColors() in server.js — the server copy is
// authoritative (it colors the chips the board and JPG export show); this one
// drives the workers-page hue-slider preview and the names on Pipeline tiles and the job page
// (jobpeople.js: a person's chip takes their linked worker's colour).
// lbg/lfg is the light-mode pair (0.2.30); hueChip() picks the pair for the current theme.
function hueColors(hue) {
  return {
    bg: `oklch(30% 0.06 ${hue})`,
    fg: `oklch(86% 0.10 ${hue})`,
    lbg: `oklch(92% 0.05 ${hue})`,
    lfg: `oklch(36% 0.10 ${hue})`,
  };
}
// { bg, fg } for the current theme. Takes a hue number or an object carrying bg/fg/lbg/lfg.
function hueChip(src) {
  const c = typeof src === "object" && src ? src : hueColors(src);
  // Print never changes (theme-plan.md): while printing, the dark pair is used whatever the theme.
  const light = (document.documentElement.dataset.theme === "light" || document.documentElement.dataset.theme === "teal") && c.lbg && !window.ccPrinting;
  return light ? { bg: c.lbg, fg: c.lfg } : { bg: c.bg, fg: c.fg };
}

// Phones: swipe left for what comes next (step(1)), right for what came before (step(-1)); the phone
// Planner and the phone board. Only a quick, mostly sideways stroke of one finger counts; one from the
// screen's edge is the phone's own Back. The box needs touch-action: pan-y pinch-zoom.
function swipeSteps(box, step) {
  const EDGE = 24, FAR = 50, SLOW_MS = 800;
  let start = null;
  box.addEventListener("touchstart", (e) => {
    const t = e.touches[0];
    const ok = e.touches.length === 1 && t.clientX > EDGE && t.clientX < window.innerWidth - EDGE;
    start = ok ? { x: t.clientX, y: t.clientY, at: e.timeStamp } : null;
  }, { passive: true });
  box.addEventListener("touchcancel", () => { start = null; });
  box.addEventListener("touchend", (e) => {
    const s = start;
    start = null;
    if (!s || e.timeStamp - s.at > SLOW_MS) return;
    const dx = e.changedTouches[0].clientX - s.x;
    const dy = e.changedTouches[0].clientY - s.y;
    if (Math.abs(dx) < FAR || Math.abs(dx) < 2 * Math.abs(dy)) return;
    if (e.cancelable) e.preventDefault(); // not a tap on what is under the finger
    step(dx < 0 ? 1 : -1);
  });
}
