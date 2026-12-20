// Overdue Invoices (accounts.html): the report of late invoices, with the chasing. Payments are in overduepayments.js.
// Talks to /api/invoices/overdue and /api/followup. Nothing is made, issued or sent from here except reminders.
// Money is integer cents on the wire. Everything is text content, never innerHTML.
(function () {
  "use strict";

  // Permissions come from the shell. Without it, act as view-only: the server enforces everything regardless.
  function can(key) {
    return window.cc && typeof window.cc.can === "function" ? !!window.cc.can(key) : false;
  }
  const canEdit = () => can("invoices.edit");
  const REM = window.ccOverdueReminders || null; // reminder emails (overduereminders.js)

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
  const $ = (id) => document.getElementById(id);

  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  function fmtDate(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || "");
    return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : "";
  }
  // Today's date in Sydney, YYYY-MM-DD (en-CA formats as ISO).
  function todayISO() {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  }
  // $12,345.67 from integer cents.
  function fmtMoney(cents) {
    if (cents == null) return "-";
    const a = Math.abs(cents);
    const whole = String(Math.floor(a / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return (cents < 0 ? "-" : "") + "$" + whole + "." + String(a % 100).padStart(2, "0");
  }
  const plural = (n, one, many) => n + " " + (n === 1 ? one : many);

  let overdueSeq = 0;

  // --- the tiles -------------------------------------------------------------------------------
  const BUCKETS = [
    ["1 to 14 days", (d) => d <= 14],
    ["15 to 30 days", (d) => d >= 15 && d <= 30],
    ["31 to 60 days", (d) => d >= 31 && d <= 60],
    ["Over 60 days", (d) => d > 60],
  ];
  function tile(label, cents, count, late) {
    return el(
      "div",
      { class: "ac-tile" },
      el("span", { class: "hs-label", text: label }),
      el("b", { class: late && count ? "ac-over" : "", text: fmtMoney(cents) }),
      el("span", { class: "ac-tile-sub", text: plural(count, "invoice", "invoices") })
    );
  }
  function renderTiles(list) {
    let total = 0;
    const tiles = [tile("Total overdue", list.reduce((s, x) => s + x.invoice.balanceCents, 0), list.length, true)];
    for (const [label, test] of BUCKETS) {
      const mine = list.filter((x) => test(x.daysOverdue));
      total += mine.length;
      tiles.push(tile(label, mine.reduce((s, x) => s + x.invoice.balanceCents, 0), mine.length, false));
    }
    $("tiles").replaceChildren(...tiles);
  }

  // --- the report ----------------------------------------------------------------------------------
  // The reminder cell from overduereminders.js is a table cell: its contents move into the chasing line.
  function reminderBits(item) {
    if (!REM) return null;
    const td = REM.cell(item);
    const span = el("span", { class: "irm-cell ac-rem" });
    while (td.firstChild) span.append(td.firstChild);
    return span.childNodes.length ? span : null;
  }

  // The reminder email dialog (invoicesend.js), mounted on a hidden button and pressed, as on the Invoices page.
  // Nothing goes until Send is pressed there.
  async function openRemind(inv, btn) {
    btn.disabled = true;
    try {
      const d = await api("/api/invoices/" + inv.id);
      const b = el("button", { type: "button", hidden: true });
      await window.ccInvoiceSend.mount(d.invoice, { reminderButton: b, clientName: (inv.job && inv.job.clientName) || "", onChange: loadOverdue });
      if (!b.hidden) await b.onclick();
      else {
        const rem = await api(`/api/invoices/${inv.id}/reminders`);
        toast(rem.manualReason || "The reminder could not be opened. Try again.");
      }
    } catch (e) {
      toast("Error: " + e.message);
    } finally {
      btn.disabled = false;
    }
  }

  async function loadOverdue() {
    const mine = ++overdueSeq;
    let list;
    try {
      list = await api("/api/invoices/overdue");
      if (REM) {
        REM.setList(list);
        await REM.loadQueue();
      }
    } catch (e) {
      if (mine === overdueSeq) $("overdueSummary").textContent = e.message;
      return;
    }
    if (mine !== overdueSeq) return;
    const body = $("overdueRows");
    body.replaceChildren();
    let sum = 0;
    for (const item of list) {
      const { invoice: inv, daysOverdue } = item;
      sum += inv.balanceCents; // what is still owing, after part payments
      const link = "/invoices.html?invoice=" + inv.id;
      const tr = el("tr", { class: "ac-row1" });
      const numTd = el("td", { class: "ac-numcell" }, el("a", { href: link, "data-cc-badge-link": link, text: inv.number || "Open" }));
      if (inv.partLabel) numTd.append(el("span", { class: "ac-sub", text: inv.partLabel }));
      tr.append(numTd);
      const jobTd = el("td", { class: "ac-jobcell" }, el("a", { class: "ac-jobname", href: "/job.html?id=" + inv.job.id, text: inv.job.name }));
      const client = el("span", { class: "ac-sub" });
      client.append(document.createTextNode(inv.job.clientName || ""));
      if (inv.job.clientPhone) {
        if (inv.job.clientName) client.append(document.createTextNode(" · "));
        client.append(el("a", { href: "tel:" + inv.job.clientPhone.replace(/[^\d+]/g, ""), text: inv.job.clientPhone }));
      }
      if (client.childNodes.length) jobTd.append(client);
      tr.append(jobTd);
      const owe = el("td", { class: "num", text: fmtMoney(inv.balanceCents) });
      if (inv.paidCents) owe.append(el("span", { class: "ac-sub", text: "of " + fmtMoney(inv.totalCents) }));
      tr.append(owe);
      tr.append(el("td", { class: "ac-duecell", text: fmtDate(inv.dueDate) }));
      tr.append(el("td", { class: "num ac-days", text: String(daysOverdue) }));

      // The chasing line, quiet, under the row.
      const chase = el("td", { class: "ac-chase", colspan: "5" });
      const line = el("div", { class: "ac-chaseline" });
      line.append(
        el("span", { class: "ac-chase-bit" }, document.createTextNode("Last contacted: "), inv.lastContactedDate ? document.createTextNode(fmtDate(inv.lastContactedDate)) : el("span", { class: "ac-none", text: "never" }))
      );
      // 0.2.7 (m28-contracts.md section 3): no contact within the invoice's own interval.
      if (inv.needsFollowUp) line.append(el("span", { class: "ac-followup", text: "Needs follow-up (every " + inv.followUpDaysEffective + " days)" }));
      if (inv.followUpNotes) line.append(el("span", { class: "ac-chase-bit ac-notes", text: "Notes: " + inv.followUpNotes }));
      const rb = reminderBits(item);
      if (rb) line.append(rb);
      if (canEdit()) {
        const actRow = el("span", { class: "ac-acts" });
        const queued = REM ? REM.buttons(item) : [];
        for (const b of queued) actRow.append(b);
        // A reminder by hand, when the server allows one and none is waiting for approval.
        if (item.canRemind && !queued.length) {
          const rb = el("button", { type: "button", class: "hs-btn ise-small", text: "Remind" });
          rb.addEventListener("click", () => openRemind(inv, rb));
          actRow.append(rb);
        }
        const b = el("button", { type: "button", class: "hs-btn ise-small", text: "Contacted today" });
        b.addEventListener("click", async () => {
          b.disabled = true;
          try {
            await api("/api/invoices/" + inv.id + "/contacts", { method: "POST", body: JSON.stringify({ date: todayISO() }) });
            toast("Marked contacted today");
            await loadOverdue();
          } catch (e) {
            toast("Error: " + e.message);
            b.disabled = false;
          }
        });
        actRow.append(b);
        line.append(actRow);
      }
      chase.append(line);
      body.append(tr, el("tr", { class: "ac-row2" }, chase));
    }
    renderTiles(list);
    if (REM) REM.renderStrip();
    if (window.cc && window.cc.refreshBadges) window.cc.refreshBadges();
    $("overdueEmpty").hidden = list.length > 0;
    const s = $("overdueSummary");
    s.replaceChildren();
    if (list.length) {
      s.append(el("b", { class: "ac-over", text: String(list.length) }), document.createTextNode(` overdue, totalling `), el("b", { text: fmtMoney(sum) }), document.createTextNode(". Oldest first."));
    } else {
      s.textContent = "No overdue invoices.";
    }
  }

  // Run a button's work with its error shown in a line.
  async function busy(root, errEl, fn) {
    errEl.textContent = "";
    const btns = [...root.querySelectorAll("button")];
    btns.forEach((b) => (b.disabled = true));
    try {
      await fn();
    } catch (e) {
      errEl.textContent = e.message;
    } finally {
      btns.forEach((b) => b.isConnected && (b.disabled = false));
    }
  }

  // 0.2.7 (m28-contracts.md section 3): the default interval and the client terms list.
  async function loadFollowup() {
    const box = $("followupBox");
    const body = $("followupBody");
    let d;
    try {
      d = await api("/api/followup");
    } catch (e) {
      return;
    }
    box.hidden = false;
    body.replaceChildren();
    const err = el("p", { class: "cc-dialog-error", role: "alert" });
    const def = el("input", { id: "fu-default", class: "hs-input ac-days-in", type: "number", min: "1", max: "365", step: "1" });
    def.value = String(d.defaultDays);
    const row = el("div", { class: "ac-row" }, el("label", { class: "cc-field-label", for: "fu-default", text: "Default (days)" }), def);
    if (canEdit()) {
      const save = el("button", { type: "button", class: "hs-btn", text: "Save default" });
      save.addEventListener("click", () =>
        busy(body, err, async () => {
          await api("/api/followup/default", { method: "PUT", body: JSON.stringify({ days: Number(def.value) }) });
          toast("Saved");
          await loadFollowup();
          await loadOverdue();
        })
      );
      row.append(save);
    } else {
      def.disabled = true;
    }
    body.append(row);
    const list = el("ul", { class: "ac-contacts" });
    if (!d.clients.length) list.append(el("li", { class: "ac-hint", text: "No client terms yet. Set them from an invoice (Use for this client)." }));
    for (const c of d.clients) {
      const li = el("li", { text: c.clientName + ": " + c.followUpDays + " days " });
      if (canEdit()) {
        const rm = el("button", { type: "button", class: "hs-btn hs-btn-quiet", text: "Remove" });
        rm.addEventListener("click", () =>
          busy(body, err, async () => {
            await api("/api/followup/clients", { method: "PUT", body: JSON.stringify({ clientName: c.clientName, followUpDays: null }) });
            await loadFollowup();
            await loadOverdue();
          })
        );
        li.append(rm);
      }
      list.append(li);
    }
    body.append(el("span", { class: "ac-group-title", text: "Client terms" }), list, err);
  }

  async function boot() {
    if (window.cc && window.cc.ready) await window.cc.ready;
    $("printDate").textContent = "As at " + fmtDate(todayISO());
    $("printBtn").addEventListener("click", () => window.print());
    if (REM) {
      REM.init({ box: $("reminderBox"), summary: $("reminderSummary"), body: $("reminderBody"), strip: $("reminderStrip"), errLine: $("reminderErr"), canEdit, reload: () => loadOverdue() });
      REM.loadSettings();
    }
    // A payment matched or undone in the panel changes what is overdue.
    document.addEventListener("cc-payments-changed", () => loadOverdue());
    if (canEdit() && window.ccOverduePayments) {
      $("payPanel").hidden = false;
      $("cols").classList.add("has-pay");
      window.ccOverduePayments.init({ panel: $("payPanel") });
    }
    loadOverdue();
    loadFollowup();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
