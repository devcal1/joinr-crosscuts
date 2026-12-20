// Accounts > Invoices > Payments and overdue, the payments side (0.2.59, docs/plans/invoice-one-source-plan.md). This is what Bank feeds was: payments
// are typed in by hand as they show on the bank statement, then matched to issued invoices. Typing an amount suggests
// the invoices that match it; picking one asks for a confirmation first. Talks to /api/bank-payments and
// GET /api/invoices/lanes. Everything is text content, never innerHTML.
// All money is whole cents; text is turned into cents by string handling, never by floating point.
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  function el(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === "class") e.className = v;
      else if (k === "text") e.textContent = v;
      else if (k === "on") for (const [ev, fn] of Object.entries(v)) e.addEventListener(ev, fn);
      else e.setAttribute(k, v === true ? "" : v);
    }
    for (const k of kids) if (k != null && k !== false) e.append(k);
    return e;
  }
  const can = (k) => !!(window.cc && window.cc.can && window.cc.can(k));

  // ---------- money and dates ----------
  const group = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  function money(c) {
    if (c == null) return "";
    const neg = c < 0;
    const a = Math.abs(c);
    return (neg ? "-" : "") + "$" + group(Math.floor(a / 100)) + "." + String(a % 100).padStart(2, "0");
  }
  const plain = (c) => Math.floor(c / 100) + "." + String(c % 100).padStart(2, "0"); // for an input box
  const MAX_CENTS = 100000000000; // $1,000,000,000: far past anything real, and still exact in a number
  // "1,234.50", "$1234.5", "12" -> cents. Anything else is refused, never guessed.
  function parseMoney(raw) {
    const bad = { error: "That amount is not clear. Type it like 1,234.50." };
    let s = String(raw == null ? "" : raw).trim().replace(/^\$\s*/, "").replace(/\s+/g, "");
    if (!s) return { error: "Type an amount." };
    if (s.includes(",")) {
      if (!/^\d{1,3}(,\d{3})+(\.\d{0,2})?$/.test(s)) return bad;
      s = s.replace(/,/g, "");
    }
    const m = /^(\d+)?(?:\.(\d{1,2}))?$/.exec(s);
    if (!m || (m[1] == null && m[2] == null)) return bad;
    const whole = Number(m[1] || "0");
    if (!Number.isSafeInteger(whole) || whole * 100 > MAX_CENTS) return bad;
    const cents = whole * 100 + Number((m[2] || "").padEnd(2, "0") || "0");
    if (cents <= 0) return { error: "The amount must be more than $0.00." };
    return { cents };
  }
  const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  function day(s) {
    if (!s) return "";
    const [y, m, d] = s.split("-").map(Number);
    return d + " " + MON[m - 1] + (String(y) === thisYear() ? "" : " " + y);
  }
  const sydneyToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney" }).format(new Date());
  const thisYear = () => (state.today || sydneyToday()).slice(0, 4);
  function daysBetween(a, b) {
    const t = (s) => Date.UTC(...s.split("-").map((x, i) => (i === 1 ? Number(x) - 1 : Number(x))));
    return Math.round((t(b) - t(a)) / 86400000);
  }
  const plural = (n, one, many) => n + " " + (n === 1 ? one : many);

  // ---------- server calls ----------
  // Like api() in shared.js, but the error keeps the status and body so a 409 can be told apart.
  async function call(method, path, body) {
    const res = await fetch(path, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (res.status === 401 && !location.pathname.startsWith("/login.html")) {
      const b = await res.json().catch(() => ({}));
      const next = encodeURIComponent(location.pathname + location.search);
      location.href = (b.locked ? "/login.html?locked=1&next=" : "/login.html?next=") + next;
      return new Promise(() => {});
    }
    if (!res.ok) {
      const b = await res.json().catch(() => ({}));
      const e = new Error(b.error || `Request failed (${res.status})`);
      e.status = res.status;
      e.body = b;
      throw e;
    }
    return res.status === 204 ? null : res.json();
  }

  // ---------- state ----------
  const LIST_STEP = 6;
  const state = {
    tab: "open", // open | matched | not_client
    payments: [],
    counts: { open: 0, matched: 0, notClient: 0 },
    shown: LIST_STEP,
    selId: null, // the payment open in the matcher dialog
    cands: [], // every issued invoice still owing, from the lanes
    today: null,
    sug: null, // { suggestions, combinations } for the payment open in the matcher
    sugFor: null,
    alloc: new Map(), // invoiceId -> { text }
    allocFor: null,
    search: "",
    pinId: Number(new URLSearchParams(location.search).get("match")) || null,
    pinInfo: null, // the invoice named in ?match= when it is not owing
    loadError: null,
    live: null, // the suggestions for the payment being typed: { amount, seq, data, error }
  };
  const TABS = [
    ["open", "To match", "open"],
    ["matched", "Matched", "matched"],
    ["not_client", "Not client payments", "notClient"],
  ];
  const sel = () => state.payments.find((p) => p.id === state.selId) || null;
  const inTab = (p) => p.state === state.tab;
  const matchOpen = () => $("matchDlg").open;

  function setStatus(text) {
    for (const id of ["opStatus", "opDlgStatus"]) if ($(id)) $(id).textContent = text || "";
  }
  function changed() { document.dispatchEvent(new Event("cc-payments-changed")); }

  // ---------- loading ----------
  let loadSeq = 0;
  async function loadAll() {
    const seq = ++loadSeq;
    let pay, lanes;
    try {
      [pay, lanes] = await Promise.all([call("GET", "/api/bank-payments?state=all"), call("GET", "/api/invoices/lanes")]);
    } catch (e) {
      if (seq !== loadSeq) return;
      state.loadError = "Could not load: " + e.message;
      render();
      return;
    }
    if (seq !== loadSeq) return;
    state.loadError = null;
    state.payments = pay.payments;
    state.counts = pay.counts;
    window.ccInvoiceTabs.set({ toMatch: pay.counts.open });
    state.today = lanes.today;
    state.cands = candidatesOf(lanes);
    if (state.pinId && !state.cands.some((c) => c.id === state.pinId) && !state.pinInfo) {
      try { state.pinInfo = (await call("GET", "/api/invoices/" + state.pinId)).invoice; } catch (e) { state.pinInfo = { missing: true }; }
      if (seq !== loadSeq) return;
    }
    if (matchOpen()) {
      if (!state.payments.some((p) => p.id === state.selId)) closeMatcher();
      else {
        const cur = sel();
        if (cur && !inTab(cur)) { state.tab = cur.state; state.shown = LIST_STEP; }
        await syncSelection();
      }
    }
    const d = $("opDate");
    if (d) d.max = state.today || sydneyToday();
    render();
  }

  // Candidates: issued invoices (they have a number) that still owe something.
  function candidatesOf(lanes) {
    const out = [];
    for (const j of lanes.jobs) {
      for (const x of [...j.parts, ...j.extras]) {
        if (!x.invoiceId || !x.number || !(x.balanceCents > 0)) continue;
        if (x.state !== "ready" && x.state !== "sent" && x.state !== "overdue") continue;
        out.push({
          id: x.invoiceId,
          number: x.number,
          origin: x.origin,
          jobId: j.job.id,
          jobName: j.job.name,
          clientName: j.job.clientName || "",
          what: x.label ? x.label : x.description ? "Extra: " + x.description : "Extra",
          totalCents: x.cents,
          paidCents: x.paidCents || 0,
          balanceCents: x.balanceCents,
          dueDate: x.dueDate || "",
          overdue: x.state === "overdue",
          reasons: [],
        });
      }
    }
    return out;
  }

  // After a (re)load or a new selection: fetch the suggestions for an open payment, drop ticks that no longer apply.
  async function syncSelection() {
    const p = sel();
    if (state.allocFor !== state.selId || !p || p.state !== "open") {
      state.alloc = new Map();
      state.allocFor = state.selId;
      state.search = "";
    } else {
      for (const id of [...state.alloc.keys()]) if (!state.cands.some((c) => c.id === id)) state.alloc.delete(id); // paid or changed by someone else
    }
    if (p && p.state === "open") {
      const want = p.id;
      try {
        const s = await call("GET", `/api/bank-payments/${p.id}/suggestions`);
        if (state.selId === want) { state.sug = s; state.sugFor = want; }
      } catch (e) {
        state.sug = { suggestions: [], combinations: [], error: e.message };
        state.sugFor = want;
      }
    } else {
      state.sug = null;
      state.sugFor = null;
    }
  }

  // ---------- focus helper: a re-render keeps the keyboard where it was ----------
  function keepFocus(fn) {
    const a = document.activeElement;
    const key = a && a.dataset ? a.dataset.focus : null;
    const caret = key && "selectionStart" in a ? [a.selectionStart, a.selectionEnd] : null;
    fn();
    if (key) {
      const n = document.querySelector(`[data-focus="${CSS.escape(key)}"]`);
      if (n) { n.focus(); if (caret && n.setSelectionRange) try { n.setSelectionRange(caret[0], caret[1]); } catch (e) { /* not a text box */ } }
    }
  }

  // ---------- render ----------
  function render() {
    keepFocus(() => {
      renderBanner();
      renderTabs();
      renderList();
      if (matchOpen()) renderDetail();
    });
  }

  // ---------- the panel ----------
  function buildPanel(panel) {
    const form = el(
      "form",
      { id: "opForm", class: "op-form", novalidate: true, autocomplete: "off" },
      el("label", { class: "op-field", for: "opDate" }, el("span", { class: "hs-label", text: "Date received" }), el("input", { id: "opDate", class: "hs-input", type: "date", required: true })),
      el("label", { class: "op-field", for: "opAmount" }, el("span", { class: "hs-label", text: "Amount" }), el("input", { id: "opAmount", class: "hs-input", type: "text", inputmode: "decimal", placeholder: "0.00", "aria-describedby": "opMsg" })),
      el("label", { class: "op-field op-grow", for: "opRef" }, el("span", { class: "hs-label", text: "Bank reference (optional)" }), el("input", { id: "opRef", class: "hs-input", type: "text", maxlength: "200", placeholder: "As it shows on the bank line" })),
      el(
        "details",
        { class: "op-note" },
        el("summary", { text: "Add a note" }),
        el("label", { class: "op-field op-grow", for: "opNote" }, el("span", { class: "hs-label", text: "Note (optional)" }), el("input", { id: "opNote", class: "hs-input", type: "text", maxlength: "500" }))
      )
    );
    form.addEventListener("submit", (e) => e.preventDefault());
    const receive = el(
      "section",
      { class: "op-card", "aria-label": "Payment received" },
      el("h2", { class: "op-h2", text: "Payment received" }),
      el("div", { id: "opBanner", class: "op-banner", hidden: true }),
      form,
      el("p", { id: "opMsg", class: "op-msg", role: "alert" }),
      el("div", { id: "opSug", class: "op-sug", "aria-live": "polite" }),
      el(
        "div",
        { class: "op-btns op-actions" },
        el("button", { id: "opSplit", type: "button", class: "hs-btn hs-btn-sm", text: "Split over several invoices", on: { click: () => saveOpen(true) } }),
        el("button", { id: "opLater", type: "button", class: "hs-btn hs-btn-sm", text: "Save, match later", on: { click: () => saveOpen(false) } })
      ),
      el("p", { id: "opStatus", class: "op-status", role: "status", "aria-live": "polite" }),
      el("p", { class: "op-small", text: "Typed in by hand as it shows on the bank statement. Crosscuts is not connected to the bank." })
    );
    const typed = el(
      "section",
      { class: "op-card", "aria-label": "Payments typed in" },
      el("h2", { class: "op-h2", text: "Payments typed in" }),
      el("div", { id: "opTabs", class: "op-tabs", role: "group", "aria-label": "Show payments" }),
      el("div", { id: "opList", class: "op-list" }),
      el("div", { id: "opMore" })
    );
    panel.replaceChildren(receive, typed);

    const dlg = $("matchDlg");
    dlg.replaceChildren(
      el(
        "div",
        { class: "cc-dialog-form" },
        el("div", { class: "op-dlghead" }, el("h2", { id: "matchTitle", class: "cc-dialog-title", text: "Match a payment" }), el("button", { type: "button", class: "hs-btn hs-btn-quiet", text: "Close", on: { click: () => closeMatcher() } })),
        el("p", { id: "opDlgStatus", class: "op-status", role: "status", "aria-live": "polite" }),
        el("div", { id: "opDetail", class: "op-detail" })
      )
    );
    dlg.addEventListener("close", () => { state.selId = null; state.sug = null; state.sugFor = null; state.alloc = new Map(); state.allocFor = null; });
  }

  function closeMatcher() {
    if (matchOpen()) $("matchDlg").close();
    state.selId = null;
  }

  // ---------- the banner for ?match= ----------
  function renderBanner() {
    const box = $("opBanner");
    if (!box) return;
    if (!state.pinId) { box.hidden = true; return; }
    box.hidden = false;
    const c = state.cands.find((x) => x.id === state.pinId);
    box.className = "op-banner hs-callout" + (c ? "" : " hs-callout-orange");
    let body;
    if (c) {
      body = [
        el("b", { text: c.number }),
        document.createTextNode(` · ${c.jobName}${c.clientName ? " · " + c.clientName : ""}. It owes ${money(c.balanceCents)}${c.paidCents ? " (" + money(c.paidCents) + " paid already)" : ""}${c.dueDate ? ", due " + day(c.dueDate) : ""}. Type the payment's details below: this invoice is first in the suggestions.`),
      ];
    } else if (state.pinInfo && !state.pinInfo.missing) {
      const i = state.pinInfo;
      const why = i.status === "paid" ? "is already paid" : i.status === "issued" ? "has nothing owing" : "has not been issued yet, so no payment can be matched to it";
      body = [el("b", { text: i.number || "Invoice " + i.id }), document.createTextNode(" " + why + ".")];
    } else if (state.pinInfo) {
      body = [document.createTextNode("That invoice could not be found.")];
    } else {
      body = [document.createTextNode("Looking up the invoice...")];
    }
    box.replaceChildren(el("h3", { text: "Match payment" }), el("div", {}, ...body));
  }

  // ---------- the suggestions for the payment being typed ----------
  const norm = (s) => ({
    id: s.invoiceId, number: s.number, origin: s.origin, jobId: s.jobId, jobName: s.jobName, clientName: s.clientName || "",
    totalCents: s.totalCents, paidCents: s.paidCents || 0, balanceCents: s.balanceCents, dueDate: s.dueDate || "", reasons: s.reasons || [],
  });
  let sugTimer = null;
  let sugSeq = 0;
  function scheduleSuggest() {
    clearTimeout(sugTimer);
    const m = parseMoney($("opAmount").value);
    if (m.error) { sugSeq++; state.live = { amount: null, error: $("opAmount").value.trim() ? m.error : null }; renderSug(); return; }
    sugTimer = setTimeout(() => runSuggest(m.cents), 200);
  }
  async function runSuggest(amount) {
    const mine = ++sugSeq;
    const reference = $("opRef").value.trim();
    try {
      const data = await call("POST", "/api/bank-payments/suggest", { amountCents: amount, reference });
      if (mine !== sugSeq) return; // a later keystroke has its own answer
      state.live = { amount, data };
    } catch (e) {
      if (mine !== sugSeq) return;
      state.live = { amount, error: e.message };
    }
    renderSug();
  }

  function dueText(c) {
    if (!c.dueDate) return null;
    const late = state.today && c.dueDate < state.today ? daysBetween(c.dueDate, state.today) : 0;
    return { text: (late ? "due " : "due ") + day(c.dueDate), late: late ? plural(late, "day", "days") + " over" : "" };
  }

  function sugRow(c, amount, exact) {
    const due = dueText(c);
    const reasons = c.pinned ? ["From the Invoices page"].concat(c.reasons) : c.reasons;
    const info = el(
      "div",
      { class: "op-sinfo" },
      el("div", { class: "op-name", text: `${c.number} · ${c.jobName}` }),
      el(
        "div",
        { class: "op-small" },
        document.createTextNode([c.clientName, c.paidCents ? money(c.paidCents) + " paid already" : "", due ? due.text : "", c.origin === "myob" ? "MYOB invoice" : ""].filter(Boolean).join(" · ")),
        due && due.late ? el("span", { class: "op-late", text: (c.clientName || c.paidCents || due.text ? ", " : "") + due.late }) : null
      ),
      reasons.length ? el("div", { class: "op-why", text: (exact && !reasons.length ? "" : reasons.join(". ")) }) : null
    );
    const act = el("div", { class: "op-sact" }, el("b", { text: money(c.balanceCents) }));
    if (c.balanceCents >= amount) {
      act.append(el("button", { type: "button", class: "hs-btn hs-btn-sm hs-btn-primary", "data-focus": "sel-" + c.id, text: "Select", "aria-label": "Select " + c.number, on: { click: () => askConfirm([{ c, cents: amount }]) } }));
    } else {
      act.append(el("span", { class: "op-small", text: "Owes less than this payment" }));
    }
    return el("div", { class: "op-srow" + (exact ? " is-exact" : "") + (c.pinned ? " is-pinned" : "") }, info, act);
  }

  function renderSug() {
    const box = $("opSug");
    if (!box) return;
    const live = state.live;
    if (!live || (live.amount == null && !live.error)) {
      box.replaceChildren(el("p", { class: "op-small", text: "Type the amount to see which invoices it could pay." }));
      return;
    }
    if (live.amount == null) { box.replaceChildren(el("p", { class: "op-small", text: live.error })); return; }
    if (live.error) { box.replaceChildren(el("p", { class: "op-msg", text: "Suggestions are not available: " + live.error })); return; }
    const amount = live.amount;
    const d = live.data;
    const all = d.suggestions.map(norm);
    const pinC = state.pinId ? state.cands.find((x) => x.id === state.pinId) : null;
    let pinned = null;
    if (pinC) {
      const s = all.find((x) => x.id === pinC.id);
      pinned = { ...(s || pinC), reasons: s ? s.reasons : [], pinned: true };
    }
    const rest = all.filter((x) => !pinned || x.id !== pinned.id);
    const exactList = rest.filter((x) => x.balanceCents === amount);
    if (pinned && pinned.balanceCents === amount) exactList.unshift(pinned);
    const others = rest.filter((x) => x.balanceCents !== amount);
    if (pinned && pinned.balanceCents !== amount) others.unshift(pinned);
    const parts = [];
    if (exactList.length) {
      parts.push(el("h3", { class: "op-h3", text: `${plural(exactList.length, "invoice matches", "invoices match")} ${money(amount)}` }));
      for (const c of exactList) parts.push(sugRow(c, amount, true));
    } else {
      parts.push(el("p", { class: "op-none", text: `No invoice owes exactly ${money(amount)}.` }));
    }
    if (others.length) {
      parts.push(el("h3", { class: "op-h3", text: exactList.length ? "Other possible invoices" : "Possible invoices" }));
      for (const c of others.slice(0, 6)) parts.push(sugRow(c, amount, false));
    }
    if (d.combinations.length) {
      parts.push(el("h3", { class: "op-h3", text: "Several invoices at once" }));
      for (const cb of d.combinations) {
        const rows = cb.invoiceIds.map((id) => all.find((x) => x.id === id) || state.cands.find((x) => x.id === id)).filter(Boolean);
        parts.push(
          el(
            "div",
            { class: "op-combo" },
            el("span", {}, el("b", { text: cb.numbers.join(" + ") + " · " + money(cb.totalCents) }), el("br"), document.createTextNode(cb.reason)),
            el("button", { type: "button", class: "hs-btn hs-btn-sm hs-btn-primary", text: "Use these", disabled: rows.length !== cb.invoiceIds.length, on: { click: () => askConfirm(rows.map((c) => ({ c, cents: c.balanceCents }))) } })
          )
        );
      }
    }
    const partial = (d.partial || []).map(norm).filter((x) => !all.some((y) => y.id === x.id));
    if (partial.length) {
      parts.push(el("h3", { class: "op-h3", text: "Could be a part payment" }));
      for (const c of partial) parts.push(sugRow(c, amount, false));
    }
    keepFocus(() => box.replaceChildren(...parts));
  }

  // ---------- the confirmation ----------
  // rows: [{ c: invoice (id, number, jobName, clientName, balanceCents, totalCents), cents }]
  function askConfirm(rows) {
    const typed = readForm(false);
    if (!typed) return;
    const dlg = $("dlg");
    const err = el("p", { class: "cc-dialog-error", role: "alert" });
    const form = el("form", { class: "cc-dialog-form", novalidate: true });
    form.append(el("h2", { id: "dlgTitle", class: "cc-dialog-title", text: "Confirm this match" }));
    form.append(
      el(
        "div",
        { class: "op-conf" },
        el("div", { class: "hs-label", text: "Payment received " + day(typed.paidDate) }),
        el("div", { class: "op-big", text: money(typed.amountCents) }),
        el("div", { text: typed.reference || "No reference" })
      )
    );
    let n = 0;
    for (const { c, cents } of rows) {
      n++;
      const left = c.balanceCents - cents;
      form.append(
        el(
          "div",
          { class: "op-conf" },
          el("div", { class: "hs-label", text: rows.length > 1 ? "Invoice " + n : "Invoice" }),
          el("div", {}, el("b", { text: c.number }), document.createTextNode(` · ${money(cents)} applied`)),
          el("div", { text: `Job: ${c.jobName}${c.clientName ? " · Client: " + c.clientName : ""}` }),
          el("div", { class: left === 0 ? "op-ok" : "op-part", text: left === 0 ? "Paid in full" : `Part paid. ${money(left)} still owing` })
        )
      );
    }
    const cancel = el("button", { type: "button", class: "hs-btn hs-btn-quiet", text: "Cancel" });
    cancel.addEventListener("click", () => dlg.close());
    const go = el("button", { type: "submit", class: "hs-btn hs-btn-primary", id: "confirmMatch", text: "Confirm match" });
    form.append(err, el("div", { class: "cc-dialog-actions" }, cancel, go));
    let dup = false;
    form.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      err.textContent = "";
      go.disabled = true;
      try {
        // One request: the payment and its match, all or nothing.
        await call("POST", "/api/bank-payments", { ...typed, allocations: rows.map(({ c, cents }) => ({ invoiceId: c.id, cents })), ...(dup ? { confirmDuplicate: true } : {}) });
      } catch (e) {
        if (e.body && e.body.needsConfirm === "duplicate" && !dup) {
          dup = true;
          err.textContent = e.message;
          go.textContent = "Match anyway";
          go.disabled = false;
          return;
        }
        err.textContent = e.message;
        if (e.status === 409) { cancel.textContent = "Close"; loadAll(); changed(); } else go.disabled = false;
        return;
      }
      dlg.close();
      resetForm();
      const names = rows.map(({ c }) => c.number).join(", ");
      const part = rows.filter(({ c, cents }) => cents < c.balanceCents).map(({ c, cents }) => `${c.number} still owes ${money(c.balanceCents - cents)}`);
      await loadAll();
      changed();
      setStatus(`Matched ${money(typed.amountCents)} to ${names}.${part.length ? " " + part.join(". ") + "." : " Paid in full."}`);
      $("opAmount").focus();
    });
    dlg.replaceChildren(form);
    dlg.showModal();
    go.focus();
  }

  // ---------- the entry form ----------
  // The typed payment, or null with the problem shown.
  function readForm() {
    $("opMsg").textContent = "";
    const m = parseMoney($("opAmount").value);
    if (m.error) { $("opMsg").textContent = "Amount: " + m.error; $("opAmount").focus(); return null; }
    const date = $("opDate").value;
    if (!date) { $("opMsg").textContent = "Date received: pick the day the money arrived."; $("opDate").focus(); return null; }
    return { paidDate: date, amountCents: m.cents, reference: $("opRef").value.trim(), note: $("opNote").value.trim() };
  }
  function resetForm() {
    $("opAmount").value = "";
    $("opRef").value = "";
    $("opNote").value = "";
    $("opMsg").textContent = "";
    sugSeq++;
    clearTimeout(sugTimer);
    state.live = null;
    renderSug();
  }

  // Both buttons save the payment open. "Split" then opens it in the full matcher.
  async function saveOpen(thenMatch) {
    const typed = readForm();
    if (!typed) return;
    const btns = [$("opSplit"), $("opLater")];
    btns.forEach((b) => (b.disabled = true));
    try {
      let made;
      try {
        made = await call("POST", "/api/bank-payments", typed);
      } catch (e) {
        if (!e.body || e.body.needsConfirm !== "duplicate") throw e;
        if (!(await confirmDialog("Same payment again?", e.message, "Add it anyway"))) { $("opMsg").textContent = "Not added."; return; }
        made = await call("POST", "/api/bank-payments", { ...typed, confirmDuplicate: true });
      }
      resetForm();
      state.tab = "open";
      state.shown = Math.max(state.shown, LIST_STEP);
      await loadAll();
      changed();
      if (thenMatch) await openMatcher(made.id);
      else setStatus(`Saved ${money(typed.amountCents)}. It is in To match, ready to match later.`);
    } catch (e) {
      $("opMsg").textContent = e.message;
    } finally {
      btns.forEach((b) => (b.disabled = false));
    }
  }

  // A small yes/no in the shared dialog.
  function confirmDialog(title, message, yes) {
    return new Promise((resolve) => {
      const dlg = $("dlg");
      const cancel = el("button", { type: "button", class: "hs-btn hs-btn-quiet", text: "Cancel" });
      const go = el("button", { type: "button", class: "hs-btn hs-btn-primary", text: yes });
      let answer = false;
      cancel.addEventListener("click", () => dlg.close());
      go.addEventListener("click", () => { answer = true; dlg.close(); });
      dlg.addEventListener("close", () => resolve(answer), { once: true });
      dlg.replaceChildren(el("div", { class: "cc-dialog-form" }, el("h2", { id: "dlgTitle", class: "cc-dialog-title", text: title }), el("p", { class: "cc-dialog-note", text: message }), el("div", { class: "cc-dialog-actions" }, cancel, go)));
      dlg.showModal();
      cancel.focus();
    });
  }

  // ---------- the payments list ----------
  function renderTabs() {
    const box = $("opTabs");
    if (!box) return;
    box.replaceChildren(
      ...TABS.map(([key, label, ck]) =>
        el(
          "button",
          { type: "button", class: "hs-btn hs-btn-sm", "aria-pressed": String(state.tab === key), on: { click: () => switchTab(key) } },
          label,
          el("span", { class: "op-count", text: String(state.counts[ck] || 0) })
        )
      )
    );
  }

  async function switchTab(key) {
    state.tab = key;
    state.shown = LIST_STEP;
    setStatus("");
    render();
  }

  async function openMatcher(id) {
    state.selId = id;
    state.sug = null;
    state.alloc = new Map();
    state.allocFor = null;
    state.search = "";
    setStatus("");
    $("matchDlg").showModal();
    render();
    await syncSelection();
    render();
  }

  function renderList() {
    const box = $("opList");
    if (!box) return;
    const more = $("opMore");
    more.replaceChildren();
    if (state.loadError) { box.replaceChildren(el("p", { class: "op-empty", text: state.loadError })); return; }
    const list = state.payments.filter(inTab);
    if (!list.length) {
      const words = {
        open: state.payments.length ? "Nothing is waiting to be matched." : "No payments yet. Type the first one in above, as it shows on the bank statement.",
        matched: "No matched payments yet.",
        not_client: "No payments have been set aside. Use Not a client payment for money that is not from a client, such as a refund.",
      };
      box.replaceChildren(el("p", { class: "op-empty", text: words[state.tab] }));
      return;
    }
    box.replaceChildren(
      ...list.slice(0, state.shown).map((p) =>
        el(
          "button",
          { type: "button", class: "op-pay" + (p.state === "matched" ? " is-matched" : p.state === "not_client" ? " is-other" : ""), "data-focus": "pay-" + p.id, on: { click: () => openMatcher(p.id) } },
          el("span", { class: "op-small", text: day(p.paidDate) }),
          el("span", { class: "op-ref", text: p.reference || "No reference" }),
          el("b", { text: money(p.amountCents) }),
          el("span", { class: "op-sub " + (p.state === "matched" ? "op-ok" : p.state === "open" ? "op-part" : ""), text: p.state === "matched" ? "Matched to " + sortedNumbers(p.allocations) : p.state === "open" ? "Not matched yet" : "Not a client payment" }),
          p.note ? el("span", { class: "op-sub", text: p.note }) : null
        )
      )
    );
    if (list.length > state.shown) {
      more.append(el("button", { type: "button", class: "hs-btn hs-btn-sm op-morebtn", text: `Show more (${list.length - state.shown} more)`, on: { click: () => { state.shown += 10; render(); } } }));
    }
  }

  // ---------- the matcher (in a wide dialog) ----------
  function paymentHead(p, buttons) {
    return el(
      "div",
      { class: "op-dhead" },
      el(
        "div",
        {},
        el("div", { class: "hs-label", text: "Payment received " + day(p.paidDate) }),
        el("div", { class: "op-big", text: money(p.amountCents) }),
        el("div", { text: p.reference || "No reference" }),
        p.note ? el("div", { class: "op-small", text: "Note: " + p.note }) : null
      ),
      el("div", { class: "op-btns" }, ...buttons)
    );
  }
  const sortedNumbers = (list) => list.map((a) => a.number).sort((x, y) => x.localeCompare(y, undefined, { numeric: true })).join(", ");
  const btn = (label, fn, cls, focus) => el("button", { type: "button", class: "hs-btn hs-btn-sm" + (cls ? " " + cls : ""), "data-focus": focus, on: { click: fn } }, label);

  function renderDetail() {
    const d = $("opDetail");
    const p = sel();
    if (state.loadError) { d.replaceChildren(el("p", { class: "op-empty", text: state.loadError })); return; }
    if (!p) { d.replaceChildren(el("p", { class: "op-empty", text: "Loading..." })); return; }
    if (p.state === "matched") return renderMatched(d, p);
    if (p.state === "not_client") return renderNotClient(d, p);
    renderMatch(d, p);
  }

  function renderMatched(d, p) {
    d.replaceChildren(
      paymentHead(p, [btn("Undo", () => askUndo(p), null, "undo")]),
      el("p", { id: "hdrErr", class: "op-msg", role: "alert" }),
      el("h3", { class: "op-h3", text: "This payment paid" }),
      ...p.allocations.map((a) =>
        el(
          "div",
          { class: "op-alloc" },
          el("a", { href: "/invoices.html?invoice=" + a.invoiceId, text: a.number }),
          document.createTextNode(` · ${a.jobName || "No job"}${a.clientName ? " · " + a.clientName : ""} · `),
          el("b", { text: money(a.cents) })
        )
      ),
      el("p", { class: "op-small", text: "To change the date, amount or reference of a matched payment, undo it first." })
    );
  }

  function renderNotClient(d, p) {
    d.replaceChildren(
      paymentHead(p, [btn("Put back", () => setNotClient(p, false), "hs-btn-primary", "putback"), btn("Edit", () => askEdit(p), null, "edit"), btn("Remove", () => askRemove(p), "hs-btn-stop", "remove")]),
      el("p", { id: "hdrErr", class: "op-msg", role: "alert" }),
      el("p", { text: "This is set aside as not a client payment. Put it back if that was a mistake, and it returns to To match." })
    );
  }

  function rowItems(p) {
    const byId = new Map(state.cands.map((c) => [c.id, c]));
    const sugs = state.sug && state.sugFor === p.id ? state.sug.suggestions : [];
    const out = [];
    const seen = new Set();
    const add = (c, extra) => {
      if (!c || seen.has(c.id)) return;
      seen.add(c.id);
      out.push({ ...c, ...extra });
    };
    const fromSug = (s) => {
      const c = byId.get(s.invoiceId);
      return c ? { ...c, reasons: s.reasons || [] } : {
        id: s.invoiceId, number: s.number, origin: s.origin, jobId: s.jobId, jobName: s.jobName, clientName: s.clientName || "", what: "",
        totalCents: s.totalCents, paidCents: s.paidCents, balanceCents: s.balanceCents, dueDate: s.dueDate || "", overdue: !!s.dueDate && !!state.today && s.dueDate < state.today, reasons: s.reasons || [],
      };
    };
    const sugById = new Map(sugs.map((s) => [s.invoiceId, s]));
    const pinned = state.pinId ? byId.get(state.pinId) : null;
    if (pinned) add(sugById.has(pinned.id) ? fromSug(sugById.get(pinned.id)) : pinned, { pinned: true });
    for (const s of sugs) if (!seen.has(s.invoiceId)) add(fromSug(s));
    const n1 = out.length;
    // Ticked invoices stay on the list whatever the search says.
    for (const id of state.alloc.keys()) add(byId.get(id));
    return { top: out, suggestedCount: n1, rest: otherInvoices(seen) };
  }

  function otherInvoices(seen) {
    const q = state.search.trim().toLowerCase();
    const all = state.cands.filter((c) => !seen.has(c.id));
    const hit = q ? all.filter((c) => [c.number, c.jobName, c.clientName, c.what].join(" ").toLowerCase().includes(q)) : all;
    hit.sort((a, b) => Number(b.overdue) - Number(a.overdue) || (a.dueDate || "9999").localeCompare(b.dueDate || "9999") || a.number.localeCompare(b.number));
    return { shown: q ? hit.slice(0, 40) : hit.slice(0, 10), total: hit.length, all: all.length };
  }

  function parsedAlloc(c) {
    const a = state.alloc.get(c.id);
    if (!a) return null;
    const r = parseMoney(a.text);
    if (r.error) return { error: r.error };
    if (r.cents > c.balanceCents) return { error: `Only owes ${money(c.balanceCents)}.` };
    return { cents: r.cents };
  }

  function renderMatch(d, p) {
    const sugs = state.sug && state.sugFor === p.id ? state.sug : null;
    const items = rowItems(p);
    const header = paymentHead(p, [
      btn("Not a client payment", () => setNotClient(p, true), null, "notclient"),
      btn("Edit", () => askEdit(p), null, "edit"),
      btn("Remove", () => askRemove(p), "hs-btn-stop", "remove"),
    ]);
    const parts = [header, el("p", { id: "hdrErr", class: "op-msg", role: "alert" })];

    if (!state.cands.length) {
      parts.push(el("p", { class: "op-empty", text: "No issued invoices are waiting for payment, so there is nothing to match this to yet. Issue an invoice on the Invoices page first, or use Not a client payment." }));
    }

    // Combinations: one click.
    if (sugs && sugs.error) parts.push(el("p", { class: "op-msg", text: "Suggestions are not available: " + sugs.error }));
    if (sugs && sugs.combinations.length) {
      parts.push(el("h3", { class: "op-h3", text: "Several invoices at once" }));
      for (const cb of sugs.combinations) {
        parts.push(
          el(
            "div",
            { class: "op-combo" },
            el("span", {}, el("b", { text: cb.numbers.join(" + ") + " · " + money(cb.totalCents) }), el("br"), document.createTextNode(cb.reason)),
            btn("Use these", () => useCombo(p, cb), "hs-btn-primary", "combo-" + cb.invoiceIds.join("-"))
          )
        );
      }
    }

    parts.push(el("h3", { class: "op-h3", text: items.suggestedCount ? "Suggested invoices" : "Invoices to match" }));
    if (sugs && !items.suggestedCount && !items.top.length && state.cands.length) {
      parts.push(el("p", { class: "op-small", text: "Nothing in the reference looks like an invoice. Search below to match it by hand." }));
    }
    const rows = el("div", { class: "op-rows", id: "topRows" });
    for (const c of items.top) rows.append(rowFor(c, p));
    if (items.top.length) parts.push(rows);

    if (state.cands.length) {
      parts.push(
        el("h3", { class: "op-h3", text: "Every other invoice still owing" }),
        el(
          "label",
          { class: "op-search", for: "opSearch" },
          el("span", { class: "hs-label", text: "Search by invoice number, job or client" }),
          el("input", { id: "opSearch", class: "hs-input", type: "search", value: state.search, "data-focus": "search", autocomplete: "off", on: { input: (e) => { state.search = e.target.value; refreshOthers(p); } } })
        ),
        el("div", { id: "otherRows" })
      );
    }

    parts.push(el("div", { class: "op-sum", id: "sumBar" }), el("p", { id: "whyNot", class: "op-why-not" }), el("ul", { id: "outcome", class: "op-result" }), el("p", { id: "recErr", class: "op-msg", role: "alert" }));
    d.replaceChildren(...parts);
    if (state.cands.length) refreshOthers(p);
    updateSummary(p);
  }

  // The "every other invoice" list is redrawn alone while typing, so the search box keeps focus.
  function refreshOthers(p) {
    const box = $("otherRows");
    if (!box) return;
    const seen = new Set();
    const { top } = rowItems(p);
    for (const c of top) seen.add(c.id);
    const o = otherInvoices(seen);
    const wrap = el("div", { class: "op-rows" });
    for (const c of o.shown) wrap.append(rowFor(c, p));
    const kids = [];
    if (o.shown.length) kids.push(wrap);
    if (!o.shown.length) kids.push(el("p", { class: "op-small", text: state.search.trim() ? "No invoice owing matches that." : "No other invoices are owing." }));
    else if (o.total > o.shown.length) kids.push(el("p", { class: "op-more", text: `Showing ${o.shown.length} of ${o.total}. Type in the search box to narrow it.` }));
    box.replaceChildren(...kids);
  }

  function rowFor(c, p) {
    const on = state.alloc.has(c.id);
    const cb = el("input", { type: "checkbox", id: "tick" + c.id, "data-focus": "tick-" + c.id, "aria-label": "Apply money to " + c.number });
    cb.checked = on;
    cb.addEventListener("change", () => tick(c, p, cb.checked));
    const info = el(
      "div",
      {},
      el("label", { for: "tick" + c.id, class: "op-name", text: `${c.number} · ${c.jobName}` }),
      el("div", { class: "op-small", text: [c.clientName, c.what, c.dueDate ? (c.overdue ? "overdue, was due " : "due ") + day(c.dueDate) : "", c.paidCents ? money(c.paidCents) + " paid already" : "", c.origin === "myob" ? "MYOB invoice" : ""].filter(Boolean).join(" · ") }),
      c.pinned ? el("div", { class: "op-why", text: "From the Invoices page" }) : null,
      c.reasons && c.reasons.length ? el("div", { class: "op-why", text: c.reasons.join(". ") }) : null
    );
    const applyWrap = el("div", { class: "op-apply-wrap" });
    if (on) {
      const inp = el("input", {
        id: "amt" + c.id,
        class: "hs-input op-apply",
        type: "text",
        inputmode: "decimal",
        value: state.alloc.get(c.id).text,
        "data-focus": "amt-" + c.id,
        "aria-label": "Amount to apply to " + c.number,
        "aria-describedby": "err" + c.id,
      });
      inp.addEventListener("input", () => {
        state.alloc.get(c.id).text = inp.value;
        updateRow(c);
        updateSummary(p);
      });
      applyWrap.append(inp);
    }
    const row = el("div", { class: "op-row" + (on ? " is-on" : "") + (c.pinned ? " is-pinned" : ""), "data-row": c.id }, el("div", {}, cb), info, el("div", { class: "op-owe" }, el("div", { class: "hs-label", text: "Owing" }), el("span", { class: c.overdue ? "op-late" : "", text: money(c.balanceCents) })), applyWrap);
    if (on) row.append(el("p", { id: "err" + c.id, class: "op-rowerr", role: "alert" }));
    return row;
  }

  function updateRow(c) {
    const e = $("err" + c.id);
    if (!e) return;
    const r = parsedAlloc(c);
    e.textContent = r && r.error ? r.error : "";
  }

  // What is left of the payment once every other ticked invoice has its amount.
  function leftExcluding(p, id) {
    let used = 0;
    for (const c of state.cands) {
      if (c.id === id || !state.alloc.has(c.id)) continue;
      const r = parsedAlloc(c);
      if (r && r.cents) used += r.cents;
    }
    return p.amountCents - used;
  }

  function tick(c, p, on) {
    if (on) {
      const def = Math.max(0, Math.min(c.balanceCents, leftExcluding(p, c.id)));
      state.alloc.set(c.id, { text: def ? plain(def) : "" });
    } else {
      state.alloc.delete(c.id);
    }
    setStatus("");
    render();
  }

  function useCombo(p, cb) {
    const byId = new Map(state.cands.map((c) => [c.id, c]));
    state.alloc = new Map();
    for (const id of cb.invoiceIds) {
      const c = byId.get(id);
      if (!c) continue;
      const left = leftExcluding(p, id);
      const def = Math.max(0, Math.min(c.balanceCents, left));
      state.alloc.set(id, { text: def ? plain(def) : "" });
    }
    setStatus("");
    render();
  }

  function updateSummary(p) {
    const bar = $("sumBar");
    if (!bar) return;
    let used = 0;
    let anyBad = false;
    const ticked = state.cands.filter((c) => state.alloc.has(c.id)).sort((x, y) => x.number.localeCompare(y.number, undefined, { numeric: true }));
    const outcome = [];
    for (const c of ticked) {
      const r = parsedAlloc(c);
      if (!r || r.error) { anyBad = true; continue; }
      used += r.cents;
      outcome.push(
        r.cents === c.balanceCents
          ? el("li", { class: "is-paid", text: `${c.number} will be paid in full.` })
          : el("li", { class: "is-part", text: `${c.number} will be part paid. ${money(c.balanceCents - r.cents)} will still be owing.` })
      );
    }
    const left = p.amountCents - used;
    const ok = ticked.length > 0 && !anyBad && left === 0;
    const reconcile = el("button", { type: "button", class: "hs-btn hs-btn-primary", id: "reconcileBtn", "data-focus": "reconcile", on: { click: () => reconcile_(p) } }, "Reconcile");
    reconcile.disabled = !ok;
    bar.replaceChildren(
      el("div", {}, el("span", { class: "hs-label", text: "Payment" }), el("b", { text: money(p.amountCents) })),
      el("div", {}, el("span", { class: "hs-label", text: "Applied" }), el("b", { text: money(used) })),
      el("div", { class: "op-left-over" + (left !== 0 ? " is-off" : "") }, el("span", { class: "hs-label", text: "Left over" }), el("b", { text: money(left) })),
      el("span", { class: "op-sp" }),
      reconcile
    );
    let why = "";
    if (!ticked.length) why = "Tick the invoices this payment paid. Reconcile switches on when nothing is left over.";
    else if (anyBad) why = "Fix the amount marked above before you reconcile.";
    else if (left > 0) why = `${money(left)} of the payment is not applied yet. Tick another invoice or raise an amount, until Left over is $0.00.`;
    else if (left < 0) why = `${money(-left)} more is applied than the payment. Lower an amount or untick an invoice, until Left over is $0.00.`;
    $("whyNot").textContent = ok ? "" : why;
    $("outcome").replaceChildren(...outcome);
    for (const c of ticked) updateRow(c);
  }

  async function reconcile_(p) {
    const allocations = [];
    for (const c of state.cands) {
      if (!state.alloc.has(c.id)) continue;
      const r = parsedAlloc(c);
      if (!r || r.error) return;
      allocations.push({ invoiceId: c.id, cents: r.cents });
    }
    const b = $("reconcileBtn");
    b.disabled = true;
    $("recErr").textContent = "";
    const names = new Map(state.cands.map((c) => [c.id, c]));
    try {
      const res = await call("POST", `/api/bank-payments/${p.id}/reconcile`, { allocations });
      const part = [];
      for (const a of allocations) {
        const c = names.get(a.invoiceId);
        if (c && a.cents < c.balanceCents) part.push(`${c.number} still owes ${money(c.balanceCents - a.cents)}`);
      }
      const numbers = sortedNumbers(res && res.allocations ? res.allocations : allocations.map((a) => ({ number: names.get(a.invoiceId).number })));
      closeMatcher();
      await loadAll();
      changed();
      setStatus(`Reconciled ${money(p.amountCents)} to ${numbers}.${part.length ? " " + part.join(". ") + "." : ""}`);
    } catch (e) {
      await failed(e, "recErr");
    }
  }

  // A server refusal is shown as the server's own sentence beside what caused it. After a 409 the page reloads,
  // so what is shown is what is now true (someone else may have changed it).
  async function failed(e, targetId) {
    const msg = /[.!?]$/.test(e.message) ? e.message : e.message + ".";
    if (e.status === 409) {
      const keep = state.allocFor;
      await loadAll();
      changed();
      if (keep !== state.selId) state.alloc = new Map();
      render();
      const t = $(targetId) || $("hdrErr");
      if (t) t.textContent = msg + " The page has been refreshed with what is there now.";
      else setStatus(msg + " The page has been refreshed.");
    } else {
      const t = $(targetId);
      if (t) t.textContent = msg;
      else setStatus(msg);
      const rb = $("reconcileBtn");
      if (rb && targetId === "recErr" && sel()) updateSummary(sel());
    }
  }

  async function setNotClient(p, flag) {
    try {
      await call("POST", `/api/bank-payments/${p.id}/not-client`, { notClient: flag });
      if (flag) closeMatcher();
      else { state.tab = "open"; state.selId = p.id; }
      await loadAll();
      setStatus(flag ? "Set aside as not a client payment. It is under Not client payments." : "Put back. It is in To match again.");
    } catch (e) {
      await failed(e, "hdrErr");
    }
  }

  // ---------- dialogs ----------
  // run() does the work; a refusal stays in the dialog as the server's sentence.
  function ask({ title, nodes, fields, confirm, danger, run }) {
    const dlg = $("dlg");
    const err = el("p", { class: "cc-dialog-error", role: "alert" });
    const inputs = {};
    const form = el("form", { class: "cc-dialog-form", novalidate: true });
    form.append(el("h2", { id: "dlgTitle", class: "cc-dialog-title", text: title }));
    for (const n of nodes || []) form.append(n);
    for (const f of fields || []) {
      const inp = el("input", { id: "dlg-" + f.name, class: "hs-input", type: f.type || "text", value: f.value || "", maxlength: f.max, inputmode: f.mode });
      if (f.maxDate) inp.max = f.maxDate;
      inputs[f.name] = inp;
      form.append(el("label", { class: "cc-field", for: "dlg-" + f.name }, el("span", { class: "cc-field-label", text: f.label }), inp));
    }
    const cancel = el("button", { type: "button", class: "hs-btn hs-btn-quiet", text: "Cancel" });
    cancel.addEventListener("click", () => dlg.close());
    const go = el("button", { type: "submit", class: "hs-btn " + (danger ? "hs-btn-stop" : "hs-btn-primary"), text: confirm });
    form.append(err, el("div", { class: "cc-dialog-actions" }, cancel, go));
    form.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      err.textContent = "";
      go.disabled = true;
      try {
        await run(inputs);
        dlg.close();
      } catch (e) {
        err.textContent = e.message;
        if (e.status === 409) { cancel.textContent = "Close"; loadAll(); changed(); } else go.disabled = false;
      }
    });
    dlg.replaceChildren(form);
    dlg.showModal();
    const first = Object.values(inputs)[0];
    (first || cancel).focus();
  }

  function askEdit(p) {
    ask({
      title: "Edit payment",
      confirm: "Save",
      fields: [
        { name: "date", label: "Date received", type: "date", value: p.paidDate, maxDate: state.today || sydneyToday() },
        { name: "amount", label: "Amount", value: plain(p.amountCents), mode: "decimal" },
        { name: "ref", label: "Bank reference", value: p.reference, max: 200 },
        { name: "note", label: "Note (optional)", value: p.note || "", max: 500 },
      ],
      run: async (i) => {
        const m = parseMoney(i.amount.value);
        if (m.error) throw new Error(m.error);
        await call("PATCH", `/api/bank-payments/${p.id}`, { paidDate: i.date.value, amountCents: m.cents, reference: i.ref.value.trim(), note: i.note.value.trim() });
        state.allocFor = null;
        await loadAll();
        setStatus("Payment saved.");
      },
    });
  }

  function askRemove(p) {
    ask({
      title: "Remove this payment?",
      confirm: "Remove",
      danger: true,
      nodes: [el("p", { class: "cc-dialog-note", text: `${money(p.amountCents)} received ${day(p.paidDate)}, ${p.reference || "no reference"}. It will disappear from this page. Use this for a payment typed in by mistake.` })],
      run: async () => {
        await call("DELETE", `/api/bank-payments/${p.id}`);
        closeMatcher();
        await loadAll();
        changed();
        setStatus("Payment removed.");
      },
    });
  }

  function askUndo(p) {
    const list = el("ul", {}, ...p.allocations.map((a) => el("li", { text: `${a.number}: ${money(a.cents)} comes off what was paid` })));
    ask({
      title: "Undo this match?",
      confirm: "Undo match",
      danger: true,
      nodes: [
        el("p", { class: "cc-dialog-note", text: `The ${money(p.amountCents)} payment goes back to To match, and these invoices go back to what they were before it. An invoice that was marked paid goes back to unpaid (or part paid, if other payments are still matched to it).` }),
        list,
      ],
      run: async () => {
        await call("POST", `/api/bank-payments/${p.id}/undo`);
        state.tab = "open";
        state.selId = p.id;
        state.allocFor = null;
        await loadAll();
        changed();
        setStatus("Undone. The payment is back in To match and its invoices are back to what they were.");
      },
    });
  }

  // ---------- start ----------
  async function init(opts) {
    if (!can("invoices.edit")) return;
    buildPanel(opts.panel);
    const today = sydneyToday();
    $("opDate").value = today;
    $("opDate").max = today;
    $("opAmount").addEventListener("input", scheduleSuggest);
    $("opRef").addEventListener("input", scheduleSuggest);
    renderSug();
    await loadAll();
    // From Match payment on the Invoices page: the invoice's balance is the likely amount.
    const pin = state.pinId ? state.cands.find((c) => c.id === state.pinId) : null;
    if (pin) {
      $("opAmount").value = plain(pin.balanceCents);
      scheduleSuggest();
    }
  }
  window.ccOverduePayments = { init };
})();
