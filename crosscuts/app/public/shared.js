// Shared helpers for the schedule/workers pages (plain global functions, no
// build step — load this before the page's own script).

async function api(path, options) {
  const res = await fetch(path, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options && options.headers) },
  });
  if (res.status === 401 && !location.pathname.startsWith("/login.html")) {
    const body = await res.json().catch(() => ({}));
    const next = encodeURIComponent(location.pathname + location.search);
    location.href = (body.locked ? "/login.html?locked=1&next=" : "/login.html?next=") + next;
    return new Promise(() => {}); // never resolves: the page is navigating away, so callers must not toast
  }
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw Object.assign(new Error(body.error || `Request failed (${res.status})`), { status: res.status, body });
  }
  if (res.status === 204) return null;
  return res.json();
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
