// The Projects dashboard under the Projects notes wall (/notes.html?dept=design; 0.2.0, Todd
// 2026-10-24; it was the separate Design/PM page, design.html). Shown only on dept=design and only
// to a user with design.view. (The New from Joinr and Benchtops tiles went in 0.2.24; Intake is its own
// section, intake.js.)
(function () {
  "use strict";
  // 0.2.32 (Todd, 2026-12-04): Projects message board hidden; the dashboard is on /projects.html only.
  if (location.pathname !== "/projects.html") return;
  if (!window.cc || !window.cc.ready) return;

  function get(url) {
    return fetch(url, { headers: { Accept: "application/json" } })
      .then(function (res) { return res.ok ? res.json() : null; })
      .catch(function () { return null; });
  }

  // Jobs in progress (My projects until 0.2.61; docs/plans/m23-contracts.md section 8): one line per job the person is
  // project manager of, or everyone's for an administrator. Text only.
  var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  var STAGE = { won: "Won", projects: "Projects", ordering: "Ordering", ready_to_cut: "Ready to cut", on_board: "On board" };
  function day(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || "");
    return m ? Number(m[3]) + " " + MONTHS[Number(m[2]) - 1] + " " + m[1] : "";
  }
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  // The step marks in words, by their letter; the full name stays on hover.
  var STEP_WORD = { D: "Drawn", CM: "Measured", N: "Nested", O: "List" };
  var showAll = false;
  var loadSeq = 0; // the newest list request wins
  var closed = {}; // job id -> {job, index, action, closeoutId}: closed on this page, Undo still offered

  // ---- Close out (0.2.47, docs/plans/projects-closeout-plan.md) ----
  var COPY = {
    cancel: {
      title: function (n) { return "Cancel " + n + "?"; },
      lead: "The customer has pulled out. The job is marked Cancelled and leaves this list. The record, orders, invoices and files stay.",
      keep: "Keep job", go: "Cancel job", cls: "hs-btn hs-btn-stop", state: "Cancelled",
    },
    complete: {
      title: function (n) { return "Mark " + n + " complete?"; },
      lead: "The work is finished. The job moves to Complete and leaves this list.",
      keep: "Not yet", go: "Mark complete", cls: "hs-btn hs-btn-primary", state: "Complete",
    },
    archive: {
      title: function (n) { return "Archive " + n + "?"; },
      lead: "Put it away. The job is hidden from lists, the board job picker and Orders. Nothing is cancelled or deleted.",
      keep: "Keep job", go: "Archive job", cls: "hs-btn hs-btn-primary", state: "Archived",
    },
  };
  var BUTTONS = [["cancel", "Cancel job", "hs-btn hs-btn-stop"], ["complete", "Complete", "hs-btn"], ["archive", "Archive", "hs-btn"]];

  function closeCell(j, done, d, tr) {
    var c = j.closeout;
    if (!done && (!c || !(c.cancel.ok || c.complete.ok || c.archive.ok))) return null;
    var td = el("td", "co-col");
    var box = el("div", "co-acts");
    if (done) {
      box.append(el("span", "co-state", COPY[done.action].state));
      var u = el("button", "hs-btn co-undo", "Undo");
      u.type = "button";
      u.addEventListener("click", function () { undoClose(j, done, td, u); });
      box.append(u);
    } else {
      BUTTONS.forEach(function (b) {
        var a = c[b[0]];
        var btn = el("button", b[2], b[1]);
        btn.type = "button";
        if (a.ok) btn.addEventListener("click", function () { askClose(j, b[0], td, tr); });
        else { btn.disabled = true; btn.title = a.why || ""; }
        box.append(btn);
      });
    }
    td.append(box);
    return td;
  }

  function note(td, text) {
    var m = td.querySelector(".co-msg");
    if (!m) { m = el("span", "co-msg"); m.setAttribute("role", "status"); td.append(m); }
    m.textContent = text;
  }

  function undoClose(j, done, td, btn) {
    btn.disabled = true;
    api("/api/job-records/" + j.id + "/close/" + done.closeoutId + "/undo", { method: "POST", body: "{}" })
      .then(function () { delete closed[j.id]; loadMine(); })
      .catch(function (e) { btn.disabled = false; note(td, e.message); });
  }

  function askClose(j, action, td) {
    var c = COPY[action];
    var dlg = document.createElement("dialog");
    dlg.className = "cc-dialog co-dlg";
    dlg.setAttribute("aria-label", c.title(j.name));
    var form = el("div", "cc-dialog-form");
    form.append(el("h2", "cc-dialog-title", c.title(j.name)), el("p", "co-lead", c.lead));
    var warn = el("div");
    form.append(warn);
    var reason = null;
    if (action === "cancel") {
      var fld = el("label", "cc-field");
      fld.append(el("span", "cc-field-label", "Reason (optional, shown with Cancelled)"));
      reason = el("input", "hs-input co-text");
      reason.type = "text"; reason.maxLength = 300;
      fld.append(reason);
      form.append(fld);
    }
    var err = el("p", "cc-dialog-error"); err.setAttribute("role", "alert");
    var keep = el("button", "hs-btn", c.keep); keep.type = "button";
    var go = el("button", c.cls, c.go); go.type = "button"; go.disabled = true;
    var acts = el("div", "cc-dialog-actions"); acts.append(keep, go);
    form.append(el("p", "co-hint", "You can undo this from the list straight afterwards."), err, acts);
    dlg.append(form);
    document.body.append(dlg);
    dlg.addEventListener("close", function () { dlg.remove(); });
    dlg.addEventListener("mousedown", function (e) { if (e.target === dlg) dlg.close(); });
    keep.addEventListener("click", function () { dlg.close(); });
    dlg.showModal();
    get("/api/job-records/" + j.id + "/close-preview?action=" + action).then(function (p) {
      if (!p) { err.textContent = "Could not check this job. Try again."; return; }
      if (!p.allowed) { err.textContent = p.why || "This can't be done now."; return; }
      if (p.warnings.length) {
        var box = el("div", "co-warn");
        box.append(el("h3", null, "Before you confirm"));
        var ul = el("ul");
        p.warnings.forEach(function (w) { ul.append(el("li", null, w)); });
        box.append(ul);
        warn.append(box);
      } else {
        warn.append(el("p", "co-clean", "Nothing is waiting on this job: no unpaid invoices, no board days, no open orders."));
      }
      go.disabled = false;
      go.focus();
    });
    go.addEventListener("click", function () {
      go.disabled = true; keep.disabled = true;
      var idx = Array.prototype.indexOf.call(document.getElementById("pjMineRows").children, td.parentNode);
      api("/api/job-records/" + j.id + "/close", { method: "POST", body: JSON.stringify({ action: action, reason: reason ? reason.value : undefined }) })
        .then(function (r) {
          closed[j.id] = { job: j, index: idx < 0 ? 0 : idx, action: action, closeoutId: r.closeoutId };
          dlg.close();
          loadMine();
        })
        .catch(function (e) { err.textContent = e.message; keep.disabled = false; go.disabled = false; });
    });
  }
  function loadMine() {
    var status = document.getElementById("pjMineStatus");
    var table = document.querySelector("#pjMine .pj-mine");
    var mine = ++loadSeq;
    get("/api/my-projects" + (showAll ? "?all=1" : "")).then(function (d) {
      if (mine !== loadSeq) return;
      if (!d || !Array.isArray(d.jobs)) {
        status.textContent = "The jobs could not be loaded. Reload the page to try again.";
        table.hidden = true;
        return;
      }
      document.getElementById("pjMineWho").hidden = !d.canAll;
      // Without the switch the list only ever holds your own, so the heading says whose they are.
      document.getElementById("pjMineH").textContent = d.canAll ? "Jobs in progress" : "My jobs in progress";
      document.querySelector("#pjMine .pj-mine-owner").hidden = !d.all;
      var rows = document.getElementById("pjMineRows");
      rows.replaceChildren();
      var jobs = d.jobs.slice();
      // 0.2.47: a job closed on this page stays in its place, muted, with an Undo, for the rest of the visit.
      Object.keys(closed).forEach(function (id) {
        if (jobs.some(function (x) { return String(x.id) === id; })) { delete closed[id]; return; }
        jobs.splice(Math.min(closed[id].index, jobs.length), 0, closed[id].job);
      });
      var anyClose = false;
      jobs.forEach(function (j) {
        var tr = document.createElement("tr");
        var name = el("td");
        var a = el("a", null, j.name);
        a.href = "/job.html?id=" + j.id + "#tab-overview";
        name.append(a, el("span", "pj-sub", (STAGE[j.pipelineStage] || j.pipelineStage) + (j.clientName ? " · " + j.clientName : "")));
        // 0.2.4: open issues raised from the shift page.
        if (j.openIssues) {
          var iss = el("a", "pj-issue", j.openIssues + (j.openIssues === 1 ? " open issue" : " open issues"));
          iss.href = "/job.html?id=" + j.id + "#issues";
          name.append(iss);
        }
        tr.append(name);
        if (d.all) tr.append(el("td", null, j.owner ? j.owner.name : ""));
        var marks = el("td");
        var steps = el("div", "pj-steps");
        var next = j.marks.filter(function (m) { return !m.done; })[0];
        j.marks.forEach(function (m) {
          var s = el("span", "pj-step" + (m.done ? " pj-step-done" : m === next ? " pj-step-next" : ""), STEP_WORD[m.mark] || m.label);
          s.title = m.label + (m.done ? ": done" : m === next ? ": next" : ": not yet");
          steps.append(s);
        });
        marks.append(steps);
        // Job % complete (look C, jobprogress.js), under the step marks.
        var pct = window.JobProgress ? window.JobProgress.pips(j) : null;
        if (pct) { var pbox = el("div", "pj-pct"); pbox.append(pct); marks.append(pbox); }
        tr.append(marks);
        var req = el("td", null, j.requestedInstallDate ? day(j.requestedInstallDate) : "Not set");
        if (j.promisedInstallDate) req.append(el("span", "pj-sub", "Promised " + day(j.promisedInstallDate)));
        tr.append(req);
        var o = j.ordering;
        var ord = el("td", null, o ? (o.total ? o.ordered + " of " + o.total + " ordered" : "No order lines") : "");
        if (o && o.latestEta) ord.append(el("span", "pj-sub", "Latest ETA " + day(o.latestEta)));
        // The order list's revision (its own column until 0.2.61).
        ord.append(el("span", "pj-sub", j.revision ? "Order list " + j.revision + (j.revisionChanged ? " (changed)" : "") : "Order list not sent yet"));
        tr.append(ord);
        var mine = j.pipelineStage === "won" || j.pipelineStage === "projects";
        tr.append(el("td", mine ? "pj-wait" : null, j.waitingOn));
        var done = closed[j.id];
        if (done) tr.className = "co-closed";
        var cell = closeCell(j, done, d, tr);
        if (cell) { tr.append(cell); anyClose = true; }
        rows.append(tr);
      });
      var th = document.getElementById("pjCloseTh");
      th.hidden = !anyClose;
      if (!anyClose) rows.querySelectorAll("td.co-col").forEach(function (c) { c.remove(); });
      table.hidden = !jobs.length;
      status.textContent = jobs.length ? "" : d.all ? "No job with a project manager is in progress." : "You are not the project manager of any job in progress.";
    });
  }

  window.cc.ready.then(function () {
    if (!window.cc.can("design.view")) return;
    document.getElementById("pjMine").hidden = false;
    var only = document.getElementById("pjMineOnly"), all = document.getElementById("pjMineAll");
    function show(everyone) {
      if (showAll === everyone) return;
      showAll = everyone;
      only.setAttribute("aria-pressed", String(!everyone));
      all.setAttribute("aria-pressed", String(everyone));
      loadMine();
    }
    only.addEventListener("click", function () { show(false); });
    all.addEventListener("click", function () { show(true); });
    loadMine();
  });
})();
