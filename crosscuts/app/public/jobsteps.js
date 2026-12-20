// The project manager's side of a job (0.2.61; it was the separate project page until then):
//   - Project steps on Overview: the Drawn, Check measured and Nested ticks, the order list, the check
//     measure bookings, and the quoted against the booked hours;
//   - Order lists sent, at the foot of Orders & materials: every revision with its print.
// Both redraw from JobProject (projectowner.js). `can` in that answer says what this person may do, and the
// server checks every write again. Page classes are js-.
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const jobId = Number(new URLSearchParams(location.search).get("id"));
  if (!$("steps") || !Number.isInteger(jobId) || jobId <= 0) return;

  const HOURS_PER_DAY = 8;
  const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const CLOSED = ["complete", "invoiced", "lost", "archived"];
  const STEPS = [["drawn", "Drawn"], ["check_measured", "Check measured"], ["nested", "Nested"]];

  let booking = false; // the check measure form is open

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
  const errText = (e) => (e instanceof TypeError ? "Couldn't reach the server. Reload to try again." : e.message);
  const plural = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;
  function say(id, msg, kind) {
    const n = $(id);
    n.textContent = msg || "";
    n.className = "jo-status " + (kind || "muted");
  }
  const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney" }).format(new Date());
  // An instant as its Sydney day: "3 Dec 2026".
  const fmtWhen = (iso) => fmtDay(new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney" }).format(new Date(iso)));
  function fmtDay(s, withDay) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || "");
    if (!m) return "";
    const wd = withDay ? DAYS[new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).getUTCDay()] + " " : "";
    return `${wd}${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}`;
  }
  function fmtTime(t) {
    const m = /^(\d{2}):(\d{2})$/.exec(t || "");
    return m ? `${((+m[1] + 11) % 12) + 1}:${m[2]} ${+m[1] < 12 ? "am" : "pm"}` : "";
  }
  const cmWhen = (c) => fmtDay(c.date, true) + (c.time ? ", " + fmtTime(c.time) : "");

  // ---- the four steps ------------------------------------------------------------------------------

  function stepBox(key, label, s, can) {
    const name = el("b", { text: label });
    if (!s) {
      if (!can) return el("div", { class: "js-step" }, name, el("span", { text: "Not yet" }));
      const b = el("button", { type: "button", class: "js-step", "aria-pressed": "false", "data-step": key }, name, el("span", { text: "Tick when done" }));
      b.addEventListener("click", () => saveStep(key, label, true, b));
      return b;
    }
    const facts = `Done ${fmtWhen(s.doneAt)}` + (s.doneBy && s.doneBy.name ? ` by ${s.doneBy.name}` : "");
    if (!can) return el("div", { class: "js-step is-done" }, name, el("span", { text: facts }));
    const b = el("button", { type: "button", class: "js-step is-done", "aria-pressed": "true", "data-step": key, title: "Untick " + label }, name, el("span", { text: facts }));
    b.addEventListener("click", () => {
      if (window.confirm(`Untick ${label}? It was ${facts.charAt(0).toLowerCase() + facts.slice(1)}.`)) saveStep(key, label, false, b);
    });
    return b;
  }

  // Order list ready is not a tick: it is a current revision with no change since.
  function orderBox(d) {
    const cur = d.orderList.current;
    const n = d.problems.length;
    let text = "Not sent yet";
    let cls = "";
    if (cur && !d.orderList.changed) {
      text = `Revision ${cur.revision} ` + (cur.sentAt ? `sent ${fmtWhen(cur.sentAt)}` : "finalised, not sent");
      cls = " is-done";
    } else if (cur) {
      text = `Changed since revision ${cur.revision}`;
      cls = " is-wait";
    } else if (n) {
      text = `${plural(n, "line")} to check`;
      cls = " is-wait";
    }
    const a = el("a", { class: "js-step" + cls, href: "#tab-orders" }, el("b", { text: "Order list" }), el("span", { text }));
    a.addEventListener("click", (ev) => {
      if (!window.JobTabs || ev.ctrlKey || ev.metaKey || ev.shiftKey) return;
      ev.preventDefault();
      window.JobTabs.open("orders");
      window.scrollTo(0, 0);
    });
    return a;
  }

  function measures(d) {
    const can = !!d.can.steps;
    const live = d.checkMeasures.filter((c) => c.status !== "cancelled");
    const out = live.map((c) => {
      const line = el(
        "div",
        { class: "js-line" },
        el("span", { class: "hs-label", text: "Check measure" }),
        el("span", { class: "js-v", text: cmWhen(c) + (c.host ? ", " + c.host : "") + (c.notes ? ". " + c.notes : "") }),
        el("span", { class: "hs-badge " + (c.status === "done" ? "hs-badge-teal" : "hs-badge-na"), text: c.status === "done" ? "Done" : "Booked" })
      );
      if (can && c.status === "booked") {
        const done = el("button", { class: "hs-btn hs-btn-sm", type: "button", text: "Mark done" });
        done.addEventListener("click", () => saveCm(c.id, { status: "done" }, done, "Check measure done, and Check measured ticked."));
        const cancel = el("button", { class: "hs-btn hs-btn-sm hs-btn-quiet", type: "button", text: "Cancel booking" });
        cancel.addEventListener("click", () => {
          if (window.confirm(`Cancel the check measure on ${cmWhen(c)}?`)) saveCm(c.id, { status: "cancelled" }, cancel, "Booking cancelled.");
        });
        line.append(el("span", { class: "js-acts" }, done, cancel));
      }
      return line;
    });
    if (!live.length) out.push(el("div", { class: "js-line" }, el("span", { class: "hs-label", text: "Check measure" }), el("span", { class: "muted", text: "None booked" })));
    if (can && !booking) {
      const b = el("button", { class: "hs-btn hs-btn-sm" + (live.length ? " hs-btn-quiet" : ""), type: "button", id: "cmOpen", text: live.length ? "Book another" : "Book check measure" });
      b.addEventListener("click", () => {
        booking = true;
        draw();
        $("cmDate").focus();
      });
      let acts = out[out.length - 1].querySelector(".js-acts");
      if (!acts) out[out.length - 1].append((acts = el("span", { class: "js-acts" })));
      acts.append(b);
    }
    return out;
  }

  // Quoted hours come from the Joinr quote. The board books people by the day, so the actual is person-days
  // on its manufacturing and installing rows.
  function hours(h) {
    const part = (label, min, b) => {
      const q = min == null ? null : Math.round((min / 60) * 10) / 10;
      const bits = [];
      if (q != null) bits.push(`${q} h quoted (about ${plural(Math.round((q / HOURS_PER_DAY) * 10) / 10, "day")})`);
      bits.push(`${plural(b.toDate, "day")} booked to date` + (b.ahead ? `, ${b.ahead} more ahead` : ""));
      return `${label}: ${bits.join(", ")}.`;
    };
    const m = h.booked.manufacturing;
    const i = h.booked.installing;
    const none = !m.toDate && !m.ahead && !i.toDate && !i.ahead;
    const quoted = h.quotedFactoryMin != null || h.quotedInstallMin != null;
    const v = el("span", { class: "js-v js-hours" });
    if (quoted || !none) v.append(el("span", { text: part("Factory", h.quotedFactoryMin, m) }), el("span", { text: part("Install", h.quotedInstallMin, i) }));
    const notes = [];
    if (!quoted) notes.push("No Joinr quote on this job, so no quoted hours.");
    if (none && !quoted) notes.push("Nothing booked on the board yet.");
    if (!none) notes.push(`Booked is people on the board, one day each (${HOURS_PER_DAY} hours).`);
    if (notes.length) v.append(el("span", { class: "muted", text: notes.join(" ") }));
    return el("div", { class: "js-line" }, el("span", { class: "hs-label", text: "Hours" }), v);
  }

  function drawSteps(d) {
    const can = !!d.can.steps;
    $("stepsCount").textContent = `${d.marks.filter((m) => m.done).length} of ${d.marks.length} done`;
    $("stepsBody").replaceChildren(...STEPS.map(([k, label]) => stepBox(k, label, d.steps[k], can)), orderBox(d));
    $("cmBody").replaceChildren(...measures(d));
    $("cmForm").hidden = !can || !booking;
    $("stepsHours").replaceChildren(hours(d.hours));
    $("steps").hidden = false;

    const cur = d.orderList.current;
    const stale = cur && cur.sentAt && d.orderList.changed;
    window.JobAttention.lines("list", stale ? [{ tab: "orders", text: `The order list changed since revision ${cur.revision} was sent` }] : []);
    const past = CLOSED.includes(d.job.stage) ? [] : d.checkMeasures.filter((c) => c.status === "booked" && c.date < today());
    window.JobAttention.lines("measure", past.map((c) => ({
      late: true,
      text: `Check measure was booked for ${cmWhen(c)}` + (can ? ": mark it done or cancel it" : ", and is not marked done"),
      label: "Project steps below",
    })));
  }

  async function write(run, okText, btn, where) {
    if (btn) btn.disabled = true;
    try {
      window.JobProject.take(await run());
      say(where, okText, "ok");
      return true;
    } catch (e) {
      say(where, errText(e), "err");
      if (btn) btn.disabled = false;
      return false;
    }
  }

  async function saveStep(step, label, done, btn) {
    const ok = await write(() => api(`/api/job-records/${jobId}/steps/${step}`, { method: "PUT", body: JSON.stringify({ done }) }),
      `${label} ${done ? "ticked" : "unticked"}.`, btn, "stepsStatus");
    const again = ok && document.querySelector(`[data-step="${step}"]`);
    if (again) again.focus();
  }

  const saveCm = (id, patch, btn, ok) =>
    write(() => api(`/api/check-measures/${id}`, { method: "PATCH", body: JSON.stringify(patch) }), ok, btn, "stepsStatus");

  async function book() {
    const date = $("cmDate");
    const time = $("cmTime");
    if (!date.value) {
      say("stepsStatus", "Choose a date for the check measure.", "err");
      date.focus();
      return;
    }
    if (time.validity.badInput) {
      say("stepsStatus", "The time is not finished: complete it or clear it.", "err");
      time.focus();
      return;
    }
    if ($("cmBook").disabled) return;
    const ok = await write(() => api(`/api/job-records/${jobId}/check-measures`, {
      method: "POST",
      body: JSON.stringify({ date: date.value, time: time.value || null, notes: $("cmNotes").value }),
    }), "Check measure booked. It shows on the Planner (Projects).", $("cmBook"), "stepsStatus");
    if (!ok) return;
    $("cmBook").disabled = false;
    closeBooking();
  }

  function closeBooking() {
    for (const id of ["cmDate", "cmTime", "cmNotes"]) $(id).value = "";
    booking = false;
    draw();
    const b = $("cmOpen");
    if (b) b.focus();
  }

  // ---- order lists sent ----------------------------------------------------------------------------

  function drawLists(d) {
    const o = d.orderList;
    const cur = o.current;
    $("olNote").textContent = o.revisions.length ? "" : "None yet. Each send makes revision A, B, C with a list to print.";
    const rows = o.revisions.slice().reverse().map((r) =>
      el(
        "tr",
        {},
        el("td", { class: "jo-strong", text: "Revision " + r.revision }),
        el("td", { text: plural(r.lineCount, "line") }),
        el("td", { text: fmtWhen(r.finalisedAt) + (r.finalisedBy ? " by " + r.finalisedBy : "") }),
        el("td", { text: r.sentAt ? fmtWhen(r.sentAt) + (r.sentBy ? " by " + r.sentBy : "") : "Not sent" }),
        el("td", { class: "js-print" }, el("a", { class: "hs-btn hs-btn-sm", href: `/projectorder.html?id=${jobId}&rev=${encodeURIComponent(r.revision)}`, "aria-label": "Print revision " + r.revision, text: "Print" }))
      )
    );
    const heads = el("tr", {}, ...["Order list", "Lines", "Finalised", "Sent", ""].map((h) => el("th", { scope: "col", text: h })));
    $("olBody").replaceChildren(...(rows.length ? [el("div", { class: "jo-wrap" }, el("table", { class: "hs-table js-lists" }, el("thead", {}, heads), el("tbody", {}, ...rows)))] : []));

    // Send to order card freezes and sends in one step. Two things it can't do stay here: a list frozen to
    // print without sending it, and sending a frozen list for someone who may send but not edit the job.
    const acts = [];
    const lines = d.materials.length + d.hardware.length;
    if (d.can.edit && lines && !d.problems.length && (!cur || o.changed)) {
      const b = el("button", { type: "button", class: "hs-btn hs-btn-sm hs-btn-quiet", id: "olFinalise", text: `Finalise revision ${o.nextRevision} to print, without sending` });
      b.addEventListener("click", () => listWrite("finalise", b, (r) => `Revision ${r.orderList.current.revision} finalised, not sent.`));
      acts.push(b);
    }
    if (!d.can.edit && d.can.send && cur && !cur.sentAt && !o.changed) {
      const b = el("button", { type: "button", class: "hs-btn hs-btn-sm hs-btn-primary", id: "olSend", text: `Send revision ${cur.revision} to Ordering` });
      b.disabled = !d.job.requestedInstallDate;
      b.addEventListener("click", () => listWrite("send", b, (r) => `Revision ${r.revision} sent to Ordering: ${plural(r.created, "order line")}` +
        (r.suppliers.length ? " from " + r.suppliers.join(", ") : "") + (r.skipped ? `; ${r.skipped} already ordered` : "") + "."));
      acts.push(b);
      if (b.disabled) acts.push(el("span", { class: "muted", text: "It needs a requested install date first." }));
    }
    $("olActs").replaceChildren(...acts);
    $("orderLists").hidden = false;
  }

  async function listWrite(what, btn, words) {
    btn.disabled = true;
    try {
      const r = await api(`/api/job-records/${jobId}/project/${what}`, { method: "POST", body: "{}" });
      window.JobProject.take(r);
      say("olStatus", words(r), "ok");
      if (window.JobMaterials) window.JobMaterials.refresh();
      if (window.JobOverview) window.JobOverview.refresh(); // a send moves the job
    } catch (e) {
      say("olStatus", errText(e), "err");
      btn.disabled = false;
    }
  }

  function draw() {
    const d = window.JobProject && window.JobProject.data;
    if (!d) return;
    drawSteps(d);
    drawLists(d);
  }

  $("cmBook").addEventListener("click", book);
  $("cmClose").addEventListener("click", closeBooking);
  // These boxes sit inside the Overview form, whose Enter would save the open card instead.
  $("cmForm").addEventListener("keydown", (ev) => {
    if (ev.key !== "Enter" || ev.target.tagName !== "INPUT") return;
    ev.preventDefault();
    book();
  });
  document.addEventListener("cc:job-project", draw);
  draw();
})();
