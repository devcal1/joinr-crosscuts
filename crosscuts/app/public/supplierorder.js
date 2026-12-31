// The To order tab of the Orders page (/orders.html), for people who place orders (orders.mark_ordered).
// 0.2.22 (docs/plans/jobcards-plan.md) as New supplier order; since 0.2.61 (docs/plans/simplify-plan.md,
// piece 3) the page opens on it, with no supplier box to pick from. On top, Late: items past their expected
// date that aren't ordered yet, and orders past their date that haven't arrived (the server's `overdue`, live
// jobs only). Below, one row per supplier with everything waiting for it, job items and the monthly stock
// items together (0.2.27). A row opens in place: tick what is in this order, set the order date (and an
// optional expected date and supplier ref), then Mark N ordered (POST /api/orders/mark-ordered, one
// transaction, one PO) or Print list (/orderprint.html, marks nothing). Items with no supplier come last,
// each with Set supplier. Who may do what is decided by the server. Text only.
// window.SupplierOrder.open({supplier, orderIds, stockLineIds}) opens a supplier with those items ticked.
(function () {
  "use strict";
  const P = window.OrdersPage;
  if (!P) return;
  const { el, can, shortDate } = P;
  const $ = (id) => document.getElementById(id);

  const supsEl = $("supRows");
  const panelEl = $("soPanel");
  const rowsEl = $("soRows");
  const emptyEl = $("soEmpty");
  const allEl = $("soAll");
  const dateEl = $("soDate");
  const expEl = $("soExpected");
  const refEl = $("soRef");
  const sumEl = $("soSum");
  const markEl = $("soMark");
  const printEl = $("soPrint");

  let groups = new Map(); // lower(trim(supplier)) -> {name, lines: [order...], stock: [stock line...]}
  let noSupplier = []; // order lines still to order with no supplier
  let late = []; // the Late rows
  let openKey = ""; // the supplier open now
  let seq = 0;
  let busy = false;
  let today = "";

  // In the open supplier's list when there is one, else at the top of the tab.
  function setMessage(text, kind) {
    const here = openKey ? $("soMessage") : $("toMessage");
    for (const n of [$("soMessage"), $("toMessage")]) {
      n.textContent = n === here ? text || "" : "";
      n.className = "or-message " + (kind || "");
    }
  }

  function fail(e) {
    return e instanceof TypeError ? "Couldn't reach the server. Try again." : e.message;
  }

  function plural(n, one, many) {
    return n + " " + (n === 1 ? one : many);
  }

  function validDate(s) {
    return window.OrderUI.ui.validDate(s);
  }

  const total = (g) => (g ? g.lines.length + g.stock.length : 0);
  const keyOf = (s) => (s || "").trim().toLowerCase();
  const jobName = (o) => [o.jobNumber, o.jobName].filter(Boolean).join(" ");
  const qty = (q) => window.OrderUI.fmtQty(q);
  // "November 2026" from a stock line's YYYY-MM month.
  const monthText = (m) => (window.Periods && window.Periods.validPeriod(m) ? window.Periods.longLabel(m) : m || "");

  // ------------------------------------------------------------------- data ---

  async function load() {
    const mine = ++seq;
    const failed = [];
    const part = (url, pick, what) => api(url).then(pick).catch((e) => {
      failed.push(what + " didn't load: " + fail(e));
      return [];
    });
    let list, stock, pos;
    try {
      [list, stock, pos] = await Promise.all([
        api("/api/orders?status=open"),
        part("/api/stock-lines?status=to_order", (r) => (r && Array.isArray(r.lines) ? r.lines : []), "The stock items"),
        part("/api/supplier-orders", (r) => (r && Array.isArray(r.orders) ? r.orders : []), "Late supplier orders"),
      ]);
    } catch (e) {
      if (mine !== seq) return false;
      setMessage(fail(e), "err");
      return false;
    }
    if (mine !== seq) return null;
    today = window.OrderUI.ui.todayISO();
    const next = new Map();
    const none = [];
    const group = (name) => {
      const key = keyOf(name);
      if (!next.has(key)) next.set(key, { name: name.trim(), lines: [], stock: [] });
      return next.get(key);
    };
    const open = Array.isArray(list) ? list : [];
    for (const o of open) {
      // A paint line is changed only from its paint order, and a line wholly covered by stock isn't to order.
      if (o.status !== "to_order" || o.kind === "paint" || o.reservedFromStock) continue;
      if (keyOf(o.supplier)) group(o.supplier).lines.push(o);
      else none.push(o);
    }
    for (const l of stock) if (l.status === "to_order" && keyOf(l.supplier)) group(l.supplier).stock.push(l);
    groups = next;
    noSupplier = none;
    late = lateRows(open, pos);
    if (failed.length) setMessage(failed.join(" "), "err");
    render();
    return true;
  }

  // ------------------------------------------------------------------- late ---

  function itemText(o) {
    return (o.description || "Item") + (o.quantity != null ? " (" + qty(o.quantity) + ")" : "") + " for " + jobName(o);
  }

  // First what isn't ordered yet, then orders that haven't arrived, each oldest date first.
  function lateRows(open, pos) {
    const byDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
    const card = (o) => ({ text: "Open card", run: () => openCard(o) });
    const out = [];
    for (const o of open) {
      if (!o.overdue || o.status !== "to_order") continue;
      let note = o.reservedQty > 0 ? qty(o.reservedQty) + " reserved from stock (the quantity is still the full amount), not ordered yet" : "Not ordered yet";
      let act = { text: "Order", run: () => openSupplier(keyOf(o.supplier), { orderIds: [o.id] }) };
      if (o.reservedFromStock) [note, act] = ["Reserved from stock, not used yet", card(o)];
      else if (o.kind === "paint") act = card(o);
      else if (!keyOf(o.supplier)) act = { text: "Set supplier", run: () => setSupplier(o) };
      out.push({ name: (o.supplier || "").trim() || "No supplier yet", what: itemText(o), note, date: o.expectedDate, when: "Expected " + shortDate(o.expectedDate), act });
    }
    out.sort(byDate);
    const placed = [];
    for (const p of pos) {
      if (!p.now || !p.now.late) continue;
      const mine = open.filter((o) => o.poId === p.id && o.overdue);
      const where = [...new Set(mine.map(jobName))];
      if (p.now.late > mine.length) where.push("workshop stock");
      const all = p.now.waiting + p.now.received;
      placed.push({
        name: p.supplier,
        what: p.poNumber + ", " + (p.now.late < all ? p.now.late + " of " : "") + plural(all, "item", "items") + " for " + where.join(", "),
        note: "Ordered " + shortDate(p.orderedDate) + ", not delivered." + (p.supplierRef ? " Ref " + p.supplierRef : ""),
        date: p.now.expectedDate,
        when: "Expected " + shortDate(p.now.expectedDate) + ", " + P.daysLate(p.now.expectedDate),
        act: { text: "Open order", run: () => window.SupplierOrders.open(p.id) },
      });
    }
    // Ordered one at a time, so on no supplier order.
    for (const o of open) {
      if (!o.overdue || o.status !== "ordered" || o.poId) continue;
      placed.push({
        name: (o.supplier || "").trim() || "No supplier yet",
        what: itemText(o),
        note: (o.orderedDate ? "Ordered " + shortDate(o.orderedDate) : "Ordered") + " with no order number, not delivered",
        date: o.expectedDate,
        when: "Expected " + shortDate(o.expectedDate) + ", " + P.daysLate(o.expectedDate),
        act: card(o),
      });
    }
    return out.concat(placed.sort(byDate));
  }

  function openCard(o) {
    P.showView("cards");
    window.JobCards.openCard(window.JobCards.cardFor(o.jobId) || { jobId: o.jobId, jobNumber: o.jobNumber, name: o.jobName, client: o.clientName });
  }

  async function setSupplier(o) {
    const r = await window.OrderUI.edit(o);
    if (!r) return;
    await load();
    if (!r.refused) {
      setMessage("Saved: " + window.OrderUI.itemText(r.order || o) + ".", "ok");
      P.reloadOthers("order");
    }
  }

  // ------------------------------------------------------------------- rows ---

  function row(...kids) {
    return el("div", { class: "or-row" }, ...kids);
  }

  function button(act, label) {
    const b = el("button", { type: "button", class: "hs-btn hs-btn-check or-go", text: act.text, "aria-label": act.text + ": " + label });
    b.addEventListener("click", act.run);
    return b;
  }

  function lateRow(r) {
    return row(
      el("span", { class: "or-name", text: r.name }),
      el("span", { class: "or-what" }, r.what, el("small", { text: r.note })),
      el("span", { class: "or-when or-over", text: r.when }),
      button(r.act, r.name + ", " + r.what)
    );
  }

  function lateIn(g) {
    return g.lines.filter((o) => o.overdue).length + g.stock.filter((l) => l.overdue).length;
  }
  function since(g) {
    return [...g.lines, ...g.stock].map((l) => P.dayOf(l.createdAt)).filter(Boolean).sort()[0] || "";
  }

  function supplierNode(key, g) {
    const jobs = new Set(g.lines.map((o) => o.jobId)).size;
    const where = [jobs ? plural(jobs, "job", "jobs") : "", g.stock.length ? (jobs ? "workshop stock" : "Workshop stock") : ""].filter(Boolean).join(" and ");
    const names = [...g.lines.map((o) => o.description || "Item"), ...g.stock.map((l) => l.item)];
    const some = names.slice(0, 8).join(", ") + (names.length > 8 ? " and " + (names.length - 8) + " more" : "");
    const isOpen = key === openKey;
    const n = lateIn(g);
    const day = since(g);
    const head = el(
      "button",
      { type: "button", class: "or-row or-row-btn", "data-sup": key, "aria-expanded": isOpen ? "true" : "false" },
      el("span", { class: "or-n", text: String(total(g)) }),
      el("span", { class: "or-name", text: g.name }),
      el("span", { class: "or-what" }, where, el("small", { text: some })),
      el("span", { class: "or-when" }, n ? el("span", { class: "or-late", text: n + " late" }) : null, day ? " Waiting since " + shortDate(day) : ""),
      el("span", { class: "hs-btn hs-btn-primary or-go", text: isOpen ? "Close" : "Order" })
    );
    return el("div", { class: "or-sup" + (isOpen ? " or-open" : "") }, head, isOpen ? panelEl : null);
  }

  // The items with no supplier: one row, or a heading row and a row each.
  function noSupplierNodes() {
    if (!noSupplier.length) return [];
    const one = noSupplier.length === 1;
    const nodes = noSupplier.map((o) => {
      const part = (o.reservedQty > 0 ? qty(o.reservedQty) + " reserved from stock; the quantity is still the full amount. " : "") + (one ? "It can't be ordered until it has a supplier." : "");
      return row(
        el("span", { class: "or-n", text: one ? "1" : "" }),
        el("span", { class: "or-name", text: one ? "No supplier yet" : "" }),
        el("span", { class: "or-what" }, itemText(o), part ? el("small", { text: part }) : null),
        el("span", { class: "or-when" }, o.overdue ? el("span", { class: "or-late", text: "Late" }) : null),
        window.OrderUI.actions(o).edit ? button({ text: "Set supplier", run: () => setSupplier(o) }, itemText(o)) : null
      );
    });
    if (one) return nodes;
    return [row(
      el("span", { class: "or-n", text: String(noSupplier.length) }),
      el("span", { class: "or-name", text: "No supplier yet" }),
      el("span", { class: "or-what", text: "These can't be ordered until they have a supplier." })
    ), ...nodes];
  }

  function render() {
    $("lateSection").hidden = !late.length;
    $("lateCount").textContent = String(late.length);
    $("lateRows").replaceChildren(...late.map(lateRow));

    const keep = { orderIds: ticked(), stockLineIds: tickedStock() };
    if (openKey && !groups.has(openKey)) openSupplierGone();
    // Late first, then whoever has waited longest.
    const sorted = [...groups.entries()].sort((a, b) =>
      (lateIn(b[1]) > 0) - (lateIn(a[1]) > 0) || since(a[1]).localeCompare(since(b[1])) ||
      a[1].name.localeCompare(b[1].name, undefined, { sensitivity: "base" }));
    const items = sorted.reduce((n, [, g]) => n + total(g), 0) + noSupplier.length;
    const nodes = [...sorted.map(([key, g]) => supplierNode(key, g)), ...noSupplierNodes()];
    supsEl.replaceChildren(...nodes);
    supsEl.hidden = !nodes.length;
    emptyEl.hidden = nodes.length > 0;
    $("soCount").textContent = plural(items, "item", "items");
    P.setTab("order", items);
    if (openKey) {
      renderLines();
      tick(keep);
    }
  }

  // The open supplier has nothing left to order: its list goes, and what it last said moves to the top.
  function openSupplierGone() {
    const said = $("soMessage").textContent;
    const kind = $("soMessage").classList.contains("err") ? "err" : "";
    openKey = "";
    rowsEl.replaceChildren();
    $("soHome").append(panelEl);
    if (said) setMessage(said, kind);
  }

  // ------------------------------------------------------- the open supplier ---

  function ticked() {
    return [...rowsEl.querySelectorAll('input[type="checkbox"][data-id]:checked')].map((c) => Number(c.getAttribute("data-id")));
  }

  function tickedStock() {
    return [...rowsEl.querySelectorAll('input[type="checkbox"][data-sid]:checked')].map((c) => Number(c.getAttribute("data-sid")));
  }

  // Ticks those items and no others; returns how many of them were there.
  function tick(want) {
    const ids = new Set(want.orderIds || []);
    const sids = new Set(want.stockLineIds || []);
    for (const c of rowsEl.querySelectorAll("input[data-id]")) c.checked = ids.has(Number(c.getAttribute("data-id")));
    for (const c of rowsEl.querySelectorAll("input[data-sid]")) c.checked = sids.has(Number(c.getAttribute("data-sid")));
    refreshSummary();
    return ticked().length + tickedStock().length;
  }

  function lineRow(attr, l, name, forWhat, added, kind) {
    const label = name + (l.quantity != null ? ", " + qty(l.quantity) : "");
    const notes = el("div");
    if (l.expectedDate) notes.append(el("div", { class: l.overdue ? "or-over" : "", text: "Expected " + shortDate(l.expectedDate) }));
    if (l.reservedQty > 0) notes.append(el("div", { text: qty(l.reservedQty) + " reserved from stock. Qty is still the full amount." }));
    if (l.notes) notes.append(el("div", { class: "so-note", text: l.notes }));
    return el(
      "tr",
      { class: "so-line" },
      el("td", { class: "so-tick" }, el("input", { type: "checkbox", [attr]: String(l.id), "aria-label": "In this order: " + label })),
      el("td", { class: "jc-sup", "data-label": "Item" }, el("div", {}, name, kind || null)),
      el("td", { class: "so-for", "data-label": "For" }, forWhat),
      el("td", { class: "jc-num" + (l.quantity == null ? " jc-blank" : ""), "data-label": "Qty" }, qty(l.quantity)),
      el("td", { class: "so-for", "data-label": "Added" }, added),
      el("td", { class: "jc-text jc-notes" + (notes.childNodes.length ? "" : " jc-blank"), "data-label": "Notes" }, notes)
    );
  }

  function renderLines() {
    rowsEl.replaceChildren();
    const g = groups.get(openKey);
    if (!g) return refreshSummary();
    // A job's items stay together, in the order they were added; stock last.
    const byJob = new Map();
    for (const o of g.lines.slice().sort((a, b) => a.id - b.id)) {
      if (!byJob.has(o.jobId)) byJob.set(o.jobId, []);
      byJob.get(o.jobId).push(o);
    }
    for (const o of [...byJob.values()].flat()) {
      const forWhat = el("div", {}, jobName(o), o.clientName ? el("span", { class: "so-client", text: ", " + o.clientName }) : null);
      rowsEl.append(lineRow("data-id", o, o.description || "Item", forWhat, shortDate(P.dayOf(o.createdAt)), window.OrderUI.kindLabel(o)));
    }
    for (const l of g.stock.slice().sort((a, b) => a.month.localeCompare(b.month) || a.id - b.id)) {
      const forWhat = el("div", {}, el("b", { class: "jc-jno", text: "STOCK" }), " " + monthText(l.month));
      rowsEl.append(lineRow("data-sid", l, l.item || "Item", forWhat, shortDate(P.dayOf(l.createdAt)) + (l.createdBy && l.createdBy.name ? ", " + l.createdBy.name : "")));
    }
    refreshSummary();
  }

  function refreshSummary() {
    const g = groups.get(openKey);
    const all = total(g);
    const ids = new Set(ticked());
    const sids = tickedStock().length;
    const n = ids.size + sids;
    const jobs = new Set(g ? g.lines.filter((o) => ids.has(o.id)).map((o) => o.jobId) : []).size;
    const bits = [jobs ? plural(jobs, "job", "jobs") : "", sids ? sids + " stock" : ""].filter(Boolean).join(", ");
    sumEl.replaceChildren(el("b", { text: n + " of " + all }), " items" + (bits ? ", " + bits : ""));
    allEl.checked = all > 0 && n === all;
    allEl.indeterminate = n > 0 && n < all;
    markEl.textContent = n ? "Mark " + n + " ordered" : "Mark ordered";
    markEl.disabled = busy || n === 0;
    printEl.disabled = busy || n === 0;
  }

  function headOf(key) {
    return [...supsEl.querySelectorAll("button[data-sup]")].find((b) => b.getAttribute("data-sup") === key) || null;
  }

  // Opens a supplier's row (or, with "", closes the open one). A newly opened one starts unticked, dated
  // today. want: {orderIds, stockLineIds} to tick, and bring the row into view.
  function openSupplier(key, want) {
    if (busy) return;
    const fresh = key !== openKey;
    setMessage("", "");
    openKey = key && groups.has(key) ? key : "";
    if (!openKey) $("soHome").append(panelEl);
    if (fresh) {
      rowsEl.replaceChildren();
      today = window.OrderUI.ui.todayISO();
      dateEl.value = today;
      dateEl.max = today;
      expEl.value = "";
      refEl.value = "";
    }
    render();
    if (!want) return;
    const asked = (want.orderIds || []).length + (want.stockLineIds || []).length;
    if (!openKey) return setMessage("Nothing is waiting to be ordered from " + (want.supplier || "that supplier") + " now.", "err");
    if (tick(want) < asked) setMessage("Some of those items are no longer to order.", "err");
    const head = headOf(openKey);
    head.scrollIntoView({ block: "start" });
    head.focus({ preventScroll: true });
  }

  supsEl.addEventListener("click", (e) => {
    const b = e.target.closest && e.target.closest("button[data-sup]");
    if (!b) return;
    const key = b.getAttribute("data-sup");
    openSupplier(key === openKey ? "" : key);
    const again = headOf(key);
    if (again) again.focus({ preventScroll: true });
  });
  rowsEl.addEventListener("change", () => {
    setMessage("", "");
    refreshSummary();
  });
  allEl.addEventListener("change", () => {
    for (const c of rowsEl.querySelectorAll("input[data-id], input[data-sid]")) c.checked = allEl.checked;
    setMessage("", "");
    refreshSummary();
  });

  // ---------------------------------------------------------------- actions ---

  // 0.2.23: "PO-0007 saved. 5 items marked ordered for 3 jobs from Blum Hardware." with View PDF
  // and Download PDF. It stays until dismissed or another tab is opened (orders.js showView).
  function showSaved(po, summary, supplierName) {
    const box = $("poSaved");
    const base = "/api/supplier-orders/" + encodeURIComponent(po.id) + "/pdf";
    const text = el("span", { tabindex: "-1" }, el("b", { text: po.poNumber + " saved." }), document.createTextNode(" " + summary + (supplierName ? " from " + supplierName : "") + "."));
    if (po.pdfReady === false) text.append(document.createTextNode(" The PDF will be made when it is opened."));
    const open = el("a", { class: "hs-btn hs-btn-primary", href: base, target: "_blank", rel: "noopener", text: "View PDF" });
    const dl = el("a", { class: "hs-btn", href: base + "?download=1", text: "Download PDF" });
    const order = el("a", { class: "hs-btn hs-btn-quiet", href: "/orders.html?po=" + encodeURIComponent(po.id), text: "Open order" });
    order.addEventListener("click", (e) => {
      if (!window.SupplierOrders) return;
      e.preventDefault();
      window.SupplierOrders.open(po.id);
    });
    const close = el("button", { type: "button", class: "hs-btn hs-btn-quiet", text: "Dismiss" });
    close.addEventListener("click", () => { box.hidden = true; });
    box.replaceChildren(text, el("div", { class: "po-push" }, open, dl, order, close));
    box.hidden = false;
    window.scrollTo(0, 0);
    text.focus({ preventScroll: true });
  }

  printEl.addEventListener("click", () => {
    const g = groups.get(openKey);
    const ids = ticked();
    const sids = tickedStock();
    if (!g || !(ids.length || sids.length)) return;
    const qs = new URLSearchParams({ mode: "supplier", supplier: g.name });
    if (ids.length) qs.set("ids", ids.join(","));
    if (sids.length) qs.set("stock", sids.join(","));
    if (validDate(dateEl.value)) qs.set("date", dateEl.value);
    const ref = refEl.value.trim();
    if (ref) qs.set("ref", ref);
    window.open("/orderprint.html?" + qs.toString(), "_blank");
  });

  function setBusy(on) {
    busy = on;
    for (const n of [allEl, dateEl, expEl, refEl]) n.disabled = on;
    for (const c of rowsEl.querySelectorAll("input")) c.disabled = on;
    refreshSummary();
  }

  markEl.addEventListener("click", async () => {
    if (busy) return;
    const ids = ticked();
    const sids = tickedStock();
    if (!ids.length && !sids.length) return;
    const orderedDate = dateEl.value;
    if (!validDate(orderedDate)) {
      setMessage("Choose the order date.", "err");
      dateEl.focus();
      return;
    }
    if (orderedDate > today) {
      setMessage("The order date can't be in the future.", "err");
      dateEl.focus();
      return;
    }
    if (expEl.validity.badInput || (expEl.value && !validDate(expEl.value))) { // a half-typed date reads as ""
      setMessage("The expected date isn't a whole date.", "err");
      expEl.focus();
      return;
    }
    const supplierName = (groups.get(openKey) || {}).name || "";
    const body = { orderIds: ids, orderedDate, expectedDate: expEl.value || null };
    if (sids.length) body.stockLineIds = sids;
    const ref = refEl.value.trim();
    if (ref) body.supplierRef = ref;
    setBusy(true);
    setMessage("Saving...", "");
    let r;
    try {
      r = await api("/api/orders/mark-ordered", { method: "POST", body: JSON.stringify(body) });
    } catch (e) {
      setBusy(false);
      const sentence = fail(e);
      // A line that is no longer to order (someone else ordered or cancelled it): show the
      // server's sentence and the list as it is now.
      await load();
      setMessage(sentence, "err");
      return;
    }
    setBusy(false);
    const count = r && Number.isFinite(r.count) ? r.count : ids.length;
    const jobCount = r && Number.isFinite(r.jobCount) ? r.jobCount : 0;
    const stockCount = r && Number.isFinite(r.stockCount) ? r.stockCount : sids.length;
    const po = r && r.supplierOrder && r.supplierOrder.id ? r.supplierOrder : null;
    const summary = stockCount
      ? plural(count + stockCount, "item", "items") + " marked ordered (" + stockCount + " stock" + (count ? ", " + plural(count, "job item", "job items") + " for " + plural(jobCount, "job", "jobs") : "") + ")"
      : plural(count, "item", "items") + " marked ordered for " + plural(jobCount, "job", "jobs");
    openSupplier("");
    if (po) showSaved(po, summary, supplierName);
    else setMessage(summary + ".", "ok");
    load();
    P.reloadOthers("order");
  });

  // ------------------------------------------------------------------ start ---

  window.SupplierOrder = {
    async open(o) {
      P.showView("order");
      await load();
      openSupplier(keyOf(o && o.supplier), { supplier: o && o.supplier, orderIds: ((o && o.orderIds) || []).map(Number), stockLineIds: ((o && o.stockLineIds) || []).map(Number) });
    },
  };

  P.onShow("order", load);

  (async () => {
    await (window.cc && window.cc.ready ? window.cc.ready : Promise.resolve());
    const edit = can("orders.edit");
    $("soExpectedBox").hidden = !edit;
    $("soRefBox").hidden = !edit;
    markEl.hidden = !can("orders.mark_ordered");
  })();
})();
