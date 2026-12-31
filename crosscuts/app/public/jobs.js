// Jobs layout D (docs/plans/jobs-tradify-plan.md, "Layout change", Todd 2026-10-30).
// Loaded by jobs.html and job.html. It runs the job list on the left: one search box (0.2.61: Jump to job and the
// breadcrumb row are gone; a phone's way back to the list is the link at the top of job.html).
// Talks to /api/job-records (routes/jobs.js); no API of its own.
//
// Switching jobs is a full page load of job.html?id=N, not an in-place swap: the job's section scripts
// (job.js and a dozen others) were written for one job per page load and keep state in closures, so
// re-running them in place is not safe. The list keeps its filter, search, stage and scroll position in
// sessionStorage across the load, so the switch looks like the right side changing.
(function () {
  // The one list of pipeline stages (jobprogress.js), shared with the job page and the Pipeline.
  // 0.2.1 (docs/plans/m22-project-jobs.md section 2): design_ordering shows as Projects or Ordering.
  const STAGES = window.JobProgress.STAGES;
  const STAGE_LABEL = { ...Object.fromEntries(STAGES), lead: "Quoted" }; // lead is retired: old rows read as Quoted
  const $ = (id) => document.getElementById(id);
  function el(tag, props, ...kids) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === "class") node.className = v;
      else if (k === "text") node.textContent = v;
      else node.setAttribute(k, v);
    }
    for (const kid of kids) if (kid != null) node.append(kid);
    return node;
  }
  // Storage can be blocked (private windows): every read and write is guarded.
  function sget(store, k) { try { return window[store].getItem(k); } catch (e) { return null; } }
  function sset(store, k, v) { try { window[store].setItem(k, v); } catch (e) { /* blocked */ } }
  function can(key) {
    return window.cc && typeof window.cc.can === "function" ? !!window.cc.can(key) : true;
  }
  const phone = window.matchMedia ? window.matchMedia("(max-width: 719px)") : { matches: false };

  const params = new URLSearchParams(location.search);
  const onJobPage = /\/job\.html$/.test(location.pathname);
  const rawId = Number(params.get("id"));
  const jobId = onJobPage && Number.isInteger(rawId) && rawId > 0 ? rawId : null;
  if (jobId) {
    document.body.classList.add("jd-hasjob");
    sset("localStorage", "cc.jobs.last", String(jobId));
  }

  // 0.2.63: after a job is deleted (jobdelete.js), a short "Deleted J... name" line at the top of the list,
  // and the list stays open instead of opening a job.
  const deletedNote = !onJobPage && params.get("deleted") === "1" ? sget("sessionStorage", "cc.jobs.deleted") : null;
  if (!onJobPage && params.has("deleted")) {
    try { sessionStorage.removeItem("cc.jobs.deleted"); } catch (e) { /* blocked */ }
    history.replaceState(null, "", location.pathname);
  }
  if (deletedNote) {
    $("jdList").prepend(el("p", { class: "jd-deleted", role: "status", text: deletedNote + "." }));
    const pick = $("jdPick");
    if (pick) pick.textContent = deletedNote + ". Choose a job from the list.";
  }
  const qEl = $("q");
  const stageEl = $("stage");
  const rowsEl = $("rows");
  const countEl = $("count");
  const newBtn = $("newJob");
  const filtersEl = $("joFilters");
  const listEl = $("jdList");
  if (!rowsEl || !listEl) return;

  for (const [v, label] of STAGES) stageEl.append(el("option", { value: v, text: label }));

  function refreshNewButton() { newBtn.hidden = !can("jobs.edit"); }
  refreshNewButton();
  window.addEventListener("load", refreshNewButton);
  document.addEventListener("cc:ready", refreshNewButton);

  // ---- the menu bar's height, for the sticky list and job header ----
  function heights() {
    const sh = $("cc-shell");
    if (!document.body.classList.contains("jo-tabbed")) {
      document.documentElement.style.setProperty("--shell-h", `${sh ? Math.round(sh.getBoundingClientRect().height) : 0}px`);
    }
  }
  heights();
  window.addEventListener("resize", heights);
  window.addEventListener("load", heights);
  if (window.ResizeObserver) {
    const ro = new ResizeObserver(heights);
    if ($("cc-shell")) ro.observe($("cc-shell"));
  }

  // ---- filter: My jobs | No project manager | All, remembered per browser (cc.jobs.filter) ----
  const FKEY = "cc.jobs.filter";
  const FILTERS = ["mine", "unassigned", "all"];
  let filter = null;
  function savedFilter() {
    const v = sget("localStorage", FKEY);
    return FILTERS.includes(v) ? v : null;
  }
  function setFilter(f, remember) {
    filter = f;
    for (const b of filtersEl.querySelectorAll("[data-filter]")) {
      b.setAttribute("aria-pressed", b.getAttribute("data-filter") === f ? "true" : "false");
    }
    if (remember) sset("localStorage", FKEY, f);
  }
  filtersEl.addEventListener("click", (ev) => {
    const b = ev.target.closest && ev.target.closest("[data-filter]");
    if (!b) return;
    setFilter(b.getAttribute("data-filter"), true);
    load();
  });

  // ---- search, stage and scroll kept across page loads (sessionStorage cc.jobs.list) ----
  const LKEY = "cc.jobs.list";
  function saveList() {
    sset("sessionStorage", LKEY, JSON.stringify({ q: qEl.value, stage: stageEl.value, scroll: listEl.scrollTop, win: !onJobPage ? window.scrollY : (prevWin || 0) }));
  }
  let pendingScroll = null;
  let pendingWin = null; // on a phone the list scrolls with the page
  let prevWin = 0;
  (function restoreList() {
    let s = null;
    try { s = JSON.parse(sget("sessionStorage", LKEY) || "null"); } catch (e) { s = null; }
    if (!s) return;
    qEl.value = s.q || "";
    if (STAGE_LABEL[s.stage]) stageEl.value = s.stage;
    pendingScroll = Number(s.scroll) || 0;
    prevWin = Number(s.win) || 0;
    if (!onJobPage) pendingWin = prevWin;
  })();
  window.addEventListener("pagehide", saveList);

  // ---- the list ----
  const ATTEND = new Set(["ready_to_cut"]);
  let seq = 0;
  let lastJobs = [];
  let elsewhere = []; // jobs the words match that the filters leave out
  const MORE_MAX = 10;
  let openedMine = null; // the My jobs answer start() already has, for the first load only
  async function load() {
    const had = openedMine;
    openedMine = null;
    const mine = ++seq;
    const p = new URLSearchParams();
    const q = qEl.value.trim();
    // Archived is a choice in the stage filter; a job can be archived at any stage.
    const archived = stageEl.value === "archived";
    if (stageEl.value && !archived) p.set("stage", stageEl.value);
    if (q) p.set("q", q);
    p.set("archived", archived ? "1" : "0");
    if (filter === "mine") p.set("mine", "1");
    else if (filter === "unassigned") p.set("unassigned", "1");
    let jobs;
    let all = [];
    try {
      // Typed words also look outside the filters above, as Jump to job did, so any job can be found here.
      const same = had && filter === "mine" && !q && !stageEl.value;
      [jobs, all] = await Promise.all([same ? had : api("/api/job-records?" + p), q ? api("/api/job-records?q=" + encodeURIComponent(q)) : []]);
    } catch (e) {
      if (mine !== seq) return;
      rowsEl.replaceChildren(el("li", { class: "jd-empty-row", text: "Could not load jobs: " + e.message }));
      return;
    }
    if (mine !== seq) return; // a newer request superseded this one
    const recent = (a, b) => String(b.lastActivityAt || "").localeCompare(String(a.lastActivityAt || "")) || b.id - a.id;
    lastJobs = jobs.slice().sort(recent);
    const ids = new Set(jobs.map((j) => j.id));
    elsewhere = all.filter((j) => !ids.has(j.id)).sort(recent);
    render();
    saveList();
    return lastJobs;
  }

  function row(j) {
    const st = j.pipelineStage || j.stage;
    const open = j.id === jobId;
    const li = el("li", { class: "jd-row" + (open ? " is-open" : "") + (j.archived ? " is-archived" : "") });
    const a = el("a", { href: "/job.html?id=" + j.id, "data-id": String(j.id) },
      el("span", { class: "jd-rowtop" },
        j.jobNumber ? el("span", { class: "jd-rowno", text: j.jobNumber }) : null,
        el("span", { class: "jd-rowname", "data-cc-badge-link": "/job.html?id=" + j.id, text: j.name }),
        // 0.2.42: out of step with Joinr (docs/plans/joinr-revision-guard-plan.md).
        j.joinrOutOfStep ? el("span", { class: "jg-tag", title: "Out of step with Joinr", text: "Out of step" }) : null),
      el("span", { class: "jd-rowstage" + (ATTEND.has(st) ? " is-attend" : "") },
        el("span", { text: (window.JobProgress.stageName(j, st, STAGE_LABEL[st]) || "No stage") + (j.boardOrdering ? " (ordering)" : "") }),
        // Job % complete (look C): pips and the number; the stage already says Lost.
        j.percentComplete != null ? window.JobProgress.pips(j) : null));
    if (open) a.setAttribute("aria-current", "page");
    li.append(a);
    return li;
  }

  function render() {
    const jobs = lastJobs;
    const others = elsewhere.slice(0, MORE_MAX).map(row);
    if (others.length) {
      const n = elsewhere.length;
      others.unshift(el("li", { class: "jd-also", text: `Also found, outside these filters (${n > MORE_MAX ? `first ${MORE_MAX} of ${n}` : n})` }));
    }
    if (jobs.length === 0 && others.length) {
      rowsEl.replaceChildren(...others);
      countEl.textContent = "";
      if (window.cc && window.cc.refreshBadges) window.cc.refreshBadges();
      return;
    }
    if (jobs.length === 0) {
      const msg = filter === "mine" ? "No jobs are assigned to you here (as project manager or named on a Pipeline tile)." : filter === "unassigned" ? "Every live job has a project manager." : "No jobs match.";
      const kids = [el("li", { class: "jd-empty-row", text: msg })];
      if (filter === "mine") {
        const b = el("button", { type: "button", class: "jd-allbtn", text: "Show all jobs" });
        b.addEventListener("click", () => { setFilter("all", true); load(); });
        kids.push(el("li", { class: "jd-empty-row" }, b));
      }
      rowsEl.replaceChildren(...kids);
      countEl.textContent = "";
      return;
    }
    rowsEl.replaceChildren(...jobs.map(row), ...others);
    countEl.textContent = `${jobs.length} job${jobs.length === 1 ? "" : "s"}`;
    if (window.cc && window.cc.refreshBadges) window.cc.refreshBadges();
    if (pendingScroll != null) {
      listEl.scrollTop = pendingScroll;
      pendingScroll = null;
    }
    if (pendingWin != null) {
      if (phone.matches && pendingWin) window.scrollTo(0, pendingWin);
      pendingWin = null;
    }
    const openRow = rowsEl.querySelector(".is-open");
    if (openRow && !phone.matches) {
      const r = openRow.getBoundingClientRect();
      const box = listEl.getBoundingClientRect();
      if (r.top < box.top || r.bottom > box.bottom) openRow.scrollIntoView({ block: "nearest" });
    }
  }
  rowsEl.addEventListener("click", saveList);

  let timer = null;
  qEl.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(load, 200); });
  // Enter opens the first match.
  qEl.addEventListener("keydown", async (ev) => {
    if (ev.key !== "Enter" || !qEl.value.trim()) return;
    ev.preventDefault();
    clearTimeout(timer);
    await load();
    const hit = lastJobs[0] || elsewhere[0];
    if (hit) location.href = "/job.html?id=" + hit.id;
  });
  stageEl.addEventListener("change", load);

  // ---- Possible duplicates (0.2.33, docs/plans/job-merge-plan.md) ----
  // Board-typed jobs that look like another job or an open Joinr quote. Shown only to those who may edit
  // jobs, and only when there are any. Merge into a job (JobMerge, jobmerge.js), link to a quote, or say
  // "Not a duplicate" (remembered by the server).
  let dupBox = null;
  async function loadDuplicates() {
    if (!window.JobMerge || !can("jobs.edit")) { if (dupBox) dupBox.hidden = true; return; }
    let res;
    try { res = await api("/api/job-records/duplicates"); } catch (e) { return; }
    const list = (res && res.duplicates) || [];
    if (!dupBox) {
      dupBox = el("details", { class: "jd-dup" });
      rowsEl.parentNode.insertBefore(dupBox, rowsEl);
    }
    dupBox.hidden = list.length === 0;
    if (!list.length) return;
    const open = dupBox.open;
    const body = el("div", { class: "jd-dupbody" });
    for (const d of list) {
      const item = el("div", { class: "jd-dupitem" },
        el("a", { class: "jd-dupname", href: "/job.html?id=" + d.job.id, text: d.job.name }),
        el("span", { class: "jd-dupnote", text: "Typed on the board. Looks like:" }));
      for (const m of d.matches) {
        const what = el("span", { class: "jd-dupwhat" });
        if (m.kind === "job") {
          if (m.jobNumber) what.append(el("b", { text: m.jobNumber + " " }));
          what.append(document.createTextNode(m.name), el("span", { class: "jd-dupkind", text: "Job" }));
        } else {
          what.append(el("b", { text: (m.quoteNumber || "Quote") + " " }), document.createTextNode([m.label || m.siteAddress, m.clientName].filter(Boolean).join(" · ")), el("span", { class: "jd-dupkind", text: "Quote" }));
        }
        const act = el("button", { type: "button", class: "hs-btn hs-btn-sm", text: m.kind === "job" ? "Merge into…" : "Link to quote" });
        act.addEventListener("click", () => (m.kind === "job" ? window.JobMerge.openMerge(d.job, m) : window.JobMerge.openLink(d.job, m)));
        const no = el("button", { type: "button", class: "hs-btn hs-btn-sm hs-btn-quiet", text: "Not a duplicate" });
        no.addEventListener("click", async () => {
          no.disabled = true;
          try {
            await api("/api/job-records/" + d.job.id + "/not-duplicate", { method: "POST", body: JSON.stringify({ kind: m.kind, id: m.kind === "job" ? m.id : m.rootQuoteId }) });
          } catch (e) { no.disabled = false; return; }
          loadDuplicates();
        });
        item.append(el("div", { class: "jd-dupmatch" }, what, el("div", { class: "jd-dupbtns" }, act, no)));
      }
      body.append(item);
    }
    dupBox.replaceChildren(el("summary", { text: `Possible duplicates (${list.length})` }), body);
    dupBox.open = open;
  }
  document.addEventListener("cc:ready", loadDuplicates); // shell.js loads after this file
  // 0.2.65: the job page changed the open job in place (the Changed in Joinr choice): redraw the list's row.
  document.addEventListener("cc:job-changed", () => load());

  // ---- start: the remembered filter, else My jobs for a project manager on a live job, else All ----
  async function start() {
    const asked = params.get("filter");
    if (FILTERS.includes(asked)) {
      setFilter(asked, true);
    } else if (savedFilter()) {
      setFilter(savedFilter());
    } else {
      let f = "all";
      try {
        const mineJobs = await api("/api/job-records?mine=1&archived=0");
        if (mineJobs.some((j) => !["complete", "invoiced", "lost", "archived"].includes(j.stage))) f = "mine";
        openedMine = mineJobs;
      } catch (e) { /* All */ }
      setFilter(f);
    }
    const jobs = await load();
    // jobs.html on a wide screen opens your most recent job, else the first in the list. On a phone it is the list.
    if (!onJobPage && !phone.matches && !deletedNote) {
      let target = Number(sget("localStorage", "cc.jobs.last"));
      if (!(Number.isInteger(target) && target > 0) || !(jobs || []).some((j) => j.id === target)) {
        // Not in the list as filtered: check it still exists before opening it.
        try { if (target > 0) await api("/api/job-records/" + target); else target = null; } catch (e) { target = null; }
      }
      if (!target && jobs && jobs[0]) target = jobs[0].id;
      if (target) location.replace("/job.html?id=" + target);
    }
  }
  start();
})();
