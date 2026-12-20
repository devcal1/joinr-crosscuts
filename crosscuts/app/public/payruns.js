// Pay runs (payruns.html): this fortnight and next, the list of pay runs, who is on the pay run,
// the public holidays and the pay rules. Talks to /api/payruns (routes/payruns.js,
// docs/plans/m8-contracts.md sections 6 and 8.1). Hours are integer minutes on the wire; they are
// shown and parsed only through PayMaths (public/paymaths.js).
(function () {
  "use strict";

  const PM = window.PayMaths;
  const API = "/api/payruns";
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

  // Permissions come from the shell. Without it, act as view-only: the server enforces
  // everything regardless.
  function can(key) {
    return window.cc && typeof window.cc.can === "function" ? !!window.cc.can(key) : false;
  }
  const canEdit = () => can("invoices.edit");

  // --- helpers ---------------------------------------------------------------------
  function el(tag, props, ...kids) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === "class") node.className = v;
      else if (k === "text") node.textContent = v;
      else if (v === true) node.setAttribute(k, "");
      else if (v !== false && v != null) node.setAttribute(k, v);
    }
    for (const kid of kids) if (kid != null) node.append(kid);
    return node;
  }
  const $ = (id) => document.getElementById(id);

  function parseISO(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || "");
    return m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : null;
  }
  // '3 Nov 2026'
  function fmtDate(s) {
    const d = parseISO(s);
    return d ? `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}` : "";
  }
  function weekdayOf(s) {
    const d = parseISO(s);
    return d ? WEEKDAYS[d.getUTCDay()] : "";
  }
  // Today's date in Sydney, YYYY-MM-DD (en-CA formats as ISO).
  function todayISO() {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Australia/Sydney",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
  }

  // --- the setup folds (0.2.60) ----------------------------------------------------------------
  // Each is shut on load with its key fact in the summary. It opens itself when its part couldn't
  // load, and when the address names something inside it (#hol-h, #rulesFold).
  function foldFact(id, text) {
    $(id).textContent = text;
  }
  function foldFailed(foldId, factId) {
    foldFact(factId, "Couldn't load");
    $(foldId).open = true;
  }
  function openFromAddress() {
    const at = location.hash.length > 1 ? $(location.hash.slice(1)) : null;
    const fold = at && at.closest("details.py-fold");
    if (!fold) return;
    fold.open = true;
    at.scrollIntoView({ block: "start" });
  }

  function showError(e) {
    toast(`Error: ${e && e.message ? e.message : e}`);
  }

  // --- state -----------------------------------------------------------------------------
  let overview = null; // GET /api/payruns
  let people = [];
  let holidays = [];
  let settings = null;
  let peopleSeq = 0;
  let holSeq = 0;
  const dlg = $("dlg");

  // --- this fortnight and next -------------------------------------------------------------
  function runFor(f, runs) {
    if (!f) return null;
    if (f.payRunId != null) return runs.find((r) => r.id === f.payRunId) || { id: f.payRunId };
    return runs.find((r) => r.startDate === f.startDate) || null;
  }

  // The fortnight objects from GET /. If the server leaves them out, they are worked out here from
  // the anchor and today's Sydney date (the same rule as lib/payroll.js currentStart).
  function fortnights(data) {
    if (data.current && data.next) return [data.current, data.next];
    const anchor = data.rules && data.rules.anchor;
    if (!anchor) return [];
    const start = PM.fortnightStartFor(todayISO(), anchor);
    return [start, PM.addDays(start, 14)].map((s) => ({
      startDate: s,
      endDate: PM.endOf(s),
      label: PM.fortnightLabel(s),
      payRunId: null,
    }));
  }

  // [state, sentence]: state drives the card's edge colour.
  function runStatus(run) {
    if (!run) return ["none", "Not started"];
    if (run.status === "finalised") {
      return run.myobEnteredDate ? ["myob", "Entered in MYOB"] : ["final", "Finalised"];
    }
    if (run.timesheetCount == null) return ["open", "Open"];
    return ["open", `Open: ${run.enteredCount || 0} of ${run.timesheetCount} typed in`];
  }

  function printHref(start, what) {
    return `/payprint.html?start=${encodeURIComponent(start)}&what=${what}`;
  }

  function renderFortnights() {
    const box = $("fortnights");
    box.replaceChildren();
    const runs = overview.payRuns || [];
    const titles = ["This fortnight", "Next fortnight"];
    fortnights(overview).forEach((f, i) => {
      const run = runFor(f, runs);
      const [state, sentence] = runStatus(run);
      const headId = `fn-${i}`;
      const card = el("article", { class: `py-card py-st-${state}`, "aria-labelledby": headId });
      card.append(
        el("span", { class: "hs-label", text: titles[i] }),
        el("h3", { class: "py-card-title", id: headId, text: f.label || PM.fortnightLabel(f.startDate) }),
        el("p", { class: "py-card-status", text: sentence })
      );
      const acts = el("div", { class: "py-card-acts" });
      if (run && run.id != null) {
        acts.append(el("a", { class: "hs-btn hs-btn-primary", href: `/payrun.html?id=${run.id}`, text: "Open" }));
      } else if (canEdit()) {
        const start = el("button", { type: "button", class: "hs-btn hs-btn-primary", text: "Start pay run" });
        start.addEventListener("click", () => startRun(f, start));
        acts.append(start);
      }
      acts.append(
        el("a", { class: "hs-btn", href: printHref(f.startDate, "sheets"), text: "Print timesheets" }),
        el("a", { class: "hs-btn", href: printHref(f.startDate, "overtime"), text: "Print overtime log" })
      );
      card.append(acts);
      box.append(card);
    });
    if (!box.children.length) box.append(el("p", { class: "py-loading", text: "The fortnight start isn't set." }));
  }

  async function startRun(f, btn) {
    btn.disabled = true;
    try {
      const run = await api(API, { method: "POST", body: JSON.stringify({ startDate: f.startDate }) });
      toast("Pay run started");
      location.href = `/payrun.html?id=${run.id}`;
    } catch (e) {
      btn.disabled = false;
      showError(e);
      loadOverview();
    }
  }

  // --- the pay runs table ------------------------------------------------------------------
  const BADGE = {
    open: ["hs-badge-check", "Open"],
    final: ["hs-badge-na", "Finalised"],
    myob: ["hs-badge-teal", "Entered in MYOB"],
  };

  function lateText(o) {
    const d = parseISO(o.reviewDate);
    return `Review overdue since ${weekdayOf(o.reviewDate)} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}: ${o.left} of ${o.sheets} sheets to tick`;
  }

  function renderRuns() {
    const runs = overview.payRuns || [];
    const tbody = $("runs");
    tbody.replaceChildren();
    for (const r of runs) {
      const state = r.status === "finalised" ? (r.myobEnteredDate ? "myob" : "final") : "open";
      const [cls, text] = BADGE[state];
      const badge = el("span", { class: `hs-badge ${cls}`, text });
      // Worked out by the server with the Dashboard's own rule (lib/routines.js).
      const late = overview.overdueReview && overview.overdueReview.payRunId === r.id ? overview.overdueReview : null;
      if (state === "myob") badge.title = `Entered in MYOB ${fmtDate(r.myobEnteredDate)}`;
      tbody.append(
        el(
          "tr",
          {},
          el("td", { class: "py-fn", "data-label": "Fortnight" },
            el("a", { href: `/payrun.html?id=${r.id}`, text: r.label || PM.fortnightLabel(r.startDate) })),
          el("td", { "data-label": "Status" }, badge, late && el("span", { class: "py-late", text: lateText(late) })),
          el("td", { class: "num", "data-label": "Typed in", text: `${r.enteredCount || 0} of ${r.timesheetCount || 0}` })
        )
      );
    }
    $("runsCount").textContent = runs.length ? `${runs.length} ${runs.length === 1 ? "pay run" : "pay runs"}` : "";
    const empty = $("runsEmpty");
    empty.hidden = runs.length > 0;
    empty.textContent = canEdit()
      ? "No pay runs yet. Start this fortnight's above."
      : "No pay runs yet.";
    tbody.closest("table").hidden = runs.length === 0;
  }

  async function loadOverview() {
    try {
      overview = await api(API);
      renderFortnights();
      renderRuns();
    } catch (e) {
      $("fortnights").replaceChildren(el("p", { class: "py-loading", text: `Couldn't load the pay runs: ${e.message}` }));
      showError(e);
    }
  }

  // --- who's on the pay run ------------------------------------------------------------------
  function renderPeople() {
    const edit = canEdit();
    const tbody = $("people");
    tbody.replaceChildren();
    for (const p of people) {
      const worker = p.kind === "worker";
      const name = el("td", { class: "py-name", "data-label": "Name" }, el("span", { text: p.name }));
      // The board name under a pay name that differs (a nickname, or no surname yet).
      if (worker && p.surname && p.baseName !== p.firstName) name.append(el("span", { class: "py-muted py-board", text: `Board: ${p.baseName}` }));
      else if (!p.surname) name.append(el("span", { class: "py-muted py-board", text: "No surname yet" }));
      if (p.archived) name.append(el("span", { class: "hs-badge hs-badge-na py-tag", text: p.mergedInto ? "Merged" : "Removed" }));

      const on = el("td", { class: "py-on", "data-label": "On the pay run" });
      if (edit && !p.archived) {
        const box = el("input", { type: "checkbox", "aria-label": `${p.name} is on the pay run`, "data-person": personKey(p), "data-act": "on" });
        box.checked = !!p.onPayRun;
        const word = el("span", { text: p.onPayRun ? "Yes" : "No" });
        box.addEventListener("change", () => {
          word.textContent = box.checked ? "Yes" : "No";
          setOnPayRun(p, box);
        });
        on.append(el("label", { class: "py-check" }, box, word));
      } else {
        on.append(el("span", { class: p.onPayRun && !p.archived ? "" : "py-muted", text: p.onPayRun && !p.archived ? "Yes" : "No" }));
      }

      const kind = el("td", { class: "py-kind", "data-label": "Kind" });
      if (worker) kind.append(el("span", { class: "py-muted", text: "Board worker" }));
      else kind.append(el("span", { class: "hs-badge hs-badge-na", text: "Pay only" }));

      const acts = el("td", { class: "py-acts" });
      if (edit && !p.archived) {
        const pn = el("button", { type: "button", class: "hs-btn", text: "Pay name", "data-person": personKey(p), "data-act": "payname" });
        pn.setAttribute("aria-label", `Pay name for ${p.name}`);
        pn.addEventListener("click", () => openPayName(p));
        acts.append(pn);
      }
      if (edit && !worker) {
        if (p.archived && p.mergedInto) {
          // 0.2.34: a file merged into another one can't come back.
        } else if (p.archived) {
          const back = el("button", { type: "button", class: "hs-btn", text: "Restore", "data-person": personKey(p), "data-act": "restore" });
          back.setAttribute("aria-label", `Restore ${p.name}`);
          back.addEventListener("click", () => restorePerson(p, back));
          acts.append(back);
        } else {
          const ren = el("button", { type: "button", class: "hs-btn", text: "Rename", "data-person": personKey(p), "data-act": "rename" });
          ren.setAttribute("aria-label", `Rename ${p.name}`);
          ren.addEventListener("click", () => openRename(p));
          const rm = el("button", { type: "button", class: "hs-btn hs-btn-stop", text: "Remove", "data-person": personKey(p), "data-act": "remove" });
          rm.setAttribute("aria-label", `Remove ${p.name}`);
          rm.addEventListener("click", () => openRemovePerson(p));
          acts.append(ren, rm);
        }
      }
      tbody.append(el("tr", { class: p.archived ? "py-removed" : "" }, name, on, kind, acts));
    }
    const active = people.filter((p) => !p.archived);
    const onRun = active.filter((p) => p.onPayRun).length;
    foldFact("peopleCount", people.length ? `${onRun} of ${active.length} ${active.length === 1 ? "person" : "people"}` : "Nobody yet");
    const empty = $("peopleEmpty");
    empty.hidden = people.length > 0;
    empty.textContent = edit
      ? "Nobody yet. People appear here once they are added on Admin > Employees."
      : "Nobody yet.";
    tbody.closest("table").hidden = people.length === 0;
  }

  async function loadPeople() {
    const seq = ++peopleSeq;
    try {
      const all = $("showRemoved").checked ? "?all=1" : "";
      const d = await api(`${API}/people${all}`);
      if (seq !== peopleSeq) return;
      people = d.people || [];
      renderPeople();
    } catch (e) {
      if (seq !== peopleSeq) return;
      const empty = $("peopleEmpty");
      empty.hidden = false;
      empty.textContent = `Couldn't load the people: ${e.message}`;
      $("people").closest("table").hidden = true;
      foldFailed("peopleFold", "peopleCount");
      showError(e);
    }
  }

  function personKey(p) {
    return p.kind === "worker" ? `w${p.workerId}` : `p${p.id}`;
  }

  // After the list is drawn again, focus the person's control (`acts` in order of preference), or
  // Add person (or the section heading) when they have gone from the list.
  function focusPerson(p, ...acts) {
    for (const act of acts) {
      const node = $("people").querySelector(`[data-person="${personKey(p)}"][data-act="${act}"]`);
      if (node && !node.disabled) return node.focus();
    }
    const add = $("addPerson");
    if (!add.hidden) return add.focus();
    const head = $("people-h");
    head.tabIndex = -1;
    head.focus();
  }

  function personUrl(p) {
    return p.kind === "worker" ? `${API}/people/worker/${p.workerId}` : `${API}/people/${p.id}`;
  }

  async function setOnPayRun(p, box) {
    const want = box.checked;
    box.disabled = true;
    try {
      const method = p.kind === "worker" ? "PUT" : "PATCH";
      await api(personUrl(p), { method, body: JSON.stringify({ onPayRun: want }) });
      toast(want ? `${p.name} is on the pay run` : `${p.name} is off the pay run`);
    } catch (e) {
      showError(e);
    }
    await loadPeople();
    focusPerson(p, "on");
  }

  async function restorePerson(p, btn) {
    btn.disabled = true;
    try {
      await api(personUrl(p), { method: "PATCH", body: JSON.stringify({ archived: false }) });
      toast(`${p.name} restored`);
    } catch (e) {
      showError(e);
    }
    await loadPeople();
    focusPerson(p, "rename", "restore");
  }

  // --- public holidays ---------------------------------------------------------------------
  // From the current fortnight's start (so a holiday earlier this fortnight still shows), or the
  // last year with Show past.
  function holRange() {
    const today = todayISO();
    const cur = overview && fortnights(overview)[0];
    const from = cur && cur.startDate < today ? cur.startDate : today;
    return { from: $("showPast").checked ? PM.addDays(today, -365) : from, to: PM.addDays(today, 365) };
  }

  // 'Next: Christmas Day, Fri 25 Dec 2026 · 9 days in the next 12 months', whatever Show past says.
  function holidayFact(today) {
    const ahead = holidays.filter((h) => h.date >= today);
    if (!ahead.length) return "None in the next 12 months";
    const h = ahead[0];
    const days = `${ahead.length} ${ahead.length === 1 ? "day" : "days"} in the next 12 months`;
    return `${h.date === today ? "Today" : "Next"}: ${h.name}, ${h.weekday || weekdayOf(h.date)} ${fmtDate(h.date)} · ${days}`;
  }

  function renderHolidays() {
    const edit = canEdit();
    const today = todayISO();
    const tbody = $("hols");
    tbody.replaceChildren();
    for (const h of holidays) {
      const past = h.date < today;
      const acts = el("td", { class: "py-acts" });
      if (edit) {
        const rm = el("button", { type: "button", class: "hs-btn hs-btn-stop", text: "Remove" });
        rm.setAttribute("aria-label", `Remove ${h.name}, ${fmtDate(h.date)}`);
        rm.addEventListener("click", () => openRemoveHoliday(h));
        acts.append(rm);
      }
      tbody.append(
        el(
          "tr",
          { class: past ? "py-past" : "" },
          el("td", { class: "py-when", "data-label": "Date", text: fmtDate(h.date) }),
          el("td", { class: "py-day", "data-label": "Day", text: h.weekday || weekdayOf(h.date) }),
          el("td", { class: "py-holname", "data-label": "Name", text: h.name }),
          acts
        )
      );
    }
    foldFact("holFact", holidayFact(today));
    $("holCount").textContent = holidays.length ? `${holidays.length} ${holidays.length === 1 ? "day" : "days"}` : "";
    const empty = $("holsEmpty");
    empty.hidden = holidays.length > 0;
    empty.textContent = $("showPast").checked
      ? "No public holidays in the last year or the next 12 months."
      : "No public holidays in the next 12 months.";
    tbody.closest("table").hidden = holidays.length === 0;
  }

  async function loadHolidays() {
    const seq = ++holSeq;
    try {
      const { from, to } = holRange();
      const d = await api(`${API}/holidays?from=${from}&to=${to}`);
      if (seq !== holSeq) return;
      holidays = d.holidays || [];
      renderHolidays();
    } catch (e) {
      if (seq !== holSeq) return;
      const empty = $("holsEmpty");
      empty.hidden = false;
      empty.textContent = `Couldn't load the public holidays: ${e.message}`;
      $("hols").closest("table").hidden = true;
      foldFailed("holFold", "holFact");
      showError(e);
    }
  }

  // --- pay rules ---------------------------------------------------------------------------
  const RULE_FIELDS = [
    ["rMonThu", "ordinaryMonThuMin", "Ordinary hours Mon–Thu"],
    ["rFri", "ordinaryFriMin", "Ordinary hours Fri"],
    ["rOt", "otBandMin", "Overtime hours before double time"],
  ];

  function renderSettings() {
    const edit = canEdit();
    for (const [id, key] of RULE_FIELDS) {
      const inp = $(id);
      inp.value = PM.hours(settings[key]);
      inp.readOnly = !edit;
    }
    const anchor = $("rAnchor");
    anchor.value = settings.anchor || "";
    const why = $("anchorWhy");
    if (settings.anchorLocked) {
      anchor.disabled = true;
      why.hidden = false;
      why.textContent = "Locked: a pay run exists, so the fortnight start can't change.";
    } else {
      anchor.disabled = false;
      anchor.readOnly = !edit;
      why.hidden = true;
      why.textContent = "";
    }
    $("rulesSave").hidden = !edit;
    $("rulesErr").textContent = "";
    const h = (key) => `${PM.hours(settings[key])} h`;
    foldFact("rulesFact", `${h("ordinaryMonThuMin")} Mon–Thu, ${h("ordinaryFriMin")} Fri, ${h("otBandMin")} overtime before double time`);
  }

  async function loadSettings() {
    try {
      settings = await api(`${API}/settings`);
      renderSettings();
    } catch (e) {
      $("rulesErr").textContent = `Couldn't load the pay rules: ${e.message}`;
      foldFailed("rulesFold", "rulesFact");
      showError(e);
    }
  }

  // The changed fields, as minutes and a date. Throws a sentence when something won't do.
  function rulesBody() {
    const body = {};
    for (const [id, key, label] of RULE_FIELDS) {
      const inp = $(id);
      const min = PM.parseHours(inp.value);
      if (min == null || Number.isNaN(min)) {
        inp.focus();
        throw new Error(`${label}: type hours, like 8 or 7.5`);
      }
      if (min > 720) {
        inp.focus();
        throw new Error(`${label}: at most 12 hours`);
      }
      if (min !== settings[key]) body[key] = min;
    }
    const anchor = $("rAnchor");
    if (!settings.anchorLocked && anchor.value !== settings.anchor) {
      if (!anchor.value || !parseISO(anchor.value)) {
        anchor.focus();
        throw new Error("Pick the fortnight start date");
      }
      if (PM.dayKeyOf(anchor.value) !== "mon") {
        anchor.focus();
        throw new Error("The fortnight must start on a Monday");
      }
      body.anchor = anchor.value;
    }
    return body;
  }

  async function saveRules(ev) {
    ev.preventDefault();
    if (!canEdit() || !settings) return;
    const err = $("rulesErr");
    const btn = $("rulesSave");
    err.textContent = "";
    let body;
    try {
      body = rulesBody();
    } catch (e) {
      err.textContent = e.message;
      return;
    }
    if (!Object.keys(body).length) {
      renderSettings();
      toast("Nothing to save");
      return;
    }
    btn.disabled = true;
    try {
      settings = await api(`${API}/settings`, { method: "PUT", body: JSON.stringify(body) });
      renderSettings();
      toast("Pay rules saved");
      if (body.anchor) loadOverview();
    } catch (e) {
      err.textContent = e.message;
      showError(e);
    } finally {
      btn.disabled = false;
    }
  }

  // --- dialogs -------------------------------------------------------------------------------
  function errorLine() {
    return el("p", { class: "cc-dialog-error", role: "alert" });
  }
  function closeBtn(text) {
    const b = el("button", { type: "button", class: "hs-btn hs-btn-quiet", text: text || "Cancel" });
    b.addEventListener("click", () => dlg.close());
    return b;
  }
  function field(label, node) {
    return el("div", { class: "cc-field" }, el("label", { class: "cc-field-label", for: node.id, text: label }), node);
  }
  function textInput(id, value, max) {
    const n = el("input", { id, class: "hs-input", type: "text", autocomplete: "off", maxlength: String(max) });
    n.value = value || "";
    return n;
  }

  // Runs `fn` with the dialog's buttons disabled; a failure shows in the dialog's error line (a
  // toast would sit behind the modal's backdrop).
  async function busy(root, errEl, fn) {
    const btns = [...root.querySelectorAll("button, input")];
    const was = btns.map((b) => b.disabled);
    btns.forEach((b) => (b.disabled = true));
    errEl.textContent = "";
    try {
      await fn();
    } catch (e) {
      errEl.textContent = e.message;
      btns.forEach((b, i) => (b.disabled = was[i]));
      const first = root.querySelector("input:not([disabled])");
      if (first) first.focus();
      return;
    }
    btns.forEach((b, i) => (b.disabled = was[i]));
  }

  // A small form dialog: title, optional note, fields, an action button. `run` gets nothing and
  // throws a sentence on failure; on success the dialog closes, then `after` runs (to place focus).
  function formDialog({ title, note, fields, action, actionClass, run, focus, after }) {
    const root = el("form", { class: "cc-dialog-form", method: "dialog", novalidate: true });
    root.append(el("h2", { class: "cc-dialog-title", id: "dlgTitle", text: title }));
    if (note) root.append(el("p", { class: "cc-dialog-note", text: note }));
    for (const f of fields || []) root.append(f);
    const err = errorLine();
    const go = el("button", { type: "submit", class: `hs-btn ${actionClass || "hs-btn-primary"}`, text: action });
    root.append(err, el("div", { class: "cc-dialog-actions" }, closeBtn(), go));
    root.addEventListener("submit", (ev) => {
      ev.preventDefault();
      busy(root, err, async () => {
        await run();
        dlg.close();
        if (after) await after();
      });
    });
    dlg.replaceChildren(root);
    if (!dlg.open) dlg.showModal();
    (focus || go).focus();
  }

  function cleanName(text, max, what) {
    const s = String(text || "").trim();
    if (!s) throw new Error(`Type ${what}`);
    if (s.length > max) throw new Error(`Keep ${what} to ${max} characters`);
    return s;
  }

  // 0.2.34 (docs/plans/employee-merge-plan.md): Add person brings back a current employee who was taken
  // off the pay run. New people are added on Admin > Employees only.
  function openAddPerson() {
    const off = people.filter((p) => !p.archived && !p.onPayRun);
    const pick = el("select", { id: "dpPerson", class: "hs-input" });
    pick.append(el("option", { value: "", text: off.length ? "Pick a person" : "Everyone current is on the pay run" }));
    for (const p of off) pick.append(el("option", { value: personKey(p), text: p.name }));
    const link = el("p", { class: "cc-dialog-note" }, document.createTextNode("New people are added on "), el("a", { href: "/employees.html", text: "Admin > Employees" }), document.createTextNode("."));
    formDialog({
      title: "Add person",
      note: "Puts someone back on the pay run who was taken off it.",
      fields: [field("Person", pick), link],
      action: "Add person",
      focus: pick,
      run: async () => {
        const p = off.find((x) => personKey(x) === pick.value);
        if (!p) throw new Error("Pick a person");
        const body = p.kind === "worker" ? { workerId: p.workerId } : { personId: p.id };
        await api(`${API}/people`, { method: "POST", body: JSON.stringify(body) });
        toast(`${p.name} is on the pay run`);
        loadPeople();
      },
    });
  }

  function openRename(p) {
    const name = textInput("dpRename", p.baseName, 100);
    formDialog({
      title: "Rename",
      note: "Sheets already in a pay run keep the name they were started with until it is finalised.",
      fields: [field("Name", name)],
      action: "Save name",
      focus: name,
      run: async () => {
        const n = cleanName(name.value, 100, "a name");
        if (n === p.baseName) return;
        await api(personUrl(p), { method: "PATCH", body: JSON.stringify({ name: n }) });
        toast("Renamed");
      },
      after: async () => {
        await loadPeople();
        focusPerson(p, "rename");
      },
    });
    name.select();
  }

  // Pay first name and surname (0.2.11): pay runs list people as "SURNAME, Firstname". The board
  // keeps its own name; an empty first name falls back to it.
  function openPayName(p) {
    const first = textInput("dpFirst", p.firstName, 100);
    const sur = textInput("dpSurname", p.surname, 100);
    first.placeholder = p.baseName;
    formDialog({
      title: "Pay name",
      note: `Pay runs show "SURNAME, Firstname". Leave the first name empty to use "${p.baseName}". The board name doesn't change.`,
      fields: [field("First name", first), field("Surname", sur)],
      action: "Save name",
      focus: p.surname ? first : sur,
      run: async () => {
        const body = { firstName: first.value.trim(), surname: sur.value.trim() };
        if (body.firstName === p.firstName && body.surname === p.surname) return;
        await api(personUrl(p), { method: p.kind === "worker" ? "PUT" : "PATCH", body: JSON.stringify(body) });
        toast("Pay name saved");
      },
      after: async () => {
        await loadPeople();
        focusPerson(p, "payname");
      },
    });
  }

  function openRemovePerson(p) {
    formDialog({
      title: `Remove ${p.name}?`,
      note: "They come off the list and off pay runs started from now on. Their sheets in past pay runs stay. Show removed people brings them back.",
      action: "Remove",
      actionClass: "hs-btn-stop",
      run: async () => {
        await api(personUrl(p), { method: "PATCH", body: JSON.stringify({ archived: true }) });
        toast(`${p.name} removed`);
      },
      after: async () => {
        await loadPeople();
        focusPerson(p, "restore");
      },
    });
  }

  function openAddHoliday() {
    const date = el("input", { id: "dhDate", class: "hs-input", type: "date" });
    const name = textInput("dhName", "", 80);
    formDialog({
      title: "Add holiday",
      note: "A public holiday on a weekday is suggested as P HOL hours on every timesheet that day.",
      fields: [el("div", { class: "py-two" }, field("Date", date), field("Name", name))],
      action: "Add holiday",
      focus: date,
      run: async () => {
        if (!date.value || !parseISO(date.value)) throw new Error("Pick a date");
        const n = cleanName(name.value, 80, "the holiday's name");
        await api(`${API}/holidays`, { method: "POST", body: JSON.stringify({ date: date.value, name: n }) });
        toast("Holiday added");
        loadHolidays();
      },
    });
  }

  function openRemoveHoliday(h) {
    formDialog({
      title: "Remove this public holiday?",
      note: `${h.name}, ${h.weekday || weekdayOf(h.date)} ${fmtDate(h.date)}. Sheets already saved keep what was typed.`,
      action: "Remove holiday",
      actionClass: "hs-btn-stop",
      run: async () => {
        await api(`${API}/holidays/${encodeURIComponent(h.date)}`, { method: "DELETE" });
        toast("Holiday removed");
        loadHolidays();
      },
    });
  }

  // --- start-up ------------------------------------------------------------------------------
  function applyAccess() {
    const edit = canEdit();
    $("addPerson").hidden = !edit;
    $("addHoliday").hidden = !edit;
    $("rulesSave").hidden = !edit;
    $("viewOnly").hidden = edit;
    $("addDayNote").hidden = !can("users.admin");
  }

  async function boot() {
    if (window.cc && window.cc.ready) await window.cc.ready;
    applyAccess();
    $("addPerson").addEventListener("click", openAddPerson);
    $("addHoliday").addEventListener("click", openAddHoliday);
    $("addDayNote").addEventListener("click", function () { window.DayNote.open({}); });
    $("showRemoved").addEventListener("change", loadPeople);
    $("showPast").addEventListener("change", loadHolidays);
    $("rulesForm").addEventListener("submit", saveRules);
    const ov = loadOverview(); // the holiday list starts at the current fortnight, so it waits for this
    window.addEventListener("hashchange", openFromAddress);
    await Promise.all([ov, loadPeople(), ov.then(loadHolidays), loadSettings()]);
    openFromAddress();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
