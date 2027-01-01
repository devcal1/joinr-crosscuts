// The board on a phone (board exception 12, docs/plans/board-exceptions.md; docs/plans/phone-access-plan.md):
// four whole weeks from this one (or the week picked), Manufacturing then Installing, then To start. View only
// for everyone. It reads the same GET /api/schedule as the board; schedule.js, TV mode, print and the JPG are
// untouched. phoneboard.css shows it below 720 px only.
(function () {
  "use strict";
  const root = document.getElementById("phoneBoard");
  const narrow = window.matchMedia("(max-width: 719.98px)");
  const DAYS = ["mon", "tue", "wed", "thu", "fri", "wknd"];
  const NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri"];
  // The stage names in full where the board has room for a code only (schedule.js STAGE_SHORT).
  const STAGES = { cut_edge: "Cut", kit: "Kitted", assemble: "Assembly", inspect: "Inspected", paint: "Paint", install: "Install", return_visit: "Return visit" };
  const RELOAD_MS = 5 * 60 * 1000;

  let from = null; // the first Monday shown
  let picked = null; // the week asked for with Pick a date
  let data = null; // {weeks: [4], backlog}
  let loadedAt = 0;
  let seq = 0;
  let reading = null; // the week at the top of the screen
  let going = null; // the week a swipe is on its way to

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
    const name = el("h4", "", row.jobName);
    if (STAGES[row.productionStage]) name.append(el("span", "", STAGES[row.productionStage]));
    const days = el("div", "pb-days");
    DAYS.forEach((d, i) => {
      const cell = el("div", dayTone(i, start) + (row.flags && row.flags[d] ? " pb-flag" : ""));
      for (const c of (row.cells && row.cells[d]) || []) cell.append(chip(c));
      if (cell.children.length) {
        cell.setAttribute("role", "group");
        cell.setAttribute("aria-label", i < 5 ? NAMES[i] + " " + num(add(start, i)) : "Weekend");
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
      if (!w[key].length) continue;
      sec.append(el("h3", "", label));
      for (const row of w[key]) sec.append(jobRow(row, w.start));
    }
    if (!w.manufacturing.length && !w.installing.length) sec.append(el("p", "pb-msg", "Nothing on the board."));
    return sec;
  }

  function mark(start) {
    root.querySelectorAll(".pb-jump button").forEach((b) => {
      if (b.dataset.week === start) b.setAttribute("aria-current", "true");
      else b.removeAttribute("aria-current");
    });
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
    const buttons = [now, add(now, 7), ...(from === now ? [add(now, 14), add(now, 21)] : [from, add(from, 7)])];
    for (const w of [...new Set(buttons)]) {
      const b = el("button", "", w === now ? "This week" : w === add(now, 7) ? "Next week" : short(w));
      b.type = "button";
      b.dataset.week = w;
      b.addEventListener("click", () => go(w));
      jump.append(b);
    }
    const start = el("section", "pb-start");
    start.append(el("h2", "", "To start"));
    if (data.backlog.length) {
      const ul = el("ul");
      for (const b of data.backlog) ul.append(el("li", "", b.name));
      start.append(ul);
    } else start.append(el("p", "pb-msg", "No jobs waiting."));
    root.replaceChildren(head(), jump, ...data.weeks.map(weekSection), start);
    placeHeads();
    follow();
  }

  // Under the menu bar, whatever its height (tabs away, one line on the workshop network).
  function placeHeads() {
    const shell = document.getElementById("cc-shell");
    root.style.setProperty("--pb-top", (shell ? Math.round(shell.getBoundingClientRect().height) : 0) + "px");
  }

  // The button of the week being read.
  function follow() {
    if (!data) return;
    const line = (parseFloat(root.style.getPropertyValue("--pb-top")) || 0) + 24;
    let at = data.weeks[0].start;
    for (const w of data.weeks) {
      const sec = document.getElementById("pb-" + w.start);
      if (sec && sec.getBoundingClientRect().top <= line) at = w.start;
    }
    reading = at;
    mark(at);
  }

  function fail(e) {
    if (data) return toast(e.message);
    root.replaceChildren(head(), el("p", "pb-msg", "The board could not be loaded. " + e.message));
  }

  async function load(week) {
    const mine = ++seq;
    const [a, b] = await Promise.all([api("/api/schedule?week=" + week), api("/api/schedule?week=" + add(week, 14))]);
    if (mine !== seq) return false;
    from = week;
    data = { weeks: a.weeks.concat(b.weeks), backlog: a.backlog || [] };
    loadedAt = Date.now();
    render();
    return true;
  }

  // To a week: scroll when it is on the page already, else load four weeks from it.
  async function go(week) {
    const base = week >= monday(today()) && week <= add(monday(today()), 21) ? monday(today()) : week;
    picked = base === monday(today()) ? null : base;
    try {
      if (!data || from !== base) if (!(await load(base))) return;
      const sec = document.getElementById("pb-" + week);
      if (week === from) window.scrollTo(0, 0);
      else if (sec) sec.scrollIntoView();
      reading = week;
      mark(week);
    } catch (e) {
      fail(e);
    }
  }

  // A swipe: the week after the one being read, or the one before, sliding in from that side.
  async function swipe(n) {
    if (!data) return;
    const week = add(going || reading || from, 7 * n);
    going = week;
    await go(week);
    if (going !== week) return; // another swipe followed
    going = null;
    const sec = document.getElementById("pb-" + week);
    if (!sec) return;
    sec.classList.remove("pb-in-next", "pb-in-prev");
    void sec.offsetWidth; // starts the animation again
    sec.classList.add(n > 0 ? "pb-in-next" : "pb-in-prev");
  }

  // Phone width and not TV mode: load, then again every 5 minutes and when the phone is picked back up.
  function wake() {
    if (!narrow.matches || document.hidden || document.body.classList.contains("tv-mode")) return;
    if (Date.now() - loadedAt < RELOAD_MS - 1000) return;
    load(picked || monday(today())).catch(fail);
  }

  root.append(head(), el("p", "pb-msg", "Loading..."));
  swipeSteps(root, swipe);
  wake();
  setInterval(wake, RELOAD_MS);
  document.addEventListener("visibilitychange", wake);
  narrow.addEventListener("change", wake);
  window.addEventListener("resize", placeHeads);
  window.addEventListener("scroll", follow, { passive: true });
  document.addEventListener("cc:ready", placeHeads);
  new MutationObserver(() => { if (data) render(); }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
})();
