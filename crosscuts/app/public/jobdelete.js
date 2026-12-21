// Delete a job (0.2.63, docs/plans/job-delete-plan.md): the "Delete job..." line in the job page's More
// menu, admins only, and its two dialogs. "Delete J... ?" when nothing is attached; "can't be deleted",
// listing what the job has, with Archive (the Projects close-out, lib/jobclose.js), Merge into... (jobmerge.js)
// and Close, when something is. The server decides (GET /api/job-records/:id/delete-check) and checks
// again on the delete. Loaded by job.html after jobmerge.js. Needs api() from shared.js.
(function () {
  "use strict";

  function el(tag, props, ...kids) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === "class") node.className = v;
      else if (k === "text") node.textContent = v;
      else if (v !== false && v != null) node.setAttribute(k, v);
    }
    for (const kid of kids) if (kid != null) node.append(kid);
    return node;
  }
  const can = (key) => (window.cc && typeof window.cc.can === "function" ? !!window.cc.can(key) : false);
  const btn = (text, cls, run) => {
    const b = el("button", { type: "button", class: "hs-btn" + (cls ? " " + cls : ""), text });
    b.addEventListener("click", run);
    return b;
  };
  const label = (job) => [job.jobNumber, job.name].filter(Boolean).join(" ");
  const line = (x) => `${x.count} ${x.what}`;

  function openDialog() {
    const dlg = el("dialog", { class: "cc-dialog jm-dialog jx-dialog", "aria-label": "Delete job" });
    document.body.append(dlg);
    dlg.addEventListener("close", () => dlg.remove());
    dlg.addEventListener("mousedown", (e) => { if (e.target === dlg) dlg.close(); });
    dlg.showModal();
    return dlg;
  }
  function form(dlg, title, ...kids) {
    dlg.replaceChildren(el("div", { class: "cc-dialog-form" }, el("h2", { class: "cc-dialog-title", text: title }), ...kids));
  }

  function canDeleteStep(dlg, c) {
    const err = el("p", { class: "cc-dialog-error", role: "alert" });
    const cancel = btn("Cancel", "", () => dlg.close());
    const yes = btn("Delete job", "hs-btn-stop", async () => {
      yes.disabled = true;
      cancel.disabled = true;
      err.textContent = "";
      try {
        const out = await api("/api/job-records/" + c.job.id, { method: "DELETE" });
        const d = out.deleted || c.job;
        try { sessionStorage.setItem("cc.jobs.deleted", "Deleted " + label(d)); } catch (e) { /* the notice is a nicety */ }
        location.href = "/jobs.html?deleted=1";
      } catch (e) {
        if (e.status === 409 && e.body && Array.isArray(e.body.attached)) return cantDeleteStep(dlg, { ...c, attached: e.body.attached });
        err.textContent = e.message;
        yes.disabled = false;
        cancel.disabled = false;
      }
    });
    form(dlg, `Delete ${label(c.job)}?`,
      el("p", { class: "jx-lead", text: "It has nothing attached. Deleting can't be undone; the audit log keeps a record of the job's details." }),
      c.goes.length ? el("p", { class: "jx-muted", text: `Its ${c.goes.map(line).join(", ")} ${c.goes.length === 1 && c.goes[0].count === 1 ? "goes" : "go"} with it.` }) : null,
      err,
      el("div", { class: "cc-dialog-actions" }, cancel, yes));
    yes.focus();
  }

  function cantDeleteStep(dlg, c) {
    const list = el("ul", { class: "jx-list" }, ...c.attached.map((x) => el("li", { text: line(x) })));
    const acts = el("div", { class: "cc-dialog-actions" });
    const archived = c.job.archived || c.job.stage === "archived";
    if (!archived) acts.append(btn("Archive", "", () => archiveStep(dlg, c)));
    if (can("jobs.edit") && window.JobMerge) {
      acts.append(btn("Merge into...", "", () => {
        dlg.close();
        window.JobMerge.openMerge({ id: c.job.id, name: c.job.name, jobNumber: c.job.jobNumber }, null);
      }));
    }
    const close = btn("Close", "", () => dlg.close());
    acts.append(close);
    form(dlg, `${label(c.job)} can't be deleted`,
      el("p", { class: "jx-has", text: "It has:" }), list,
      el("p", { class: "jx-lead" },
        archived ? "It is already archived. " : "If it is finished with, ", archived ? null : el("b", { text: "Archive" }), archived ? null : " it. ",
        "If it is a duplicate, ", el("b", { text: "Merge" }), " it into the right job."),
      acts);
    close.focus();
  }

  // Archive: the Projects list's close-out action (POST /:id/close {action: "archive"}), which rechecks who
  // may archive this job and lists what archiving changes first.
  async function archiveStep(dlg, c) {
    const err = el("p", { class: "cc-dialog-error", role: "alert" });
    const back = btn("Back", "hs-btn-quiet", () => cantDeleteStep(dlg, c));
    const go = btn("Archive job", "", async () => {
      go.disabled = true;
      err.textContent = "";
      try {
        await api("/api/job-records/" + c.job.id + "/close", { method: "POST", body: JSON.stringify({ action: "archive" }) });
        location.reload();
      } catch (e) {
        err.textContent = e.message;
        go.disabled = false;
      }
    });
    go.disabled = true;
    const warn = el("div");
    form(dlg, `Archive ${label(c.job)}?`, el("p", { class: "jx-lead", text: "Checking…" }), warn, err, el("div", { class: "cc-dialog-actions" }, back, go));
    let p;
    try {
      p = await api("/api/job-records/" + c.job.id + "/close-preview?action=archive");
    } catch (e) {
      err.textContent = e.message;
      return;
    }
    dlg.querySelector(".jx-lead").textContent = "It leaves the live lists and the board's job picker. You can undo it from the Projects list straight afterwards.";
    if (!p.allowed) {
      err.textContent = p.why || "This job can't be archived now.";
      return;
    }
    if (p.warnings && p.warnings.length) {
      warn.append(el("p", { class: "jx-has", text: "Before you confirm" }), el("ul", { class: "jx-list" }, ...p.warnings.map((w) => el("li", { text: w }))));
    }
    go.disabled = false;
    go.focus();
  }

  async function open(id) {
    const dlg = openDialog();
    const err = el("p", { class: "cc-dialog-error", role: "alert" });
    form(dlg, "Delete job", el("p", { class: "jx-lead", text: "Checking what the job has…" }), err);
    let c;
    try {
      c = await api(`/api/job-records/${id}/delete-check`);
    } catch (e) {
      err.textContent = e.message;
      form(dlg, "Delete job", err, el("div", { class: "cc-dialog-actions" }, btn("Close", "", () => dlg.close())));
      return;
    }
    if (c.canDelete) canDeleteStep(dlg, c);
    else cantDeleteStep(dlg, c);
  }

  // ---- the line in the job page's More menu ----
  function menuLine() {
    const box = document.getElementById("jobDelete");
    const id = Number(new URLSearchParams(location.search).get("id"));
    if (!box || !Number.isInteger(id) || id <= 0) return;
    function render() {
      if (!can("users.admin")) {
        box.hidden = true;
        box.replaceChildren();
        return;
      }
      const b = el("button", { type: "button", class: "jo-mi jo-mi-stop jx-mi", text: "Delete job..." });
      b.addEventListener("click", () => {
        if (window.JobTabs) window.JobTabs.closeMenu();
        open(id);
      });
      box.replaceChildren(b, el("span", { class: "jx-hint", text: "Admins only. Jobs with nothing attached." }));
      box.hidden = false;
    }
    render();
    document.addEventListener("cc:ready", render);
  }

  window.JobDelete = { open };
  menuLine();
})();
