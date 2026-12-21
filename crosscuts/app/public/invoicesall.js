// Accounts > Invoices, "All invoices" view: the invoice table moved here from the old Overdue page (accounts.js).
// One row per job with its deposit, progress, final and extras as cells; a cell opens the invoice dialog.
// Filters, Show all jobs, the totals line and the % complete pips (jobprogress.js) are kept as they were.
// Talks to GET /api/invoices/table and GET /api/job-records/progress. Everything is text content, never innerHTML.
//
//   ccInvoicesAll.mount({ root, getQuery, getJob, onOpen(id), onFilter(filter) })
//     root      an empty element the toolbar, totals line and table are built in
//     getQuery  () => the page's search text
//     getJob    () => a job id to limit the table to, or null
//   ccInvoicesAll.load()        fetch and draw
//   ccInvoicesAll.setFilter(f)  change the filter (all, due, unpaid, overdue, notmyob, month)
//   ccInvoicesAll.FILTERS       the valid keys
(function () {
  "use strict";

  const KIND = { deposit: "Deposit", progress: "Progress", final: "Final", extra: "Extra" };
  const STATUS = { pending: "Pending", due: "Due", issued: "Issued", paid: "Paid", waived: "Waived", void: "Void" };
  const FILTERS = [
    ["all", "All"],
    ["due", "Due"],
    ["unpaid", "Unpaid"],
    ["overdue", "Overdue"],
    ["notmyob", "Not in MYOB"],
    ["month", "This month"],
  ];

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
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  function fmtDate(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || "");
    return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : "";
  }
  function fmtMoney(cents) {
    if (cents == null) return "-";
    const a = Math.abs(cents);
    const whole = String(Math.floor(a / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return (cents < 0 ? "-" : "") + "$" + whole + "." + String(a % 100).padStart(2, "0");
  }

  let o = null;
  let filter = "all";
  let seq = 0;
  let ui = null;

  // A pending deposit, progress or final is waiting for the job value (an invoice always has one);
  // a pending extra waits for the job to be complete.
  const waitingForValue = (inv) => inv.status === "pending" && inv.kind !== "extra";
  function statusLabel(c) {
    if (c.overdue) return "Overdue";
    if (c.unissued) return "Un-issued"; // 0.2.66: a draft that keeps its number
    return waitingForValue(c) ? "Needs value" : STATUS[c.status] || c.status;
  }

  function syncFilters() {
    for (const b of ui.filters.children) {
      const on = b.dataset.filter === filter;
      b.setAttribute("aria-pressed", on ? "true" : "false");
      b.classList.toggle("hs-btn-primary", on);
    }
    // "Show all jobs" only widens the unfiltered view.
    ui.allJobs.disabled = filter !== "all";
  }

  function cellButton(c, kindLabel) {
    const cls = "ac-cell st-" + (c.overdue ? "overdue" : c.status);
    const b = el("button", { type: "button", class: cls, "data-id": c.id });
    b.append(el("span", { class: "ac-cell-st", text: statusLabel(c) }));
    b.append(el("span", { class: "ac-cell-amt", text: fmtMoney(c.totalCents) }));
    let sub = "";
    if (c.status === "issued") sub = `${c.number || ""}, due ${fmtDate(c.dueDate)}`;
    // 0.2.64: a one-click Paid from MYOB catch-up has no number and no paid date.
    else if (c.status === "paid") sub = [c.number, c.paidDate ? "paid " + fmtDate(c.paidDate) : "paid, date not known"].filter(Boolean).join(", ");
    if (sub) b.append(el("span", { class: "ac-cell-sub", text: sub }));
    if (c.kind === "extra" && c.description) b.append(el("span", { class: "ac-cell-desc", text: c.description }));
    const live = c.status === "issued" || c.status === "paid";
    if (live && !c.myobEntered) b.append(el("span", { class: "ac-cell-myob", text: "Not in MYOB" }));
    b.setAttribute(
      "aria-label",
      `${kindLabel}: ${statusLabel(c)}, ${fmtMoney(c.totalCents)}${c.number ? ", " + c.number : ""}${live && !c.myobEntered ? ", not in MYOB" : ""}`
    );
    b.addEventListener("click", () => o.onOpen(c.id));
    return b;
  }

  function renderTable(data) {
    const job = o.getJob();
    const rows = job ? data.rows.filter((r) => r.job.id === job) : data.rows;
    ui.rows.replaceChildren();
    for (const r of rows) {
      const tr = el("tr");
      // Job % complete (look C): a slot under the job name, filled by fillProgress().
      tr.append(el("td", { class: "ac-job" }, el("a", { href: "/job.html?id=" + r.job.id, text: r.job.name }),
        window.JobProgress ? el("span", { class: "ac-pct", "data-job": String(r.job.id) }) : null));
      tr.append(el("td", { class: "ac-client", text: r.job.clientName || "" }));
      tr.append(el("td", { class: "num", text: r.job.valueCents == null ? "-" : fmtMoney(r.job.valueCents) }));
      for (const k of ["deposit", "progress", "final"]) {
        const td = el("td");
        if (r[k]) td.append(cellButton(r[k], `${KIND[k]} for ${r.job.name}`));
        else td.append(el("span", { class: "ac-none", text: "-" }));
        // 0.2.37: a split with more than one progress part lists the others under the first.
        if (k === "progress" && r.progressMore) for (const c of r.progressMore) td.append(cellButton(c, `${KIND[k]} for ${r.job.name}`));
        tr.append(td);
      }
      const ex = el("td");
      if (r.extras.length) for (const c of r.extras) ex.append(cellButton(c, `Extra for ${r.job.name}`));
      else ex.append(el("span", { class: "ac-none", text: "-" }));
      tr.append(ex);
      ui.rows.append(tr);
    }
    fillProgress(ui.rows);

    ui.empty.hidden = rows.length > 0;
    if (!rows.length) {
      ui.empty.textContent =
        filter === "all" && !o.getQuery() && !job ? "No invoices yet. Tick Show all jobs to see every job." : "No invoices match.";
    }

    const t = data.totals;
    ui.totals.replaceChildren();
    const part = (label, value, cls) => {
      if (ui.totals.childNodes.length) ui.totals.append(el("span", { class: "ac-sep", text: "|" }));
      ui.totals.append(document.createTextNode(label + " "), el("b", { class: cls || "", text: value }));
    };
    // The totals are for every job the filter shows; for one job only the count is true.
    if (!job) {
      part("Outstanding", fmtMoney(t.outstandingCents));
      part("Overdue", `${fmtMoney(t.overdueCents)} (${t.overdueCount})`, t.overdueCount ? "ac-over" : "");
      part("Due to issue", String(t.dueCount));
      part("Not in MYOB", String(t.notInMyobCount));
    }
    part("Jobs shown", String(rows.length));
  }

  // Job % complete for the table's jobs: one request (GET /api/job-records/progress), then pips and
  // the number (or "Lost") in each slot. A slot with nothing to show is removed.
  async function fillProgress(rowsEl) {
    const slots = [...rowsEl.querySelectorAll(".ac-pct[data-job]")];
    const ids = [...new Set(slots.map((s) => s.getAttribute("data-job")))];
    if (!ids.length) return;
    let jobs = {};
    try {
      const d = await api("/api/job-records/progress?ids=" + ids.slice(0, 500).join(","));
      jobs = (d && d.jobs) || {};
    } catch (e) {
      /* the table stands without it */
    }
    for (const s of slots) {
      const n = jobs[s.getAttribute("data-job")] ? window.JobProgress.pips(jobs[s.getAttribute("data-job")]) : null;
      if (n) s.replaceChildren(n);
      else s.remove();
    }
  }

  async function load() {
    if (!ui) return;
    const mine = ++seq;
    const p = new URLSearchParams({ filter });
    const q = o.getQuery();
    if (q) p.set("q", q);
    // One job is looked for among every job, so a job with no invoices yet still shows.
    if ((ui.allJobs.checked || o.getJob()) && filter === "all") p.set("allJobs", "1");
    try {
      const data = await api("/api/invoices/table?" + p);
      if (mine !== seq) return;
      renderTable(data);
    } catch (e) {
      if (mine !== seq) return;
      ui.totals.textContent = e.message;
    }
  }

  function setFilter(f) {
    if (!FILTERS.some(([k]) => k === f)) return;
    filter = f;
    if (ui) {
      syncFilters();
      load();
    }
    if (o && o.onFilter) o.onFilter(filter);
  }

  function mount(opts) {
    o = opts;
    const filters = el("div", { class: "ac-filters", role: "group", "aria-label": "Filter invoices" });
    for (const [key, label] of FILTERS) {
      const b = el("button", { type: "button", class: "hs-btn", "data-filter": key, text: label });
      b.addEventListener("click", () => setFilter(key));
      filters.append(b);
    }
    const allJobs = el("input", { id: "allJobs", type: "checkbox" });
    allJobs.addEventListener("change", load);
    const tools = el("div", { class: "ac-tools" }, filters, el("label", { class: "ac-check" }, allJobs, document.createTextNode(" Show all jobs")));
    const totals = el("p", { class: "ac-totals", role: "status", "aria-live": "polite", text: "Loading..." });
    const rows = el("tbody");
    const empty = el("div", { class: "ac-empty", hidden: true });
    const table = el(
      "table",
      { class: "hs-table ac-table" },
      el("thead", {}, el("tr", {}, ...["Job", "Client", "Value", "Deposit", "Progress", "Final", "Extras"].map((h) => el("th", { class: h === "Value" ? "num" : "", text: h })))),
      rows
    );
    o.root.replaceChildren(tools, totals, el("div", { class: "ac-wrap" }, table, empty));
    ui = { filters, allJobs, totals, rows, empty };
    syncFilters();
  }

  window.ccInvoicesAll = { mount, load, setFilter, getFilter: () => filter, FILTERS: FILTERS.map(([k]) => k) };
})();
