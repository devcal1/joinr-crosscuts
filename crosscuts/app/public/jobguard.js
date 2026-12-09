// The Joinr revision guard on the job page (0.2.42, docs/plans/joinr-revision-guard-plan.md). Fills
// <div id="joinrGuard"> at the top of the job page while the job is out of step with Joinr: a
// different revision is won, or the quote isn't won any more. Mark reviewed doesn't hide it; only
// bringing the job into step does. Use revision N (jobs.edit; jobs.value when the value changes)
// and Go ahead anyway (users.admin, with a typed reason) are the two ways out. Text only.
// window.JobGuard.useRevision(btn) is also called by the From Joinr section's button (job.js).
(function () {
  "use strict";

  const box = document.getElementById("joinrGuard");
  const jobId = Number(new URLSearchParams(location.search).get("id"));
  if (!box || !Number.isInteger(jobId) || jobId <= 0) return;

  const REASON_MAX = 300;
  const money = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" });

  function can(key) {
    return window.cc && typeof window.cc.can === "function" ? !!window.cc.can(key) : false;
  }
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
  // "9 Dec" (this year) or "9 Dec 2025", in Sydney time, from an ISO instant or a YYYY-MM-DD date.
  function day(s) {
    if (!s) return "";
    const d = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(s + "T00:00:00+10:00") : new Date(s);
    if (Number.isNaN(d.getTime())) return "";
    const y = new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Sydney", year: "numeric" }).format(d);
    const now = new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Sydney", year: "numeric" }).format(new Date());
    const opts = { timeZone: "Australia/Sydney", day: "numeric", month: "short" };
    if (y !== now) opts.year = "numeric";
    return new Intl.DateTimeFormat("en-AU", opts).format(d);
  }
  const rev = (n) => (n == null ? "the new revision" : "revision " + n);
  const Rev = (n) => (n == null ? "The new revision" : "Revision " + n);

  // A modal on the shell's cc-dialog frame; resolves with what `run` returned, or null when closed.
  function dialog(title, buildBody, yesLabel, yesClass, run) {
    return new Promise((resolve) => {
      let result = null;
      const dlg = el("dialog", { class: "cc-dialog jo-dialog jg-dialog", "aria-label": title });
      const err = el("p", { class: "cc-dialog-error", role: "alert" });
      const keep = el("button", { type: "button", class: "hs-btn", text: "Cancel" });
      const yes = el("button", { type: "submit", class: yesClass, text: yesLabel });
      const form = el("form", { class: "cc-dialog-form", method: "dialog" }, el("h2", { class: "cc-dialog-title", text: title }));
      buildBody(form);
      form.append(err, el("div", { class: "cc-dialog-actions" }, keep, yes));
      dlg.append(form);
      document.body.append(dlg);
      keep.addEventListener("click", () => dlg.close());
      dlg.addEventListener("close", () => {
        dlg.remove();
        resolve(result);
      });
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        err.textContent = "";
        yes.disabled = true;
        keep.disabled = true;
        try {
          result = await run(form);
          dlg.close();
        } catch (ex) {
          err.textContent = (ex && ex.message) || "That didn't work. Try again.";
          yes.disabled = false;
          keep.disabled = false;
        }
      });
      dlg.showModal();
      yes.focus();
    });
  }

  async function useRevision(btn) {
    if (btn) btn.disabled = true;
    let p;
    try {
      p = await api(`/api/job-records/${jobId}/joinr/use-revision`);
    } catch (e) {
      if (btn) btn.disabled = false;
      say(e.message);
      return;
    }
    if (btn) btn.disabled = false;
    if (!p.available) {
      say("This job is already in step with Joinr.");
      render();
      return;
    }
    if (p.needsValue) {
      say(`The job value changes with ${rev(p.toRevision)}. Ask someone who can see prices to use it.`);
      return;
    }
    const done = await dialog(
      `Use ${rev(p.toRevision)}?`,
      (form) => {
        const ul = el("ul", { class: "jg-list" });
        if (p.valueChanges && p.newValueCents != null) {
          const old = p.oldValueCents == null ? "empty" : money.format(p.oldValueCents / 100);
          ul.append(el("li", { text: `The job value becomes ${money.format(p.newValueCents / 100)} (now ${old}).` }));
        } else if (p.valueChanges === false) {
          ul.append(el("li", { text: "The job value stays as it is (the revision has the same value)." }));
        }
        ul.append(
          el("li", { text: "Materials update from the revision: lines someone edited are kept, lines the new quote dropped are marked No longer in Joinr, nothing is deleted." }),
          el("li", { text: "Drawers refresh the same way. Invoices not yet issued use the new value." })
        );
        form.append(
          el("p", { class: "cc-dialog-note", text: `This job was built from ${p.fromRevision == null ? "an earlier revision" : rev(p.fromRevision)}. Client, site, phone and email aren't changed.` }),
          ul
        );
        if (p.issued && p.issued.length) {
          const box = el("div", { class: "jg-issued" }, el("p", { class: "jg-issued-h", text: "Already issued: not changed" }));
          for (const inv of p.issued) {
            const on = inv.issueDate ? ` was issued on ${day(inv.issueDate)}` : " was issued";
            const val = inv.contractValueCents != null ? ` on the old value ${money.format(inv.contractValueCents / 100)}` : " on the old value";
            box.append(el("p", { class: "jg-issued-p", text: `${inv.label} ${inv.number || ""}${on}${val}.`.replace(/\s+/g, " ") }));
          }
          box.append(el("p", { class: "jg-issued-p muted", text: "Accounts credit or adjust it by hand." }));
          form.append(box);
        }
      },
      `Use ${rev(p.toRevision)}`,
      "hs-btn hs-btn-check",
      () => api(`/api/job-records/${jobId}/joinr/use-revision`, { method: "POST", body: JSON.stringify({ quoteId: p.toQuoteId }) })
    );
    if (done) location.reload();
  }

  async function goAhead() {
    const done = await dialog(
      "Go ahead anyway?",
      (form) => {
        const id = "jgReason";
        form.append(
          el("p", { class: "cc-dialog-note", text: "Ordering and invoicing open for this job until Joinr changes it again. The reason goes in the audit log and on the banner." }),
          el(
            "label",
            { class: "cc-field", for: id },
            el("span", { class: "cc-field-label", text: "Reason" }),
            el("textarea", { id, class: "hs-input", rows: "3", maxlength: String(REASON_MAX), required: true })
          )
        );
      },
      "Go ahead anyway",
      "hs-btn hs-btn-check",
      (form) => {
        const reason = form.querySelector("textarea").value.trim();
        if (!reason) throw new Error("Type a reason for going ahead.");
        return api(`/api/job-records/${jobId}/joinr/override`, { method: "POST", body: JSON.stringify({ reason }) });
      }
    );
    if (done) location.reload();
  }

  let msgEl = null;
  function say(text) {
    if (msgEl) msgEl.textContent = text ? " " + text : "";
  }

  async function render() {
    let job;
    try {
      job = await api(`/api/job-records/${jobId}`);
    } catch (e) {
      return;
    }
    const s = job && job.joinrGuard;
    if (!s || !s.outOfStep) {
      box.hidden = true;
      box.replaceChildren();
      return;
    }
    const kids = [el("h3", { text: "Out of step with Joinr" })];
    if (s.reason === "revision") {
      const from = s.heldRevision == null || !s.heldQuoteId ? "an earlier revision" : rev(s.heldRevision);
      kids.push(
        el("p", { class: "jg-p", text: `${Rev(s.joinrRevision)} of the quote is won in Joinr. This job was built from ${from}: its value, Materials and drawers may be out of date.` })
      );
    } else if (s.joinrStatus === "cancelled") {
      // 0.2.42: Joinr's New revision cancels the won version until the new revision is won.
      kids.push(el("p", { class: "jg-p", text: "The quote was revised in Joinr (this version was cancelled). Win the new revision in Joinr (or reinstate this one), or move this job to Lost." }));
    } else {
      kids.push(el("p", { class: "jg-p", text: `The quote isn't won in Joinr (it's ${s.joinrStatus || "unknown"}). Mark the right revision won in Joinr, or move this job to Lost.` }));
    }
    if (s.override) {
      const who = s.override.name || "an admin";
      kids.push(el("p", { class: "jg-p jg-override", text: `Overridden by ${who} on ${day(s.override.at)}: ${s.override.reason}` }));
      kids.push(el("p", { class: "jg-p muted", text: "Ordering and invoicing are open until Joinr changes this quote again." }));
    } else {
      kids.push(el("p", { class: "jg-p muted", text: "Ordering and invoicing are stopped on this job until it is in step." }));
    }
    const acts = el("div", { class: "jg-acts" });
    if (s.reason === "revision" && can("jobs.edit")) {
      const b = el("button", { type: "button", class: "hs-btn hs-btn-check", text: `Use ${rev(s.joinrRevision)}` });
      b.addEventListener("click", () => useRevision(b));
      acts.append(b);
    }
    if (s.blocked && can("users.admin")) {
      const b = el("button", { type: "button", class: "hs-btn", text: "Go ahead anyway" });
      b.addEventListener("click", goAhead);
      acts.append(b);
    }
    msgEl = el("span", { class: "jg-msg", role: "status" });
    acts.append(msgEl);
    kids.push(acts);
    box.replaceChildren(...kids);
    box.hidden = false;
  }

  window.JobGuard = { useRevision, render };
  // Permissions come from the shell; render once it is ready (and again if it arrives late).
  if (window.cc && window.cc.ready) window.cc.ready.then(render, render);
  else render();
  document.addEventListener("cc:ready", render);
})();
