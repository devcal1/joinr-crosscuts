// Accounts > Invoices (0.2.49, docs/plans/invoice-lanes-plan.md; Todd chose mockup B, lanes, on 2026-12-16).
// One source of truth (docs/plans/invoice-one-source-plan.md): this page is the only place invoices are made, issued,
// sent and resent. Two views here, Lanes (this file) and All invoices (invoicesall.js); the third, Payments and overdue,
// is accounts.html under the same row of tabs (invoicetabs.js, 0.2.61). The full invoice dialog
// (invoicedialog.js) opens from either. The address remembers the view: ?view=all, ?filter=due, ?job=ID, ?invoice=ID.
// One card per job in the lane of its most urgent invoice: Not raised, To send, Sent (waiting), Overdue.
// Talks to GET /api/invoices/lanes (the cards), GET /api/invoices/queue (stage names only), the split routes,
// POST /api/invoices/raise, the No invoice needed routes and the existing invoice routes (issue, sent, paid,
// email, reminders). Nothing is issued, emailed or marked without a click that says what it does.
// Everything is text content, never innerHTML.
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  function el(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === "class") e.className = v;
      else if (k === "text") e.textContent = v;
      else e.setAttribute(k, v === true ? "" : v);
    }
    for (const k of kids) if (k) e.append(k);
    return e;
  }
  const can = (k) => !!(window.cc && window.cc.can && window.cc.can(k));
  function money(c) {
    if (c == null) return "";
    const neg = c < 0;
    const a = Math.abs(c);
    return (neg ? "-" : "") + "$" + String(Math.floor(a / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ",") + "." + String(a % 100).padStart(2, "0");
  }
  const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  function day(s) {
    if (!s) return "";
    const [, m, d] = s.split("-").map(Number);
    return d + " " + MON[m - 1];
  }
  const pct = (p) => Number(Number(p).toFixed(2)) + "%";
  const plural = (n, one, many) => n + " " + (n === 1 ? one : many);
  function daysBetween(a, b) {
    if (!a || !b) return 0;
    return Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86400000);
  }

  let lanes = null; // GET /api/invoices/lanes
  let meta = null; // GET /api/invoices/queue: only the stage lists are used
  let stageLabel = {};
  let stageOrder = [];
  let search = "";
  let catchCount = null;
  let reminding = false; // a Remind click is opening its dialog
  let view = "lanes"; // lanes | all
  let jobFilter = null; // ?job=ID: both views show only this job
  const moreOpen = new Set(); // ids of one-line jobs whose More is open, kept when the lanes are drawn again
  const ALL = () => window.ccInvoicesAll;
  // Where sending this part moves the job: only forward (as lib/invoices.js onSent does), else null.
  const movesTo = (j, p) => (p.next && stageOrder.indexOf(j.job.stage) >= 0 && stageOrder.indexOf(j.job.stage) < stageOrder.indexOf(p.next) ? p.next : null);
  const lbl = (s) => (s ? stageLabel[s] || String(s).replace(/_/g, " ") : "");

  const LANES = [
    { key: "not_raised", title: "Not raised", tone: "orange", empty: "Nothing is waiting to be raised." },
    { key: "to_send", title: "To send", tone: "orange", empty: "Nothing is waiting to be sent." },
    { key: "sent", title: "Sent, waiting", tone: "teal", empty: "Nothing is waiting for payment." },
    { key: "overdue", title: "Overdue", tone: "red", empty: "Nothing is overdue." },
  ];
  // Which part states put a job in each lane, and how urgent each state is on a card (smaller is first).
  const URGENCY = { overdue: 0, ready: 1, not_raised: 2, needs_value: 2, sent: 3 };

  // ---- loading -----------------------------------------------------------------------------------

  async function load() {
    try {
      lanes = await api("/api/invoices/lanes");
    } catch (e) {
      $("msg").textContent = "Could not load: " + e.message;
      return;
    }
    $("msg").textContent = "";
    if (view === "all" && ALL()) ALL().load();
    window.ccInvoiceTabs.refresh(can("invoices.edit"));
    if (can("invoices.edit")) {
      api("/api/invoices/catch-up")
        .then((c) => { catchCount = c.parts.length; drawCatch(); })
        .catch(() => {});
    }
    render();
  }
  function drawCatch() {
    const b = $("catchBtn");
    if (!can("invoices.edit")) return;
    b.hidden = false;
    b.textContent = "MYOB catch-up" + (catchCount == null ? "" : " · " + catchCount);
    b.title = catchCount == null ? "" : plural(catchCount, "part", "parts") + " MYOB may already have dealt with";
  }

  function hit(j) {
    if (jobFilter && j.job.id !== jobFilter) return false;
    if (!search) return true;
    const hay = [j.job.name, j.job.clientName, j.job.jobNumber, j.job.quoteNumber]
      .concat(j.parts.map((p) => p.number), j.extras.map((p) => p.number))
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return search.split(/\s+/).every((w) => hay.includes(w));
  }

  function render() {
    const jobs = lanes.jobs.filter(hit);
    const box = $("lanes");
    box.replaceChildren();
    for (const L of LANES) {
      const list = jobs.filter((j) => j.lane === L.key);
      const t = search || jobFilter ? { count: list.length, cents: list.reduce((a, j) => a + (j.laneCents || 0), 0) } : lanes.totals[L.key];
      const bar = el(
        "div",
        { class: "hs-sectionbar iv-lh iv-lh-" + L.tone },
        el("h2", { text: L.title }),
        el("span", { text: t.count + " · " + money(t.cents) })
      );
      const sec = el("section", { class: "iv-lane", "aria-label": L.title }, bar);
      const valueless = list.filter((j) => waitsOnValue(j, L.key)).length;
      if (valueless) sec.append(el("p", { class: "iv-waiting" }, el("b", { text: "Waiting on a job value" }), el("span", { text: plural(valueless, "job", "jobs") })));
      for (const j of list) sec.append(card(j, L.key));
      if (!list.length) sec.append(el("p", { class: "iv-empty", text: search || jobFilter ? "No match." : L.empty }));
      box.append(sec);
    }
    fold("none", "Nothing due yet", jobs.filter((j) => j.lane === "none"), noneRow);
    fold("paid", "Paid in full", jobs.filter((j) => j.lane === "paid"), paidRow);
    drawJobLine();
  }

  // ---- the view toggle and the one-job line -------------------------------------------------------

  function setUrl(changes) {
    try {
      const u = new URL(location.href);
      for (const [k, v] of Object.entries(changes)) {
        if (v == null || v === "") u.searchParams.delete(k);
        else u.searchParams.set(k, v);
      }
      history.replaceState(null, "", u);
    } catch (e) { /* the address bar is a convenience */ }
  }
  function setView(v) {
    view = v;
    $("lanesView").hidden = v !== "lanes";
    $("allView").hidden = v !== "all";
    for (const [id, name] of [["viewLanes", "lanes"], ["viewAll", "all"]]) {
      $(id).setAttribute("aria-pressed", name === v ? "true" : "false");
    }
    setUrl({ view: v === "all" ? "all" : null, filter: v === "all" && ALL().getFilter() !== "all" ? ALL().getFilter() : null });
    if (v === "all") ALL().load();
  }
  function setJob(id) {
    jobFilter = id;
    if (id) moreOpen.add(id);
    setUrl({ job: id });
    if (lanes) render();
    if (view === "all") ALL().load();
    else drawJobLine();
  }
  function drawJobLine() {
    const line = $("jobLine");
    line.hidden = !jobFilter;
    if (!jobFilter) return;
    const f = lanes && lanes.jobs.find((x) => x.job.id === jobFilter);
    $("jobLineText").textContent = "Showing one job: " + (f ? f.job.name : "job " + jobFilter);
  }
  const refresh = () => load();

  function fold(key, title, list, rowFn) {
    $(key + "Head").textContent = `${title} (${list.length})`;
    const rows = $(key + "Rows");
    rows.replaceChildren();
    for (const j of list) rows.append(rowFn(j));
    if (!list.length) rows.append(el("p", { class: "iv-empty", text: search || jobFilter ? "No match." : "None." }));
    if ((search || jobFilter) && list.length) $(key + "Fold").open = true;
  }

  // ---- a card ------------------------------------------------------------------------------------

  const subLine = (j) => [j.jobNumber || j.quoteNumber, j.clientName, lbl(j.stage)].filter(Boolean).join(" · ");

  function barClass(p) {
    if (p.state === "sent" && p.paidCents > 0) return "part";
    return { paid: "paid", sent: "sent", ready: "ready", not_raised: "open", needs_value: "open", overdue: "overdue" }[p.state] || "later";
  }
  function stateWords(p) {
    switch (p.state) {
      case "paid": return "Paid";
      case "waived": return "No invoice needed";
      case "later": return "Not due yet";
      case "not_raised": return `${lbl(p.readyStage) || "Ready"} stage reached, not raised`;
      case "needs_value": return "Needs a job value before it can be invoiced";
      case "ready":
        if (isUnissued(p)) return `Draft ${p.number}: ${unissuedWords(p.unissued)}`;
        return p.number ? `Issued ${p.number}, not sent yet` : "Ready to send, not issued yet";
      case "sent": return `Sent ${day(p.sentDate)}, due ${day(p.dueDate)}`;
      case "overdue": {
        const n = daysBetween(p.dueDate, lanes.today);
        return `${plural(n, "day", "days")} overdue, due ${day(p.dueDate)}`;
      }
      default: return p.state;
    }
  }

  // 0.2.66: a draft that was issued before keeps its number ("Un-issued 21 Dec, was sent 20 Dec").
  const isUnissued = (p) => p.status === "due" && !!p.number;
  function unissuedWords(u) {
    if (!u) return "un-issued, to fix and issue again";
    return `Un-issued ${day(u.date)}${u.wasSentDate ? ` (was sent ${day(u.wasSentDate)})` : ""}`;
  }

  // A part typed in dollars shows just its label; the others show their percentage.
  const partTitle = (p) => (p.fixed ? p.label : `${p.label} ${pct(p.pct)}`);

  function splitBar(j) {
    const b = el("button", {
      type: "button",
      class: "iv-bar",
      title: "Show the split",
      "aria-label": `${j.job.name}: invoice split. ` + j.parts.map((p) => `${partTitle(p)}: ${stateWords(p)}`).join(". ") + ". Open the split.",
    });
    for (const p of j.parts) {
      const seg = el("i", { class: "iv-seg iv-seg-" + barClass(p), title: `${partTitle(p)}${p.cents != null ? " " + money(p.cents) : ""}: ${stateWords(p)}` });
      seg.style.flex = Number(p.pct) + " 1 0";
      if (p.state === "sent" && p.paidCents > 0 && p.cents) seg.style.setProperty("--p", (p.paidCents / p.cents) * 100 + "%");
      b.append(seg);
    }
    b.addEventListener("click", () => openSplit(j.job));
    return b;
  }

  // The parts a card is about, most urgent first: the part(s) that put it in the lane, then any other part that
  // still needs something. Extras count too.
  function activeParts(j) {
    const list = j.parts.map((p) => ({ ...p, extra: false })).concat(j.extras.map((x) => ({ ...x, extra: true })));
    return list
      .filter((p) => p.state in URGENCY)
      .sort((a, b) => URGENCY[a.state] - URGENCY[b.state] || (a.dueDate || "").localeCompare(b.dueDate || "") || (a.partNo || 99) - (b.partNo || 99));
  }

  // 0.2.60: a job in Not raised that only waits on its value is one line. Anything else to act on (a part to raise,
  // an invoice already sent and owed, a split to fix) keeps the whole card.
  function waitsOnValue(j, laneKey) {
    if (laneKey !== "not_raised" || j.job.splitProblem) return false;
    const parts = activeParts(j);
    return parts.length > 0 && parts.every((p) => p.state === "needs_value");
  }

  // Name, number and stage, Set value, More. More opens the rest of the card: the split bar and its parts.
  function lineCard(j) {
    const id = j.job.id;
    const parts = activeParts(j);
    const err = el("p", { class: "iv-err", role: "alert" });
    const acts = el("div", { class: "iv-line-acts" });
    if (can("invoices.edit")) acts.append(setValue(j, parts[0], acts, err, true));
    else acts.append(el("b", { class: "iv-line-need", text: "Needs value" }));
    const rest = el("div", { class: "iv-rest", id: "ivRest" + id }, splitBar(j));
    for (const p of parts) rest.append(partBlock(j, p));
    const more = btn("More", "hs-btn-quiet", () => {
      if (moreOpen.has(id)) moreOpen.delete(id);
      else moreOpen.add(id);
      show();
    }, { "aria-controls": rest.id });
    const show = () => {
      const open = moreOpen.has(id);
      rest.hidden = !open;
      more.textContent = open ? "Less" : "More";
      more.setAttribute("aria-expanded", String(open));
      more.setAttribute("aria-label", `${open ? "Less" : "More"} about ${j.job.name}`);
    };
    show();
    acts.append(more);
    return el(
      "article",
      { class: "iv-card iv-c-not_raised iv-line" },
      el(
        "div",
        { class: "iv-line-row" },
        el("div", { class: "iv-line-name" }, el("a", { class: "iv-jn", href: "/job.html?id=" + id, text: j.job.name }), el("div", { class: "iv-sm", text: subLine(j.job) })),
        acts
      ),
      err,
      rest
    );
  }

  function card(j, laneKey) {
    if (waitsOnValue(j, laneKey)) return lineCard(j);
    const art = el("article", { class: "iv-card iv-c-" + laneKey });
    art.append(
      el("a", { class: "iv-jn", href: "/job.html?id=" + j.job.id, text: j.job.name }),
      el("div", { class: "iv-sm", text: subLine(j.job) })
    );
    if (j.parts.length) art.append(splitBar(j));
    if (j.job.splitProblem) {
      const fix = btn("Fix the split", "hs-btn-check", () => openSplit(j.job));
      art.append(el("div", { class: "iv-problem-box" }, el("p", { class: "iv-problem", role: "alert", text: j.job.splitProblem }), can("invoices.edit") ? fix : null));
    }
    for (const p of activeParts(j)) art.append(partBlock(j, p));
    return art;
  }

  function partBlock(j, p) {
    const owing = p.state === "sent" || p.state === "overdue" ? p.balanceCents : p.cents;
    const name = p.extra ? "Extra: " + (p.description || "") : partTitle(p);
    const block = el("div", { class: "iv-part" });
    block.append(
      el(
        "div",
        { class: "iv-now" },
        el("span", { class: "iv-pn", text: name + (p.number && p.state !== "ready" ? " · " + p.number : "") }),
        el("b", { text: p.state === "needs_value" ? "Needs value" : money(owing) })
      ),
      el("div", { class: "iv-st iv-st-" + p.state, text: stateWords(p) })
    );
    if (p.paidCents > 0 && p.balanceCents > 0) {
      block.append(el("div", { class: "iv-sm", text: `${money(p.paidCents)} paid, ${money(p.balanceCents)} still owing of ${money(p.cents)}` }));
    }
    if (p.origin === "myob") block.append(el("div", { class: "iv-sm", text: "Raised in MYOB" }));
    const err = el("p", { class: "iv-err", role: "alert" });
    const row = el("div", { class: "iv-cf" });
    if (can("invoices.edit")) buttons(j, p, row, block, err);
    // Open shows the whole invoice (edit, void, waive, MYOB, Mark paid) in the full dialog. Everyone who sees the page may open it.
    if (p.invoiceId) row.append(btn("Open", "", () => window.ccInvoiceDialog.open(p.invoiceId)));
    if (row.childElementCount) block.append(row);
    if (can("invoices.edit") && p.state === "ready" && !(j.job.splitProblem && p.status !== "issued") && movesTo(j, p)) {
      block.append(el("div", { class: "iv-sm", text: `Once sent, ${j.job.name} moves to ${lbl(p.next)}.` }));
    }
    block.append(err);
    return block;
  }

  // Run an action from a button: disable it, show the server's sentence under the part if it refuses.
  async function run(btn, err, fn, okMsg) {
    btn.disabled = true;
    err.textContent = "";
    try {
      await fn();
      if (okMsg) toast(okMsg);
      await load();
    } catch (e) {
      err.textContent = e.message;
      btn.disabled = false;
    }
  }
  const btn = (text, cls, onClick, attrs) => {
    const b = el("button", { type: "button", class: "hs-btn hs-btn-sm" + (cls ? " " + cls : ""), text, ...(attrs || {}) });
    b.addEventListener("click", onClick);
    return b;
  };
  const link = (text, href, cls, attrs) => el("a", { class: "hs-btn hs-btn-sm" + (cls ? " " + cls : ""), href, text, ...(attrs || {}) });

  function buttons(j, p, row, block, err) {
    const what = p.extra ? "extra" : String(p.label || "part").toLowerCase();
    if (p.state === "ready" && p.invoiceId) {
      if (p.status !== "issued") { // a draft, or an un-issued one with its number (0.2.66)
        row.append(link("Preview", "/invoice.html?id=" + p.invoiceId, "", { target: "_blank", rel: "noopener" }));
        // A job whose split no longer fits its value can't issue anything until the split is fixed.
        if (!j.job.splitProblem) row.append(btn("Send " + what, "hs-btn-primary", () => openSend(j, p, true)));
      } else {
        row.append(btn("Send " + what, "hs-btn-primary", () => openSend(j, p, false)));
        const ms = btn("Mark sent", "", () =>
          run(ms, err, () => api(`/api/invoices/${p.invoiceId}/sent`, { method: "POST", body: "{}" }), movesTo(j, p) ? `Marked sent. ${j.job.name} moves to ${lbl(p.next)}.` : "Marked sent.")
        );
        row.append(ms);
      }
    } else if (p.state === "not_raised") {
      row.append(btn("Already sent", "", () => { location.href = "/invoicecatchup.html?job=" + j.job.id; }));
      const rb = btn("Raise " + what, "hs-btn-check", () =>
        run(rb, err, () => api("/api/invoices/raise", { method: "POST", body: JSON.stringify({ jobId: j.job.id, partNo: p.partNo }) }), `Raised the ${what} for ${j.job.name}. It is ready to send.`)
      );
      row.append(rb);
    } else if (p.state === "sent" || p.state === "overdue") {
      // Mark paid by hand lives in Open (the full dialog), so the card keeps to the buttons most used.
      if (p.invoiceId) row.append(link("Match payment", "/accounts.html?match=" + p.invoiceId));
      if (p.canRemind) row.append(btn("Remind", "", () => openRemind(j, p)));
      // Resend: the existing email dialog. MYOB made its own invoices, so they can't be emailed from here.
      if (p.invoiceId && p.origin !== "myob") row.append(btn("Resend", "", () => openResend(j, p)));
    } else if (p.state === "needs_value") {
      row.append(setValue(j, p, row, err));
      const ni = btn("No invoice needed", "hs-btn-quiet", () =>
        run(ni, err, () => api(`/api/invoices/job/${j.job.id}/no-invoice`, { method: "POST" }), `${j.job.name} marked No invoice needed. Undo it from Nothing due yet.`)
      );
      row.append(ni);
    }
  }

  // Set value here, or a link to the job for a login that can't change job values from this page.
  function setValue(j, p, row, err, short) {
    if (can("jobs.edit") && can("jobs.value")) return btn("Set value", "hs-btn-check", () => valueForm(j, p, row, err));
    return link(short ? "Set value" : "Set value on the job", "/job.html?id=" + j.job.id, "hs-btn-check", short && { title: "Set value on the job", "aria-label": `Set value on the job: ${j.job.name}` });
  }

  // Set the job's value in dollars (inc GST), in place of the buttons.
  function valueForm(j, p, row, err) {
    const input = el("input", { class: "hs-input iv-val", type: "text", inputmode: "decimal", placeholder: "Job value $ inc GST", "aria-label": `Job value for ${j.job.name}, dollars including GST`, autocomplete: "off" });
    const save = btn("Save value", "hs-btn-primary", () => {
      const m = /^\$?\s*(\d[\d,]*)(?:\.(\d{1,2}))?$/.exec(input.value.trim());
      if (!m) {
        err.textContent = "Type the job value in dollars, for example 12500 or 12500.50.";
        return;
      }
      const cents = Number(m[1].replace(/,/g, "")) * 100 + Number((m[2] || "").padEnd(2, "0") || 0);
      if (!(cents > 0)) {
        err.textContent = "The job value must be more than zero.";
        return;
      }
      run(save, err, () => api("/api/job-records/" + j.job.id, { method: "PATCH", body: JSON.stringify({ valueCents: cents }) }), `Job value set to ${money(cents)} for ${j.job.name}.`);
    });
    const cancel = btn("Cancel", "hs-btn-quiet", () => { row.replaceChildren(...saved); err.textContent = ""; });
    const saved = [...row.childNodes];
    input.addEventListener("keydown", (ev) => { if (ev.key === "Enter") save.click(); if (ev.key === "Escape") cancel.click(); });
    row.replaceChildren(input, save, cancel);
    input.focus();
  }

  // ---- the lists under the lanes -----------------------------------------------------------------

  function noneRow(j) {
    const later = j.parts.find((p) => p.state === "later");
    let words = "";
    if (j.job.noInvoice) words = "No invoice needed";
    else if (later) words = `Next: ${later.label} at ${lbl(later.readyStage)}`;
    else if (j.job.valueCents == null) words = "No job value yet";
    const row = el("div", { class: "iv-row" }, el("a", { class: "iv-jn", href: "/job.html?id=" + j.job.id, text: j.job.name }), el("span", { class: "iv-sm", text: subLine(j.job) }), el("span", { class: "iv-sm iv-grow", text: words }));
    if (j.job.noInvoice && can("invoices.edit")) {
      const err = el("span", { class: "iv-err", role: "alert" });
      const u = btn("Undo No invoice needed", "", () =>
        run(u, err, () => api(`/api/invoices/job/${j.job.id}/no-invoice/undo`, { method: "POST" }), `${j.job.name} is back on the invoice lanes.`)
      );
      row.append(u, err);
    }
    return row;
  }
  function paidRow(j) {
    const total = j.parts.reduce((a, p) => a + (p.paidCents || 0), 0);
    const last = j.parts.map((p) => p.paidDate).filter(Boolean).sort().pop();
    // 0.2.64: a one-click Paid from MYOB catch-up has no paid date (not known); it is left out of "last".
    const unknown = !last && j.parts.some((p) => p.state === "paid" && !p.paidDate);
    return el(
      "div",
      { class: "iv-row" },
      el("a", { class: "iv-jn", href: "/job.html?id=" + j.job.id, text: j.job.name }),
      el("span", { class: "iv-sm", text: subLine(j.job) }),
      el("span", { class: "iv-sm iv-grow", text: `${money(total)} paid${last ? ", last " + day(last) : unknown ? ", dates not known (MYOB catch-up)" : ""}` })
    );
  }

  // ---- send: one flow in a dialog ----------------------------------------------------------------

  function dlgRows(pairs) {
    const dl = el("dl", { class: "iv-facts" });
    for (const [k, v] of pairs) dl.append(el("dt", { text: k }), el("dd", { text: v }));
    return dl;
  }

  async function openSend(j, p, issueFirst) {
    const dlg = $("dlg");
    let d;
    try {
      d = await api("/api/invoices/" + p.invoiceId);
    } catch (e) {
      toast("Error: " + e.message);
      return;
    }
    const inv = d.invoice;
    const email = inv.job && inv.job.clientEmail;
    const client = inv.billToName || (inv.job && inv.job.clientName) || j.job.clientName || "";
    const err = el("p", { class: "cc-dialog-error", role: "alert" });
    const cancel = el("button", { type: "button", class: "hs-btn", text: "Cancel" });
    cancel.addEventListener("click", () => dlg.close());
    const go = el("button", { type: "button", class: "hs-btn hs-btn-primary", text: issueFirst ? "Issue, then open the email" : "Open the email" });
    const acts = el("div", { class: "cc-dialog-actions" }, cancel);
    if (issueFirst) acts.append(el("a", { class: "hs-btn", href: "/invoice.html?id=" + inv.id, target: "_blank", rel: "noopener", text: "Preview" }));
    acts.append(go);
    const moves = movesTo(j, p) ? `When it is sent, ${j.job.name} moves to ${lbl(p.next)}.` : "Sending does not move the job to another stage.";
    dlg.replaceChildren(
      el(
        "div",
        { class: "cc-dialog-form" },
        el("h2", { id: "dlgTitle", class: "cc-dialog-title", text: `Send the ${p.extra ? "extra" : String(p.label || "").toLowerCase()} invoice: ${j.job.name}` }),
        dlgRows([
          ["Client", client || "None on the job"],
          ["Email address", email || "None on file. You can type one in the next window."],
          ["Amount", money(inv.totalCents) + " inc GST"],
          ["Due", inv.dueDate ? day(inv.dueDate) : "Set when it is issued, from the payment terms"],
          ["Job stage", moves],
        ]),
        el("p", {
          class: "cc-dialog-note",
          text: issueFirst && inv.number
            ? `Issuing it again keeps its number, ${inv.number}, and locks its figures. Nothing is emailed yet: the next window is the email, and it only goes when you press Send invoice there.`
            : issueFirst
            ? "Issuing gives the invoice its number and locks its figures. Nothing is emailed yet: the next window is the email, and it only goes when you press Send invoice there."
            : `Invoice ${inv.number} is already issued. The next window is the email, and it only goes when you press Send invoice there. Mark sent on the card records a send that happened elsewhere.`,
        }),
        err,
        acts
      )
    );
    go.addEventListener("click", async () => {
      go.disabled = true;
      err.textContent = "";
      try {
        let live = inv;
        if (issueFirst) {
          live = await issueInvoice(inv.id, { expectedTotalCents: inv.totalCents });
          if (!live) { go.disabled = false; return; }
          toast(`Issued ${live.number}. Now email it.`);
          load();
        }
        dlg.close();
        await openEmail(live, client);
      } catch (e) {
        err.textContent = e.message;
        go.disabled = false;
      }
    });
    dlg.showModal();
  }

  // The existing email dialog (invoicesend.js): mount it on a hidden button and press that.
  async function openEmail(inv, clientName) {
    const b = el("button", { type: "button", hidden: true });
    await window.ccInvoiceSend.mount(inv, { button: b, panel: el("div"), onChange: load, clientName });
    if (b.hidden) toast("The email can't be opened for this invoice.");
    else b.click();
  }

  // Resend: opens the same email dialog as Send, for an invoice that is already issued. The email only goes when
  // Send invoice is pressed in it.
  async function openResend(j, p) {
    try {
      const d = await api("/api/invoices/" + p.invoiceId);
      await openEmail(d.invoice, d.invoice.billToName || (d.invoice.job && d.invoice.job.clientName) || j.job.clientName || "");
    } catch (e) {
      toast("Error: " + e.message);
    }
  }

  // Remind: shown when the server says a manual reminder is allowed (canRemind). The click loads the invoice and
  // opens the existing reminder dialog (invoicesend.js), mounted on a hidden button as openEmail does.
  async function openRemind(j, p) {
    if (reminding) return;
    reminding = true;
    try {
      const d = await api("/api/invoices/" + p.invoiceId);
      const b = el("button", { type: "button", hidden: true });
      await window.ccInvoiceSend.mount(d.invoice, { reminderButton: b, clientName: j.job.clientName, onChange: load });
      if (!b.hidden) {
        await b.onclick(); // resolves once the dialog is open, or has said no and hidden the button
        if (b.hidden) await load();
        return;
      }
      const rem = await api(`/api/invoices/${p.invoiceId}/reminders`);
      toast(rem.manualReason || "The reminder could not be opened. Try again.");
      await load();
    } catch (e) {
      toast("Error: " + e.message);
    } finally {
      reminding = false;
    }
  }

  // ---- split editor and default split (kept from the priority page) -----------------------------------

  function openSplit(job) {
    const dlg = $("dlg");
    const host = el("div", { text: "Loading..." });
    const close = el("button", { type: "button", class: "hs-btn", text: "Close" });
    close.addEventListener("click", () => dlg.close());
    dlg.replaceChildren(
      el(
        "div",
        { class: "cc-dialog-form" },
        el("h2", { id: "dlgTitle", class: "cc-dialog-title", text: job.name + " · invoice split" }),
        el("p", { class: "cc-dialog-note", text: job.valueCents != null ? "Job value " + money(job.valueCents) + " inc GST" : "No job value yet" }),
        host,
        el("div", { class: "cc-dialog-actions" }, close)
      )
    );
    dlg.showModal();
    api("/api/invoices/split/" + job.id)
      .then((d) => {
        window.ccSplitBar.mount(host, {
          data: d,
          editable: can("invoices.edit"),
          onSave: (parts) => api("/api/invoices/split/" + job.id, { method: "PUT", body: JSON.stringify({ parts }) }).then((r) => { toast("Split saved."); load(); return r; }),
          onReset: () => api("/api/invoices/split/" + job.id, { method: "PUT", body: JSON.stringify({ reset: true }) }).then((r) => { toast("Split reset to the company default."); load(); return r; }),
        });
      })
      .catch((e) => { host.textContent = "Could not load the split: " + e.message; });
  }

  // Default split: the company split new jobs start with.
  async function openSettings() {
    const dlg = $("dlg");
    let def;
    try {
      def = await api("/api/invoices/split-default");
    } catch (e) {
      toast("Error: " + e.message);
      return;
    }
    const host = el("div");
    const close = el("button", { type: "button", class: "hs-btn", text: "Close" });
    close.addEventListener("click", () => dlg.close());
    dlg.replaceChildren(
      el(
        "div",
        { class: "cc-dialog-form" },
        el("h2", { id: "dlgTitle", class: "cc-dialog-title", text: "Default invoice split" }),
        el("p", { class: "cc-dialog-note", text: "New jobs start with this split. Existing jobs keep theirs; change one by clicking the bar on its card." }),
        host,
        el("div", { class: "cc-dialog-actions" }, close)
      )
    );
    const shape = (parts) => ({ parts, valueCents: null, stages: meta.stages, readyStages: meta.readyStages, nextStages: meta.nextStages });
    window.ccSplitBar.mount(host, {
      data: shape(def.parts),
      editable: can("invoices.edit"),
      onSave: (parts) => api("/api/invoices/split-default", { method: "PUT", body: JSON.stringify({ parts }) }).then((r) => {
        toast("Default split saved. New jobs will use it.");
        return shape(r.parts);
      }),
    });
    dlg.showModal();
  }

  // The shell (loaded after this file) sets window.cc before DOMContentLoaded.
  async function boot() {
    if (window.cc && window.cc.ready) await window.cc.ready;
    const sb = $("settingsBtn");
    sb.hidden = !can("invoices.edit");
    sb.addEventListener("click", () => (meta ? openSettings() : toast("Still loading, try again in a moment.")));
    drawCatch();
    const edit = can("invoices.edit");
    $("newInvoice").hidden = !edit;
    $("addExtra").hidden = !edit;
    window.ccInvoiceDialog.init({ dialog: $("invDlg"), onChange: refresh });
    $("newInvoice").addEventListener("click", () => window.ccInvoiceDialog.openNew(false));
    $("addExtra").addEventListener("click", () => window.ccInvoiceDialog.openNew(true));
    $("viewLanes").addEventListener("click", () => setView("lanes"));
    $("viewAll").addEventListener("click", () => setView("all"));
    $("jobShowAll").addEventListener("click", () => setJob(null));
    ALL().mount({
      root: $("allView"),
      getQuery: () => search,
      getJob: () => jobFilter,
      onOpen: (id) => window.ccInvoiceDialog.open(id),
      onFilter: (f) => setUrl({ filter: view === "all" && f !== "all" ? f : null }),
    });
    const params = new URLSearchParams(location.search);
    const jp = params.get("job");
    if (jp && /^\d+$/.test(jp)) {
      jobFilter = Number(jp);
      moreOpen.add(jobFilter); // the address names this job: show its whole card
    }
    const fp = params.get("filter");
    if (fp && ALL().FILTERS.includes(fp)) ALL().setFilter(fp);
    let timer = null;
    $("search").addEventListener("input", (ev) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        search = ev.target.value.trim().toLowerCase();
        if (lanes) render();
        if (view === "all") ALL().load();
      }, 120);
    });
    // Stage names only come from the queue route; the lanes still show without them.
    api("/api/invoices/queue")
      .then((q) => {
        meta = q;
        stageLabel = Object.fromEntries(q.stages.map((s) => [s.value, s.label]));
        stageOrder = q.stages.map((s) => s.value);
        if (lanes) render();
      })
      .catch(() => {});
    // ?view=all, or just ?filter=due (the old Overdue page's links), shows the table.
    if (params.get("view") === "all" || (fp && ALL().FILTERS.includes(fp))) setView("all");
    await load();
    const ip = params.get("invoice");
    if (ip && /^\d+$/.test(ip)) window.ccInvoiceDialog.open(Number(ip));
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
