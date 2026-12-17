// Accounts > MYOB catch-up (0.2.49, docs/plans/invoice-lanes-contracts.md section 5).
// Lists GET /api/invoices/catch-up grouped by job. For each part the person picks Already paid, Sent and unpaid
// or Not sent yet, fills in only what that needs, and saves it (POST /api/invoices/catch-up). A saved row stays
// on the page with its result and an Undo (POST /api/invoices/:id/undo-catch-up) until the page is reloaded.
// Nothing here emails anyone or moves a job. Everything is text content, never innerHTML.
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
  function money(c) {
    if (c == null) return "";
    const a = Math.abs(c);
    return (c < 0 ? "-" : "") + "$" + String(Math.floor(a / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (a % 100 ? "." + String(a % 100).padStart(2, "0") : "");
  }
  const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  function day(s) {
    if (!s) return "";
    const [y, m, d] = s.split("-").map(Number);
    return d + " " + MON[m - 1] + " " + y;
  }
  const pct = (p) => Number(Number(p).toFixed(2)) + "%";
  const dollars = (c) => (c == null ? "" : (c / 100).toFixed(2));
  function toCents(s) {
    const m = /^\$?\s*(\d[\d,]*)(?:\.(\d{1,2}))?$/.exec(String(s).trim());
    return m ? Number(m[1].replace(/,/g, "")) * 100 + Number((m[2] || "").padEnd(2, "0") || 0) : null;
  }
  const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney" }).format(new Date()); // YYYY-MM-DD

  const CHOICES = [
    { as: "paid", text: "Already paid", key: "p" },
    { as: "sent", text: "Sent and unpaid", key: "s" },
    { as: "not_sent", text: "Not sent yet", key: "n" },
  ];
  // The fields each answer needs (contract table, section 5). req = must be filled in.
  const FIELDS = {
    paid: [
      { k: "number", label: "Number", type: "text", req: false, w: "number" },
      { k: "issueDate", label: "Issued", type: "date", req: true },
      { k: "paidDate", label: "Paid", type: "date", req: true },
      { k: "amount", label: "Amount $", type: "text", req: true, w: "amount" },
    ],
    sent: [
      { k: "number", label: "Number", type: "text", req: true, w: "number" },
      { k: "issueDate", label: "Issued", type: "date", req: true },
      { k: "dueDate", label: "Due", type: "date", req: true },
      { k: "amount", label: "Amount $", type: "text", req: true, w: "amount" },
    ],
  };

  let rows = []; // one per part
  let stageLabel = {};
  let search = "";
  let focusJob = null;
  // Dates carry over from the last saved row, so a run of invoices from one day is typed once.
  const mem = (() => {
    try { return JSON.parse(sessionStorage.getItem("ccCatchupDates") || "{}"); } catch { return {}; }
  })();
  const remember = (k, v) => {
    if (!v) return;
    mem[k] = v;
    try { sessionStorage.setItem("ccCatchupDates", JSON.stringify(mem)); } catch {}
  };
  const lbl = (s) => stageLabel[s] || String(s || "").replace(/_/g, " ");

  async function load() {
    let list;
    try {
      list = await api("/api/invoices/catch-up");
    } catch (e) {
      $("count").textContent = "Could not load: " + e.message;
      return;
    }
    // Stage names are a nicety; the page works without them.
    try {
      const q = await api("/api/invoices/queue");
      stageLabel = Object.fromEntries(q.stages.map((s) => [s.value, s.label]));
    } catch {}
    rows = list.parts.map((p) => ({ part: p, choice: null, vals: { amount: dollars(p.suggestedCents) }, result: null, busy: false, error: "" }));
    render();
    if (focusJob != null) jumpToJob(focusJob);
  }

  const key = (r) => r.part.job.id + "-" + r.part.partNo;
  const isSaved = (r) => !!r.result;
  const hit = (r) => !search || (r.part.job.name + " " + (r.part.job.clientName || "") + " " + (r.part.job.jobNumber || "")).toLowerCase().includes(search);

  function counts() {
    const saved = rows.filter(isSaved).length;
    const left = rows.length - saved;
    $("count").textContent = rows.length
      ? `${left} of ${rows.length} parts left to go through${saved ? `, ${saved} saved this visit` : ""}.`
      : "Nothing to catch up. Every part is either raised here or not due yet.";
  }

  function render() {
    counts();
    const box = $("jobs");
    box.replaceChildren();
    const byJob = new Map();
    for (const r of rows.filter(hit)) {
      if (!byJob.has(r.part.job.id)) byJob.set(r.part.job.id, []);
      byJob.get(r.part.job.id).push(r);
    }
    for (const [id, list] of byJob) {
      const j = list[0].part.job;
      const sec = el("section", { class: "cu-job", id: "job-" + id });
      sec.append(
        el(
          "div",
          { class: "cu-jh" },
          el("a", { class: "cu-jn", href: "/job.html?id=" + id, text: j.name }),
          el("span", { class: "cu-sm", text: [j.jobNumber, j.clientName, lbl(j.stage), j.valueCents != null ? "Job value " + money(j.valueCents) + " inc GST" : "No job value yet"].filter(Boolean).join(" · ") })
        )
      );
      for (const r of list) sec.append(rowEl(r));
      box.append(sec);
    }
    if (rows.length && !byJob.size) box.append(el("p", { class: "cu-sm", text: "No match." }));
  }

  // Redraw one row in place and keep the rest of the page where it is.
  function redraw(r, focusSel) {
    const old = document.getElementById("row-" + key(r));
    const fresh = rowEl(r);
    if (old) old.replaceWith(fresh);
    counts();
    if (focusSel) {
      const t = fresh.querySelector(focusSel);
      if (t) t.focus();
    }
  }

  function rowEl(r) {
    const p = r.part;
    const row = el("div", { class: "cu-row" + (isSaved(r) ? " cu-saved" : ""), id: "row-" + key(r) });
    const name = el("div", { class: "cu-part" }, el("b", { text: `${p.label} ${pct(p.pct)}` }), el("span", { class: "cu-sm", text: p.suggestedCents != null ? "Suggested " + money(p.suggestedCents) : "Needs a job value, type the amount" }));
    const stateNote = p.state === "ready" && p.invoiceId ? "Raised here, not issued" : p.state === "needs_value" ? "Waiting for a job value" : `At ${lbl(p.readyStage)} or later, never raised`;
    name.append(el("span", { class: "cu-sm", text: stateNote }));
    row.append(name);

    if (isSaved(r)) {
      row.append(savedBody(r));
      return row;
    }

    // The answer: a radio group is one tab stop, and the arrow keys or P / S / N pick.
    const grp = el("div", { class: "cu-choice", role: "radiogroup", "aria-label": `What happened to ${p.label} for ${p.job.name}` });
    for (const c of CHOICES) {
      const id = `ch-${key(r)}-${c.as}`;
      const input = el("input", { type: "radio", name: "ch-" + key(r), id, value: c.as, class: "cu-radio" });
      input.checked = r.choice === c.as;
      input.addEventListener("change", () => choose(r, c.as));
      grp.append(input, el("label", { for: id, class: "hs-btn hs-btn-sm cu-opt", text: c.text }));
    }
    grp.addEventListener("keydown", (ev) => {
      const c = CHOICES.find((x) => x.key === ev.key.toLowerCase());
      if (c && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
        ev.preventDefault();
        choose(r, c.as);
      }
    });
    row.append(grp);

    const body = el("div", { class: "cu-body" });
    if (r.choice === "paid" || r.choice === "sent") {
      for (const f of FIELDS[r.choice]) {
        const id = `f-${key(r)}-${f.k}`;
        const input = el("input", {
          id,
          class: "hs-input cu-in" + (f.w ? " cu-in-" + f.w : ""),
          type: f.type,
          "aria-label": `${f.label} for ${p.label} of ${p.job.name}`,
          autocomplete: "off",
          max: f.type === "date" && f.k !== "dueDate" ? today() : null, // a due date may be in the future
          inputmode: f.k === "amount" ? "decimal" : null,
        });
        input.value = r.vals[f.k] || "";
        input.addEventListener("input", () => { r.vals[f.k] = input.value; });
        input.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); save(r); } });
        body.append(el("label", { class: "cu-f", for: id }, el("span", { class: "cu-fl", text: f.label + (f.req ? "" : " (optional)") }), input));
      }
    } else if (r.choice === "not_sent") {
      body.append(
        el("span", {
          class: "cu-sm",
          text: p.state === "ready" && p.invoiceId ? "Leaves it as it is. It stays ready to issue and send from the Invoices page." : p.state === "needs_value" ? "Raises it as a normal invoice that waits for the job value." : "Raises it as a normal invoice, ready to issue and send from the Invoices page.",
        })
      );
    } else {
      body.append(el("span", { class: "cu-sm", text: "Pick what MYOB did with it." }));
    }
    row.append(body);

    const act = el("div", { class: "cu-act" });
    const sb = el("button", { type: "button", class: "hs-btn hs-btn-sm hs-btn-primary cu-save", text: r.busy ? "Saving..." : "Save" });
    sb.disabled = !r.choice || r.busy;
    sb.addEventListener("click", () => save(r));
    act.append(sb);
    row.append(act);
    if (r.error) row.append(el("p", { class: "cu-err", role: "alert", text: r.error }));
    return row;
  }

  function choose(r, as) {
    r.choice = as;
    r.error = "";
    // Dates carry over from the last row, only into boxes still empty.
    if (as !== "not_sent") for (const f of FIELDS[as]) if (f.type === "date" && !r.vals[f.k] && mem[f.k]) r.vals[f.k] = mem[f.k];
    redraw(r, `.cu-radio[value="${as}"]`); // the radio keeps focus so the arrow keys still work
  }

  function buildBody(r) {
    const p = r.part;
    const v = r.vals;
    const base = { jobId: p.job.id, partNo: p.partNo, as: r.choice };
    if (r.choice === "not_sent") return base;
    const need = FIELDS[r.choice].filter((f) => f.req && !String(v[f.k] || "").trim());
    if (need.length) throw new Error("Fill in: " + need.map((f) => f.label.replace(" $", "").toLowerCase()).join(", ") + ".");
    const cents = toCents(v.amount);
    if (!(cents > 0)) throw new Error("Type the amount in dollars, for example 5000 or 5000.02.");
    const out = { ...base, issueDate: v.issueDate, amountCents: cents };
    if (String(v.number || "").trim()) out.number = String(v.number).trim();
    if (r.choice === "paid") out.paidDate = v.paidDate;
    else out.dueDate = v.dueDate;
    return out;
  }

  async function save(r) {
    if (r.busy || !r.choice) return;
    r.error = "";
    let body;
    try {
      body = buildBody(r);
    } catch (e) {
      r.error = e.message;
      redraw(r, ".cu-in");
      return;
    }
    r.busy = true;
    redraw(r);
    try {
      const out = await api("/api/invoices/catch-up", { method: "POST", body: JSON.stringify(body) });
      r.result = { as: r.choice, invoice: out.invoice, raised: out.raised };
      for (const k of ["issueDate", "paidDate", "dueDate"]) if (r.vals[k] && r.choice !== "not_sent") remember(k, r.vals[k]);
      r.busy = false;
      redraw(r);
      nextRow(r);
    } catch (e) {
      r.busy = false;
      r.error = e.message;
      redraw(r, ".cu-in");
    }
  }

  // After a save, the cursor goes to the answer group of the next part still to do.
  function nextRow(r) {
    const i = rows.indexOf(r);
    for (let k = i + 1; k < rows.length; k++) {
      if (isSaved(rows[k]) || !hit(rows[k])) continue;
      const t = document.querySelector("#row-" + key(rows[k]) + " .cu-radio");
      if (t) {
        t.focus({ preventScroll: true });
        t.closest(".cu-row").scrollIntoView({ block: "center", behavior: "smooth" });
      }
      return;
    }
  }

  function savedBody(r) {
    const { as, invoice, raised } = r.result;
    const bits = [];
    let head;
    if (as === "paid") {
      head = "Saved as already paid";
      bits.push(invoice.number, "issued " + day(invoice.issueDate), "paid " + day(invoice.paidDate), money(invoice.totalCents));
    } else if (as === "sent") {
      head = "Saved as sent and unpaid";
      bits.push(invoice.number, "issued " + day(invoice.issueDate), "due " + day(invoice.dueDate), money(invoice.totalCents));
    } else {
      head = raised ? "Raised as a normal invoice" : "Left as it is";
      bits.push(raised ? "ready to issue and send from the Invoices page" : "it stays ready to issue and send");
    }
    const wrap = el("div", { class: "cu-result" }, el("span", { class: "cu-ok", text: head }), el("span", { class: "cu-sm", text: bits.filter(Boolean).join(" · ") }));
    if (as !== "not_sent") {
      const err = el("span", { class: "cu-err", role: "alert" });
      const u = el("button", { type: "button", class: "hs-btn hs-btn-sm", text: "Undo" });
      u.addEventListener("click", async () => {
        u.disabled = true;
        err.textContent = "";
        try {
          await api(`/api/invoices/${invoice.id}/undo-catch-up`, { method: "POST", body: "{}" });
          r.result = null;
          r.part = { ...r.part, invoiceId: null, state: r.part.job.valueCents == null ? "needs_value" : "not_raised" }; // Undo deletes the row
          r.choice = as;
          toast("Undone. This part is back in the list.");
          redraw(r, ".cu-radio:checked");
        } catch (e) {
          err.textContent = e.message;
          u.disabled = false;
        }
      });
      wrap.append(u, err);
    }
    return wrap;
  }

  function jumpToJob(id) {
    const sec = document.getElementById("job-" + id);
    if (!sec) {
      $("count").textContent += ` Job ${id} has nothing to catch up.`;
      return;
    }
    sec.classList.add("cu-job-on");
    sec.scrollIntoView({ block: "start" });
    const first = sec.querySelector(".cu-radio");
    if (first) first.focus({ preventScroll: true });
  }

  async function boot() {
    if (window.cc && window.cc.ready) await window.cc.ready;
    const jid = Number(new URLSearchParams(location.search).get("job"));
    if (Number.isInteger(jid) && jid > 0) focusJob = jid;
    let timer = null;
    $("search").addEventListener("input", (ev) => {
      clearTimeout(timer);
      timer = setTimeout(() => { search = ev.target.value.trim().toLowerCase(); render(); }, 120);
    });
    load();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
