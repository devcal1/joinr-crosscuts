// The job page as a container (docs/plans/jobs-tradify-contracts.md section 5.1): a fixed header, then tabs.
// At load this moves the existing section elements into tab panels. The section scripts are unchanged:
// they still find their elements by id. A tab whose sections are all hidden for the caller is not shown.
// The last tab is remembered per browser (localStorage cc.job.tab); a hash naming a section opens its tab.
(function () {
  const jobId = Number(new URLSearchParams(location.search).get("id"));
  if (!Number.isInteger(jobId) || jobId < 1) return; // a new job: the form only, no tabs

  // [key, label, top-level section ids in order]
  const TABS = [
    ["overview", "Overview", ["attention", "form", "stageLine", "steps"]],
    ["quote", "Quote", ["quotepdf", "fullquote", "joinr"]],
    ["notes", "Notes", ["jobNotes", "comments"]],
    ["photos", "Photos", ["photos", "jnPhotos"]],
    ["orders", "Orders & materials", ["materials", "orderLists", "orders"]],
    ["invoices", "Invoices", ["invoices"]],
    ["planner", "Planner & tasks", ["tasks", "planner"]],
    ["workshop", "Workshop", ["benchtops", "issues", "reservations", "inspection"]],
  ];
  const KEY = "cc.job.tab";
  const ALWAYS = new Set(["overview"]);
  // 0.2.61: the sections of the old project page (project.html), by the ids its links used.
  const OLD_IDS = { pjNotes: "jobNotes", pjMaterials: "materials", pjHardware: "materials", pjOrder: "orderLists", pjHours: "steps" };

  const STAGE_LABEL = {
    lead: "Quoted", quoted: "Quoted", won: "Won", projects: "Projects", ordering: "Ordering",
    ready_to_cut: "Ready to cut", on_board: "On board", complete: "Complete", invoiced: "Invoiced",
    lost: "Lost", archived: "Archived",
  };
  const STAGE_BADGE = {
    won: "hs-badge-teal", projects: "hs-badge-teal", ordering: "hs-badge-teal", on_board: "hs-badge-teal",
    ready_to_cut: "hs-badge-check", complete: "hs-badge-go", invoiced: "hs-badge-go",
  };

  const $ = (id) => document.getElementById(id);
  const main = document.querySelector("main");
  const strip = $("joTabs");
  const head = $("joHead");
  if (!main || !strip || !head) return;

  function store(get, v) {
    try {
      if (get) return localStorage.getItem(KEY);
      localStorage.setItem(KEY, v);
    } catch (e) { /* storage blocked: the page works without it */ }
    return null;
  }

  // ---- build the strip and panels; move the sections in ----
  const tabs = new Map(); // key -> {btn, panel, sections}
  for (const [key, label, ids] of TABS) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "jo-tab";
    btn.id = "tab-" + key;
    btn.setAttribute("role", "tab");
    btn.setAttribute("aria-controls", "panel-" + key);
    btn.setAttribute("aria-selected", "false");
    btn.tabIndex = -1;
    btn.textContent = label;
    strip.append(btn);
    const panel = document.createElement("div");
    panel.className = "jo-panel";
    panel.id = "panel-" + key;
    panel.setAttribute("role", "tabpanel");
    panel.setAttribute("aria-labelledby", btn.id);
    panel.hidden = true;
    const sections = [];
    for (const id of ids) {
      const s = $(id);
      if (!s) continue;
      panel.append(s);
      sections.push(s);
    }
    main.append(panel);
    tabs.set(key, { btn, panel, sections });
  }
  strip.hidden = false;
  document.body.classList.add("jo-tabbed");

  function visible(key) {
    if (ALWAYS.has(key)) return true;
    return tabs.get(key).sections.some((s) => !s.hidden);
  }

  let active = null;
  function select(key, opts) {
    if (!tabs.has(key)) return;
    active = key;
    for (const [k, t] of tabs) {
      const on = k === key;
      t.panel.hidden = !on;
      t.btn.setAttribute("aria-selected", on ? "true" : "false");
      t.btn.tabIndex = on ? 0 : -1;
      t.btn.classList.toggle("is-on", on);
    }
    if (opts && opts.remember) store(false, key);
    centre();
  }
  // On a phone the strip scrolls: keep the open tab in sight.
  function centre() {
    const b = active && tabs.get(active).btn;
    if (b && strip.scrollWidth > strip.clientWidth) {
      strip.scrollLeft = Math.max(0, b.offsetLeft - (strip.clientWidth - b.offsetWidth) / 2);
    }
  }

  // Tab buttons follow their sections' hidden flags, which the section scripts set as data arrives.
  let settled = false;
  function refresh() {
    for (const [k, t] of tabs) t.btn.hidden = !visible(k);
    if (settled && active && !visible(active)) select("overview");
    else if (!settled) centre();
  }
  const mo = new MutationObserver(refresh);
  for (const t of tabs.values()) for (const s of t.sections) mo.observe(s, { attributes: true, attributeFilter: ["hidden"] });
  refresh();

  // The tab holding an element id (a section or anything inside one), or null.
  function tabOf(id) {
    if (!id) return null;
    const m = /^tab-(.+)$/.exec(id);
    if (m && tabs.has(m[1])) return m[1];
    const target = $(id);
    if (!target) return null;
    for (const [k, t] of tabs) if (t.panel.contains(target)) return k;
    return null;
  }
  function hashId() {
    if (location.hash.length < 2) return null;
    let id = location.hash.slice(1);
    try { id = decodeURIComponent(id); } catch (e) { /* use as is */ }
    return Object.prototype.hasOwnProperty.call(OLD_IDS, id) ? OLD_IDS[id] : id;
  }

  const fromHash = tabOf(hashId());
  // A link to a whole tab (#tab-notes) opens it at the top: without this the browser scrolls to the tab button.
  if (/^tab-/.test(hashId() || "")) history.replaceState(null, "", location.pathname + location.search);
  const saved = store(true);
  select(fromHash || (saved && tabs.has(saved) ? saved : "overview"));
  // The tab buttons exist now: the shell puts the red new-count discs on them (0.2.24).
  if (window.cc && window.cc.refreshBadges) window.cc.refreshBadges();
  else document.addEventListener("cc:ready", () => window.cc.refreshBadges && window.cc.refreshBadges(), { once: true });

  window.addEventListener("hashchange", () => {
    const id = hashId();
    const k = tabOf(id);
    if (!k) return;
    select(k);
    const t = $(id);
    if (t && !/^tab-/.test(id) && !t.hidden) t.scrollIntoView();
  });

  strip.addEventListener("click", (ev) => {
    const b = ev.target.closest && ev.target.closest(".jo-tab");
    if (!b) return;
    select(b.id.slice(4), { remember: true });
  });
  strip.addEventListener("keydown", (ev) => {
    if (ev.key !== "ArrowRight" && ev.key !== "ArrowLeft" && ev.key !== "Home" && ev.key !== "End") return;
    const shown = [...tabs.keys()].filter((k) => !tabs.get(k).btn.hidden);
    let i = shown.indexOf(active);
    if (ev.key === "ArrowRight") i = (i + 1) % shown.length;
    else if (ev.key === "ArrowLeft") i = (i - 1 + shown.length) % shown.length;
    else if (ev.key === "Home") i = 0;
    else i = shown.length - 1;
    ev.preventDefault();
    select(shown[i], { remember: true });
    tabs.get(shown[i]).btn.focus();
  });

  // Once permissions and the first loads have had time, a remembered tab with nothing in it falls back.
  async function settle() {
    if (document.readyState !== "complete") await new Promise((r) => window.addEventListener("load", r, { once: true }));
    if (window.cc && window.cc.ready) { try { await window.cc.ready; } catch (e) { /* shell failed */ } }
    setTimeout(() => { settled = true; refresh(); }, 2500);
  }
  settle();

  // ---- the sticky header sits under the menu bar (on a phone only the tab strip stays) ----
  function shellHeight() {
    const sh = $("cc-shell");
    const h = sh ? Math.round(sh.getBoundingClientRect().height) : 0;
    document.documentElement.style.setProperty("--shell-h", `${h}px`);
    // Jumps to a section (deep links) land below whichever of the two stays on screen.
    const stuck = head.getBoundingClientRect().height || strip.getBoundingClientRect().height;
    document.documentElement.style.setProperty("--jo-head-h", `${Math.round(stuck)}px`);
  }
  shellHeight();
  if (window.ResizeObserver) {
    const ro = new ResizeObserver(shellHeight);
    if ($("cc-shell")) ro.observe($("cc-shell"));
    ro.observe(head);
    ro.observe(strip);
  }
  window.addEventListener("resize", shellHeight);

  // ---- More: the rare tools ----
  const moreBtn = $("joMoreBtn");
  const menu = $("joMenu");
  function openMenu(open) {
    menu.hidden = !open;
    moreBtn.setAttribute("aria-expanded", open ? "true" : "false");
  }
  moreBtn.hidden = false;
  moreBtn.addEventListener("click", () => openMenu(menu.hidden));
  document.addEventListener("click", (ev) => {
    if (!menu.hidden && !menu.contains(ev.target) && !moreBtn.contains(ev.target)) openMenu(false);
  });
  document.addEventListener("keydown", (ev) => {
    if (ev.key !== "Escape" || menu.hidden) return;
    openMenu(false);
    moreBtn.focus();
  });

  // ---- header facts: job number, stage, client, site ----
  async function facts() {
    let j;
    try { j = await api("/api/job-records/" + jobId); } catch (e) { return; }
    $("joNumber").textContent = j.jobNumber || "";
    const st = j.pipelineStage || j.stage;
    const badge = $("joStage");
    badge.className = "hs-badge " + (STAGE_BADGE[st] || "hs-badge-na") + " jo-stage";
    badge.textContent = ((window.JobProgress && window.JobProgress.stageName(j, st, STAGE_LABEL[st])) || STAGE_LABEL[st] || "No stage") + (j.boardOrdering ? " (ordering)" : "");
    if (j.cancelledAt && window.JobProgress) badge.title = window.JobProgress.cancelledNote(j);
    $("joPct").textContent = typeof j.percentComplete === "number" ? Math.round(j.percentComplete) + "% complete" : "";
    const f = $("joFacts");
    f.replaceChildren();
    const add = (label, ...values) => {
      const span = document.createElement("span");
      span.className = "jo-fact";
      const l = document.createElement("span");
      l.className = "hs-label";
      l.textContent = label;
      span.append(l);
      for (const v of values) span.append(" ", v);
      f.append(span);
    };
    const value = (text) => {
      const v = document.createElement("span");
      v.className = "jo-factv";
      v.textContent = text;
      return v;
    };
    if (j.clientName || j.clientPhone) {
      const parts = j.clientName ? [value(j.clientName)] : [];
      if (j.clientPhone) {
        const a = document.createElement("a");
        a.href = "tel:" + String(j.clientPhone).replace(/[^\d+]/g, "");
        a.textContent = j.clientPhone;
        parts.push(a);
      }
      add("Client", ...parts);
    }
    if (j.siteAddress) add("Site", value(j.siteAddress));
  }
  facts();
  // job.js rewrites the title after a save: refresh the facts then.
  const title = $("title");
  if (title) new MutationObserver(() => facts()).observe(title, { childList: true, characterData: true, subtree: true });

  window.JobTabs = { open: (key) => select(key, { remember: true }), refreshFacts: facts, hashId, closeMenu: () => openMenu(false) };
})();
