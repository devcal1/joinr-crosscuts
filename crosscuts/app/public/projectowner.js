// The job's project side (docs/plans/m22-project-jobs.md): one copy of GET /api/job-records/:id/project for
// the job page, and the project manager in its header: a picker for whoever may set it (jobs.edit with
// design.view, or users.admin), text for everyone else. The server checks every write again.
//
//   JobProject.data               the last answer, or null
//   JobProject.refresh()          asks again
//   JobProject.take(answer)       an answer to a write (it has no `can`, which stays as it was)
//   "cc:job-project" on document  after each of those; jobsteps.js and job.js redraw from it
(function () {
  "use strict";

  const box = document.getElementById("pjOwner");
  const jobId = Number(new URLSearchParams(location.search).get("id"));
  if (!box || !Number.isInteger(jobId) || jobId <= 0) return;

  let owners = null;
  let drawn = ""; // what the header shows, so a refresh elsewhere on the page leaves an open picker alone
  let seq = 0;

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

  function chip(o) {
    if (!o || o.hue == null || typeof hueColors !== "function") return null;
    const c = hueChip(o.hue);
    const n = el("span", { class: "pj-ownerchip", text: o.name, "aria-hidden": "true" });
    n.style.background = c.bg;
    n.style.color = c.fg;
    return n;
  }

  async function draw(force) {
    const p = window.JobProject.data;
    const now = JSON.stringify([p.job.owner, p.can.setOwner]);
    if (!force && now === drawn) return;
    drawn = now;
    const status = el("span", { class: "muted", role: "status" });
    const parts = [el("span", { class: "hs-label", text: "Project manager" })];
    if (p.can.setOwner) {
      if (!owners) {
        try {
          owners = (await api("/api/project-owners")).owners;
        } catch (e) {
          owners = [];
        }
      }
      const sel = el("select", { class: "hs-input", "aria-label": "Project manager" }, el("option", { value: "", text: "No project manager" }));
      for (const o of owners) sel.append(el("option", { value: String(o.id), text: o.name }));
      // A project manager who has since lost Projects access still shows, so the page doesn't drop them.
      if (p.job.owner && !owners.some((o) => o.id === p.job.owner.id)) {
        sel.append(el("option", { value: String(p.job.owner.id), text: p.job.owner.name }));
      }
      sel.value = p.job.owner ? String(p.job.owner.id) : "";
      sel.addEventListener("change", async () => {
        sel.disabled = true;
        try {
          take(await api(`/api/job-records/${jobId}/owner`, {
            method: "PUT",
            body: JSON.stringify({ ownerId: sel.value === "" ? null : Number(sel.value) }),
          }), true);
          // A Won job given a project manager moves to Projects.
          if (window.JobOverview) window.JobOverview.refresh();
        } catch (e) {
          status.textContent = e.message;
          sel.value = p.job.owner ? String(p.job.owner.id) : "";
          sel.disabled = false;
        }
      });
      parts.push(sel, chip(p.job.owner));
    } else {
      parts.push(el("span", { class: "jo-factv", text: p.job.owner ? p.job.owner.name : "No project manager" }), chip(p.job.owner));
    }
    parts.push(status);
    box.replaceChildren(...parts.filter(Boolean));
    box.hidden = false;
  }

  function take(next, force) {
    seq++; // an older answer still on its way must not undo this one
    const had = window.JobProject.data;
    window.JobProject.data = { ...next, can: next.can || (had && had.can) || {} };
    draw(force);
    document.dispatchEvent(new CustomEvent("cc:job-project"));
  }

  async function refresh() {
    const mine = ++seq;
    let p;
    try {
      p = await api(`/api/job-records/${jobId}/project`);
    } catch (e) {
      return; // the job page shows its own errors
    }
    if (mine === seq) take(p);
  }

  window.JobProject = { data: null, refresh, take };
  refresh();
})();
