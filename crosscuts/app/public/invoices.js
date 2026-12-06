// Accounts > Invoices (0.2.37, docs/plans/invoices-tab-plan.md; Todd chose mockup A, priority groups).
// Talks to GET /api/invoices/queue, the split routes and the existing invoice routes (issue, sent,
// paid, email). Everything is text content, never innerHTML.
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
    return (neg ? "-" : "") + "$" + String(Math.floor(a / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (a % 100 ? "." + String(a % 100).padStart(2, "0") : "");
  }
  const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  function day(s) {
    if (!s) return "";
    const [, m, d] = s.split("-").map(Number);
    return d + " " + MON[m - 1];
  }
  const pct = (p) => Number(Number(p).toFixed(2)) + "%";

  let data = null;
  let openJob = null; // the job whose split bar is open
  let stageLabel = {};
  const lbl = (s) => (s ? stageLabel[s] || s : "Stays put");

  async function load() {
    try {
      data = await api("/api/invoices/queue");
    } catch (e) {
      $("summary").textContent = "Could not load: " + e.message;
      return;
    }
    stageLabel = Object.fromEntries(data.stages.map((s) => [s.value, s.label]));
    render();
  }

  function render() {
    const t = data.totals;
    $("summary").replaceChildren(
      el("div", { class: "iv-sum-held" }, el("span", { class: "hs-label", text: "Held up" }), el("b", { text: `${t.held.count} · ${money(t.held.cents)}` })),
      el("div", {}, el("span", { class: "hs-label", text: "Coming up" }), el("b", { text: `${t.coming.count} · ${money(t.coming.cents)}` })),
      el("div", {}, el("span", { class: "hs-label", text: "Awaiting payment" }), el("b", { text: `${t.awaiting.count} · ${money(t.awaiting.cents)}` }))
    );
    fill("held", data.held, heldRow);
    fill("coming", data.coming, comingRow);
    fill("await", data.awaiting, awaitRow);
  }

  function fill(key, list, rowFn) {
    const body = $(key + "Rows");
    body.replaceChildren();
    $(key + "N").textContent = String(list.length);
    $(key + "Empty").hidden = list.length > 0;
    body.closest(".iv-wrap").hidden = list.length === 0;
    for (const it of list) {
      const tr = rowFn(it);
      body.append(tr);
      if (openJob && openJob.key === key && openJob.id === it.job.id && openJob.row === rowKey(it)) body.append(splitRow(it, tr));
    }
  }
  const rowKey = (it) => (it.invoiceId ? "i" + it.invoiceId : "p" + it.job.id + "-" + it.partNo);

  function jobCell(it) {
    return el(
      "td",
      {},
      el("a", { class: "iv-job", href: "/job.html?id=" + it.job.id, text: it.job.name }),
      el("div", { class: "iv-small", text: [it.job.clientName, lbl(it.job.stage)].filter(Boolean).join(" · ") })
    );
  }
  function partCell(it) {
    const name = it.kind === "extra" ? "Extra: " + (it.description || "") : `${it.label}${it.pct != null ? " " + pct(it.pct) : ""}`;
    return el("td", { text: name });
  }
  function amountCell(it) {
    return el("td", { class: "num iv-money", text: it.needsValue ? "Needs value" : money(it.amountCents) });
  }
  // The job's split as a small bar; this item's part marked (orange when held, teal outline otherwise).
  function miniCell(it, key) {
    const td = el("td");
    if (it.kind === "extra") return td;
    const btn = el("button", {
      type: "button",
      class: "iv-mini",
      title: "Show the split",
      "aria-label": `Show ${it.job.name}'s invoice split`,
      "aria-expanded": openJob && openJob.id === it.job.id && openJob.key === key && openJob.row === rowKey(it) ? "true" : "false",
    });
    it.job.split.forEach((p, i) => {
      const cls = i + 1 === it.partNo ? (key === "held" ? "iv-mini-held" : "iv-mini-this") : "";
      const s = el("span", { class: cls, text: Number(p.pct) >= 12 ? String(Number(p.pct.toFixed(0))) : "" });
      s.style.flex = "0 0 " + p.pct + "%";
      btn.append(s);
    });
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      toggle(it, key);
    });
    td.append(btn);
    return td;
  }
  function toggle(it, key) {
    const same = openJob && openJob.id === it.job.id && openJob.key === key && openJob.row === rowKey(it);
    openJob = same ? null : { id: it.job.id, key, row: rowKey(it) };
    render();
  }

  function actionsCell(it) {
    const td = el("td", { class: "iv-act" });
    const box = el("div", { class: "iv-btns" });
    td.append(box);
    const edit = can("invoices.edit");
    if (it.invoiceId) box.append(el("a", { class: "hs-btn hs-btn-sm hs-btn-quiet", href: "/accounts.html?invoice=" + it.invoiceId, text: "Open" }));
    if (!edit || !it.invoiceId) return td;
    if (it.status === "pending") {
      box.append(el("a", { class: "hs-btn hs-btn-sm", href: "/job.html?id=" + it.job.id, text: "Set job value" }));
    } else if (it.status === "due") {
      const b = el("button", { type: "button", class: "hs-btn hs-btn-sm hs-btn-primary", text: "Issue" });
      b.addEventListener("click", () =>
        act(b, () => api(`/api/invoices/${it.invoiceId}/issue`, { method: "POST", body: JSON.stringify({ expectedTotalCents: it.amountCents }) }), "Issued. Now email it or mark it sent.")
      );
      box.append(b);
    } else if (it.status === "issued" && !it.sentDate) {
      const email = el("button", { type: "button", class: "hs-btn hs-btn-sm hs-btn-primary", hidden: true, text: "Email" });
      const panel = el("div", { class: "iv-sendpanel", hidden: true });
      box.append(email);
      api(`/api/invoices/${it.invoiceId}`)
        .then((r) => window.ccInvoiceSend && window.ccInvoiceSend.mount(r.invoice, { button: email, panel, onChange: load }))
        .then(() => { if (!email.hidden) email.textContent = "Email"; })
        .catch(() => {});
      const ms = el("button", { type: "button", class: "hs-btn hs-btn-sm", text: "Mark sent" });
      ms.addEventListener("click", () =>
        act(ms, () => api(`/api/invoices/${it.invoiceId}/sent`, { method: "POST", body: "{}" }), it.next ? `Marked sent. ${it.job.name} moves to ${lbl(it.next)}.` : "Marked sent.")
      );
      box.append(ms);
      td.append(panel);
    } else if (it.status === "issued" && it.sentDate) {
      const b = el("button", { type: "button", class: "hs-btn hs-btn-sm", text: "Mark paid" });
      b.addEventListener("click", () => act(b, () => api(`/api/invoices/${it.invoiceId}/paid`, { method: "POST", body: "{}" }), "Marked paid."));
      box.append(b);
    }
    return td;
  }

  async function act(btn, fn, okMsg) {
    btn.disabled = true;
    try {
      await fn();
      toast(okMsg);
      await load();
    } catch (e) {
      toast("Error: " + e.message);
      btn.disabled = false;
    }
  }

  function heldRow(it) {
    const tr = el(
      "tr",
      { class: "iv-row-held" },
      jobCell(it),
      partCell(it),
      amountCell(it),
      miniCell(it, "held"),
      el("td", { class: "iv-wait", text: it.waitingDays === 0 ? "Today" : it.waitingDays === 1 ? "1 day" : it.waitingDays + " days" }),
      el("td", { text: it.kind === "extra" ? "With the final" : lbl(it.next) }),
      actionsCell(it)
    );
    return tr;
  }
  function comingRow(it) {
    let when;
    if (it.status === "not_ready") when = el("span", { class: "hs-pill hs-pill-na", text: "Ready at " + lbl(it.readyStage) });
    else if (it.status === "pending") when = el("span", { class: "iv-small", text: "Waiting for a job value" });
    else when = el("span", { class: "iv-small", text: it.becameDue ? "Due since " + day(it.becameDue) + " (before this page)" : "Due" });
    return el("tr", {}, jobCell(it), partCell(it), amountCell(it), miniCell(it, "coming"), el("td", {}, when), el("td", { text: it.kind === "extra" ? "With the final" : lbl(it.next) }), actionsCell(it));
  }
  function awaitRow(it) {
    return el(
      "tr",
      {},
      jobCell(it),
      partCell(it),
      amountCell(it),
      el("td", { text: it.number || "" }),
      el("td", { text: day(it.sentDate) }),
      el("td", { class: it.overdue ? "iv-overdue" : "", text: day(it.dueDate) + (it.overdue ? " · overdue" : "") }),
      actionsCell(it)
    );
  }

  // The open job's split bar, in a full-width row under its line.
  function splitRow(it) {
    const cell = el("td", { colspan: "7" });
    const box = el("div", { class: "iv-drawer" });
    box.append(el("div", { class: "iv-drawer-head" }, el("b", { text: it.job.name + " · split" }), el("span", { class: "iv-small", text: it.job.valueCents != null ? "Job value " + money(it.job.valueCents) + " inc GST" : "No job value yet" })));
    const host = el("div", { text: "Loading..." });
    box.append(host);
    cell.append(box);
    api("/api/invoices/split/" + it.job.id)
      .then((d) => {
        window.ccSplitBar.mount(host, {
          data: d,
          editable: can("invoices.edit"),
          onSave: (parts) => api("/api/invoices/split/" + it.job.id, { method: "PUT", body: JSON.stringify({ parts }) }).then((r) => { toast("Split saved."); load(); return r; }),
          onReset: () => api("/api/invoices/split/" + it.job.id, { method: "PUT", body: JSON.stringify({ reset: true }) }).then((r) => { toast("Split reset to the company default."); load(); return r; }),
        });
      })
      .catch((e) => { host.textContent = "Could not load the split: " + e.message; });
    return el("tr", { class: "iv-drawer-row" }, cell);
  }

  // Settings: the company default split for new jobs.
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
        el("p", { class: "cc-dialog-note", text: "New jobs start with this split. Existing jobs keep theirs; change one on its job page or here by opening its split." }),
        host,
        el("div", { class: "cc-dialog-actions" }, close)
      )
    );
    window.ccSplitBar.mount(host, {
      data: { parts: def.parts, valueCents: null, stages: data.stages, readyStages: data.readyStages, nextStages: data.nextStages },
      editable: can("invoices.edit"),
      onSave: (parts) => api("/api/invoices/split-default", { method: "PUT", body: JSON.stringify({ parts }) }).then((r) => {
        toast("Default split saved. New jobs will use it.");
        return { parts: r.parts, valueCents: null, stages: data.stages, readyStages: data.readyStages, nextStages: data.nextStages };
      }),
    });
    dlg.showModal();
  }

  // The shell (loaded after this file) sets window.cc before DOMContentLoaded.
  async function boot() {
    if (window.cc && window.cc.ready) await window.cc.ready;
    const sb = $("settingsBtn");
    sb.hidden = !can("invoices.edit");
    sb.addEventListener("click", openSettings);
    load();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
