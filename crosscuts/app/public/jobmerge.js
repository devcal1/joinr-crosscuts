// Merge into another job, Link to Joinr quote, and the "Merge and link" block on the job page
// (0.2.33, docs/plans/job-merge-plan.md). Loaded by job.html and jobs.html after jobpicker.js.
//
//   JobMerge.openMerge(dupJob, keepJob | null)  the confirm dialog (a picker first when keepJob is null)
//   JobMerge.openLink(job, quote | null)        the link dialog (a quote picker first when quote is null)
//
// Both ask the server for the facts (GET /api/job-records/:id/merge-preview, the search) and the server
// checks every write again. Needs api() and toast() from shared.js.
(function () {
  "use strict";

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
  const can = (key) => (window.cc && typeof window.cc.can === "function" ? !!window.cc.can(key) : false);

  const COUNT_LABEL = [
    ["boardWeeks", "board week", "board weeks"],
    ["toStart", "place in To start", "places in To start"],
    ["notes", "note", "notes"],
    ["files", "file", "files"],
    ["photos", "photo", "photos"],
    ["tasks", "task", "tasks"],
    ["orders", "order line", "order lines"],
    ["invoices", "invoice", "invoices"],
    ["plannerEvents", "planner event", "planner events"],
    ["materials", "material line", "material lines"],
    ["comments", "comment", "comments"],
  ];

  function jobFacts(j) {
    return el("div", { class: "jm-job" },
      el("span", { class: "jm-jobname" }, j.job_number || j.jobNumber ? el("span", { class: "jm-no", text: (j.job_number || j.jobNumber) + " " }) : null, document.createTextNode(j.name)),
      [j.client_name || j.clientName, j.site_address || j.siteAddress].filter(Boolean).length
        ? el("span", { class: "jm-sub", text: [j.client_name || j.clientName, j.site_address || j.siteAddress].filter(Boolean).join(" · ") })
        : null,
      j.stage ? el("span", { class: "jm-sub", text: "Stage: " + String(j.stage).replace(/_/g, " ") }) : null);
  }

  // A modal on the shell's cc-dialog frame.
  function openDialog(label) {
    const dlg = el("dialog", { class: "cc-dialog jm-dialog", "aria-label": label });
    document.body.append(dlg);
    dlg.addEventListener("close", () => dlg.remove());
    dlg.addEventListener("mousedown", (e) => { if (e.target === dlg) dlg.close(); });
    dlg.showModal();
    return dlg;
  }

  function form(dlg, title, note, ...kids) {
    dlg.replaceChildren(el("div", { class: "cc-dialog-form" },
      el("h2", { class: "cc-dialog-title", text: title }),
      note ? el("p", { class: "cc-dialog-note", text: note }) : null,
      ...kids));
  }

  // ---- Merge ----
  function pickStep(dlg, dup, onPicked, opts) {
    const input = el("input", { class: "hs-input", type: "search", placeholder: opts.placeholder, "aria-label": opts.placeholder, autocomplete: "off" });
    const cancel = el("button", { type: "button", class: "hs-btn", text: "Cancel" });
    cancel.addEventListener("click", () => dlg.close());
    form(dlg, opts.title, opts.note, el("div", { class: "jm-pick" }, input), el("div", { class: "cc-dialog-actions" }, cancel));
    window.JobPicker.attach(input, Object.assign({ host: dlg, onPick: onPicked }, opts.picker));
    input.focus();
  }

  async function mergeStep(dlg, dup, keep, back) {
    const err = el("p", { class: "cc-dialog-error", role: "alert" });
    form(dlg, "Merge jobs", "Checking what would move…", err);
    let pv;
    try {
      pv = await api(`/api/job-records/${dup.id}/merge-preview?into=${keep.id}`);
    } catch (e) {
      err.textContent = e.message;
      const close = el("button", { type: "button", class: "hs-btn", text: "Close" });
      close.addEventListener("click", () => dlg.close());
      form(dlg, "Merge jobs", null, err, el("div", { class: "cc-dialog-actions" }, close));
      return;
    }
    const moves = COUNT_LABEL.filter(([k]) => pv.counts[k] > 0).map(([k, one, many]) => `${pv.counts[k]} ${pv.counts[k] === 1 ? one : many}`);
    const list = el("ul", { class: "jm-moves" });
    if (moves.length) for (const m of moves) list.append(el("li", { text: m }));
    else list.append(el("li", { class: "muted", text: "Nothing else is attached to the duplicate." }));
    const clash = pv.clashes.length ? el("div", { class: "jm-clash", role: "alert" }, ...pv.clashes.map((c) => el("p", { text: c }))) : null;
    const status = el("p", { class: "cc-dialog-error", role: "alert" });
    const cancel = el("button", { type: "button", class: "hs-btn", text: "Cancel" });
    cancel.addEventListener("click", () => dlg.close());
    const actions = el("div", { class: "cc-dialog-actions" });
    if (back) {
      const b = el("button", { type: "button", class: "hs-btn hs-btn-quiet", text: "Back" });
      b.addEventListener("click", back);
      actions.append(b);
    }
    const yes = el("button", { type: "button", class: "hs-btn hs-btn-stop", text: "Merge and delete duplicate" });
    yes.disabled = !pv.ok;
    yes.addEventListener("click", async () => {
      yes.disabled = true;
      status.textContent = "";
      try {
        const done = await api(`/api/job-records/${dup.id}/merge`, { method: "POST", body: JSON.stringify({ into: keep.id }) });
        window.JobMerge.afterMerge(done);
        dlg.close();
      } catch (e) {
        status.textContent = e.message;
        yes.disabled = false;
      }
    });
    actions.append(cancel, yes);
    form(dlg, "Merge jobs", "Everything on the duplicate moves to the job you keep. Empty details on the kept job are filled from the duplicate; its name and stage stay.",
      el("div", { class: "jm-pair" },
        el("div", { class: "jm-side is-dup" }, el("span", { class: "jm-label", text: "Duplicate (deleted)" }), jobFacts(pv.dup)),
        el("div", { class: "jm-side is-keep" }, el("span", { class: "jm-label", text: "Kept" }), jobFacts(pv.keep))),
      el("span", { class: "jm-label", text: "Moves to the kept job" }), list,
      pv.droppedSplit ? el("p", { class: "cc-dialog-note", text: `The duplicate's own invoice split (${pv.droppedSplit.dup}) is dropped. The kept job's split (${pv.droppedSplit.keep}) is used.` }) : null,
      clash,
      el("p", { class: "jm-warn", text: "The duplicate job is deleted once everything has moved. This cannot be undone." }),
      status, actions);
  }

  function openMerge(dup, keep) {
    const dlg = openDialog("Merge into another job");
    const goPick = () =>
      pickStep(dlg, dup, (item) => mergeStep(dlg, dup, item, goPick), {
        title: `Merge ‘${dup.name}’ into another job`,
        note: "Pick the job to keep. This job (the duplicate) is deleted after everything on it moves across.",
        placeholder: "Search by name, job number, client or address",
        picker: { kind: "jobs", exclude: dup.id },
      });
    if (keep) mergeStep(dlg, dup, keep, null);
    else goPick();
    return dlg;
  }

  // ---- Link to Joinr quote ----
  function quoteFacts(q) {
    return el("div", { class: "jm-job" },
      el("span", { class: "jm-jobname" }, el("span", { class: "jm-no", text: (q.quoteNumber || "Quote") + " " }), document.createTextNode(q.label || q.siteAddress || q.clientName || "")),
      [q.clientName, q.siteAddress].filter(Boolean).length ? el("span", { class: "jm-sub", text: [q.clientName, q.siteAddress].filter(Boolean).join(" · ") }) : null,
      el("span", { class: "jm-sub", text: "Joinr status: " + (q.joinrStatus || "") }));
  }

  function linkConfirm(dlg, job, quote, back) {
    const status = el("p", { class: "cc-dialog-error", role: "alert" });
    const cancel = el("button", { type: "button", class: "hs-btn", text: "Cancel" });
    cancel.addEventListener("click", () => dlg.close());
    const actions = el("div", { class: "cc-dialog-actions" });
    if (back) {
      const b = el("button", { type: "button", class: "hs-btn hs-btn-quiet", text: "Back" });
      b.addEventListener("click", back);
      actions.append(b);
    }
    const yes = el("button", { type: "button", class: "hs-btn hs-btn-primary", text: "Link to this quote" });
    yes.addEventListener("click", async () => {
      yes.disabled = true;
      status.textContent = "";
      try {
        await api(`/api/job-records/${job.id}/link-quote`, { method: "POST", body: JSON.stringify({ quoteId: quote.id }) });
        dlg.close();
        window.JobMerge.afterLink(job);
      } catch (e) {
        status.textContent = e.message;
        yes.disabled = false;
      }
    });
    actions.append(cancel, yes);
    const won = quote.joinrStatus === "won";
    form(dlg, "Link to Joinr quote",
      "The job takes the quote's number and Joinr link, and its empty client, site and value are filled. " +
        (won ? "This quote is already won, so the full quote and materials come across if it is waiting in the inbox." : "When the quote is won, Crosscuts joins it to this job instead of making a second one."),
      el("div", { class: "jm-pair" },
        el("div", { class: "jm-side" }, el("span", { class: "jm-label", text: "Job" }), jobFacts(job)),
        el("div", { class: "jm-side" }, el("span", { class: "jm-label", text: "Joinr quote" }), quoteFacts(quote))),
      status, actions);
  }

  function openLink(job, quote) {
    const dlg = openDialog("Link to Joinr quote");
    const goPick = () =>
      pickStep(dlg, job, (item) => linkConfirm(dlg, job, item, goPick), {
        title: `Link ‘${job.name}’ to a Joinr quote`,
        note: "Search sent and won quotes by number, client or address.",
        placeholder: "Search quotes by number, client or address",
        picker: { kind: "quotes", won: true },
      });
    if (quote) linkConfirm(dlg, job, quote, null);
    else goPick();
    return dlg;
  }

  // ---- the block on the job page ----
  async function jobPageBlock() {
    const box = document.getElementById("jobMerge");
    const id = Number(new URLSearchParams(location.search).get("id"));
    if (!box || !Number.isInteger(id) || id <= 0) return;
    let job;
    async function render() {
      try { job = await api("/api/job-records/" + id); } catch (e) { box.hidden = true; return; }
      if (!can("jobs.edit")) { box.hidden = true; return; }
      const parts = [el("h2", { class: "ov-h", text: "Merge and link" })];
      const row = el("div", { class: "jm-actions" });
      const merge = el("button", { type: "button", class: "hs-btn", text: "Merge into another job" });
      merge.addEventListener("click", () => openMerge(job, null));
      row.append(merge);
      if (!job.externalRef) {
        const link = el("button", { type: "button", class: "hs-btn", text: "Link to Joinr quote" });
        link.addEventListener("click", () => openLink(job, null));
        row.append(link);
      }
      parts.push(el("p", { class: "muted jm-hint", text: "Typed the same job twice, or a job that is also a Joinr quote? Merge this job into the real one, or link it to its quote." }), row);
      box.replaceChildren(...parts);
      box.hidden = false;
    }
    await render();
    document.addEventListener("cc:ready", render);
  }

  window.JobMerge = {
    openMerge,
    openLink,
    // Replaceable by a page that wants something other than a reload (jobs.js refreshes its list).
    afterMerge(done) { location.href = "/job.html?id=" + done.kept; },
    afterLink() { location.reload(); },
  };
  jobPageBlock();
})();
