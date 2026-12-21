// Changed in Joinr: choose the right version (0.2.65, docs/plans/joinr-choose-plan.md). The table on the job
// page's Quote tab: one Job / Joinr choice per difference (real radio inputs, starting on Joinr), All Joinr,
// All job and Save choices. GET/POST /api/job-records/:id/joinr/choices (jobs.edit); the value row needs
// jobs.value and is locked to Job without it (the server refuses it too). Text only, no icons.
//
//   window.JoinrChoose.table(host, {jobId, quoteNumber, onSaved(result)})  fills host with the table
//   window.JoinrChoose.load(jobId)                                       the GET, for the caller's own use
(function () {
  "use strict";

  const money = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" });
  let seq = 0;

  function el(tag, props, ...kids) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === "class") node.className = v;
      else if (k === "text") node.textContent = v;
      else if (v === true) node.setAttribute(k, "");
      else if (v !== false && v != null) node.setAttribute(k, v);
    }
    for (const kid of kids) if (kid != null) node.append(typeof kid === "string" ? document.createTextNode(kid) : kid);
    return node;
  }
  // "9 Dec" (this year) or "9 Dec 2025", Sydney time, from an ISO instant or YYYY-MM-DD.
  function day(s) {
    if (!s) return "";
    const d = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(s + "T00:00:00+10:00") : new Date(s);
    if (Number.isNaN(d.getTime())) return "";
    const opts = { timeZone: "Australia/Sydney", day: "numeric", month: "short" };
    const yr = (x) => new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Sydney", year: "numeric" }).format(x);
    if (yr(d) !== yr(new Date())) opts.year = "numeric";
    return new Intl.DateTimeFormat("en-AU", opts).format(d);
  }
  const rev = (n) => (n == null ? "an earlier revision" : "revision " + n);
  const lines = (n) => n + (n === 1 ? " line" : " lines");

  function load(jobId) {
    return api(`/api/job-records/${jobId}/joinr/choices`);
  }

  // One Job / Joinr switch: two radio inputs in a fieldset, keyboard accessible (arrow keys move between them).
  function seg(name, label, start, locked) {
    const box = el("fieldset", { class: "jc-seg" + (locked ? " jc-seg-locked" : "") }, el("legend", { class: "jc-sr", text: "Keep for " + label }));
    for (const [v, text] of [["job", "Job"], ["joinr", "Joinr"]]) {
      const input = el("input", { type: "radio", name, value: v, class: "jc-radio" });
      input.checked = v === start;
      if (locked) input.disabled = true;
      box.append(el("label", { class: "jc-opt" }, input, el("span", { text })));
    }
    return box;
  }

  function issuedText(d) {
    const parts = d.issued.map((inv) => {
      const no = inv.number ? " " + inv.number : "";
      const on = inv.contractValueCents != null ? " was issued on " + money.format(inv.contractValueCents / 100) : " was issued";
      const when = inv.issueDate ? " (" + day(inv.issueDate) + ")" : "";
      return `${inv.label}${no}${on}${when}`;
    });
    return parts.join("; ");
  }

  // Fills `host` with the table. Resolves once drawn (or with the error drawn).
  async function table(host, opts) {
    const mine = ++seq;
    host.replaceChildren(el("p", { class: "jc-p muted", text: "Loading the differences..." }));
    let d;
    try {
      d = await load(opts.jobId);
    } catch (e) {
      host.replaceChildren(el("p", { class: "jc-p jc-err", text: e.message }));
      return null;
    }
    if (mine !== seq) return null;
    draw(host, d, opts);
    return d;
  }

  function draw(host, d, opts) {
    const kids = [];
    const r = d.revision || {};
    if (r.different) {
      const won = r.wonAt ? " was won on " + day(r.wonAt) : " is won";
      const q = opts.quoteNumber ? " of " + opts.quoteNumber : "";
      kids.push(el("p", { class: "jc-p", text: `${r.to == null ? "A new revision" : "Revision " + r.to}${q}${won}. The job was built from ${rev(r.from)}.` }));
    }
    const rows = d.rows || [];
    const status = el("p", { class: "jc-status", role: "status" });
    const radios = [];
    if (!rows.length && !d.materials) {
      kids.push(el("p", { class: "jc-p muted", text: "Nothing on the job differs from Joinr." + (r.different ? ` Saving brings the job onto ${rev(r.to)}.` : "") }));
    } else {
      const tbl = el("table", { class: "jc-table" });
      tbl.append(el("thead", {}, el("tr", {}, ...["What", "This job", "Joinr now", "Keep"].map((t) => el("th", { scope: "col", text: t })))));
      const body = el("tbody");
      rows.forEach((row) => {
        const name = `jc-${d.jobId}-${row.field}`;
        if (row.locked) {
          const s = seg(name, row.label, "job", true);
          body.append(
            el(
              "tr",
              { class: "jc-locked" },
              el("th", { scope: "row", text: row.label }),
              el("td", { class: "muted", text: "Hidden" }),
              el("td", { class: "muted", text: "Hidden" }),
              el("td", {}, s, el("span", { class: "jc-ask", text: "Ask someone who can see prices" }))
            )
          );
          return;
        }
        const s = seg(name, row.label, "joinr", false);
        radios.push({ field: row.field, box: s });
        body.append(el("tr", {}, el("th", { scope: "row", text: row.label }), el("td", { text: row.job }), el("td", { class: "jc-new", text: row.joinr }), el("td", {}, s)));
      });
      let matSeg = null;
      if (d.materials) {
        const m = d.materials;
        matSeg = seg(`jc-${d.jobId}-materials`, "Materials list", "joinr", false);
        const jobText = lines(m.jobLines) + (m.editedLines ? ` (${m.editedLines} edited by hand)` : "");
        body.append(el("tr", {}, el("th", { scope: "row", text: "Materials list" }), el("td", { text: jobText }), el("td", { class: "jc-new", text: lines(m.joinrLines) }), el("td", {}, matSeg)));
      }
      tbl.append(body);
      kids.push(el("div", { class: "jc-wrap" }, tbl));
      const note = el("p", { class: "jc-note" });
      if (d.materials) note.append("Materials from Joinr: lines edited by hand are kept, new lines are added, lines Joinr dropped are marked \"No longer in Joinr\". Nothing is deleted. ");
      note.append("Invoices not yet issued follow the new value. ");
      if (d.issued && d.issued.length) note.append("Issued invoices never change: ", el("span", { class: "jc-issued", text: issuedText(d) + "." }));
      else note.append("Issued invoices never change.");
      kids.push(note);
      if (r.different) {
        kids.push(
          el("p", {
            class: "jc-note",
            text: `Taking Joinr for the value or the materials brings the job onto ${rev(r.to)} and lifts the hold on ordering and invoicing. Keeping them as the job leaves it on ${rev(r.from)}, still on hold.`,
          })
        );
      }
      radios.matSeg = matSeg;
    }

    const acts = el("div", { class: "jc-acts" });
    const all = (v) => {
      for (const x of radios) x.box.querySelector(`input[value="${v}"]`).checked = true;
      if (radios.matSeg) radios.matSeg.querySelector(`input[value="${v}"]`).checked = true;
    };
    if (radios.length || radios.matSeg) {
      const a = el("button", { type: "button", class: "hs-btn", text: "All Joinr" });
      const b = el("button", { type: "button", class: "hs-btn", text: "All job" });
      a.addEventListener("click", () => all("joinr"));
      b.addEventListener("click", () => all("job"));
      acts.append(a, b);
    }
    const save = el("button", { type: "button", class: "hs-btn hs-btn-primary", text: "Save choices" });
    acts.append(save);
    save.addEventListener("click", async () => {
      const take = radios.filter((x) => x.box.querySelector('input[value="joinr"]').checked).map((x) => x.field);
      const materials = radios.matSeg ? (radios.matSeg.querySelector('input[value="joinr"]').checked ? "joinr" : "job") : undefined;
      for (const b of acts.querySelectorAll("button")) b.disabled = true;
      status.className = "jc-status muted";
      status.textContent = "Saving...";
      let out;
      try {
        out = await api(`/api/job-records/${d.jobId}/joinr/choices`, { method: "POST", body: JSON.stringify({ token: d.token, take, materials }) });
      } catch (e) {
        status.className = "jc-status jc-err";
        status.textContent = e.message;
        for (const b of acts.querySelectorAll("button")) b.disabled = false;
        return;
      }
      if (opts.onSaved) opts.onSaved(out, d);
    });
    kids.push(acts, status);
    host.replaceChildren(...kids);
  }

  // The sentence the page shows after Save.
  function savedText(out, d) {
    const n = out.taken.length + (out.materials ? 1 : 0);
    const parts = [n ? `Saved: ${n} ${n === 1 ? "difference" : "differences"} taken from Joinr.` : "Saved: the job is kept as it was."];
    const r = (d && d.revision) || {};
    if (out.inStep) parts.push(`The job is now on ${rev(r.to)}; ordering and invoicing are open.`);
    else if (out.needsValue) parts.push(`The value also changed with ${rev(r.to)}: ask someone who can see prices to bring the job into step.`);
    else if (out.state && out.state.outOfStep && out.state.reason === "revision") parts.push(`The job stays on ${rev(r.from)}, so ordering and invoicing stay on hold.`);
    return parts.join(" ");
  }

  window.JoinrChoose = { table, load, savedText };
})();
