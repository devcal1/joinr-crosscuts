// The Stock page's counts (/stock.html, 0.2.61). One machine runs all three: the hardware and
// consumables count (lib/stock.js), the boards count (lib/boards.js) and the edge tape count
// (lib/edges.js). stock.js describes each list (its routes, words, columns, dialog and printed sheet)
// and StockCount.create(cfg) runs it: the count and its saving, Finish and Reopen, the list itself and
// the blank count sheet. Before 0.2.61 each was its own page and script (stock.js, boards.js, edges.js).
//
// The server decides who may do what and sends prices only to stock.order holders; can() only hides
// controls. A typed figure is never dropped: every list keeps its own boxes while another is on screen,
// a box that couldn't be sent keeps what was typed and is tried again, and a list doesn't move to
// another period (or finish its count) while one is unsaved.
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const NAMED_MAX = 8; // uncounted items named beside Finish count; the rest are a number

  // ------------------------------------------------------------------ helpers ---

  function el(tag, props, ...kids) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === "class") node.className = v || "";
      else if (k === "text") node.textContent = v;
      else if (v === true) node.setAttribute(k, "");
      else if (v !== false && v != null) node.setAttribute(k, v);
    }
    for (const kid of kids) if (kid != null) node.append(kid);
    return node;
  }

  function can(key) {
    return window.cc && typeof window.cc.can === "function" ? !!window.cc.can(key) : false;
  }

  function sydneyDate(iso) {
    const d = iso ? new Date(iso) : new Date();
    if (isNaN(d)) return "";
    return new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  }
  const todayISO = () => sydneyDate();

  // "14 Oct 2026" from "2026-10-14"
  function fmtDate(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || "");
    return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : "";
  }
  const fmtStamp = (iso) => fmtDate(sydneyDate(iso));
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const personName = (p) => (p && p.name ? p.name : "someone");
  const errText = (e) => (e instanceof TypeError ? "Couldn't reach the server. Try again." : (e && e.message) || String(e));
  const send = (method, path, body) => api(path, { method, body: body === undefined ? undefined : JSON.stringify(body) });

  // The page's one status line, fixed to the foot of the window so it shows wherever the count is.
  // action: {text, run}, a button beside the sentence.
  function setStatus(text, kind, action) {
    const s = $("stStatus");
    s.className = "st-status" + (kind ? " st-status-" + kind : "");
    s.replaceChildren(text || "");
    if (action) {
      const b = el("button", { type: "button", class: "hs-btn", text: action.text });
      b.addEventListener("click", () => action.run());
      s.append(b);
    }
  }

  // A button that can't be pressed twice while its request runs; focus comes back to it (or the page
  // heading when it has gone).
  const running = new WeakSet();
  async function guardedRun(btn, fn) {
    if (running.has(btn)) return;
    running.add(btn);
    try {
      await fn();
    } catch (e) {
      setStatus(errText(e), "err");
    } finally {
      running.delete(btn);
      const a = document.activeElement;
      if (!a || a === document.body) {
        if (btn.isConnected && btn.offsetParent) btn.focus({ preventScroll: true });
        else $("stTitle").focus({ preventScroll: true });
      }
    }
  }

  // ------------------------------------------------------------------ dialogs ---
  // A modal on the shell's cc-dialog frame. spec: {title, note, fields: [nodes], submit, focus
  // ("cancel"), run}. run() resolves to close the dialog; a thrown sentence shows inside it and it
  // stays open. Resolves true when run() went through, else false.
  let openDlg = null;
  function dialog(spec) {
    if (openDlg) openDlg.close();
    const opener = document.activeElement && document.activeElement !== document.body ? document.activeElement : null;
    return new Promise((resolve) => {
      let done = false;
      let busy = false;
      const uid = Math.random().toString(36).slice(2, 8);
      const err = el("p", { class: "cc-dialog-error", role: "alert" });
      const cancel = el("button", { type: "button", class: "hs-btn", text: "Cancel" });
      const go = el("button", { type: "submit", class: "hs-btn hs-btn-primary", text: spec.submit });
      const form = el("form", { class: "cc-dialog-form", novalidate: true },
        el("h2", { class: "cc-dialog-title", id: "st-dt-" + uid, text: spec.title }),
        spec.note ? el("p", { class: "cc-dialog-note st-dlg-note", id: "st-dn-" + uid, text: spec.note }) : null,
        spec.fields && spec.fields.length ? el("div", { class: "st-dlg-fields" }, ...spec.fields) : null,
        err,
        el("div", { class: "cc-dialog-actions" }, cancel, go));
      const dlg = el("dialog", { class: "cc-dialog st-dialog", "aria-labelledby": "st-dt-" + uid, "aria-describedby": spec.note ? "st-dn-" + uid : null }, form);
      document.body.append(dlg);
      openDlg = dlg;
      const setBusy = (on) => {
        busy = on;
        for (const n of form.querySelectorAll("button, input, select, textarea")) n.disabled = on;
      };
      cancel.addEventListener("click", () => dlg.close());
      dlg.addEventListener("mousedown", (e) => { if (e.target === dlg && !busy) dlg.close(); });
      dlg.addEventListener("cancel", (e) => { if (busy) e.preventDefault(); });
      dlg.addEventListener("keydown", (e) => {
        if (e.key !== "Tab") return;
        const stops = [...dlg.querySelectorAll("button, input, select, textarea, a[href]")].filter((n) => !n.disabled && n.offsetParent !== null);
        if (!stops.length) return;
        const first = stops[0];
        const last = stops[stops.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      });
      dlg.addEventListener("close", () => {
        if (openDlg === dlg) openDlg = null;
        dlg.remove();
        if (opener && opener.isConnected && opener.offsetParent) opener.focus();
        else $("stTitle").focus({ preventScroll: true });
        resolve(done);
      });
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        if (busy) return;
        err.textContent = "";
        setBusy(true);
        try {
          await spec.run();
          done = true;
          setBusy(false);
          dlg.close();
        } catch (ex) {
          setBusy(false);
          err.textContent = errText(ex);
        }
      });
      dlg.showModal();
      const start = spec.focus === "cancel" ? cancel : spec.fields && spec.fields.length ? form.querySelector("input, select, textarea") : go;
      (start || go).focus();
    });
  }

  function field(label, input, hint) {
    input.id = input.id || "st-f-" + Math.random().toString(36).slice(2, 8);
    return el("div", { class: "cc-field" },
      el("label", { class: "cc-field-label", for: input.id, text: label }),
      input,
      hint ? el("span", { class: "st-dlg-hint", text: hint }) : null);
  }

  function checkField(label, input) {
    input.id = "st-f-" + Math.random().toString(36).slice(2, 8);
    return el("div", { class: "st-check" }, input, el("label", { for: input.id, text: label }));
  }

  const numText = (v) => el("span", { class: "st-num" + (v == null ? " st-none" : ""), text: v == null ? "–" : String(v) });

  // -------------------------------------------------------------------- a list ---
  // cfg (stock.js):
  //   id, px (the prefix of this list's element ids), name, help, notice (a standing note, or none)
  //   countName ("board count"), one, many, unit (the column of boxes), figure ("a quantity"), sizeHead, target
  //   idKey, qtyKey, QTY_MAX, half(line) (half units allowed), saved(line, v), badQty(line)
  //   api {months, count(p), save(p), finish(p), reopen(p), items, reorder, item(id)}, itemsKey
  //   label(p), started(p), current(), due(months) (the period to open on), periods(), stateWord(s)
  //   counting(view), groups(view) -> [{supplier, lines}], state(view) -> [word, badge class, sentence]
  //   lineName(l), countItem(l), size(l), lineMeta(l), link(l)
  //   finishNote(missing), reopenNote, mayReopen(view), finished(answer) (what to keep of Finish's answer)
  //   listIntro, addText, listGrouped, listCols(prices) -> [[label, class, cell(item)]], itemName(i),
  //   itemDialog(item or null, items) -> Promise<bool>; sheet(items, period) -> nodes, sheetTitle(p)
  //   extra(list, host, orderedPanel, orderedButton), hasOrdered(view): the hardware count's own parts.
  // page (stock.js): changed(list) after its figures change, moved(list) after its address does,
  //   print(nodes, title).
  function create(cfg, host, page) {
    const id = (s) => cfg.px + s;
    let period = null;
    let due = null; // the period still to be counted, or the current one
    let view = null; // the chosen period's count
    let now = null; // the due period's count (the same object when it is the chosen one)
    let months = [];
    let items = null; // the whole list, inactive ones too ("Edit this list")
    let mode = "count"; // count, list, or ordered (hardware)
    let seq = 0;

    const canCount = () => can("stock.count");
    const canOrder = () => can("stock.order");

    // -------------------------------------------------------------- the frame ---

    const root = el("section", { id: id("Sheet"), class: "st-sheet", "aria-label": cfg.name, hidden: true },
      el("div", { id: id("PanelCount") },
        el("div", { class: "st-period" },
          el("label", { class: "hs-label", for: id("Month"), text: "Count" }),
          el("select", { id: id("Month"), class: "hs-input st-select" }),
          el("span", { id: id("Badge"), class: "hs-badge" }),
          el("span", { id: id("StateText"), class: "st-state-text" })),
        el("details", { class: "st-how" }, el("summary", { text: "How this works" }), el("p", { text: cfg.help })),
        cfg.notice ? el("p", { class: "st-note", text: cfg.notice }) : null,
        el("div", { id: id("Extra") }),
        el("p", { id: id("CountNote"), class: "st-note", hidden: true }),
        el("div", { id: id("CountBody") }),
        el("div", { id: id("Foot"), class: "st-finish" },
          el("span", { id: id("Progress"), class: "st-left" }),
          el("button", { id: id("Finish"), type: "button", class: "hs-btn hs-btn-primary", text: "Finish count", hidden: true }),
          el("button", { id: id("ReopenCount"), type: "button", class: "hs-btn", text: "Reopen count", hidden: true })),
        el("div", { class: "st-links" },
          el("button", { id: id("PrintBlank"), type: "button", class: "st-linkbtn", text: "Print blank count sheet" }),
          el("button", { id: id("EditList"), type: "button", class: "st-linkbtn", text: "Edit this list" }),
          el("button", { id: id("OldOrdered"), type: "button", class: "st-linkbtn", text: "Ordered on the old Order tab", hidden: true }))),
      el("div", { id: id("PanelOrdered"), hidden: true }),
      el("div", { id: id("PanelList"), hidden: true },
        el("div", { class: "st-listhead" },
          el("h2", { id: id("ListTitle"), tabindex: "-1", text: `${cfg.name}: the list` }),
          el("button", { id: id("ListBack"), type: "button", class: "hs-btn", text: "Back to the count" }),
          el("button", { id: id("Add"), type: "button", class: "hs-btn hs-btn-primary", text: cfg.addText })),
        el("p", { class: "st-intro", text: cfg.listIntro }),
        el("div", { id: id("ListBody") })));
    host.append(root);
    const part = (s) => root.querySelector("#" + id(s));

    // --------------------------------------------------------------- the count ---

    const allLines = (v) => (v ? cfg.groups(v).flatMap((g) => g.lines) : []);
    const isDone = (l) => l[cfg.qtyKey] != null;
    const editable = () => canCount() && !!view && cfg.counting(view);
    const lineOf = (item) => allLines(view).find((l) => String(l[cfg.idKey]) === item);

    function renderPicker() {
      const stateOf = new Map(months.map((m) => [m.period, m.state || m.status]));
      const all = new Set([...cfg.periods(), due, period, ...months.map((m) => m.period)]);
      const sel = part("Month");
      sel.replaceChildren(...[...all].sort().reverse().map((p) =>
        el("option", { value: p, text: `${cfg.label(p)} (${cfg.stateWord(stateOf.get(p))})` })));
      sel.value = period;
    }

    function renderState() {
      const [word, cls, text] = cfg.state(view);
      part("Badge").className = "hs-badge " + cls;
      part("Badge").textContent = word;
      part("StateText").textContent = text;
    }

    // What is left, beside Finish count: the uncounted items by name.
    function renderLeft() {
      const lines = allLines(view);
      const todo = lines.filter((l) => !isDone(l));
      const out = part("Progress");
      part("Foot").hidden = !lines.length;
      if (!cfg.counting(view)) {
        out.replaceChildren(`${lines.length - todo.length} of ${plural(lines.length, cfg.one, cfg.many)} counted.`);
      } else if (todo.length) {
        const more = todo.length - NAMED_MAX;
        out.replaceChildren(el("b", { text: `${todo.length} still to count: ` }),
          todo.slice(0, NAMED_MAX).map(cfg.lineName).join("; ") + (more > 0 ? `; and ${more} more` : ""));
      } else {
        out.replaceChildren(el("b", { text: "Everything is counted. " }), canCount() ? "Press Finish count to close it." : "");
      }
    }

    function qtyInput(l) {
      const input = el("input", {
        class: "hs-input st-qty", type: "text", inputmode: cfg.half(l) ? "decimal" : "numeric", maxlength: "8", autocomplete: "off",
        "data-item": String(l[cfg.idKey]), "aria-label": `${cfg.unit}: ${cfg.lineName(l)}`,
      });
      input.value = l[cfg.qtyKey] == null ? "" : String(l[cfg.qtyKey]);
      input.dataset.saved = input.value;
      return input;
    }

    function countRow(l, edit) {
      const size = cfg.size(l);
      const meta = cfg.lineMeta(l);
      const link = cfg.link(l);
      return el("tr", { "data-row": String(l[cfg.idKey]), class: edit && !isDone(l) ? "st-todo" : "" },
        el("td", { class: "st-c-code", text: size }),
        el("td", { class: "st-c-item" },
          el("span", { class: "st-item", text: cfg.countItem(l) }),
          link ? el("a", { class: "st-open", href: link, target: "_blank", rel: "noopener noreferrer", text: "Link", "aria-label": `Open ${cfg.lineName(l)} (new tab)` }) : null,
          size ? el("span", { class: "st-code-sub", text: size }) : null,
          meta ? el("span", { class: "st-meta", text: meta }) : null),
        cfg.target ? el("td", { class: "st-c-qty st-c-target" }, numText(l.target)) : null,
        el("td", { class: "st-c-qty st-c-have" }, edit ? qtyInput(l) : numText(l[cfg.qtyKey])));
    }

    function renderCount() {
      const edit = editable();
      const open = cfg.counting(view);
      const groups = cfg.groups(view);
      const reopen = !open && canOrder() && cfg.mayReopen(view);
      part("Finish").hidden = !edit || !groups.length;
      part("ReopenCount").hidden = !reopen;
      let text = "";
      if (reopen) text = `The count is finished. Reopen it to change ${cfg.figure}.`;
      else if (!open) text = canOrder() ? "The count is finished." : `The count is finished. Ask Ordering to reopen it if ${cfg.figure} needs to change.`;
      else if (!canCount()) text = "The Workshop Manager types the count here.";
      part("CountNote").hidden = !text;
      part("CountNote").textContent = text;
      const body = part("CountBody");
      if (!groups.length) {
        body.replaceChildren(el("p", { class: "st-empty", text: "Nothing on this list yet. Add the first one under Edit this list." }));
        return;
      }
      const rows = [];
      groups.forEach((g, gi) => {
        rows.push(el("tr", { class: "st-grp" }, el("th", { scope: "colgroup", colspan: cfg.target ? "4" : "3" }, g.supplier || "No supplier",
          el("span", { class: "st-tally", "data-tally": String(gi) }))));
        for (const l of g.lines) rows.push(countRow(l, edit));
      });
      body.replaceChildren(el("div", { class: "st-wrap" },
        el("table", { class: "st-table st-table-count" },
          el("thead", null, el("tr", null,
            el("th", { scope: "col", class: "st-c-code", text: cfg.sizeHead }),
            el("th", { scope: "col", class: "st-c-item", text: "Item" }),
            cfg.target ? el("th", { scope: "col", class: "st-c-qty st-c-target", text: "Target" }) : null,
            el("th", { scope: "col", class: "st-c-qty st-c-have", text: cfg.unit }))),
          el("tbody", null, ...rows))));
      renderTallies();
    }

    function renderTallies() {
      cfg.groups(view).forEach((g, gi) => {
        const t = root.querySelector(`[data-tally="${gi}"]`);
        if (t) t.textContent = `${g.lines.filter(isDone).length} of ${g.lines.length}`;
      });
    }

    function render() {
      renderPicker();
      renderState();
      renderCount();
      renderLeft();
      if (cfg.extra) cfg.extra(list, part("Extra"), part("PanelOrdered"), part("OldOrdered"));
      setMode(mode);
      page.changed(list);
    }

    // quiet: leave the status line alone.
    async function load(quiet) {
      const mine = ++seq;
      if (!quiet) setStatus("Loading...");
      try {
        const m = (await api(cfg.api.months)).months || [];
        if (mine !== seq) return false;
        const d = cfg.due(m);
        const p = period || d;
        const [v, n] = await Promise.all([api(cfg.api.count(p)), p === d ? null : api(cfg.api.count(d))]);
        if (mine !== seq) return false;
        months = m;
        due = d;
        period = p;
        view = v;
        now = n || v;
      } catch (e) {
        if (mine === seq) {
          setStatus(`${cfg.name}: ${errText(e)}`, "err");
          page.changed(list);
        }
        return false;
      }
      if (!quiet) setStatus("");
      render();
      return true;
    }

    // Reload after a change, with what is typed and unsaved put back, and focus on the same control.
    async function reload(except) {
      const a = document.activeElement;
      const key = a && root.contains(a) ? { id: a.id, act: a.getAttribute("data-act"), group: a.getAttribute("data-group") } : null;
      const typed = unsaved().filter((i) => i !== except).map((i) => ({ item: i.getAttribute("data-item"), value: i.value, focus: i === a }));
      await load(true);
      for (const t of typed) {
        const i = boxOf(t.item);
        if (!i || i.value === t.value) continue;
        i.value = t.value;
        if (t.focus) i.focus({ preventScroll: true });
      }
      if (key) {
        const back = key.act ? root.querySelector(`button[data-act="${key.act}"][data-group="${key.group}"]`) : key.id ? $(key.id) : null;
        if (back && back.offsetParent) back.focus({ preventScroll: true });
      }
    }

    // ------------------------------------------------------------ saving a figure ---

    let queue = Promise.resolve();
    let sending = 0;
    const boxes = () => [...root.querySelectorAll("input.st-qty[data-item]")];
    const boxOf = (item) => root.querySelector(`input.st-qty[data-item="${item}"]`);
    // Boxes holding something the server hasn't confirmed (a save on its way counts).
    const unsaved = () => boxes().filter((i) => i.value.trim() !== i.dataset.saved);

    // null when empty, NaN when it isn't a figure this line takes.
    function parseQty(text, l) {
      const t = text.trim();
      if (t === "") return null;
      if (!(cfg.half(l) ? /^(\d+(\.\d*)?|\.\d+)$/ : /^\d+$/).test(t)) return NaN;
      const n = Number(t);
      return n <= cfg.QTY_MAX && Number.isInteger(n * (cfg.half(l) ? 2 : 1)) ? n : NaN;
    }

    function saveQty(input) {
      const item = input.getAttribute("data-item");
      const line = lineOf(item);
      if (!line) return;
      const v = parseQty(input.value, line);
      if (Number.isNaN(v)) {
        input.setAttribute("aria-invalid", "true");
        setStatus(`${cfg.lineName(line)}: ${cfg.badQty(line)}`, "err");
        return;
      }
      if (input.getAttribute("aria-invalid")) setStatus(""); // the sentence about it no longer applies
      input.removeAttribute("aria-invalid");
      const text = v == null ? "" : String(v);
      if (input.dataset.sent == null ? text === input.dataset.saved : text === input.dataset.sent) {
        if (input.dataset.sent == null) input.value = text; // "05" typed over a saved 5
        return;
      }
      input.dataset.sent = text;
      const forPeriod = period;
      sending++;
      queue = queue.then(() => sendQty(input, item, line, v, text, forPeriod)).finally(() => { sending--; });
    }

    async function sendQty(input, item, line, v, text, forPeriod) {
      input.classList.add("st-saving");
      try {
        const res = await send("PUT", cfg.api.save(forPeriod), { lines: [{ [cfg.idKey]: line[cfg.idKey], [cfg.qtyKey]: v }] });
        // The box may have been redrawn meanwhile.
        for (const i of new Set([input, boxOf(item)])) {
          if (!i) continue;
          if (i.dataset.sent === text) delete i.dataset.sent;
          i.dataset.saved = text;
          i.classList.remove("st-unsent");
          if (parseQty(i.value, line) === v) i.value = text; // not over something typed since
        }
        // Keep the boxes on screen; refresh the figures from the answer.
        if (now === view) now = res;
        view = res;
        const row = root.querySelector(`tr[data-row="${item}"]`);
        if (row) row.classList.toggle("st-todo", v == null);
        setStatus(`Saved: ${cfg.lineName(line)}, ${v == null ? "cleared" : cfg.saved(line, v)}.`, "ok");
        renderState();
        renderTallies();
        renderLeft();
        page.changed(list);
        for (const i of root.querySelectorAll("input.st-unsent")) saveQty(i); // the connection is back
      } catch (e) {
        delete input.dataset.sent;
        const live = boxOf(item) || input;
        delete live.dataset.sent;
        if (e instanceof TypeError) {
          // Not sent: the box keeps what was typed and is tried again.
          live.classList.add("st-unsent");
          setStatus(`Couldn't reach the server. Not saved yet: ${cfg.lineName(line)}. What you typed is still here.`, "err", { text: "Try again", run: flush });
          return;
        }
        // Refused: the count may have changed elsewhere, so show it as it is now.
        live.value = live.dataset.saved;
        setStatus(`${cfg.lineName(line)} wasn't saved (you typed ${text || "nothing"}). ${errText(e)}`, "err");
        await reload(live);
      } finally {
        input.classList.remove("st-saving");
      }
    }

    // Every box with something unsaved, sent now (a save already on its way isn't sent twice).
    function flush() {
      for (const i of unsaved()) saveQty(i);
      return queue;
    }

    // Sends what is left, then says whether everything is in. If a box isn't (not a figure, or no
    // connection) it gets the focus and the person stays where they are.
    async function settled() {
      await flush();
      await queue;
      const left = unsaved()[0];
      if (!left) return true;
      const l = lineOf(left.getAttribute("data-item"));
      if (left.getAttribute("aria-invalid")) setStatus(`${cfg.lineName(l)}: ${cfg.badQty(l)}`, "err");
      left.focus();
      return false;
    }

    root.addEventListener("change", (e) => {
      if (e.target.matches("input.st-qty[data-item]")) saveQty(e.target);
    });

    // Enter moves to the next box (the change event saves this one).
    root.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || !e.target.matches("input.st-qty[data-item]")) return;
      e.preventDefault();
      const all = boxes();
      const next = all[all.indexOf(e.target) + (e.shiftKey ? -1 : 1)];
      if (next) { next.focus(); next.select(); } else e.target.blur();
    });

    // ----------------------------------------------------------------- actions ---

    async function setPeriod(p) {
      if (p === period || !cfg.started(p)) return;
      if (!(await settled())) {
        part("Month").value = period;
        return;
      }
      period = p;
      list.result = null;
      if (mode === "ordered") mode = "count";
      await load();
      page.moved(list);
    }

    // What Finish allowed for: cut or delivered after it was counted.
    function since(answer) {
      const items = (n, one, many) => `${n} ${n === 1 ? one : many}`;
      if (answer && answer.cutSince) return ` ${items(answer.cutSince, "item was", "items were")} cut after being counted, so that came off on hand.`;
      if (answer && answer.deliveriesAdded) return ` ${items(answer.deliveriesAdded, "item", "items")} had a delivery after being counted, so it was added to Have.`;
      return "";
    }

    async function finishCount() {
      if (!(await settled())) return;
      const missing = allLines(view).filter((l) => !isDone(l)).length;
      const p = period;
      let answer = null;
      const ok = await dialog({
        title: `Finish the ${cfg.countName} for ${cfg.label(p)}?`,
        note: cfg.finishNote(missing),
        submit: "Finish count",
        focus: missing ? "cancel" : null,
        run: async () => { answer = await send("POST", cfg.api.finish(p)); },
      });
      if (!ok) return;
      list.result = cfg.finished ? cfg.finished(answer) : null;
      items = null; // on hand follows the count
      setStatus(`The ${cfg.countName} for ${cfg.label(p)} is finished.${answer && answer.onHandSkipped ? " On hand wasn't changed: a newer count has already been finished." : ""}${since(answer)}`, "ok");
      await reload();
      $("stTitle").focus({ preventScroll: true });
    }

    async function reopenCount() {
      const p = period;
      const ok = await dialog({
        title: `Reopen the ${cfg.countName} for ${cfg.label(p)}?`,
        note: cfg.reopenNote,
        submit: "Reopen count",
        focus: "cancel",
        run: async () => { await send("POST", cfg.api.reopen(p)); },
      });
      if (!ok) return;
      list.result = null;
      setStatus(`The ${cfg.countName} for ${cfg.label(p)} is open again.`, "ok");
      await reload();
      $("stTitle").focus({ preventScroll: true });
    }

    // --------------------------------------------------------------- the list ---

    // In groups by the exact supplier text, in the order of each one's first item; boards and edge
    // tape are one run, in the order of the count sheet.
    function listGroups() {
      if (!cfg.listGrouped) return [{ supplier: null, items }];
      const at = new Map();
      for (const it of items) {
        if (!at.has(it.supplier)) at.set(it.supplier, { supplier: it.supplier, items: [] });
        at.get(it.supplier).items.push(it);
      }
      return [...at.values()];
    }

    const listButton = (act, n, text, label, off) =>
      el("button", { type: "button", class: "hs-btn st-mini", "data-list": act, "data-id": String(n), text, "aria-label": label, disabled: !!off });

    function renderList() {
      const body = part("ListBody");
      if (!items.length) {
        body.replaceChildren(el("p", { class: "st-empty", text: "Nothing on this list yet. Add the first one." }));
        return;
      }
      const cols = cfg.listCols(canOrder());
      const groups = listGroups();
      body.replaceChildren(...groups.map((g, gi) => {
        const rows = g.items.map((it, i) => {
          const name = cfg.itemName(it);
          return el("tr", { class: it.active ? "" : "st-row-off" },
            ...cols.map(([label, cls, cell]) => el("td", { class: cls, "data-label": label }, ...[].concat(cell(it)))),
            el("td", { class: "st-c-acts" }, el("div", { class: "st-acts" },
              listButton("edit", it.id, "Edit", `Edit ${name}`),
              listButton("up", it.id, "Up", `Move ${name} up`, i === 0),
              listButton("down", it.id, "Down", `Move ${name} down`, i === g.items.length - 1),
              listButton(it.active ? "off" : "on", it.id, it.active ? "Deactivate" : "Activate", `${it.active ? "Deactivate" : "Activate"} ${name}`))));
        });
        const bar = g.supplier == null ? null : el("div", { class: "hs-sectionbar st-bar" },
          el("h3", { class: "hs-sectionbar-title" }, g.supplier + " ", el("span", { class: "st-count", text: String(g.items.length) })),
          el("div", { class: "st-acts" },
            listButton("gup", gi, "Group up", `Move the ${g.supplier} group up`, gi === 0),
            listButton("gdown", gi, "Group down", `Move the ${g.supplier} group down`, gi === groups.length - 1)));
        return el("section", { class: "st-group" }, bar,
          el("div", { class: "st-wrap" }, el("table", { class: "st-table st-table-list st-list-" + cfg.id },
            el("thead", null, el("tr", null,
              ...cols.map(([label, cls]) => el("th", { scope: "col", class: cls, text: label })),
              el("th", { scope: "col", class: "st-c-acts" }, el("span", { class: "st-sr", text: "Actions" })))),
            el("tbody", null, ...rows))));
      }));
    }

    async function loadList() {
      items = (await api(cfg.api.items + "?all=1"))[cfg.itemsKey] || [];
      renderList();
    }

    function focusList(sel) {
      const b = sel && part("ListBody").querySelector(sel);
      if (b && !b.disabled) b.focus();
      else part("ListTitle").focus({ preventScroll: true });
    }

    async function listAction(act, n) {
      const groups = listGroups();
      const after = async (said, sel) => {
        setStatus(said, "ok");
        await loadList();
        await reload(); // the open count shows list changes
        focusList(sel);
      };
      const reorder = async (ids, said, sel) => {
        items = (await send("POST", cfg.api.reorder, { ids }))[cfg.itemsKey];
        setStatus(said, "ok");
        renderList();
        await reload();
        focusList(sel);
      };
      if (act === "gup" || act === "gdown") {
        const to = act === "gup" ? n - 1 : n + 1;
        if (to < 0 || to >= groups.length) return;
        [groups[n], groups[to]] = [groups[to], groups[n]];
        await reorder(groups.flatMap((g) => g.items.map((i) => i.id)), `Moved the ${groups[to].supplier} group ${act === "gup" ? "up" : "down"}.`,
          `[data-list="${act}"][data-id="${to}"]`);
        return;
      }
      const it = items.find((i) => i.id === n);
      if (!it) return;
      const name = cfg.itemName(it);
      const at = (a) => `[data-list="${a}"][data-id="${n}"]`;
      if (act === "edit") {
        if (await cfg.itemDialog(it, items)) await after(`Saved: ${name}.`, at("edit"));
      } else if (act === "up" || act === "down") {
        const g = groups.find((x) => x.items.includes(it));
        const other = g.items[g.items.indexOf(it) + (act === "up" ? -1 : 1)];
        // The pair, in its new order: they swap the two places they held.
        if (other) await reorder(act === "up" ? [it.id, other.id] : [other.id, it.id], `Moved ${name} ${act}.`, at(act));
      } else {
        const on = act === "on";
        await send("PATCH", cfg.api.item(n), { active: on });
        await after(on ? `${name} is back on the list.` : `${name} is off the list; it no longer appears on new counts.`, at(on ? "off" : "on"));
      }
    }

    root.addEventListener("click", (e) => {
      const b = e.target.closest("button[data-list]");
      if (b) guardedRun(b, () => listAction(b.getAttribute("data-list"), Number(b.getAttribute("data-id"))));
    });

    // ------------------------------------------------------------- the panels ---

    function setMode(m) {
      mode = m === "list" ? "list" : m === "ordered" && view && cfg.hasOrdered && cfg.hasOrdered(view) ? "ordered" : "count";
      part("PanelCount").hidden = mode !== "count";
      part("PanelList").hidden = mode !== "list";
      part("PanelOrdered").hidden = mode !== "ordered";
      if (mode === "list" && !items && !root.hidden) loadList().catch((e) => setStatus(errText(e), "err"));
    }

    function goMode(m) {
      setMode(m);
      page.moved(list);
      if (mode === "list") part("ListTitle").focus({ preventScroll: true });
    }

    async function printBlank() {
      await flush();
      const all = (await api(cfg.api.items))[cfg.itemsKey] || [];
      page.print(cfg.sheet(all.filter((i) => i.active), period), cfg.sheetTitle(period));
    }

    const press = (s, fn) => part(s).addEventListener("click", (e) => guardedRun(e.currentTarget, fn));
    press("Finish", finishCount);
    press("ReopenCount", reopenCount);
    press("PrintBlank", printBlank);
    press("EditList", async () => goMode("list"));
    press("ListBack", async () => goMode("count"));
    press("OldOrdered", async () => goMode("ordered"));
    press("Add", async () => {
      if (!items) await loadList();
      if (!(await cfg.itemDialog(null, items))) return;
      setStatus(`Added to ${cfg.name}.`, "ok");
      await loadList();
      await reload();
    });
    part("Month").addEventListener("change", (e) => setPeriod(e.target.value).catch((x) => setStatus(errText(x), "err")));

    const list = {
      id: cfg.id,
      name: cfg.name,
      root,
      result: null, // what Finish or Send answered, shown until the period changes (hardware)
      get period() { return period; },
      get due() { return due; },
      get view() { return view; },
      get mode() { return mode; },
      load,
      reload,
      settled,
      flush,
      setPeriod,
      setMode,
      goMode,
      // Before the first load: where the address points.
      start(p, m) {
        if (p && cfg.started(p)) period = p;
        mode = m || "count";
      },
      show(on) {
        root.hidden = !on;
        if (on) setMode(mode === "ordered" && !view ? "count" : mode);
        else flush(); // what was typed goes now, not when this list is next looked at
      },
      stale() { items = null; },
      pending: () => sending > 0 || unsaved().length > 0,
      // Ctrl+P: the blank sheet from the list if it is loaded, else from the count's own lines.
      printNodes() {
        const from = items ? items.filter((i) => i.active) : cfg.groups(view).flatMap((g) => g.lines.map((l) => ({ ...l, supplier: g.supplier })));
        return [cfg.sheet(from, period), cfg.sheetTitle(period)];
      },
      // For the list's button at the top: where the due period's count is up to.
      tile() {
        if (!now) return null;
        const lines = allLines(now);
        return { total: lines.length, done: lines.filter(isDone).length, counting: cfg.counting(now), late: due !== cfg.current(), label: cfg.label(due) };
      },
    };
    return list;
  }

  window.StockCount = {
    create,
    ui: { $, el, can, todayISO, fmtDate, fmtStamp, plural, personName, errText, send, setStatus, guardedRun, dialog, field, checkField, numText },
  };
})();
