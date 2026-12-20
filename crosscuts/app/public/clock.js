// The workshop clock (0.2.62, docs/plans/clock-plan.md): the tablet page. Tap your name, enter your PIN;
// the server decides clock in, clock out or "you didn't clock out last time". Every screen goes back to
// the names after 20 seconds untouched (a confirmation after 5). The screen is kept awake, and after a
// Crosscuts update the page reloads itself while nobody is using it (as the board's TV mode does).
// The rules are the server's (lib/clock.js); user text goes in through textContent.
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const IDLE_MS = 20 * 1000;
  const DONE_MS = 5 * 1000;
  const REFRESH_MS = 30 * 1000;
  const TZ = "Australia/Melbourne";

  let people = [];
  let lunchChoices = [0, 30, 45, 60];
  let screen = "home";
  let loadedVersion = null;
  let idleTimer = null;
  let doneTimer = null;
  let lastTouch = Date.now();
  let wake = null;

  // ---------------------------------------------------------------- helpers

  function el(tag, props, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === "class") n.className = v;
      else if (k === "text") n.textContent = v;
      else if (k === "on") for (const [ev, fn] of Object.entries(v)) n.addEventListener(ev, fn);
      else n.setAttribute(k, v === true ? "" : v);
    }
    for (const c of kids.flat()) if (c != null && c !== false) n.append(c.nodeType ? c : document.createTextNode(String(c)));
    return n;
  }
  function btn(text, cls, onClick, disabled) {
    return el("button", { type: "button", class: "ck-btn" + (cls ? " " + cls : ""), disabled: !!disabled, on: { click: onClick } }, text);
  }
  function hm(min) {
    if (min == null) return "";
    return Math.floor(min / 60) + ":" + String(min % 60).padStart(2, "0");
  }
  function hours(min) {
    return (Math.max(0, min) / 60).toFixed(2);
  }
  function lunchLabel(m) {
    return m === 0 ? "None" : m === 60 ? "1 hour" : m + " min";
  }

  function setTitle(text) { $("ckTitle").textContent = text; }
  function setFoot(left, right) {
    $("ckFootL").textContent = left || "";
    $("ckFootR").textContent = right || "";
  }
  function show(name, ...nodes) {
    screen = name;
    clearTimeout(doneTimer);
    $("ckMain").replaceChildren(...nodes);
    touch();
  }

  // ---------------------------------------------------------------- the API

  async function call(method, url, body) {
    let res;
    try {
      res = await fetch(url, {
        method,
        credentials: "same-origin",
        headers: body ? { "Content-Type": "application/json" } : {},
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (e) {
      throw Object.assign(new Error("Can't reach Crosscuts. Check the tablet's Wi-Fi."), { status: 0 });
    }
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 || (res.status === 403 && (data.mustChangePassword || data.locked))) {
      location.href = "/login.html?next=" + encodeURIComponent("/clock.html");
      throw Object.assign(new Error("Signed out"), { status: res.status });
    }
    if (!res.ok) throw Object.assign(new Error(data.error || "Something went wrong (" + res.status + ")"), { status: res.status, data });
    return data;
  }

  // ---------------------------------------------------------------- the clock and idle

  const fmtTime = new Intl.DateTimeFormat("en-AU", { timeZone: TZ, hour: "numeric", minute: "2-digit", hourCycle: "h23" });
  const fmtDay = new Intl.DateTimeFormat("en-AU", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" });
  const fmtDate = new Intl.DateTimeFormat("en-AU", { timeZone: TZ, weekday: "long", day: "numeric", month: "long" });
  function tick() {
    const now = new Date();
    $("ckClock").textContent = fmtTime.format(now).replace(/^0(?=\d)/, "");
    $("ckDate").textContent = fmtDate.format(now).replace(",", "");
  }

  function touch() {
    lastTouch = Date.now();
    clearTimeout(idleTimer);
    if (screen !== "home") idleTimer = setTimeout(home, IDLE_MS);
  }
  document.addEventListener("pointerdown", touch, true);
  document.addEventListener("keydown", touch, true);

  async function keepAwake() {
    try {
      if (navigator.wakeLock && !wake && document.visibilityState === "visible") {
        wake = await navigator.wakeLock.request("screen");
        wake.addEventListener("release", () => { wake = null; });
      }
    } catch (e) {
      wake = null; // not allowed (no HTTPS) or not supported: the tablet's screen timeout setting covers it
    }
  }
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      keepAwake();
      if (screen === "home") loadPeople();
    }
  });

  // ---------------------------------------------------------------- home: the name tiles

  async function loadPeople() {
    try {
      const d = await call("GET", "/api/clock/people");
      people = d.people || [];
      lunchChoices = d.lunchChoices || lunchChoices;
      if (!loadedVersion) loadedVersion = d.appVersion;
      // After an update: reload, but only on the names, with nobody touching it for 30 seconds.
      if (d.appVersion && loadedVersion && d.appVersion !== loadedVersion && screen === "home" && Date.now() - lastTouch > 30000) {
        location.reload();
        return;
      }
      if (screen === "home") drawHome(d.inCount);
    } catch (e) {
      if (screen === "home") {
        $("ckMain").replaceChildren(el("p", { class: "ck-empty", text: e.message }));
      }
    }
  }

  function drawHome(inCount) {
    setTitle("Tap your name");
    const grid = el("div", { class: "ck-grid", role: "list" });
    for (const p of people) {
      grid.append(el("button", {
        type: "button", role: "listitem", class: "ck-tile is-" + p.status, "aria-label": p.name + ", " + p.text,
        on: { click: () => askPin(p) },
      }, el("b", { text: p.name }), el("span", { text: p.text })));
    }
    if (!people.length) grid.append(el("p", { class: "ck-empty", text: "Nobody is on the pay run yet." }));
    screen = "home";
    clearTimeout(idleTimer);
    clearTimeout(doneTimer);
    $("ckMain").replaceChildren(grid);
    const n = inCount == null ? people.filter((p) => p.status === "in").length : inCount;
    setFoot("Workshop clock · " + n + " in now", "Names in first-name order. Times rounded to the nearest 15 minutes.");
  }

  function home() {
    screen = "home";
    drawHome();
    loadPeople();
  }

  // ---------------------------------------------------------------- PIN

  function askPin(p) {
    let digits = "";
    let busy = false;
    setTitle("");
    const dots = el("div", { class: "ck-dots", "aria-hidden": "true" }, [0, 1, 2, 3].map(() => el("i")));
    const msg = el("p", { class: "ck-msg", role: "alert" });
    const LABELS = { in: "Clocking out", forgot: "Before you clock in", out: "Clocked out today" };
    const label = el("span", { class: "ck-lab", text: LABELS[p.status] || "Clocking in" });
    const who = el("div", { class: "ck-who" }, label, el("b", { text: p.name }), el("span", { text: "Enter your 4-digit PIN." }), dots, msg,
      btn("Not me", "", home),
      el("p", { class: "ck-help" }, "Forgot your PIN? Ask the office to reset it.", el("br"), "Five wrong tries locks your name for 5 minutes."));
    const keys = [];
    function paint() {
      [...dots.children].forEach((d, i) => d.classList.toggle("is-full", i < digits.length));
      keys.forEach((k) => { k.disabled = busy; });
    }
    async function submit() {
      busy = true;
      paint();
      msg.textContent = "Checking...";
      msg.classList.remove("is-bad");
      try {
        const st = await call("POST", "/api/clock/pin", { personId: p.id, pin: digits });
        await afterPin(st);
      } catch (e) {
        busy = false;
        digits = "";
        paint();
        msg.classList.add("is-bad");
        if (e.status === 423) {
          msg.textContent = e.message;
          setTimeout(() => { if (screen === "pin") home(); }, DONE_MS);
        } else if (e.status === 400 && e.data && e.data.triesLeft != null) {
          msg.textContent = "Wrong PIN. " + e.data.triesLeft + (e.data.triesLeft === 1 ? " try" : " tries") + " left.";
        } else {
          msg.textContent = e.message;
        }
      }
    }
    function press(k) {
      if (busy) return;
      if (k === "clear") digits = "";
      else if (k === "back") digits = digits.slice(0, -1);
      else if (digits.length < 4) digits += k;
      msg.textContent = "";
      paint();
      if (digits.length === 4) submit();
    }
    const pad = el("div", { class: "ck-pad" });
    for (const k of ["1", "2", "3", "4", "5", "6", "7", "8", "9", "clear", "0", "back"]) {
      const word = k === "clear" || k === "back";
      const b = el("button", { type: "button", class: "ck-key" + (word ? " is-word" : ""), "aria-label": word ? k : "Digit " + k, on: { click: () => press(k) } }, word ? k : k);
      keys.push(b);
      pad.append(b);
    }
    show("pin", el("div", { class: "ck-pin" }, who, pad));
    setFoot("Goes back to the names after 20 seconds untouched.", "");
  }

  async function afterPin(st) {
    if (st.mode === "in") return clockIn(st.token);
    if (st.mode === "out") return askOut(st);
    if (st.mode === "forgot") return askForgot(st);
    // Already clocked in and out today.
    setTitle("");
    show("done", el("div", { class: "ck-done" },
      el("span", { class: "ck-lab", text: "Already clocked out today" }),
      el("b", { class: "ck-hi", text: st.person.name }),
      el("p", { text: "In " + hm(st.inMin) + ", out " + hm(st.outMin) + (st.lunchMin != null ? ", lunch " + lunchLabel(st.lunchMin).toLowerCase() : "") + "." }),
      el("p", { class: "ck-muted", text: "If that's wrong, tell the office." })));
    backSoon();
  }

  function backSoon() {
    clearTimeout(doneTimer);
    let left = DONE_MS / 1000;
    setFoot("Back to the names in " + left + " seconds.", "");
    const step = () => {
      left -= 1;
      if (left <= 0) return home();
      setFoot("Back to the names in " + left + " second" + (left === 1 ? "" : "s") + ".", "");
      doneTimer = setTimeout(step, 1000);
    };
    doneTimer = setTimeout(step, 1000);
  }

  function greeting(min) {
    return min < 720 ? "Morning" : min < 1020 ? "Afternoon" : "Evening";
  }

  // ---------------------------------------------------------------- clocked in, with Undo

  async function clockIn(token) {
    try {
      showIn(await call("POST", "/api/clock/in", { token }));
    } catch (e) {
      problem(e);
    }
  }

  function showIn(r) {
    setTitle("");
    const undoBtn = btn("Undo", "", async () => {
      undoBtn.disabled = true;
      try {
        await call("POST", "/api/clock/undo", { token: r.undoToken });
        setTitle("");
        show("done", el("div", { class: "ck-done" }, el("span", { class: "ck-lab", text: "Undone" }),
          el("b", { class: "ck-hi", text: r.person.name }), el("p", { text: "Your clock-in is taken back. Tap your name when you're ready." })));
        backSoon();
      } catch (e) {
        problem(e);
      }
    });
    show("done", el("div", { class: "ck-done" },
      el("span", { class: "ck-lab", text: "Clocked in" }),
      el("b", { class: "ck-hi", text: greeting(r.pressedMin) + ", " + r.person.firstName }),
      el("div", { class: "ck-big", text: hm(r.inMin) }),
      el("p", { class: "ck-muted", text: "Pressed at " + hm(r.pressedMin) + ". Counted as " + hm(r.inMin) + " (nearest 15 minutes)." }),
      el("p", { style: "margin-top:26px" }, "Wrong? Tap ", el("b", { text: "Undo" }), " within " + r.undoSeconds + " seconds."),
      el("div", { style: "margin-top:10px" }, undoBtn)));
    backSoon();
    setTimeout(() => { undoBtn.disabled = true; }, r.undoSeconds * 1000);
  }

  // ---------------------------------------------------------------- clock out, with lunch

  function askOut(st) {
    let lunch = null;
    setTitle("");
    const hoursB = el("b", { text: "" });
    const outBtn = btn("Clock out", "is-go is-big", async () => {
      outBtn.disabled = true;
      try {
        showOut(await call("POST", "/api/clock/out", { token: st.token, lunchMin: lunch }));
      } catch (e) {
        problem(e);
      }
    }, true);
    const row = el("div", { class: "ck-row" });
    const choices = lunchChoices.map((m) => {
      const b = btn(lunchLabel(m), "", () => {
        lunch = m;
        choices.forEach((x) => x.classList.toggle("is-on", x === b));
        choices.forEach((x) => x.setAttribute("aria-pressed", x === b ? "true" : "false"));
        hoursB.textContent = hours(st.outMin - st.inMin - m);
        outBtn.disabled = false;
      });
      b.setAttribute("aria-pressed", "false");
      return b;
    });
    row.append(...choices);
    hoursB.textContent = "–";
    const actions = el("div", { class: "ck-actions" }, outBtn, btn("Cancel", "", home));
    if (st.canUndo) {
      actions.append(btn("Undo clock-in", "", async () => {
        try {
          await call("POST", "/api/clock/undo", { token: st.token });
          setTitle("");
          show("done", el("div", { class: "ck-done" }, el("span", { class: "ck-lab", text: "Undone" }),
            el("b", { class: "ck-hi", text: st.person.name }), el("p", { text: "Your clock-in is taken back." })));
          backSoon();
        } catch (e) {
          problem(e);
        }
      }));
    }
    show("out", el("div", { class: "ck-form" },
      el("span", { class: "ck-lab", text: "Clocking out" }),
      el("b", { class: "ck-name", text: st.person.name }),
      el("div", { class: "ck-sum" },
        el("div", {}, el("span", { class: "ck-lab", text: "In" }), el("b", { text: hm(st.inMin) })),
        el("div", {}, el("span", { class: "ck-lab", text: "Out" }), el("b", { text: hm(st.outMin) })),
        el("div", {}, el("span", { class: "ck-lab", text: "Hours, less lunch" }), hoursB)),
      el("span", { class: "ck-lab", text: "How long was your lunch?" }),
      row,
      actions));
    setFoot("Pressed at " + hm(st.nowMin) + ", counted as " + hm(st.outMin) + ". Clock out stays off until a lunch is chosen.", "");
  }

  function showOut(r) {
    setTitle("");
    show("done", el("div", { class: "ck-done" },
      el("span", { class: "ck-lab", text: "Clocked out" }),
      el("b", { class: "ck-hi", text: "See you, " + r.person.firstName }),
      el("div", { class: "ck-big", text: hm(r.outMin) }),
      el("p", { class: "ck-muted", text: "Pressed at " + hm(r.pressedMin) + ". Counted as " + hm(r.outMin) + " (nearest 15 minutes)." }),
      el("p", { text: "In " + hm(r.inMin) + ", out " + hm(r.outMin) + ", lunch " + lunchLabel(r.lunchMin).toLowerCase() + ": " + hours(r.workedMin) + " hours." })));
    backSoon();
  }

  // ---------------------------------------------------------------- forgot to clock out

  function askForgot(st) {
    const f = st.forgot;
    let finish = null;
    let lunch = null;
    setTitle("");
    const save = btn("Save and clock in", "is-go is-big", async () => {
      save.disabled = true;
      try {
        showIn(await call("POST", "/api/clock/forgot", { token: st.token, finishMin: finish, lunchMin: lunch }));
      } catch (e) {
        problem(e);
      }
    }, true);
    const skip = btn("Skip, office will fix", "", async () => {
      skip.disabled = true;
      try {
        showIn(await call("POST", "/api/clock/forgot", { token: st.token, skip: true }));
      } catch (e) {
        problem(e);
      }
    });
    const ready = () => { save.disabled = finish == null || lunch == null; };
    const finishRow = el("div", { class: "ck-row is-tight" });
    const otherBox = el("div", { class: "ck-other", hidden: true });
    const allFinish = [];
    function pickFinish(m, b) {
      finish = m;
      allFinish.forEach((x) => x.classList.toggle("is-on", x === b));
      ready();
    }
    const quick = [870, 900, 930, 960, 990].filter((m) => m > f.inMin);
    for (const m of quick) {
      const b = btn(hm(m), "", () => { otherBox.hidden = true; pickFinish(m, b); });
      allFinish.push(b);
      finishRow.append(b);
    }
    // Other time: an hour, then the minutes.
    let otherHour = null;
    const hourRow = el("div", { class: "ck-row is-tight" });
    const minRow = el("div", { class: "ck-row is-tight" });
    const hourBtns = [];
    for (let h = Math.max(6, Math.floor(f.inMin / 60)); h <= 21; h++) {
      const b = btn(String(h), "", () => {
        otherHour = h;
        hourBtns.forEach((x) => x.classList.toggle("is-on", x === b));
        drawMins();
      });
      hourBtns.push(b);
      hourRow.append(b);
    }
    function drawMins() {
      minRow.replaceChildren();
      for (const mm of [0, 15, 30, 45]) {
        const m = otherHour * 60 + mm;
        const b = btn(hm(m), "", () => pickFinish(m, b), m <= f.inMin);
        allFinish.push(b);
        minRow.append(b);
      }
    }
    otherBox.append(hourRow, minRow);
    const other = btn("Other time", "", () => {
      otherBox.hidden = false;
      allFinish.forEach((x) => x.classList.remove("is-on"));
      finish = null;
      ready();
    });
    finishRow.append(other);
    const lunchRow = el("div", { class: "ck-row is-tight" });
    const lunchBtns = lunchChoices.map((m) => {
      const b = btn(lunchLabel(m), "", () => {
        lunch = m;
        lunchBtns.forEach((x) => x.classList.toggle("is-on", x === b));
        ready();
      });
      return b;
    });
    lunchRow.append(...lunchBtns);
    show("forgot", el("div", { class: "ck-form" },
      el("span", { class: "ck-lab", text: "Before you clock in" }),
      el("b", { class: "ck-name", text: st.person.name }),
      el("div", { class: "ck-note", text: "You didn't clock out " + (f.day === "Yesterday" ? "yesterday (" + f.weekday : "on " + fmtDay.format(new Date(f.date + "T12:00:00Z")).replace(",", "") + " (") + (f.day === "Yesterday" ? ", in" : "in") + " at " + hm(f.inMin) + "). What time did you finish?" }),
      el("span", { class: "ck-lab", text: "Finished at" }),
      finishRow, otherBox,
      el("span", { class: "ck-lab", text: "Lunch" }),
      lunchRow,
      el("div", { class: "ck-actions" }, save, skip)));
    setFoot("Either way the day stays flagged for Accounts to check.", "");
  }

  // ---------------------------------------------------------------- problems

  function problem(e) {
    setTitle("");
    show("done", el("div", { class: "ck-done" },
      el("span", { class: "ck-lab ck-orange", text: "Not done" }),
      el("p", { style: "font-size:26px;color:inherit", text: e.message }),
      el("p", { class: "ck-muted", text: "Nothing was changed. Tap your name to try again, or tell the office." })));
    backSoon();
  }

  // ---------------------------------------------------------------- start

  tick();
  setInterval(tick, 1000);
  keepAwake();
  home();
  setInterval(() => { if (screen === "home") loadPeople(); }, REFRESH_MS);
})();
