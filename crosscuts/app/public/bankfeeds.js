// Accounts > Bank feeds (0.2.49, docs/plans/invoice-lanes-plan.md tab D; server contract in
// docs/plans/invoice-lanes-contracts.md section 6). Payments are typed in by hand, then matched to issued
// invoices. Talks to /api/bank-payments and GET /api/invoices/lanes. Everything is text content, never innerHTML.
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

  // ---------- server calls ----------
  // Like api() in shared.js, but the error keeps the status so a 409 can trigger a reload.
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
  const state = {
    tab: "open", // open | matched | not_client
    payments: [],
    counts: { open: 0, matched: 0, notClient: 0 },
    selId: null,
    cands: [], // every issued invoice still owing, from the lanes
    today: null,
    sug: null, // { suggestions, combinations } for the selected open payment
    sugFor: null,
    alloc: new Map(), // invoiceId -> { text }
    allocFor: null,
    search: "",
    pinId: Number(new URLSearchParams(location.search).get("invoice")) || null,
    pinInfo: null, // the invoice named in ?invoice= when it is not owing
    loadError: null,
  };
  const TABS = [
    ["open", "To match", "open"],
    ["matched", "Matched", "matched"],
    ["not_client", "Not client payments", "notClient"],
  ];
  const sel = () => state.payments.find((p) => p.id === state.selId) || null;
  const inTab = (p) => p.state === state.tab;

  function setStatus(text) { $("status").textContent = text || ""; }
  function setAddMsg(text) { $("addMsg").textContent = text || ""; }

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
    state.today = lanes.today;
    state.cands = candidatesOf(lanes);
    if (state.pinId && !state.cands.some((c) => c.id === state.pinId) && !state.pinInfo) {
      try { state.pinInfo = (await call("GET", "/api/invoices/" + state.pinId)).invoice; } catch (e) { state.pinInfo = { missing: true }; }
      if (seq !== loadSeq) return;
    }
    // Keep the selection if it is still there; otherwise take the first payment in this tab.
    if (!state.payments.some((p) => p.id === state.selId)) state.selId = null;
    const cur = sel();
    if (cur && !inTab(cur)) state.tab = cur.state;
    if (!state.selId) {
      const first = state.payments.find(inTab);
      state.selId = first ? first.id : null;
    }
    await syncSelection();
    $("fDate").max = state.today || sydneyToday();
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
      renderDetail();
    });
  }

  function renderBanner() {
    const box = $("invBanner");
    if (!state.pinId) { box.hidden = true; return; }
    box.hidden = false;
    const c = state.cands.find((x) => x.id === state.pinId);
    box.className = "bf-banner hs-callout" + (c ? "" : " hs-callout-orange");
    let body;
    if (c) {
      body = [
        el("b", { text: c.number }),
        document.createTextNode(` · ${c.jobName}${c.clientName ? " · " + c.clientName : ""}. It owes ${money(c.balanceCents)}${c.paidCents ? " (" + money(c.paidCents) + " paid already)" : ""}${c.dueDate ? ", due " + day(c.dueDate) : ""}. Pick the payment it was paid by: this invoice is at the top of the list.`),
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
    box.replaceChildren(el("h3", { text: "From the Invoices page" }), el("div", {}, ...body));
  }

  function renderTabs() {
    $("tabs").replaceChildren(
      ...TABS.map(([key, label, ck]) =>
        el(
          "button",
          { type: "button", class: "hs-btn", "aria-pressed": String(state.tab === key), on: { click: () => switchTab(key) } },
          label,
          el("span", { class: "bf-count", text: String(state.counts[ck] || 0) })
        )
      )
    );
  }

  async function switchTab(key) {
    state.tab = key;
    const first = state.payments.find(inTab);
    state.selId = first ? first.id : null;
    setStatus("");
    await syncSelection();
    render();
  }

  async function select(id) {
    if (state.selId === id) return;
    state.selId = id;
    setStatus("");
    state.sug = null;
    render();
    await syncSelection();
    render();
  }

  function renderList() {
    const box = $("list");
    if (state.loadError) { box.replaceChildren(el("p", { class: "bf-empty", text: state.loadError })); return; }
    const list = state.payments.filter(inTab);
    if (!list.length) {
      const words = {
        open: state.payments.length ? "Nothing is waiting to be matched." : "No payments yet. Type the first one in above, as it shows on the bank statement.",
        matched: "No matched payments yet.",
        not_client: "No payments have been set aside. Use Not a client payment for money that is not from a client, such as a refund.",
      };
      box.replaceChildren(el("p", { class: "bf-empty", text: words[state.tab] }));
      return;
    }
    box.replaceChildren(
      ...list.map((p) =>
        el(
          "button",
          { type: "button", class: "bf-pay" + (p.state === "matched" ? " is-matched" : p.state === "not_client" ? " is-other" : ""), "aria-pressed": String(p.id === state.selId), on: { click: () => select(p.id) } },
          el("span", { class: "bf-small", text: day(p.paidDate) }),
          el("span", { class: "bf-ref", text: p.reference || "No reference" }),
          el("b", { text: money(p.amountCents) }),
          p.state === "matched" ? el("span", { class: "bf-sub", text: "Matched to " + sortedNumbers(p.allocations) }) : null,
          p.note ? el("span", { class: "bf-sub", text: p.note }) : null
        )
      )
    );
  }

  function paymentHead(p, buttons) {
    return el(
      "div",
      { class: "bf-dhead" },
      el(
        "div",
        {},
        el("div", { class: "hs-label", text: "Payment received " + day(p.paidDate) }),
        el("div", { class: "bf-big", text: money(p.amountCents) }),
        el("div", { text: p.reference || "No reference" }),
        p.note ? el("div", { class: "bf-small", text: "Note: " + p.note }) : null
      ),
      el("div", { class: "bf-btns" }, ...buttons)
    );
  }
  const sortedNumbers = (list) => list.map((a) => a.number).sort((x, y) => x.localeCompare(y, undefined, { numeric: true })).join(", ");
  const btn = (label, fn, cls, focus) => el("button", { type: "button", class: "hs-btn hs-btn-sm" + (cls ? " " + cls : ""), "data-focus": focus, on: { click: fn } }, label);

  function renderDetail() {
    const d = $("detail");
    const p = sel();
    if (state.loadError) { d.replaceChildren(el("p", { class: "bf-empty", text: state.loadError })); return; }
    if (!p) {
      d.replaceChildren(el("p", { class: "bf-empty", text: state.tab === "open" ? "Pick a payment on the left, or type a new one in above." : "Pick a payment on the left." }));
      return;
    }
    if (!can("invoices.edit")) {
      d.replaceChildren(paymentHead(p, []), el("p", { class: "bf-small", text: "You can look at payments here, but only people who edit invoices can match them." }));
      return;
    }
    if (p.state === "matched") return renderMatched(d, p);
    if (p.state === "not_client") return renderNotClient(d, p);
    renderMatch(d, p);
  }

  function renderMatched(d, p) {
    d.replaceChildren(
      paymentHead(p, [btn("Undo", () => askUndo(p), null, "undo")]),
      el("p", { id: "hdrErr", class: "bf-msg", role: "alert" }),
      el("h3", { class: "bf-h3", text: "This payment paid" }),
      ...p.allocations.map((a) =>
        el(
          "div",
          { class: "bf-alloc" },
          el("a", { href: "/accounts.html?invoice=" + a.invoiceId, text: a.number }),
          document.createTextNode(` · ${a.jobName || "No job"}${a.clientName ? " · " + a.clientName : ""} · `),
          el("b", { text: money(a.cents) })
        )
      ),
      el("p", { class: "bf-small", text: "To change the date, amount or reference of a matched payment, undo it first." })
    );
  }

  function renderNotClient(d, p) {
    d.replaceChildren(
      paymentHead(p, [btn("Put back", () => setNotClient(p, false), "hs-btn-primary", "putback"), btn("Edit", () => askEdit(p), null, "edit"), btn("Remove", () => askRemove(p), "hs-btn-stop", "remove")]),
      el("p", { id: "hdrErr", class: "bf-msg", role: "alert" }),
      el("p", { text: "This is set aside as not a client payment. Put it back if that was a mistake, and it returns to To match." })
    );
  }

  // ---------- matching ----------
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
    const suggested = [];
    for (const s of sugs) if (!seen.has(s.invoiceId)) { const c = fromSug(s); add(c); suggested.push(c); }
    const n1 = out.length;
    // Ticked invoices stay on the list whatever the search says.
    for (const id of state.alloc.keys()) add(byId.get(id));
    return { top: out, suggestedCount: n1, rest: otherInvoices(seen) };
  }

  function otherInvoices(seen) {
    const q = state.search.trim().toLowerCase();
    const all = state.cands.filter((c) => !seen.has(c.id));
    const hit = q
      ? all.filter((c) => [c.number, c.jobName, c.clientName, c.what].join(" ").toLowerCase().includes(q))
      : all;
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
    const parts = [header, el("p", { id: "hdrErr", class: "bf-msg", role: "alert" })];

    if (!state.cands.length) {
      parts.push(el("p", { class: "bf-empty", text: "No issued invoices are waiting for payment, so there is nothing to match this to yet. Issue an invoice on the Invoices page first, or use Not a client payment." }));
    }

    // Combinations: one click.
    if (sugs && sugs.error) parts.push(el("p", { class: "bf-msg", text: "Suggestions are not available: " + sugs.error }));
    if (sugs && sugs.combinations.length) {
      parts.push(el("h3", { class: "bf-h3", text: "Several invoices at once" }));
      for (const cb of sugs.combinations) {
        parts.push(
          el(
            "div",
            { class: "bf-combo" },
            el("span", {}, el("b", { text: cb.numbers.join(" + ") + " · " + money(cb.totalCents) }), el("br"), document.createTextNode(cb.reason)),
            btn("Use these", () => useCombo(p, cb), "hs-btn-primary", "combo-" + cb.invoiceIds.join("-"))
          )
        );
      }
    }

    parts.push(el("h3", { class: "bf-h3", text: items.suggestedCount ? "Suggested invoices" : "Invoices to match" }));
    if (sugs && !items.suggestedCount && !items.top.length && state.cands.length) {
      parts.push(el("p", { class: "bf-small", text: "Nothing in the reference looks like an invoice. Search below to match it by hand." }));
    }
    const rows = el("div", { class: "bf-rows", id: "topRows" });
    for (const c of items.top) rows.append(rowFor(c, p));
    if (items.top.length) parts.push(rows);

    if (state.cands.length) {
      parts.push(
        el("h3", { class: "bf-h3", text: "Every other invoice still owing" }),
        el(
          "label",
          { class: "bf-search", for: "bfSearch" },
          el("span", { class: "hs-label", text: "Search by invoice number, job or client" }),
          el("input", { id: "bfSearch", class: "hs-input", type: "search", value: state.search, "data-focus": "search", autocomplete: "off", on: { input: (e) => { state.search = e.target.value; refreshOthers(p); } } })
        ),
        el("div", { id: "otherRows" })
      );
    }

    parts.push(
      el("div", { class: "bf-sum", id: "sumBar" }),
      el("p", { id: "whyNot", class: "bf-why-not" }),
      el("ul", { id: "outcome", class: "bf-result" }),
      el("p", { id: "recErr", class: "bf-msg", role: "alert" })
    );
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
    const wrap = el("div", { class: "bf-rows" });
    for (const c of o.shown) wrap.append(rowFor(c, p));
    const kids = [];
    if (o.shown.length) kids.push(wrap);
    if (!o.shown.length) kids.push(el("p", { class: "bf-small", text: state.search.trim() ? "No invoice owing matches that." : "No other invoices are owing." }));
    else if (o.total > o.shown.length) kids.push(el("p", { class: "bf-more", text: `Showing ${o.shown.length} of ${o.total}. Type in the search box to narrow it.` }));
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
      el("label", { for: "tick" + c.id, class: "bf-name", text: `${c.number} · ${c.jobName}` }),
      el("div", { class: "bf-small", text: [c.clientName, c.what, c.dueDate ? (c.overdue ? "overdue, was due " : "due ") + day(c.dueDate) : "", c.paidCents ? money(c.paidCents) + " paid already" : "", c.origin === "myob" ? "MYOB invoice" : ""].filter(Boolean).join(" · ") }),
      c.pinned ? el("div", { class: "bf-why", text: "From the Invoices page" }) : null,
      c.reasons && c.reasons.length ? el("div", { class: "bf-why", text: c.reasons.join(". ") }) : null
    );
    const applyWrap = el("div", { class: "bf-apply-wrap" });
    if (on) {
      const inp = el("input", {
        id: "amt" + c.id,
        class: "hs-input bf-apply",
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
    const row = el("div", { class: "bf-row" + (on ? " is-on" : "") + (c.pinned ? " is-pinned" : ""), "data-row": c.id }, el("div", {}, cb), info, el("div", { class: "bf-owe" }, el("div", { class: "hs-label", text: "Owing" }), el("span", { class: c.overdue ? "bf-late" : "", text: money(c.balanceCents) })), applyWrap);
    if (on) row.append(el("p", { id: "err" + c.id, class: "bf-rowerr", role: "alert" }));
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
      el("div", { class: "bf-left-over" + (left !== 0 ? " is-off" : "") }, el("span", { class: "hs-label", text: "Left over" }), el("b", { text: money(left) })),
      el("span", { class: "bf-sp" }),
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
      state.selId = null;
      await loadAll();
      setStatus(`Reconciled ${money(p.amountCents)} to ${numbers}.${part.length ? " " + part.join(". ") + "." : ""}`);
      focusAmount();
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
      if (rb && targetId === "recErr") updateSummary(sel());
    }
  }

  async function setNotClient(p, flag) {
    try {
      await call("POST", `/api/bank-payments/${p.id}/not-client`, { notClient: flag });
      if (flag) state.selId = null; // move on to the next payment in To match
      else state.selId = p.id; // put back: follow it to To match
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
        if (e.status === 409) { cancel.textContent = "Close"; loadAll(); } else go.disabled = false;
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
        state.selId = null;
        await loadAll();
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
        setStatus("Undone. The payment is back in To match and its invoices are back to what they were.");
      },
    });
  }

  // ---------- the entry form ----------
  function focusAmount() { $("fAmount").focus(); }

  async function addPayment(ev) {
    ev.preventDefault();
    setAddMsg("");
    const m = parseMoney($("fAmount").value);
    if (m.error) { setAddMsg("Amount: " + m.error); focusAmount(); return; }
    const date = $("fDate").value;
    if (!date) { setAddMsg("Date received: pick the day the money arrived."); $("fDate").focus(); return; }
    const addBtn = $("addBtn");
    addBtn.disabled = true;
    try {
      const typed = { paidDate: date, amountCents: m.cents, reference: $("fRef").value.trim(), note: $("fNote").value.trim() };
      let made;
      try {
        made = await call("POST", "/api/bank-payments", typed);
      } catch (e) {
        if (!e.body || e.body.needsConfirm !== "duplicate") throw e;
        if (!confirm(e.message)) { setAddMsg("Not added."); return; }
        made = await call("POST", "/api/bank-payments", { ...typed, confirmDuplicate: true });
      }
      $("fAmount").value = "";
      $("fRef").value = "";
      $("fNote").value = "";
      state.tab = "open";
      state.selId = made.id;
      state.allocFor = null;
      await loadAll();
      setStatus(`Added ${money(m.cents)}. It is in To match.`);
    } catch (e) {
      setAddMsg(e.message);
    } finally {
      addBtn.disabled = false;
      focusAmount();
    }
  }

  // The shell (loaded after this file) sets window.cc before DOMContentLoaded.
  async function boot() {
    if (window.cc && window.cc.ready) await window.cc.ready;
    const today = sydneyToday();
    $("fDate").value = today;
    $("fDate").max = today;
    if (!can("invoices.edit")) {
      $("addForm").hidden = true;
    } else {
      $("addForm").addEventListener("submit", addPayment);
    }
    loadAll();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
