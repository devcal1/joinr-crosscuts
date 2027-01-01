// The board on a phone (board exception 12, docs/plans/board-exceptions.md; docs/plans/phone-access-plan.md):
// one whole week at a time, this one first, Manufacturing then Installing, then To start; a swipe or the
// week buttons show the weeks either side (Todd, 2027-01-01). With board.edit, Add job puts a job already in
// Crosscuts on the week and a day opens the staff to tick on or off; everyone else only looks. It reads the same GET /api/schedule as the board; schedule.js, TV mode, print and the JPG are
// untouched. phoneboard.css shows it below 720 px only.
(function () {
  "use strict";
  const root = document.getElementById("phoneBoard");
  const narrow = window.matchMedia("(max-width: 719.98px)");
  const DAYS = ["mon", "tue", "wed", "thu", "fri", "wknd"];
  const NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri"];
  // The stage names in full where the board has room for a code only (schedule.js STAGE_SHORT).
  const STAGES = { cut_edge: "Cut", kit: "Kitted", assemble: "Assembly", inspect: "Inspected", paint: "Paint", install: "Install", return_visit: "Return visit" };
  const LONG = { mon: "Monday", tue: "Tuesday", wed: "Wednesday", thu: "Thursday", fri: "Friday", wknd: "Weekend" };
  const AWAY = { leave: "On leave", sick: "Sick", other: "Away", off: "Day off" };
  const canEdit = () => !!(window.cc && window.cc.can("board.edit"));
  const RELOAD_MS = 5 * 60 * 1000;

  let shown = null; // the Monday of the week on the screen; null until the first load, which shows this week
  let want = null; // the week last asked for, which a slow answer may still be on its way with
  const weeks = new Map(); // Monday -> the week, read so far
  let backlog = [];
  let loadedAt = 0;
  let round = 0; // goes up with each fresh read, so an older answer is dropped

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  // Dates as YYYY-MM-DD, by the calendar only.
  const ms = (s) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10));
  const add = (s, n) => new Date(ms(s) + n * 864e5).toISOString().slice(0, 10);
  const monday = (s) => add(s, -((new Date(ms(s)).getUTCDay() + 6) % 7));
  const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Australia/Sydney" });
  const short = (s) => new Date(ms(s)).toLocaleDateString("en-AU", { day: "numeric", month: "short", timeZone: "UTC" });
  const num = (s) => String(+s.slice(8, 10));
  // "21 to 27 Dec", "28 Dec to 3 Jan"
  function range(a) {
    const b = add(a, 6);
    return (a.slice(0, 7) === b.slice(0, 7) ? num(a) : short(a)) + " to " + short(b);
  }

  function chip(c) {
    const n = el("span", "pb-chip", c.name);
    if (c.away) n.classList.add("pb-away");
    else {
      const pair = hueChip(c);
      n.style.background = pair.bg;
      n.style.color = pair.fg;
    }
    if (c.overDays) n.classList.add("pb-over");
    if (c.away || c.overDays) n.title = c.name + (c.away ? ", away that day" : "") + (c.overDays ? ", over their days this week" : "");
    return n;
  }

  function dayTone(i, start) {
    const t = today();
    const now = i < 5 ? add(start, i) === t : t === add(start, 5) || t === add(start, 6);
    return (i === 5 ? "pb-wknd" : "") + (now ? " pb-now" : "");
  }

  function jobRow(row, start) {
    const box = el("div", "pb-job");
    const edit = canEdit();
    const name = el("h4", "", row.jobName);
    if (STAGES[row.productionStage]) name.append(el("span", "", STAGES[row.productionStage]));
    const days = el("div", "pb-days");
    DAYS.forEach((d, i) => {
      const cell = el(edit ? "button" : "div", dayTone(i, start) + (row.flags && row.flags[d] ? " pb-flag" : ""));
      for (const c of (row.cells && row.cells[d]) || []) cell.append(chip(c));
      if (cell.children.length) {
        cell.setAttribute("role", "group");
        cell.setAttribute("aria-label", i < 5 ? NAMES[i] + " " + num(add(start, i)) : "Weekend");
      }
      if (edit) {
        const on = [...cell.children].map((c) => c.textContent);
        if (!on.length) cell.append(el("span", "pb-plus", "+"));
        cell.type = "button";
        cell.removeAttribute("role");
        cell.setAttribute("aria-label", `${row.jobName}, ${LONG[d]}: ${on.length ? on.join(", ") : "nobody"}. Change the staff`);
        cell.addEventListener("click", () => staffSheet(row.rowId, d, start));
      }
      days.append(cell);
    });
    box.append(name, days);
    return box;
  }

  function weekSection(w, i) {
    const sec = el("section", "pb-week");
    sec.id = "pb-" + w.start;
    const head = el("div", "pb-weekhead");
    const h = el("h2", "", range(w.start));
    const rel = Math.round((ms(w.start) - ms(monday(today()))) / 6048e5);
    if (rel === 0) h.append(el("span", "pb-this", "This week"));
    else if (rel === 1) h.append(el("span", "", "Next week"));
    const days = el("div", "pb-days");
    DAYS.forEach((d, k) => days.append(el("span", dayTone(k, w.start), k < 5 ? NAMES[k] + " " + num(add(w.start, k)) : "Wknd")));
    head.append(h, days);
    sec.append(head);
    for (const [key, label] of [["manufacturing", "Manufacturing"], ["installing", "Installing"]]) {
      if (!w[key].length && !canEdit()) continue;
      const line = el("div", "pb-panel");
      line.append(el("h3", "", label));
      if (canEdit()) {
        const b = el("button", "hs-btn", "Add job");
        b.type = "button";
        b.setAttribute("aria-label", "Add a job to " + label);
        b.addEventListener("click", () => jobSheet(key, label, w.start));
        line.append(b);
      }
      sec.append(line);
      for (const row of w[key]) sec.append(jobRow(row, w.start));
    }
    if (!w.manufacturing.length && !w.installing.length) sec.append(el("p", "pb-msg", "Nothing on the board."));
    return sec;
  }

  // ---- changing the board (board.edit) ----
  // A sheet from the foot of the screen: title, a line under it, the body, then Done.
  function sheet(title, sub) {
    const dlg = el("dialog", "cc-dialog pb-sheet");
    const body = el("div", "pb-sheet-body");
    const msg = el("p", "pb-sheet-msg");
    msg.setAttribute("role", "alert");
    const done = el("button", "hs-btn hs-btn-primary", "Done");
    done.type = "button";
    done.addEventListener("click", () => dlg.close());
    dlg.setAttribute("aria-label", title);
    dlg.append(el("h2", "", title), el("p", "pb-sheet-sub", sub), body, msg, done);
    dlg.addEventListener("click", (e) => { if (e.target === dlg) dlg.close(); });
    dlg.addEventListener("close", () => dlg.remove());
    document.body.append(dlg);
    dlg.showModal();
    return { dlg, body, msg };
  }

  // One change: save it, then draw the board from the server's answer.
  async function change(s, method, url, body) {
    s.msg.textContent = "";
    s.body.querySelectorAll("button").forEach((b) => { b.disabled = true; });
    try {
      await api(url, body ? { method, body: JSON.stringify(body) } : { method });
      await reload();
      return true;
    } catch (e) {
      s.msg.textContent = e.message;
      s.body.querySelectorAll("button").forEach((b) => { b.disabled = false; });
      return false;
    }
  }

  const rowsOf = (w) => w.manufacturing.concat(w.installing);

  // The staff for one job on one day: tap to put on, tap again to take off.
  async function staffSheet(rowId, day, start) {
    const row = () => rowsOf(weeks.get(start) || { manufacturing: [], installing: [] }).find((r) => r.rowId === rowId);
    const s = sheet(row().jobName, day === "wknd" ? "Weekend, " + short(add(start, 5)) + " and " + short(add(start, 6)) : LONG[day] + " " + short(add(start, DAYS.indexOf(day))));
    let workers;
    try {
      workers = (await api("/api/workers")).filter((w) => !w.archived);
    } catch (e) {
      s.msg.textContent = e.message;
      return;
    }
    const draw = () => {
      const r = row();
      if (!r) return s.dlg.close(); // taken off by someone else
      const w = weeks.get(start);
      const awayOf = (p) => ((w.away && w.away[String(p.id)]) || {})[day];
      const list = el("div", "pb-staff");
      for (const p of [...workers.filter((x) => !awayOf(x)), ...workers.filter(awayOf)]) {
        const on = r.cells[day].find((c) => c.workerId === p.id);
        const b = el("button", "hs-btn", p.name);
        b.type = "button";
        b.setAttribute("aria-pressed", String(!!on));
        const days = DAYS.filter((d) => rowsOf(w).some((x) => x.cells[d].some((c) => c.workerId === p.id)));
        const over = !on && p.daysPerWeek && !days.includes(day) && days.length + 1 > p.daysPerWeek;
        const busy = rowsOf(w).filter((x) => x.rowId !== rowId && x.cells[day].some((c) => c.workerId === p.id)).map((x) => x.jobName);
        const why = AWAY[awayOf(p)] || (over ? `Works ${p.daysPerWeek} ${p.daysPerWeek === 1 ? "day" : "days"} a week` : "");
        if (why || busy.length) b.append(el("span", why ? "pb-warn" : "", why || "On " + busy.join(", ")));
        b.addEventListener("click", async () => {
          if (!on && why && !confirm(`${p.name}: ${why.toLowerCase()}. Put them on anyway?`)) return;
          const ok = on ? await change(s, "DELETE", "/api/assignments/" + on.assignmentId) : await change(s, "POST", `/api/rows/${rowId}/assignments`, { day, workerId: p.id });
          if (ok) draw();
        });
        list.append(b);
      }
      if (!workers.length) list.append(el("p", "pb-msg", "No staff on the board yet."));
      s.body.replaceChildren(list);
      // A job with nobody on it can come off again, so a wrong pick is easily undone.
      if (!DAYS.some((d) => r.cells[d].length)) {
        const off = el("button", "hs-btn hs-btn-stop pb-off", "Take this job off the week");
        off.type = "button";
        off.addEventListener("click", async () => { if (await change(s, "DELETE", "/api/rows/" + rowId)) s.dlg.close(); });
        s.body.append(off);
      }
    };
    draw();
  }

  // Add job: the jobs waiting in To start, or a search of the jobs already in Crosscuts. Never makes one.
  function jobSheet(panel, label, start) {
    const s = sheet("Add a job", `${label}, ${range(start)}`);
    const input = el("input", "hs-input");
    input.type = "search";
    input.placeholder = "Search by job, client or address";
    input.setAttribute("aria-label", "Search jobs");
    input.autocomplete = "off";
    const list = el("div", "pb-staff pb-found");
    s.body.append(input, list);
    const show = (jobs, title, none) => {
      list.replaceChildren(el("p", "pb-sheet-sub", jobs.length ? title : none));
      for (const j of jobs) {
        const b = el("button", "hs-btn", j.name);
        b.type = "button";
        const on = rowsOf(weeks.get(start)).some((r) => r.jobId === j.id);
        const sub = [on ? "Already on this week" : "", j.clientName, j.siteAddress].filter(Boolean).join(", ");
        if (sub) b.append(el("span", on ? "pb-warn" : "", sub));
        b.addEventListener("click", async () => {
          if (on && !confirm(`${j.name} is already on this week. Add it again?`)) return;
          if (await change(s, "POST", "/api/rows", { weekStart: start, panel, jobId: j.id })) s.dlg.close();
        });
        list.append(b);
      }
    };
    const waiting = () => show(backlog.map((b) => ({ id: b.jobId, name: b.name })), "Waiting to start", "Type to find a job.");
    let seq = 0;
    let timer = null;
    input.addEventListener("input", () => {
      clearTimeout(timer);
      const mine = ++seq;
      const q = input.value.trim();
      if (!q) return waiting();
      timer = setTimeout(async () => {
        try {
          const d = await api("/api/job-records/search?" + new URLSearchParams({ q, kind: "jobs", limit: "20" }));
          if (mine === seq) show(d.jobs, "Jobs in Crosscuts", "No job matches. New jobs are made on Projects > Jobs first.");
        } catch (e) {
          if (mine === seq) s.msg.textContent = e.message;
        }
      }, 200);
    });
    waiting();
  }

  function head() {
    const top = el("div", "pb-head");
    const pick = el("label", "hs-btn pb-pick", "Pick a date");
    const input = el("input");
    input.type = "date";
    input.setAttribute("aria-label", "Pick a date");
    input.addEventListener("click", () => { try { input.showPicker(); } catch (e) { /* the box itself opens it */ } });
    input.addEventListener("change", () => { if (input.value) go(monday(input.value)); });
    pick.append(input);
    top.append(el("h1", "", "Board"), pick);
    return top;
  }

  function render() {
    const jump = el("div", "pb-jump");
    jump.setAttribute("role", "group");
    jump.setAttribute("aria-label", "Weeks");
    const now = monday(today());
    // This week and next are always here, so a picked date has a way back.
    const near = shown >= now && shown <= add(now, 21);
    const buttons = [now, add(now, 7), ...(near ? [add(now, 14), add(now, 21)] : [shown, add(shown, 7)])];
    for (const w of [...new Set(buttons)]) {
      const b = el("button", "", w === now ? "This week" : w === add(now, 7) ? "Next week" : short(w));
      b.type = "button";
      if (w === shown) b.setAttribute("aria-current", "true");
      b.addEventListener("click", () => go(w));
      jump.append(b);
    }
    const start = el("section", "pb-start");
    start.append(el("h2", "", "To start"));
    if (backlog.length) {
      const ul = el("ul");
      for (const b of backlog) ul.append(el("li", "", b.name));
      start.append(ul);
    } else start.append(el("p", "pb-msg", "No jobs waiting."));
    root.replaceChildren(head(), jump, weekSection(weeks.get(shown)), start);
    placeHeads();
  }

  // Under the menu bar, whatever its height (tabs away, one line on the workshop network).
  function placeHeads() {
    const shell = document.getElementById("cc-shell");
    root.style.setProperty("--pb-top", (shell ? Math.round(shell.getBoundingClientRect().height) : 0) + "px");
  }

  function fail(e) {
    if (shown) return toast(e.message);
    root.replaceChildren(head(), el("p", "pb-msg", "The board could not be loaded. " + e.message));
  }

  // Reads a week and the one after it (one answer holds both).
  async function read(week) {
    const mine = round;
    const d = await api("/api/schedule?week=" + week);
    if (mine !== round) return;
    for (const w of d.weeks) weeks.set(w.start, w);
    backlog = d.backlog || [];
  }

  // Shows a week, sliding in from the side it came from (n: 1 or -1), and reads the ones either side
  // ready for the next swipe.
  async function go(week, n) {
    want = week;
    try {
      if (!weeks.has(week)) await read(week);
      if (want !== week || !weeks.has(week)) return; // moved on meanwhile
      const moved = shown !== week;
      shown = week;
      render();
      if (moved) window.scrollTo(0, 0);
      if (n) document.getElementById("pb-" + week).classList.add(n > 0 ? "pb-in-next" : "pb-in-prev");
      if (!weeks.has(add(week, 7))) read(add(week, 7)).catch(() => {});
      if (!weeks.has(add(week, -7))) read(add(week, -14)).catch(() => {});
    } catch (e) {
      if (want === week) want = shown;
      fail(e);
    }
  }

  const swipe = (n) => { if (want) go(add(want, 7 * n), n); };

  // Everything again from the server, staying on the week being read.
  async function reload() {
    const week = want || monday(today());
    const mine = ++round;
    const d = await api("/api/schedule?week=" + week);
    if (mine !== round) return;
    weeks.clear();
    for (const w of d.weeks) weeks.set(w.start, w);
    backlog = d.backlog || [];
    loadedAt = Date.now();
    await go(want || week);
  }

  // Phone width and not TV mode: load, then again every 5 minutes and when the phone is picked back up.
  function wake() {
    if (!narrow.matches || document.hidden || document.body.classList.contains("tv-mode")) return;
    if (Date.now() - loadedAt < RELOAD_MS - 1000) return;
    reload().catch(fail);
  }

  root.append(head(), el("p", "pb-msg", "Loading..."));
  swipeSteps(root, swipe);
  wake();
  setInterval(wake, RELOAD_MS);
  document.addEventListener("visibilitychange", wake);
  narrow.addEventListener("change", wake);
  window.addEventListener("resize", placeHeads);
  document.addEventListener("cc:ready", () => { if (shown) render(); else placeHeads(); }); // board.edit is known now
  new MutationObserver(() => { if (shown) render(); }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
})();
