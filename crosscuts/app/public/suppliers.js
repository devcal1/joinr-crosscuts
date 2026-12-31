// Supplier accounts (/suppliers.html[?period=YYYY-MM][&print=blank]): the monthly checklist of
// supplier statements, three months side by side, its print, and the blank paper form
// (docs/plans/m9-contracts.md sections 7.2, 7.3 and 9.2; the paper form is m9-plan section 1.4).
//
// The page shows three months as compact lists, one line per supplier: the month before, the
// centre month (?period=, default this month in Sydney) and the month after. Each month is its own
// pane (makePane); every pane is editable with invoices.edit. Previous / Next shift all three by a
// month. Print and the blank form are the centre month's. Next month is the last one there is
// (approved by Todd 2026-10-24).
//
// Each supplier's line saves on its own: a change commits on blur (Total, Note) or on choosing (the
// statement state, the ticks), as one PUT per line carrying the updatedAt it last saw. A line has at
// most one request in flight; changes made meanwhile are queued and sent after it, and what is typed
// while a save is in flight is never overwritten. A 409 shows its sentence on that row with Reload; a
// refused value outlines its cell in orange with the sentence under the row. The note and the
// statement file are in a detail line under the row, opened from the supplier's name.
//
// Month arithmetic and money come from public/periods.js (window.Periods). Without invoices.edit the
// page is read-only: every write control is left out. User text goes in via textContent only.
(function () {
  "use strict";

  const P = window.Periods;
  const $ = (id) => document.getElementById(id);

  // Supplier accounts only now (Admin accounts were folded in by migration 054, 2026-10-31). The
  // KINDS table stays so the words and API base live in one place.
  const KINDS = {
    supplier: {
      api: "/api/suppliers", page: "/suppliers.html", title: "Supplier accounts",
      one: "supplier", many: "suppliers", One: "Supplier", Many: "Suppliers",
      form: "Supplier statements form", entity: "supplier_statement",
    },
  };
  const K = KINDS[document.body.dataset.kind] || KINDS.supplier;

  const STATES = [
    ["have", "Have"],
    ["waiting", "Waiting"],
    ["na", "N/A"],
  ];
  const STATE_WORD = { have: "Have statement", waiting: "Waiting", na: "N/A" };
  const TICKS = [
    ["reconciled", "Reconciled", "R"],
    ["paid", "Paid", "P"],
  ];
  const ACCEPT_EXT = ["pdf", "jpg", "jpeg", "png"];
  const MAX_BYTES = 25 * 1024 * 1024;
  const MAX_CENTS = 1000000000;
  const CHECK = "✓"; // a check mark character, not an icon (contracts section 9.2)
  const DASH = "—";
  const STATE_PAUSE_MS = 700; // arrow keys in the statement choice: save after this pause

  const UNREADABLE_TOTAL = "Can't read the total: type an amount like 1,234.50";
  const TOO_BIG_TOTAL = "The total can be at most $10,000,000.00";

  function can(key) {
    return window.cc && typeof window.cc.can === "function" ? !!window.cc.can(key) : false;
  }
  // 0.2.7: Paid on a supplier line, and on an individual invoice, is users.admin's (Admin accounts
  // keeps its own rule: anyone who edits).
  function canPay() {
    return can("users.admin");
  }
  // The audit link is for admins only: the admin role, and the audit page's own key.
  function isAdmin() {
    const me = window.cc && window.cc.me;
    const roles = me && Array.isArray(me.roles) ? me.roles : [];
    return roles.includes("admin") && can("audit.view");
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

  // Today's date in Sydney, YYYY-MM-DD (en-CA formats as ISO).
  function todayISO() {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Australia/Sydney", year: "numeric", month: "2-digit", day: "2-digit",
    }).format(new Date());
  }
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  function longDate(date) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date || "");
    return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : "";
  }

  // JSON or multipart call that keeps the response body on errors (a 409 brings .body.line).
  async function call(method, path, body) {
    const isForm = typeof FormData !== "undefined" && body instanceof FormData;
    let res;
    try {
      res = await fetch(path, {
        method,
        credentials: "same-origin",
        headers: body === undefined || isForm ? {} : { "Content-Type": "application/json" },
        body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
      });
    } catch (e) {
      const err = new Error("Couldn't reach the server; try again");
      err.status = 0;
      err.body = null;
      throw err;
    }
    if (res.status === 401) {
      // as shared.js api(): a locked account goes to the login page with locked=1
      const body401 = await res.json().catch(() => ({}));
      const next = encodeURIComponent(location.pathname + location.search);
      location.href = (body401 && body401.locked ? "/login.html?locked=1&next=" : "/login.html?next=") + next;
      return new Promise(() => {}); // the page is navigating away
    }
    let data = null;
    try {
      data = await res.json();
    } catch (e) {
      data = null;
    }
    if (!res.ok) {
      const err = new Error((data && data.error) || `Request failed (${res.status})`);
      err.status = res.status;
      err.body = data;
      throw err;
    }
    return data;
  }

  // ------------------------------------------------------------------ state ---

  const params = new URLSearchParams(location.search);
  const blankMode = params.get("print") === "blank";

  let canEdit = false;
  let today = todayISO();
  let current = P.currentPeriod(today);
  let centre = null; // the centre month
  let panes = []; // [before, centre, after]; a pane outside the months there are is null
  let suppliers = [];
  let leaving = false; // navigating away on purpose: no unsaved-changes prompt
  let rowSeq = 0;

  function lastPeriod() {
    return P.addMonths(current, P.MAX_AHEAD_MONTHS);
  }
  function defaultPeriod() {
    return current < P.HISTORY_START ? P.HISTORY_START : current;
  }
  function inRange(p) {
    return P.validPeriod(p) && p >= P.HISTORY_START && p <= lastPeriod();
  }
  function centrePane() {
    return panes[1] || null;
  }
  function allRows() {
    const out = [];
    for (const pn of panes) if (pn) out.push(...pn.rows);
    return out;
  }

  // ------------------------------------------------------------ the header ---

  function renderHeader() {
    $("suMonth").textContent = P.longLabel(centre);
    document.title = `${K.title} ${P.longLabel(centre)} - Crosscuts`;
    const prev = centre > P.HISTORY_START ? P.addMonths(centre, -1) : null;
    const next = centre < lastPeriod() ? P.addMonths(centre, 1) : null;
    const pb = $("suPrev");
    const nb = $("suNext");
    const tb = $("suToday");
    pb.disabled = !prev;
    nb.disabled = !next;
    tb.disabled = centre === defaultPeriod();
    pb.dataset.to = prev || "";
    nb.dataset.to = next || "";
    pb.setAttribute("aria-label", prev ? `Previous month: centre on ${P.longLabel(prev)}` : "Previous month");
    nb.setAttribute("aria-label", next ? `Next month: centre on ${P.longLabel(next)}` : "Next month");
    $("suPrevMonth").textContent = prev ? P.longLabel(prev) : "";
    $("suNextMonth").textContent = next ? P.longLabel(next) : "";
    $("suBlank").href = `${K.page}?period=${centre}&print=blank`;
    $("suPrint").setAttribute("aria-label", `Print ${P.longLabel(centre)}`);
    $("suMeta").textContent = canEdit
      ? "Each line saves on its own as you change it. Open a name for its note and statement file. REC = Reconciled."
      : "View only. Open a name for its note and statement file. REC = Reconciled.";
  }

  function syncUrl() {
    history.replaceState(null, "", `${location.pathname}?period=${centre}`);
  }

  function say(text) {
    $("suLive").textContent = text;
  }

  // --------------------------------------------------------------- the rows ---

  // A row: {pane, id, name, server: the line as last saved, committed: {total, note} texts as last
  // committed, tr, detailTr, msgTr, ..., chain: the line's request queue, busy, saveQueued, stale,
  // refused, error}.
  function lineTotalText(line) {
    return line.totalCents == null ? "" : P.dollars(line.totalCents);
  }
  // No total for a line that should have one: never saved, or Waiting (or Have) with no total. A
  // month that hasn't started yet counts nothing as missing (Todd 2026-12-18).
  function isMissing(line) {
    return started(line.period) && line.state !== "na" && line.totalCents == null;
  }
  function started(period) {
    return period <= current;
  }
  // "December" of 2026-12.
  function monthName(period) {
    return P.longLabel(period).split(" ")[0];
  }
  function missingSentence(line) {
    return line.state === "have" ? "Information missing: no total yet" : "Information missing: waiting on statement";
  }

  function makeRow(pane, line) {
    const R = {
      pane,
      id: line.supplier.id,
      name: line.supplier.name,
      server: line,
      committed: { total: lineTotalText(line), note: line.note || "" },
      chain: Promise.resolve(),
      busy: 0,
      saveQueued: false,
      stale: null, // {sentence, line} after a 409
      refused: null, // {field, sentence}
      error: null, // a sentence: not saved for another reason
      fileError: null,
      flash: "",
      dead: false,
      open: false,
    };
    const key = `${++rowSeq}`;
    R.tr = el("tr", { class: "su-row", "data-id": String(R.id) });
    R.detailId = `su-det-${key}`;
    R.nameBtn = el("button", {
      type: "button", class: "su-name", "aria-expanded": "false", "aria-controls": R.detailId,
    });
    R.nameText = el("span", { class: "su-name-text", text: R.name });
    R.nameBtn.append(R.nameText);
    // A line with a note (0.2.32, docs/plans/supplier-notes-plan.md option C): an orange left edge,
    // and the whole note in a small card on hover or keyboard focus of the name. Escape hides it;
    // an open row hides it (the detail line shows the note), so a tap still just opens the row.
    R.cardId = `su-card-${key}`;
    R.noteCard = el("span", { class: "su-notecard", id: R.cardId, role: "tooltip" });
    R.noteWrap = el("span", { class: "su-notewrap" }, R.nameBtn, R.noteCard);
    R.noteCard.addEventListener("click", (e) => e.stopPropagation()); // reading it doesn't open the row
    R.nameBtn.addEventListener("keydown", (e) => {
      if (e.key === "Escape") R.tr.classList.add("su-note-hush");
    });
    R.nameBtn.addEventListener("blur", () => R.tr.classList.remove("su-note-hush"));
    R.noteWrap.addEventListener("mouseleave", () => R.tr.classList.remove("su-note-hush"));
    // The FILE tag, at the right of the name (a link to the statement).
    R.marks = el("span", { class: "su-marks" });
    // MISSING itself shows in the empty Total box; the full sentence stays here for screen readers.
    R.warnEl = el("span", { class: "su-warn" });
    R.stateEl = el("span", { class: "su-rowstate" });
    // ONE-OFF: added to this month only, not on the monthly list (Todd 2026-12-18).
    R.oneOffEl = el("span", { class: "su-tag su-tag-oneoff", text: "One-off", title: "Added to this month only" });
    R.oneOffEl.hidden = !line.oneOff;
    R.nameTd = el("th", { scope: "row", class: "su-c-name" },
      el("span", { class: "su-namebox" }, R.noteWrap, R.oneOffEl, R.warnEl, R.stateEl, R.marks));
    R.stateTd = el("td", { class: "su-c-state" });
    R.totalTd = el("td", { class: "su-c-total num" });
    R.tickTds = {};
    for (const [k] of TICKS) R.tickTds[k] = el("td", { class: "su-c-tick" });
    // One line: name, statement, REC, then the heroes: Total and Paid (Todd 2026-10-31).
    R.tr.append(R.nameTd, R.stateTd, R.tickTds.reconciled, R.totalTd, R.tickTds.paid);

    // The detail line: the note and the statement file.
    R.noteBox = el("div", { class: "su-det-note" });
    R.fileBox = el("div", { class: "su-det-file" });
    R.detailTr = el("tr", { class: "su-detail", id: R.detailId },
      el("td", { colspan: "5" }, el("div", { class: "su-det" },
        el("span", { class: "su-det-label", text: "Note" }), R.noteBox,
        el("span", { class: "su-det-label", text: "Statement file" }), R.fileBox)));
    if (canEdit) {
      const del = el("button", {
        type: "button", class: "hs-btn hs-btn-stop su-mini", text: `Remove from ${monthName(pane.period)}`,
        "aria-label": `Remove ${R.name} from ${P.longLabel(pane.period)}`,
      });
      del.addEventListener("click", () => removeLine(R));
      // Todd 2026-12-22: a line put in the wrong section moves down to Individual invoices.
      const move = el("button", {
        type: "button", class: "hs-btn su-mini", text: "Move to individual invoices",
        "aria-label": `Move ${R.name} in ${P.longLabel(pane.period)} to individual invoices`,
      });
      move.addEventListener("click", () => moveDown(R));
      R.detailTr.firstChild.firstChild.append(el("span", { class: "su-det-label" }), el("div", { class: "su-det-del" }, move, del));
    }
    R.detailTr.hidden = true;

    R.msgId = `su-msg-${key}`;
    R.msgTd = el("td", { colspan: "5", id: R.msgId });
    R.msgTr = el("tr", { class: "su-msgrow" }, R.msgTd);
    R.msgTr.hidden = true;

    R.nameBtn.addEventListener("click", () => toggleDetail(R));
    // A click anywhere on the row that isn't a control opens or closes it too.
    R.tr.addEventListener("click", (e) => {
      if (e.target.closest("input, label, button, a, select, textarea")) return;
      toggleDetail(R);
    });

    if (canEdit) buildEditCells(R);
    else buildReadCells(R);
    renderFile(R);
    renameRow(R, R.name, true);
    return R;
  }

  function toggleDetail(R, force) {
    R.open = force == null ? !R.open : !!force;
    R.detailTr.hidden = !R.open;
    R.nameBtn.setAttribute("aria-expanded", R.open ? "true" : "false");
    R.tr.classList.toggle("su-row-open", R.open);
  }

  function buildReadCells(R) {
    const l = R.server;
    const cls = l.state === "have" ? "hs-badge-teal" : l.state === "na" ? "hs-badge-na" : "hs-badge-check";
    R.stateTd.replaceChildren(el("span", { class: `hs-badge su-badge ${cls}`, text: l.state === "have" ? "Have" : STATE_WORD[l.state] || l.state }));
    if (isMissing(l)) R.totalTd.replaceChildren(el("span", { class: "su-total-missing", text: "Missing", title: missingSentence(l) }));
    else R.totalTd.textContent = l.state === "na" && l.totalCents == null ? DASH : P.dollars(l.totalCents || 0);
    for (const [k, label] of TICKS) {
      if (k === "paid") R.tickTds[k].replaceChildren(el("span", { class: "su-paid su-paid-ro" + (l[k] ? " su-paid-on" : ""), text: "Paid", "aria-label": l[k] ? "Paid" : "Not paid" }));
      else R.tickTds[k].replaceChildren(l[k] ? el("span", { class: "su-tick-ro", text: CHECK, "aria-label": label, role: "img" }) : "");
    }
    R.noteBox.replaceChildren(el("span", { class: "su-note-ro", text: l.note || "No note." }));
  }

  function buildEditCells(R) {
    // The statement state: one of three, as radios (arrow keys move and choose).
    R.radioGroup = el("div", { class: "su-seg", role: "radiogroup" });
    R.radios = {};
    // A click chooses at once. Arrow keys move through the choices (each step checks one), so the
    // line saves once the user settles on one: a short pause, Space or Enter, or leaving the choice.
    R.stKeys = false;
    R.stTimer = 0;
    for (const [v, label] of STATES) {
      const input = el("input", { type: "radio", name: `su-st-${R.pane.period}-${R.id}`, value: v });
      input.addEventListener("change", () => {
        if (!input.checked) return;
        const byKeys = R.stKeys;
        R.stKeys = false;
        clearTimeout(R.stTimer);
        R.stTimer = 0;
        if (byKeys) R.stTimer = setTimeout(() => flushState(R), STATE_PAUSE_MS);
        else commit(R);
      });
      R.radios[v] = input;
      R.radioGroup.append(el("label", { class: `su-seg-opt su-seg-${v}` }, input, el("span", { text: label })));
    }
    R.radioGroup.addEventListener("keydown", (e) => {
      if (/^Arrow/.test(e.key)) R.stKeys = true;
      else if (e.key === " " || e.key === "Enter") flushState(R);
    });
    R.radioGroup.addEventListener("focusout", (e) => {
      if (!R.radioGroup.contains(e.relatedTarget)) flushState(R);
    });
    R.stateTd.replaceChildren(R.radioGroup);

    R.totalIn = el("input", {
      class: "su-in su-in-total", type: "text", inputmode: "decimal", autocomplete: "off",
      spellcheck: "false", maxlength: "20",
    });
    R.totalIn.addEventListener("blur", () => {
      const v = P.parseDollars(R.totalIn.value);
      if (!Number.isNaN(v)) {
        const tidy = v == null ? "" : P.dollars(v);
        if (tidy !== R.totalIn.value) R.totalIn.value = tidy;
      }
      // Confirm a changed total before saving (Todd 2026-12-01); Cancel puts the old one back.
      if (R.totalIn.value !== R.committed.total) {
        const was = R.committed.total || "nothing";
        const now = R.totalIn.value || "nothing";
        if (!confirm(`Change the total for ${R.name} from ${was} to ${now}?`)) {
          R.totalIn.value = R.committed.total;
          return;
        }
      }
      R.committed.total = R.totalIn.value;
      commit(R);
    });
    R.totalIn.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.isComposing) {
        e.preventDefault();
        R.totalIn.blur();
        R.totalIn.focus();
      }
    });
    R.totalTd.replaceChildren(R.totalIn);

    R.ticks = {};
    for (const [k, label] of TICKS) {
      const input = el("input", { type: "checkbox" });
      // 0.2.7 (m28-contracts.md section 2): on Supplier accounts only users.admin ticks Paid.
      if (k === "paid" && !canPay()) {
        input.disabled = true;
        input.title = "Admin ticks paid";
      }
      // Confirm every Paid and Reconciled change (Todd 2026-12-01); Cancel undoes the click.
      input.addEventListener("change", () => {
        const on = input.checked;
        if (!confirm(`${on ? "Mark" : "Unmark"} ${R.name} as ${label.toLowerCase()}?`)) {
          input.checked = !on;
          return;
        }
        commit(R);
      });
      R.ticks[k] = input;
      if (k === "paid") R.tickTds[k].replaceChildren(el("label", { class: "su-paid", title: input.title || label }, input, el("span", { class: "su-paid-word", text: "Paid" })));
      else R.tickTds[k].replaceChildren(el("label", { class: "su-tick", title: label }, input));
    }

    R.noteIn = el("input", {
      class: "su-in su-in-note", type: "text", autocomplete: "off", maxlength: "500",
    });
    R.noteIn.addEventListener("blur", () => {
      R.committed.note = R.noteIn.value;
      commit(R);
    });
    R.noteIn.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.isComposing) {
        e.preventDefault();
        R.noteIn.blur();
        R.noteIn.focus();
      }
    });
    R.noteBox.replaceChildren(R.noteIn);

    setAllUi(R, R.server);
  }

  // Puts a line's values into the row's controls.
  function setAllUi(R, line) {
    R.committed = { total: lineTotalText(line), note: line.note || "" };
    if (!canEdit) {
      buildReadCells(R);
      return;
    }
    for (const [v] of STATES) R.radios[v].checked = line.state === v;
    R.totalIn.value = R.committed.total;
    R.noteIn.value = R.committed.note;
    for (const [k] of TICKS) R.ticks[k].checked = !!line[k];
  }

  function renameRow(R, name, force) {
    if (name === R.name && !force) return;
    R.name = name;
    R.nameText.textContent = name;
    const month = P.longLabel(R.pane.period);
    R.nameBtn.setAttribute("aria-label", `${name}, ${month}: note and statement file`);
    R.nameBtn.title = name;
    if (!canEdit) return;
    R.radioGroup.setAttribute("aria-label", `Statement, ${name}, ${month}`);
    R.totalIn.setAttribute("aria-label", `Total, ${name}, ${month}`);
    R.noteIn.setAttribute("aria-label", `Note, ${name}, ${month}`);
    for (const [k, label] of TICKS) R.ticks[k].setAttribute("aria-label", `${label}, ${name}, ${month}`);
    renderFile(R);
  }

  function renderFile(R) {
    const f = R.server.file;
    const kids = [];
    if (f) {
      const a = el("a", { class: "su-file", href: f.url, target: "_blank", rel: "noopener", text: f.name });
      a.setAttribute("aria-label", `Statement for ${R.name}: ${f.name} (opens in a new tab)`);
      kids.push(a);
    } else if (!canEdit) {
      kids.push(el("span", { class: "su-none", text: "None" }));
    }
    if (canEdit && !R.stale) {
      const tools = el("span", { class: "su-filetools" });
      const attach = el("button", {
        type: "button", class: "hs-btn su-mini",
        text: f ? "Replace" : "Attach",
        "aria-label": f ? `Replace the statement for ${R.name}` : `Attach a statement for ${R.name}`,
      });
      attach.addEventListener("click", () => pickFor(R));
      tools.append(attach);
      if (f) {
        const rm = el("button", {
          type: "button", class: "hs-btn hs-btn-stop su-mini", text: "Remove",
          "aria-label": `Remove the statement for ${R.name}`,
        });
        rm.addEventListener("click", () => removeFile(R));
        tools.append(rm);
      }
      kids.push(tools);
    }
    R.fileBox.replaceChildren(...kids);
    R.fileBox.classList.toggle("su-bad-cell", !!R.fileError);
  }

  // The row's small marks: Note / File when there is one, the missing-information warning, and the
  // total's placeholder ($0.00 when missing, a dash for N/A).
  function renderInfo(R) {
    const l = R.server;
    // A paid line is greyed out, so only outstanding lines stand out (Todd 2026-12-01); an N/A line
    // (no statement to expect) is greyed the same way (Todd 2026-12-03).
    R.tr.classList.toggle("su-row-paid", !!l.paid || l.state === "na");
    // A month not started yet: its unsaved lines are the monthly list as it is now, shown quietly.
    R.tr.classList.toggle("su-row-future", !started(l.period) && !l.saved);
    R.oneOffEl.hidden = !l.oneOff;
    R.marks.replaceChildren();
    if (l.file) {
      R.marks.append(el("a", {
        class: "su-tag su-tag-file", href: l.file.url, target: "_blank", rel: "noopener", text: "File",
        title: `${l.file.name} (opens in a new tab)`,
        "aria-label": `Statement for ${R.name}: ${l.file.name} (opens in a new tab)`,
      }));
    }
    renderNoteCard(R);
    R.warnEl.replaceChildren();
    const missing = isMissing(l);
    if (missing) {
      R.warnEl.append(el("span", { class: "su-warn-long", text: missingSentence(l) }));
      R.tr.classList.add("su-row-missing");
    } else {
      R.tr.classList.remove("su-row-missing");
    }
    if (canEdit) {
      R.totalIn.placeholder = l.state === "na" ? DASH : missing ? "Missing" : "$0.00";
      R.totalIn.classList.toggle("su-in-missing", missing);
      if (missing) R.totalIn.title = missingSentence(l);
      else R.totalIn.removeAttribute("title");
    } else buildReadCells(R);
  }

  // The note card: the whole note and the statement file, for a line with a note.
  function renderNoteCard(R) {
    const l = R.server;
    R.tr.classList.toggle("su-row-note", !!l.note);
    R.noteCard.replaceChildren();
    if (!l.note) {
      R.nameBtn.removeAttribute("aria-describedby");
      return;
    }
    R.noteCard.append(el("span", { class: "su-notecard-label", text: "Note" }), el("span", { class: "su-notecard-text", text: l.note }));
    if (l.file) {
      R.noteCard.append(el("span", { class: "su-notecard-file" },
        el("span", { class: "su-notecard-label su-notecard-label-file", text: "Statement file" }),
        el("a", { href: l.file.url, target: "_blank", rel: "noopener", text: l.file.name })));
    }
    R.noteCard.append(el("span", { class: "su-notecard-hint", text: canEdit ? "Open the name to change it." : "Open the name for the detail." }));
    R.nameBtn.setAttribute("aria-describedby", R.cardId);
  }

  // The row's message line (409, refused value, other errors) and its small saving state.
  function renderMsg(R) {
    const td = R.msgTd;
    td.replaceChildren();
    const box = el("div", { class: "su-msg" });
    let any = false;
    if (R.stale) {
      any = true;
      box.append(el("span", { class: "su-msg-text", text: R.stale.sentence }));
      const b = el("button", { type: "button", class: "hs-btn hs-btn-check su-mini", text: "Reload", "aria-label": `Reload the line for ${R.name}` });
      b.addEventListener("click", () => reloadRow(R, b));
      box.append(b);
      box.append(el("span", { class: "su-msg-hint", text: "Reloading shows the saved line; what you changed here is dropped." }));
    } else {
      for (const s of [R.refused && R.refused.sentence, R.error, R.fileError]) {
        if (!s) continue;
        any = true;
        box.append(el("span", { class: "su-msg-text", text: s }));
      }
    }
    if (any) td.append(box);
    R.msgTr.hidden = !any;

    // Orange outline on the refused cell; a refused note or a file problem opens the detail line.
    if (canEdit) {
      const field = R.refused ? R.refused.field : null;
      setBad(R.totalIn, field === "total", R);
      setBad(R.noteIn, field === "note", R);
      R.radioGroup.classList.toggle("su-bad", field === "state");
      if (field === "state") R.radioGroup.setAttribute("aria-describedby", R.msgId);
      else R.radioGroup.removeAttribute("aria-describedby");
      for (const [k] of TICKS) R.tickTds[k].classList.toggle("su-bad-cell", field === k);
      R.nameTd.classList.toggle("su-bad-cell", field === "row");
      if ((field === "note" || R.fileError) && !R.open) toggleDetail(R, true);
    }
    R.fileBox.classList.toggle("su-bad-cell", !!R.fileError);

    let st = R.flash;
    let cls = "su-rowstate";
    if (R.busy) st = R.busyText || "Saving...";
    else if (R.stale || R.refused || R.error) {
      st = "Not saved";
      cls += " su-rowstate-bad";
    }
    R.stateEl.textContent = st || "";
    R.stateEl.className = cls;
    renderInfo(R);
  }

  // A short note after a change ("Saved", "File attached") shows for a few seconds and then goes, so it
  // never keeps the supplier name cut short (Todd 2026-12-18). The CSS also gives it up before the name.
  const FLASH_MS = 4000;
  function flashRow(R, text) {
    R.flash = text;
    clearTimeout(R.flashTimer);
    R.flashTimer = setTimeout(() => {
      R.flashTimer = null;
      if (R.dead || R.flash !== text) return;
      R.flash = "";
      renderMsg(R);
    }, FLASH_MS);
  }

  function setBad(input, on, R) {
    input.classList.toggle("su-bad", on);
    if (on) {
      input.setAttribute("aria-invalid", "true");
      input.setAttribute("aria-describedby", R.msgId);
    } else {
      input.removeAttribute("aria-invalid");
      input.removeAttribute("aria-describedby");
    }
  }

  // Which cell a server's 400 sentence is about (the server names the value it refused).
  function fieldOf(sentence) {
    const s = String(sentence || "").toLowerCase();
    if (/total|amount|\$/.test(s)) return "total";
    if (/note/.test(s)) return "note";
    if (/reconcil/.test(s)) return "reconciled";
    if (/\bpaid\b/.test(s)) return "paid";
    if (/state|statement|have|waiting|n\/a/.test(s)) return "state";
    return "row";
  }

  // ------------------------------------------------------------------ saving ---

  // Runs fn after the line's earlier requests, one at a time.
  function enqueue(R, fn) {
    R.busy++;
    const p = R.chain.then(fn).catch((e) => {
      console.error(e); // a bug, not a refused request: those are handled inside fn
    }).finally(() => {
      R.busy--;
      if (!R.dead) renderMsg(R);
      R.pane.updateSummary();
    });
    R.chain = p;
    renderMsg(R);
    return p;
  }

  function uiState(R) {
    for (const [v] of STATES) if (R.radios[v].checked) return v;
    return R.server.state;
  }

  // The body to send, from the committed texts and the chosen state and ticks. A value that can't
  // be read is refused (its cell outlined) and the saved value is sent in its place, so the rest of
  // the line still saves.
  function buildBody(R) {
    let refused = null;
    let totalCents = P.parseDollars(R.committed.total);
    if (Number.isNaN(totalCents)) {
      refused = { field: "total", sentence: UNREADABLE_TOTAL, client: true };
      totalCents = R.server.totalCents;
    } else if (totalCents != null && Math.abs(totalCents) > MAX_CENTS) {
      refused = { field: "total", sentence: TOO_BIG_TOTAL, client: true };
      totalCents = R.server.totalCents;
    }
    const body = {
      state: uiState(R),
      totalCents: totalCents == null ? null : totalCents,
      note: R.committed.note.trim(),
      reconciled: R.ticks.reconciled.checked,
      paid: R.ticks.paid.checked,
    };
    return { body, refused };
  }

  function sameAsServer(R, body) {
    const l = R.server;
    return body.state === l.state && (body.totalCents ?? null) === (l.totalCents ?? null) &&
      body.note === (l.note || "") && body.reconciled === !!l.reconciled &&
      body.paid === !!l.paid;
  }

  // A statement state chosen with the arrow keys and still waiting for the pause: save it now.
  function flushState(R) {
    if (!R.stTimer) return;
    clearTimeout(R.stTimer);
    R.stTimer = 0;
    commit(R);
  }

  // Commits the line: queues one save, which reads the values when it runs, so changes made while
  // a save is in flight go in the next request and nothing is sent twice.
  function commit(R) {
    if (!canEdit || R.dead) return;
    if (R.stale) {
      renderMsg(R);
      return; // reload first; sending would only meet the same 409
    }
    // A refusal the browser can see shows at once, even with a save in flight.
    const pre = buildBody(R);
    if (pre.refused) {
      R.refused = pre.refused;
      renderMsg(R);
    } else if (R.refused && R.refused.client) {
      R.refused = null;
      renderMsg(R);
    }
    if (R.saveQueued) return;
    R.saveQueued = true;
    enqueue(R, () => {
      R.saveQueued = false;
      return save(R);
    });
  }

  async function save(R) {
    if (R.dead || R.stale) return;
    const { body, refused } = buildBody(R);
    if (sameAsServer(R, body)) {
      R.refused = refused;
      R.error = null;
      return;
    }
    const sentPeriod = R.pane.period;
    R.busyText = "Saving...";
    renderMsg(R);
    try {
      const line = await call("PUT", `${K.api}/months/${sentPeriod}/${R.id}`, Object.assign({}, body, { updatedAt: R.server.updatedAt }));
      if (R.dead) return;
      applyServer(R, line, body);
      R.refused = refused;
      R.error = null;
      flashRow(R, "Saved");
      say(`Saved the line for ${R.name}, ${P.longLabel(sentPeriod)}.`);
    } catch (e) {
      if (R.dead) return;
      R.flash = "";
      if (e.status === 409 && e.body && e.body.line) {
        R.stale = { sentence: e.body.error || "Someone else changed this line; reload it", line: e.body.line };
        R.refused = null;
        R.error = null;
        renderFile(R); // the file tools wait for the reload too
        say(`Not saved: ${R.stale.sentence}`);
      } else if (e.status === 400) {
        R.refused = { field: fieldOf(e.message), sentence: e.message, client: false };
        say(`Not saved: ${e.message}`);
      } else if (e.status === 404 && (await dropIfGone(R))) {
        // No longer listed in this month (archived elsewhere): the row has gone with a sentence.
      } else {
        R.error = `Not saved. ${e.message}`;
        say(R.error);
      }
    } finally {
      R.busyText = "";
    }
  }

  // Takes the server's line. A control the user has changed since `base` (what was sent, or what
  // the server had) keeps what they typed; the rest show the saved values.
  function applyServer(R, line, base) {
    R.server = line;
    renameRow(R, line.supplier.name);
    if (!canEdit) {
      buildReadCells(R);
      renderFile(R);
      return;
    }
    // Total and Note: the committed text takes the saved value unless it was changed after `base`;
    // a field being typed in keeps what is in it (its blur commits it).
    if (P.parseDollars(R.committed.total) === (base.totalCents ?? null)) {
      R.committed.total = lineTotalText(line);
      if (document.activeElement !== R.totalIn) R.totalIn.value = R.committed.total;
    }
    if (R.committed.note.trim() === (base.note || "")) {
      R.committed.note = line.note || "";
      if (document.activeElement !== R.noteIn) R.noteIn.value = R.committed.note;
    }
    if (uiState(R) === base.state) for (const [v] of STATES) R.radios[v].checked = line.state === v;
    for (const [k] of TICKS) {
      if (R.ticks[k].checked === !!base[k]) R.ticks[k].checked = !!line[k];
    }
    renderFile(R);
  }

  function baseOf(line) {
    return {
      state: line.state, totalCents: line.totalCents ?? null, note: line.note || "",
      reconciled: !!line.reconciled, paid: !!line.paid,
    };
  }

  // After a 404 on one line: the line as the server has it now. {gone: true} when the supplier isn't
  // listed in this month any more (archived elsewhere): the pane's rows are brought in line (unsaved
  // typing on other rows is kept) and the pane's status line says why the row went. Otherwise
  // {line}, or null when the month couldn't be loaded.
  async function lineNow(R) {
    const pane = R.pane;
    let m;
    try {
      m = await call("GET", `${K.api}/months/${pane.period}`);
    } catch (e) {
      return null;
    }
    if (R.dead) return { gone: true };
    const fresh = (m.lines || []).find((l) => l.supplier.id === R.id);
    if (fresh) return { line: fresh };
    pane.month = m;
    pane.syncRows(m.lines || []);
    pane.renderAfterSync();
    const s = `${R.name} isn't listed in ${P.longLabel(pane.period)} any more (it was archived elsewhere), so the change wasn't saved.`;
    pane.setStatus(s);
    say(s);
    return { gone: true };
  }
  async function dropIfGone(R) {
    const now = await lineNow(R);
    return !!(now && now.gone);
  }

  async function reloadRow(R, btn) {
    const pane = R.pane;
    if (btn) btn.disabled = true;
    let line = R.stale ? R.stale.line : null;
    try {
      const m = await call("GET", `${K.api}/months/${pane.period}`);
      if (R.dead) return;
      pane.month = m;
      const fresh = (m.lines || []).find((l) => l.supplier.id === R.id);
      if (!fresh) {
        // No longer listed in this month: show the month as it now is.
        R.stale = null;
        pane.syncRows(m.lines || [], { force: true });
        pane.renderAfterSync();
        say(`${R.name} isn't listed in ${P.longLabel(pane.period)} any more.`);
        return;
      }
      line = fresh;
    } catch (e) {
      if (!line) {
        toast(`Error: ${e.message}`);
        if (btn) btn.disabled = false;
        return;
      }
    }
    R.server = line;
    R.stale = null;
    R.refused = null;
    R.error = null;
    R.fileError = null;
    flashRow(R, "Reloaded");
    renameRow(R, line.supplier.name);
    setAllUi(R, line);
    renderFile(R);
    renderMsg(R);
    pane.updateSummary();
    say(`Reloaded the saved line for ${R.name}.`);
    const first = canEdit ? R.radios[line.state] || R.totalIn : null;
    if (first) first.focus();
  }

  // ------------------------------------------------------------------- files ---

  let pickRow = null;
  function pickFor(R) {
    if (!canEdit || R.stale) return;
    pickRow = R;
    const input = $("suPick");
    input.value = "";
    input.click();
  }

  function checkFile(file) {
    const ext = ((/\.([^.]+)$/.exec(file.name) || [])[1] || "").toLowerCase();
    if (!ACCEPT_EXT.includes(ext)) return "That file type isn't allowed: attach a PDF or a photo (JPEG or PNG)";
    if (file.size > MAX_BYTES) return "That file is too big (25 MB at most)";
    if (file.size === 0) return "That file is empty";
    return "";
  }

  function onPicked() {
    const R = pickRow;
    pickRow = null;
    const input = $("suPick");
    const file = input.files && input.files[0];
    input.value = "";
    if (!R || !file || R.dead) return;
    const bad = checkFile(file);
    if (bad) {
      R.fileError = bad;
      R.flash = "";
      renderMsg(R);
      focusFileTool(R);
      return;
    }
    const old = R.server.file;
    if (old && !confirm(`Replace the statement for ${R.name} (${old.name}) with ${file.name}?`)) {
      focusFileTool(R);
      return;
    }
    enqueue(R, async () => {
      if (R.dead) return;
      R.busyText = "Uploading...";
      renderMsg(R);
      const before = baseOf(R.server);
      try {
        const fd = new FormData();
        fd.append("file", file, file.name);
        const line = await call("POST", `${K.api}/months/${R.pane.period}/${R.id}/file`, fd);
        if (R.dead) return;
        if (R.stale) R.stale.line = line;
        else applyServer(R, line, before);
        R.fileError = null;
        flashRow(R, old ? "File replaced" : "File attached");
        say(`${old ? "Replaced" : "Attached"} the statement for ${R.name}: ${file.name}.`);
      } catch (e) {
        if (R.dead) return;
        R.flash = "";
        if (e.status === 404 && (await dropIfGone(R))) return;
        R.fileError = `Not attached. ${e.message}`;
        say(R.fileError);
      } finally {
        R.busyText = "";
      }
    }).then(() => focusFileTool(R));
  }

  function removeFile(R) {
    const f = R.server.file;
    if (!f || R.stale) return;
    if (!confirm(`Remove the statement ${f.name} from the line for ${R.name} (${P.longLabel(R.pane.period)})?`)) return;
    enqueue(R, async () => {
      if (R.dead) return;
      R.busyText = "Removing...";
      renderMsg(R);
      const before = baseOf(R.server);
      try {
        // The DELETE removes whatever file the line has, so first make sure it is still the one this
        // row shows: someone else may have replaced or removed it meanwhile.
        const now = await lineNow(R);
        if (R.dead || (now && now.gone)) return;
        if (!now) throw new Error("Couldn't check the statement first; try again");
        const saved = now.line.file;
        if (!saved || saved.id !== f.id) {
          // Show the file as saved now. The line's updatedAt stays as last seen, so a later change
          // to the row meets the 409 and its Reload.
          R.server = Object.assign({}, R.server, { file: saved || null });
          R.flash = "";
          R.fileError = saved
            ? `Not removed: someone else had replaced this statement with ${saved.name}.`
            : "Not removed: someone else had already removed this statement.";
          renderFile(R);
          say(R.fileError);
          return;
        }
        // fileId: the server refuses (409) if the line holds another file by the time this arrives.
        const line = await call("DELETE", `${K.api}/months/${R.pane.period}/${R.id}/file?fileId=${encodeURIComponent(f.id)}`);
        if (R.dead) return;
        applyServer(R, line, before);
        R.fileError = null;
        flashRow(R, "File removed");
        say(`Removed the statement for ${R.name}.`);
      } catch (e) {
        if (R.dead) return;
        R.flash = "";
        if (e.status === 404 || e.status === 409) {
          // Removed (or replaced) elsewhere meanwhile, or the supplier was archived: show the file as
          // saved now. The line's updatedAt stays as last seen, so a later change meets the 409.
          const now = await lineNow(R);
          if (now && now.gone) return;
          if (now && now.line) {
            R.server = Object.assign({}, R.server, { file: now.line.file });
            R.fileError = now.line.file
              ? `Not removed: someone else had already replaced this statement with ${now.line.file.name}.`
              : "Not removed: someone else had already removed this statement.";
            renderFile(R);
            say(R.fileError);
            return;
          }
        }
        R.fileError = `Not removed. ${e.message}`;
        say(R.fileError);
      } finally {
        R.busyText = "";
      }
    }).then(() => focusFileTool(R));
  }

  // Takes the supplier's line off this month (the server keeps it hidden, with an audit row); Undo
  // puts it back as it was. A line ticked Paid warns first: its payment leaves the month's total too
  // (Todd 2026-12-18), and the server wants ?confirm=paid for it.
  function paidSentence(R, month) {
    return `${R.name} is marked Paid in ${month}. Removing it takes its payment out of ${month}'s total too.`;
  }
  function removeLine(R) {
    if (R.dead) return;
    const month = P.longLabel(R.pane.period);
    let paid = !!R.server.paid;
    // As ticking Paid: admins only (the server refuses it too).
    if (paid && !canPay()) {
      R.error = `${R.name} is marked Paid in ${month}. Only an admin can remove it.`;
      renderMsg(R);
      say(R.error);
      return;
    }
    const ask = paid
      ? `${paidSentence(R, month)} Remove it from ${month}?`
      : `Remove ${R.name} from ${month}? It will no longer be listed in ${month}. You can undo this straight after.`;
    if (!confirm(ask)) return;
    enqueue(R, async () => {
      if (R.dead) return;
      R.busyText = "Removing...";
      renderMsg(R);
      const url = `${K.api}/months/${R.pane.period}/${R.id}`;
      try {
        try {
          await call("DELETE", paid ? `${url}?confirm=paid` : url);
        } catch (e) {
          // Ticked Paid by someone else meanwhile: ask again, with the warning.
          if (e.status !== 409 || !e.body || !e.body.paid || paid) throw e;
          if (!confirm(`${paidSentence(R, month)} Remove it from ${month}?`)) {
            R.busyText = "";
            renderMsg(R);
            return;
          }
          paid = true;
          await call("DELETE", `${url}?confirm=paid`);
        }
      } catch (e) {
        if (e.status !== 404) {
          R.busyText = "";
          R.error = `Not removed. ${e.message}`;
          renderMsg(R);
          say(R.error);
          return;
        }
      }
      R.busyText = "";
      const pane = R.pane;
      await pane.refresh().catch((e) => toast(`Error: ${e.message}`));
      loadOwing();
      const s = paid
        ? `Removed ${R.name} from ${month}; its payment is out of ${month}'s total.`
        : `Removed ${R.name} from ${month}.`;
      pane.setStatus(s, { undo: { id: R.id, name: R.name } });
      say(s);
    });
  }

  // Moves the line down to an individual invoice in the same month, with its amount, ticks, note
  // and file; the supplier comes off Monthly suppliers from then on (Todd 2026-12-22). Make a
  // supplier account on the invoice moves it back.
  function moveDown(R) {
    if (R.dead) return;
    const pane = R.pane;
    const month = P.longLabel(pane.period);
    if (R.server.paid && !canPay()) {
      R.error = `${R.name} is marked Paid in ${month}. Only an admin can move it.`;
      renderMsg(R);
      say(R.error);
      return;
    }
    if (isDirty(R)) {
      R.error = "Save or undo the changes on this line first.";
      renderMsg(R);
      say(R.error);
      return;
    }
    const cur = P.currentPeriod(todayISO());
    const from = pane.period > cur ? pane.period : cur;
    if (!confirm(`Move ${R.name} to individual invoices for ${month}? Its amount, ticks, note and file move with it, and ${R.name} comes off Monthly suppliers from ${P.longLabel(from)} on. Make a supplier account on the invoice moves it back.`)) return;
    enqueue(R, async () => {
      if (R.dead) return;
      R.busyText = "Moving...";
      renderMsg(R);
      let out;
      try {
        out = await call("POST", `/api/payables/from-supplier/${pane.period}/${R.id}`, {});
      } catch (e) {
        R.busyText = "";
        R.error = `Not moved. ${e.message}`;
        renderMsg(R);
        say(R.error);
        return;
      }
      R.busyText = "";
      loadSuppliers();
      loadOwing();
      for (const q of panes) {
        if (!q) continue;
        if (q.refresh) q.refresh().catch((e) => toast(`Error: ${e.message}`));
        if (q.ind) q.ind.load();
      }
      const kept = (out && out.keptLater) || [];
      let msg = `Moved ${R.name} to individual invoices for ${month}.`;
      if (kept.length) msg += ` It stays in ${kept.map((p) => P.longLabel(p)).join(", ")}, which already had a line for it.`;
      pane.setStatus(msg);
      say(msg);
    });
  }

  // Undo of Remove from <month>: puts the line back as it was.
  async function undoRemove(pane, who) {
    const month = P.longLabel(pane.period);
    try {
      await call("POST", `${K.api}/months/${pane.period}`, { supplierId: who.id });
    } catch (e) {
      pane.setStatus(`Not put back. ${e.message}`);
      say(`Not put back. ${e.message}`);
      return;
    }
    await pane.refresh().catch((e) => toast(`Error: ${e.message}`));
    loadOwing();
    const s = `Put ${who.name} back on ${month}.`;
    pane.setStatus(s);
    say(s);
  }

  function focusFileTool(R) {
    if (R.dead) return;
    const b = R.fileBox.querySelector("button");
    if (b) b.focus();
  }

  // ------------------------------------------------------------ dirty lines ---

  function isDirty(R) {
    if (!canEdit) return false;
    if (R.busy || R.stale || R.refused || R.error) return true;
    const t = P.parseDollars(R.totalIn.value);
    const b = {
      state: uiState(R), totalCents: Number.isNaN(t) ? NaN : t, note: R.noteIn.value.trim(),
      reconciled: R.ticks.reconciled.checked, paid: R.ticks.paid.checked,
    };
    return !sameAsServer(R, b);
  }
  function dirtyRows() {
    return allRows().filter(isDirty);
  }

  // Lets a focused field commit, then waits for every line's requests.
  async function settle() {
    const rows = allRows();
    const a = document.activeElement;
    if (a && rows.some((R) => R.tr.contains(a) || R.detailTr.contains(a)) && typeof a.blur === "function") {
      a.blur();
      a.focus();
    }
    await Promise.all(allRows().map((R) => R.chain));
  }

  async function confirmLeave() {
    await settle();
    const dirty = dirtyRows();
    if (!dirty.length) return true;
    const names = dirty.slice(0, 5).map((R) => `${R.name} (${P.label(R.pane.period)})`).join(", ") + (dirty.length > 5 ? ", ..." : "");
    return confirm(`Some lines aren't saved (${names}). Leave them unsaved?`);
  }

  // ------------------------------------------------------------- a month pane ---

  // One month's column: its heading, Left to pay, and the compact list. `slot` is 0, 1 or 2 (before,
  // centre, after).
  function makePane(period, slot) {
    const pane = { period, slot, month: null, rows: [], loadSeq: 0 };
    const label = P.longLabel(period);
    const isCurrent = period === current;
    const headId = `su-col-h-${slot}`;
    pane.statusEl = el("p", { class: "su-status", role: "status" });
    pane.emptyEl = el("p", { class: "su-empty" });
    pane.emptyEl.hidden = true;
    pane.leftValue = el("span", { class: "su-left-value", text: DASH });
    pane.leftMissing = el("span", { class: "su-left-missing" });
    pane.leftMeta = el("span", { class: "su-left-meta" });
    // How many lines have a note and a file (0.2.32, supplier-notes-plan.md option C).
    pane.leftNotes = el("span", { class: "su-left-note" });
    pane.leftFiles = el("span", { class: "su-left-file" });
    pane.leftTags = el("span", { class: "su-left-tags" }, pane.leftNotes, pane.leftFiles);
    pane.tbody = el("tbody");
    const headRow = el("tr", null,
      el("th", { scope: "col", class: "su-c-name", text: K.One }),
      el("th", { scope: "col", class: "su-c-state", text: "Statement" }),
      ...[["reconciled", "REC"]].map(([k, t]) => el("th", { scope: "col", class: "su-c-tick" },
        el("abbr", { title: TICKS.find((x) => x[0] === k)[1], "aria-label": TICKS.find((x) => x[0] === k)[1], text: t }))),
      el("th", { scope: "col", class: "su-c-total num", text: "Total" }),
      el("th", { scope: "col", class: "su-c-paid", text: "Paid" }));
    pane.table = el("table", { class: "su-table", "aria-labelledby": headId }, el("thead", null, headRow), pane.tbody);
    pane.table.hidden = true;
    // Add to <month>: a one-off for this month only, or a supplier used before (Todd 2026-12-18).
    pane.addLine = null;
    if (canEdit) {
      const addBtn = el("button", {
        type: "button", class: "hs-btn su-mini", text: `Add to ${monthName(period)}`,
        "aria-label": `Add a supplier to ${label} only`,
      });
      addBtn.addEventListener("click", () => openAdd(pane, addBtn));
      pane.addLine = el("div", { class: "su-addline" }, addBtn, el("span", { text: "a one-off, or a supplier used before" }));
    }
    pane.root = el("section", {
      class: `su-col su-col-${["before", "centre", "after"][slot]}${isCurrent ? " su-col-cur" : ""}${started(period) ? "" : " su-col-future"}`,
      "aria-labelledby": headId,
    },
      el("div", { class: "su-col-head" },
        el("h2", { class: "su-col-month", id: headId, text: label }),
        isCurrent ? el("span", { class: "su-col-tag", text: "This month" }) : null,
        pane.minBtn = el("button", { class: "su-min-btn", type: "button" })),
      el("div", { class: "su-left" },
        el("span", { class: "su-left-label", text: "Left to pay" }),
        pane.leftValue, pane.leftMissing, pane.leftMeta, pane.leftTags, pane.leftDue = el("ul", { class: "su-left-due" })),
      pane.statusEl, pane.emptyEl,
      pane.table, pane.addLine);
    // Minimise a month to a small summary tile (Todd 2026-12-01). Remembered per month in this browser: "1" minimised,
    // "0" expanded, but only once the person has pressed the button. Until then (0.2.61) a month that hasn't started
    // and has nothing entered in it opens minimised, and any other month opens in full.
    const minKey = `su-min-${K.page}-${period}`;
    pane.setMin = (on) => {
      pane.root.classList.toggle("su-col-min", on);
      pane.minBtn.textContent = on ? "Expand" : "Minimise";
      pane.minBtn.setAttribute("aria-expanded", String(!on));
      pane.minBtn.setAttribute("aria-label", `${on ? "Expand" : "Minimise"} ${label}`);
    };
    let chosen = null; // the person's own Minimise or Expand always wins
    try { chosen = localStorage.getItem(minKey); } catch (e) { /* storage off */ }
    pane.minBtn.addEventListener("click", () => {
      chosen = pane.root.classList.contains("su-col-min") ? "0" : "1";
      pane.setMin(chosen === "1");
      try { localStorage.setItem(minKey, chosen); } catch (e) { /* storage off */ }
    });
    pane.setMin(chosen != null ? chosen === "1" : !started(period));
    // As the month loads and after every change: opens up once something is in it. It never shuts by itself.
    pane.openIfUsed = () => {
      if (chosen == null && (pane.failed || (pane.ind && pane.ind.failed) || pane.hasEntries())) pane.setMin(false);
    };
    // Has anything been put in this month by a person? The unsaved lines are only the monthly list, and a repeating
    // invoice lists itself (it shows on the minimised tile); anything late, paid, ticked or with a file counts.
    pane.hasEntries = () =>
      pane.rows.some((R) => {
        const l = R.server;
        return isDirty(R) || (l.saved && (l.state !== "waiting" || l.totalCents != null || l.note || l.file || l.reconciled || l.paid || l.oneOff));
      }) ||
      (!!pane.ind && pane.ind.lines().some((l) => !l.recurrence || l.paid || l.reconciled || l.file || (l.dueDate && l.dueDate < today)));
    pane.renderDue = () => {
      const due = started(period) || !pane.ind ? [] : pane.ind.lines().filter((l) => !l.paid);
      pane.leftDue.replaceChildren(...due.map((l) => el("li", null,
        el("span", { text: l.payee }),
        l.amountCents == null ? el("span", { class: "su-left-nofig", text: "No figure yet" }) : el("span", { text: P.dollars(l.amountCents) }),
        el("small", { text: l.dueDate ? `Due ${longDate(l.dueDate)}` : "No due date" }))));
      pane.leftDue.hidden = !due.length;
    };
    // 0.2.7 (m28-contracts.md section 2): Individual invoices, below the supplier accounts.
    pane.ind = null;
    if (K === KINDS.supplier && window.Payables) {
      pane.ind = window.Payables.block(period, {
        canEdit,
        canPay: canPay(),
        onLoad: () => pane.updateSummary(),
        onChange: (info) => {
          if (info && info.suppliersChanged) {
            loadSuppliers();
            for (const q of panes) if (q && q.refresh) q.refresh().catch(() => {});
          }
          for (const q of panes) if (q && q !== pane && q.ind) q.ind.load();
        },
      });
      pane.root.append(pane.ind.root);
    }

    // The pane's status line; opts.undo {id, name} adds an Undo for Remove from <month>.
    pane.setStatus = (text, opts) => {
      pane.statusEl.textContent = text || "";
      const who = opts && opts.undo;
      if (who && canEdit) {
        const b = el("button", { type: "button", class: "hs-btn su-mini su-undo", text: "Undo", "aria-label": `Undo: put ${who.name} back on ${label}` });
        b.addEventListener("click", once(b, () => undoRemove(pane, who)));
        pane.statusEl.append(" ", b);
      }
    };

    // Brings the rows in line with the lines: new ones are made, gone ones removed, and a row with
    // something unsaved keeps it (unless force).
    pane.syncRows = (lines, opts) => {
      const force = !!(opts && opts.force);
      const byId = new Map(pane.rows.map((R) => [R.id, R]));
      const next = [];
      for (const line of lines) {
        let R = byId.get(line.supplier.id);
        if (R) {
          byId.delete(R.id);
          if (force || !isDirty(R)) {
            R.server = line;
            R.stale = null;
            R.refused = null;
            R.error = null;
            R.fileError = null;
            renameRow(R, line.supplier.name);
            setAllUi(R, line);
            renderFile(R);
          } else {
            renameRow(R, line.supplier.name);
          }
        } else {
          R = makeRow(pane, line);
        }
        next.push(R);
      }
      for (const R of byId.values()) R.dead = true;
      pane.rows = next;
      pane.tbody.replaceChildren();
      for (const R of pane.rows) {
        pane.tbody.append(R.tr, R.detailTr, R.msgTr);
        renderMsg(R);
      }
    };

    pane.renderAfterSync = () => {
      const has = pane.rows.length > 0;
      pane.table.hidden = !has;
      pane.emptyEl.hidden = has;
      pane.emptyEl.textContent = has ? "" :
        `No ${K.many} are listed for ${label}.` + (canEdit ? ` Add one with Add to ${monthName(period)} below.` : "");
      pane.updateSummary();
    };

    pane.counts = () => {
      const c = { have: 0, waiting: 0, na: 0, listed: pane.rows.length, totalCents: 0, withTotal: 0, reconciled: 0, paid: 0, leftCents: 0, missing: 0, notes: 0, files: 0 };
      for (const R of pane.rows) {
        const l = R.server;
        if (c[l.state] != null) c[l.state]++;
        // N/A lines are not part of the statements total (Todd 2026-12-03).
        if (l.totalCents != null && l.state !== "na") {
          c.totalCents += l.totalCents;
          c.withTotal++;
        }
        if (!l.paid && l.state !== "na" && l.totalCents != null) c.leftCents += l.totalCents;
        if (isMissing(l)) c.missing++;
        if (l.note) c.notes++;
        if (l.file) c.files++;
        for (const [k] of TICKS) if (l[k]) c[k]++;
      }
      return c;
    };

    pane.updateSummary = () => {
      owingSoon();
      pane.renderDue();
      pane.openIfUsed();
      if (!pane.month) {
        pane.leftValue.textContent = DASH;
        pane.leftMissing.textContent = "";
        pane.leftMeta.textContent = "";
        pane.leftNotes.textContent = "";
        pane.leftFiles.textContent = "";
        return;
      }
      const c = pane.counts();
      // 0.2.7: Left to pay and the missing count include the individual invoices.
      if (pane.ind) {
        c.leftCents += pane.ind.leftCents();
        if (started(period)) c.missing += pane.ind.missing();
      }
      if (!started(period)) {
        // Not started (Todd 2026-12-18): no missing count; the list is the monthly list as it is now.
        pane.leftValue.textContent = c.leftCents ? P.dollars(c.leftCents) : DASH;
        pane.leftMissing.textContent = "Not started";
        pane.leftMeta.textContent = `Fills from Monthly suppliers on 1 ${monthName(period)}. Until then it shows them as they are now.`;
        pane.leftNotes.textContent = c.notes ? `${c.notes} ${c.notes === 1 ? "note" : "notes"}` : "";
        pane.leftFiles.textContent = c.files ? `${c.files} ${c.files === 1 ? "file" : "files"}` : "";
        return;
      }
      pane.leftValue.textContent = P.dollars(c.leftCents);
      pane.leftMissing.textContent = c.missing
        ? `${c.missing} missing ${DASH} total not final`
        : "";
      pane.leftMeta.textContent = c.listed
        ? `${countsLine(c)}. Statements ${P.dollars(c.totalCents)}. Paid ${c.paid} of ${c.listed}.`
        : "";
      pane.leftNotes.textContent = c.notes ? `${c.notes} ${c.notes === 1 ? "note" : "notes"}` : "";
      pane.leftFiles.textContent = c.files ? `${c.files} ${c.files === 1 ? "file" : "files"}` : "";
    };

    pane.load = async (opts) => {
      const seq = ++pane.loadSeq;
      pane.setStatus("Loading...");
      try {
        const m = await call("GET", `${K.api}/months/${period}`);
        if (seq !== pane.loadSeq) return;
        pane.month = m;
        pane.failed = false;
        pane.setStatus(opts && opts.notice ? opts.notice : "");
        pane.syncRows(m.lines || []);
        pane.renderAfterSync();
        if (pane.ind) pane.ind.load();
      } catch (e) {
        if (seq !== pane.loadSeq) return;
        pane.month = null;
        pane.failed = true; // the message is under the tile, so the month shows in full
        for (const R of pane.rows) R.dead = true;
        pane.rows = [];
        pane.tbody.replaceChildren();
        pane.table.hidden = true;
        pane.emptyEl.hidden = true;
        pane.setStatus(`Couldn't load ${label}: ${e.message}`);
        pane.updateSummary();
      }
    };

    // Again, after a change to the suppliers (unsaved lines keep their values).
    pane.refresh = async () => {
      const seq = ++pane.loadSeq;
      const m = await call("GET", `${K.api}/months/${period}`);
      if (seq !== pane.loadSeq) return;
      pane.month = m;
      pane.setStatus("");
      pane.syncRows(m.lines || []);
      pane.renderAfterSync();
    };

    pane.kill = () => {
      pane.loadSeq++;
      for (const R of pane.rows) {
        R.dead = true;
        clearTimeout(R.stTimer);
      }
      pane.rows = [];
    };
    return pane;
  }

  // ---------------------------------------------------- money still owing ---
  function renderOwe(box, title, list, totalCents, none, totalLabel) {
    box.replaceChildren(el("h2", { text: title }));
    if (!list.length) {
      box.append(el("p", { class: "su-owe-none", text: none }));
      return;
    }
    const ul = el("ul", { class: "su-owe-list" });
    for (const m of list) {
      const a = el("a", { href: `${K.page}?period=${m.period}`, title: `${m.count} not paid` },
        el("span", { text: m.label }), el("span", { class: "su-owe-amt", text: P.dollars(m.cents) }));
      a.addEventListener("click", (e) => {
        if (e.ctrlKey || e.metaKey || e.shiftKey || e.button) return;
        e.preventDefault();
        goMonth(m.period);
      });
      ul.append(el("li", null, a));
    }
    box.append(ul, el("div", { class: "su-owe-total" }, el("span", { text: totalLabel || "Total" }), el("span", { text: P.dollars(totalCents) })));
  }
  // The summary changes as lines save; the side panels catch up once things have been quiet a moment.
  let owingTimer = null;
  function owingSoon() {
    clearTimeout(owingTimer);
    owingTimer = setTimeout(loadOwing, 1500);
  }
  async function loadOwing() {
    try {
      const d = await call("GET", `${K.api}/outstanding`);
      renderOwe($("suOweBefore"), "Still unpaid, earlier months", d.before, d.beforeCents, "Nothing unpaid from earlier months.");
      renderOwe($("suOweAfter"), `Owing, next ${d.aheadMonths} months`, d.after, d.afterCents, `Nothing owing in the next ${d.aheadMonths} months.`, `Total, next ${d.aheadMonths} months`);
    } catch (e) {
      $("suOweBefore").replaceChildren();
      $("suOweAfter").replaceChildren();
    }
  }

  // A column for a month there is no list for (before the history starts, or too far ahead).
  function makeGap(period, slot) {
    const before = period < P.HISTORY_START;
    return el("section", { class: `su-col su-col-gap su-col-${["before", "centre", "after"][slot]}` },
      el("div", { class: "su-col-head" }, el("h2", { class: "su-col-month", text: P.longLabel(period) })),
      el("p", {
        class: "su-empty",
        text: before
          ? `The lists start in ${P.longLabel(P.HISTORY_START)}.`
          : `The lists go up to ${P.longLabel(lastPeriod())}.`,
      }));
  }

  function countsLine(c) {
    return `Have ${c.have}, Waiting ${c.waiting}, N/A ${c.na} of ${c.listed}`;
  }

  async function showMonths(p, opts) {
    for (const pn of panes) if (pn) pn.kill();
    centre = p;
    if (!(opts && opts.keepUrl)) syncUrl();
    renderHeader();
    const cols = $("suCols");
    cols.replaceChildren();
    panes = [-1, 0, 1].map((d, slot) => {
      const per = P.addMonths(p, d);
      if (!inRange(per)) {
        cols.append(makeGap(per, slot));
        return null;
      }
      const pn = makePane(per, slot);
      cols.append(pn.root);
      return pn;
    });
    await Promise.all(panes.map((pn) => pn && pn.load(pn.slot === 1 ? { notice: opts && opts.notice } : null)));
  }

  async function goMonth(to) {
    if (!to || !inRange(to) || to === centre) return;
    const centreBefore = centre;
    if (!(await confirmLeave())) return;
    await showMonths(to);
    // Slide the months in from the side you moved towards, like turning a carousel.
    const cols = $("suCols");
    cols.classList.remove("su-slide-l", "su-slide-r");
    void cols.offsetWidth;
    cols.classList.add(to > centreBefore ? "su-slide-l" : "su-slide-r");
  }

  // ------------------------------------------------- Monthly suppliers, Add to ---

  // Every supplier (archived too), for Add to <month>'s choices.
  async function loadSuppliers() {
    if (!canEdit) return;
    try {
      const data = await call("GET", `${K.api}?all=1`);
      suppliers = data.suppliers || [];
    } catch (e) {
      suppliers = [];
    }
  }

  // Runs an action with its control disabled until it finishes, so a double click can't send it twice.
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

  // After a change to the suppliers: the list and the three months again.
  async function afterSupplierChange() {
    await settle();
    await Promise.all([loadSuppliers(), loadOwing(), ...panes.map((pn) => pn && pn.refresh())]);
  }

  // A name folded for matching, as the server does (lib/suppliers.js foldName).
  function fold(name) {
    return String(name).trim().normalize("NFC").toLocaleLowerCase("en-AU");
  }

  // Add to <month> (Todd 2026-12-18): a supplier used before (picked from the list), or a new name,
  // which becomes a one-off in that month only.
  let adding = null; // {pane, from: the button}
  function openAdd(pane, from) {
    adding = { pane, from };
    const label = P.longLabel(pane.period);
    const listedIds = new Set(pane.rows.map((R) => R.id));
    const list = $("suAddList");
    list.replaceChildren(...suppliers.filter((s) => !listedIds.has(s.id)).map((s) => el("option", { value: s.name })));
    $("suAddTitle").textContent = `Add to ${label}`;
    $("suAddNote").textContent = `Pick a supplier used before, or type a new name. It is added to ${label} only (a new name shows as One-off). To list a supplier every month, use Monthly suppliers.`;
    $("suAddOk").textContent = `Add to ${monthName(pane.period)}`;
    $("suAddError").textContent = "";
    $("suAddName").value = "";
    $("suAddOk").disabled = false;
    $("suAddDlg").showModal();
    $("suAddName").focus();
  }

  async function submitAdd(e) {
    e.preventDefault();
    const ok = $("suAddOk");
    if (ok.disabled || !adding) return;
    const { pane, from } = adding;
    const name = $("suAddName").value.trim();
    if (!name) {
      $("suAddError").textContent = `Give the ${K.one} a name`;
      $("suAddName").focus();
      return;
    }
    const known = suppliers.find((s) => fold(s.name) === fold(name));
    ok.disabled = true;
    $("suAddError").textContent = "";
    try {
      const line = await call("POST", `${K.api}/months/${pane.period}`, known ? { supplierId: known.id } : { name });
      $("suAddDlg").close();
      const s = `Added ${line.supplier.name} to ${P.longLabel(pane.period)}${line.oneOff ? " (one-off)" : ""}.`;
      await afterSupplierChange();
      pane.setStatus(s);
      say(s);
      const R = pane.rows.find((x) => x.id === line.supplier.id);
      if (R && R.radios) (R.radios[R.server.state] || R.totalIn).focus();
      else if (from && from.isConnected) from.focus();
    } catch (err) {
      $("suAddError").textContent = err.message;
      ok.disabled = false;
      $("suAddName").focus();
    }
  }

  // Monthly suppliers: the list every month starts with, A to Z (Todd 2026-12-18). Changes are kept
  // in the dialog and sent together on Save; they apply from the current month on.
  let mdata = null; // the server's monthly(): {current, label, listed, notListed}
  let mpend = null; // {remove: Set, addBack: Set, add: [name], rename: Map(id -> name), editing: id|null}

  function mDirty() {
    return !!mpend && (mpend.remove.size || mpend.addBack.size || mpend.add.length || mpend.rename.size);
  }

  async function openMonthly() {
    $("suMonthlyError").textContent = "";
    try {
      mdata = await call("GET", `${K.api}/monthly`);
    } catch (e) {
      toast(`Couldn't load Monthly suppliers: ${e.message}`);
      return;
    }
    mpend = { remove: new Set(), addBack: new Set(), add: [], rename: new Map(), editing: null };
    const cur = mdata.label;
    const before = P.longLabel(P.addMonths(mdata.current, -1));
    $("suMonthlyNote").textContent = `Every month starts with these suppliers, A to Z. Saving changes ${cur} (this month) and later months. ${before} and earlier stay as they are.`;
    $("suMonthlyNew").value = "";
    $("suMonthlySave").disabled = false;
    renderMonthly();
    $("suMonthlyDlg").showModal();
    $("suMonthlyNew").focus();
  }

  function mName(s) {
    return mpend.rename.has(s.id) ? mpend.rename.get(s.id) : s.name;
  }

  function mButton(text, label, fn, stop) {
    const b = el("button", { type: "button", class: `hs-btn su-mini${stop ? " hs-btn-stop" : ""}`, text, "aria-label": label });
    b.addEventListener("click", fn);
    return b;
  }

  function renderMonthly() {
    const cur = monthName(mdata.current);
    const on = [];
    for (const s of mdata.listed) on.push({ kind: "listed", s, name: mName(s) });
    for (const s of mdata.notListed) if (mpend.addBack.has(s.id)) on.push({ kind: "back", s, name: mName(s) });
    mpend.add.forEach((name, i) => on.push({ kind: "new", i, name }));
    on.sort((a, b) => a.name.localeCompare(b.name, "en-AU", { sensitivity: "base" }));
    const list = $("suMonthlyList");
    list.replaceChildren();
    if (!on.length) list.append(el("li", { class: "su-mnone", text: "No suppliers on the list yet. Add the first below." }));
    for (const it of on) {
      const li = el("li");
      const nameBox = el("span", { class: "su-mname" });
      const tools = el("span", { class: "su-mtools" });
      if (it.kind === "listed" && mpend.remove.has(it.s.id)) {
        li.className = "su-mgone";
        nameBox.append(el("span", { class: "su-mstrike", text: it.name }), el("span", {
          class: "su-mgonenote",
          text: it.s.savedThisMonth
            ? `Leaves ${cur} and later. Its ${cur} line has details saved, so that line stays.`
            : `Leaves ${cur} and later. Nothing is saved on its ${cur} line, so that line goes too.`,
        }));
        tools.append(mButton("Undo", `Undo removing ${it.name}`, () => { mpend.remove.delete(it.s.id); renderMonthly(); }));
      } else if (it.kind === "listed" && mpend.editing === it.s.id) {
        const input = el("input", { class: "hs-input su-mrename", type: "text", maxlength: "100", value: it.name, "aria-label": `New name for ${it.s.name}` });
        const done = () => {
          const v = input.value.trim();
          if (!v) return;
          if (v === it.s.name) mpend.rename.delete(it.s.id);
          else mpend.rename.set(it.s.id, v);
          mpend.editing = null;
          renderMonthly();
        };
        input.addEventListener("keydown", (e) => {
          if (e.key === "Enter") { e.preventDefault(); done(); }
          if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); mpend.editing = null; renderMonthly(); }
        });
        nameBox.append(input);
        tools.append(mButton("OK", `Keep the new name for ${it.s.name}`, done));
        setTimeout(() => { input.focus(); input.select(); }, 0);
      } else {
        nameBox.append(el("span", { text: it.name }));
        let meta = "";
        if (it.kind === "new") meta = `New: listed from ${cur} on Save`;
        else if (it.kind === "back") meta = `Back on the list from ${cur} on Save`;
        else if (mpend.rename.has(it.s.id)) meta = `Renamed from ${it.s.name} on Save`;
        else if (it.s.fromPeriod > mdata.current) meta = `Listed from ${P.longLabel(it.s.fromPeriod)}`;
        if (meta) nameBox.append(el("span", { class: "su-mmeta", text: meta }));
        if (it.kind === "listed") {
          tools.append(
            mButton("Rename", `Rename ${it.name}`, () => { mpend.editing = it.s.id; renderMonthly(); }),
            mButton("Remove", `Remove ${it.name} from the monthly list`, () => { mpend.remove.add(it.s.id); renderMonthly(); }, true));
        } else if (it.kind === "back") {
          tools.append(mButton("Undo", `Undo adding ${it.name} back`, () => { mpend.addBack.delete(it.s.id); renderMonthly(); }));
        } else {
          tools.append(mButton("Undo", `Undo adding ${it.name}`, () => { mpend.add.splice(it.i, 1); renderMonthly(); }));
        }
      }
      li.append(nameBox, tools);
      list.append(li);
    }
    const off = $("suMonthlyOff");
    off.replaceChildren();
    const rest = mdata.notListed.filter((s) => !mpend.addBack.has(s.id));
    if (!rest.length) off.append(el("li", { class: "su-mnone", text: "None." }));
    for (const s of rest) {
      const meta = !s.lastPeriod ? "Never listed"
        : s.oneOffOnly ? `One-off in ${P.longLabel(s.lastPeriod)}`
        : `Last listed ${P.longLabel(s.lastPeriod)}`;
      off.append(el("li", null,
        el("span", { class: "su-mname" }, el("span", { text: s.name }), el("span", { class: "su-mmeta", text: meta })),
        el("span", { class: "su-mtools" }, mButton("Add to list", `Add ${s.name} to the monthly list`, () => { mpend.addBack.add(s.id); renderMonthly(); }))));
    }
  }

  // Adds the typed name: one not on the list goes back on; a new one is added on Save.
  function monthlyAddTyped() {
    const input = $("suMonthlyNew");
    const name = input.value.trim();
    $("suMonthlyError").textContent = "";
    if (!name) {
      $("suMonthlyError").textContent = `Give the ${K.one} a name`;
      input.focus();
      return;
    }
    const f = fold(name);
    const listed = mdata.listed.find((s) => fold(mName(s)) === f && !mpend.remove.has(s.id));
    if (listed || mpend.add.some((n) => fold(n) === f)) {
      $("suMonthlyError").textContent = `${listed ? mName(listed) : name} is already on the list`;
      input.focus();
      return;
    }
    const gone = mdata.listed.find((s) => fold(mName(s)) === f);
    const off = mdata.notListed.find((s) => fold(s.name) === f);
    if (gone) mpend.remove.delete(gone.id);
    else if (off) mpend.addBack.add(off.id);
    else mpend.add.push(name);
    input.value = "";
    renderMonthly();
    input.focus();
  }

  async function saveMonthly(e) {
    e.preventDefault();
    const btn = $("suMonthlySave");
    if (btn.disabled || !mpend) return;
    if (mpend.editing != null) {
      const i = $("suMonthlyList").querySelector(".su-mrename");
      const v = i ? i.value.trim() : "";
      const s = mdata.listed.find((x) => x.id === mpend.editing);
      if (s && v && v !== s.name) mpend.rename.set(s.id, v);
      mpend.editing = null;
    }
    if (!mDirty()) {
      $("suMonthlyDlg").close();
      return;
    }
    const body = {
      add: mpend.add,
      addBack: [...mpend.addBack],
      remove: [...mpend.remove],
      rename: [...mpend.rename].map(([id, name]) => ({ id, name })),
    };
    btn.disabled = true;
    $("suMonthlyError").textContent = "";
    try {
      await call("POST", `${K.api}/monthly`, body);
      mpend = null;
      $("suMonthlyDlg").close();
      toast(`Monthly suppliers saved, from ${mdata.label} on.`);
      await afterSupplierChange();
      $("suMonthly").focus();
    } catch (err) {
      $("suMonthlyError").textContent = `Not saved. ${err.message}`;
      btn.disabled = false;
    }
  }

  function closeMonthly() {
    if (mDirty() && !confirm("Leave Monthly suppliers without saving your changes?")) return;
    mpend = null;
    $("suMonthlyDlg").close();
  }

  // ------------------------------------------------------------- the prints ---

  function printTitle() {
    return `${K.title} ${P.longLabel(centre)}`;
  }

  // The centre month's list as saved, for paper.
  function buildPrint() {
    const box = $("suPrintMonth");
    box.replaceChildren();
    const pane = centrePane();
    const rows = pane ? pane.rows : [];
    const head = el("div", { class: "su-p-head" },
      el("div", null,
        el("h1", { class: "su-p-h1", text: K.title }),
        el("p", { class: "su-p-month", text: P.longLabel(centre) })),
      el("p", { class: "su-p-meta", text: `Printed ${longDate(todayISO())}` }));
    box.append(head);
    if (!rows.length) {
      box.append(el("p", { class: "su-p-empty", text: `No ${K.many} are listed for ${P.longLabel(centre)}.` }));
      return;
    }
    const table = el("table", { class: "su-p-table" });
    const cols = el("colgroup", null,
      el("col", { class: "su-pc-name" }), el("col", { class: "su-pc-state" }), el("col", { class: "su-pc-total" }),
      el("col", { class: "su-pc-tick" }), el("col", { class: "su-pc-tick" }),
      el("col", { class: "su-pc-note" }));
    const hr = el("tr");
    for (const [t, cls] of [[K.One, ""], ["Statement", ""], ["Total", "num"], ["Reconciled", "tick"], ["Paid", "tick"], ["Note", ""]]) {
      hr.append(el("th", { scope: "col", class: cls ? `su-p-${cls}` : null, text: t }));
    }
    const tb = el("tbody");
    for (const R of rows) {
      const l = R.server;
      const tr = el("tr");
      tr.append(el("th", { scope: "row", text: R.name }));
      tr.append(el("td", { text: STATE_WORD[l.state] || l.state }));
      tr.append(el("td", { class: "su-p-num", text: lineTotalText(l) }));
      for (const [k] of TICKS) tr.append(el("td", { class: "su-p-tick", text: l[k] ? CHECK : "" }));
      tr.append(el("td", { class: "su-p-note", text: l.note || "" }));
      tb.append(tr);
    }
    const c = pane.counts();
    const ft = el("tfoot", null, el("tr", null,
      el("th", { scope: "row", colspan: "2", text: countsLine(c) }),
      el("td", { class: "su-p-num", text: P.dollars(c.totalCents) }),
      ...TICKS.map(([k]) => el("td", { class: "su-p-tick", text: String(c[k]) })),
      el("td")));
    table.append(cols, el("thead", null, hr), tb, ft);
    box.append(table);
    box.append(el("p", { class: "su-p-foot", text: `${countsLine(c)}. Total of the statements: ${P.dollars(c.totalCents)}. Left to pay: ${P.dollars(c.leftCents)}. Reconciled ${c.reconciled}, Paid ${c.paid} of ${c.listed}.` }));
    printIndividual(box, pane);
  }

  // 0.2.7 (m28-contracts.md section 2): the month's individual invoices on the print.
  function printIndividual(box, pane) {
    const d = pane && pane.ind && pane.ind.data;
    if (!d || !d.lines.length) return;
    box.append(el("h2", { class: "su-p-h2", text: "Individual invoices" }));
    const t = el("table", { class: "su-p-ind" });
    const hr = el("tr");
    for (const [x, cls] of [["Payee", ""], ["For", ""], ["Due", ""], ["Amount", "num"], ["Reconciled", "tick"], ["Paid", ""]]) {
      hr.append(el("th", { scope: "col", class: cls ? `su-p-${cls}` : null, text: x }));
    }
    const tb = el("tbody");
    for (const l of d.lines) {
      tb.append(el("tr", null,
        el("th", { scope: "row", text: l.payee }),
        el("td", { text: l.description || "" }),
        el("td", { text: l.dueDate ? longDate(l.dueDate) : "" }),
        el("td", { class: "su-p-num", text: l.amountCents == null ? "Missing" : P.dollars(l.amountCents) }),
        el("td", { class: "su-p-tick", text: l.reconciled ? CHECK : "" }),
        el("td", { text: l.paid ? longDate(l.paidDate) : "" })));
    }
    t.append(el("thead", null, hr), tb);
    box.append(t);
    box.append(el("p", { class: "su-p-foot", text: `${d.counts.listed} individual invoices. Left to pay: ${P.dollars(d.leftCents)}. Reconciled ${d.lines.filter((l) => l.reconciled).length}, Paid ${d.counts.paid} of ${d.counts.listed}.` }));
  }

  let titleBeforePrint = null;
  function beforePrint() {
    if (blankMode) return;
    buildPrint();
    if (titleBeforePrint == null) titleBeforePrint = document.title;
    document.title = printTitle();
  }
  function afterPrint() {
    if (blankMode) return;
    if (titleBeforePrint != null) document.title = titleBeforePrint;
    titleBeforePrint = null;
  }

  async function printMonth() {
    await settle();
    beforePrint();
    window.print();
  }

  // ------------------------------------------------------ the blank paper form ---

  const FORM_COLS = [
    [`${K.One} name`, "su-fc-name"],
    ["Have statement", "su-fc-wide"],
    ["Waiting", "su-fc-box"],
    ["N/A", "su-fc-box"],
    ["Total", "su-fc-total"],
    ["Reconciled", "su-fc-wide"],
    ["Paid", "su-fc-box"],
    ["Notes", "su-fc-notes"],
  ];
  const BLANK_ROWS = 5;
  // An A4 page is 273 mm high inside its 12 mm margins; the heading takes about 14 mm and the
  // column titles 11 mm, leaving about 248 mm. The rows get 245 mm of it (borders and rounding).
  const FORM_ROWS_MM = 245;

  function buildForm(names) {
    const sheet = el("article", { class: "su-sheet" });
    sheet.append(el("div", { class: "su-f-head" },
      el("h1", { class: "su-f-h1", text: K.Many }),
      el("div", { class: "su-f-line" }, el("span", { class: "su-f-label", text: "Month" }), el("span", { class: "su-f-rule" }))));
    const table = el("table", { class: "su-form" });
    const cg = el("colgroup");
    const hr = el("tr");
    for (const [t, cls] of FORM_COLS) {
      cg.append(el("col", { class: cls }));
      hr.append(el("th", { scope: "col", text: t }));
    }
    const tb = el("tbody");
    const n = names.length + BLANK_ROWS;
    // Tall rows for handwriting, sized from the space left on an A4 page under the heading and the
    // column titles (FORM_ROWS_MM), so the paper form's 27 suppliers and 5 blank rows fit on one
    // page; never under 7 mm (a longer list runs on to a second page, the column titles repeated).
    const h = Math.max(7, Math.min(12, Math.floor((FORM_ROWS_MM / n) * 10) / 10));
    if (h < 9) table.classList.add("su-f-tight"); // smaller names, so two lines still fit the row
    for (let i = 0; i < n; i++) {
      const tr = el("tr");
      tr.style.height = `${h}mm`;
      // a long name is cut to two lines rather than making its row taller
      const name = i < names.length ? el("div", { class: "su-f-nm", text: names[i] }) : null;
      tr.append(el("td", { class: "su-f-name" }, name));
      for (let j = 1; j < FORM_COLS.length; j++) tr.append(el("td"));
      tb.append(tr);
    }
    table.append(cg, el("thead", null, hr), tb);
    sheet.append(table);
    return sheet;
  }

  async function bootBlank() {
    $("suBlankView").hidden = false;
    document.title = K.form;
    const asked = params.get("period");
    const p = asked && inRange(asked) ? asked : defaultPeriod();
    $("suBlankBack").href = `${K.page}?period=${p}`;
    const pages = $("suBlankPages");
    const state = $("suBlankState");
    let names = [];
    try {
      const m = await call("GET", `${K.api}/months/${p}`);
      names = (m.lines || []).map((l) => l.supplier.name);
      state.textContent = `${names.length} ${names.length === 1 ? K.one : K.many} listed for ${P.longLabel(p)}, then ${BLANK_ROWS} blank rows. The month is left blank to fill in.`;
    } catch (e) {
      pages.replaceChildren(el("p", { class: "su-message su-error", text: `Couldn't load the ${K.many} for ${P.longLabel(p)}: ${e.message}` }));
      return;
    }
    pages.replaceChildren(buildForm(names));
    const btn = $("suBlankPrint");
    btn.disabled = false;
    btn.addEventListener("click", () => {
      document.title = K.form;
      window.print();
    });
  }

  // ------------------------------------------------------------------- boot ---

  function wire() {
    $("suPrev").addEventListener("click", () => goMonth($("suPrev").dataset.to));
    $("suNext").addEventListener("click", () => goMonth($("suNext").dataset.to));
    $("suToday").addEventListener("click", () => goMonth(defaultPeriod()));
    $("suPrint").addEventListener("click", once($("suPrint"), printMonth));
    $("suBlank").addEventListener("click", async (e) => {
      // Leaving the page: let a focused field save first, and ask about anything unsaved.
      e.preventDefault();
      const href = $("suBlank").href;
      if (await confirmLeave()) {
        leaving = true;
        location.href = href;
      }
    });
    $("suPick").addEventListener("change", onPicked);
    $("suAddForm").addEventListener("submit", submitAdd);
    $("suAddCancel").addEventListener("click", () => $("suAddDlg").close());
    $("suAddDlg").addEventListener("mousedown", (e) => {
      if (e.target === $("suAddDlg")) $("suAddDlg").close();
    });
    $("suMonthly").addEventListener("click", openMonthly);
    $("suMonthlyForm").addEventListener("submit", saveMonthly);
    $("suMonthlyCancel").addEventListener("click", closeMonthly);
    $("suMonthlyAdd").addEventListener("click", monthlyAddTyped);
    $("suMonthlyNew").addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        monthlyAddTyped();
      }
    });
    // Escape asks first when there are unsaved changes.
    $("suMonthlyDlg").addEventListener("cancel", (e) => {
      e.preventDefault();
      closeMonthly();
    });
    window.addEventListener("beforeprint", beforePrint);
    window.addEventListener("afterprint", afterPrint);
    window.addEventListener("beforeunload", (e) => {
      if (leaving) return;
      for (const R of allRows()) flushState(R); // a state chosen by arrow keys starts saving now
      if (dirtyRows().length) {
        e.preventDefault();
        e.returnValue = "";
      }
    });
  }

  // The month headings stay just under the menu bar (suppliers.css .su-col-head), whatever its height.
  function shellHeight() {
    const sh = $("cc-shell");
    const set = () => document.documentElement.style.setProperty("--shell-h", `${sh ? Math.round(sh.getBoundingClientRect().height) : 0}px`);
    set();
    window.addEventListener("resize", set);
    if (sh && window.ResizeObserver) new ResizeObserver(set).observe(sh);
  }

  async function boot() {
    if (window.cc && window.cc.ready) await window.cc.ready;
    today = todayISO();
    current = P.currentPeriod(today);
    if (blankMode) {
      await bootBlank();
      return;
    }
    canEdit = can("invoices.edit");
    document.body.classList.toggle("su-ro", !canEdit);
    wire();
    shellHeight();
    $("suMonthView").hidden = false;
    $("suMonthly").hidden = !canEdit;
    if (isAdmin()) {
      const a = $("suAudit");
      a.href = `/audit.html?entityType=${encodeURIComponent(K.entity)}`;
      $("suAuditBox").hidden = false;
    }
    const asked = params.get("period");
    let notice = "";
    let p = defaultPeriod();
    if (asked) {
      if (inRange(asked)) p = asked;
      else notice = `There is no ${K.one} list for that month (they go from ${P.label(P.HISTORY_START)} to ${P.label(lastPeriod())}); showing ${P.longLabel(p)}.`;
    }
    await Promise.all([showMonths(p, { notice }), loadSuppliers(), loadOwing()]);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
