// Deliveries (/deliveries.html, orders.receive): every ordered line waiting on delivery, grouped by
// the date it's expected and, inside that, by supplier order (0.2.61), with Received and Short or
// damaged (the delivery note) on each line, All N received on an order of several lines, the last 14
// days received with Undo, and a printed checklist. docs/plans/m10-contracts.md sections 4.4 and 9.1. The dialogs
// are OrderUI's (orderui.js); the server decides who may do what (lib/orders.js).
//
// M11 (docs/plans/m11-contracts.md sections 9 and 11.7): a "Stock and paint" section after the five
// groups lists the monthly stock order's supplier groups, paint orders and drawer stock rows that
// are ordered (`stock.items`), each received through its own route; their recent receipts join
// Received recently with Undo, and those due within 7 days join the printed checklist. A drawer
// line stays in the job groups, labelled by its description.
//
// 0.2.27 (docs/plans/stock-orders-contracts.md): a "stock_line" entry is one item on a monthly
// stock order (Orders page), received item by item through PATCH /api/stock-lines/:id. Stock
// groups ordered on the old Order tab still arrive as "stock" entries.
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const LONG_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const PRINT_GROUPS = ["overdue", "today", "week"];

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

  function can(key) {
    return window.cc && typeof window.cc.can === "function" ? !!window.cc.can(key) : false;
  }

  function todayISO() {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Australia/Sydney", year: "numeric", month: "2-digit", day: "2-digit",
    }).format(new Date());
  }

  function parts(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || "");
    return m ? { y: +m[1], m: +m[2], d: +m[3] } : null;
  }

  // "13 Oct 2026"
  function fmtDate(s) {
    const p = parts(s);
    return p ? `${p.d} ${MONTHS[p.m - 1]} ${p.y}` : "";
  }

  // "Tuesday 13 October" (with the year for the printed sheet)
  function dayName(s, withYear) {
    const p = parts(s);
    if (!p) return "";
    const wd = DAYS[new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay()];
    return `${wd} ${p.d} ${LONG_MONTHS[p.m - 1]}${withYear ? " " + p.y : ""}`;
  }

  // "Wed 16 Dec", with the year when it isn't this one.
  function shortDay(s) {
    const p = parts(s);
    if (!p) return "";
    const year = data && data.date.slice(0, 4) !== String(p.y) ? " " + p.y : "";
    return `${DAYS[new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay()].slice(0, 3)} ${p.d} ${MONTHS[p.m - 1]}${year}`;
  }

  function plural(n, one, many) {
    return `${n} ${n === 1 ? one : many}`;
  }

  // YYYY-MM-DD plus n days.
  function addDays(s, n) {
    const p = parts(s);
    if (!p) return "";
    return new Date(Date.UTC(p.y, p.m - 1, p.d + n)).toISOString().slice(0, 10);
  }

  function lineName(l) {
    return `${l.jobName}: ${l.supplier}${l.description ? ", " + window.OrderUI.itemText(l) : ""}`;
  }

  let data = null;
  let seq = 0;
  let loadedAt = 0;

  function setStatus(text, kind) {
    const s = $("dlStatus");
    s.textContent = text || "";
    s.className = "dl-status" + (kind ? " dl-status-" + kind : "");
  }

  // ------------------------------------------------------------------ rendering ---

  // A line's job: a link for people who may open jobs (the workshop manager may not).
  function jobNode(l) {
    if (!can("jobs.view")) return el("span", { class: "dl-job", text: l.jobName });
    return el("a", { class: "dl-job", href: "/job.html?id=" + encodeURIComponent(l.jobId) + "#orders", text: l.jobName });
  }

  // "Qty 24", for the printed sheet (blank when the line has no quantity).
  function qtyText(l) {
    const q = window.OrderUI.fmtQty(l.quantity);
    return q ? "Qty " + q : "";
  }

  // ------------------------------------------------- stock and paint (M11) ---

  function stockItems() {
    return (data && data.stock && Array.isArray(data.stock.items)) ? data.stock.items : [];
  }
  function stockRecent() {
    return (data && data.stock && Array.isArray(data.stock.recent)) ? data.stock.recent : [];
  }

  // A stock item's key on the page: its type and id ("stock:2026-10:Supplier", "paint:3").
  function sid(it) {
    return it.type + ":" + it.id;
  }

  // Whether the user may open the item's own page (lib/pages.js).
  function mayOpen(it) {
    if (it.type === "stock") return can("stock.count") || can("stock.order");
    if (it.type === "stock_line") return can("orders.view");
    return false;
  }

  function safeLink(it) {
    return typeof it.link === "string" && /^\/(?!\/)/.test(it.link) ? it.link : null;
  }

  const itemName = (it) => window.OrderUI.stockName(it);

  // Printed: the item for a stock line, else the order's label.
  function printLabel(it) {
    if (it.type !== "stock_line") return it.label;
    return it.label + ": " + it.item + (it.code ? " (" + it.code + ")" : "") + (qtyText(it) ? ", " + qtyText(it) : "");
  }

  function itemNode(it) {
    const href = safeLink(it);
    if (href && mayOpen(it)) return el("a", { class: "dl-job", href, text: it.label });
    return el("span", { class: "dl-job", text: it.label });
  }

  // ---------------------------------------------------- one block per order ---
  // 0.2.61 (docs/plans/simplify-plan.md, piece 4): the lines of one saved supplier order sit together, so
  // its supplier, PO number, reference and date are said once. A line with no saved order is grouped with
  // the same supplier's others. Every line keeps its own buttons.

  // An order line or a stock item as the block shows it.
  function asRow(kind, v) {
    return { kind, v, key: kind === "line" ? String(v.id) : sid(v), supplier: String(v.supplier || "").trim(), poId: v.poId || null, poNumber: v.poNumber || null };
  }
  // Received and undone together: an order line, or an item of a monthly stock order.
  const canJoin = (r) => r.kind === "line" || r.v.type === "stock_line";

  function blocksOf(rows, keyOf) {
    const at = new Map();
    for (const r of rows) {
      const own = r.poId ? "po:" + r.poId : canJoin(r) ? "sup:" + r.supplier.toLowerCase() : "one:" + r.key;
      const key = own + "|" + (keyOf ? keyOf(r) : "");
      if (!at.has(key)) at.set(key, { key, supplier: r.supplier, poId: r.poId, poNumber: r.poNumber, rows: [] });
      at.get(key).rows.push(r);
    }
    return [...at.values()];
  }

  // Every row waiting, with where it shows: the date groups' lines, then Stock and paint.
  const waitingRows = () => data.groups.flatMap((g) => g.lines.map((l) => asRow("line", l))).concat(stockItems().map((it) => asRow("stock", it)));

  const refOf = (b) => (b.poId && data.poRefs && data.poRefs[b.poId]) || "";

  // The line's notes without the PO line its order wrote there, which the heading already says.
  function ownNotes(r, b) {
    const said = [b.poNumber, b.poNumber + " · Ref: " + refOf(b)];
    return String(r.v.notes || "").split("\n").filter((t) => !(b.poNumber && said.includes(t.trim()))).join("\n").trim();
  }

  function expectedText(date) {
    if (!date) return "no expected date";
    if (date === data.date) return "expected today";
    const late = Math.round((Date.parse(data.date) - Date.parse(date)) / 86400000);
    return "expected " + shortDay(date) + (late > 0 ? `, ${plural(late, "day", "days")} late` : "");
  }

  function actButton(act, id, text, label, primary) {
    return el("button", { type: "button", class: "hs-btn" + (primary ? " hs-btn-primary" : ""), "data-act": act, "data-id": id, text, "aria-label": label });
  }

  // recent: a received line (Undo), else one waiting (Received, and Short or damaged).
  function rowNode(r, b, recent, ownDate) {
    const v = r.v;
    const line = r.kind === "line";
    const acts = line ? window.OrderUI.actions(v) : { receive: can("orders.receive"), undoReceived: can("orders.receive") };
    const title = line ? v.description || "No description" : v.type === "stock_line" ? v.item + (v.code ? " (" + v.code + ")" : "") : v.label;
    const what = el("div", { class: "dl-what" }, el("span", { class: "dl-item", text: title }));
    if (line) what.append(jobNode(v));
    else if (v.type === "stock_line" || (safeLink(v) && mayOpen(v))) what.append(itemNode(v));
    if (ownDate) what.append(el("span", { class: "dl-small" + (v.overdue ? " dl-late" : ""), text: expectedText(v.expectedDate).replace(/^./, (c) => c.toUpperCase()) }));
    // "DRAWERS" under the description, as on the Orders page and the job page.
    const kind = line ? window.OrderUI.kindLabel(v) : null;
    if (kind) what.append(kind);
    const notes = line ? ownNotes(r, b) : "";
    if (notes) what.append(el("span", { class: "dl-small dl-notes", text: notes }));
    const note = window.OrderUI.noteBlock(line ? v : { deliveryNote: v.deliveryNote || "", status: recent ? "received" : "ordered" });
    if (note) what.append(note);
    const name = line ? lineName(v) : itemName(v);
    const box = el("div", { class: "dl-acts" });
    if (recent) {
      if (acts.undoReceived) box.append(actButton(line ? "undoReceived" : "sUndo", r.key, "Undo", "Undo received: " + name));
    } else {
      if (acts.note) box.append(el("button", { type: "button", class: "dl-link", "data-act": "note", "data-id": r.key, text: "Short or damaged", "aria-label": "Short or damaged: " + name }));
      if (acts.receive) box.append(actButton(line ? "receive" : "sReceive", r.key, "Received", "Received: " + name, true));
    }
    return el("div", { class: "dl-line", "data-row": r.key },
      el("span", { class: "dl-qty", text: window.OrderUI.fmtQty(v.quantity) }), what, box);
  }

  // where: the block's place on the page, so its All button finds it again after a click.
  const blocks = new Map();
  function blockNode(b, where, recent) {
    const id = where + "|" + b.key;
    blocks.set(id, b);
    const n = b.rows.length;
    const first = b.rows[0].v;
    const dates = new Set(b.rows.map((r) => r.v.expectedDate || ""));
    const bits = [b.poNumber];
    let late = false;
    if (recent) {
      bits.push(`received ${shortDay(first.receivedDate)}${first.receivedBy && first.receivedBy.name ? " by " + first.receivedBy.name : ""}`);
    } else {
      late = b.rows.some((r) => r.v.overdue);
      bits.push(dates.size === 1 ? expectedText(first.expectedDate) : "more than one date");
      if (b.rows[0].kind === "stock" && !canJoin(b.rows[0]) && first.orderedDate) bits.push("ordered " + shortDay(first.orderedDate));
      const more = b.poId ? waitingRows().filter((r) => r.poId === b.poId).length - n : 0;
      if (more > 0) bits.push(`${plural(more, "more line", "more lines")} of this order elsewhere on this page`);
    }
    if (refOf(b)) bits.push("Ref " + refOf(b));
    const all = b.poId && n > 1 && can("orders.receive")
      ? actButton(recent ? "undoAll" : "receiveAll", id, recent ? `Undo all ${n}` : `All ${n} received`, `${recent ? `Undo all ${n} received` : `All ${n} received`}: ${b.supplier}, ${b.poNumber}`) : null;
    return el("div", { class: "dl-block" },
      el("div", { class: "dl-block-head" },
        el("span", { class: "dl-sup", text: b.supplier || "No supplier yet" }),
        el("span", { class: "dl-meta" + (late ? " dl-late" : ""), text: bits.filter(Boolean).join(" · ") }), all),
      ...b.rows.map((r) => rowNode(r, b, recent, !recent && dates.size > 1)));
  }

  const groupLabel = (g) => (g.id === "overdue" ? "Late" : g.label);

  function groupNode(id, label, rows, late, note) {
    return el("section", { class: "dl-group", id: "dl-g-" + id, "aria-labelledby": "dl-h-" + id },
      el("div", { class: "hs-sectionbar dl-bar" + (late ? " hs-sectionbar-orange" : "") },
        el("h2", { id: "dl-h-" + id, tabindex: "-1" }, label + " ",
          el("span", { class: "dl-count" + (late ? " dl-count-overdue" : ""), text: String(rows.length) })),
        note ? el("span", { class: "dl-bar-note", text: note }) : null),
      ...blocksOf(rows).map((b) => blockNode(b, id, false)));
  }

  function renderGroups() {
    const shown = data.groups.filter((g) => g.lines.length);
    const stock = stockItems();
    const out = shown.map((g) => groupNode(g.id, groupLabel(g), g.lines.map((l) => asRow("line", l)), g.id === "overdue"));
    if (!shown.length) out.push(el("p", { class: "dl-empty dl-nothing", text: stock.length ? "No job lines on order." : "Nothing on order." }));
    if (stock.length) {
      out.push(groupNode("stock", "Stock and paint", stock.map((it) => asRow("stock", it)), stock.some((it) => it.overdue), "Workshop stock, paint orders and drawer stock"));
    }
    $("dlGroups").replaceChildren(...out);
  }

  // Job lines and stock receipts together, newest first (each list already is).
  function recentAll() {
    const out = (data.recent || []).map((l) => ({ kind: "line", date: l.receivedDate || "", v: l }))
      .concat(stockRecent().map((it) => ({ kind: "stock", date: it.receivedDate || "", v: it })));
    return out.map((r, i) => Object.assign(r, { i })).sort((a, b) => b.date.localeCompare(a.date) || a.i - b.i);
  }

  function renderRecent() {
    const all = recentAll();
    $("dlRecent").hidden = false;
    $("dlRecentCount").textContent = `(${all.length})`;
    $("dlRecentEmpty").hidden = all.length > 0;
    const rows = all.map((r) => asRow(r.kind, r.v));
    $("dlRecentRows").replaceChildren(...blocksOf(rows, (r) => `${r.v.receivedDate}|${r.v.receivedBy ? r.v.receivedBy.id : ""}`).map((b) => blockNode(b, "recent", true)));
  }

  function render() {
    $("dlDate").textContent = dayName(data.date);
    blocks.clear();
    renderGroups();
    renderRecent();
  }

  // ------------------------------------------------------------------- loading ---

  // `quiet`: a failure keeps what is on screen without a sentence (the idle reload retries).
  async function load(quiet) {
    const mine = ++seq;
    let d;
    try {
      d = await api("/api/orders/deliveries");
    } catch (e) {
      if (mine === seq && !quiet) setStatus(e instanceof TypeError ? "Couldn't reach the server. Reload to try again." : e.message, "err");
      return false;
    }
    if (mine !== seq) return false;
    data = d;
    loadedAt = Date.now();
    if (!window.cc || window.cc.loaded) render(); // otherwise the start waits for the shell
    return true;
  }

  function findLine(id) {
    for (const g of data.groups) for (const l of g.lines) if (l.id === id) return { line: l, group: g };
    for (const l of data.recent) if (l.id === id) return { line: l, group: null };
    return null;
  }

  // ------------------------------------------------------------------- actions ---

  function focusNode(n) {
    if (!n) return false;
    n.focus();
    return document.activeElement === n;
  }

  // A button by its action and id (a stock item's id is text that may hold any character, so the
  // ids are compared, not put in a selector).
  function button(id, act) {
    const want = String(id);
    for (const b of document.querySelectorAll(".dl-page button[data-act]")) {
      if (b.getAttribute("data-act") === act && b.getAttribute("data-id") === want) return b;
    }
    return null;
  }

  function heading(id) {
    return $(id);
  }

  // After a reload: the next line's Received button (in the order the page showed), or the
  // group's heading, or the next group's, or Received recently, or the page heading.
  function focusAfterReceive(id, before) {
    const ids = before.lines;
    const at = ids.indexOf(id);
    for (const next of ids.slice(at + 1)) {
      if (focusNode(button(next, "receive")) || focusNode(button(next, "note"))) return;
    }
    const groups = before.groups;
    const gi = groups.indexOf(before.groupOf[id]);
    for (const g of groups.slice(gi).concat(groups.slice(0, gi).reverse())) {
      if (focusNode(heading("dl-h-" + g))) return;
    }
    if (focusNode(heading("dlRecentTitle"))) return;
    focusNode($("dlTitle"));
  }

  // After Undo: the next Undo button in Received recently, or the line's Received button (it is
  // back on the list), or the section heading.
  function focusAfterUndo(id, before) {
    const ids = before.recent;
    const at = ids.indexOf(id);
    for (const next of ids.slice(at + 1).concat(ids.slice(0, at).reverse())) {
      if (focusNode(button(next, "undoReceived"))) return;
    }
    if (focusNode(button(id, "receive"))) return;
    if (focusNode(heading("dlRecentTitle"))) return;
    focusNode($("dlTitle"));
  }

  function snapshot() {
    const groupOf = {};
    const lines = [];
    for (const g of data.groups) for (const l of g.lines) {
      lines.push(l.id);
      groupOf[l.id] = g.id;
    }
    return { lines, groupOf, groups: data.groups.filter((g) => g.lines.length).map((g) => g.id), recent: data.recent.map((l) => l.id) };
  }

  let busy = false;
  async function run(act, id) {
    if (busy || !data) return;
    const found = findLine(id);
    if (!found) return;
    const line = found.line;
    busy = true;
    try {
      const before = snapshot();
      const res = await window.OrderUI[act](line);
      if (!res) return; // cancelled: OrderUI puts focus back on the button
      if (res.refused) {
        // Refused (its sentence was in the dialog): the line may have changed elsewhere, so show
        // the list as it is now, with focus back on the same button if the line still has it.
        await load();
        if (!focusNode(button(id, act))) {
          if (act === "undoReceived") focusAfterUndo(id, before);
          else focusAfterReceive(id, before);
        }
        return;
      }
      const after = res.order || {};
      let said;
      if (act === "receive") said = "Received: " + lineName(line) + ".";
      else if (act === "undoReceived") said = "Back to ordered: " + lineName(line) + ".";
      else said = (after.deliveryNote ? "Delivery note saved: " : "Delivery note cleared: ") + lineName(line) + ".";
      setStatus(said, "ok");
      await load();
      if (act === "receive") focusAfterReceive(id, before);
      else if (act === "undoReceived") focusAfterUndo(id, before);
      else if (!focusNode(button(id, "note"))) focusAfterReceive(id, before); // the note stays on its line
    } finally {
      busy = false;
    }
  }

  // --- stock, paint and drawer-stock items (M11) ---

  function findItem(key) {
    for (const it of stockItems()) if (sid(it) === key) return it;
    for (const it of stockRecent()) if (sid(it) === key) return it;
    return null;
  }

  // After receiving an item: the next item's Received button, else the section's heading (or the
  // job groups'), else Received recently.
  function focusAfterItemReceive(key, before) {
    const at = before.items.indexOf(key);
    for (const next of before.items.slice(at + 1).concat(before.items.slice(0, Math.max(at, 0)).reverse())) {
      if (focusNode(button(next, "sReceive"))) return;
    }
    if (focusNode(heading("dl-h-stock"))) return;
    if (focusNode(heading("dlRecentTitle"))) return;
    focusNode($("dlTitle"));
  }

  // After Undo on an item: the next Undo in Received recently, or the item's Received button.
  function focusAfterItemUndo(key, before) {
    const ids = before.recentKeys;
    const at = ids.indexOf(key);
    for (const next of ids.slice(at + 1).concat(ids.slice(0, Math.max(at, 0)).reverse())) {
      if (focusNode(button(next.id, next.act))) return;
    }
    if (focusNode(button(key, "sReceive"))) return;
    if (focusNode(heading("dlRecentTitle"))) return;
    focusNode($("dlTitle"));
  }

  async function runItem(act, key) {
    if (busy || !data) return;
    const it = findItem(key);
    if (!it) return;
    busy = true;
    try {
      const before = {
        items: stockItems().map(sid),
        recentKeys: recentAll().map((r) => (r.kind === "stock" ? { id: sid(r.v), act: "sUndo" } : { id: String(r.v.id), act: "undoReceived" })),
      };
      const item = { name: itemName(it), orderedDate: it.orderedDate, receivedDate: it.receivedDate, deliveryNote: it.deliveryNote };
      const send = (body) => window.OrderUI.sendReceived(it, body);
      const res = act === "sReceive" ? await window.OrderUI.receiveItem(item, send) : await window.OrderUI.undoReceivedItem(item, send);
      if (!res) return; // cancelled: OrderUI puts focus back on the button
      if (res.refused) {
        await load();
        if (!focusNode(button(key, act))) {
          if (act === "sUndo") focusAfterItemUndo(key, before);
          else focusAfterItemReceive(key, before);
        }
        return;
      }
      setStatus((act === "sReceive" ? "Received: " : "Back to ordered: ") + itemName(it) + ".", "ok");
      await load();
      if (act === "sReceive") focusAfterItemReceive(key, before);
      else focusAfterItemUndo(key, before);
    } finally {
      busy = false;
    }
  }

  // --- a whole supplier order at once (0.2.61) ---
  // POST /api/orders/receive: every line by its own rule, all or nothing (lib/receivemany.js).

  async function runAll(undo, id) {
    const b = blocks.get(id);
    if (busy || !data || !b) return;
    const ui = window.OrderUI.ui;
    const n = b.rows.length;
    const name = `${b.supplier}, ${b.poNumber}`;
    const listed = b.rows.map((r) => [window.OrderUI.fmtQty(r.v.quantity), r.v.description || r.v.item].filter(Boolean).join(" x ")).join("; ");
    const send = { orderIds: b.rows.filter((r) => r.kind === "line").map((r) => r.v.id), stockLineIds: b.rows.filter((r) => r.kind === "stock").map((r) => r.v.id) };
    const post = (more) => ui.sendVia((d) => api("/api/orders/receive", { method: "POST", body: JSON.stringify(d) }), { ...send, ...more });
    const today = todayISO();
    const ordered = b.rows.map((r) => r.v.orderedDate || "").sort().pop();
    const date = ui.dateInput(today, ordered || null, today);
    busy = true;
    try {
      const res = await ui.dialog(undo ? {
        title: `Undo all ${n} received?`,
        note: `${name}: ${listed}.`,
        hint: "They all go back to ordered and wait for delivery again. Any delivery notes stay.",
        submit: `Undo all ${n}`,
        cancel: "Keep received",
        focus: "cancel",
        run: () => post({ undo: true }),
      } : {
        title: `All ${n} received`,
        note: `${name}: ${listed}.`,
        fields: [ui.field("Date received", date)],
        hint: "Only if every line has arrived in full. If something is short or damaged, close this and mark the lines one at a time.",
        submit: `Mark all ${n} received`,
        focus: date,
        run: () => {
          if (!ui.validDate(date.value)) throw new Error("Choose the date it arrived");
          return post({ receivedDate: date.value });
        },
      });
      if (!res) return; // cancelled: the dialog puts focus back on the button
      await load();
      if (res.refused) return;
      setStatus(undo ? `All ${n} back to ordered: ${name}.` : `All ${n} received: ${name}. To undo, open Received in the last 14 days.`, "ok");
      if (!focusNode($("dlRecentTitle"))) focusNode($("dlTitle"));
    } finally {
      busy = false;
    }
  }

  document.addEventListener("click", (e) => {
    const b = e.target.closest && e.target.closest("button[data-act]");
    if (!b || !b.closest(".dl-page")) return;
    const act = b.getAttribute("data-act");
    if (act === "sReceive" || act === "sUndo") {
      runItem(act, b.getAttribute("data-id"));
      return;
    }
    if (act === "receiveAll" || act === "undoAll") {
      runAll(act === "undoAll", b.getAttribute("data-id"));
      return;
    }
    run(act, Number(b.getAttribute("data-id")));
  });

  // ---------------------------------------------------------------- idle reload ---
  // As the board does: every 5 minutes the list reloads, so lines received or changed elsewhere
  // show as they are now; only when no dialog is open, nothing is being sent and the tab is
  // visible (a tab that comes back after 5 minutes or more reloads then). Focus stays on the
  // same control (by its line and action, or its id) and the scroll position is kept. A failed
  // reload keeps what is on screen; the next one retries.
  const IDLE_RELOAD_MS = 5 * 60 * 1000;

  function idle() {
    return !!data && !busy && document.visibilityState === "visible" && !document.querySelector("dialog[open]");
  }

  async function idleReload() {
    if (!idle()) return false;
    const a = document.activeElement;
    const key = a && a !== document.body
      ? { act: a.getAttribute("data-act"), id: a.getAttribute("data-id"), elId: a.id || null }
      : null;
    const x = window.scrollX;
    const y = window.scrollY;
    if (!(await load(true))) return false;
    if (key) {
      const back = key.act && key.id ? button(key.id, key.act) : key.elId ? $(key.elId) : null;
      if (back && back !== document.activeElement) back.focus({ preventScroll: true });
    }
    window.scrollTo(x, y);
    return true;
  }

  setInterval(idleReload, IDLE_RELOAD_MS);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && loadedAt && Date.now() - loadedAt >= IDLE_RELOAD_MS) idleReload();
  });

  // -------------------------------------------------------------------- print ---

  function buildPrint() {
    const sheet = $("dlPrintSheet");
    if (!data) {
      sheet.replaceChildren();
      return;
    }
    const groups = data.groups.filter((g) => PRINT_GROUPS.includes(g.id) && g.lines.length);
    const head = el("div", { class: "dl-p-head" },
      el("div", null,
        el("h1", { class: "dl-p-h1", text: "Deliveries" }),
        el("p", { class: "dl-p-date", text: dayName(data.date, true) })),
      el("div", { class: "dl-p-sign" }, el("span", { class: "dl-p-label", text: "Checked by" }), el("span", { class: "dl-p-rule" })));
    const out = [head];
    // Stock and paint items due within the same 7 days (overdue ones included); the rest are
    // counted in the foot.
    const weekEnd = addDays(data.date, 7);
    const items = stockItems();
    const dueItems = items.filter((it) => it.expectedDate && it.expectedDate <= weekEnd);
    if (!groups.length && !dueItems.length) out.push(el("p", { class: "dl-p-empty", text: "Nothing is due in the next 7 days." }));
    for (const g of groups) {
      const cols = el("colgroup", null, ...["dl-pc-tick", "dl-pc-date", "dl-pc-job", "dl-pc-sup", "dl-pc-desc", "dl-pc-note"].map((c) => el("col", { class: c })));
      const hr = el("tr", null, ...["", "Expected", "Job", "Supplier", "Description", "Delivery note"].map((t) => el("th", { scope: "col", text: t })));
      const tb = el("tbody", null, ...g.lines.map((l) => el("tr", null,
        el("td", { class: "dl-p-tick" }, el("span", { class: "dl-p-box" })),
        el("td", { class: "dl-p-nowrap", text: l.expectedDate ? fmtDate(l.expectedDate) : "" }),
        el("td", { class: "dl-p-strong", text: l.jobName }),
        el("td", { text: l.supplier }),
        el("td", { text: (l.description || "") + (qtyText(l) ? (l.description ? ", " : "") + qtyText(l) : "") }),
        el("td", { class: "dl-p-note", text: (l.deliveryNote || "").trim() }))));
      out.push(el("section", { class: "dl-p-group" },
        el("h2", { class: "dl-p-h2", text: `${groupLabel(g)} (${g.lines.length})` }),
        el("table", { class: "dl-p-table" }, cols, el("thead", null, hr), tb)));
    }
    if (dueItems.length) {
      const cols = el("colgroup", null, ...["dl-pc-tick", "dl-pc-date", "dl-pc-what", "dl-pc-sup", "dl-pc-date", "dl-pc-note"].map((c) => el("col", { class: c })));
      const hr = el("tr", null, ...["", "Expected", "Order", "Supplier", "Ordered", "Delivery note"].map((t) => el("th", { scope: "col", text: t })));
      const tb = el("tbody", null, ...dueItems.map((it) => el("tr", null,
        el("td", { class: "dl-p-tick" }, el("span", { class: "dl-p-box" })),
        el("td", null, el("span", { class: "dl-p-nowrap", text: fmtDate(it.expectedDate) }),
          it.overdue ? el("span", { class: "dl-p-over", text: "Overdue" }) : null),
        el("td", { class: "dl-p-strong", text: printLabel(it) }),
        el("td", { text: it.supplier || "" }),
        el("td", { class: "dl-p-nowrap", text: fmtDate(it.orderedDate) }),
        el("td", { class: "dl-p-note", text: (it.deliveryNote || "").trim() }))));
      out.push(el("section", { class: "dl-p-group" },
        el("h2", { class: "dl-p-h2", text: `Stock and paint (${dueItems.length})` }),
        el("table", { class: "dl-p-table" }, cols, el("thead", null, hr), tb)));
    }
    const later = data.groups.filter((g) => !PRINT_GROUPS.includes(g.id)).reduce((n, g) => n + g.lines.length, 0);
    const laterItems = items.length - dueItems.length;
    const notOn = [];
    if (later) notOn.push(plural(later, "line", "lines"));
    if (laterItems) notOn.push(plural(laterItems, "stock or paint order", "stock or paint orders"));
    if (notOn.length) out.push(el("p", { class: "dl-p-foot", text: `Not on this list: ${notOn.join(" and ")} expected later or with no date yet.` }));
    sheet.replaceChildren(...out);
  }

  let titleBefore = null;
  function beforePrint() {
    buildPrint();
    if (titleBefore == null) titleBefore = document.title;
    document.title = "Deliveries " + fmtDate((data && data.date) || todayISO());
  }
  function afterPrint() {
    if (titleBefore != null) document.title = titleBefore;
    titleBefore = null;
  }
  window.addEventListener("beforeprint", beforePrint);
  window.addEventListener("afterprint", afterPrint);
  $("dlPrint").addEventListener("click", () => {
    beforePrint();
    window.print();
  });

  // --------------------------------------------------------------------- start ---

  $("dlDate").textContent = dayName(todayISO());
  (async () => {
    // Buttons and job links depend on the user's keys, so wait for the shell too.
    const ready = window.cc && window.cc.ready ? window.cc.ready : Promise.resolve();
    const [, ok] = await Promise.all([ready, load()]);
    if (ok) {
      setStatus("", "");
      render();
    }
  })();
})();
