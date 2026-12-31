// The job page's Orders & materials tab as status lanes (0.2.43; docs/plans/orders-materials-plan.md,
// layout B chosen by Todd 2026-12-09; the list itself is docs/plans/jobpage-contracts.md section C).
//
// 0.2.61 (docs/plans/simplify-plan.md piece 2): one line of facts above, a lane with nothing in it is narrow and
// says so, Add a line is at the foot of the first lane, and what is waiting goes to JobAttention.
//
// The Send to order card button above the lanes opens the popup that checks, saves and sends the lines
// (0.2.44; ordercard.js). One card per material line, in four lanes by where it is up to:
//   Needs a person  not sent, no supplier or no quantity (the missing field is right on the card);
//   To order        "Ready to send" (complete, not sent), then the sent lines by supplier, each supplier
//                   with Mark N ordered (a small form: ordered date, expected, supplier ref; it makes the PO);
//   Ordered         by PO, overdue first, with Receive for the PO (and per line in the card);
//   In              received, or wholly covered from stock.
// Under the lanes: "Added by hand", the job's order lines with no material line behind them (typed into
// Ordering > Orders, or older lines such as a drawer grid line), with the same order actions; then the
// lines left out of the order (Include), and one quiet line naming the quote items the catalogue filter
// leaves out. A card opens to edit its fields (saved as you leave each one) and to run its order line's
// actions (orderui.js dialogs for Received, Delivery note, Edit, Undo received).
// Teal text is a suggestion (prefill); orange is what still needs a person. Every rule lives on the
// server (lib/materials.js, lib/projectjobs.js, lib/orders.js); this only hides what the user can't
// use. All text goes in through textContent. Page classes here are jm-.
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);

  let jobId = null;
  let can = () => false;
  let onOrdersChanged = () => {};
  let onJobState = () => {};
  let started = false;
  let data = null; // GET .../materials: {lines, sections, joinr}
  let prev = null; // GET .../project/send-preview
  let orders = []; // GET .../orders: the job's live order lines
  let suppliers = []; // datalist
  let busy = false;
  let seq = 0;
  const open = new Set(); // card keys ("m12" a material line, "o34" an order line added by hand) that are open
  let markFor = null; // the supplier whose Mark ordered form is open

  function el(tag, props, ...kids) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === "class") node.className = v;
      else if (k === "text") node.textContent = v;
      else if (v === true) node.setAttribute(k, "");
      else if (v !== false && v != null) node.setAttribute(k, v);
    }
    for (const kid of kids) if (kid != null && kid !== false) node.append(kid);
    return node;
  }

  function setLine(msg, kind) {
    const n = $("jmStatus");
    n.textContent = msg || "";
    n.className = "jo-status " + (kind || "muted");
  }

  const errText = (e) => (e instanceof TypeError ? "Couldn't reach the server. Reload to try again." : e.message);
  const fmtQty = (q) => (q == null ? "" : String(Math.round(q * 1000) / 1000));
  const qtyText = (q, unit) => (fmtQty(q) + (unit ? " " + unit : "")).trim();

  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  // 2027-01-18 -> "18 Jan 2027" (or "18 Jan" with short).
  function fmtDay(v, short) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v || ""));
    if (!m) return "";
    return Number(m[3]) + " " + MONTHS[Number(m[2]) - 1] + (short ? "" : " " + m[1]);
  }
  function sydneyDay(t) {
    try {
      return new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney" }).format(new Date(t));
    } catch (e) {
      return "";
    }
  }
  const sydneyToday = () => sydneyDay(Date.now());

  function sectionLabel(id) {
    const s = data && data.sections.find((x) => x.id === id);
    if (s) return s.label;
    const t = String(id || "").replace(/_/g, " ");
    return t.charAt(0).toUpperCase() + t.slice(1);
  }

  // A modal on the shell's cc-dialog frame; resolves true only when the confirm button is pressed.
  function confirmDialog(title, paras, confirmLabel, opts) {
    const o = opts || {};
    return new Promise((resolve) => {
      let answer = false;
      const dlg = el("dialog", { class: "cc-dialog jo-dialog", "aria-label": title });
      document.body.append(dlg);
      dlg.addEventListener("close", () => {
        dlg.remove();
        resolve(answer);
      });
      dlg.addEventListener("mousedown", (e) => {
        if (e.target === dlg) dlg.close();
      });
      const keep = el("button", { type: "button", class: "hs-btn", text: o.keepLabel || "Keep it" });
      const yes = el("button", { type: "button", class: "hs-btn " + (o.primary ? "hs-btn-primary" : "hs-btn-stop"), text: confirmLabel });
      keep.addEventListener("click", () => dlg.close());
      yes.addEventListener("click", () => {
        answer = true;
        dlg.close();
      });
      const list = Array.isArray(paras) ? paras : [paras];
      dlg.append(
        el(
          "div",
          { class: "cc-dialog-form" },
          el("h2", { class: "cc-dialog-title", text: title }),
          ...list.map((t) => el("p", { class: "cc-dialog-note", text: t })),
          el("div", { class: "cc-dialog-actions" }, keep, yes)
        )
      );
      dlg.showModal();
    });
  }

  // ---- the model ------------------------------------------------------------------------------------

  // The same test as lib/projectjobs.js problemsOf: no supplier, or no quantity above 0.
  function missingOf(l) {
    const m = [];
    if (!l.supplier) m.push("supplier");
    if (l.qty == null || !(l.qty > 0)) m.push("quantity");
    return m;
  }

  const detailText = (l) => [l.brand, l.code, l.colour, l.finish].filter(Boolean).join(", ");
  const DETAIL_FIELDS = [
    ["brand", "Brand"],
    ["code", "Code"],
    ["colour", "Colour"],
    ["finish", "Finish"],
  ];

  // A line's order line (from GET .../orders), else a stand-in from the materials list's own fields.
  function orderOf(l) {
    if (!l.ordered) return null;
    return orders.find((o) => o.id === l.orderId) || { id: l.orderId, status: l.orderStatus, expectedDate: l.orderExpected, supplier: l.supplier, stub: true };
  }

  // "needs" | "ready" | "to_order" | "ordered" | "in"
  function laneOf(l) {
    const o = orderOf(l);
    if (!o) return missingOf(l).length ? "needs" : "ready";
    if (o.status === "received") return "in";
    if (o.status === "ordered") return "ordered";
    return o.reservedFromStock ? "in" : "to_order";
  }

  function model() {
    const lines = data ? data.lines.filter((l) => !l.skipOrder) : [];
    const m = { lines, needs: [], ready: [], toOrder: new Map(), ordered: new Map(), inn: [], byHand: [], leftOut: [], filtered: [] };
    for (const l of lines) {
      const lane = laneOf(l);
      const o = orderOf(l);
      if (lane === "needs") m.needs.push(l);
      else if (lane === "ready") m.ready.push(l);
      else if (lane === "in") m.inn.push(l);
      else if (lane === "to_order") {
        const k = o.supplier || l.supplier || "";
        if (!m.toOrder.has(k)) m.toOrder.set(k, []);
        m.toOrder.get(k).push(l);
      } else {
        const k = o.poNumber ? "po:" + o.poNumber : "s:" + (o.supplier || "") + ":" + (o.orderedDate || "");
        if (!m.ordered.has(k)) m.ordered.set(k, { supplier: o.supplier || l.supplier || "", po: o.poNumber || null, orderedDate: o.orderedDate || null, lines: [] });
        m.ordered.get(k).lines.push(l);
      }
    }
    const linked = new Set((data ? data.lines : []).filter((l) => l.ordered).map((l) => l.orderId));
    m.byHand = orders.filter((o) => !linked.has(o.id) && o.status !== "cancelled");
    for (const l of data ? data.lines : []) {
      if (!l.skipOrder) continue;
      if (l.skipReason === "catalogue") m.filtered.push(l);
      else m.leftOut.push(l);
    }
    return m;
  }

  const groupOver = (g) => g.lines.some((l) => { const o = orderOf(l); return o && o.overdue; });

  // ---- saving -----------------------------------------------------------------------------------------

  function replaceLine(fresh) {
    const i = data.lines.findIndex((l) => l.id === fresh.id);
    if (i >= 0) data.lines[i] = fresh;
  }

  // A redraw rebuilds every card. What is typed in them (and in an open Mark ordered form) and isn't
  // saved yet, and where the cursor is, are noted before it and put back after it.
  let redrawing = false;

  function fieldAt(card, name) {
    return $("jmBody").querySelector(`[data-card="${card}"] [data-field="${name}"]`);
  }

  function snapshotTyping() {
    const at = document.activeElement;
    const place = (i) => (i === at ? { start: i.selectionStart, end: i.selectionEnd } : null);
    const out = { fields: [], mark: null };
    for (const i of $("jmBody").querySelectorAll("[data-card] [data-field]")) {
      const typed = i.dataset.saved !== undefined && i.value !== i.dataset.saved;
      if (!typed && i !== at) continue;
      out.fields.push({ card: i.closest("[data-card]").dataset.card, name: i.dataset.field, typed, value: i.value, sent: i.dataset.sent, focus: place(i) });
    }
    const f = $("jmBody").querySelector("form.jm-mo");
    if (f) out.mark = { supplier: f.dataset.mark, inputs: [...f.querySelectorAll("input")].map((i) => ({ name: i.name, value: i.value, focus: place(i) })) };
    return out;
  }

  function restoreTyping(snap) {
    const back = (i, t) => {
      i.focus({ preventScroll: true });
      if (t.start != null) i.setSelectionRange(t.start, t.end);
    };
    for (const t of snap.fields) {
      const i = fieldAt(t.card, t.name);
      if (!i || i.disabled) continue;
      if (t.typed && i.value !== t.value) {
        i.value = t.value;
        if (t.sent !== undefined) i.dataset.sent = t.sent;
      }
      if (t.focus) back(i, t.focus);
    }
    const f = snap.mark && $("jmBody").querySelector("form.jm-mo");
    if (!f || f.dataset.mark !== snap.mark.supplier) return;
    for (const t of snap.mark.inputs) {
      const i = f.elements[t.name];
      i.value = t.value;
      if (t.focus) back(i, t.focus);
    }
  }

  // One field of a line: saves, then redraws (keeping focus on the same field when the card stays put,
  // unless the user has moved on to another).
  async function saveField(l, patch, input) {
    const before = laneOf(l);
    const field = input && input.getAttribute("data-field");
    const sent = input && input.value;
    const live = () => (field && fieldAt("m" + l.id, field)) || input;
    try {
      const fresh = await api("/api/job-records/" + jobId + "/materials/" + l.id, { method: "PATCH", body: JSON.stringify(patch) });
      replaceLine(fresh);
      setLine("", "muted");
      await loadPreview();
      listChanged();
      const moved = laneOf(fresh) !== before;
      if (live().value === sent) live().dataset.saved = sent;
      render();
      if (moved) setLine("Saved: " + fresh.name + ". It moved to " + laneName(laneOf(fresh)) + ".", "ok");
      const a = document.activeElement;
      if (a && a !== document.body) return;
      const again = field && fieldAt("m" + fresh.id, field);
      if (again) again.focus();
      else focusCard("m" + fresh.id);
    } catch (e) {
      delete live().dataset.sent;
      setLine(errText(e), "err");
    }
  }

  function laneName(lane) {
    return { needs: "Needs a person", ready: "To order (ready to send)", to_order: "To order", ordered: "Ordered", in: "In" }[lane] || lane;
  }

  function focusCard(key) {
    const b = document.querySelector(`[data-card="${key}"] .jm-cardhead`) || document.querySelector(`button[data-toggle="${key}"]`);
    if (b) b.focus();
  }

  // ---- order actions (a card's order line, or a line added by hand) -----------------------------------

  const ORDER_ACTS = [
    { id: "markOrdered", label: "Mark ordered", primary: true },
    { id: "receive", label: "Received", primary: true, dialog: true },
    { id: "note", label: "Delivery note", dialog: true },
    { id: "edit", label: "Edit order line", dialog: true },
    { id: "undoOrdered", label: "Undo ordered" },
    { id: "undoReceived", label: "Undo received", dialog: true },
    { id: "cancel", label: "Cancel" },
    { id: "delete", label: "Delete", danger: true },
  ];

  function orderButtons(o, cardKey) {
    const may = window.OrderUI && !o.stub ? window.OrderUI.actions(o) : {};
    const out = [];
    for (const a of ORDER_ACTS) {
      if (a.id === "delete") {
        if (o.status !== "to_order" || !can("orders.edit")) continue;
      } else if (!may[a.id]) continue;
      out.push(
        el("button", {
          type: "button",
          class: "hs-btn hs-btn-sm" + (a.primary ? " hs-btn-primary" : "") + (a.danger ? " hs-btn-stop" : ""),
          "data-oact": a.id,
          "data-oid": String(o.id),
          "data-card": cardKey,
          text: a.label,
        })
      );
    }
    return out;
  }

  const orderName = (o) => (o.supplier || "No supplier") + (o.description ? ", " + window.OrderUI.itemText(o) : "");

  async function runOrderAction(act, id, opener) {
    if (busy) return;
    const o = orders.find((x) => x.id === id);
    const a = ORDER_ACTS.find((x) => x.id === act);
    if (!o || !a) return;
    busy = true;
    try {
      let r;
      if (a.dialog) {
        r = await window.OrderUI[act](o);
        if (!r) return;
        if (r.refused) {
          await load(true);
          return;
        }
      } else {
        if (act === "cancel" || act === "delete") {
          const ok = await confirmDialog(
            act === "cancel" ? "Cancel this order line?" : "Delete this order line?",
            orderName(o) + (act === "cancel" ? ". The line stays on the job, marked cancelled." : ". It is removed from the job and the Orders page. Only an administrator can restore it."),
            act === "cancel" ? "Cancel line" : "Delete line",
            { keepLabel: "Keep line" }
          );
          if (!ok) {
            if (opener && opener.isConnected) opener.focus();
            return;
          }
        }
        setLine("Saving...", "muted");
        try {
          r =
            act === "cancel" || act === "delete"
              ? await api("/api/orders/" + encodeURIComponent(o.id) + "/" + act, { method: "POST", body: "{}" })
              : await api("/api/orders/" + encodeURIComponent(o.id), { method: "PATCH", body: JSON.stringify({ status: act === "markOrdered" ? "ordered" : "to_order" }) });
        } catch (e) {
          await load(true);
          setLine(errText(e), "err");
          return;
        }
      }
      if (r && r.job) onJobState(r.job);
      await load(true);
      setLine(a.label.replace(" order line", "") + ": " + orderName(o) + ".", "ok");
      onOrdersChanged();
      const key = opener && opener.getAttribute("data-card");
      if (key) focusCard(key);
    } finally {
      busy = false;
    }
  }

  // Mark a supplier's To order lines ordered in one go (one PO), from the lane's small form.
  async function markGroup(supplier, form) {
    const ids = (model().toOrder.get(supplier) || []).map(orderOf).filter((o) => o && !o.stub && !o.reservedFromStock).map((o) => o.id);
    if (!ids.length || busy) return;
    busy = true;
    const btn = form.querySelector("button[type=submit]");
    btn.disabled = true;
    setLine("Marking ordered...", "muted");
    try {
      const body = { orderIds: ids, orderedDate: form.elements.orderedDate.value || null, expectedDate: form.elements.expectedDate.value || null, supplierRef: form.elements.supplierRef.value };
      const r = await api("/api/orders/mark-ordered", { method: "POST", body: JSON.stringify(body) });
      markFor = null;
      refreshJob();
      await load(true);
      const po = r.supplierOrder && r.supplierOrder.poNumber;
      setLine("Marked " + ids.length + " ordered from " + supplier + (po ? " as " + po : "") + ".", "ok");
      onOrdersChanged();
    } catch (e) {
      btn.disabled = false;
      setLine(errText(e), "err");
    } finally {
      busy = false;
    }
  }

  // Receive every line of an ordered group (today's date; a line's own Received sets another date).
  async function receiveGroup(key, opener) {
    const g = model().ordered.get(key);
    if (!g || busy) return;
    busy = true;
    opener.disabled = true;
    setLine("Receiving...", "muted");
    let done = 0;
    try {
      for (const l of g.lines) {
        const o = orderOf(l);
        if (!o || o.stub || o.status !== "ordered") continue;
        const r = await api("/api/orders/" + encodeURIComponent(o.id), { method: "PATCH", body: JSON.stringify({ status: "received" }) });
        if (r && r.job) onJobState(r.job);
        done += 1;
      }
      await load(true);
      setLine("Received " + done + (done === 1 ? " line" : " lines") + " from " + (g.supplier || "the supplier") + (g.po ? ", " + g.po : "") + ".", "ok");
      onOrdersChanged();
    } catch (e) {
      await load(true);
      setLine((done ? "Received " + done + ", then: " : "") + errText(e), "err");
    } finally {
      busy = false;
    }
  }

  function refreshJob() {
    api("/api/job-records/" + jobId).then((j) => onJobState(j), () => {});
  }

  // ---- drawing: the summary ---------------------------------------------------------------------------

  function renderSummary(m) {
    const box = $("jmSummary");
    if (!data) {
      box.replaceChildren();
      return;
    }
    const canEdit = can("jobs.edit");
    const over = m.lines.map(orderOf).concat(m.byHand).filter((o) => o && o.overdue);
    const fact = (label, ...kids) => el("div", { class: "jo-sumitem" }, el("span", { class: "jo-sumlabel", text: label }), ...kids);

    const date = el("input", { class: "hs-input", id: "jmInstall", type: "date", value: (prev && prev.requestedInstallDate) || "", "aria-label": "Requested install date" });
    date.disabled = !canEdit || !prev;
    date.dataset.saved = date.value;
    // The browser fires change at every key that makes a real date (1 on the way to 12), so a typed date is
    // saved on leaving the box or Enter; one picked from the calendar at once.
    let typing = false;
    date.addEventListener("keydown", (ev) => {
      typing = true;
      if (ev.key === "Enter") saveInstall(date);
    });
    date.addEventListener("change", () => { if (!typing) saveInstall(date); });
    date.addEventListener("blur", () => {
      typing = false;
      saveInstall(date);
    });

    const latest = prev && prev.latest;
    const facts = [
      fact("Lines", el("span", { class: "jo-sumval", text: String(m.lines.length + m.byHand.length) }), over.length ? el("span", { class: "jm-overt", text: over.length + " overdue" }) : m.lines.length + m.byHand.length ? el("span", { class: "muted", text: "none overdue" }) : null),
      fact("Requested install", date),
    ];
    if (latest && latest.sentAt) facts.push(fact("Last sent", el("span", { class: "jo-sumval", text: "Revision " + latest.revision + ", " + fmtDay(sydneyDay(latest.sentAt), true) + (latest.changed ? ", changed since" : "") })));
    if (canEdit && data.joinr.linked && data.joinr.hasJoinrLines) {
      const upd = el("button", { type: "button", class: "hs-btn hs-btn-sm", id: "jmUpdate", text: "Update from Joinr" });
      upd.addEventListener("click", async () => {
        upd.disabled = true;
        await updateFromJoinr();
        upd.disabled = false;
      });
      facts.push(el("div", { class: "jo-sumitem" }, upd));
    }
    // A date being typed, or not saved yet, stays as it is: only what is around it is redrawn.
    const old = $("jmInstall");
    const typed = old && (old.value !== old.dataset.saved || old.validity.badInput);
    if (old && (typed || old === document.activeElement)) {
      if (!typed && old.value !== date.value) old.value = old.dataset.saved = date.value;
      const keep = old.closest(".jo-sumitem");
      for (const n of [...box.children]) if (n !== keep) n.remove();
      keep.before(facts[0]);
      keep.after(...facts.slice(2));
    } else box.replaceChildren(...facts);
    renderCardButton(canEdit);
    attend(m, over);
  }

  // What the list is waiting on, for Needs attention and this tab's count.
  function attend(m, over) {
    const A = window.JobAttention;
    if (!A) return;
    const need = (n) => (n === 1 ? "needs" : "need");
    const supplier = m.needs.filter((l) => !l.supplier).length;
    const qty = m.needs.filter((l) => l.supplier).length;
    const colours = prev ? prev.problems.filter((p) => p.missing.includes("colour")).length : 0;
    const parts = [];
    const add = (n, what) => n && parts.push((parts.length ? n : nLines(n).replace(" line", " order line")) + " " + need(n) + " " + what);
    add(supplier, "a supplier");
    add(qty, "a quantity");
    add(colours, "a colour");
    const lines = over.map((o) => ({ late: true, tab: "orders", text: `Order overdue, was due ${fmtDay(o.expectedDate, true)}: ` + [o.supplier, o.description].filter(Boolean).join(", ") }));
    if (parts.length) lines.push({ tab: "orders", text: A.list(parts) + " before " + (supplier + qty + colours === 1 ? "it" : "they") + " can be sent to Ordering" });
    A.lines("orders", lines);
    const check = new Set(m.needs.map((l) => l.id).concat(prev ? prev.problems.map((p) => p.id) : [])).size;
    A.count("orders", "overdue", { n: over.length, late: true, word: "overdue" });
    A.count("orders", "check", { n: over.length ? 0 : check, word: "to check" });
  }

  // ---- drawing: cards ---------------------------------------------------------------------------------

  function input(l, field, props) {
    const canEdit = can("jobs.edit");
    const sug = l.suggested.includes(field) && !l.ordered;
    const inp = el("input", Object.assign({ class: "hs-input jm-in" + (sug ? " jm-sug" : ""), "data-field": field, autocomplete: "off", "aria-label": props.label + " for " + l.name }, props.attrs || {}));
    inp.value = props.value == null ? "" : String(props.value);
    inp.disabled = !canEdit;
    inp.dataset.saved = inp.value;
    // change, and blur for text put back by a redraw (which fires no change). Each value is sent once.
    const save = () => {
      if (redrawing) return;
      if (inp.validity.badInput) {
        setLine(props.label + " for " + l.name + " must be a number.", "err");
        return;
      }
      const v = inp.value;
      if (v === (inp.dataset.sent !== undefined ? inp.dataset.sent : inp.dataset.saved)) return;
      inp.dataset.sent = v;
      const patch = {};
      if (field === "qty") patch.qty = v === "" ? null : Number(v);
      else patch[field] = v;
      saveField(l, patch, inp);
    };
    inp.addEventListener("change", save);
    inp.addEventListener("blur", save);
    return inp;
  }

  function field(label, node, wide) {
    return el("label", { class: "jm-f" + (wide ? " jm-wide" : "") }, el("span", { class: "jm-lab", text: label }), node);
  }

  function sectionSelect(l) {
    const sel = el("select", { class: "hs-input jm-in", "data-field": "section", "aria-label": "Section for " + l.name });
    const ids = data.sections.map((s) => s.id);
    if (l.section && !ids.includes(l.section)) sel.append(el("option", { value: l.section, text: sectionLabel(l.section) }));
    for (const s of data.sections) sel.append(el("option", { value: s.id, text: s.label }));
    sel.value = l.section || "other";
    sel.disabled = !can("jobs.edit");
    sel.addEventListener("change", () => saveField(l, { section: sel.value }, sel));
    return sel;
  }

  function orderFacts(o) {
    if (!o || o.stub) return null;
    const bits = [];
    if (o.poNumber) bits.push(o.poNumber);
    if (o.orderedDate) bits.push("ordered " + fmtDay(o.orderedDate, true));
    if (o.expectedDate) bits.push((o.overdue ? "overdue, was due " : "due ") + fmtDay(o.expectedDate, true));
    if (o.receivedDate) bits.push("received " + fmtDay(o.receivedDate, true) + (o.receivedBy && o.receivedBy.name ? " by " + o.receivedBy.name : ""));
    if (o.reservedQty) bits.push(o.reservedFromStock ? "covered from stock" : fmtQty(o.reservedQty) + " reserved from stock");
    if (o.deliveryNote) bits.push("note: " + o.deliveryNote);
    return bits.length ? el("p", { class: "jm-facts" + (o.overdue ? " jm-over" : ""), text: bits.join(" · ") }) : null;
  }

  // The open part of a card: its fields, then the line's own buttons and its order line's.
  function cardMore(l, key) {
    const canEdit = can("jobs.edit");
    const o = orderOf(l);
    const grid = el(
      "div",
      { class: "jm-grid" },
      field("Item", input(l, "name", { label: "Item", value: l.name, attrs: { type: "text", maxlength: "300" } }), true),
      field("Qty", input(l, "qty", { label: "Quantity", value: fmtQty(l.qty), attrs: { type: "number", min: "0", step: "any" } })),
      field("Unit", input(l, "unit", { label: "Unit", value: l.unit, attrs: { type: "text", maxlength: "30" } })),
      field("Supplier", input(l, "supplier", { label: "Supplier", value: l.supplier, attrs: { type: "text", maxlength: "200", list: "jmSuppliers" } }), true),
      ...DETAIL_FIELDS.map(([k, label]) => field(label, input(l, k, { label, value: l[k], attrs: { type: "text", maxlength: "100" } }))),
      field("Section", sectionSelect(l)),
      field("Notes", input(l, "notes", { label: "Notes", value: l.notes, attrs: { type: "text", maxlength: "1000" } }), true)
    );
    const acts = el("div", { class: "jm-acts" });
    if (canEdit && !l.ordered) {
      acts.append(
        el("button", { type: "button", class: "hs-btn hs-btn-sm hs-btn-quiet", "data-act": "skip", "data-id": String(l.id), "data-card": key, text: "Leave out" }),
        el("button", { type: "button", class: "hs-btn hs-btn-sm hs-btn-stop", "data-act": "remove", "data-id": String(l.id), "data-card": key, text: "Remove" })
      );
    }
    if (o && !o.stub) acts.append(...orderButtons(o, key));
    const origin = l.origin === "typed" ? "Typed" : l.origin === "edited" ? "From Joinr, edited" : "From Joinr";
    return el(
      "div",
      { class: "jm-more" },
      el("p", { class: "jm-facts" }, origin + (l.goneFromJoinr ? " · no longer in Joinr" : "")),
      orderFacts(o),
      l.changedSinceOrdered ? el("p", { class: "jm-facts jm-chg", text: "The order still says: " + l.changedSinceOrdered.ordered + ". Tell Ordering, who can ring the supplier and correct the order line." }) : null,
      grid,
      acts.childElementCount ? acts : null
    );
  }

  function card(l, opts) {
    const o = orderOf(l);
    const key = "m" + l.id;
    const isOpen = open.has(key);
    const lane = laneOf(l);
    const det = detailText(l);
    const sugDet = !l.ordered && DETAIL_FIELDS.some(([k]) => l.suggested.includes(k));
    let right = "";
    let rightCls = "";
    if (lane === "in") right = o && o.status === "received" ? "In " + fmtDay(o.receivedDate, true) + (o.receivedBy && o.receivedBy.name ? ", " + o.receivedBy.name : "") : "From stock";
    else if (opts && opts.showSupplier) right = l.supplier || "";
    else if (lane === "ordered" && o && o.expectedDate) right = (o.overdue ? "Overdue " : "Due ") + fmtDay(o.expectedDate, true);
    else {
      right = sectionLabel(l.section);
      rightCls = "jm-tag";
    }
    const over = o && o.overdue;
    const head = el(
      "button",
      { type: "button", class: "jm-cardhead", "aria-expanded": isOpen ? "true" : "false", "data-toggle": key },
      el("span", { class: "jm-cn", text: l.name }),
      el("span", { class: "jm-cq", text: qtyText(l.qty, l.unit) || "No qty" })
    );
    const node = el(
      "div",
      { class: "jm-card" + (lane === "needs" && !isOpen ? " jm-card-row" : "") + (over ? " jm-card-over" : "") + (lane === "needs" ? " jm-card-need" : "") + (isOpen ? " jm-card-open" : ""), "data-card": key },
      head,
      el(
        "div",
        { class: "jm-cd" },
        el("span", { class: det && sugDet ? "jm-sugt" : "", text: det || l.notes || "" }),
        el("span", { class: lane === "ordered" && over ? "jm-overt" : rightCls, text: right })
      )
    );
    if (l.origin === "typed" || l.goneFromJoinr || l.changedSinceOrdered) {
      // On a line that needs a person they share the line under the name; else they have their own.
      const row = node.classList.contains("jm-card-row");
      (row ? node.querySelector(".jm-cd") : node).append(el("span", { class: "jm-marks" + (row ? " jm-marks-in" : "") }, l.origin === "typed" ? el("span", { class: "jm-mark", text: "Typed" }) : null, l.goneFromJoinr ? el("span", { class: "jm-mark jm-mark-o", text: "No longer in Joinr" }) : null, l.changedSinceOrdered ? el("span", { class: "jm-mark jm-mark-o", text: "Changed since ordered" }) : null));
    }
    if (lane === "needs" && !isOpen && can("jobs.edit")) {
      const miss = missingOf(l);
      const quick = el("div", { class: "jm-quick" });
      if (miss.includes("supplier")) quick.append(input(l, "supplier", { label: "Supplier", value: "", attrs: { type: "text", maxlength: "200", list: "jmSuppliers", placeholder: "Choose supplier" } }));
      if (miss.includes("quantity")) quick.append(input(l, "qty", { label: "Quantity", value: "", attrs: { type: "number", min: "0", step: "any", placeholder: "Qty" } }));
      for (const i of quick.querySelectorAll("input")) i.classList.add("jm-att");
      node.append(quick);
    }
    if (isOpen) node.append(cardMore(l, key));
    return node;
  }

  // A lane's help line shows only while it is empty.
  function laneBox(cls, title, count, sub) {
    return el(
      "section",
      { class: "jm-lane " + cls + (count ? "" : " is-empty"), "aria-label": title + ", " + count },
      el("div", { class: "jm-lh" }, el("h3", { class: "jm-lt", text: title }), el("span", { class: "jm-lc", text: String(count) })),
      count ? null : el("p", { class: "jm-lsub", text: sub })
    );
  }

  function groupHead(name, sub, subCls, button) {
    return el(
      "div",
      { class: "jm-sg" },
      el("span", { class: "jm-sgw" }, el("b", { text: name }), sub ? el("span", { class: "jm-sgs " + (subCls || ""), text: sub }) : null),
      button || null
    );
  }

  function markForm(supplier, count) {
    const f = el("form", { class: "jm-mo", "data-mark": supplier });
    const today = sydneyToday();
    f.append(
      field("Ordered", el("input", { class: "hs-input", type: "date", name: "orderedDate", value: today, max: today })),
      field("Expected", el("input", { class: "hs-input", type: "date", name: "expectedDate" })),
      field("Supplier ref", el("input", { class: "hs-input", type: "text", name: "supplierRef", maxlength: "100", placeholder: "Optional", autocomplete: "off" }), true),
      el(
        "div",
        { class: "jm-moacts" },
        el("button", { type: "button", class: "hs-btn hs-btn-sm hs-btn-quiet", "data-markcancel": "1", text: "Cancel" }),
        el("button", { type: "submit", class: "hs-btn hs-btn-sm hs-btn-primary", text: "Mark " + count + " ordered, make PO" })
      )
    );
    f.addEventListener("submit", (ev) => {
      ev.preventDefault();
      markGroup(supplier, f);
    });
    return f;
  }

  function renderLanes(m) {
    const body = $("jmBody");
    if (!data) {
      body.replaceChildren();
      return;
    }
    const addBtn = () => {
      if (!can("jobs.edit")) return null;
      const b = el("button", { type: "button", class: "hs-btn hs-btn-sm", id: "jmAddBtn", "aria-controls": "jmForm", "aria-expanded": $("jmForm").hidden ? "false" : "true", text: "Add a line" });
      b.addEventListener("click", () => {
        const f = $("jmForm");
        f.hidden = !f.hidden;
        b.setAttribute("aria-expanded", f.hidden ? "false" : "true");
        if (f.hidden) return;
        f.scrollIntoView({ block: "nearest" });
        $("jmName").focus();
      });
      return el("div", { class: "jm-add" }, b);
    };
    if (!m.lines.length) {
      const j = data.joinr;
      const said = j.linked && !j.hasJoinrLines ? "No materials yet. Fill from Joinr, or add a line." : "No materials yet.";
      body.replaceChildren(el("div", { class: "jm-none" }, el("p", { class: "muted", text: said }), addBtn() || ""));
      return;
    }
    const canMark = can("orders.mark_ordered");
    const canReceive = can("orders.receive");

    const needs = laneBox("jm-l-need", "Needs a person", m.needs.length, "Every line has a supplier and a quantity.");
    for (const l of m.needs) needs.append(card(l));
    needs.append(addBtn() || "");

    let toCount = m.ready.length;
    for (const ls of m.toOrder.values()) toCount += ls.length;
    const to = laneBox("jm-l-to", "To order", toCount, "Nothing waiting to be ordered.");
    if (m.ready.length) {
      const noColour = prev ? prev.problems.filter((p) => p.missing.includes("colour") && m.ready.some((l) => l.id === p.id)).length : 0;
      const first = noColour ? noColour + (noColour === 1 ? " needs" : " need") + " a colour first. " : "";
      to.append(groupHead("Ready to send", first + "Send to order card puts these on Orders"));
      for (const l of m.ready) to.append(card(l, { showSupplier: true }));
    }
    const sups = [...m.toOrder.keys()].sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" }));
    for (const s of sups) {
      const ls = m.toOrder.get(s);
      const ids = ls.map(orderOf).filter((o) => o && !o.stub && !o.reservedFromStock);
      let btn = null;
      if (canMark && ids.length && markFor !== s) btn = el("button", { type: "button", class: "hs-btn hs-btn-sm hs-btn-primary", "data-markopen": s, text: "Mark " + ids.length + " ordered" });
      to.append(groupHead(s || "No supplier", null, null, btn));
      if (canMark && markFor === s && ids.length) to.append(markForm(s, ids.length));
      for (const l of ls) to.append(card(l));
    }

    let ordCount = 0;
    for (const g of m.ordered.values()) ordCount += g.lines.length;
    const ord = laneBox("jm-l-ord", "Ordered", ordCount, "Nothing on order.");
    const groups = [...m.ordered.entries()].sort((a, b) => (groupOver(b[1]) ? 1 : 0) - (groupOver(a[1]) ? 1 : 0) || String(a[1].supplier).localeCompare(String(b[1].supplier)));
    for (const [k, g] of groups) {
      const over = groupOver(g);
      const first = orderOf(g.lines[0]) || {};
      const sub = [g.po, g.orderedDate ? "ordered " + fmtDay(g.orderedDate, true) : null, first.expectedDate ? (over ? "overdue, was due " : "due ") + fmtDay(first.expectedDate, true) : null].filter(Boolean).join(" · ");
      const btn = canReceive ? el("button", { type: "button", class: "hs-btn hs-btn-sm", "data-receive": k, text: "Receive" + (g.lines.length > 1 ? " " + g.lines.length : "") }) : null;
      ord.append(groupHead(g.supplier || "No supplier", sub, over ? "jm-overt" : "", btn));
      for (const l of g.lines) ord.append(card(l));
    }

    const inn = laneBox("jm-l-in", "In", m.inn.length, "Nothing received yet.");
    for (const l of m.inn) {
      const o = orderOf(l) || {};
      inn.append(groupHead(l.supplier || o.supplier || "No supplier", o.poNumber || (o.reservedFromStock ? "From stock" : "")));
      inn.append(card(l));
    }
    // A lane with lines gets the room; an empty one only what its words need.
    const cols = [m.needs.length, toCount, ordCount, m.inn.length].map((n) => (n ? "minmax(0, 1fr)" : "minmax(140px, 0.4fr)")).join(" ");
    body.replaceChildren(el("div", { class: "jm-lanes", style: "--jm-cols: " + cols }, needs, to, ord, inn));
  }

  // ---- drawing: added by hand, left out, filtered ----------------------------------------------------

  const ORDER_BADGE = {
    to_order: ["To order", "hs-badge-na"],
    ordered: ["Ordered", "hs-badge-teal"],
    received: ["Received", "hs-badge-go"],
  };

  // A line added by hand shows its main action (Mark ordered or Received); More opens the rest.
  function handButtons(o) {
    const key = "o" + o.id;
    const all = orderButtons(o, key);
    if (open.has(key)) return all.concat(el("button", { type: "button", class: "hs-btn hs-btn-sm hs-btn-quiet", "data-toggle": key, "aria-expanded": "true", text: "Less" }));
    const main = all.filter((b) => ["markOrdered", "receive"].includes(b.getAttribute("data-oact")));
    const more = all.length > main.length ? el("button", { type: "button", class: "hs-btn hs-btn-sm hs-btn-quiet", "data-toggle": key, "aria-expanded": "false", text: "More" }) : null;
    return more ? main.concat(more) : main;
  }

  function renderHand(m) {
    const box = $("jmHand");
    if (!m.byHand.length) {
      box.replaceChildren();
      return;
    }
    const tb = el("tbody");
    for (const o of m.byHand) {
      const [t, c] = ORDER_BADGE[o.status] || [o.status, "hs-badge-na"];
      const kind = o.kind === "drawers" ? "Drawer grid" : o.kind === "paint" ? "Paint order" : null;
      tb.append(
        el(
          "tr",
          { "data-card": "o" + o.id },
          el("td", { class: "jm-hs", text: o.supplier || "" }),
          el("td", { class: "jm-hitem" }, document.createTextNode(o.description || ""), kind ? el("span", { class: "jm-mark", text: kind }) : null, o.notes ? el("div", { class: "jm-sub", text: o.notes }) : null),
          el("td", { class: "jm-num", text: o.quantity == null ? "" : fmtQty(o.quantity) }),
          el("td", {}, el("span", { class: "hs-badge " + c, text: t }), o.overdue ? el("span", { class: "hs-badge hs-badge-stop jm-gap", text: "Overdue" }) : null),
          el("td", { text: o.poNumber || "" }),
          el("td", { class: o.overdue ? "jm-overt" : "", text: o.expectedDate ? fmtDay(o.expectedDate, true) : "" }),
          el("td", { class: "jm-sub", text: o.createdByName || "" }),
          el("td", { class: "jm-hacts" }, ...handButtons(o))
        )
      );
    }
    box.replaceChildren(
      el(
        "section",
        { class: "jm-hand", "aria-labelledby": "jmHandH" },
        el("div", { class: "hs-sectionbar" }, el("h2", { id: "jmHandH", text: "Added by hand in Orders" }), el("span", { class: "jo-barnote", text: m.byHand.length + (m.byHand.length === 1 ? " order line" : " order lines") + " with no material line behind " + (m.byHand.length === 1 ? "it" : "them") })),
        el(
          "div",
          { class: "jo-wrap" },
          el(
            "table",
            { class: "hs-table jm-htable" },
            el("thead", {}, el("tr", {}, ...["Supplier", "Item", "Qty", "Status", "PO", "Expected", "Added by", ""].map((h) => el("th", { scope: "col", text: h })))),
            tb
          )
        )
      )
    );
  }

  function renderFoot(m) {
    const box = $("jmFoot");
    const kids = [];
    if (m.leftOut.length) {
      const canEdit = can("jobs.edit");
      const list = el("ul", { class: "jm-leftlist" });
      for (const l of m.leftOut) {
        list.append(
          el(
            "li",
            {},
            el("span", { class: "jm-cn", text: l.name }),
            el("span", { class: "jm-sub", text: " " + qtyText(l.qty, l.unit) + (l.section === "drawers" && !l.skipReason ? " · on the drawer order (before 0.2.43)" : "") }),
            canEdit ? el("button", { type: "button", class: "hs-btn hs-btn-sm", "data-act": "include", "data-id": String(l.id), text: "Include" }) : null
          )
        );
      }
      kids.push(el("details", { class: "jm-leftout" }, el("summary", { text: "Left out of the order (" + m.leftOut.length + ")" }), list));
    }
    if (m.filtered.length) {
      const names = [...new Set(m.filtered.map((l) => l.name))];
      const p = el("p", { class: "jm-filtered", text: names.length + (names.length === 1 ? " quote item" : " quote items") + " not ordered (catalogue filter): " + names.join(", ") + ". " });
      if (can("catalogue.admin")) p.append(el("a", { href: "/settings.html#catalogue", text: "Catalogue filter" }));
      kids.push(p);
    }
    box.replaceChildren(...kids);
  }

  function renderSuppliers() {
    $("jmSuppliers").replaceChildren(...suppliers.map((s) => el("option", { value: s })));
  }

  function render() {
    const m = model();
    const canEdit = can("jobs.edit");
    if (!canEdit) $("jmForm").hidden = true;
    $("jmFill").hidden = !(canEdit && data && data.joinr.linked && !data.joinr.hasJoinrLines);
    renderSummary(m);
    const typed = snapshotTyping();
    redrawing = true;
    renderLanes(m);
    redrawing = false;
    restoreTyping(typed);
    renderHand(m);
    renderFoot(m);
  }

  // Project steps and Order lists sent (jobsteps.js) read the same list.
  function listChanged() {
    if (window.JobProject) window.JobProject.refresh();
  }

  // ---- loading ----------------------------------------------------------------------------------------

  async function loadPreview() {
    try {
      prev = await api("/api/job-records/" + jobId + "/project/send-preview");
    } catch (e) {
      /* the lanes still work without the preview; the Send to order card button stays hidden */
    }
  }

  async function loadOrders() {
    try {
      orders = await api("/api/job-records/" + jobId + "/orders?all=0");
    } catch (e) {
      orders = [];
    }
  }

  async function load(keepMsg) {
    const mine = ++seq;
    let r;
    try {
      [r] = await Promise.all([api("/api/job-records/" + jobId + "/materials"), loadPreview(), loadOrders()]);
    } catch (e) {
      if (mine === seq) setLine(errText(e), "err");
      return false;
    }
    if (mine !== seq) return true;
    data = r;
    if (!keepMsg) setLine("", "muted");
    render();
    if (started) listChanged();
    return true;
  }

  async function take(r) {
    if (r && r.lines) {
      data = r;
      await Promise.all([loadPreview(), loadOrders()]);
      render();
      listChanged();
    }
  }

  // ---- actions --------------------------------------------------------------------------------------

  let installSave = null; // the save on its way: the Send to order card popup reads the date after it

  function saveInstall(inp) {
    if (redrawing || !inp.isConnected) return;
    if (inp.validity.badInput) { // half typed: it reads as "", which would clear the saved one
      setLine("The requested install date is not finished: complete it or clear it.", "err");
      return;
    }
    if (inp.value !== inp.dataset.saved) installSave = sendInstall(inp, inp.value, inp.dataset.saved);
  }

  async function sendInstall(inp, value, was) {
    inp.dataset.saved = value; // each date is sent once
    setLine("Saving...", "muted");
    try {
      // keepalive: leaving the box may be leaving the page.
      await api("/api/job-records/" + jobId, { method: "PATCH", keepalive: true, body: JSON.stringify({ requestedInstallDate: value || null }) });
    } catch (e) {
      if (inp.dataset.saved === value) inp.dataset.saved = was;
      setLine(errText(e), "err");
      return;
    }
    if (prev) prev.requestedInstallDate = value || null;
    const now = $("jmInstall");
    if (now && now !== inp && now !== document.activeElement) now.value = now.dataset.saved = value; // redrawn meanwhile
    setLine("Requested install date saved.", "ok");
    document.dispatchEvent(new CustomEvent("cc:job-changed", { detail: { requestedInstallDate: value || null } }));
  }

  async function removeLine(l, opener) {
    const note = l.source === "joinr" ? "It will not come back when the quote is updated from Joinr." : "It is taken off the list.";
    const yes = await confirmDialog("Remove " + l.name + "?", note, "Remove");
    if (!yes) {
      opener.focus();
      return;
    }
    setLine("Removing...", "muted");
    try {
      await api("/api/job-records/" + jobId + "/materials/" + l.id, { method: "DELETE" });
    } catch (e) {
      setLine(errText(e), "err");
      return;
    }
    open.delete("m" + l.id);
    await load(true);
    setLine("Removed: " + l.name + ".", "ok");
    $("materials-h").focus();
  }

  async function setSkip(l, skip) {
    setLine(skip ? "Leaving out..." : "Including...", "muted");
    try {
      await api("/api/job-records/" + jobId + "/materials/" + l.id, { method: "PATCH", body: JSON.stringify({ skipOrder: skip }) });
    } catch (e) {
      setLine(errText(e), "err");
      return;
    }
    open.delete("m" + l.id);
    await load(true);
    setLine((skip ? "Left out of the order: " : "Included in the order: ") + l.name + ".", "ok");
    if (!skip) focusCard("m" + l.id);
  }

  async function onAdd(ev) {
    ev.preventDefault();
    const name = $("jmName");
    const btn = $("jmAdd");
    if (!name.value.trim()) {
      setLine("Type the item.", "err");
      name.focus();
      return;
    }
    btn.disabled = true;
    setLine("Adding...", "muted");
    try {
      await api("/api/job-records/" + jobId + "/materials", {
        method: "POST",
        body: JSON.stringify({
          section: $("jmSection").value,
          name: name.value,
          qty: $("jmQty").value === "" ? null : Number($("jmQty").value),
          unit: $("jmUnit").value,
          notes: $("jmNotes").value,
        }),
      });
    } catch (e) {
      setLine(errText(e), "err");
      btn.disabled = false;
      return;
    }
    btn.disabled = false;
    const said = "Added: " + name.value.trim() + ".";
    for (const id of ["jmName", "jmQty", "jmUnit", "jmNotes"]) $(id).value = "";
    await load(true);
    setLine(said, "ok");
    name.focus();
  }

  function sentence(s) {
    const bits = [];
    if (s.added) bits.push(s.added + " added");
    if (s.updated) bits.push(s.updated + " updated");
    if (s.gone) bits.push(s.gone + " no longer in Joinr");
    const kept = (s.kept || 0) + (s.removedKept || 0);
    const tail = kept ? " " + kept + (kept === 1 ? " line you changed or removed was left alone." : " lines you changed or removed were left alone.") : "";
    return (bits.length ? bits.join(", ") + "." : "Nothing to change.") + tail;
  }

  async function sync(path, working) {
    setLine(working, "muted");
    const r = await api("/api/job-records/" + jobId + "/materials/" + path, { method: "POST", body: "{}" });
    await take(r);
    return sentence(r.summary || {});
  }

  async function onFill(ev) {
    const btn = ev.currentTarget;
    btn.disabled = true;
    try {
      setLine("Materials from Joinr: " + (await sync("fill-from-joinr", "Filling from Joinr...")), "ok");
    } catch (e) {
      setLine(errText(e), "err");
    }
    btn.disabled = false;
  }

  // Called from the "Changed in Joinr" callout. Resolves the sentence to show there.
  async function updateFromJoinr() {
    try {
      const said = "Materials: " + (await sync("update-from-joinr", "Updating materials from Joinr..."));
      setLine(said, "ok");
      return { ok: true, text: said };
    } catch (e) {
      setLine(errText(e), "err");
      return { ok: false, text: errText(e) };
    }
  }

  // ---- the Send to order card button (the popup is ordercard.js) ---------------------------------------

  function renderCardButton(canEdit) {
    $("jmCard").hidden = !canEdit || !prev;
    if (!prev) return;
    const left = prev.lines.filter((l) => !l.orderLock).length;
    const colours = prev.problems.filter((p) => p.missing.includes("colour")).length;
    const must = prev.problems.filter((p) => p.missing.includes("supplier") || p.missing.includes("quantity")).length;
    const gaps = [colours ? colours + (colours === 1 ? " colour" : " colours") + " to choose" : "", must ? must + " missing a supplier or quantity" : ""].filter(Boolean).join(", ");
    let text;
    if (prev.sent) text = prev.latest.changed || prev.lines.some((l) => !l.ordered) ? "Sent, then changed. Save & send to update the card" : "Sent. Open to change lines not ordered yet, or add more";
    else if (!prev.lines.length) text = "No lines yet. Open to add them";
    else text = left + (left === 1 ? " line" : " lines") + " to check" + (gaps ? "" : ". All filled in");
    $("jmCardSub").replaceChildren(text + (gaps ? ". " : ""), gaps ? el("em", { text: gaps }) : "");
  }

  async function openCard() {
    setLine("", "muted");
    try {
      await installSave;
      await window.OrderCard.open({ jobId, opener: $("jmCard"), onSaved });
    } catch (e) {
      setLine(errText(e), "err");
    }
  }

  const DONE_KEY = "cc-order-card-done";
  const nLines = (n) => n + (n === 1 ? " line" : " lines");

  function showDone(bold, rest) {
    $("jmDone").hidden = false;
    $("jmDone").replaceChildren(el("b", { text: bold }), " " + rest);
  }

  // The popup saved (r.sent null) or sent. Says what happened, and redraws.
  async function onSaved(r) {
    const s = r.sent;
    if (!s) {
      $("jmDone").hidden = true;
      refreshJob();
      await load(true);
      setLine("Saved. " + (r.takenOff ? nLines(r.takenOff) + " taken off the card." : "Nothing was sent to Orders."), "ok");
      onOrdersChanged();
      return;
    }
    const told = " The order managers have been told.";
    let said;
    if (s.first) {
      const sup = s.suppliers.length;
      said = ["Order card sent.", nLines(s.created) + " to " + sup + (sup === 1 ? " supplier" : " suppliers") + (s.created === 1 ? " is" : " are") + " on Orders, to order." + told];
    } else {
      const parts = [s.created ? nLines(s.created) + " added" : "", s.updated ? nLines(s.updated) + " changed" : "", s.removed ? nLines(s.removed) + " taken off" : ""].filter(Boolean);
      said = ["Order card updated.", (parts.length ? parts.join(", ") + "." + told : "No order line needed changing.") + " Ordered lines were not touched."];
    }
    if (s.depositDue) said[1] += " The 10% deposit is now due.";
    if (s.boardWeek) said[1] += " The job is on the board in the week of " + fmtDay(s.boardWeek) + ".";
    // A first send moves the job, so the whole page is out of date: reload, and say it after.
    if (s.stageMoved || s.depositDue || s.boardWeek) {
      try {
        sessionStorage.setItem(DONE_KEY, JSON.stringify({ jobId, said }));
      } catch (e) {
        /* the page still reloads */
      }
      location.reload();
      return;
    }
    showDone(...said);
    refreshJob();
    await load(true);
    onOrdersChanged();
  }

  function doneAfterReload() {
    try {
      const d = JSON.parse(sessionStorage.getItem(DONE_KEY) || "null");
      sessionStorage.removeItem(DONE_KEY);
      if (!d || d.jobId !== jobId) return;
      showDone(...d.said);
      $("jmDone").focus({ preventScroll: true });
    } catch (e) {
      /* a convenience */
    }
  }

  async function loadSuppliers() {
    const set = new Set();
    try {
      for (const s of await api("/api/orders/suppliers")) set.add(s);
    } catch (e) {
      /* a convenience */
    }
    try {
      const d = await api("/api/material-section-suppliers");
      for (const s of d.sections) if (s.supplier) set.add(s.supplier);
    } catch (e) {
      /* a convenience */
    }
    suppliers = [...set].sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" }));
    renderSuppliers();
  }

  function fillSectionSelect() {
    const sel = $("jmSection");
    sel.replaceChildren(...data.sections.map((s) => el("option", { value: s.id, text: s.label })));
    sel.value = "other";
  }

  // Lines prefill has not looked at get their suggestions once, when the page opens.
  async function prefillOnOpen() {
    if (!data || !can("jobs.edit")) return;
    if (!data.lines.some((l) => !l.prefilledAt && !l.ordered)) return;
    try {
      const r = await api("/api/job-records/" + jobId + "/materials/prefill", { method: "POST", body: "{}" });
      if (r && r.lines) {
        data = { ...data, lines: r.lines };
        if (r.filled) await loadPreview();
        render();
      }
    } catch (e) {
      /* the lanes are usable without suggestions */
    }
  }

  function onClick(ev) {
    const t = ev.target.closest && ev.target.closest("button, [data-markcancel]");
    if (!t || t.disabled) return;
    const find = (id) => data && data.lines.find((x) => x.id === Number(id));
    if (t.hasAttribute("data-toggle")) {
      const key = t.getAttribute("data-toggle");
      if (open.has(key)) open.delete(key);
      else open.add(key);
      render();
      focusCard(key);
    } else if (t.hasAttribute("data-markopen")) {
      markFor = t.getAttribute("data-markopen");
      render();
      const f = $("jmBody").querySelector("form.jm-mo input");
      if (f) f.focus();
    } else if (t.hasAttribute("data-markcancel")) {
      const s = markFor;
      markFor = null;
      render();
      const b = [...$("jmBody").querySelectorAll("button[data-markopen]")].find((x) => x.getAttribute("data-markopen") === s);
      if (b) b.focus();
    } else if (t.hasAttribute("data-receive")) {
      receiveGroup(t.getAttribute("data-receive"), t);
    } else if (t.hasAttribute("data-oact")) {
      runOrderAction(t.getAttribute("data-oact"), Number(t.getAttribute("data-oid")), t);
    } else if (t.hasAttribute("data-act")) {
      const l = find(t.getAttribute("data-id"));
      if (!l) return;
      const act = t.getAttribute("data-act");
      if (act === "remove") removeLine(l, t);
      else if (act === "skip") setSkip(l, true);
      else if (act === "include") setSkip(l, false);
    }
  }

  async function start(opts) {
    jobId = opts.jobId;
    can = opts.can;
    if (opts.onOrdersChanged) onOrdersChanged = opts.onOrdersChanged;
    if (opts.onJobState) onJobState = opts.onJobState;
    $("materials").hidden = false;
    $("jmFill").addEventListener("click", onFill);
    $("jmForm").addEventListener("submit", onAdd);
    for (const id of ["jmBody", "jmHand", "jmFoot"]) $(id).addEventListener("click", onClick);
    $("jmCard").addEventListener("click", openCard);
    const ok = await load();
    doneAfterReload();
    if (data) fillSectionSelect();
    loadSuppliers();
    await prefillOnOpen();
    started = true;
    return ok;
  }

  // Redraws from the server (the order lines may have changed their status).
  function refresh() {
    if (started) return load(true);
    return Promise.resolve(false);
  }

  window.JobMaterials = { start, refresh, updateFromJoinr };
})();
