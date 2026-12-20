// People (0.2.61, docs/plans/simplify-plan.md piece 7): Employees and Users as one page. The list on the left,
// the chosen person on the right. Two kinds of thing are joined here, in the browser, and only for a viewer
// who may read both: employee files (GET /api/employees, accounts.view; writes need users.admin too) and
// logins (GET /api/users, users.admin; drawn by peoplelogin.js). A login belongs to the file of the board
// worker it is linked to; a login with no file has a line of its own, "Login only". What a viewer may not read
// is never asked for, and the server refuses it. Every piece of user text is set with textContent.
(function () {
  "use strict";

  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const DOT = "•••• ";
  const TABS = [["details", "File"], ["quals", "Qualifications"], ["log", "Admin log"], ["docs", "Documents"], ["clock", "Clock"], ["login", "Login and access"], ["board", "Board and leave"]];
  const FILE_TABS = ["details", "quals", "log", "docs", "clock"];
  const STATUS = [["full_time", "Full time"], ["part_time", "Part time"], ["casual", "Casual"], ["temporary", "Temporary"], ["other", "Other (specify)"]];
  const KINDS = [["note", "Note"], ["review", "Review"], ["pay_rise", "Pay rise"], ["warning", "Warning"], ["leave", "Leave"], ["incident", "Incident"], ["training", "Training"], ["equipment", "Equipment issued"], ["hours", "Hours change"], ["paperwork", "Paperwork"]];
  const KIND_LABEL = Object.fromEntries(KINDS);
  const FILTERS = ["current", "attention", "login", "past", "archived"];
  const LAST_KEY = "cc.employees.last";

  const $ = (id) => document.getElementById(id);
  function el(tag, props, ...kids) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === "class") node.className = v;
      else if (k === "text") node.textContent = v;
      else if (k === "on") for (const [ev, fn] of Object.entries(v)) node.addEventListener(ev, fn);
      else if (v === true) node.setAttribute(k, "");
      else if (v !== false && v != null) node.setAttribute(k, v);
    }
    for (const kid of kids) if (kid != null) node.append(kid);
    return node;
  }
  function btn(text, cls, onClick, label) {
    return el("button", { type: "button", class: "hs-btn" + (cls ? " " + cls : ""), text, "aria-label": label || null, on: { click: onClick } });
  }
  function sget(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function sset(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* blocked */ } }
  // An old Users page address can name a Settings card (/users.html#backups, in alerts already sent): the
  // browser keeps the # when /users.html forwards here, so anything that isn't ours goes on to Settings.
  const ownHash = (h) => !h || TABS.some((t) => t[0] === h) || /^user=\d+$/.test(h);
  function toSettings() {
    if (ownHash(location.hash.slice(1))) return false;
    location.replace("/settings.html" + location.hash);
    return true;
  }
  if (toSettings()) return;
  window.addEventListener("hashchange", toSettings);

  function can(key) { return window.cc && typeof window.cc.can === "function" ? !!window.cc.can(key) : false; }

  // The server's keys are camelCase; a snake_case twin is tolerated.
  function g(o, k) {
    if (!o) return undefined;
    if (o[k] !== undefined) return o[k];
    return o[k.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase())];
  }
  function str(v) { return v == null ? "" : String(v); }
  function arr(x, key) { return Array.isArray(x) ? x : x && Array.isArray(x[key]) ? x[key] : []; }
  function fmt(d) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d || "");
    return m ? Number(m[3]) + " " + MONTHS[Number(m[2]) - 1] + " " + m[1] : "";
  }
  function fmtStamp(s) {
    const d = new Date(s);
    return isNaN(d) ? fmt(s) : fmt(d.toLocaleDateString("en-CA", { timeZone: "Australia/Sydney" }));
  }
  function today() { return new Date().toLocaleDateString("en-CA", { timeZone: "Australia/Sydney" }); }
  function years(d) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d || "");
    if (!m) return "";
    const n = (Date.parse(today()) - Date.parse(d.slice(0, 10))) / (365.25 * 864e5);
    if (n < 0) return "";
    return n < 1 ? Math.round(n * 12) + " months" : Math.floor(n) + " years";
  }

  async function api(method, url, body) {
    const opts = { method, headers: { Accept: "application/json" } };
    if (body instanceof FormData) opts.body = body;
    else if (body !== undefined) { opts.headers["Content-Type"] = "application/json"; opts.body = JSON.stringify(body); }
    let res;
    try { res = await fetch(url, opts); } catch (e) { throw new Error("Couldn't reach the server. Try again."); }
    if (res.status === 401) {
      location.href = "/login.html?next=" + encodeURIComponent(location.pathname + location.search + location.hash);
      return new Promise(() => {});
    }
    if (res.status === 204) return null;
    let data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    if (!res.ok) {
      const err = new Error((data && data.error) || "Something went wrong (" + res.status + ")");
      err.status = res.status;
      throw err;
    }
    return data;
  }

  // ---------------------------------------------------------------- state
  const params = new URLSearchParams(location.search);
  const phone = window.matchMedia ? window.matchMedia("(max-width: 719px)") : { matches: false };
  let canFiles = false; // accounts.view: read the files
  let canLogins = false; // users.admin: everything about logins
  let canEdit = false; // both: change the files
  let filter = FILTERS.includes(params.get("filter")) ? params.get("filter") : "current";
  let files = []; // every employee file's line, whatever the filter
  let users = []; // every login
  let people = []; // the two joined: {id, f, u}; id is the file's ("12" or "w5"), or "u3" for a login only
  let meta = { roles: [], keys: [], presets: {}, ownerOnlyKeys: [], keyNames: {}, workers: [] };
  let workers = []; // the board's workers (board.view): colour and part-time pattern
  let alarms = null; // personId -> alarm slot numbers (alarms.manage)
  let logins = null; // peoplelogin.js, for users.admin
  let curId = null; // string: a people id
  let file = null;
  let tab = params.get("filter") === "login" ? "login" : "details";
  let qualTypes = [];
  let listSeq = 0;
  let fileSeq = 0;

  function setStatus(msg, err) {
    const s = $("emStatus");
    s.textContent = msg || "";
    s.classList.toggle("is-err", !!err);
    if (msg && s.getBoundingClientRect().top < 0) s.scrollIntoView({ block: "center" });
  }

  // ---------------------------------------------------------------- heights, as the Jobs page does
  function heights() {
    const sh = $("cc-shell");
    document.documentElement.style.setProperty("--shell-h", (sh ? Math.round(sh.getBoundingClientRect().height) : 0) + "px");
  }
  heights();
  window.addEventListener("resize", heights);
  window.addEventListener("load", heights);
  if (window.ResizeObserver && $("cc-shell")) new ResizeObserver(heights).observe($("cc-shell"));

  // ---------------------------------------------------------------- the list
  function tagsFor(f) {
    const out = [];
    if (f && f.expired) out.push(el("span", { class: "hs-badge hs-badge-stop", text: "Expired" }));
    else if (f && f.dueSoon) out.push(el("span", { class: "hs-badge hs-badge-check", text: "Due soon" }));
    if (f && f.paperworkMissing) out.push(el("span", { class: "hs-badge hs-badge-check", text: "Paperwork missing" }));
    return out;
  }

  async function loadList() {
    const mine = ++listSeq;
    let f = [];
    let u = [];
    let w = null;
    let m = null;
    const quiet = (p) => p.catch(() => null);
    try {
      [f, u, w, m] = await Promise.all([
        canFiles ? api("GET", "/api/employees?filter=all").then((x) => arr(x, "employees")) : [],
        canLogins ? api("GET", "/api/users") : [],
        can("board.view") ? quiet(api("GET", "/api/workers")) : null,
        canLogins ? quiet(api("GET", "/api/users/meta")) : null,
      ]);
    } catch (e) {
      if (mine !== listSeq) return;
      $("emRows").replaceChildren(el("p", { class: "em-empty", text: "Couldn't load the list: " + e.message }));
      return;
    }
    if (mine !== listSeq) return;
    files = f;
    users = arr(u, "users");
    if (w) workers = arr(w, "workers");
    if (m) meta = m;
    join();
    renderList();
  }

  // One line for each file, with the login linked to its board worker, then the logins left over.
  function join() {
    const byWorker = new Map(users.filter((u) => u.workerId != null).map((u) => [Number(u.workerId), u]));
    const used = new Set();
    people = files.map((f) => {
      const u = f.workerId != null && !f.mergedInto ? byWorker.get(Number(f.workerId)) || null : null;
      if (u) used.add(u.id);
      return { id: String(f.id), name: str(f.name), f, u };
    });
    for (const u of users) if (!used.has(u.id)) people.push({ id: "u" + u.id, name: str(u.displayName), f: null, u });
    people.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  }
  const entry = () => people.find((p) => p.id === curId) || null;

  // A login with no file is current while it works, and past once it is disabled.
  function inFilter({ f, u }) {
    if (filter === "login") return !!u;
    if (!f) return filter === (u.disabled ? "past" : "current");
    if (filter === "archived") return !!f.archived;
    if (f.archived) return false;
    if (filter === "past") return !!f.past;
    return !f.past && (filter !== "attention" || !!(f.flags.expired || f.flags.dueSoon || f.flags.paperworkMissing));
  }
  function matches({ name, f, u }, q) {
    return !q || [name, f && f.baseName, f && f.role, u && u.username, u && u.displayName].some((x) => str(x).toLowerCase().includes(q));
  }
  function subFor({ f, u }) {
    const login = u ? u.username + (u.disabled ? " (disabled)" : "") : "";
    if (!f) return [(canFiles ? "Login only: " : "Login: ") + login, u.isOwner ? "Owner" : ""].filter(Boolean).join(". ");
    if (f.mergedInto) return "Merged into " + str(f.mergedInto.name);
    return [f.archived ? "Archived" : "", str(f.role), f.finished ? "Finished " + fmt(f.finished) : "", f.onBoard ? "On the board" : "",
      !canLogins ? "" : u ? "Login: " + login : "No login"].filter(Boolean).join(". ");
  }

  function renderList() {
    for (const b of $("emFilters").querySelectorAll("[data-filter]")) {
      b.setAttribute("aria-pressed", b.dataset.filter === filter ? "true" : "false");
    }
    const box = $("emRows");
    const q = $("emQ").value.trim().toLowerCase();
    const list = people.filter((p) => inFilter(p) && matches(p, q));
    if (!list.length) {
      box.replaceChildren(el("p", { class: "em-empty", text: q ? "Nobody matches." : filter === "attention" ? "Nobody needs attention." : filter === "archived" ? "Nobody is archived." : filter === "past" ? "Nobody here." : "Nobody matches." }));
      $("emCount").textContent = "";
      return;
    }
    box.replaceChildren(...list.map((p) => {
      const tags = p.f && !p.f.archived ? tagsFor(p.f.flags) : [];
      const row = el("button", { type: "button", class: "em-row" + (p.id === curId ? " is-open" : "") + (p.f && p.f.archived ? " is-archived" : ""), "data-id": p.id, on: { click: () => openPerson(p.id, true) } },
        el("span", { class: "em-rowname", text: p.name }),
        el("span", { class: "em-rowrole", text: subFor(p) }));
      if (tags.length) row.append(el("span", { class: "em-tags" }, ...tags));
      if (p.id === curId) row.setAttribute("aria-current", "true");
      return row;
    }));
    $("emCount").textContent = list.length + (list.length === 1 ? " person" : " people");
  }

  $("emFilters").addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-filter]");
    if (!b) return;
    filter = b.dataset.filter;
    renderList();
  });
  $("emQ").addEventListener("input", renderList);

  // ---------------------------------------------------------------- opening a person
  function urlFor(id, t) {
    return "/employees.html" + (id ? "?id=" + encodeURIComponent(id) : "") + (id && t ? "#" + t : "");
  }
  function showLayout() {
    const r = $("emRoot");
    r.classList.toggle("em-hasfile", !!curId);
    r.classList.toggle("em-nofile", !curId);
  }

  async function openPerson(id, push) {
    curId = id ? String(id) : null;
    file = null;
    setStatus("");
    showLayout();
    renderList();
    if (!curId) {
      document.title = "People - Crosscuts";
      $("emFile").replaceChildren(el("p", { class: "em-pick", text: "Choose a person from the list." }));
      if (push) history.pushState(null, "", urlFor(null)); else history.replaceState(null, "", urlFor(null));
      return;
    }
    sset(LAST_KEY, curId);
    const url = urlFor(curId, shownTab());
    if (push) history.pushState(null, "", url); else history.replaceState(null, "", url);
    $("emFile").replaceChildren(el("p", { class: "em-pick", text: "Loading..." }));
    await loadFile();
    if (phone.matches) window.scrollTo(0, 0);
  }

  async function loadFile() {
    const mine = ++fileSeq;
    const id = curId;
    if (/^u\d+$/.test(id)) { // a login, or a person found by their login
      const p = people.find((x) => x.u && "u" + x.u.id === id);
      if (p && p.f) { curId = p.id; remember(); return loadFile(); }
      if (p) { file = null; renderFile(); renderList(); return; }
    }
    if (!canFiles || /^u/.test(id)) {
      $("emFile").replaceChildren(backButton(), el("p", { class: "em-pick", text: "There is nobody to show here. Choose a person from the list." }));
      return;
    }
    let f;
    try { f = await api("GET", "/api/employees/" + encodeURIComponent(id)); } catch (e) {
      if (mine !== fileSeq) return;
      $("emFile").replaceChildren(backButton(), el("p", { class: "em-pick", text: "Couldn't open this file: " + e.message }));
      return;
    }
    if (mine !== fileSeq) return;
    file = f;
    renderFile();
  }
  function remember() {
    sset(LAST_KEY, curId);
    history.replaceState(null, "", urlFor(curId, shownTab()));
    renderList();
  }

  // After a write, a board worker's first write makes their pay row: the list then carries a numeric id for
  // their worker id, and the file moves to it.
  async function afterWrite() {
    await loadList();
    if (/^w\d+$/.test(curId || "")) {
      const wid = Number(curId.slice(1));
      const row = files.find((r) => Number(r.workerId) === wid && !/^w/.test(String(r.id)));
      if (row) { curId = String(row.id); remember(); }
    }
    await loadFile();
    renderList();
  }

  // After a change to a login. A link to a board worker can join it to a file, or take it off one, so the
  // open person follows the login when it is all they are, and stays on the file otherwise.
  function usersChanged(id) {
    join();
    const p = entry();
    if (id) curId = id;
    else if (!p) { // "u3" that now belongs to a file
      const u = people.find((x) => x.u && "u" + x.u.id === curId);
      if (u) curId = u.id;
    }
    renderList();
  }
  async function applyUser(u) {
    tab = shownTab(); // stay on Login and access when the login joins a file
    const i = users.findIndex((x) => x.id === u.id);
    if (i >= 0) users[i] = u; else users.push(u);
    const was = curId;
    const shown = entry();
    const unlinked = shown && shown.f && shown.u && shown.u.id === u.id && u.workerId !== shown.u.workerId;
    usersChanged(unlinked ? "u" + u.id : null);
    if (curId !== was || unlinked) { await loadFile(); remember(); } else renderFile();
  }
  async function reloadLogins(id) {
    tab = shownTab();
    users = arr(await api("GET", "/api/users"), "users");
    usersChanged(id || null);
    await loadFile();
    remember();
  }

  function backButton() {
    return btn("Everyone", "hs-btn-quiet em-back", () => openPerson(null, true));
  }

  // ---------------------------------------------------------------- the file frame
  function person() { return (file && file.person) || {}; }
  function det() { return (file && file.details) || {}; }
  function qualCount() {
    return arr(file && file.quals, "quals").filter((q) => q.state === "out" || q.state === "soon").length;
  }
  function login() {
    const p = entry();
    if (p) return p.u;
    const w = person().workerId;
    return (canLogins && w != null && users.find((u) => u.workerId === w)) || null;
  }
  // The tabs this viewer has for this person, and the one showing: the one last picked when it is there.
  function tabsHere() {
    const p = entry();
    const hasFile = !!file || (!!p && !!p.f) || /^w?\d+$/.test(curId || "");
    const u = p && p.u;
    const onBoard = hasFile || !!(u && u.workerId != null);
    return TABS.filter(([k]) => (FILE_TABS.includes(k) ? hasFile && canFiles : k === "login" ? canLogins : onBoard && (can("board.view") || can("leave.edit")))).map((t) => t[0]);
  }
  function shownTab() {
    const here = tabsHere();
    return here.includes(tab) ? tab : here[0];
  }
  function statusLabel(s) { const m = STATUS.find((x) => x[0] === s); return m ? m[1] : ""; }

  function swatch(hue) {
    const s = el("span", { class: "em-swatch", "aria-hidden": "true" });
    s.style.background = hueChip(hue).fg;
    return s;
  }
  function workerRow(id) { return id == null ? null : workers.find((w) => w.id === id) || null; }
  function patternText(w) {
    if (!w) return "";
    const DAYS = { mon: "Mondays", tue: "Tuesdays", wed: "Wednesdays", thu: "Thursdays", fri: "Fridays" };
    const off = (w.regularDaysOff || []).map((d) => DAYS[d]).filter(Boolean);
    const parts = [];
    if (w.daysPerWeek != null && w.daysPerWeek < 5) parts.push(w.daysPerWeek + (w.daysPerWeek === 1 ? " day a week" : " days a week"));
    if (off.length) parts.push("off " + off.join(" and "));
    return parts.length ? parts.join(", ") : "full time";
  }
  const chip = (label, strong, after, sw) => el("span", { class: "em-chip" }, sw || null, document.createTextNode(label + ": "), el("b", { text: strong }), after ? document.createTextNode(after) : null);

  function chips(u) {
    const out = [];
    const wid = file ? person().workerId : u ? u.workerId : null;
    const w = workerRow(wid);
    if (file || wid != null) {
      if (wid == null) out.push(chip("Board", "no"));
      else if (w) out.push(chip("Board", w.archived ? "no longer" : w.name, w.archived ? "" : ", " + patternText(w), swatch(w.hue)));
      else if (file) out.push(chip("Board", str(person().baseName)));
    }
    if (canLogins) out.push(u ? chip("Login", u.username, u.disabled ? ", disabled" : ", active") : chip("Login", "none"));
    if (file) {
      const pay = [str(g(det(), "payPeriod")).toLowerCase(), str(g(det(), "payMethod"))].filter(Boolean).join(", ");
      out.push(chip("Pay", pay || "not set"));
      if (alarms) {
        const slots = alarms.get(Number(person().id)) || [];
        const c = chip("Alarm code", slots.length ? "slot " + slots.join(", ") : "none");
        c.append(" ", el("span", { class: "hs-badge hs-badge-na", text: "Owner only" }));
        out.push(c);
      }
    }
    return out.length ? el("div", { class: "em-chips" }, ...out) : null;
  }

  function moreMenu(p) {
    const items = [];
    const item = (node) => { node.addEventListener("click", () => { menu.open = false; }); items.push(node); };
    const menu = el("details", { class: "em-more" }, el("summary", { class: "hs-btn hs-btn-quiet hs-btn-sm", text: "More" }));
    if (canEdit && !p.mergedInto && !p.archived) {
      item(btn("Merge into another file", "hs-btn-sm", () => openMerge(currentRef(), null)));
      item(btn("Archive", "hs-btn-sm", () => archivePerson()));
    }
    item(el("a", { class: "hs-btn hs-btn-sm", href: "/employeeprint.html?id=" + encodeURIComponent(curId), target: "_blank", rel: "noopener", text: "Print as details form" }));
    item(el("a", { class: "hs-btn hs-btn-sm", href: "/employeeprint.html?blank=1", target: "_blank", rel: "noopener", text: "Blank form for a new starter" }));
    menu.append(el("div", { class: "em-morelist" }, ...items,
      el("p", { class: "em-blank", text: "Printing shows the full numbers and is logged. The signed paper form is kept under Documents." })));
    return menu;
  }
  document.addEventListener("click", (ev) => {
    for (const m of document.querySelectorAll(".em-more[open]")) if (!m.contains(ev.target)) m.open = false;
  });
  document.addEventListener("keydown", (ev) => {
    if (ev.key !== "Escape") return;
    for (const m of document.querySelectorAll(".em-more[open]")) { m.open = false; m.querySelector("summary").focus(); }
  });

  // The person: their file, their login, or both.
  function renderFile() {
    const u = login();
    if (!file && !u) return;
    const p = person();
    const d = det();
    const name = file ? str(p.name || (g(p, "firstName") + " " + g(p, "surname")).trim()) : u.displayName;
    const started = g(d, "commenced");
    const st = g(d, "status");
    const stText = st === "other" ? str(g(d, "statusOther")) || "Other" : statusLabel(st);
    const sub = [str(g(d, "role")), stText, started ? "started " + fmt(started) : ""].filter(Boolean).join(" | ");
    const quals = arr(file && file.quals, "quals");
    const tags = file ? tagsFor({ expired: quals.some((q) => q.state === "out"), dueSoon: quals.some((q) => q.state === "soon") }) : [];
    if (g(d, "finished")) tags.push(el("span", { class: "hs-badge hs-badge-na", text: "Finished " + fmt(g(d, "finished")) }));
    if (p.mergedInto) tags.push(el("span", { class: "hs-badge hs-badge-na", text: "Merged into " + str(p.mergedInto.name) }));
    else if (p.archived) tags.push(el("span", { class: "hs-badge hs-badge-na", text: "Archived" }));
    const title = el("h2", { text: name });
    if (u && u.isOwner && logins) title.append(" ", logins.ownerMark());
    const top = el("div", { class: "em-ftop" },
      el("div", {}, title, el("p", { text: file ? sub || "No role set" : canFiles ? "Login only" : "Login" })),
      file ? moreMenu(p) : null);
    const head = el("div", { class: "em-fhead" }, top);
    if (tags.length) head.append(el("div", { class: "em-tags" }, ...tags));
    if (p.mergedInto) {
      head.append(el("p", { class: "em-merged" }, document.createTextNode("This file was merged into "),
        el("a", { href: urlFor(String(p.mergedInto.id)), text: str(p.mergedInto.name), on: { click: (ev) => { ev.preventDefault(); openPerson(String(p.mergedInto.id), true); } } }),
        document.createTextNode(". Merges can't be undone.")));
    } else if (canEdit && p.archived) head.append(el("div", { class: "em-factions" }, btn("Restore", "hs-btn-sm", () => restorePerson())));
    const cs = chips(u);
    if (cs) head.append(cs);
    const n = file ? qualCount() : 0;
    const missing = file && paperworkMissing() ? countDetails().missing : 0;
    const now = shownTab();
    const here = tabsHere();
    const tabs = el("div", { class: "em-tabs", role: "tablist" }, ...TABS.filter(([k]) => here.includes(k)).map(([k, label]) => {
      const t = el("button", { type: "button", class: "em-tab", role: "tab", "data-tab": k, "aria-selected": k === now ? "true" : "false", on: { click: () => switchTab(k) } }, document.createTextNode(label));
      if (k === "quals" && n) t.append(el("span", { class: "em-n", text: " (" + n + ")" }));
      if (k === "details" && missing) t.append(" ", el("span", { class: "hs-badge hs-badge-check", text: missing + " missing" }));
      return t;
    }));
    const old = $("emFile").querySelector(".em-tabs");
    const left = old ? old.scrollLeft : 0;
    $("emFile").replaceChildren(backButton(), head, tabs, el("div", { class: "em-body", id: "emBody" }));
    tabs.scrollLeft = left;
    const on = tabs.querySelector('[aria-selected="true"]'); // a phone scrolls the tabs: keep the open one in sight
    if (on && (on.offsetLeft - tabs.offsetLeft < tabs.scrollLeft || on.offsetLeft - tabs.offsetLeft + on.offsetWidth > tabs.scrollLeft + tabs.clientWidth)) tabs.scrollLeft = on.offsetLeft - tabs.offsetLeft - 14;
    document.title = (name || "People") + " - Crosscuts";
    renderTab();
  }

  function switchTab(k) {
    tab = k;
    setStatus("");
    history.replaceState(null, "", urlFor(curId, tab));
    renderFile();
  }

  function renderTab() {
    const body = $("emBody");
    if (!body) return;
    const t = shownTab();
    if (t === "details") body.replaceChildren(...detailsNodes());
    else if (t === "quals") renderQuals(body);
    else if (t === "log") renderLog(body);
    else if (t === "docs") renderDocs(body);
    else if (t === "login") logins.render(body, login(), file ? person() : null, g(det(), "email"));
    else if (t === "board") renderBoard(body);
    else if (t === "clock") renderClock(body);
  }

  // ---------------------------------------------------------------- Clock (0.2.62, docs/plans/clock-plan.md): the
  // person's workshop clock PIN. accounts.view reads it; invoices.edit (whoever edits pay runs) sets, resets and
  // unlocks it, checked by the server. A new PIN is shown here once and never again.
  function renderClock(body, shownPin) {
    const mine = fileSeq;
    const id = curId;
    body.replaceChildren(line("Clock PIN", "Loading..."));
    api("GET", "/api/clock/pins/" + encodeURIComponent(id)).then((c) => {
      if (mine !== fileSeq || !body.isConnected) return;
      const may = can("invoices.edit");
      const nodes = [];
      if (shownPin) {
        nodes.push(el("div", { class: "em-attn", role: "status" },
          el("div", {}, el("h3", { text: "New PIN: " + shownPin }),
            el("p", { text: "Give it to " + (c.tabletName || "them") + " now. It is stored hashed and can't be shown again." }))));
      }
      const set = async (again) => {
        if (again && !confirm("Reset " + (c.tabletName || "this person") + "'s clock PIN? Their old PIN stops working straight away.")) return;
        try {
          const out = await api("POST", "/api/clock/pins/" + encodeURIComponent(id), {});
          renderClock(body, out.pin);
        } catch (e) { setStatus(e.message, true); }
      };
      nodes.push(line("PIN", c.set ? "Set " + fmt(new Date(c.setAt).toLocaleDateString("en-CA", { timeZone: "Australia/Sydney" })) : "Not set",
        may ? btn(c.set ? "Reset PIN" : "Set PIN", "hs-btn-sm", () => set(c.set)) : null));
      nodes.push(line("Shows on the tablets", c.onTablets ? "Yes, as " + c.tabletName + " (on the pay run)" : "No: they aren't on the pay run"));
      const lockText = c.locked
        ? "Yes, until " + new Date(c.lockedUntil).toLocaleTimeString("en-AU", { timeZone: "Australia/Sydney", hour: "numeric", minute: "2-digit" })
        : c.wrongTries ? "No (" + c.wrongTries + " wrong " + (c.wrongTries === 1 ? "try" : "tries") + " so far)" : "No";
      nodes.push(line("Locked after wrong tries", lockText,
        may && (c.locked || c.wrongTries) ? btn("Unlock", "hs-btn-sm", async () => {
          try { await api("POST", "/api/clock/pins/" + encodeURIComponent(id) + "/unlock", {}); renderClock(body); } catch (e) { setStatus(e.message, true); }
        }) : null));
      nodes.push(el("p", { class: "em-blank", text: "Set or Reset makes a new 4-digit PIN and shows it once, to give to the person. Five wrong tries lock their name on the tablets for 5 minutes." + (may ? "" : " Setting PINs needs the pay run edit permission.") }));
      body.replaceChildren(...nodes);
    }, (e) => { if (body.isConnected) body.replaceChildren(line("Clock PIN", "Couldn't load it: " + e.message)); });
  }

  // ---------------------------------------------------------------- Board and leave: read only, each row from a
  // list this viewer may already read (the workers with board.view, leave with leave.edit)
  function line(label, text, ...acts) {
    return el("div", { class: "em-line" }, el("b", { text: label }), typeof text === "string" ? el("span", { text }) : text, ...acts);
  }
  const go = (text, href) => el("a", { class: "hs-btn hs-btn-sm hs-btn-quiet", href, text });

  function renderBoard(body) {
    const u = login();
    const wid = file ? person().workerId : u ? u.workerId : null;
    if (wid == null) {
      body.replaceChildren(line("On the board", "No", can("workers.edit") ? go("Open Workers", "/workers.html") : null));
      return;
    }
    const w = workerRow(wid);
    const nodes = [line("On the board",
      w ? (w.archived ? "No longer. They were " + w.name : "Yes, as " + w.name + (u ? ". Their login is linked to that worker" : "")) : "Yes, as " + str(person().baseName),
      can("workers.edit") ? go("Open Workers", "/workers.html") : null,
      u && canLogins ? btn("Change link", "hs-btn-sm hs-btn-quiet", () => switchTab("login")) : null)];
    if (w) {
      const pat = patternText(w);
      nodes.push(line("Working pattern", pat.charAt(0).toUpperCase() + pat.slice(1), can("leave.edit") ? go("Edit pattern", "/availability.html") : null));
    }
    const box = el("div", {});
    if (can("leave.edit")) nodes.push(box);
    body.replaceChildren(...nodes);
    if (!can("leave.edit")) return;
    const mine = fileSeq;
    const add = go("Add leave", "/availability.html");
    box.replaceChildren(line("Leave", "Loading...", add));
    const from = today();
    const to = new Date(Date.parse(from) + 365 * 864e5).toISOString().slice(0, 10);
    api("GET", "/api/availability?" + new URLSearchParams({ workerId: String(wid), from, to })).then((d) => {
      if (mine !== fileSeq || !box.isConnected) return;
      const rows = arr(d, "leave").filter((l) => l.worker && Number(l.worker.id) === Number(wid));
      const KIND = { leave: "Leave", sick: "Sick", other: "Other" };
      box.replaceChildren(line("Leave", rows.length ? el("ul", { class: "em-leave" }, ...rows.map((l) =>
        el("li", { text: (KIND[l.kind] || str(l.kind)) + ", " + (l.from === l.to ? fmt(l.from) : fmt(l.from) + " to " + fmt(l.to)) + (l.note ? ": " + l.note : "") }))) : "None coming up", add));
    }, (e) => { if (box.isConnected) box.replaceChildren(line("Leave", "Couldn't load it: " + e.message, add)); });
  }

  // ---------------------------------------------------------------- dialogs
  // fields: {key, label, type: text|textarea|date|number|select|check|secret|file, ...}. Returns nothing; onSubmit(values)
  // gets {key: value}; a secret that was left empty is left out (keep), a Cleared one is "".
  function openDialog(opts) {
    const dlg = el("dialog", { class: "cc-dialog em-dialog", "aria-label": opts.title });
    const form = el("form", { class: "cc-dialog-form", method: "dialog", novalidate: true });
    const getters = {};
    const errBox = el("p", { class: "cc-dialog-error", role: "alert" });
    form.append(el("h2", { class: "cc-dialog-title", text: opts.title }));
    if (opts.note) form.append(el("p", { class: "cc-dialog-note", text: opts.note }));
    for (const f of opts.fields) {
      if (f.type === "heading") {
        f.wrap = el("h3", { class: "em-h3", text: f.label });
        form.append(f.wrap);
        continue;
      }
      const wrap = el(f.type === "checks" ? "div" : "label", { class: "em-field" });
      f.wrap = wrap;
      let input;
      if (f.type === "checks") {
        const ticks = f.options.map(([v, l]) => {
          const cb = el("input", { type: "checkbox", value: v });
          cb.checked = (f.value || []).includes(v);
          return [cb, el("label", {}, cb, document.createTextNode(l))];
        });
        wrap.append(el("span", { class: "hs-label", text: f.label }), el("div", { class: "em-roles", role: "group", "aria-label": f.label }, ...ticks.map((t) => t[1])));
        if (f.hint) wrap.append(el("p", { class: "em-fhint", text: f.hint }));
        getters[f.key] = () => ticks.filter(([cb]) => cb.checked).map(([cb]) => cb.value);
        form.append(wrap);
        continue;
      }
      if (f.type === "check") {
        wrap.className = "em-checkrow";
        input = el("input", { type: "checkbox" });
        input.checked = !!f.value;
        wrap.append(input, document.createTextNode(f.label));
        getters[f.key] = () => input.checked;
        if (f.onChange) input.addEventListener("change", () => f.onChange(input.checked));
        form.append(wrap);
        continue;
      }
      wrap.append(el("span", { class: "hs-label", text: f.label }));
      if (f.type === "textarea") {
        input = el("textarea", { class: "hs-input", rows: f.rows || 3, maxlength: f.max || 2000 });
        input.value = str(f.value);
        getters[f.key] = () => input.value;
      } else if (f.type === "select") {
        input = el("select", { class: "hs-input" }, ...f.options.map(([v, l]) => el("option", { value: v, text: l })));
        for (const [label, opts2] of f.groups || []) input.append(el("optgroup", { label }, ...opts2.map(([v, l, off]) => el("option", { value: v, text: l, disabled: !!off }))));
        input.value = str(f.value);
        if (f.onChange) input.addEventListener("change", () => f.onChange(input.value));
        getters[f.key] = () => input.value;
      } else if (f.type === "secret") {
        let cleared = false;
        input = el("input", { class: "hs-input", type: "text", maxlength: 200, autocomplete: "off", placeholder: f.set ? DOT + f.last3 + " (leave empty to keep)" : "Not given" });
        input.dataset.key = f.key;
        const clear = btn("Clear", "hs-btn-sm hs-btn-stop", () => {
          cleared = !cleared;
          input.value = "";
          input.disabled = cleared;
          clear.textContent = cleared ? "Undo clear" : "Clear";
          input.placeholder = cleared ? "Will be removed on Save" : DOT + f.last3 + " (leave empty to keep)";
        });
        getters[f.key] = () => (cleared ? "" : input.value.trim() === "" ? undefined : input.value.trim());
        wrap.append(el("div", { class: "em-secret" }, input, f.set ? clear : null));
        if (f.hint) wrap.append(el("p", { class: "em-fhint", text: f.hint }));
        form.append(wrap);
        continue;
      } else if (f.type === "file") {
        input = el("input", { class: "hs-input", type: "file", accept: "application/pdf,image/*" });
        getters[f.key] = () => (input.files && input.files[0]) || null;
      } else {
        input = el("input", { class: "hs-input", type: f.type || "text", maxlength: f.max || 200 });
        if (f.type === "number") { input.step = f.step || "any"; input.min = "0"; }
        if (f.maxDate) input.max = f.maxDate;
        if (f.list) input.setAttribute("list", f.list);
        if (f.plain) { input.autocomplete = "off"; input.autocapitalize = "none"; input.spellcheck = false; }
        if (f.autocomplete) input.autocomplete = f.autocomplete;
        input.value = str(f.value);
        getters[f.key] = () => input.value;
      }
      if (f.required) input.required = true;
      if (f.key) input.dataset.key = f.key;
      f.input = input;
      wrap.append(input);
      if (f.hint) wrap.append(el("p", { class: "em-fhint", text: f.hint }));
      form.append(wrap);
    }
    if (opts.datalist) form.append(opts.datalist);
    form.append(errBox);
    const save = el("button", { type: "submit", class: "hs-btn " + (opts.submitClass || "hs-btn-primary"), text: opts.submit || "Save" });
    const actions = el("div", { class: "cc-dialog-actions" }, btn("Cancel", "hs-btn-quiet", () => dlg.close()));
    const extraBtn = opts.extra ? opts.extra(dlg, errBox) : null;
    if (extraBtn) actions.append(extraBtn);
    actions.append(save);
    form.append(actions);
    dlg.append(form);
    form.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const values = {};
      for (const [k, fn] of Object.entries(getters)) { const v = fn(); if (v !== undefined) values[k] = v; }
      for (const f of opts.fields) {
        if (f.required && f.type !== "check" && f.type !== "secret" && !str(values[f.key]).trim()) { errBox.textContent = f.label + " is needed."; return; }
      }
      save.disabled = true;
      errBox.textContent = "";
      try {
        await opts.onSubmit(values);
        dlg.close();
      } catch (e) {
        errBox.textContent = e.status === 409 && opts.conflict !== false ? "Someone else changed this. Close this box and reload the page, then try again." : e.message;
      } finally {
        save.disabled = false;
      }
    });
    dlg.addEventListener("close", () => { dlg.remove(); if (opts.onClose) opts.onClose(); });
    document.body.append(dlg);
    dlg.showModal();
    const first = dlg.querySelector("input:not([type=checkbox]):not(:disabled), textarea, select");
    if (first) first.focus();
    return dlg;
  }

  // ---------------------------------------------------------------- File
  // A value to show, or null when nothing is given (the card then names it in its "Not given" line).
  function textVal(v) { const s = str(v).trim(); return s ? document.createTextNode(s) : null; }
  function dateVal(v) { const s = fmt(v); return s ? document.createTextNode(s) : null; }

  // A sensitive value: "•••• 781" with Show / Hide. Show asks the server (audited); Hide masks it again.
  function secretVal(m, field) {
    if (!m || !m.set) return null;
    const span = el("span", { class: "em-mask", text: DOT + str(m.last3) });
    const b = el("button", { type: "button", class: "hs-btn hs-btn-sm hs-btn-quiet", text: "Show" });
    let shown = false;
    b.addEventListener("click", async () => {
      if (shown) {
        span.textContent = DOT + str(m.last3);
        b.textContent = "Show";
        shown = false;
        return;
      }
      b.disabled = true;
      try {
        const r = await api("POST", "/api/employees/" + encodeURIComponent(curId) + "/reveal", { field });
        span.textContent = str(r && r.value);
        b.textContent = "Hide";
        shown = true;
      } catch (e) {
        setStatus(e.status === 404 ? "Nothing is stored there." : "Couldn't show it: " + e.message, true);
      } finally { b.disabled = false; }
    });
    const wrap = document.createDocumentFragment();
    wrap.append(span, document.createTextNode(" "), b);
    return wrap;
  }

  function kv(rows) {
    const dl = el("dl", { class: "em-kv" });
    for (const [label, node] of rows) dl.append(el("dt", { text: label }), el("dd", {}, node));
    return dl;
  }
  function box(title, body, onEdit, sub, wide) {
    const h = el("h3", {}, el("span", { text: title }));
    if (sub) h.append(el("span", { class: "em-sub", text: sub }));
    if (canEdit && onEdit) h.append(btn("Edit", "hs-btn-sm", onEdit, "Edit " + title));
    return el("section", { class: "em-box" + (wide ? " em-wide" : "") }, h, ...(Array.isArray(body) ? body : [body]));
  }
  // Empty dates and hours are sent as null (cleared), not as "".
  function nullEmpty(values) {
    const out = { ...values };
    for (const k of ["dob", "commenced", "finished", "ordinaryHours"]) if (k in out && out[k] === "") out[k] = null;
    return out;
  }
  function save(section, values) {
    return api("PUT", "/api/employees/" + encodeURIComponent(curId) + "/details", { section, values: nullEmpty(values), updatedAt: file.updatedAt }).then(() => afterWrite());
  }
  function editSection(title, section, fields, note) {
    openDialog({ title: "Edit " + title.toLowerCase(), note, fields, onSubmit: (v) => save(section, v) });
  }
  // One card, {title, section?, edit, sub?, rows: [[label, node or null, its name in "Not given", optional]]}.
  // What is given shows; what is not is one line at the foot, with Add. An optional row is never asked for.
  function card(c) {
    const given = c.rows.filter((r) => r[1]);
    const gaps = c.rows.filter((r) => !r[1] && r[2] && !r[3]).map((r) => r[2]);
    if (!given.length) return null;
    const body = [kv(given)];
    if (gaps.length) {
      const p = el("p", { class: "em-gaps" }, document.createTextNode("Not given: " + gaps.join(", ") + ". "));
      if (canEdit) p.append(el("button", { type: "button", class: "em-link", text: "Add", "aria-label": "Add to " + c.title, on: { click: c.edit } }));
      body.push(p);
    }
    return box(c.title, body, c.edit, c.sub);
  }
  // A card with nothing in it is one line.
  function emptyLine(title, text, edit) {
    return line(title, text, canEdit && edit ? btn("Add", "hs-btn-sm hs-btn-quiet", edit, "Add " + title) : null);
  }
  // How much of the details form is filled in: every detail the cards ask for, health notes left out.
  function countDetails() {
    const asked = fileCards().flatMap((c) => c.rows.filter((r) => !r[3]));
    return { asked: asked.length, missing: asked.filter((r) => !r[1]).length };
  }
  function mainBank() { return arr(file && file.bank, "bank").find((b) => b && !b.slot) || null; }
  // The list's own rule (lib/employees.js): no tax file number, or no main bank account number.
  function noTfn() { const t = g(det(), "tfn"); return !(t && t.set); }
  function noBank() { const a = g(mainBank() || {}, "accountNumber"); return !(a && a.set); }
  function paperworkMissing() { return !person().archived && (noTfn() || noBank()); }
  function sv(k) { return str(g(det(), k)); }
  function secretField(key, label, m) {
    return { key, label, type: "secret", set: !!(m && m.set), last3: m ? str(m.last3) : "" };
  }

  // The form's fields for each section: what Edit opens, and what the one-button fill-in asks for.
  function formFields(section) {
    const p = person();
    const d = det();
    if (section === "employee") return [
      { key: "firstName", label: "First name", value: str(g(p, "firstName") || g(d, "firstName")), required: true, hint: "The name and surname are the pay run's, so they change there too." },
      { key: "surname", label: "Surname", value: str(g(p, "surname") || g(d, "surname")) },
      { key: "role", label: "Role", value: sv("role") },
      { key: "address", label: "Address", type: "textarea", rows: 2, value: sv("address") },
      { key: "dob", label: "Date of birth", type: "date", value: sv("dob") },
      { key: "commenced", label: "Date of commencement", type: "date", value: sv("commenced") },
      { key: "mobile", label: "Mobile", value: sv("mobile") },
      { key: "phone", label: "Phone", value: sv("phone") },
      { key: "email", label: "Email", type: "email", value: sv("email") },
      { key: "finished", label: "Finish date", type: "date", value: sv("finished"), hint: "Setting one moves this person to Past. It doesn't change the pay run's On pay run switch." },
      secretField("tfn", "Tax file no.", g(d, "tfn")),
    ];
    if (section === "employment") return [
      { key: "status", label: "Employment status", type: "select", options: [["", "Not set"], ...STATUS], value: sv("status") },
      { key: "statusOther", label: "Other (specify)", value: sv("statusOther") },
      { key: "ordinaryHours", label: "Ordinary hours of work (a week)", type: "number", step: "0.1", value: sv("ordinaryHours") },
      { key: "payMethod", label: "Payment method", value: sv("payMethod") || "EFT" },
      { key: "payPeriod", label: "Payment period", value: sv("payPeriod") || "Fortnightly" },
    ];
    if (section === "super") return [
      { key: "superFund", label: "Superannuation fund", value: sv("superFund") },
      secretField("superMember", "Membership number", g(d, "superMember")),
      { key: "superUsi", label: "USI number", value: sv("superUsi") },
      { key: "superAbn", label: "Super fund ABN", value: sv("superAbn") },
    ];
    const pre = section === "kin" ? "kin" : "emg";
    return [
      { key: pre + "Name", label: "Name", value: sv(pre + "Name") },
      { key: pre + "Relationship", label: "Relationship", value: sv(pre + "Relationship") },
      { key: pre + "Mobile", label: "Mobile", value: sv(pre + "Mobile") },
      { key: pre + "Phone", label: "Phone", value: sv(pre + "Phone") },
      { key: pre + "Address", label: "Address", type: "textarea", rows: 2, value: sv(pre + "Address") },
    ];
  }

  // The form's cards, in its order, as rows for card().
  function fileCards() {
    const p = person();
    const d = det();
    const name = str(p.name);
    const noSurname = !str(g(p, "surname") || g(d, "surname"));
    const began = g(d, "commenced");
    const status = str(g(d, "status"));
    const hours = g(d, "ordinaryHours");
    const t = (k) => textVal(g(d, k));
    const make = (title, section, rows) => ({ title, rows, edit: () => editSection(title, section, formFields(section)) });
    const contact = (title, section, pre) => make(title, section, [
      ["Name", t(pre + "Name"), "name"], ["Relationship", t(pre + "Relationship"), "relationship"],
      ["Mobile", t(pre + "Mobile"), "mobile"], ["Phone", t(pre + "Phone"), "phone"], ["Address", t(pre + "Address"), "address"]]);
    const b = mainBank() || {};
    return [
      make("Employee", "employee", [
        ["Name", name ? el("span", {}, document.createTextNode(name), noSurname ? el("span", { class: "em-blank", text: " (pay surname not set)" }) : null) : null, "name"],
        ["Role", t("role"), "role"],
        ["Address", t("address"), "address"],
        ["Date of birth", dateVal(g(d, "dob")), "date of birth"],
        ["Date of commencement", began ? document.createTextNode(fmt(began) + (years(began) ? " (" + years(began) + ")" : "")) : null, "start date"],
        ["Mobile", t("mobile"), "mobile"],
        ["Phone", t("phone"), "phone"],
        ["Email", t("email"), "email"],
        ["Finish date", dateVal(g(d, "finished")), "", true],
        ["Tax file no.", secretVal(g(d, "tfn"), "tfn"), "tax file number"],
      ]),
      make("Employment", "employment", [
        ["Employment status", status ? el("span", {}, ...STATUS.map(([v, l]) => el("span", { class: "em-opt" + (v === status ? " is-on" : ""), text: l }))) : null, "employment status"],
        ["Other (specify)", t("statusOther"), "what the other status is", status !== "other"],
        ["Ordinary hours of work", hours != null && hours !== "" ? document.createTextNode(hours + " hours a week") : null, "ordinary hours of work"],
        ["Payment method", t("payMethod"), "payment method"],
        ["Payment period", t("payPeriod"), "payment period"],
        ["Board worker", document.createTextNode(p.workerId != null || p.onBoard ? "Yes" : "No (pay only)"), "", true],
      ]),
      contact("Next of kin details", "kin", "kin"),
      contact("Emergency contact", "emergency", "emg"),
      make("Superannuation details", "super", [
        ["Superannuation fund", t("superFund"), "fund"],
        ["Membership number", secretVal(g(d, "superMember"), "super_member"), "membership number"],
        ["USI number", t("superUsi"), "USI number"],
        ["Super fund ABN", t("superAbn"), "fund ABN"],
      ]),
      { title: "Bank details", sub: "Main account", rows: bankRows(0, b), edit: () => editBank(0, mainBank()) },
    ];
  }

  const NOTES = [
    ["Health", "health", "Any health or medical condition(s) we should be aware of as your employer, including treatment required."],
    ["WorkCover", "workcover", "Any current or previous WorkCover claims (workplace, injury and date of injury)."],
    ["Comments or other information", "comments", ""],
  ];

  function detailsNodes() {
    const out = [];
    const lines = [];
    const grid = el("div", { class: "em-grid" });
    if (paperworkMissing()) {
      const n = countDetails();
      const what = [noTfn() ? "tax file number" : "", noBank() ? "main bank account" : ""].filter(Boolean).join(" and no ");
      out.push(el("div", { class: "em-attn" },
        el("div", {}, el("h3", { text: "Paperwork missing" }),
          el("p", { text: "No " + what + ". " + (n.asked - n.missing) + " of " + n.asked + " details are filled in; the rest are named below." })),
        canEdit ? btn("Fill in the details form", "hs-btn-sm hs-btn-primary", fillForm) : null));
    }
    for (const c of fileCards()) {
      const node = card(c);
      if (node) grid.append(node); else lines.push(emptyLine(c.title, "Not given", c.edit));
    }

    // Up to two other bank accounts, each its own card.
    const bySlot = {};
    arr(file.bank, "bank").filter(Boolean).forEach((b, i) => { bySlot[b.slot != null ? b.slot : i] = b; });
    for (const n of [1, 2]) {
      if (bySlot[n]) grid.append(card({ title: "Bank details", sub: "Other account", rows: bankRows(n, bySlot[n]), edit: () => editBank(n, bySlot[n]) })
        || box("Bank details", el("p", { class: "em-blank", text: "Nothing written" }), () => editBank(n, bySlot[n]), "Other account"));
    }
    out.push(grid, ...lines);
    const free = [1, 2].find((n) => !bySlot[n]);
    if (canEdit && free) {
      out.push(el("p", { class: "em-tools" }, btn("Add other account", "hs-btn-sm", () => editBank(free, null)),
        el("span", { class: "em-blank", text: "Up to two other accounts, each with an amount and description, as on the form." })));
    }

    const d = det();
    const has = (k) => !!str(g(d, k)).trim();
    const area = ([label, key]) => ({ key, label, type: "textarea", rows: 6, value: sv(key) });
    const told = NOTES.filter((n) => has(n[1]));
    const quiet = NOTES.filter((n) => !has(n[1]));
    if (told.length) {
      out.push(el("div", { class: "em-grid is-one" }, ...told.map((n) => box(n[0], [
        n[2] ? el("p", { class: "em-q", text: n[2] }) : null,
        el("p", { class: "em-ans", text: str(g(d, n[1])) }),
      ].filter(Boolean), () => editSection(n[0], n[1], [area(n)])))));
    }
    if (quiet.length) {
      const title = quiet.length === 3 ? "Health, WorkCover and comments" : quiet.map((n, i) => (i ? n[0].replace("Comments or other information", "comments") : n[0])).join(" and ");
      out.push(el("div", { class: "em-after" }, emptyLine(title, "Nothing written", () => {
        fillDialog("Add " + title, "", quiet.map((n) => ({ name: n[0], section: n[1], fields: [{ ...area(n), rows: 3, hint: n[2] }] })));
      })));
    }
    return out;
  }

  // Several sections in one box. Only what was typed is sent, one section at a time (the server's own saves), so
  // a refusal part way keeps what went before it and says which did.
  function fillDialog(title, note, groups) {
    let stamp = file.updatedAt;
    let id = curId;
    const saved = [];
    const left = groups.slice();
    openDialog({
      title, note,
      fields: groups.length > 1 && groups[0].fields.length > 1 ? groups.flatMap((x) => [{ type: "heading", label: x.name }, ...x.fields]) : groups.flatMap((x) => x.fields),
      onSubmit: async (v) => {
        while (left.length) {
          const x = left[0];
          const values = {};
          for (const f of x.fields) if (v[f.key] !== undefined && str(v[f.key]).trim() !== str(f.value).trim()) values[f.key] = v[f.key];
          if (Object.keys(values).length) {
            try {
              const f = x.section === "bank"
                ? await api("PUT", "/api/employees/" + encodeURIComponent(id) + "/bank/0", values)
                : await api("PUT", "/api/employees/" + encodeURIComponent(id) + "/details", { section: x.section, values: nullEmpty(values), updatedAt: stamp });
              stamp = f.updatedAt;
              id = String(f.person.id);
              saved.push(x.name);
            } catch (e) {
              if (!saved.length) throw e;
              throw new Error("Saved: " + saved.join(", ") + ". " + x.name + " wasn't: " + e.message);
            }
          }
          left.shift();
        }
        if (!saved.length) throw new Error("Nothing typed yet.");
      },
      onClose: () => { if (saved.length) afterWrite(); },
    });
  }
  // Everything the form asks for that isn't given yet, in one box.
  function fillForm() {
    const d = det();
    const b = mainBank() || {};
    const empty = (o, f) => { const x = g(o, f.key); return f.type === "secret" ? !(x && x.set) : !str(x).trim(); };
    const groups = [["Employee", "employee"], ["Employment", "employment"], ["Next of kin details", "kin"], ["Emergency contact", "emergency"], ["Superannuation details", "super"]]
      .map(([name, section]) => ({ name, section, fields: formFields(section).filter((f) => !["firstName", "finished", "statusOther"].includes(f.key) && empty(f.key === "surname" ? person() : d, f)) }));
    groups.push({ name: "Bank details (main account)", section: "bank", fields: bankFields(b).filter((f) => empty(b, f)) });
    fillDialog("Fill in the details form", "Only what isn't given yet. Leave anything you don't have; it can be added later.", groups.filter((x) => x.fields.length));
  }

  function bankRows(slot, b) {
    const rows = [
      ["Account name", textVal(g(b, "accountName")), "account name"],
      ["Bank name", textVal(g(b, "bankName")), "bank name"],
      ["Branch", textVal(g(b, "branch")), "branch"],
      ["BSB", secretVal(g(b, "bsb"), "bank." + slot + ".bsb"), "BSB"],
      ["Account number", secretVal(g(b, "accountNumber"), "bank." + slot + ".account_number"), "account number"],
    ];
    if (slot > 0) rows.push(["Amount", textVal(g(b, "amount")), "amount"], ["Description", textVal(g(b, "description")), "description"]);
    return rows;
  }
  function bankFields(b) {
    const v = (k) => str(g(b || {}, k));
    return [
      { key: "accountName", label: "Account name", value: v("accountName") },
      { key: "bankName", label: "Bank name", value: v("bankName") },
      { key: "branch", label: "Branch", value: v("branch") },
      secretField("bsb", "BSB", g(b || {}, "bsb")),
      secretField("accountNumber", "Account number", g(b || {}, "accountNumber")),
    ];
  }

  function editBank(slot, b) {
    const other = slot > 0;
    const v = (k) => str(g(b || {}, k));
    const fields = bankFields(b);
    if (other) fields.push({ key: "amount", label: "Amount", value: v("amount"), hint: 'As written, for example "$200" or "10%".' }, { key: "description", label: "Description", value: v("description") });
    openDialog({
      title: (b ? "Edit " : "Add ") + (other ? "other account" : "main account"),
      fields,
      conflict: false,
      onSubmit: (values) => api("PUT", "/api/employees/" + encodeURIComponent(curId) + "/bank/" + slot, values).then(() => afterWrite()),
      extra: other && b ? (dlg, errBox) => btn("Remove account", "hs-btn-stop", async () => {
        if (!confirm("Remove this other bank account?")) return;
        try {
          await api("DELETE", "/api/employees/" + encodeURIComponent(curId) + "/bank/" + slot);
          dlg.close();
          await afterWrite();
        } catch (e) { errBox.textContent = e.message; }
      }) : null,
    });
  }

  // ---------------------------------------------------------------- Qualifications
  async function loadTypes() {
    try { qualTypes = arr(await api("GET", "/api/employees/qual-types"), "types"); } catch (e) { qualTypes = []; }
  }

  function stateBadge(q) {
    if (q.held === false || q.state === "none") return el("span", { class: "hs-badge hs-badge-na", text: "Not held" });
    if (q.state === "out") return el("span", { class: "hs-badge hs-badge-stop", text: "Expired" });
    if (q.state === "soon") return el("span", { class: "hs-badge hs-badge-check", text: "Due in " + q.days + (q.days === 1 ? " day" : " days") });
    return el("span", { class: "hs-badge hs-badge-go", text: "Current" });
  }
  function hasFile(q) { return !!(q.hasFile || q.fileId || q.file); }

  async function renderQuals(body) {
    body.replaceChildren(el("p", { class: "em-loading", text: "Loading..." }));
    const mine = fileSeq;
    await loadTypes();
    if (mine !== fileSeq || shownTab() !== "quals" || !$("emBody")) return;
    const quals = arr(file.quals, "quals");
    const rows = quals.map((q) => {
      const held = q.held !== false;
      const tr = el("tr");
      tr.append(el("td", { class: "em-nm", "data-label": "Qualification" }, document.createTextNode(str(q.name)),
        held && q.note ? el("span", { class: "em-sm", text: q.note }) : null));
      tr.append(el("td", { "data-label": "Number or level" }, held && q.number ? document.createTextNode(q.number) : el("span", { class: "em-muted", text: "-" })));
      tr.append(el("td", { "data-label": "Expires" }, held ? (q.expiry ? document.createTextNode(fmt(q.expiry)) : q.noExpiry ? document.createTextNode("No expiry") : el("span", { class: "em-muted", text: "-" })) : null));
      tr.append(el("td", { "data-label": "State" }, stateBadge(q)));
      const acts = el("td", { class: "em-acts" });
      if (held && hasFile(q)) acts.append(el("a", { class: "hs-btn hs-btn-sm", href: q.file && q.file.url ? q.file.url : "/api/employees/" + encodeURIComponent(curId) + "/quals/" + q.id + "/file", target: "_blank", rel: "noopener", text: "File" }));
      if (canEdit) {
        if (held) {
          acts.append(btn("Edit", "hs-btn-sm", () => editQual(q), "Edit " + q.name));
          acts.append(btn("Remove", "hs-btn-sm hs-btn-stop", () => removeQual(q), "Remove " + q.name));
        } else acts.append(btn("Add", "hs-btn-sm", () => editQual(q), "Add " + q.name));
      }
      tr.append(acts);
      return tr;
    });
    const nodes = [];
    if (!rows.length) nodes.push(el("p", { class: "em-note", text: "No qualifications on the list yet." }));
    else nodes.push(el("table", { class: "em-tbl" },
      el("thead", {}, el("tr", {}, ...["Qualification", "Number or level", "Expires", "State", ""].map((h) => el("th", { text: h })))),
      el("tbody", {}, ...rows)));
    if (canEdit) {
      nodes.push(el("p", { class: "em-tools" }, btn("Add another qualification", "", () => editQual(null))));
      nodes.push(typesBox());
    }
    body.replaceChildren(...nodes);
  }

  function editQual(q) {
    // q: a held row (edit), a not-held settings row (add with its typeId), or null (an extra, by name).
    const held = q && q.held !== false;
    const extra = !q;
    const names = new Set();
    qualTypes.filter((t) => !t.retired).forEach((t) => names.add(t.name));
    arr(file.quals, "quals").forEach((r) => { if (r.name) names.add(r.name); });
    const dl = el("datalist", { id: "emQualNames" }, ...[...names].sort().map((n) => el("option", { value: n })));
    const noExp = !!(held && q.noExpiry);
    const fields = [];
    if (extra) fields.push({ key: "name", label: "Qualification name", required: true, list: "emQualNames" });
    fields.push(
      { key: "number", label: "Number or level", value: held ? str(q.number) : "" },
      { key: "issued", label: "Issued", type: "date", value: held ? str(q.issued) : "" },
      { key: "expiry", label: "Expires", type: "date", value: held ? str(q.expiry) : "" },
      { key: "noExpiry", label: "No expiry", type: "check", value: noExp, onChange: (on) => setExpiry(on) },
      { key: "note", label: "Note", type: "textarea", rows: 2, value: held ? str(q.note) : "" },
      { key: "file", label: held && hasFile(q) ? "Replace file (certificate or photo)" : "File (certificate or photo, optional)", type: "file" });
    const expField = fields.find((f) => f.key === "expiry");
    let dlg = null;
    function setExpiry(off) {
      if (!expField.input) return;
      expField.input.disabled = off;
      if (off) expField.input.value = "";
    }
    dlg = openDialog({
      title: (held ? "Edit " : "Add ") + (extra ? "qualification" : str(q.name)),
      fields,
      datalist: dl,
      conflict: false,
      onSubmit: async (v) => {
        const data = { number: v.number.trim(), issued: v.issued || null, expiry: v.noExpiry ? null : v.expiry || null, noExpiry: !!v.noExpiry, note: v.note.trim() };
        if (extra) data.name = v.name.trim();
        else if (!held) data.typeId = q.typeId;
        let body = data;
        if (v.file) {
          body = new FormData();
          for (const [k, val] of Object.entries(data)) if (val !== undefined) body.append(k, val === null ? "" : String(val));
          body.append("file", v.file, v.file.name);
        }
        const base = "/api/employees/" + encodeURIComponent(curId) + "/quals";
        const res = held ? await api("PUT", base + "/" + q.id, body) : await api("POST", base, body);
        void res;
        await afterWrite();
      },
    });
    setExpiry(noExp);
  }

  async function removeQual(q) {
    if (!confirm("Remove " + q.name + " for " + str(person().name) + "? It stays in the audit log.")) return;
    try {
      await api("DELETE", "/api/employees/" + encodeURIComponent(curId) + "/quals/" + q.id);
      await afterWrite();
    } catch (e) { setStatus(e.message, true); }
  }

  // The settings list: admins add, rename, reorder and retire names.
  function typesBox() {
    const wrap = el("div", {});
    wrap.append(el("h3", { class: "em-h3", text: "Qualifications list" }),
      el("p", { class: "em-note", text: "These names show for everyone, held or not. Retiring a name hides it from people who don't hold it." }));
    const ul = el("ul", { class: "em-types" });
    const types = qualTypes.slice().sort((a, b) => (a.sort || 0) - (b.sort || 0) || a.id - b.id);
    types.forEach((t, i) => {
      const li = el("li", { class: t.retired ? "is-retired" : "" }, el("span", { class: "em-tn", text: t.name }));
      if (t.retired) li.append(el("span", { class: "hs-badge hs-badge-na", text: "Retired" }));
      const up = btn("Up", "hs-btn-sm", () => moveType(types, i, -1), "Move " + t.name + " up");
      const dn = btn("Down", "hs-btn-sm", () => moveType(types, i, 1), "Move " + t.name + " down");
      up.disabled = i === 0;
      dn.disabled = i === types.length - 1;
      li.append(up, dn,
        btn("Rename", "hs-btn-sm", () => renameType(t)),
        btn(t.retired ? "Restore" : "Retire", "hs-btn-sm" + (t.retired ? "" : " hs-btn-stop"), () => typeChange(t, { retired: !t.retired })));
      ul.append(li);
    });
    wrap.append(ul);
    const input = el("input", { class: "hs-input", type: "text", maxlength: 200, placeholder: "New qualification name", "aria-label": "New qualification name" });
    const add = btn("Add to list", "hs-btn-primary", async () => {
      const name = input.value.trim();
      if (!name) return;
      try { await api("POST", "/api/employees/qual-types", { name }); input.value = ""; await refreshQuals(); } catch (e) { setStatus(e.status === 409 ? "That name is already on the list." : e.message, true); }
    });
    wrap.append(el("div", { class: "em-inline" }, input, add));
    return wrap;
  }
  async function refreshQuals() { await loadFile(); }
  async function typeChange(t, patch) {
    try { await api("PUT", "/api/employees/qual-types/" + t.id, patch); await refreshQuals(); } catch (e) { setStatus(e.message, true); }
  }
  function renameType(t) {
    openDialog({
      title: "Rename qualification",
      fields: [{ key: "name", label: "Name", value: t.name, required: true }],
      conflict: false,
      onSubmit: async (v) => { await api("PUT", "/api/employees/qual-types/" + t.id, { name: v.name.trim() }); await refreshQuals(); },
    });
  }
  async function moveType(types, i, dir) {
    const order = types.slice();
    const j = i + dir;
    if (j < 0 || j >= order.length) return;
    [order[i], order[j]] = [order[j], order[i]];
    try {
      for (let k = 0; k < order.length; k++) {
        const want = (k + 1) * 10;
        if (order[k].sort !== want) await api("PUT", "/api/employees/qual-types/" + order[k].id, { sort: want });
      }
      await refreshQuals();
    } catch (e) { setStatus(e.message, true); }
  }

  // ---------------------------------------------------------------- Admin log
  async function renderLog(body) {
    const id = curId;
    const nodes = [];
    if (canEdit) {
      const kind = el("select", { class: "hs-input", "aria-label": "Kind" }, ...KINDS.map(([v, l]) => el("option", { value: v, text: l })));
      const date = el("input", { class: "hs-input", type: "date", value: today(), max: today(), "aria-label": "Date" });
      const text = el("textarea", { class: "hs-input", rows: 1, maxlength: 2000, placeholder: "What happened", "aria-label": "What happened" });
      const add = el("button", { type: "submit", class: "hs-btn hs-btn-primary", text: "Add to log" });
      const err = el("p", { class: "em-note is-err", role: "alert" });
      const form = el("form", { novalidate: true });
      form.append(el("div", { class: "em-add" }, kind, date, text, add), err);
      form.addEventListener("submit", async (ev) => {
        ev.preventDefault();
        err.textContent = "";
        if (!text.value.trim()) { err.textContent = "Write what happened first."; return; }
        if (!date.value) { err.textContent = "Pick a date."; return; }
        add.disabled = true;
        try {
          const res = await api("POST", "/api/employees/" + encodeURIComponent(id) + "/log", { date: date.value, kind: kind.value, body: text.value.trim() });
          void res;
          text.value = "";
          if (/^w/.test(curId)) { await afterWrite(); return; }
          await fill();
        } catch (e) { err.textContent = e.message; } finally { add.disabled = false; }
      });
      nodes.push(form);
    }
    nodes.push(el("p", { class: "em-note", text: "Entries can only be added, never edited or deleted. To correct one, add a new entry." }));
    const listBox = el("div", {}, el("p", { class: "em-loading", text: "Loading..." }));
    nodes.push(listBox);
    body.replaceChildren(...nodes);
    async function fill() {
      let rows;
      try { rows = arr(await api("GET", "/api/employees/" + encodeURIComponent(curId) + "/log"), "entries"); } catch (e) {
        listBox.replaceChildren(el("p", { class: "em-note is-err", text: "Couldn't load the log: " + e.message }));
        return;
      }
      if (!listBox.isConnected) return;
      if (!rows.length) { listBox.replaceChildren(el("p", { class: "em-note", text: "Nothing logged yet." })); return; }
      listBox.replaceChildren(el("ul", { class: "em-log" }, ...rows.map((r) => {
        const attend = r.kind === "warning" || r.kind === "incident";
        const by = (r.createdBy && r.createdBy.name) || r.createdByName || "";
        return el("li", {},
          el("span", { class: "em-d", text: fmt(r.date) }),
          el("div", {},
            attend ? el("span", { class: "hs-badge hs-badge-check", text: KIND_LABEL[r.kind] || r.kind }) : el("span", { class: "em-t", text: KIND_LABEL[r.kind] || str(r.kind) }),
            el("div", { class: "em-txt", text: str(r.body) }),
            el("div", { class: "em-by", text: "Written by " + (by || "unknown") + (r.createdAt ? " on " + fmtStamp(r.createdAt) : "") })));
      })));
    }
    await fill();
  }

  // ---------------------------------------------------------------- Documents
  async function renderDocs(body) {
    body.replaceChildren(el("p", { class: "em-loading", text: "Loading..." }));
    const id = curId;
    async function fill() {
      let rows;
      try { rows = arr(await api("GET", "/api/employees/" + encodeURIComponent(curId) + "/documents"), "documents"); } catch (e) {
        body.replaceChildren(el("p", { class: "em-note is-err", text: "Couldn't load the documents: " + e.message }));
        return;
      }
      if (curId !== id || shownTab() !== "docs" || !body.isConnected) return;
      const nodes = [];
      if (!rows.length) nodes.push(el("p", { class: "em-note", text: "No documents yet." }));
      else nodes.push(el("table", { class: "em-tbl" },
        el("thead", {}, el("tr", {}, ...["File", "Added", "By", ""].map((h) => el("th", { text: h })))),
        el("tbody", {}, ...rows.map((r) => {
          const fname = (r.file && r.file.name) || "";
          const label = r.label || fname || "Document";
          const tr = el("tr");
          tr.append(el("td", { class: "em-nm", "data-label": "File" },
            el("a", { href: r.url || "/api/employees/" + encodeURIComponent(curId) + "/documents/" + r.id, target: "_blank", rel: "noopener", text: label }),
            fname && fname !== label ? el("span", { class: "em-sm", text: fname }) : null));
          tr.append(el("td", { "data-label": "Added", text: fmtStamp(r.createdAt) }));
          tr.append(el("td", { "data-label": "By", text: str((r.createdBy && r.createdBy.name) || "") }));
          const acts = el("td", { class: "em-acts" });
          if (canEdit) acts.append(btn("Remove", "hs-btn-sm hs-btn-stop", async () => {
            if (!confirm("Remove " + label + "? The file stays in the store and the audit log.")) return;
            try { await api("DELETE", "/api/employees/" + encodeURIComponent(curId) + "/documents/" + r.id); await fill(); } catch (e) { setStatus(e.message, true); }
          }, "Remove " + label));
          tr.append(acts);
          return tr;
        }))));
      if (canEdit) {
        const label = el("input", { class: "hs-input", type: "text", maxlength: 200, placeholder: "Label, for example Signed form", "aria-label": "Label" });
        const f = el("input", { class: "hs-input", type: "file", accept: "application/pdf,image/*", "aria-label": "File" });
        const add = el("button", { type: "submit", class: "hs-btn hs-btn-primary", text: "Add file" });
        const err = el("p", { class: "em-note is-err", role: "alert" });
        const form = el("form", { class: "em-inline", novalidate: true }, label, f, add);
        form.addEventListener("submit", async (ev) => {
          ev.preventDefault();
          err.textContent = "";
          if (!f.files || !f.files[0]) { err.textContent = "Choose a file first."; return; }
          const fd = new FormData();
          fd.append("label", label.value.trim());
          fd.append("file", f.files[0], f.files[0].name);
          add.disabled = true;
          try {
            const res = await api("POST", "/api/employees/" + encodeURIComponent(curId) + "/documents", fd);
            void res;
            if (/^w/.test(curId)) { await afterWrite(); return; }
            await fill();
          } catch (e) { err.textContent = e.message; add.disabled = false; }
        });
        nodes.push(form, err, el("p", { class: "em-blank", text: "Kept in the uploads folder, so the backup copies it. Signed forms, contracts, certificates and licences." }));
      }
      body.replaceChildren(...nodes);
    }
    await fill();
  }

  // ---------------------------------------------------------------- Add person: a file, a login, or both
  // Two saves when it is both (the file, then the login), so a refused login says the file was made, keeps the
  // box open on the login alone, and never makes the file twice.
  async function openAddDialog() {
    const unlinked = files.filter((r) => !r.archived && !r.past && /^w\d+$/.test(r.id));
    const onFile = [];
    const onLogin = [];
    const what = { key: "what", label: "What to add", type: "select", value: canFiles ? "file" : "login", options: canFiles ? [["file", "An employee file"], ["login", "A login"], ["both", "An employee file and a login"]] : [["login", "A login"]], onChange: show };
    if (canFiles) {
      if (unlinked.length) {
        onFile.push({ key: "workerId", label: "Board worker", type: "select", options: [["", "Someone new (type the name below)"], ...unlinked.map((r) => [String(r.workerId), str(r.name)])], value: "", hint: "A board worker who has no employee file yet." });
      }
      onFile.push(
        { key: "firstName", label: "First name" },
        { key: "surname", label: "Surname" },
        { key: "onBoard", label: "Also put on the board", type: "check", value: false });
    }
    onLogin.push({ type: "heading", label: "Their login" }, ...logins.loginFields({ displayHint: canFiles ? "Leave empty to use the name above when you add both." : "" }));
    const note = el("p", { class: "cc-dialog-note" });
    let dlg = null;
    let warned = "";
    let made = null; // {id, name, workerId}: the file, once it is made
    let done = null; // {out}: every part went through
    function show(v) {
      for (const f of onFile) f.wrap.hidden = v === "login";
      for (const f of onLogin) f.wrap.hidden = v === "file";
      note.textContent = v === "file" ? "For the pay run and their details. Tick Also put on the board for someone who works on the board; the board shows their first name."
        : v === "login" ? "To sign in to Crosscuts. It shows in the list marked Login only until it is linked to a board worker."
          : "Two things are made: the file first, then the login. Someone on the board shows as one person. Anyone else has a line for the file and a line for the login, as a login can only be linked through the board.";
      if (dlg) submitText(v === "file" ? "Add employee" : v === "login" ? "Add login" : "Add both");
    }
    const submitText = (t) => { const b = dlg.querySelector("button[type=submit]"); if (b) b.textContent = t; };
    const warnBox = el("div", { class: "em-alike", role: "alert", hidden: true });

    // A name that looks like someone already here is warned about once; Add anyway goes ahead.
    async function lookAlike(first, sur) {
      const key = first.toLowerCase() + "|" + sur.toLowerCase();
      if (warned === key) return;
      let hits = [];
      try { hits = arr(await api("GET", "/api/employees/lookalike?" + new URLSearchParams({ firstName: first, surname: sur })), "matches"); } catch (e) { hits = []; }
      if (!hits.length) return;
      warned = key;
      const m = hits[0];
      const more = hits.length > 1 ? " (and " + (hits.length - 1) + " more)" : "";
      warnBox.replaceChildren(
        el("p", { text: first + " " + sur + " may already be here as " + str(m.name) + (m.onBoard ? " (board)" : "") + more + ". Open that file instead?" }),
        el("div", { class: "em-alike-acts" }, btn("Open that file", "hs-btn-sm", () => { dlg.close(); filter = "current"; openPerson(String(m.id), true); })));
      warnBox.hidden = false;
      submitText("Add anyway");
      throw new Error("");
    }

    dlg = openDialog({
      title: "Add person",
      fields: [what, ...onFile, ...onLogin],
      conflict: false,
      submit: "Add",
      onSubmit: async (v) => {
        const wantFile = v.what !== "login" && !made;
        const wantLogin = v.what !== "file";
        const first = str(v.firstName).trim();
        const sur = str(v.surname).trim();
        const picked = v.workerId ? unlinked.find((r) => String(r.workerId) === v.workerId) : null;
        // Everything that can be checked is, before anything is made.
        if (wantFile && !picked && (!first || !sur)) throw new Error("Type a first name and a surname" + (unlinked.length ? ", or pick a board worker." : "."));
        if (wantFile && wantLogin && picked) {
          const has = users.find((u) => Number(u.workerId) === Number(picked.workerId));
          if (has) throw new Error(str(picked.name) + " already has a login (" + has.username + "). Add only the employee file.");
        }
        const body = wantLogin ? logins.loginBody(v, made ? made.name : picked ? str(picked.name) : v.what === "both" ? (first + " " + sur).trim() : "") : null;
        if (wantFile) {
          if (!picked) await lookAlike(first, sur);
          const res = await api("POST", "/api/employees", picked ? { workerId: Number(picked.workerId) } : { firstName: first, surname: sur, onBoard: !!v.onBoard });
          made = { id: String(res.id), name: picked ? str(picked.name) : first + " " + sur, workerId: res.workerId };
          warnBox.hidden = true;
        }
        let out = null;
        if (wantLogin) {
          try { out = await logins.makeLogin(body, made ? made.workerId : null); } catch (e) {
            if (!made) throw e;
            for (const f of [what, ...onFile]) if (f.input) f.input.disabled = true;
            for (const f of onFile) f.wrap.hidden = true;
            note.textContent = "";
            submitText("Add login");
            throw new Error("The employee file for " + made.name + " was made. The login wasn't: " + e.message.replace(/\.?$/, ".") + " Fix it and press Add login, or press Cancel to keep just the file.");
          }
        }
        done = { out };
      },
      onClose: async () => {
        if (!made && !done) return;
        filter = "current";
        $("emQ").value = "";
        await loadList();
        loadDuplicates();
        const out = done && done.out;
        const id = made ? made.id : "u" + out.user.id;
        await openPerson(id, true);
        if (out && out.linkError) setStatus("The file and the login were both made, but they aren't linked: " + out.linkError + " Open the login (marked Login only) and pick their board worker.", true);
        else if (made && out) setStatus("The file and the login for " + made.name + " were both made." + (made.workerId == null ? " The login has its own line, marked Login only." : ""));
        else if (made && made.name && !done) setStatus("The employee file for " + made.name + " was made. No login was.");
        else if (out) setStatus("Login made for " + out.user.displayName + ".");
      },
    });
    what.input.closest("label").after(note);
    dlg.querySelector(".cc-dialog-error").before(warnBox);
    show(what.value);
  }

  // ---------------------------------------------------------------- Archive, Restore (0.2.34)
  function currentRef() {
    const p = person();
    return { id: String(p.id != null ? p.id : curId), name: str(p.name), onBoard: !!p.onBoard };
  }
  function archivePerson() {
    const p = person();
    openDialog({
      title: "Archive " + str(p.name),
      note: (p.onBoard
        ? "They leave Employees, the pay run, the pick lists and the board's worker list. Past board weeks, pay runs and bonuses keep their name. "
        : "They leave Employees, the pay run and the pick lists. Past pay runs and bonuses keep their name. ")
        + "Their qualification alerts stop. Restore, under the Archived filter, brings them back.",
      fields: [],
      submit: "Archive",
      conflict: false,
      onSubmit: async () => {
        await api("POST", "/api/employees/" + encodeURIComponent(curId) + "/archive");
        await afterWrite();
        loadDuplicates();
      },
    });
  }
  async function restorePerson() {
    try {
      await api("POST", "/api/employees/" + encodeURIComponent(curId) + "/restore");
      setStatus(str(person().name) + " restored.");
    } catch (e) { setStatus(e.message, true); return; }
    await afterWrite();
    loadDuplicates();
  }

  // ---------------------------------------------------------------- Merge into another file (0.2.34)
  const COUNT_LABEL = [
    ["timesheets", "timesheet", "timesheets"],
    ["dayNotes", "pay run note", "pay run notes"],
    ["clockPunches", "workshop clock day", "workshop clock days"],
    ["details", "details form", "details forms"],
    ["bankAccounts", "bank account", "bank accounts"],
    ["quals", "qualification", "qualifications"],
    ["logEntries", "admin log entry", "admin log entries"],
    ["documents", "document", "documents"],
    ["bonusShares", "bonus share", "bonus shares"],
    ["bonusJobs", "bonus job ran or checked", "bonus jobs ran or checked"],
    ["bonusHolder", "bonus holder place", "bonus holder places"],
    ["alarmSlots", "alarm code", "alarm codes"],
    ["boardDays", "board day", "board days"],
    ["leave", "leave entry", "leave entries"],
    ["login", "login", "logins"],
  ];
  function mergeDialog(title) {
    const dlg = el("dialog", { class: "cc-dialog em-dialog em-mergedlg", "aria-label": title });
    document.body.append(dlg);
    dlg.addEventListener("close", () => dlg.remove());
    dlg.showModal();
    return dlg;
  }
  function frame(dlg, title, note, ...kids) {
    dlg.replaceChildren(el("div", { class: "cc-dialog-form" },
      el("h2", { class: "cc-dialog-title", text: title }),
      note ? el("p", { class: "cc-dialog-note", text: note }) : null,
      ...kids));
  }
  function sideBox(kind, x) {
    const facts = [x.onBoard ? "On the board" + (x.baseName && x.baseName !== x.name ? " as " + x.baseName : "") : "Not on the board"];
    if (x.login) facts.push("Login: " + x.login);
    if (x.archived) facts.push("Archived");
    return el("div", { class: "em-side is-" + kind },
      el("span", { class: "em-sidelabel", text: kind === "dup" ? "Duplicate (archived after)" : "Kept" }),
      el("span", { class: "em-sidename", text: str(x.name) }),
      el("span", { class: "em-sidesub", text: facts.join(" | ") }));
  }

  async function pickStep(dlg, dup) {
    let rows = [];
    try {
      const sets = await Promise.all(["current", "past", "archived"].map((f) => api("GET", "/api/employees?filter=" + f)));
      rows = sets.flatMap((x) => arr(x, "employees")).filter((r) => String(r.id) !== String(dup.id) && !r.mergedInto);
    } catch (e) { rows = []; }
    const input = el("input", { class: "hs-input", type: "search", placeholder: "Find the file to keep", "aria-label": "Find the file to keep", autocomplete: "off" });
    const box = el("div", { class: "em-picklist", role: "listbox", "aria-label": "Files" });
    const draw = () => {
      const q = input.value.trim().toLowerCase();
      const hits = rows.filter((r) => !q || str(r.name).toLowerCase().includes(q) || str(r.role).toLowerCase().includes(q)).slice(0, 40);
      box.replaceChildren(...(hits.length
        ? hits.map((r) => el("button", { type: "button", class: "em-pickrow", role: "option", on: { click: () => confirmStep(dlg, dup, { id: String(r.id), name: r.name }, () => pickStep(dlg, dup)) } },
          el("span", { class: "em-rowname", text: str(r.name) }),
          el("span", { class: "em-rowrole", text: r.archived ? "Archived" : str(r.role) || (r.workerId != null ? "Board worker" : "") })))
        : [el("p", { class: "em-empty", text: "Nobody matches." })]));
    };
    input.addEventListener("input", draw);
    frame(dlg, "Merge " + dup.name + " into another file", "Pick the file to keep. Everything on this file moves to it, and this file is archived as merged.",
      input, box, el("div", { class: "cc-dialog-actions" }, btn("Cancel", "hs-btn-quiet", () => dlg.close())));
    draw();
    input.focus();
  }

  async function confirmStep(dlg, dup, keep, back) {
    frame(dlg, "Merge files", "Checking what would move...");
    let pv;
    try { pv = await api("GET", "/api/employees/" + encodeURIComponent(dup.id) + "/merge-preview?into=" + encodeURIComponent(keep.id)); } catch (e) {
      frame(dlg, "Merge files", null, el("p", { class: "cc-dialog-error", role: "alert", text: e.message }),
        el("div", { class: "cc-dialog-actions" }, back ? btn("Back", "hs-btn-quiet", back) : null, btn("Close", "", () => dlg.close())));
      return;
    }
    const moves = COUNT_LABEL.filter(([k]) => pv.counts[k] > 0).map(([k, one, many]) => pv.counts[k] + " " + (pv.counts[k] === 1 ? one : many));
    const list = el("ul", { class: "em-moves" }, ...(moves.length ? moves.map((m) => el("li", { text: m })) : [el("li", { class: "em-muted", text: "Nothing else is attached to the duplicate." })]));
    const boardNote = pv.board === "both"
      ? "Both are on the board: board weeks, leave and a login move to the kept worker, which keeps its name and colour. The duplicate worker is archived."
      : pv.board === "link" ? "Only the duplicate is on the board: its board worker moves to the kept file." : "";
    const payNote = pv.joinsPayRun ? "The kept file is off the pay run and the duplicate is on it: the kept file goes on the pay run." : "";
    const clash = pv.clashes.length ? el("div", { class: "em-clash", role: "alert" }, ...pv.clashes.map((c) => el("p", { text: c }))) : null;
    const status = el("p", { class: "cc-dialog-error", role: "alert" });
    const yes = el("button", { type: "button", class: "hs-btn hs-btn-stop", text: "Merge" });
    yes.disabled = !pv.ok;
    yes.addEventListener("click", async () => {
      yes.disabled = true;
      status.textContent = "";
      try {
        const done = await api("POST", "/api/employees/" + encodeURIComponent(dup.id) + "/merge", { into: keep.id });
        dlg.close();
        filter = "current";
        await loadList(); // a login on the duplicate moves with it
        loadDuplicates();
        await openPerson(String(done.kept), true);
        setStatus(pv.dup.name + " was merged into " + pv.keep.name + ".");
      } catch (e) {
        status.textContent = e.message;
        yes.disabled = false;
      }
    });
    const swap = btn("Swap", "hs-btn-quiet", () => confirmStep(dlg, { id: String(pv.keep.id), name: pv.keep.name }, { id: String(pv.dup.id), name: pv.dup.name }, back));
    frame(dlg, "Merge files", "Everything on the duplicate moves to the file you keep. Blank details on the kept file are filled from the duplicate; anything that differed is written into one admin log entry on the kept file.",
      el("div", { class: "em-pair" }, sideBox("dup", pv.dup), sideBox("keep", pv.keep)),
      el("span", { class: "em-sidelabel", text: "Moves to the kept file" }), list,
      boardNote ? el("p", { class: "em-fhint", text: boardNote }) : null,
      payNote ? el("p", { class: "em-fhint", text: payNote }) : null,
      clash,
      el("p", { class: "em-warn", text: "The duplicate is archived and marked merged. A merge can't be undone." }),
      status,
      el("div", { class: "cc-dialog-actions" }, back ? btn("Back", "hs-btn-quiet", back) : null, swap, btn("Cancel", "hs-btn-quiet", () => dlg.close()), yes));
  }

  function openMerge(dup, keep) {
    const dlg = mergeDialog("Merge into another file");
    if (keep) confirmStep(dlg, dup, keep, null);
    else pickStep(dlg, dup);
    return dlg;
  }

  // ---------------------------------------------------------------- Possible duplicates (0.2.34)
  // Pairs whose names look alike (the Add dialog's rule), for editors only and only when there are any.
  async function loadDuplicates() {
    const box = $("emDup");
    if (!canEdit) { box.hidden = true; return; }
    let rows = [];
    try { rows = arr(await api("GET", "/api/employees/duplicates"), "duplicates"); } catch (e) { box.hidden = true; return; }
    box.hidden = rows.length === 0;
    if (!rows.length) return;
    const open = box.open;
    const who = (x) => str(x.name) + (x.onBoard ? " (board)" : "");
    box.replaceChildren(el("summary", { text: "Possible duplicates (" + rows.length + ")" }),
      el("div", { class: "em-dupbody" }, ...rows.map((d) => {
        const no = btn("Not the same person", "hs-btn-sm hs-btn-quiet", async () => {
          no.disabled = true;
          try { await api("POST", "/api/employees/not-duplicate", { a: String(d.a.id), b: String(d.b.id) }); } catch (e) { no.disabled = false; setStatus(e.message, true); return; }
          loadDuplicates();
        });
        return el("div", { class: "em-dupitem" },
          el("span", { class: "em-dupwhat", text: who(d.a) + " and " + who(d.b) }),
          el("div", { class: "em-dupbtns" },
            btn("Merge...", "hs-btn-sm", () => openMerge({ id: String(d.a.id), name: d.a.name }, { id: String(d.b.id), name: d.b.name })),
            no));
      })));
    box.open = open || rows.length <= 3;
  }

  $("emAdd").addEventListener("click", openAddDialog);

  // ---------------------------------------------------------------- start, back button
  window.addEventListener("popstate", () => {
    if (!ownHash(location.hash.slice(1))) return; // on its way to Settings
    const id = new URLSearchParams(location.search).get("id");
    const t = location.hash.replace("#", "");
    if (TABS.some((x) => x[0] === t)) tab = t;
    if (id !== curId) {
      // An open dialog belongs to the person being left: its Save would write to the next one's file.
      for (const d of document.querySelectorAll("dialog.em-dialog[open]")) d.close();
      openPerson(id, false);
    } else if (curId) renderFile();
  });

  async function start() {
    if (window.cc && window.cc.ready) { try { await window.cc.ready; } catch (e) { /* shell failed */ } }
    canFiles = can("accounts.view");
    canLogins = can("users.admin");
    canEdit = canFiles && canLogins;
    const me = (window.cc && window.cc.me) || {};
    // Filters about files are for those who read them, and Has a login for those who see logins.
    for (const b of $("emFilters").querySelectorAll("[data-filter]")) {
      b.hidden = b.dataset.filter === "login" ? !canLogins : ["attention", "archived"].includes(b.dataset.filter) && !canFiles;
      if (b.hidden && filter === b.dataset.filter) filter = "current";
    }
    $("emAdd").hidden = !canLogins;
    const al = can("alarms.manage") && canFiles ? await api("GET", "/api/alarms").catch(() => null) : null;
    if (al) {
      alarms = new Map();
      for (const s of arr(al, "slots")) if (s.personId != null && !s.removedDate) alarms.set(Number(s.personId), [...(alarms.get(Number(s.personId)) || []), s.slot]);
    }
    if (canLogins) {
      logins = window.PeopleLogin({
        el, btn, api, openDialog, kv, box, swatch, setStatus, applyUser,
        reload: reloadLogins,
        users: () => users,
        meta: () => meta,
        me: () => me,
        canFiles: () => canFiles,
      });
    }
    loadDuplicates();
    const h = location.hash.replace("#", "");
    if (TABS.some((x) => x[0] === h)) tab = h;
    const byUser = /^user=(\d+)$/.exec(h); // an old Users page address: /users.html#user=3
    if (byUser) tab = "login";
    showLayout();
    await loadList();
    let id = byUser ? "u" + byUser[1] : params.get("id");
    if (!id && !phone.matches) {
      const shown = [...$("emRows").querySelectorAll("[data-id]")].map((b) => b.dataset.id);
      const last = sget(LAST_KEY);
      if (last && shown.includes(last)) id = last;
      // As the Jobs page: with no remembered person, open the first one (desktop only).
      else if (shown.length) id = shown[0];
    }
    if (id) await openPerson(id, false);
    else { curId = null; showLayout(); }
  }
  start();
})();
