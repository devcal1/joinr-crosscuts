// Workshop stock on the Orders page (/orders.html), 0.2.27 (docs/plans/stock-orders-plan.md and
// stock-orders-contracts.md): one stock order per calendar month, with no job attached. Since 0.2.61
// (docs/plans/simplify-plan.md, piece 3) it is one card, first on the By job tab, that opens a month's
// items in blocks by supplier (Previous, This and Next month and Print month inside it), and the Asked
// for tab, which people who don't place orders open on. An Order button per supplier opens that
// supplier on To order with that month's stock items ticked (supplierorder.js); adding is additem.js.
// Talks to /api/stock-lines (routes/stocklines.js). The server decides who may do what; this page only
// hides what a user can't use. Every value is set as text. Classes are sk-.
(function () {
  "use strict";
  const P = window.OrdersPage;
  const J = window.JobCards;
  const Per = window.Periods;
  if (!P || !J || !J.ui || !Per) return;
  const { el, can } = P;
  const { typeahead, modal, field } = J.ui;
  const $ = (id) => document.getElementById(id);
  const QTY_SENTENCE = "Quantity must be a number above 0 and up to 99999, with at most 2 decimals";

  const section = $("skSection");
  const prevBtn = $("skPrev");
  const nowBtn = $("skNow");
  const nextBtn = $("skNext");
  const addBtn = $("skAdd");
  const printBtn = $("skPrint");
  const msgEl = $("skMessage");
  const askMsgEl = $("askMessage");
  const countEl = $("skCount");
  const othersEl = $("skOthers");
  const titleEl = $("skOpenTitle");
  const groupsEl = $("skGroups");
  const askEl = $("askRows");
  const olderEl = $("askOlderRows");

  let info = null; // {current, first, last, months}
  let thisMonth = null; // this month's items (the card and Asked for); null while loading
  let waiting = []; // every month's items still to order
  let baseError = "";
  let isOpen = false; // the card is open
  let month = ""; // the month open in the card
  let lines = null; // null while the open month loads
  let loadError = "";
  let baseSeq = 0;
  let linesSeq = 0;
  let stockItems = null; // GET /api/stock-lines/items, loaded when first needed
  let stockItemsLoading = null;

  const longLabel = (m) => Per.longLabel(m);

  // Said where the item was changed: the open card, or Asked for.
  function setMessage(text, kind) {
    const here = P.currentView() === "asked" ? askMsgEl : msgEl;
    for (const n of [askMsgEl, msgEl]) {
      n.textContent = n === here ? text || "" : "";
      n.className = "or-message " + (kind || "");
    }
  }

  function fail(e) {
    return e instanceof TypeError ? "Couldn't reach the server. Reload to try again." : e.message;
  }

  function plural(n, one, many) {
    return n + " " + (n === 1 ? one : many);
  }

  const qtyText = (q) => window.OrderUI.fmtQty(q);

  // "6 Oct" from a YYYY-MM-DD day.
  function shortDate(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || "");
    if (!m) return "";
    return Number(m[3]) + " " + ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(m[2]) - 1];
  }

  // "25 Nov, 11:14 am" (Sydney) from a UTC stamp: when an item was added.
  function addedAt(iso) {
    const t = Date.parse(iso || "");
    if (!Number.isFinite(t)) return "";
    return new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Sydney", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(new Date(t));
  }

  // The Sydney calendar month, for when the months call has not answered.
  function sydneyMonth() {
    const p = new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney", year: "numeric", month: "2-digit" }).format(new Date());
    return /^\d{4}-\d{2}/.test(p) ? p.slice(0, 7) : new Date().toISOString().slice(0, 7);
  }

  function range() {
    if (info) return info;
    const cur = sydneyMonth();
    return { current: cur, first: cur, last: Per.addMonths(cur, 1), months: [] };
  }

  // Anyone here can add (orders.view). Ordering and admin change any item; the person who added one by hand
  // changes or deletes it while it is still to order. The server enforces the same.
  const canEdit = (l) => canMark() || (l.source === "hand" && l.status === "to_order" && !!l.createdBy && l.createdBy.id === myId());
  const canMark = () => can("orders.mark_ordered");
  const myId = () => (window.cc && window.cc.me ? window.cc.me.id : null);

  // ------------------------------------------------------------------ data ---

  // What the card and Asked for show: the months' counts, this month's items and everything still to order.
  async function loadBase() {
    const mine = ++baseSeq;
    let m, cur, todo;
    try {
      m = await api("/api/stock-lines/months");
      if (mine !== baseSeq) return null;
      if (m && Per.validPeriod(m.current) && Per.validPeriod(m.first) && Per.validPeriod(m.last)) info = m;
      [cur, todo] = await Promise.all([api("/api/stock-lines?month=" + encodeURIComponent(range().current)), api("/api/stock-lines?status=to_order")]);
    } catch (e) {
      if (mine !== baseSeq) return false;
      baseError = fail(e);
      renderBase();
      return false;
    }
    if (mine !== baseSeq) return null;
    baseError = "";
    thisMonth = Array.isArray(cur && cur.lines) ? cur.lines : [];
    waiting = Array.isArray(todo && todo.lines) ? todo.lines : [];
    renderBase();
    return true;
  }

  function renderBase() {
    renderAsked();
    J.render();
    if (isOpen) renderOpen();
  }

  // blank: show "Loading" at once (a month change), so the old month's items are never shown under
  // the new month's name. A reload after an edit keeps what is there until the new list arrives.
  async function loadLines(blank) {
    if (!isOpen) return null;
    const mine = ++linesSeq;
    const m = month;
    if (blank) {
      lines = null;
      loadError = "";
      renderOpen();
    }
    let r;
    try {
      r = await api("/api/stock-lines?month=" + encodeURIComponent(m));
    } catch (e) {
      if (mine !== linesSeq || m !== month) return false;
      lines = null;
      loadError = fail(e);
      renderOpen();
      return false;
    }
    if (mine !== linesSeq || m !== month || !r || r.month !== m) return null; // a newer month or request won
    lines = Array.isArray(r.lines) ? r.lines : [];
    loadError = "";
    renderOpen();
    return true;
  }

  function reload() {
    return Promise.all([loadBase(), loadLines(false)]);
  }

  // After a change made here: this file's own lists, then the other tabs.
  async function changed() {
    await reload();
    await P.reloadOthers(P.currentView()); // before the caller puts focus back: these lists are drawn again
  }

  async function loadStockItems() {
    if (stockItems) return stockItems;
    if (!stockItemsLoading) {
      stockItemsLoading = api("/api/stock-lines/items")
        .then((r) => {
          stockItems = Array.isArray(r) ? r : [];
          return stockItems;
        })
        .finally(() => {
          stockItemsLoading = null;
        });
    }
    return stockItemsLoading;
  }

  // -------------------------------------------------------------- the card ---

  const monthInfo = (m) => ((info && info.months) || []).find((x) => x.month === m) || {};
  // Other months with items still to order: [{month, toOrder, late}].
  const otherMonths = (than) => ((info && info.months) || []).filter((x) => x.month !== than && (x.toOrder || x.late));

  function suppliers() {
    const seen = new Map();
    for (const l of [...(thisMonth || []), ...waiting]) {
      const s = (l.supplier || "").trim();
      if (s && !seen.has(s.toLowerCase())) seen.set(s.toLowerCase(), s);
    }
    return [...seen.values()].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
  }

  // The Workshop stock card, the first on By job, or null when the Find and Supplier boxes rule it out.
  function card(find, supplier) {
    const words = (find || "").trim().toLowerCase().split(/\s+/).filter(Boolean);
    const names = suppliers();
    if (!words.every((w) => "workshop stock".includes(w))) return null;
    if (supplier && !names.some((s) => s.toLowerCase() === supplier.toLowerCase())) return null;
    const r = range();
    const k = monthInfo(r.current);
    const others = otherMonths(r.current).filter((x) => x.toOrder);
    const late = ((info && info.months) || []).some((x) => x.late);
    return el(
      "div",
      { class: "jc-card" + (isOpen ? " jc-sel" : ""), role: "button", tabindex: "0", "data-stock": true, "aria-pressed": isOpen ? "true" : "false",
        "aria-label": "Open workshop stock, " + longLabel(r.current) + (late ? ", late" : "") },
      el("div", { class: "jc-jno" }, late ? el("span", { class: "jc-late", text: "Late" }) : null, "STOCK"),
      el("div", { class: "jc-jname", text: "Workshop stock" }),
      el("div", { class: "jc-client", text: longLabel(r.current) }),
      el(
        "div",
        { class: "jc-counts" },
        el("span", { class: k.toOrder ? "jc-att" : "" }, el("b", { text: String(k.toOrder || 0) }), "to order"),
        el("span", {}, el("b", { text: String(k.ordered || 0) }), "ordered"),
        el("span", {}, el("b", { text: String(k.received || 0) }), "received")
      ),
      others.length ? el("div", { class: "sk-more", text: "Also to order: " + others.map((x) => x.toOrder + " from " + longLabel(x.month)).join(", ") }) : null,
      names.length ? el("div", { class: "jc-sups", text: names.join(", ") }) : null
    );
  }

  // ------------------------------------------------------------- Asked for ---

  function askRow(l, withMonth) {
    const small = el("small", { text: [
      withMonth ? longLabel(l.month) : "",
      (l.source === "count" ? "From a stock count" : "Added") + (l.createdBy && l.createdBy.name ? " by " + l.createdBy.name : "") + ", " + P.shortDate(P.dayOf(l.createdAt)),
      l.status === "ordered" && l.orderedDate ? "ordered " + P.shortDate(l.orderedDate) : "",
      l.status === "ordered" && l.expectedDate ? "expected " + P.shortDate(l.expectedDate) : "",
      l.status === "received" && l.receivedDate ? "in " + P.shortDate(l.receivedDate) : "",
      l.notes || "",
    ].filter(Boolean).join(", ") });
    const po = poLink(l);
    if (po) small.append(" ", po);
    const name = actionable(l)
      ? el("button", { type: "button", class: "sk-item", "data-act": "edit", "data-id": String(l.id), "aria-label": "Edit " + l.item + ", " + qtyText(l.quantity), text: l.item })
      : el("span", { text: l.item });
    return el("div", { class: "or-row or-ask" }, el("span", { class: "or-name", text: l.supplier }), el("span", { class: "or-what" }, name, small), el("span", { class: "or-qty", text: qtyText(l.quantity) }), statusBadge(l));
  }

  function renderAsked() {
    const cur = range().current;
    const older = waiting.filter((l) => l.month !== cur);
    $("askTitle").textContent = "Workshop stock asked for, " + longLabel(cur);
    $("askOlder").hidden = !older.length;
    $("askOlderCount").textContent = plural(older.length, "item", "items");
    olderEl.replaceChildren(...older.map((l) => askRow(l, true)));
    $("askCount").hidden = !thisMonth;
    if (baseError) {
      askEl.replaceChildren(el("p", { class: "or-empty sk-err", text: baseError }));
      return;
    }
    if (!thisMonth) {
      askEl.replaceChildren(el("p", { class: "or-empty", text: "Loading..." }));
      return;
    }
    $("askCount").textContent = plural(thisMonth.length, "item", "items");
    P.setTab("asked", thisMonth.length + older.length);
    // Still to order first: that is what would be asked for twice.
    const rank = { to_order: 0, ordered: 1, received: 2 };
    const sorted = thisMonth.map((l, i) => [l, i]).sort((a, b) => rank[a[0].status] - rank[b[0].status] || a[1] - b[1]).map((x) => x[0]);
    askEl.replaceChildren(...(sorted.length ? sorted.map((l) => askRow(l)) : [el("p", { class: "or-empty", text: "Nothing has been asked for this month yet." })]));
  }

  // -------------------------------------------------------------- the month ---

  function actionable(l) {
    if (l.status === "to_order") return canEdit(l);
    if (l.status === "ordered") return canMark();
    return false;
  }

  const STATUS = {
    to_order: ["To order", "hs-badge-check"],
    ordered: ["Ordered", "hs-badge-teal"],
    received: ["Received", "hs-badge-go"],
  };

  function statusBadge(l) {
    if (l.status === "ordered" && l.overdue) return el("span", { class: "hs-badge hs-badge-stop", text: "Overdue" });
    const [label, cls] = STATUS[l.status] || [l.status, "hs-badge-na"];
    return el("span", { class: "hs-badge " + cls, text: label });
  }

  function poLink(l) {
    if (!l.supplierOrderId || !l.poNumber) return null;
    const a = el("a", { class: "po-link", href: "/orders.html?po=" + encodeURIComponent(l.supplierOrderId), text: l.poNumber });
    a.addEventListener("click", (e) => {
      if (e.ctrlKey || e.metaKey || e.shiftKey || e.button || !window.SupplierOrders) return;
      e.preventDefault();
      P.showView("pos");
      window.SupplierOrders.open(l.supplierOrderId);
    });
    return a;
  }

  function lineRow(l) {
    const name = actionable(l)
      ? el("button", { type: "button", class: "sk-item", "data-act": "edit", "data-id": String(l.id), "aria-label": "Edit " + l.item + ", " + qtyText(l.quantity), text: l.item })
      : el("span", { class: "sk-item-plain", text: l.item });
    const sub = el("div", { class: "sk-sub" });
    if (l.code) sub.append(el("span", { text: l.code }));
    if (l.source === "count") sub.append(el("span", { class: "sk-src", text: "Count" }));
    const by = [l.createdBy && l.createdBy.name, addedAt(l.createdAt)].filter(Boolean).join(", ");
    if (by) sub.append(el("span", { text: (l.source === "count" ? "by " : "Added by ") + by }));
    const po = poLink(l);
    if (po) sub.append(po);
    if (l.notes) sub.append(el("span", { class: "sk-note", text: l.notes }));
    const itemTd = el("td", { class: "sk-i" }, name);
    if (sub.childNodes.length) itemTd.append(sub);
    return el(
      "tr",
      { class: "sk-line sk-" + l.status },
      itemTd,
      el("td", { class: "n", text: qtyText(l.quantity) }),
      el("td", { class: "d", text: shortDate(l.orderedDate) || "–" }),
      el("td", { class: "s" }, statusBadge(l))
    );
  }

  function groupBlocks(list) {
    const by = new Map();
    for (const l of list) {
      const key = (l.supplier || "").trim().toLowerCase();
      if (!by.has(key)) by.set(key, { name: (l.supplier || "").trim() || "No supplier", lines: [] });
      by.get(key).lines.push(l);
    }
    return [...by.values()];
  }

  // The other months with something still to order, each a way there.
  function renderOthers() {
    const list = otherMonths(month).filter((x) => x.toOrder);
    othersEl.hidden = !list.length;
    othersEl.replaceChildren("Also to order: ", ...list.map((x) => el("button", { type: "button", class: "sk-item", "data-month": x.month, text: x.toOrder + " in " + longLabel(x.month) })));
  }

  function renderOpen() {
    section.hidden = !isOpen;
    if (!isOpen) return;
    const r = range();
    titleEl.textContent = "Workshop stock, " + longLabel(month);
    prevBtn.disabled = Per.compare(month, r.first) <= 0;
    nextBtn.disabled = Per.compare(month, r.last) >= 0;
    nowBtn.disabled = month === r.current;
    addBtn.hidden = !(Per.compare(month, r.current) >= 0 && Per.compare(month, Per.addMonths(r.current, 1)) <= 0); // the server takes no other month
    renderOthers();
    if (loadError) {
      countEl.textContent = "";
      groupsEl.replaceChildren(el("p", { class: "sk-none sk-err", text: loadError }));
      return;
    }
    if (lines === null) {
      countEl.textContent = "Loading...";
      groupsEl.replaceChildren(el("p", { class: "sk-none", text: "Loading..." }));
      return;
    }
    const f = (s) => lines.filter((l) => l.status === s).length;
    countEl.textContent = lines.length
      ? plural(lines.length, "item", "items") + ": " + f("to_order") + " to order, " + f("ordered") + " ordered, " + f("received") + " received"
      : "Nothing on this month's stock order yet";
    if (!lines.length) {
      groupsEl.replaceChildren(el("p", { class: "sk-none", text: "Nothing on the stock order for this month yet." }));
      return;
    }
    const blocks = groupBlocks(lines).map((g) => {
      const head = el("div", {}, el("span", { class: "sk-sup", text: g.name }));
      const waiting = g.lines.filter((l) => l.status === "to_order");
      if (waiting.length && canMark()) {
        head.append(el("button", {
          type: "button",
          class: "hs-btn hs-btn-primary",
          "data-act": "order",
          "data-supplier": g.name,
          "data-ids": waiting.map((l) => l.id).join(","),
          "aria-label": "Order from " + g.name + ": " + plural(waiting.length, "item", "items"),
          text: "Order",
        }));
      }
      return el(
        "div",
        { class: "sk-grp" },
        el("table", { class: "sk-t", "aria-label": g.name + ", " + longLabel(month) }, el("tbody", {}, el("tr", { class: "g" }, el("td", { colspan: "4" }, head)), ...g.lines.map(lineRow)))
      );
    });
    groupsEl.replaceChildren(el("div", { class: "sk-groups" }, ...blocks));
  }

  // ------------------------------------------------------------- navigation ---

  // Open the card, at a month (default this one). The address keeps it.
  function open(m) {
    const r = range();
    const want = m && Per.validPeriod(m) ? m : r.current;
    const go1 = () => {
      const x = range();
      go(Per.compare(want, x.first) >= 0 && Per.compare(want, x.last) <= 0 ? want : x.current);
      section.scrollIntoView({ block: "start" });
      titleEl.focus({ preventScroll: true });
    };
    isOpen = true;
    J.render();
    if (info || want === r.current) go1();
    else loadBase().then(go1); // an older month is known only once the months are in
  }

  function close(quiet) {
    if (!isOpen) return;
    isOpen = false;
    linesSeq++;
    lines = null;
    setMessage("", "");
    renderOpen();
    J.render();
    if (P.currentView() === "cards") P.setUrl({ tab: "cards" });
    const c = !quiet && document.querySelector("#jcGrid [data-stock]");
    if (c) c.focus();
  }

  // Open another month. Everything for the old month is dropped first so no stale items show.
  function go(m, focus) {
    if (!Per.validPeriod(m)) return;
    const r = range();
    if (Per.compare(m, r.first) < 0 || Per.compare(m, r.last) > 0) return;
    month = m;
    P.setUrl({ stock: m });
    setMessage("", "");
    loadLines(true);
    const t = focus && $(focus);
    if (focus) (t && !t.disabled ? t : titleEl).focus();
  }

  othersEl.addEventListener("click", (e) => {
    const b = e.target.closest && e.target.closest("button[data-month]");
    if (b) go(b.getAttribute("data-month"), "skOpenTitle");
  });
  prevBtn.addEventListener("click", () => go(Per.addMonths(month, -1), "skPrev"));
  nextBtn.addEventListener("click", () => go(Per.addMonths(month, 1), "skNext"));
  nowBtn.addEventListener("click", () => go(range().current, "skNow"));
  $("skClose").addEventListener("click", () => close());
  addBtn.addEventListener("click", () => window.AddItem.open({ month }));
  printBtn.addEventListener("click", () => {
    window.open("/orderprint.html?mode=stock&month=" + encodeURIComponent(month), "_blank");
  });

  // ------------------------------------------------------- supplier / item lookups ---

  // Supplier names: the stock list's, order lines' and Supplier accounts' (/api/orders/suppliers).
  async function supplierLoad(text) {
    const [fromOrders, items] = await Promise.all([
      api("/api/orders/suppliers?q=" + encodeURIComponent(text)).catch(() => []),
      loadStockItems().catch(() => []),
    ]);
    const seen = new Map();
    const t = text.toLowerCase();
    for (const s of [...items.map((i) => i.supplier), ...(Array.isArray(fromOrders) ? fromOrders : [])]) {
      const name = typeof s === "string" ? s.trim() : "";
      if (name && name.toLowerCase().includes(t) && !seen.has(name.toLowerCase())) seen.set(name.toLowerCase(), name);
    }
    return [...seen.values()].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" })).slice(0, 12);
  }

  // Stock list items matching the typed words, this supplier's first when one is typed.
  async function itemLoad(text, supplierInput) {
    const items = await loadStockItems();
    const words = text.toLowerCase().split(/\s+/).filter(Boolean);
    const sup = supplierInput.value.trim().toLowerCase();
    const hits = items.filter((i) => {
      const hay = (i.item + " " + (i.code || "") + " " + i.supplier).toLowerCase();
      return words.every((w) => hay.includes(w));
    });
    hits.sort((a, b) => (b.supplier.toLowerCase() === sup) - (a.supplier.toLowerCase() === sup) || a.item.localeCompare(b.item, undefined, { sensitivity: "base" }));
    return hits.slice(0, 10);
  }

  function renderItem(li, i) {
    li.append(el("span", { class: "jc-sname", text: i.item }));
    if (i.code) li.append(el("span", { class: "jc-sclient", text: i.code }));
    li.append(el("span", { class: "jc-has", text: i.supplier }));
  }

  // Wire the edit dialog's supplier.
  function wireSupplier(input, after) {
    return typeahead(input, {
      openOnFocus: true,
      load: supplierLoad,
      render: (li, name) => (li.textContent = name),
      pick: (name) => {
        input.value = name;
        if (after) after();
      },
    });
  }

  // ------------------------------------------------------------ edit / delete ---

  async function editLine(line, opener) {
    const toOrder = line.status === "to_order";
    const full = toOrder && canEdit(line);
    const r = await modal("Edit stock item", false, (dlg, form, ctl) => {
      const sup = el("input", { class: "hs-input", type: "text", maxlength: "200", autocomplete: "off" });
      const item = el("input", { class: "hs-input", type: "text", maxlength: "500", autocomplete: "off" });
      const qty = el("input", { class: "hs-input", type: "text", inputmode: "decimal", maxlength: "9", autocomplete: "off" });
      const notes = el("textarea", { class: "hs-input", maxlength: "2000", rows: "3" });
      sup.value = line.supplier;
      item.value = line.item;
      qty.value = qtyText(line.quantity);
      notes.value = line.notes || "";
      for (const n of [sup, item, qty]) n.disabled = !full;
      notes.disabled = !canEdit(line);
      const err = el("p", { class: "cc-dialog-error", role: "alert" });
      const cancel = el("button", { type: "button", class: "hs-btn", text: "Close" });
      const actions = el("div", { class: "cc-dialog-actions" }, cancel);
      const del = toOrder && canEdit(line) ? el("button", { type: "button", class: "hs-btn hs-btn-stop", text: "Delete" }) : null;
      const undo = line.status === "ordered" && canMark() ? el("button", { type: "button", class: "hs-btn", text: "Undo ordered" }) : null;
      const save = canEdit(line) ? el("button", { type: "submit", class: "hs-btn hs-btn-primary", text: "Save" }) : null;
      for (const b of [del, undo, save]) if (b) actions.append(b);
      const note = !full
        ? line.status === "ordered"
          ? "Ordered: only the notes can change here. Undo ordered puts it back to To order."
          : "Only the notes can change."
        : line.source === "count"
          ? "This quantity came from a stock count. The next count replaces it until the item is ordered."
          : "";
      form.append(
        field("Supplier", sup),
        field("Item", item),
        field("Quantity", qty, "sk-qtyfield"),
        field("Notes", notes),
        ...(note ? [el("p", { class: "cc-dialog-note", text: note })] : []),
        err,
        actions
      );
      wireSupplier(sup, () => item.focus());
      cancel.addEventListener("click", () => dlg.close());
      if (del) del.addEventListener("click", () => ctl.finish({ del: true }));
      if (undo) undo.addEventListener("click", () => ctl.finish({ undo: true }));
      let sending = false;
      form.addEventListener("submit", async (ev) => {
        ev.preventDefault();
        if (sending || !save) return;
        err.textContent = "";
        const patch = {};
        if (full) {
          const s = sup.value.trim();
          const i = item.value.trim();
          const q = qty.value.trim();
          if (!s) return (err.textContent = "Type the supplier"), sup.focus();
          if (!i) return (err.textContent = "Type the item"), item.focus();
          if (!(/^\d+(\.\d{1,2})?$/.test(q) && Number(q) > 0 && Number(q) <= 99999)) return (err.textContent = QTY_SENTENCE), qty.focus();
          if (s !== line.supplier) patch.supplier = s;
          if (i !== line.item) patch.item = i;
          if (Number(q) !== Number(line.quantity)) patch.quantity = Number(q);
        }
        const n = notes.value.trim();
        if (n !== (line.notes || "")) patch.notes = n;
        if (!Object.keys(patch).length) return ctl.finish(null);
        sending = true;
        ctl.busy(true);
        for (const x of form.querySelectorAll("button, input, textarea")) x.disabled = true;
        try {
          await api("/api/stock-lines/" + encodeURIComponent(line.id), { method: "PATCH", body: JSON.stringify(patch) });
        } catch (ex) {
          sending = false;
          ctl.busy(false);
          for (const x of form.querySelectorAll("button, input, textarea")) x.disabled = false;
          for (const x of [sup, item, qty]) x.disabled = !full;
          notes.disabled = !canEdit(line);
          err.textContent = fail(ex);
          return;
        }
        ctl.finish({ saved: true });
      });
      setTimeout(() => (full ? item : notes).focus(), 0);
    });
    if (!r) return;
    if (r.saved) {
      setMessage("Saved: " + line.item + ".", "ok");
      await changed();
    } else if (r.del) {
      await deleteLine(line);
    } else if (r.undo) {
      await undoLine(line);
    }
    const again = (P.currentView() === "asked" ? $("viewAsked") : groupsEl).querySelector('button[data-act="edit"][data-id="' + line.id + '"]');
    if (again) again.focus();
    else if (opener && opener.isConnected) opener.focus();
  }

  async function deleteLine(line) {
    const yes = await P.confirmDialog("Delete " + line.item + "?", "It comes off the " + longLabel(line.month || month) + " stock order. The audit log keeps a record.", "Delete", "Keep it");
    if (!yes) return;
    try {
      await api("/api/stock-lines/" + encodeURIComponent(line.id), { method: "DELETE" });
    } catch (e) {
      setMessage(fail(e), "err");
      await changed();
      return;
    }
    setMessage("Deleted: " + line.item + ".", "ok");
    await changed();
  }

  async function undoLine(line) {
    const yes = await P.confirmDialog("Undo ordered for " + line.item + "?", "It goes back to To order and comes off its purchase order's live status. The saved PO itself is not changed.", "Undo ordered", "Keep it ordered");
    if (!yes) return;
    try {
      await api("/api/stock-lines/" + encodeURIComponent(line.id), { method: "PATCH", body: JSON.stringify({ status: "to_order" }) });
    } catch (e) {
      setMessage(fail(e), "err");
      await changed();
      return;
    }
    setMessage(line.item + " is back to To order.", "ok");
    await changed();
  }

  // ------------------------------------------------------------ the open month ---

  $("viewAsked").addEventListener("click", (e) => {
    const b = e.target.closest && e.target.closest('button[data-act="edit"]');
    const id = b && Number(b.getAttribute("data-id"));
    const line = b && [...(thisMonth || []), ...waiting].find((l) => l.id === id);
    if (line) editLine(line, b);
  });

  groupsEl.addEventListener("click", (e) => {
    const b = e.target.closest && e.target.closest("button[data-act]");
    if (!b) return;
    const act = b.getAttribute("data-act");
    if (act === "edit") {
      const line = (lines || []).find((l) => l.id === Number(b.getAttribute("data-id")));
      if (line) editLine(line, b);
    } else if (act === "order") {
      if (!window.SupplierOrder || typeof window.SupplierOrder.open !== "function") {
        setMessage("To order isn't available. Reload the page.", "err");
        return;
      }
      const ids = b.getAttribute("data-ids").split(",").map(Number).filter((n) => Number.isInteger(n) && n > 0);
      window.SupplierOrder.open({ supplier: b.getAttribute("data-supplier"), stockLineIds: ids });
    }
  });

  // monthName: "December"; monthLabel: "December 2026".
  window.StockOrders = {
    reload, setMessage, open, close, card, suppliers, supplierLoad, itemLoad, renderItem,
    currentMonth: () => range().current,
    monthLabel: longLabel,
    monthName: (m) => longLabel(m).replace(/ \d{4}$/, ""),
  };
  P.onShow("asked", loadBase);
  P.onShow("cards", reload);
})();
