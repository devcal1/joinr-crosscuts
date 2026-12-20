// Stock (/stock.html, 0.2.61, docs/plans/simplify-plan.md piece 4): the three counts and the stock
// reserved for jobs, as four lists on one page. Addresses (the hash names the list):
//
//   /stock.html#hardware   Hardware and consumables, counted each fortnight (docs/plans/m27-contracts.md
//                          sections 2 and 3); finishing puts what is below target on the monthly stock
//                          order on the Orders page (0.2.27, docs/plans/stock-orders-contracts.md)
//   /stock.html#boards     Boards, counted each month (docs/plans/m11-contracts.md section 8)
//   /stock.html#edges      Edge tape, counted each month (0.2.32), its own list
//   /stock.html#reserved   Reserved for jobs (reserve.js; m27-contracts.md section 5)
//
// ?period=YYYY-MM or a fortnight's Monday opens that count; #boards/list (hardware, edges too) opens
// "Edit this list", #hardware/ordered the old Order tab's orders and #reserved/cut the jobs cut 100%.
// The pages these replaced (/boards.html, /edges.html, /reserve.html) forward here as ?list=boards and so
// on (lib/pages.js), so their own #list, #count and #cut still work; so do this page's older #count,
// #ordered and #list.
//
// Each list is drawn, and asked for, only for the people its old page was for: the counts need
// stock.count or stock.order, Reserved for jobs stock.count or orders.mark_ordered. The server checks
// the same on every route (lib/stock.js, lib/boards.js, lib/edges.js, lib/reservations.js).
(function () {
  "use strict";

  const P = window.Periods;
  const { $, el, can, todayISO, fmtDate, fmtStamp, plural, personName, send, setStatus, guardedRun, dialog, field, checkField, numText } = window.StockCount.ui;
  const EARLIER = 6; // counts back from the current one offered in the box, with or without a record

  let cycle = { cycle: "fortnightly", cycleStart: "2026-10-26" }; // GET /api/stock/settings

  // ------------------------------------------------------- the hardware count ---

  const STOCK_STATE = {
    counting: ["Counting", "hs-badge-na"],
    counted: ["Counted", "hs-badge-teal"],
    ordering: ["Ordering", "hs-badge-check"],
    ordered: ["Ordered", "hs-badge-teal"],
    received: ["Received", "hs-badge-go"],
    nothing: ["Nothing to order", "hs-badge-na"],
  };
  const stockNow = () => P.currentStockPeriod(todayISO(), cycle.cycle, cycle.cycleStart);
  const textInput = (max, list) => el("input", { class: "hs-input", type: "text", maxlength: String(max), autocomplete: "off", list: list || null });
  const figureInput = (cls) => el("input", { class: "hs-input " + cls, type: "text", maxlength: "8", inputmode: "decimal", autocomplete: "off" });
  const supplierList = (id, items) => el("datalist", { id }, ...[...new Set((items || []).map((i) => i.supplier).filter(Boolean))].map((s) => el("option", { value: s })));

  function stockItemDialog(it, items) {
    const sup = textInput(200, "st-suppliers");
    const code = textInput(100);
    const name = textInput(200);
    const target = figureInput("st-short");
    const link = el("input", { class: "hs-input", type: "url", maxlength: "500", autocomplete: "off", placeholder: "https://" });
    const active = el("input", { type: "checkbox" });
    sup.value = it ? it.supplier : "";
    code.value = it ? it.code : "";
    name.value = it ? it.item : "";
    target.value = it && it.target != null ? String(it.target) : "";
    link.value = it ? it.link : "";
    active.checked = it ? it.active : true;
    const fields = [field("Supplier", sup, "Items with the same supplier are ordered together."), supplierList("st-suppliers", items),
      field("Code (optional)", code), field("Item", name),
      field("Target (optional)", target, "The total wanted on the shelf. The order is worked out as target minus have."), field("Link (optional)", link)];
    if (it) fields.push(checkField("Active (on the count)", active));
    return dialog({
      title: it ? "Edit stock item" : "Add stock item",
      fields,
      submit: it ? "Save" : "Add item",
      run: async () => {
        const body = { supplier: sup.value.trim(), code: code.value.trim(), item: name.value.trim(), link: link.value.trim() };
        if (!body.supplier) throw new Error("Give the supplier.");
        if (!body.item) throw new Error("Give the item.");
        if (body.link && !/^https?:\/\/\S+$/i.test(body.link)) throw new Error("The link must start with http:// or https://");
        const t = target.value.trim();
        if (t !== "" && (!/^\d+$/.test(t) || Number(t) > 99999)) throw new Error("The target must be a whole number from 0 to 99999, or empty.");
        body.target = t === "" ? null : Number(t);
        if (it) await send("PATCH", `/api/stock/items/${it.id}`, { ...body, active: active.checked });
        else await send("POST", "/api/stock/items", body);
      },
    });
  }

  // After Finish count or Send: how many items went to which month, with a link to that order. A count
  // already sent says so; an older fortnight never sent offers "Send to monthly order" (rule G).
  function sentNote(list) {
    const { view, result } = list;
    const r = result && result.month ? result : null;
    const s = view.sent && view.sent.period ? view.sent : null;
    const open = (m) => el("a", { href: `/orders.html?stock=${encodeURIComponent(m)}`, text: "Open the stock order", "aria-label": `Open the ${P.stockLabel(m)} stock order` });
    if (r && r.skipped) return ["Not sent to the stock order: a newer count has already been sent."];
    if (r) {
      const n = (r.added || 0) + (r.updated || 0);
      return [`${plural(n, "item is", "items are")} on the ${P.stockLabel(r.month)} stock order (${r.added || 0} added, ${r.updated || 0} changed, ${r.removed || 0} removed). `, open(r.month)];
    }
    if (s) return [`Sent to the ${P.stockLabel(s.period)} stock order on ${fmtStamp(s.at)}. `, open(s.period)];
    return null;
  }

  async function sendToMonthly(list) {
    if (!(await list.settled())) return;
    const label = P.stockLabel(list.period);
    let answer = null;
    const ok = await dialog({
      title: `Send the ${label} count to the monthly order?`,
      note: "Its quantities go on the stock order for this month, less anything already ordered and not yet received. It can't be sent once a newer count has been.",
      submit: "Send to monthly order",
      run: async () => { answer = await send("POST", `/api/stock/orders/${list.period}/send`); },
    });
    if (!ok) return;
    list.result = (answer && answer.sentResult) || null;
    setStatus(`The ${label} count is sent to the monthly order.`, "ok");
    await list.reload();
    $("stTitle").focus({ preventScroll: true });
  }

  async function undoOrdered(list, g) {
    const ok = await dialog({
      title: `Undo the order for ${g.supplier}?`,
      note: "The supplier goes back to not ordered: its Order quantities can change again and it leaves Deliveries. The dates are cleared.",
      submit: "Undo",
      focus: "cancel",
      run: () => send("POST", `/api/stock/orders/${list.period}/groups`, { supplier: g.supplier, undo: true }),
    });
    if (!ok) return;
    setStatus(`${g.supplier} is no longer marked ordered.`, "ok");
    await list.reload();
  }

  // A past fortnight's supplier groups ordered on the old Order tab (before 0.2.27), read-only. Undo
  // stays for a group not yet received (the server decides if it may).
  function orderedGroup(list, g) {
    const dates = [`Ordered ${fmtDate(g.ordered.date)} by ${personName(g.ordered.by)}`,
      g.expectedDate ? `Expected ${fmtDate(g.expectedDate)}` : "",
      g.received ? `Received ${fmtDate(g.received.date)} by ${personName(g.received.by)}` : ""].filter(Boolean).join(" · ");
    const undo = list.view && can("stock.order") && !g.received
      ? el("button", { type: "button", class: "hs-btn", "data-act": "undo", "data-group": g.supplier, text: "Undo", "aria-label": `Undo the order for ${g.supplier}` }) : null;
    if (undo) undo.addEventListener("click", () => guardedRun(undo, () => undoOrdered(list, g)));
    const rows = g.lines.filter((l) => l.order > 0).map((l) => el("tr", null,
      el("td", { class: "st-c-code", text: l.code || "" }),
      el("td", { class: "st-c-item" }, el("span", { class: "st-item", text: l.item }), l.code ? el("span", { class: "st-code-sub", text: l.code }) : null),
      el("td", { class: "st-c-qty" }, numText(l.order))));
    return el("section", { class: "st-group" },
      el("div", { class: "hs-sectionbar st-bar" },
        el("h3", { class: "hs-sectionbar-title" }, g.supplier + " ",
          el("span", { class: "hs-badge " + (g.received ? "hs-badge-go" : "hs-badge-teal"), text: g.received ? "Received" : "Ordered" })), undo),
      el("p", { class: "st-dates", text: dates }),
      g.deliveryNote ? el("div", { class: "st-dnote" + (g.received ? "" : " st-dnote-open") },
        el("span", { class: "hs-label", text: "Delivery note" }), el("span", { class: "st-dnote-text", text: g.deliveryNote })) : null,
      el("div", { class: "st-wrap" }, el("table", { class: "st-table st-table-count" },
        el("thead", null, el("tr", null,
          el("th", { scope: "col", class: "st-c-code", text: "Code" }),
          el("th", { scope: "col", class: "st-c-item", text: "Item" }),
          el("th", { scope: "col", class: "st-c-qty", text: "Ordered" }))),
        el("tbody", null, ...rows))));
  }

  function hardwareExtra(list, host, orderedPanel, orderedButton) {
    const { view } = list;
    const sent = sentNote(list);
    const pending = view.state !== "counting" && !view.sent && view.groups.some((g) => !g.ordered && g.lines.some((l) => l.order > 0));
    const nodes = [];
    if (sent) nodes.push(el("p", { id: "stSent", class: "st-note" }, ...sent));
    if (pending && can("stock.order")) {
      const b = el("button", { id: "stSend", class: "hs-btn hs-btn-primary", type: "button", text: "Send to monthly order" });
      b.addEventListener("click", () => guardedRun(b, () => sendToMonthly(list)));
      nodes.push(el("p", { id: "stSendRow", class: "st-note st-sendrow" }, "This count has quantities that aren't on a monthly order yet. ", b));
    }
    host.replaceChildren(...nodes);
    const ordered = view.groups.filter((g) => g.ordered);
    orderedButton.hidden = !ordered.length;
    const back = el("button", { type: "button", class: "hs-btn", text: "Back to the count" });
    back.addEventListener("click", () => list.goMode("count"));
    orderedPanel.replaceChildren(
      el("div", { class: "st-listhead" }, el("h2", { text: `Ordered on the old Order tab, ${P.stockLabel(list.period)}` }), back),
      el("p", { class: "st-intro", text: "Ordered before ordering moved to the Orders page. These are read-only; Deliveries receives them." }),
      ...ordered.map((g) => orderedGroup(list, g)));
  }

  function hardwareState(v) {
    const [word, cls] = STOCK_STATE[v.state] || [v.state, "hs-badge-na"];
    if (v.state === "counting") return [word, cls, ""];
    const toOrder = v.groups.filter((g) => g.lines.some((l) => l.order > 0)).length;
    const more = {
      ordering: ` ${v.groups.filter((g) => g.ordered).length} of ${plural(toOrder, "supplier", "suppliers")} ordered.`,
      ordered: " Every supplier is ordered; waiting on delivery.",
      received: " Everything ordered has been received.",
      nothing: " Nothing to order this month.",
    }[v.state] || "";
    return [word, cls, `Counted by ${personName(v.counted.by)} on ${fmtStamp(v.counted.at)}.${more}`];
  }

  const signLines = () => ["Counted by", "Date"].map((t) =>
    el("div", { class: "st-p-sign" }, el("span", { class: "st-p-label", text: t }), el("span", { class: "st-p-rule" })));
  const sheetHead = (title, sub) => el("div", { class: "st-p-head" },
    el("div", null, el("h1", { class: "st-p-h1", text: title }), el("p", { class: "st-p-sub", text: sub })),
    el("div", { class: "st-p-signs" }, ...signLines()));

  function hardwareSheet(items, period) {
    const groups = new Map();
    for (const i of items) groups.set(i.supplier, [...(groups.get(i.supplier) || []), i]);
    const out = [sheetHead("Stock count", P.stockLabel(period))];
    if (!groups.size) out.push(el("p", { class: "st-p-empty", text: "No stock items on the list." }));
    for (const [supplier, list] of groups) {
      out.push(el("section", { class: "st-p-group" },
        el("h2", { class: "st-p-h2", text: supplier }),
        el("table", { class: "st-p-table st-p-count" },
          el("colgroup", null, el("col", { class: "st-pc-code" }), el("col"), el("col", { class: "st-pc-box" })),
          el("thead", null, el("tr", null, el("th", { scope: "col", text: "Code" }), el("th", { scope: "col", text: "Item" }), el("th", { scope: "col", class: "st-p-num", text: "Have" }))),
          el("tbody", null, ...list.map((i) => el("tr", null,
            el("td", { class: "st-p-nowrap", text: i.code || "" }), el("td", { text: i.item }), el("td", { class: "st-p-box" })))))));
    }
    return out;
  }

  const itemCell = (name, active) => [el("span", { class: "st-item", text: name }), active ? null : el("span", { class: "hs-badge hs-badge-na st-off", text: "Inactive" })];

  const HARDWARE = {
    id: "hardware", px: "st", name: "Hardware and consumables", countName: "count", one: "item", many: "items", unit: "Have", figure: "Have", sizeHead: "Code", target: true,
    get every() { return cycle.cycle === "monthly" ? "Every month" : "Every fortnight"; },
    help: "The Workshop Manager counts what's on the shelf (Have) against the target for each item, then finishes the count. What is below target goes on the stock order for the month, on the Orders page, where Ordering orders it with the job items. Deliveries are marked received on the Deliveries page.",
    idKey: "itemId", qtyKey: "have", QTY_MAX: 99999,
    half: () => false,
    saved: (l, v) => `have ${v}`,
    badQty: () => "Have must be a whole number from 0 to 99999, or empty.",
    api: {
      months: "/api/stock/orders", count: (p) => `/api/stock/orders/${p}`, save: (p) => `/api/stock/orders/${p}/have`,
      finish: (p) => `/api/stock/orders/${p}/counted`, reopen: (p) => `/api/stock/orders/${p}/reopen`,
      items: "/api/stock/items", reorder: "/api/stock/items/reorder", item: (id) => `/api/stock/items/${id}`,
    },
    itemsKey: "items",
    label: (p) => P.stockLabel(p),
    started: (p) => P.validStockPeriod(p) && P.stockPeriodStarted(p, todayISO()),
    current: stockNow,
    // The fortnight before while it isn't counted (it is overdue), else this one; monthly as the boards
    // (lib/stock.js stockCountDue).
    due(months) {
      const cur = stockNow();
      if (cycle.cycle === "monthly") return monthDue(months, (m) => m.state !== "counting");
      const prev = P.addStockPeriods(cur, -1);
      const row = months.find((m) => m.period === prev);
      return prev >= cycle.cycleStart && !(row && row.state !== "counting") ? prev : cur;
    },
    periods() {
      const cur = stockNow();
      const out = [cur, P.addStockPeriods(cur, -1)];
      for (let n = 2; n <= EARLIER; n++) {
        const p = P.addStockPeriods(cur, -n);
        if (!P.isFortnight(p) || p >= cycle.cycleStart) out.push(p);
      }
      return out;
    },
    stateWord: (s) => (s ? STOCK_STATE[s][0].toLowerCase() : "not started"),
    counting: (v) => v.state === "counting",
    groups: (v) => v.groups,
    state: hardwareState,
    lineName: (l) => l.item,
    countItem: (l) => l.item,
    size: (l) => l.code || "",
    lineMeta: () => "",
    link: (l) => l.link || "",
    finishNote: (missing) => (missing ? `${plural(missing, "item has", "items have")} no Have yet. ` : "") +
      "What is below target goes on the stock order for this month on the Orders page. Have can't change afterwards unless the count is reopened.",
    finished: (answer) => (answer && answer.sentResult) || null,
    reopenNote: "The Workshop Manager can change Have again and finish the count again. Lines with no Have and no Order are dropped.",
    mayReopen: (v) => v.state === "counted" && !v.groups.some((g) => g.ordered),
    listIntro: "The items counted and ordered each month, by supplier. A new item appears on the count still open.",
    addText: "Add item",
    listGrouped: true,
    listCols: () => [
      ["Code", "st-c-code", (i) => i.code || ""],
      ["Item", "st-c-item", (i) => itemCell(i.item, i.active)],
      ["Target", "st-c-qty", (i) => numText(i.target)],
      ["Link", "st-c-linkfull", (i) => (i.link ? el("a", { href: i.link, target: "_blank", rel: "noopener noreferrer", text: i.link, "aria-label": `${i.link} (new tab)` }) : "")],
    ],
    itemName: (i) => i.item,
    itemDialog: stockItemDialog,
    sheet: hardwareSheet,
    sheetTitle: (p) => `Stock count sheet ${P.stockLabel(p)}`,
    hasOrdered: (v) => v.groups.some((g) => g.ordered),
    extra: hardwareExtra,
  };

  // --------------------------------------------- the boards and edge tape counts ---
  // The same monthly count twice: boards (whole or half sheets, with some older edge tape in whole
  // rolls, reserved for jobs) and the separate edge tape list (Todd, 2026-12-04).

  const thick = (t) => (t == null ? "" : `${t} mm`);
  const ROWS_PER_COLUMN = 48; // the blank sheet: two columns of this many per A4 page
  const isEdge = (b) => b.kind === "edge";

  // A month is due until it is counted, to the 7th of the next (lib/stock.js countMonth).
  function monthDue(months, done) {
    const cur = P.currentPeriod(todayISO());
    const prev = P.addMonths(cur, -1);
    const row = months.find((m) => m.period === prev);
    return Number(todayISO().slice(8, 10)) <= 7 && !(row && done(row)) ? prev : cur;
  }

  // Lines in the order of the count sheet, with a heading where the supplier changes.
  function runs(lines) {
    const out = [];
    for (const l of lines) {
      if (!out.length || out[out.length - 1].supplier !== l.supplier) out.push({ supplier: l.supplier, lines: [] });
      out[out.length - 1].lines.push(l);
    }
    return out;
  }

  function boardDialog(b, boards, edges) {
    const what = edges ? "edge tape" : "board";
    const unit = edges ? "roll" : "sheet";
    const sup = textInput(100, "bd-suppliers");
    const th = figureInput("st-short");
    const name = textInput(200);
    const fin = textInput(100);
    const width = figureInput("st-short");
    const colour = textInput(100);
    const onHand = figureInput("st-short");
    const price = figureInput("st-short");
    price.placeholder = "0.00";
    price.maxLength = 12;
    const active = el("input", { type: "checkbox" });
    const kind = el("select", { class: "hs-input st-short" }, el("option", { value: "board", text: "Board" }), el("option", { value: "edge", text: "Edge tape (rolls)" }));
    const mm = (v) => (b && b[v] != null ? String(b[v]) : "");
    kind.value = b && b.kind ? b.kind : "board";
    sup.value = b ? b.supplier : "";
    th.value = mm("thickness");
    name.value = b ? b.name : "";
    fin.value = b ? b.finish : "";
    width.value = mm("width");
    colour.value = b ? b.colour || "" : "";
    onHand.value = mm("onHand");
    price.value = b && b.priceCents != null ? P.dollars(b.priceCents).replace("$", "") : "";
    active.checked = b ? b.active : true;
    const fields = [edges ? null : field("Kind", kind), field("Supplier (optional)", sup), supplierList("bd-suppliers", boards),
      field("Thickness in mm (optional)", th), field("Name", name), field("Finish (optional)", fin),
      field(edges ? "Width in mm (optional)" : "Width in mm (edge tape, optional)", width), field("Colour (optional)", colour),
      field("On hand (optional)", onHand, `${edges ? "Whole rolls" : "Sheets (halves allowed) or whole rolls"}. The monthly count resets it to what was counted.`)].filter(Boolean);
    if (can("stock.order")) fields.push(field(`Price per ${unit}, ex GST (optional)`, price, "Ordering keeps the prices; the Workshop Manager doesn't see them."));
    if (b) fields.push(checkField("Active (on the monthly count)", active));
    const millimetres = (input, label) => {
      const t = input.value.trim();
      if (t === "") return null;
      if (!/^\d+$/.test(t) || Number(t) < 1 || Number(t) > 1000) throw new Error(`The ${label} must be whole millimetres from 1 to 1000, or empty.`);
      return Number(t);
    };
    return dialog({
      title: `${b ? "Edit" : "Add"} ${what}`,
      fields,
      submit: b ? "Save" : `Add ${what}`,
      run: async () => {
        const body = { supplier: sup.value.trim(), thickness: millimetres(th, "thickness"), name: name.value.trim(), finish: fin.value.trim(), colour: colour.value.trim() };
        if (!edges) body.kind = kind.value;
        if (can("stock.order")) {
          const cents = P.parseDollars(price.value);
          if (Number.isNaN(cents) || (cents != null && cents < 0)) throw new Error("The price must be dollars and cents, such as 84.50, or empty.");
          body.priceCents = cents;
        }
        body.width = millimetres(width, "width");
        const rolls = edges || kind.value === "edge";
        const t = onHand.value.trim();
        const n = t === "" ? null : Number(t);
        if (n != null && (!Number.isFinite(n) || n < 0 || n > 9999 || !Number.isInteger(n * (rolls ? 1 : 2)))) {
          throw new Error(edges ? "On hand is whole rolls." : rolls ? "On hand for edge tape is whole rolls." : "On hand is whole or half sheets.");
        }
        if (!b || n !== (b.onHand == null ? null : b.onHand)) body.onHand = n;
        if (!body.name) throw new Error("Give the name.");
        const path = edges ? "/api/edges" : "/api/boards";
        if (b) await send("PATCH", `${path}/${b.id}`, { ...body, active: active.checked });
        else await send("POST", path, body);
      },
    });
  }

  // The blank count sheet: the list in order, two columns per A4 page, the header on every page.
  function monthSheet(title, colName, none) {
    const column = (chunk) => el("table", { class: "bd-p-table" },
      el("colgroup", null, ...["bd-pc-qty", "bd-pc-sup", "bd-pc-thick", "bd-pc-name", "bd-pc-finish"].map((c) => el("col", { class: c }))),
      el("thead", null, el("tr", null, ...["Qty", "Sup", "Thk", colName, "Finish"].map((t) => el("th", { scope: "col", text: t })))),
      el("tbody", null, ...chunk.map((b) => el("tr", null,
        el("td", { class: "bd-p-box" }), el("td", { text: b.supplier }), el("td", { text: b.thickness == null ? "" : String(b.thickness) }),
        el("td", { class: "bd-p-strong", text: b.name }), el("td", { text: b.finish })))));
    return (items, period) => {
      const perPage = ROWS_PER_COLUMN * 2;
      const pages = Math.max(1, Math.ceil(items.length / perPage));
      const out = [];
      for (let p = 0; p < pages; p++) {
        const left = items.slice(p * perPage, p * perPage + ROWS_PER_COLUMN);
        const right = items.slice(p * perPage + ROWS_PER_COLUMN, (p + 1) * perPage);
        out.push(el("section", { class: "bd-p-page" },
          sheetHead(title, `${P.longLabel(period)}${pages > 1 ? ` · page ${p + 1} of ${pages}` : ""}`),
          items.length ? el("div", { class: "bd-p-cols" }, column(left), right.length ? column(right) : el("div"))
            : el("p", { class: "st-p-empty", text: none })));
      }
      return out;
    };
  }

  function monthly(o) {
    const base = o.edges ? "/api/edges" : "/api/boards";
    const unitOf = (l) => (o.edges || isEdge(l) ? ["roll", "rolls"] : ["sheet", "sheets"]);
    const size = (l) => (l.width != null && l.thickness != null ? `${l.width} x ${l.thickness} mm` : thick(l.width != null ? l.width : l.thickness));
    const fullName = (b) => [size(b), b.name, b.finish].filter(Boolean).join(" ");
    return {
      every: "Every month",
      idKey: o.edges ? "edgeId" : "boardId", qtyKey: "qty", QTY_MAX: 9999, figure: "a quantity",
      half: (l) => unitOf(l)[0] === "sheet",
      saved: (l, v) => plural(v, ...unitOf(l)),
      badQty: (l) => (unitOf(l)[0] === "sheet" ? "type a number from 0 to 9999 in whole or half sheets (2.5, say), or leave it empty." : "type a whole number of rolls from 0 to 9999, or leave it empty."),
      api: {
        months: `${base}/counts`, count: (p) => `${base}/counts/${p}`, save: (p) => `${base}/counts/${p}/lines`,
        finish: (p) => `${base}/counts/${p}/counted`, reopen: (p) => `${base}/counts/${p}/reopen-count`,
        items: base, reorder: `${base}/reorder`, item: (id) => `${base}/${id}`,
      },
      itemsKey: o.edges ? "edges" : "boards",
      label: (p) => P.longLabel(p),
      started: (p) => P.validPeriod(p) && p <= P.currentPeriod(todayISO()),
      current: () => P.currentPeriod(todayISO()),
      due: (months) => monthDue(months, (m) => m.status !== "open"),
      periods: () => Array.from({ length: EARLIER + 1 }, (_, n) => P.addMonths(P.currentPeriod(todayISO()), -n)),
      stateWord: (s) => (s === "open" ? "counting" : s === "counted" ? "counted" : "not started"),
      counting: (v) => v.status === "open",
      groups: (v) => runs(v.lines),
      state: (v) => (v.status === "open" ? ["Counting", "hs-badge-na", ""]
        : ["Counted", "hs-badge-go", v.counted ? `Counted by ${personName(v.counted.by)} on ${fmtStamp(v.counted.at)}.` : "The count is finished."]),
      lineName: fullName,
      countItem: (l) => [l.name, l.finish].filter(Boolean).join(", "),
      size,
      lineMeta: (l) => (!o.edges && isEdge(l) ? "Edge tape, counted in rolls" : ""),
      link: () => "",
      finishNote: (missing) => (missing ? `${plural(missing, `${o.one} has`, `${o.many} have`)} no quantity yet and won't be on this month's count. ` : "") +
        "Quantities can't change afterwards unless Ordering reopens the count.",
      reopenNote: "The Workshop Manager can change the quantities again and finish the count again.",
      mayReopen: () => true,
      listGrouped: false,
      listCols: (prices) => [
        ["Supplier", "st-c-sup", (b) => b.supplier],
        ["Thickness", "st-c-num", (b) => thick(b.thickness)],
        [o.edges ? "Edge tape" : "Board or edge tape", "st-c-item", (b) => [...itemCell(b.name, b.active),
          isEdge(b) || o.edges ? el("span", { class: "st-meta", text: [o.edges ? "" : "Edge tape", b.width != null ? b.width + " mm wide" : "", b.colour].filter(Boolean).join(" · ") }) : null].filter(Boolean)],
        ["Finish", "st-c-finish", (b) => b.finish],
        ["On hand", "st-c-num", (b) => numText(b.onHand)],
        ...(o.edges ? [] : [["Reserved", "st-c-num", (b) => numText(b.reserved)], ["Free", "st-c-num", (b) => numText(b.free)]]),
        ...(prices ? [[`Price per ${o.edges ? "roll" : "sheet"} (ex GST)`, "st-c-price", (b) =>
          (b.priceCents == null ? el("span", { class: "st-flag", text: "No price" }) : el("span", { class: "st-num", text: P.dollars(b.priceCents) }))]] : []),
      ],
      itemName: fullName,
      itemDialog: (b, items) => boardDialog(b, items, !!o.edges),
      ...o,
    };
  }

  const BOARDS = monthly({
    id: "boards", px: "bd", name: "Boards", countName: "board count", one: "board", many: "boards", unit: "Sheets", sizeHead: "Size",
    help: "The Workshop Manager counts the sheets of each board once a month, in whole or half sheets, and finishes the count. Edge tape on this list is the tape reserved for jobs; count it in whole rolls. Ordering keeps the prices, and can reopen a finished count if a quantity needs to change.",
    listIntro: "The boards counted each month, in the order of the count sheet. A new board appears on the month still being counted.",
    addText: "Add board",
    sheet: monthSheet("Board stocktake", "Board", "No boards on the list."),
    sheetTitle: (p) => `Board stocktake sheet ${P.longLabel(p)}`,
  });

  const EDGES = monthly({
    edges: true,
    id: "edges", px: "ed", name: "Edge tape", countName: "edge count", one: "edge tape", many: "edge tapes", unit: "Rolls", sizeHead: "Size",
    help: "The Workshop Manager counts the rolls of each edge tape once a month, in whole rolls, and finishes the count. Ordering keeps the prices, and can reopen a finished count if a quantity needs to change.",
    notice: "Edge tape reserved for jobs comes from the edge tape on the Boards list, not from this one.",
    listIntro: "The edge tape counted each month, in the order of the count sheet. New edge tape appears on the month still being counted.",
    addText: "Add edge tape",
    sheet: monthSheet("Edge stocktake", "Edge tape", "No edge tape on the list."),
    sheetTitle: (p) => `Edge stocktake sheet ${P.longLabel(p)}`,
  });

  // ---------------------------------------------------------------- the page ---

  const lists = []; // the lists this person may see, in order
  let cur = null; // the one on screen

  // An old #count, #ordered or #list belongs to the list named in ?list= (else the hardware).
  const OLD_HASH = { count: "count", order: "ordered", ordered: "ordered", list: "list", cut: "cut" };

  function readUrl() {
    const q = new URLSearchParams(location.search);
    const [a, b] = decodeURIComponent(location.hash.replace(/^#/, "")).split("/");
    const old = Object.prototype.hasOwnProperty.call(OLD_HASH, a) ? OLD_HASH[a] : null;
    const id = old || !a ? q.get("list") || (a === "cut" ? "reserved" : "hardware") : a;
    return { list: lists.find((l) => l.id === id) || lists[0], period: q.get("period"), mode: old || b || "count" };
  }

  function urlOf(l) {
    const q = l.id !== "reserved" && l.period && l.period !== l.due ? `?period=${l.period}` : "";
    return `${location.pathname}${q}#${l.id}${l.mode && l.mode !== "count" ? "/" + l.mode : ""}`;
  }

  function writeUrl(push) {
    const next = urlOf(cur);
    if (next === location.pathname + location.search + location.hash) return;
    history[push ? "pushState" : "replaceState"](null, "", next);
  }

  function tileState(l) {
    const t = l.tile();
    if (!t) return [el("span", { class: "st-tile-state", text: "Not loaded" })];
    if (l.id === "reserved") {
      return [el("span", { class: "st-tile-state" + (t.toLabel ? "" : " st-tile-done") }, el("b", { text: t.toLabel ? `${t.toLabel} to label` : "Nothing to label" })),
        el("span", { class: "st-tile-state", text: "As Ordering reserves it" })];
    }
    const left = t.total - t.done;
    let head;
    if (!t.total) head = ["Nothing on the list"];
    else if (!t.counting) head = [el("b", { text: "Count finished" })];
    else if (left) head = [el("b", { text: `${left} to count` }), ` of ${t.total}`];
    else head = [el("b", { text: "Finish the count" }), `, all ${t.total} in`];
    const bar = el("i");
    bar.style.width = (t.total ? Math.round((100 * t.done) / t.total) : 0) + "%";
    return [el("span", { class: "st-tile-state" + (t.total && !t.counting ? " st-tile-done" : "") }, ...head),
      el("span", { class: "st-meter" }, bar),
      t.late ? el("span", { class: "st-tile-state st-tile-late", text: `${t.label}, not finished` }) : el("span", { class: "st-tile-state", text: l.every })];
  }

  function renderTiles() {
    const host = $("stLists");
    for (const l of lists) {
      let b = host.querySelector(`[data-list-id="${l.id}"]`);
      if (!b) {
        b = el("button", { type: "button", class: "st-tile", "data-list-id": l.id, "aria-controls": l.root.id });
        b.addEventListener("click", () => select(l, true));
        host.append(b);
      }
      b.setAttribute("aria-pressed", String(l === cur));
      b.replaceChildren(el("span", { class: "st-tile-name", text: l.name }), ...tileState(l));
    }
  }

  function title() {
    document.title = cur.id === "reserved" ? "Stock reserved for jobs - Crosscuts" : `${cur.name}, ${cur.period ? cur.cfgLabel(cur.period) : "stock"} - Crosscuts`;
    document.querySelector(".st-page").classList.toggle("st-wide", cur.mode === "list");
  }

  function select(l, push) {
    const was = cur;
    cur = l;
    for (const x of lists) if (x !== l) x.show(false);
    l.show(true);
    if (was && was !== l && l.id === "reserved") l.load(); // the counts and the list change it
    renderTiles();
    title();
    writeUrl(push);
  }

  const page = {
    changed() {
      if (cur) renderTiles();
      if (cur) title();
    },
    moved(l) {
      if (l !== cur) return;
      renderTiles();
      title();
      writeUrl(true);
    },
    print(nodes, name) {
      fillPrint(nodes, name);
      printed = true;
      window.print();
    },
    // Something the other lists show has changed (reserve.js: a job was cut, so on hand moved).
    stale(id) {
      const l = lists.find((x) => x.id === id);
      if (l) l.stale();
    },
  };

  // Back and Forward, and a link to another list of this page.
  window.addEventListener("popstate", async () => {
    if (!cur) return;
    const to = readUrl();
    to.list.setMode(to.mode);
    const p = to.period || to.list.due;
    if (to.list.id !== "reserved" && p && p !== to.list.period) await to.list.setPeriod(p);
    select(to.list, false);
    if (to.mode === "cut" && to.list.goCut) to.list.goCut();
  });

  // Leaving with a figure typed and not saved: the browser asks first, and it is sent meanwhile.
  window.addEventListener("beforeunload", (e) => {
    if (!lists.some((l) => l.pending())) return;
    for (const l of lists) l.flush();
    e.preventDefault();
  });
  window.addEventListener("online", () => { for (const l of lists) l.flush(); });

  // ---------------------------------------------------------------- printing ---
  // One container, filled just before printing: the list's blank count sheet (Ctrl+P prints it too).
  // Reserved for jobs has no sheet: it prints as it is on screen.

  let printed = false; // a button built the sheet, so beforeprint doesn't rebuild it
  let titleBefore = null;
  function fillPrint(nodes, name) {
    $("stPrint").replaceChildren(...nodes);
    document.documentElement.classList.add("st-sheeted");
    if (titleBefore == null) titleBefore = document.title;
    document.title = name;
  }
  window.addEventListener("beforeprint", () => {
    if (!printed && cur && cur.id !== "reserved" && cur.view) fillPrint(...cur.printNodes());
  });
  window.addEventListener("afterprint", () => {
    if (titleBefore != null) document.title = titleBefore;
    titleBefore = null;
    printed = false;
    document.documentElement.classList.remove("st-sheeted");
  });

  // ------------------------------------------------------------------- start ---

  (async () => {
    await (window.cc && window.cc.ready ? window.cc.ready : Promise.resolve());
    const host = $("stHost");
    if (can("stock.count") || can("stock.order")) {
      try {
        cycle = await api("/api/stock/settings");
      } catch (_) {
        // keep the defaults; loading the counts reports any real trouble
      }
      for (const cfg of [HARDWARE, BOARDS, EDGES]) {
        const l = window.StockCount.create(cfg, host, page);
        l.cfgLabel = cfg.label;
        l.every = cfg.every;
        lists.push(l);
      }
    }
    if (can("stock.count") || can("orders.mark_ordered")) lists.push(window.StockReserved.create(host, page));
    if (!lists.length) {
      setStatus("Your login can't open any of the stock lists. Ask the office.", "err");
      return;
    }
    const to = readUrl();
    to.list.start(to.period, to.mode);
    const loaded = await Promise.all(lists.map((l) => l.load(true)));
    if (loaded.every(Boolean)) setStatus("");
    select(to.list, false);
    if (to.list.id === "reserved" && to.mode === "cut") to.list.goCut();
  })();
})();
