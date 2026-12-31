// One pay run (payrun.html?id=N[&sheet=M][#summary]): the timesheet entry screen that mirrors the
// paper form row for row, and the pay-run summary for keying into MYOB.
// docs/plans/m8-contracts.md sections 6 (the API) and 8.2 (this page). All hour maths (the daily
// split, totals, display and parsing) comes from public/paymaths.js (window.PayMaths); nothing here
// splits hours itself. Hours are integer minutes on the wire. User text goes in via textContent.
(function () {
  "use strict";

  const PM = window.PayMaths;
  const $ = (id) => document.getElementById(id);

  // The typed columns, in the paper's order (Tab moves across them).
  const FIELDS = ["start", "finish", "lunch", "phol", "sick", "arl", "onsite", "job"];
  const HOUR_FIELDS = ["start", "finish", "lunch", "phol", "sick", "arl", "onsite"];
  const MIN_KEY = {
    start: "startMin", finish: "finishMin", lunch: "lunchMin", phol: "pholMin",
    sick: "sickMin", arl: "arlMin", onsite: "onsiteMin",
  };
  const LABEL = {
    start: "Start", finish: "Finish", lunch: "Lunch", phol: "P HOL",
    sick: "SICK", arl: "ARL", onsite: "ON SITE", job: "JOB",
  };
  const PARSE = {
    start: PM.parseClock, finish: PM.parseClock, lunch: PM.parseLunch,
    phol: PM.parseHours, sick: PM.parseHours, arl: PM.parseHours, onsite: PM.parseHours,
  };
  // Tidy form of a parsed value: times as 07:30, lunch as minutes, hours to two places.
  function tidy(field, min) {
    if (min == null) return "";
    if (field === "start" || field === "finish") return PM.clock(min);
    if (field === "lunch") return String(min);
    return PM.hours(min);
  }
  const UNREADABLE = {
    start: "Can't read Start: type a time like 7:30",
    finish: "Can't read Finish: type a time like 16:30",
    lunch: "Can't read Lunch: type minutes (30) or h:mm (0:45)",
    phol: "Can't read P HOL: type hours like 7.5 or 7:30",
    sick: "Can't read SICK: type hours like 7.5 or 7:30",
    arl: "Can't read ARL: type hours like 7.5 or 7:30",
    onsite: "Can't read ON SITE: type hours like 7.5 or 7:30",
  };
  // Which cells a dayProblem sentence outlines.
  const PROBLEM_CELLS = {
    "A public holiday takes no start, finish or lunch": ["start", "finish", "lunch", "phol"],
    "Give both a start and a finish": ["start", "finish"],
    "Finish must be after start": ["start", "finish"],
    "Lunch needs a start and a finish": ["start", "finish", "lunch"],
    "Lunch is longer than the day": ["lunch"],
    "More than 24 hours in one day": ["start", "finish", "phol", "sick", "arl"],
    "On-site hours are more than the hours worked": ["onsite"],
  };

  function can(key) {
    return window.cc && typeof window.cc.can === "function" ? !!window.cc.can(key) : false;
  }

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

  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  function longDate(date) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date || "");
    return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : "";
  }
  function dayDate(date) {
    const key = PM.dayKeyOf(date);
    return (key ? PM.DAY_LABELS[key] + " " : "") + PM.shortDate(date);
  }
  // A UTC ISO timestamp as a Sydney date, '12 Oct 2026'.
  function sydneyDate(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    return longDate(new Intl.DateTimeFormat("en-CA", {
      timeZone: "Australia/Sydney", year: "numeric", month: "2-digit", day: "2-digit",
    }).format(d));
  }

  // ------------------------------------------------------------------ state ---

  const params = new URLSearchParams(location.search);
  const runId = /^[1-9]\d*$/.test(params.get("id") || "") ? Number(params.get("id")) : null;
  let wantSheet = /^[1-9]\d*$/.test(params.get("sheet") || "") ? Number(params.get("sheet")) : null;

  let canEdit = false;
  let isAdmin = false;
  let run = null; // run object (section 6.2)
  let rules = null; // the section 3 rules object the split uses
  let summary = null; // section 6.4
  let summaryStale = true;
  let tab = "sheets";

  let sheet = null; // the timesheet as last loaded or saved (section 6.2)
  let clockSeen = new Set(); // the open sheet's dates that had the clock's times when it was shown
  let rows = []; // per day: {date, key, cells: {field: {text, sug, input}}, tr, hint, problem}
  let baseline = ""; // snapshot() at load, for the unsaved-changes guard
  let savePromise = null; // the save in flight, if any
  let loadSeq = 0;

  const editable = () => canEdit && run && run.status === "open";
  // Day notes (0.2.17): only admins write them, only while the run is open.
  const noteWritable = () => isAdmin && !!run && run.status === "open";
  let showPunches = false; // 0.2.62: the clock's exact and rounded presses under each clock day
  let noteEdit = null; // the one open note editor: {sheetId, date, text, orig, updatedAt, stale, current, busy, error}

  // A UTC ISO timestamp as Sydney '5 Nov, 11:20 am'.
  function sydneyStamp(iso) {
    const d = iso ? new Date(iso) : null;
    if (!d || isNaN(d.getTime())) return "";
    const p = {};
    for (const x of new Intl.DateTimeFormat("en-AU", {
      timeZone: "Australia/Sydney", day: "numeric", month: "numeric", hour: "numeric", minute: "2-digit", hour12: true,
    }).formatToParts(d)) p[x.type] = x.value;
    return `${p.day} ${MONTHS[Number(p.month) - 1]}, ${p.hour}:${p.minute} ${String(p.dayPeriod || "").toLowerCase()}`.trim();
  }
  function sydneyToday() {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  }
  function noteBy(n) {
    return [n.by && n.by.name, sydneyStamp(n.updatedAt)].filter(Boolean).join(" · ");
  }
  function noteEditorDirty() {
    return !!noteEdit && sheet != null && noteEdit.sheetId === sheet.id && noteEdit.text !== noteEdit.orig;
  }

  // ------------------------------------------------------------ the header ---

  function renderHeader() {
    $("runLabel").textContent = run.label || PM.fortnightLabel(run.startDate);
    document.title = `Pay run ${run.label || ""} - Crosscuts`;

    const badge = $("runBadge");
    badge.hidden = false;
    if (run.status === "open") {
      badge.className = "hs-badge hs-badge-check";
      badge.textContent = "Open";
    } else if (run.myobEnteredDate) {
      badge.className = "hs-badge hs-badge-teal";
      badge.textContent = "Entered in MYOB";
    } else {
      badge.className = "hs-badge hs-badge-na";
      badge.textContent = "Finalised";
    }

    const open = run.status === "open";
    const sheets = run.timesheets || [];
    $("finaliseBtn").hidden = !(canEdit && open);
    $("myobWrap").hidden = !(canEdit && !open);
    $("myobTick").checked = !!run.myobEnteredDate;
    $("reopenBtn").hidden = !(isAdmin && !open);
    $("deleteBtn").hidden = !(canEdit && open && sheets.every((t) => !t.saved));
    $("addNoteBtn").hidden = !(isAdmin && open && window.DayNote && typeof window.DayNote.open === "function");

    const sum = $("printSummary");
    sum.href = `/payprint.html?id=${run.id}&what=summary`;
    sum.hidden = false;
    const ps = $("printSheets");
    ps.href = `/payprint.html?start=${encodeURIComponent(run.startDate)}&what=sheets`;
    ps.hidden = false;

    const typed = sheets.filter((t) => t.entered).length;
    const bits = [`${longDate(run.startDate)} to ${longDate(run.endDate)}`, `${typed} of ${sheets.length} typed in`];
    if (!open && run.finalisedAt) {
      bits.push(`Finalised ${sydneyDate(run.finalisedAt)}` + (run.finalisedBy ? ` by ${run.finalisedBy.name}` : ""));
    }
    if (run.myobEnteredDate) bits.push(`Entered in MYOB ${longDate(run.myobEnteredDate)}`);
    if (!canEdit) bits.push("View only");
    $("runMeta").textContent = bits.join(" · ");
  }

  // --------------------------------------------------------------- the tabs ---

  function setTab(which, focus) {
    tab = which === "summary" ? "summary" : "sheets";
    const sheetsOn = tab === "sheets";
    $("tabSheets").setAttribute("aria-selected", String(sheetsOn));
    $("tabSummary").setAttribute("aria-selected", String(!sheetsOn));
    $("tabSheets").tabIndex = sheetsOn ? 0 : -1;
    $("tabSummary").tabIndex = sheetsOn ? -1 : 0;
    $("panelSheets").hidden = !sheetsOn;
    $("panelSummary").hidden = sheetsOn;
    if (focus) (sheetsOn ? $("tabSheets") : $("tabSummary")).focus();
    syncUrl();
    if (!sheetsOn) loadSummary();
  }

  function syncUrl() {
    const q = new URLSearchParams();
    q.set("id", String(runId));
    if (sheet) q.set("sheet", String(sheet.id));
    const url = `${location.pathname}?${q.toString()}${tab === "summary" ? "#summary" : ""}`;
    history.replaceState(null, "", url);
  }

  // ---------------------------------------------------------- the sheet list ---

  function renderList() {
    const list = $("sheetList");
    list.replaceChildren();
    const sheets = run.timesheets || [];
    $("sheetCount").textContent = sheets.length ? `${sheets.filter((t) => t.entered).length} of ${sheets.length} typed in` : "";
    $("noSheets").hidden = sheets.length > 0;
    const dirtyNow = isDirty();
    for (const t of sheets) {
      const on = sheet && sheet.id === t.id;
      const b = el("button", { type: "button", class: "pr-item" + (on ? " pr-item-on" : ""), "data-id": t.id });
      if (on) b.setAttribute("aria-current", "true");
      b.append(el("span", { class: "pr-item-name", text: t.name }));
      let state;
      if (on && dirtyNow) state = el("span", { class: "pr-item-state pr-st-unsaved", text: "Unsaved" });
      else if (t.entered) state = el("span", { class: "pr-item-state pr-st-typed", text: "Typed in" });
      else if (t.saved) state = el("span", { class: "pr-item-state pr-st-saved", text: "Saved" });
      else state = el("span", { class: "pr-item-state pr-st-new", text: "Not started" });
      const hrs = el("span", { class: "pr-item-hrs", text: PM.hours((t.totals && t.totals.workedMin) || 0) + " h" });
      b.append(el("span", { class: "pr-item-sub" }, state, hrs));
      if (t.clockCheckCount > 0) {
        b.append(el("span", { class: "pr-item-check", text: `${t.clockCheckCount} clock ${t.clockCheckCount === 1 ? "day" : "days"} to check` }));
      }
      if (t.dayNoteCount > 0) {
        b.append(el("span", { class: "pr-item-notes", text: `${t.dayNoteCount} day note${t.dayNoteCount === 1 ? "" : "s"}` }));
      }
      b.addEventListener("click", () => selectSheet(t.id));
      list.append(el("li", { class: "pr-li" }, reviewTick(t), b));
    }
    renderWaiting();
    $("sideTools").hidden = !editable();
    syncRemove();
  }

  // Notes for people with no sheet in this run (0.2.17): shown to everyone who can see the run.
  function renderWaiting() {
    const box = $("waiting");
    box.replaceChildren();
    const list = run.waitingDayNotes || [];
    const clocked = run.waitingPunches || [];
    box.hidden = !list.length && !clocked.length;
    if (list.length) box.append(el("b", { text: "Day notes without a sheet" }));
    for (const w of list) {
      box.append(el("div", { text: `${w.person.name}: ${w.count} note${w.count === 1 ? "" : "s"}. Add their sheet to see it.` }));
    }
    if (clocked.length) box.append(el("b", { text: "Clocked, not on a sheet" }));
    for (const w of clocked) {
      box.append(el("div", { text: `${w.person.name}: ${w.dates.map(dayDate).join(", ")}. ` + (w.hasSheet ? "Write weekend work in their Notes." : "Add their sheet.") }));
    }
  }

  // The admin review tick at the left of each row (0.2.11): everyone sees it, users.admin holders
  // tick it while the run is open, telling accounts the hours are checked. Changing hours clears it.
  function reviewTick(t) {
    const who = t.reviewed && t.reviewedBy ? ` by ${t.reviewedBy.name}` : "";
    const box = el("input", {
      type: "checkbox",
      class: "pr-review",
      "aria-label": `Admin reviewed ${t.name}`,
      title: t.reviewed ? `Reviewed${who}` : "Not reviewed by admin yet",
    });
    box.checked = !!t.reviewed;
    box.disabled = !(can("users.admin") && run.status === "open");
    box.addEventListener("change", async () => {
      box.disabled = true;
      try {
        const ts = await api(`/api/payruns/${runId}/timesheets/${t.id}/review`, {
          method: "POST",
          body: JSON.stringify({ reviewed: box.checked }),
        });
        Object.assign(t, { reviewed: ts.reviewed, reviewedBy: ts.reviewedBy, reviewedAt: ts.reviewedAt });
        if (sheet && sheet.id === t.id) Object.assign(sheet, { reviewed: ts.reviewed, reviewedBy: ts.reviewedBy });
        toast(ts.reviewed ? `${t.name}: reviewed for accounts.` : `${t.name}: review tick removed.`);
      } catch (e) {
        toast(`Error: ${e.message}`);
      }
      renderList();
    });
    return box;
  }

  // A sheet can be removed while it has nothing stored (no typed day and no notes).
  function storedEmpty(ts) {
    if (!ts) return false;
    if ((ts.notes || "") !== "") return false;
    return (ts.days || []).every((d) => d.job === "" && HOUR_FIELDS.every((f) => d[MIN_KEY[f]] == null));
  }
  function syncRemove() {
    $("removeSheetBtn").hidden = !(editable() && sheet && storedEmpty(sheet));
  }

  function nextSheetId() {
    const sheets = run.timesheets || [];
    const i = sheets.findIndex((t) => sheet && t.id === sheet.id);
    return i >= 0 && i + 1 < sheets.length ? sheets[i + 1].id : null;
  }

  function confirmDiscard() {
    if (noteEditorDirty() && !confirm(`You have an unsaved day note on ${sheet.name}'s sheet. Leave it unsaved?`)) return false;
    if (!isDirty()) return true;
    return confirm(`You have unsaved changes on ${sheet.name}'s sheet. Leave them unsaved?`);
  }

  async function selectSheet(id, opts) {
    const skip = !!(opts && opts.skipGuard);
    // A switch asked for while a save is in flight waits for it, so the save can't land on the next sheet.
    if (!skip && savePromise) await savePromise;
    if (!skip && sheet && sheet.id === id) return;
    if (!skip && !confirmDiscard()) return;
    const seq = ++loadSeq;
    $("saveStatus").textContent = "";
    try {
      const ts = await api(`/api/payruns/${runId}/timesheets/${id}`);
      if (seq !== loadSeq) return;
      showSheet(ts);
    } catch (e) {
      if (seq !== loadSeq) return;
      $("saveStatus").textContent = `Couldn't open that sheet: ${e.message}`;
    }
  }

  // ----------------------------------------------------------- the entry grid ---

  function showSheet(ts) {
    sheet = ts;
    // The days showing the clock's times, so a save can tell hours cleared here from a clock-out made since.
    clockSeen = new Set((ts.days || []).filter((d) => fillOf((clockOf(d.date) || {}).punch)).map((d) => d.date));
    lastDirty = false;
    // An open note editor survives a reload of the same sheet (a save, a stale reload); anything else drops it.
    if (noteEdit && (noteEdit.sheetId !== ts.id || !noteWritable())) noteEdit = null;
    hideStale();
    $("entry").hidden = false;
    $("empName").textContent = ts.name;
    $("fromDate").textContent = longDate(run.startDate);
    $("toDate").textContent = longDate(run.endDate);
    $("sheetState").textContent = ts.saved ? (ts.updatedAt ? `Last saved ${sydneyDate(ts.updatedAt)}` : "Saved") : "Not saved yet";

    buildGrid();
    const ed = editable();
    $("notes").hidden = !ed;
    $("notesRo").hidden = ed;
    $("notes").value = ts.notes || "";
    $("notesRo").textContent = ts.notes || "No notes.";
    $("notesRo").classList.toggle("pr-none", !ts.notes);
    for (const [id, v] of [["signedTick", ts.signed], ["enteredTick", ts.entered]]) {
      $(id).checked = !!v;
      $(id).disabled = !ed;
    }
    $("saveBar").hidden = !ed;
    // A sheet never saved opens with the suggestions filled in; a saved one offers the button.
    if (ed && !ts.saved) fillSuggestions(true);
    baseline = snapshot();
    recomputeAll();
    syncUrl();
    renderList();
  }

  function suggestionFor(date) {
    return (sheet && sheet.suggestions && sheet.suggestions[date]) || null;
  }
  function hintFor(date) {
    const s = suggestionFor(date);
    if (!s) return "";
    let reason = "";
    if (s.reason === "holiday") reason = s.holidayName || "Public holiday";
    else if (s.reason === "leave") reason = "Leave on the board";
    else if (s.reason === "sick") reason = "Sick on the board";
    else if (s.reason === "other") reason = "Away";
    else if (s.reason === "dayoff") reason = "Regular day off";
    // Weekend jobs show on Friday's Check column only; never filled into cells or saved.
    if (s.weekend) reason += (reason ? ". " : "") + "Weekend on the board: " + s.weekend;
    return reason;
  }

  function buildGrid() {
    const body = $("gridBody");
    body.replaceChildren();
    rows = [];
    const ed = editable();
    (sheet.days || []).forEach((d, i) => {
      const tr = el("tr", { class: i === 5 ? "pr-week2" : null });
      tr.append(el("td", { class: "pr-date", text: PM.shortDate(d.date) }));
      tr.append(el("td", { class: "pr-day", text: PM.DAY_LABELS[d.day] || d.day || "" }));
      const fromTd = el("td", { class: "pr-from" });
      tr.append(fromTd);
      const row = { date: d.date, key: d.day || PM.dayKeyOf(d.date), cells: {}, tr, fromTd };
      for (const f of FIELDS) {
        const td = el("td", { class: f === "job" ? "pr-col-job" : "pr-c" });
        const text = f === "job" ? d.job || "" : tidy(f, d[MIN_KEY[f]]);
        const cell = { text, sug: false, input: null, td };
        if (ed) {
          const label = `${LABEL[f]}, ${dayDate(d.date)}`;
          const input = el("input", {
            class: "pr-in" + (f === "job" ? " pr-in-job" : ""),
            type: "text",
            autocomplete: "off",
            spellcheck: "false",
            inputmode: f === "job" ? null : "decimal",
            maxlength: f === "job" ? "200" : "8",
            "aria-label": label,
            "data-row": String(i),
            "data-field": f,
          });
          input.value = text;
          input.addEventListener("input", () => onInput(i, f));
          input.addEventListener("blur", () => onBlur(i, f));
          input.addEventListener("keydown", (e) => onKey(e, i, f));
          cell.input = input;
          td.append(input);
        } else {
          td.textContent = text;
          td.classList.add("pr-ro");
        }
        row.cells[f] = cell;
        tr.append(td);
      }
      row.totalTd = el("td", { class: "num pr-calc" });
      row.otTd = el("td", { class: "num pr-calc" });
      row.dtTd = el("td", { class: "num pr-calc" });
      row.hintTd = el("td", { class: "pr-col-hint", id: `pr-hint-${i}` });
      tr.append(row.totalTd, row.otTd, row.dtTd, row.hintTd);
      if (noteWritable()) {
        row.addBtn = el("button", {
          type: "button", class: "hs-btn hs-btn-quiet pr-dn-add", text: "Add note",
          "aria-label": `Add day note, ${dayDate(d.date)}`,
        });
        row.addBtn.addEventListener("click", () => openNoteEditor(d.date));
        row.hintTd.append(row.addBtn);
      }
      body.append(tr);
      rows.push(row);
    });
    rows.forEach(syncNoteRow);
  }

  // ------------------------------------------------------------ day notes ---

  // The note line under a day: the note, who wrote it, an Edit button; or the editor in its place.
  function syncNoteRow(row) {
    if (row.dnTr) {
      row.dnTr.remove();
      row.dnTr = null;
    }
    const n = (sheet && sheet.dayNotes && sheet.dayNotes[row.date]) || null;
    const editing = !!(noteEdit && sheet && noteEdit.sheetId === sheet.id && noteEdit.date === row.date);
    if (row.addBtn) row.addBtn.hidden = !!n || editing;
    if (!n && !editing) return;
    const td = el("td", { colspan: String($("grid").tHead.rows[0].cells.length) });
    td.append(editing ? noteEditorEl(row) : noteViewEl(row, n));
    row.dnTr = el("tr", { class: "pr-dn-row" }, td);
    row.tr.after(row.dnTr);
  }
  function syncAllNoteRows() {
    rows.forEach(syncNoteRow);
  }

  function noteViewEl(row, n) {
    const box = el("div", { class: "pr-dn" });
    box.append(el("span", { class: "pr-dn-k", text: `Day note · ${dayDate(row.date)}` }));
    box.append(el("p", { class: "pr-dn-text", text: n.note }));
    const by = noteBy(n);
    if (by) box.append(el("span", { class: "pr-dn-by", text: by }));
    if (noteWritable()) {
      const edit = el("button", {
        type: "button", class: "hs-btn hs-btn-quiet", text: "Edit", "aria-label": `Edit day note, ${dayDate(row.date)}`,
      });
      edit.addEventListener("click", () => openNoteEditor(row.date));
      box.append(el("span", { class: "pr-dn-tools" }, edit));
    }
    return box;
  }

  function noteEditorEl(row) {
    const ne = noteEdit;
    const box = el("div", { class: "pr-dn pr-dn-edit" });
    box.append(el("span", { class: "pr-dn-k", text: `Day note · ${dayDate(row.date)}` }));
    if (ne.stale) {
      box.append(el("p", { class: "pr-dn-stale", role: "alert", text: "Someone else changed this note; here is theirs. Yours wasn't saved." }));
      box.append(el("p", {
        class: "pr-dn-theirs",
        text: ne.current ? `${ne.current.note}${noteBy(ne.current) ? ` (${noteBy(ne.current)})` : ""}` : "No note is stored for this day now.",
      }));
    }
    if (ne.error) box.append(el("p", { class: "pr-dn-stale", role: "alert", text: ne.error }));
    const ta = el("textarea", { class: "hs-input", maxlength: "500", rows: "2", "aria-label": `Day note for ${dayDate(row.date)}` });
    ta.value = ne.text;
    const count = el("span", { class: "pr-dn-count", text: `${ne.text.length} / 500` });
    ta.addEventListener("input", () => {
      ne.text = ta.value;
      count.textContent = `${ta.value.length} / 500`;
    });
    box.append(ta);
    const save = el("button", { type: "button", class: "hs-btn hs-btn-primary", text: "Save note" });
    const cancel = el("button", { type: "button", class: "hs-btn", text: "Cancel" });
    save.disabled = cancel.disabled = !!ne.busy;
    save.addEventListener("click", () => saveNote());
    cancel.addEventListener("click", () => closeNoteEditor(row.date));
    const bar = el("div", { class: "pr-dn-editbar" }, save, cancel);
    if (ne.updatedAt != null) {
      const rm = el("button", { type: "button", class: "hs-btn hs-btn-stop", text: "Remove note" });
      rm.disabled = !!ne.busy;
      rm.addEventListener("click", () => saveNote(true));
      bar.append(rm);
    }
    bar.append(count);
    box.append(bar);
    // Ctrl+S saves the note only (never the sheet); Esc cancels.
    box.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === "s" || e.key === "S")) {
        e.preventDefault();
        e.stopPropagation();
        saveNote();
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeNoteEditor(row.date);
      }
    });
    ne.ta = ta;
    return box;
  }

  function openNoteEditor(date) {
    if (!noteWritable() || !sheet) return;
    if (noteEdit && noteEdit.busy) return;
    if (noteEditorDirty() && noteEdit.date !== date &&
      !confirm("You have an unsaved day note on another day. Leave it unsaved?")) return;
    const prev = noteEdit && noteEdit.sheetId === sheet.id ? noteEdit.date : null;
    if (prev === date) {
      noteEdit.ta.focus();
      return;
    }
    const n = (sheet.dayNotes && sheet.dayNotes[date]) || null;
    noteEdit = {
      sheetId: sheet.id, date, text: n ? n.note : "", orig: n ? n.note : "",
      updatedAt: n ? n.updatedAt : null, stale: false, current: null, busy: false, error: "",
    };
    const row = rows.find((r) => r.date === date);
    if (prev) {
      const pr = rows.find((r) => r.date === prev);
      if (pr) syncNoteRow(pr);
    }
    if (row) syncNoteRow(row);
    if (noteEdit.ta) noteEdit.ta.focus();
  }

  function closeNoteEditor(date) {
    noteEdit = null;
    const row = rows.find((r) => r.date === date);
    if (!row) return;
    syncNoteRow(row);
    const back = row.dnTr ? row.dnTr.querySelector(".pr-dn-tools .hs-btn") : row.addBtn;
    if (back && !back.hidden) back.focus();
  }

  // Puts a stored note (or its absence) into the sheet on screen and the list's count.
  function applyNote(sheetId, date, dn) {
    if (sheet && sheet.id === sheetId) {
      if (!sheet.dayNotes) sheet.dayNotes = {};
      if (dn) sheet.dayNotes[date] = dn;
      else delete sheet.dayNotes[date];
      const t = (run.timesheets || []).find((x) => x.id === sheetId);
      if (t) t.dayNoteCount = Object.keys(sheet.dayNotes).length;
    }
    summaryStale = true;
  }

  async function saveNote(remove) {
    const ne = noteEdit;
    if (!ne || ne.busy || !sheet || !sheet.person) return;
    const text = remove ? "" : ne.text.trim();
    if (!text && ne.updatedAt == null) {
      closeNoteEditor(ne.date);
      return;
    }
    const row = rows.find((r) => r.date === ne.date);
    const rerender = () => {
      if (noteEdit === ne && row) syncNoteRow(row);
    };
    ne.busy = true;
    ne.error = "";
    rerender();
    const sheetId = ne.sheetId;
    const name = sheet.name;
    try {
      const res = await fetch("/api/payruns/day-notes", {
        method: "PUT",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ personId: sheet.person.id, date: ne.date, note: text, updatedAt: ne.updatedAt }),
      });
      if (res.status === 401) {
        location.href = "/login.html?next=" + encodeURIComponent(location.pathname + location.search);
        return;
      }
      const data = await res.json().catch(() => ({}));
      ne.busy = false;
      if (res.ok) {
        applyNote(sheetId, ne.date, data.dayNote || null);
        if (noteEdit === ne) noteEdit = null;
        if (row && sheet && sheet.id === sheetId) syncNoteRow(row);
        renderList();
        toast(data.dayNote ? `Note saved for ${name}, ${dayDate(ne.date)}.` : `Note removed for ${name}, ${dayDate(ne.date)}.`);
        const back = row && row.dnTr ? row.dnTr.querySelector(".pr-dn-tools .hs-btn") : row && row.addBtn;
        if (back && !back.hidden) back.focus();
        return;
      }
      if (res.status === 409 && data && "dayNote" in data) {
        // Stale: show theirs, keep what was typed.
        applyNote(sheetId, ne.date, data.dayNote || null);
        ne.stale = true;
        ne.current = data.dayNote || null;
        ne.updatedAt = data.dayNote ? data.dayNote.updatedAt : null;
        rerender();
        renderList();
        if (ne.ta && noteEdit === ne) ne.ta.focus();
        return;
      }
      if (res.status === 409) {
        // Finalised meanwhile: say so, then show the run read-only.
        const sentence = data.error || "That fortnight's pay run is finalised; reopen it to change its notes";
        const dirty = isDirty();
        try {
          await reloadRun({ keepSheet: true });
        } catch (e) {
          /* the sentence below still stands */
        }
        noteEdit = null;
        if (sheet && sheet.id === sheetId && !editable()) {
          if (dirty) {
            freezeGrid();
            showStale(FINALISED_MEANWHILE, null);
          } else {
            await selectSheet(sheetId, { skipGuard: true });
          }
          for (const r of rows) {
            if (r.addBtn) r.addBtn.remove();
            r.addBtn = null;
          }
          syncAllNoteRows();
        }
        $("saveStatus").textContent = `Note not saved: ${sentence}.`;
        return;
      }
      ne.error = `Not saved. ${data.error || `Request failed (${res.status})`}`;
      rerender();
    } catch (e) {
      ne.busy = false;
      ne.error = "Not saved. Couldn't reach the server; try again.";
      rerender();
    }
  }

  // The header's Add day note: the shared dialog (daynote.js), starting on the sheet on screen and today.
  function openDayNoteDialog() {
    if (!window.DayNote || !run) return;
    const today = sydneyToday();
    const date = today >= run.startDate && today <= run.endDate ? today : run.startDate;
    window.DayNote.open({
      personId: sheet && sheet.person && sheet.person.id != null ? sheet.person.id : undefined,
      date,
      onSaved: afterDialogNote,
    });
  }

  // After the dialog saved a note: refresh the run (list, counts, waiting) and the note lines of the
  // open sheet, without touching hours typed on it.
  async function afterDialogNote() {
    try {
      run = await api(`/api/payruns/${runId}`);
      summaryStale = true;
      renderHeader();
      renderList();
      if (sheet) {
        const id = sheet.id;
        if ((run.timesheets || []).some((t) => t.id === id)) {
          const ts = await api(`/api/payruns/${runId}/timesheets/${id}`);
          if (sheet && sheet.id === id) {
            sheet.dayNotes = ts.dayNotes || {};
            syncAllNoteRows();
          }
        }
      }
      if (tab === "summary") loadSummary();
    } catch (e) {
      toast(`Error: ${e.message}`);
    }
  }

  function setCellText(i, f, text, sug) {
    const cell = rows[i].cells[f];
    cell.text = text;
    cell.sug = !!sug;
    if (cell.input) {
      cell.input.value = text;
      cell.input.classList.toggle("pr-sug", cell.sug);
    } else {
      cell.td.textContent = text;
    }
  }

  // The blank cells a suggestion would fill (job, P HOL, SICK, ARL), as [row, field, text].
  function fillable() {
    const out = [];
    rows.forEach((row, i) => {
      const s = suggestionFor(row.date);
      if (!s) return;
      if ((s.job || "") !== "" && row.cells.job.text.trim() === "") out.push([i, "job", s.job]);
      for (const [f, k] of [["phol", "pholMin"], ["sick", "sickMin"], ["arl", "arlMin"]]) {
        if (s[k] != null && row.cells[f].text.trim() === "") out.push([i, f, tidy(f, s[k])]);
      }
    });
    return out;
  }

  // Fills the blank cells from the suggestions, marked as suggestions. Returns how many were filled.
  function fillSuggestions(quiet) {
    const cells = fillable();
    for (const [i, f, text] of cells) setCellText(i, f, text, true);
    const n = cells.length;
    if (!quiet) {
      recomputeAll();
      $("saveStatus").textContent = n
        ? `Filled ${n} blank ${n === 1 ? "cell" : "cells"} from the suggestions.`
        : "Nothing to fill: the suggested cells already have values.";
    }
    return n;
  }

  // Standard hours for Prefill (Todd, 2026-11-14): Mon to Thu 07:00 to 15:30, Fri 07:00 to 13:30,
  // 30 minutes lunch. Only days with no start, finish or lunch typed; public holidays, leave and
  // regular days off (any suggestion with a reason) are left alone. Fills the cells, never saves.
  const STANDARD_DAY = { start: "07:00", finish: "15:30", lunch: "30" };
  const STANDARD_FRI = { start: "07:00", finish: "13:30", lunch: "30" };
  function prefillStandard() {
    let n = 0;
    rows.forEach((row, i) => {
      const s = suggestionFor(row.date);
      if (s && s.reason) return;
      if (["start", "finish", "lunch", "phol", "sick", "arl"].some((f) => row.cells[f].text.trim() !== "")) return;
      const dow = new Date(row.date + "T00:00:00Z").getUTCDay();
      if (dow < 1 || dow > 5) return;
      const std = dow === 5 ? STANDARD_FRI : STANDARD_DAY;
      for (const f of ["start", "finish", "lunch"]) setCellText(i, f, std[f], false);
      n++;
    });
    recomputeAll();
    $("saveStatus").textContent = n
      ? `Prefilled standard hours on ${n} ${n === 1 ? "day" : "days"}. Not saved yet.`
      : "Nothing to prefill: every working day already has hours, leave or a holiday.";
    return n;
  }

  // The parsed day, or what is wrong with it.
  function rowState(row) {
    const day = { date: row.date };
    const bad = [];
    for (const f of HOUR_FIELDS) {
      const v = PARSE[f](row.cells[f].text);
      if (Number.isNaN(v)) bad.push(f);
      day[MIN_KEY[f]] = Number.isNaN(v) ? null : v;
    }
    day.job = row.cells.job.text.trim();
    if (bad.length) return { day, bad, sentence: UNREADABLE[bad[0]] };
    const problem = PM.dayProblem(day);
    if (problem) return { day, bad: PROBLEM_CELLS[problem] || HOUR_FIELDS, sentence: problem };
    return { day, bad: [], sentence: null, split: PM.split(day, row.key, rules) };
  }

  function recomputeRow(row) {
    if (!editable()) return null;
    const st = rowState(row);
    for (const f of FIELDS) {
      const c = row.cells[f];
      const bad = st.bad.includes(f);
      c.input.classList.toggle("pr-bad", bad);
      if (bad) {
        c.input.setAttribute("aria-invalid", "true");
        c.input.setAttribute("aria-describedby", row.hintTd.id);
      } else {
        c.input.removeAttribute("aria-invalid");
        c.input.removeAttribute("aria-describedby");
      }
    }
    row.tr.classList.toggle("pr-row-bad", !!st.sentence);
    const sp = st.split;
    const hasTimes = st.day.startMin != null && st.day.finishMin != null;
    row.totalTd.textContent = sp && hasTimes ? PM.hours(sp.workedMin) : "";
    row.otTd.textContent = sp && sp.otMin ? PM.hours(sp.otMin) : "";
    row.dtTd.textContent = sp && sp.dtMin ? PM.hours(sp.dtMin) : "";
    markDay(row, sp ? Object.assign({}, st.day, sp) : null);
    renderHint(row, st.sentence);
    return st;
  }

  // ------------------------------------------------------- the workshop clock (0.2.62) ---

  function clockOf(date) {
    return (sheet && sheet.clock && sheet.clock[date]) || null;
  }
  // What a punch fills (start, finish, lunch), or null when its times don't make a day.
  function fillOf(p) {
    if (!p || p.outMin == null) return null;
    const d = { startMin: p.inMin, finishMin: p.outMin, lunchMin: p.lunchMin == null ? null : p.lunchMin };
    return PM.dayProblem(d) ? null : d;
  }
  // The day's source: the server's when read-only; worked out from the cells while typing.
  function sourceOf(row) {
    const c = clockOf(row.date);
    if (!editable()) return c ? c.source : null;
    const p = c && c.punch;
    if (p && p.check) return "check";
    const typed = FIELDS.some((f) => row.cells[f].text.trim() !== "" && !row.cells[f].sug);
    const f = fillOf(p);
    if (f) {
      const v = (k) => { const x = PARSE[k](row.cells[k].text); return Number.isNaN(x) ? "?" : x; };
      const same = v("start") === f.startMin && v("finish") === f.finishMin && v("lunch") === f.lunchMin;
      return same ? "clock" : "typed";
    }
    return typed ? "typed" : null;
  }
  function renderFrom(row) {
    const src = sourceOf(row);
    const label = { clock: "Clock", typed: "Typed", check: "Check" }[src];
    row.fromTd.replaceChildren(label ? el("span", { class: "pr-src" + (src === "typed" ? " pr-src-typed" : src === "check" ? " pr-src-check" : ""), text: label }) : "");
  }
  function hmm(min) {
    return min == null ? "" : PM.clock(min);
  }
  function pressAt(iso) {
    if (!iso) return "";
    return new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Sydney", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));
  }
  function punchText(p) {
    const parts = [`In ${hmm(p.inMin)}` + (p.inAt ? ` (pressed ${pressAt(p.inAt)})` : "")];
    if (p.outMin != null) parts.push(`Out ${hmm(p.outMin)}` + (p.outAt ? ` (pressed ${pressAt(p.outAt)})` : " (given next morning)"));
    else parts.push("not clocked out");
    if (p.lunchMin != null) parts.push(`lunch ${p.lunchMin} min`);
    if (p.checkedAt) parts.push(`looks right${p.checkedBy && p.checkedBy.name ? ", " + p.checkedBy.name : ""}`);
    return "Clock: " + parts.join(", ");
  }
  async function looksRight(row, p, btn) {
    btn.disabled = true;
    try {
      const out = await api(`/api/clock/punches/${p.id}/check`, { method: "POST", body: "{}" });
      const c = clockOf(row.date);
      if (c) c.punch = out;
      const t = (run.timesheets || []).find((x) => x.id === sheet.id);
      if (t && t.clockCheckCount) t.clockCheckCount--;
      run.clockChecks = (run.clockChecks || []).filter((x) => !(x.timesheetId === sheet.id && x.date === row.date));
      if (!editable() && c) c.source = fillOf(out) ? "clock" : null;
      renderFrom(row);
      renderHint(row, editable() ? rowState(row).sentence : null);
      renderList();
      toast("Marked as looks right.");
    } catch (e) {
      btn.disabled = false;
      toast(`Error: ${e.message}`);
    }
  }
  function clockLines(row) {
    const c = clockOf(row.date);
    const p = c && c.punch;
    if (!p) return [];
    const out = [];
    if (p.check) {
      const line = el("span", { class: "pr-check-line", text: p.reason || "Needs a look" });
      if (canEdit) {
        const b = el("button", { type: "button", class: "hs-btn hs-btn-sm hs-btn-primary", text: "Looks right", "aria-label": `Looks right, ${dayDate(row.date)}` });
        b.addEventListener("click", () => looksRight(row, p, b));
        line.append(el("br"), b);
      }
      out.push(line);
    }
    if (showPunches || p.check) out.push(el("span", { class: "pr-punch", text: punchText(p) }));
    return out;
  }

  function renderHint(row, sentence) {
    row.hintTd.replaceChildren();
    if (row.fromTd) renderFrom(row);
    if (sentence) row.hintTd.append(el("span", { class: "pr-problem", text: sentence }));
    row.hintTd.append(...clockLines(row));
    const hint = hintFor(row.date);
    if (hint) row.hintTd.append(el("span", { class: "pr-hint", text: hint }));
    if (row.addBtn) row.hintTd.append(row.addBtn); // after any hint (0.2.17)
  }

  // Live totals while editing; the stored figures when read-only.
  function recomputeAll() {
    let tot;
    if (editable()) {
      const days = [];
      const dayRows = [];
      for (const row of rows) {
        const st = recomputeRow(row);
        // A day with a problem still counts its readable leave and on-site hours, but no work.
        if (st) {
          days.push(Object.assign({}, st.day, st.split || {}));
          dayRows.push(row);
        }
      }
      // OT first tops ordinary hours up to the fortnight minimum; only OT above that stays 1.5x.
      if (rules) {
        PM.applyFortnightMinimum(days, rules);
        days.forEach((d, i) => {
          dayRows[i].otTd.textContent = d.otMin ? PM.hours(d.otMin) : "";
        });
      }
      tot = PM.totals(days);
    } else {
      rows.forEach((row, i) => {
        const d = sheet.days[i];
        const hasTimes = d.startMin != null && d.finishMin != null;
        row.totalTd.textContent = hasTimes ? PM.hours(d.workedMin) : "";
        row.otTd.textContent = d.otMin ? PM.hours(d.otMin) : "";
        row.dtTd.textContent = d.dtMin ? PM.hours(d.dtMin) : "";
        markDay(row, d);
        renderHint(row, null);
      });
      tot = sheet.totals || PM.totals(sheet.days);
    }
    renderTotals(tot);
    $("keyLine").hidden = !rows.some((r) => FIELDS.some((f) => r.cells[f].sug));
    $("clockKey").hidden = !(sheet && sheet.clock && Object.values(sheet.clock).some((c) => c && c.punch));
    // Fill suggestions shows on a saved sheet only while a blank cell is left for it to fill.
    $("fillBtn").hidden = !(editable() && sheet.saved && fillable().length);
  }

  // Hours a day pays for: worked plus public holiday, sick and annual leave.
  function paidMin(d) {
    return (d.workedMin || 0) + (d.pholMin || 0) + (d.sickMin || 0) + (d.arlMin || 0);
  }
  function expectedMin(key) {
    return rules ? PM.ordinaryFor(key, rules) || 0 : 0;
  }
  // Teal when the day's paid hours match the ordinary day (8 h Mon–Thu, 6 h Fri), orange when not.
  // A blank day, or one with a problem, is left plain.
  function markDay(row, d) {
    const td = row.totalTd;
    td.classList.remove("pr-ok", "pr-off");
    td.removeAttribute("title");
    if (!d || !rules) return;
    const paid = paidMin(d);
    if (!paid) return;
    const want = expectedMin(row.key);
    const ok = paid === want;
    td.classList.add(ok ? "pr-ok" : "pr-off");
    if (!td.textContent) td.textContent = PM.hours(paid);
    td.title = ok ? `${PM.hours(paid)} h: the usual day` : `${PM.hours(paid)} h paid; the usual day is ${PM.hours(want)} h`;
  }

  function renderTotals(t) {
    const tr = $("totalsRow");
    tr.replaceChildren();
    tr.append(el("th", { scope: "row", class: "pr-tot-label", text: "TOTALS" }));
    tr.append(el("td"), el("td"), el("td"), el("td"), el("td"));
    for (const k of ["pholMin", "sickMin", "arlMin", "onsiteMin"]) tr.append(el("td", { class: "num", text: PM.hours(t[k]) }));
    tr.append(el("td"));
    for (const k of ["workedMin", "otMin", "dtMin"]) tr.append(el("td", { class: "num pr-tot-strong", text: PM.hours(t[k]) }));
    // The fortnight's paid hours against the usual fortnight (every day at its ordinary hours).
    if (rules && rows.length) {
      const want = rows.reduce((n, r) => n + expectedMin(r.key), 0);
      const paid = paidMin(t);
      const td = tr.children[11];
      td.classList.add(paid === want ? "pr-ok" : "pr-off");
      td.title = `${PM.hours(paid)} h paid (worked and leave); the usual fortnight is ${PM.hours(want)} h`;
    }
    tr.append(el("td"));
    $("sNormal").textContent = PM.hours(t.normalMin);
    $("sOt").textContent = PM.hours(t.otMin);
    $("sDt").textContent = PM.hours(t.dtMin);
    $("sPhol").textContent = PM.hours(t.pholMin);
    $("sArl").textContent = PM.hours(t.arlMin);
    $("sSick").textContent = PM.hours(t.sickMin);
    $("sOnsite").textContent = PM.hours(t.onsiteMin);
    // Plain note when OT was moved to make ordinary hours up to the fortnight minimum (Todd 2026-11-16).
    const note = $("otNote");
    if (note) {
      const moved = t.otMovedMin || 0;
      note.hidden = !moved;
      note.textContent = moved && rules
        ? `Ordinary hours under ${PM.hours(PM.fortnightMinimumMin(rules))} this fortnight: ${PM.hours(moved)} h of OT paid as normal time to make them up`
        : "";
    }
  }

  function onInput(i, f) {
    const cell = rows[i].cells[f];
    cell.text = cell.input.value;
    if (cell.sug) {
      cell.sug = false;
      cell.input.classList.remove("pr-sug");
    }
    recomputeAll();
    markDirty();
    if ($("saveStatus").textContent.startsWith("Not saved")) $("saveStatus").textContent = "";
  }

  function onBlur(i, f) {
    const cell = rows[i].cells[f];
    if (f === "job") {
      const t = cell.input.value.trim();
      if (t !== cell.input.value) cell.input.value = cell.text = t;
      return;
    }
    const v = PARSE[f](cell.input.value);
    if (v === null) {
      if (cell.input.value !== "") cell.input.value = cell.text = "";
    } else if (!Number.isNaN(v)) {
      const t = tidy(f, v);
      if (t !== cell.input.value) cell.input.value = cell.text = t;
    }
  }

  function focusCell(i, f) {
    const row = rows[i];
    if (!row || !row.cells[f].input) return false;
    row.cells[f].input.focus();
    row.cells[f].input.select();
    return true;
  }

  // Tab moves across (the browser's order); Enter moves down the same column, Shift+Enter up.
  // The arrow keys move between the boxes too (Todd 2026-12-22): Up and Down always; Left and
  // Right once the cursor is at that end of the box, or the whole entry is selected (as it is on
  // arriving), so the cursor can still move within an entry being typed.
  function onKey(e, i, f) {
    if (e.ctrlKey || e.altKey || e.metaKey || e.isComposing) return;
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      if (e.shiftKey) return;
      if (focusCell(i + (e.key === "ArrowDown" ? 1 : -1), f)) e.preventDefault();
      return;
    }
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      if (e.shiftKey) return;
      const input = e.target;
      const len = input.value.length;
      const a = input.selectionStart;
      const b = input.selectionEnd;
      const all = a === 0 && b === len;
      const left = e.key === "ArrowLeft";
      if (!all && (left ? !(a === 0 && b === 0) : !(a === len && b === len))) return;
      const j = FIELDS.indexOf(f) + (left ? -1 : 1);
      if (j >= 0 && j < FIELDS.length && focusCell(i, FIELDS[j])) e.preventDefault();
      return;
    }
    if (e.key !== "Enter") return;
    e.preventDefault();
    if (e.shiftKey) {
      focusCell(i - 1, f);
    } else if (!focusCell(i + 1, f)) {
      $("notes").focus();
    }
  }

  // ------------------------------------------------------ dirty and the guard ---

  function snapshot() {
    if (!sheet || !editable()) return "";
    return JSON.stringify({
      days: rows.map((row) => FIELDS.map((f) => {
        if (f === "job") return row.cells.job.text.trim();
        const v = PARSE[f](row.cells[f].text);
        return Number.isNaN(v) ? "?" + row.cells[f].text : v;
      })),
      notes: $("notes").value,
      signed: $("signedTick").checked,
      entered: $("enteredTick").checked,
    });
  }
  function isDirty() {
    return !!sheet && editable() && snapshot() !== baseline;
  }
  let lastDirty = false;
  function markDirty() {
    const d = isDirty();
    if (d !== lastDirty) {
      lastDirty = d;
      renderList();
    }
  }

  // ------------------------------------------------------------------ saving ---

  // One save at a time; a second Save while one is in flight does nothing.
  function save() {
    if (savePromise) return Promise.resolve(false);
    savePromise = doSave().finally(() => {
      savePromise = null;
    });
    return savePromise;
  }

  const FINALISED_MEANWHILE = "Not saved: this pay run was finalised meanwhile, so what you typed was not kept. " +
    "It stays on screen, read-only, until you reload the sheet.";

  async function doSave() {
    if (!editable() || !sheet) return false;
    for (let i = 0; i < rows.length; i++) {
      const st = rowState(rows[i]);
      if (st.sentence) {
        $("saveStatus").textContent = `Not saved. Fix the orange cells first: ${dayDate(rows[i].date)}: ${st.sentence}.`;
        focusCell(i, st.bad[0] || "start");
        return false;
      }
    }
    const body = {
      days: rows.map((row) => {
        const st = rowState(row);
        const d = { date: row.date };
        for (const f of HOUR_FIELDS) d[MIN_KEY[f]] = st.day[MIN_KEY[f]];
        d.job = st.day.job;
        d.clockSeen = clockSeen.has(row.date);
        return d;
      }),
      notes: $("notes").value,
      signed: $("signedTick").checked,
      entered: $("enteredTick").checked,
      updatedAt: sheet.updatedAt,
    };
    const sent = snapshot(); // what this save stores, to tell typing done while it is in flight
    const seq = loadSeq;
    setSaveBusy(true);
    $("saveStatus").textContent = "Saving...";
    try {
      const res = await fetch(`/api/payruns/${runId}/timesheets/${sheet.id}`, {
        method: "PUT",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (res.status === 401) {
        location.href = "/login.html?next=" + encodeURIComponent(location.pathname + location.search);
        return false;
      }
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        updateListRow(data);
        summaryStale = true;
        if (seq !== loadSeq) return true; // another sheet is on screen now
        if (snapshot() !== sent) {
          // Typed into while the save was in flight: keep the grid as it is, still unsaved, and
          // take the stored sheet's version and figures.
          Object.assign(sheet, { updatedAt: data.updatedAt, saved: data.saved, totals: data.totals, days: data.days, notes: data.notes });
          baseline = sent;
          $("sheetState").textContent = data.updatedAt ? `Last saved ${sydneyDate(data.updatedAt)}` : "Saved";
          lastDirty = false;
          markDirty();
          recomputeAll();
          $("saveStatus").textContent = `Saved ${data.name}'s sheet as it was when you pressed Save. What you typed since isn't saved yet.`;
          return true;
        }
        const at = document.activeElement;
        const back = at && at.dataset && at.dataset.field ? [Number(at.dataset.row), at.dataset.field] : null;
        showSheet(data);
        if (back) focusCell(back[0], back[1]);
        $("saveStatus").textContent = `Saved ${data.name}'s sheet.`;
        return true;
      }
      if (res.status === 409 && data && data.timesheet) {
        $("saveStatus").textContent = "";
        showStale(data.error || "Someone else saved this sheet; reload it", data.timesheet);
        return false;
      }
      if ((res.status === 409 || res.status === 404) && seq === loadSeq) {
        // Finalised or the sheet removed meanwhile: show the run as it now is, but keep what was
        // typed on screen while the sheet is still there.
        const id = sheet.id;
        const name = sheet.name;
        try {
          await reloadRun({ keepSheet: true });
        } catch (e) {
          /* the sentence below still stands */
        }
        if (!sheet || sheet.id !== id) {
          $("saveStatus").textContent = `Not saved: ${name}'s sheet was removed from this pay run meanwhile.`;
          return false;
        }
        if (!editable()) {
          freezeGrid();
          $("saveStatus").textContent = "";
          showStale(FINALISED_MEANWHILE, null);
          return false;
        }
      }
      $("saveStatus").textContent = `Not saved. ${data.error || `Request failed (${res.status})`}`;
      return false;
    } catch (e) {
      $("saveStatus").textContent = "Not saved. Couldn't reach the server; try again.";
      return false;
    } finally {
      setSaveBusy(false);
    }
  }

  // The grid as typed, turned read-only in place (the run was finalised under it).
  function freezeGrid() {
    for (const row of rows) {
      for (const f of FIELDS) {
        const c = row.cells[f];
        if (!c.input) continue;
        c.input = null;
        c.td.textContent = c.text;
        c.td.classList.add("pr-ro");
      }
    }
    const notes = $("notes").value;
    $("notes").hidden = true;
    $("notesRo").hidden = false;
    $("notesRo").textContent = notes || "No notes.";
    $("notesRo").classList.toggle("pr-none", !notes);
    $("signedTick").disabled = true;
    $("enteredTick").disabled = true;
    $("saveBar").hidden = true;
  }

  function setSaveBusy(on) {
    $("saveBtn").disabled = on;
    $("saveNextBtn").disabled = on;
  }

  function updateListRow(ts) {
    const row = (run.timesheets || []).find((t) => t.id === ts.id);
    if (!row) return;
    row.entered = ts.entered;
    row.signed = ts.signed;
    row.reviewed = ts.reviewed;
    row.reviewedBy = ts.reviewedBy;
    row.saved = ts.saved;
    row.totals = ts.totals;
    row.name = ts.name;
    renderHeader();
  }

  let staleSheet = null;
  function showStale(sentence, ts) {
    staleSheet = ts;
    $("staleText").textContent = sentence;
    $("stale").hidden = false;
    $("reloadSheetBtn").focus();
  }
  function hideStale() {
    staleSheet = null;
    $("stale").hidden = true;
  }
  async function reloadSheet() {
    const id = sheet.id;
    let ts = staleSheet;
    try {
      ts = await api(`/api/payruns/${runId}/timesheets/${id}`);
    } catch (e) {
      if (!ts) return toast(`Error: ${e.message}`);
    }
    lastDirty = false;
    updateListRow(ts);
    showSheet(ts);
    $("saveStatus").textContent = "Reloaded the saved sheet.";
  }

  async function saveAndNext() {
    if (noteEditorDirty() && !confirm(`You have an unsaved day note on ${sheet.name}'s sheet. It will be left unsaved if you move on. Continue?`)) return;
    const next = nextSheetId();
    const ok = await save();
    if (!ok || isDirty()) return; // typed into during the save: stay, its sentence says so
    if (next == null) {
      $("saveStatus").textContent = `Saved ${sheet.name}'s sheet. That was the last sheet.`;
      return;
    }
    const saved = sheet.name;
    await selectSheet(next, { skipGuard: true });
    if (!$("saveStatus").textContent) $("saveStatus").textContent = `Saved ${saved}'s sheet.`;
    focusCell(0, "start");
  }

  // ------------------------------------------------------- run-level actions ---

  // The run as it now is. The sheet on screen is loaded again (or, with keepSheet, left as it is);
  // if it was removed meanwhile, another sheet is shown and the page says so.
  async function reloadRun(opts) {
    run = await api(`/api/payruns/${runId}`);
    summaryStale = true;
    if (run.status === "open") await refreshRules();
    renderHeader();
    renderList();
    if (sheet) {
      const sheets = run.timesheets || [];
      if (sheets.some((t) => t.id === sheet.id)) {
        if (!(opts && opts.keepSheet)) await selectSheet(sheet.id, { skipGuard: true });
      } else {
        const gone = `${sheet.name}'s sheet was removed from this pay run.`;
        sheet = null;
        lastDirty = false;
        if (sheets.length) {
          await selectSheet(sheets[0].id, { skipGuard: true });
          $("saveStatus").textContent = gone;
        } else {
          $("entry").hidden = true;
          syncUrl();
          renderList();
          toast(gone);
        }
      }
    }
    if (tab === "summary") loadSummary();
  }

  // An open run follows the current pay rules, which its summary reports (Reopen drops the frozen ones).
  async function refreshRules() {
    try {
      const s = await api(`/api/payruns/${runId}/summary`);
      summary = s;
      summaryStale = false;
      if (s.rules) rules = s.rules;
    } catch (e) {
      summaryStale = true;
    }
  }

  // Runs a run-level action with its control disabled until it finishes, so a double click
  // can't send it twice.
  function once(ctrl, fn) {
    return guarded(async (...args) => {
      if (ctrl.disabled) return;
      ctrl.disabled = true;
      try {
        await fn(...args);
      } finally {
        ctrl.disabled = false;
      }
    });
  }

  async function finalise() {
    if (isDirty()) {
      if (!confirm(`Save the changes to ${sheet.name}'s sheet, then finalise?\n\nCancel stops both: nothing is saved and the pay run isn't finalised.`)) return;
      if (!(await save()) || isDirty()) return;
    }
    // 0.2.62: the server refuses while a clock day says Check; say which first.
    const checks = run.clockChecks || [];
    if (checks.length) {
      throw new Error(`Can't finalise yet: ${checks.length} clock ${checks.length === 1 ? "day says" : "days say"} Check (` +
        checks.map((c) => `${c.name} ${dayDate(c.date)}`).join(", ") + "). Open each sheet, fix the times if needed and press Looks right.");
    }
    const unticked = (run.timesheets || []).filter((t) => !t.entered).map((t) => t.name);
    let q = `Finalise the pay run for ${run.label}? This freezes every sheet and the summary.`;
    if (unticked.length) {
      q += `\n\nThese sheets aren't ticked as typed in:\n${unticked.join("\n")}\n\nFinalise anyway?`;
    }
    // 0.2.11 (Todd 2026-11-01): warn, don't block, when an admin hasn't reviewed every sheet.
    const unreviewed = (run.timesheets || []).filter((t) => !t.reviewed).map((t) => t.name);
    if (unreviewed.length) {
      q += `\n\nAn admin hasn't reviewed these sheets yet:\n${unreviewed.join("\n")}\n\nFinalise anyway?`;
    }
    // 0.2.17: warn, don't block, when people have day notes but no sheet.
    const waiting = (run.waitingDayNotes || []).map((w) => w.person.name);
    if (waiting.length) {
      q += `\n\nThese people have day notes but no sheet:\n${waiting.join("\n")}\n\nFinalise anyway?`;
    }
    const clocked = (run.waitingPunches || []).map((w) => `${w.person.name}: ${w.dates.map(dayDate).join(", ")}`);
    if (clocked.length) {
      q += `\n\nThese workshop clock days aren't on a sheet:\n${clocked.join("\n")}\n\nFinalise anyway?`;
    }
    if (!confirm(q)) return;
    run = await api(`/api/payruns/${runId}/finalise`, { method: "POST", body: "{}" });
    summaryStale = true;
    await afterRunChange();
    toast("Pay run finalised.");
  }

  async function reopen() {
    if (!confirm(`Reopen the pay run for ${run.label}? Its sheets can be changed again and the summary is no longer frozen.`)) return;
    run = await api(`/api/payruns/${runId}/reopen`, { method: "POST", body: "{}" });
    summaryStale = true;
    await afterRunChange();
    toast("Pay run reopened.");
  }

  async function setMyob() {
    const tick = $("myobTick");
    const want = tick.checked;
    tick.disabled = true;
    try {
      run = await api(`/api/payruns/${runId}/myob`, { method: "POST", body: JSON.stringify({ entered: want }) });
      renderHeader();
      toast(want ? "Ticked as entered in MYOB." : "Unticked: not entered in MYOB.");
    } catch (e) {
      tick.checked = !want;
      toast(`Error: ${e.message}`);
    } finally {
      tick.disabled = false;
    }
  }

  async function deleteRun() {
    if (!confirm(`Delete the pay run for ${run.label}? Its blank sheets go with it.`)) return;
    await api(`/api/payruns/${runId}`, { method: "DELETE" });
    baseline = snapshot();
    location.href = "/payruns.html";
  }

  async function afterRunChange() {
    if (run.status === "open") await refreshRules();
    renderHeader();
    renderList();
    if (sheet) await selectSheet(sheet.id, { skipGuard: true });
    if (tab === "summary") loadSummary();
  }

  // ---------------------------------------------------------- add and remove ---

  let addPeople = [];
  async function openAdd() {
    const dlg = $("addDlg");
    const sel = $("addPerson");
    $("addError").textContent = "";
    sel.replaceChildren(el("option", { value: "", text: "Loading..." }));
    $("addOk").disabled = true;
    dlg.showModal();
    sel.focus();
    try {
      const data = await api("/api/payruns/people");
      const inRun = new Set();
      for (const t of run.timesheets || []) {
        if (t.person && t.person.id != null) inRun.add("p" + t.person.id);
        if (t.person && t.person.workerId != null) inRun.add("w" + t.person.workerId);
      }
      addPeople = (data.people || []).filter((p) => !p.archived &&
        !(p.id != null && inRun.has("p" + p.id)) && !(p.workerId != null && inRun.has("w" + p.workerId)));
      sel.replaceChildren();
      if (!addPeople.length) {
        sel.append(el("option", { value: "", text: "Everyone is already in this pay run" }));
        return;
      }
      addPeople.forEach((p, i) => {
        let text = p.name;
        if (p.kind === "pay_only") text += " (pay only)";
        if (!p.onPayRun) text += " (off the pay run)";
        sel.append(el("option", { value: String(i), text }));
      });
      $("addOk").disabled = false;
    } catch (e) {
      sel.replaceChildren(el("option", { value: "", text: "Couldn't load people" }));
      $("addError").textContent = e.message;
    }
  }

  async function submitAdd(e) {
    e.preventDefault();
    const p = addPeople[Number($("addPerson").value)];
    if (!p || $("addOk").disabled) return;
    $("addOk").disabled = true;
    $("addError").textContent = "";
    try {
      const body = p.id != null ? { personId: p.id } : { workerId: p.workerId };
      const ts = await api(`/api/payruns/${runId}/timesheets`, { method: "POST", body: JSON.stringify(body) });
      $("addDlg").close();
      run = await api(`/api/payruns/${runId}`);
      summaryStale = true;
      renderHeader();
      renderList();
      toast(`Added ${ts.name}'s sheet.`);
      await selectSheet(ts.id);
      // Focus the new sheet's first cell, or its place in the list.
      if (!(sheet && sheet.id === ts.id && focusCell(0, "start"))) {
        const item = $("sheetList").querySelector(`.pr-item[data-id="${ts.id}"]`);
        if (item) item.focus();
      }
    } catch (err) {
      $("addError").textContent = err.message;
      $("addOk").disabled = false;
    }
  }

  async function removeSheet() {
    if (!sheet) return;
    const typed = isDirty() || noteEditorDirty() ? " What you've typed on it isn't saved and will be lost." : "";
    if (!confirm(`Remove ${sheet.name}'s sheet from this pay run?${typed}`)) return;
    const sheets = run.timesheets || [];
    const i = sheets.findIndex((t) => t.id === sheet.id);
    await api(`/api/payruns/${runId}/timesheets/${sheet.id}`, { method: "DELETE" });
    const name = sheet.name;
    sheet = null;
    noteEdit = null;
    lastDirty = false;
    run = await api(`/api/payruns/${runId}`);
    summaryStale = true;
    renderHeader();
    renderList();
    const left = run.timesheets || [];
    if (left.length) await selectSheet(left[Math.min(Math.max(i, 0), left.length - 1)].id, { skipGuard: true });
    else {
      $("entry").hidden = true;
      syncUrl();
    }
    // The Remove button may have gone: focus the sheet now shown in the list, or Add sheet.
    const item = sheet && $("sheetList").querySelector(`.pr-item[data-id="${sheet.id}"]`);
    (item || $("addSheetBtn")).focus();
    toast(`Removed ${name}'s sheet.`);
  }

  // -------------------------------------------------------------- the summary ---

  let sumSeq = 0;
  async function loadSummary() {
    if (!summaryStale && summary) return renderSummary();
    const seq = ++sumSeq;
    $("sumStatus").textContent = "Loading...";
    try {
      const s = await api(`/api/payruns/${runId}/summary`);
      if (seq !== sumSeq) return;
      summary = s;
      summaryStale = false;
      if (s.rules) rules = run.status === "open" ? s.rules : rules || s.rules;
      renderSummary();
    } catch (e) {
      if (seq !== sumSeq) return;
      $("sumStatus").textContent = `Couldn't load the summary: ${e.message}`;
    }
  }

  function rulesLine(r) {
    if (!r) return "";
    return `Ordinary ${PM.hours(r.ordinaryMonThuMin)} h Mon–Thu, ${PM.hours(r.ordinaryFriMin)} h Fri; ` +
      `first ${PM.hours(r.otBandMin)} h overtime, then double time`;
  }

  const SUM_COLS = ["normalMin", "otMin", "dtMin", "pholMin", "arlMin", "sickMin", "onsiteMin"];
  function numCell(min) {
    return el("td", { class: "num" + (min ? "" : " pr-zero"), text: PM.hours(min || 0) });
  }

  function renderSummary() {
    const s = summary;
    $("sumDraft").hidden = !!s.frozen;
    $("sumRules").textContent = rulesLine(s.rules);
    const status = [];
    if (isDirty()) status.push(`Unsaved changes on ${sheet.name}'s sheet aren't in these numbers yet.`);
    if (!(s.rows || []).length) status.push("No sheets in this pay run.");
    $("sumStatus").textContent = status.join(" ");
    const body = $("sumRows");
    body.replaceChildren();
    for (const r of s.rows || []) {
      const tr = el("tr");
      tr.append(el("th", { scope: "row", class: "pr-sum-name", text: r.name }));
      for (const k of SUM_COLS) tr.append(numCell(r[k]));
      const dn = Array.isArray(r.dayNotes) ? r.dayNotes : []; // frozen summaries from before 0.2.17 have none
      const nc = el("td", { class: "pr-sum-notes" + (r.notes || dn.length ? "" : " pr-zero"), text: r.notes || "" });
      if (dn.length) {
        const ul = el("ul", { class: "pr-sum-dn" });
        for (const n of dn) ul.append(el("li", null, el("b", { text: dayDate(n.date) }), document.createTextNode(n.note || "")));
        nc.append(ul);
      }
      tr.append(nc);
      body.append(tr);
    }
    const foot = $("sumFoot");
    foot.replaceChildren();
    const t = s.totals || {};
    const tr = el("tr");
    tr.append(el("th", { scope: "row", text: "Totals" }));
    for (const k of SUM_COLS) tr.append(el("td", { class: "num", text: PM.hours(t[k] || 0) }));
    tr.append(el("td"));
    foot.append(tr);
  }

  // ------------------------------------------------------------------- boot ---

  function wire() {
    $("tabSheets").addEventListener("click", () => setTab("sheets"));
    $("tabSummary").addEventListener("click", () => setTab("summary"));
    $("tabs").addEventListener("keydown", (e) => {
      if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) {
        e.preventDefault();
        const to = e.key === "Home" ? "sheets" : e.key === "End" ? "summary" : tab === "sheets" ? "summary" : "sheets";
        setTab(to, true);
      }
    });
    window.addEventListener("hashchange", () => setTab(location.hash === "#summary" ? "summary" : "sheets"));

    $("finaliseBtn").addEventListener("click", once($("finaliseBtn"), finalise));
    $("reopenBtn").addEventListener("click", once($("reopenBtn"), reopen));
    $("deleteBtn").addEventListener("click", once($("deleteBtn"), deleteRun));
    $("myobTick").addEventListener("change", setMyob);

    $("addSheetBtn").addEventListener("click", once($("addSheetBtn"), openAdd));
    $("removeSheetBtn").addEventListener("click", once($("removeSheetBtn"), removeSheet));
    $("addForm").addEventListener("submit", submitAdd);
    $("addCancel").addEventListener("click", () => $("addDlg").close());
    $("addDlg").addEventListener("mousedown", (e) => {
      if (e.target === $("addDlg")) $("addDlg").close();
    });

    $("saveBtn").addEventListener("click", () => save());
    $("saveNextBtn").addEventListener("click", () => saveAndNext());
    $("prefillBtn").addEventListener("click", () => {
      if (!editable()) return;
      if (prefillStandard()) markDirty();
    });
    $("fillBtn").addEventListener("click", () => {
      fillSuggestions(false);
      markDirty();
      if ($("fillBtn").hidden) $("saveBtn").focus(); // nothing left to fill: the button went away
    });
    $("reloadSheetBtn").addEventListener("click", reloadSheet);
    $("punchesBtn").addEventListener("click", () => {
      showPunches = !showPunches;
      $("punchesBtn").setAttribute("aria-pressed", String(showPunches));
      $("punchesBtn").textContent = showPunches ? "Hide punches" : "Show punches";
      recomputeAll();
    });
    $("addNoteBtn").addEventListener("click", openDayNoteDialog);
    $("notes").addEventListener("input", markDirty);
    $("signedTick").addEventListener("change", markDirty);
    $("enteredTick").addEventListener("change", markDirty);

    document.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === "s" || e.key === "S")) {
        e.preventDefault();
        // Inside a day note editor Ctrl+S saves the note (its own handler stops the event before here).
        if (e.target && e.target.closest && e.target.closest(".pr-dn-edit")) return;
        if (tab === "sheets" && editable() && !document.querySelector("dialog[open]")) save();
      }
    });
    window.addEventListener("beforeunload", (e) => {
      if (isDirty() || noteEditorDirty()) {
        e.preventDefault();
        e.returnValue = "";
      }
    });
  }

  async function boot() {
    if (window.cc && window.cc.ready) await window.cc.ready;
    canEdit = can("invoices.edit");
    isAdmin = can("users.admin");
    wire();
    if (!runId) {
      $("pageStatus").textContent = "No pay run chosen. Go back to Pay runs and open one.";
      return;
    }
    try {
      const [r, s] = await Promise.all([
        api(`/api/payruns/${runId}`),
        api(`/api/payruns/${runId}/summary`).catch(() => null),
      ]);
      run = r;
      if (s) {
        summary = s;
        summaryStale = false;
        rules = s.rules || null;
      }
      if (!rules) rules = (await api("/api/payruns")).rules;
    } catch (e) {
      $("pageStatus").textContent = `Couldn't open this pay run: ${e.message}`;
      return;
    }
    $("pageStatus").textContent = "";
    $("pageStatus").hidden = true;
    renderHeader();
    $("tabs").hidden = false;
    renderList();
    setTab(location.hash === "#summary" ? "summary" : "sheets");
    const sheets = run.timesheets || [];
    const pick = sheets.find((t) => t.id === wantSheet) || sheets[0];
    wantSheet = null;
    if (pick) await selectSheet(pick.id, { skipGuard: true });
    else syncUrl();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
