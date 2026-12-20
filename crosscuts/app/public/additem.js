// Add an item, on the Orders page (/orders.html), 0.2.61 (docs/plans/simplify-plan.md, piece 3). One dialog
// for every way in: the page's own button, a job card's Add items and the Workshop stock card's Add items.
// "It is for" workshop stock (POST /api/stock-lines, one item at a time, orders.view) or a job
// (POST /api/job-records/:id/orders/batch, all or nothing, orders.edit). People without orders.edit are
// offered stock only. The server decides who may do what. Everything is set as text.
(function () {
  "use strict";
  const P = window.OrdersPage;
  const J = window.JobCards;
  const S = window.StockOrders;
  if (!P || !J || !S) return;
  const { el, can } = P;
  const { typeahead, modal } = J.ui;
  const QTY_SENTENCE = "Quantity must be a number above 0 and up to 99999, with at most 2 decimals";

  const plural = (n) => n + (n === 1 ? " item" : " items");
  const jobLabel = (j) => [j.jobNumber, j.name].filter(Boolean).join(" ");

  // o: {job} opens it for that job, {month} for that month's stock; nothing: this month's stock.
  async function open(o) {
    const opts = o || {};
    const month = opts.month || S.currentMonth();
    const mayJob = can("orders.edit") && (can("jobs.view") || !!opts.job); // the job picker needs jobs.view
    let job = opts.job || null;
    let kind = job ? "job" : "stock";
    let saved = 0; // stock items go one at a time, so some may be in when a later one is refused
    let has = new Set(); // jobs that already have a card
    if (mayJob && !job) {
      api("/api/orders/cards?finished=1")
        .then((r) => { has = new Set((r.cards || []).map((c) => c.jobId)); })
        .catch(() => {}); // "Has a card" is a convenience
    }

    const done = await modal("Add an item", true, (dlg, form, ctl) => {
      const rows = [];
      const forStock = el("button", { type: "button", id: "aiStock", class: "ai-seg", text: "Workshop stock, " + S.monthName(month) });
      const forJob = mayJob ? el("button", { type: "button", id: "aiJob", class: "ai-seg", text: "A job" }) : null;
      const find = el("input", { id: "aiFind", class: "hs-input", type: "text", autocomplete: "off", placeholder: "Job number, name or client", "aria-label": "Job" });
      const findBox = el("div", { class: "ai-find", hidden: true }, find);
      const list = el("div", { class: "ai-rows" });
      const sum = el("span", { class: "jc-sum" });
      const err = el("p", { class: "cc-dialog-error", role: "alert" });
      const cancel = el("button", { type: "button", class: "hs-btn", text: "Cancel" });
      const go = el("button", { type: "submit", class: "hs-btn hs-btn-primary", text: "Add item" });
      const inputs = () => rows.flatMap((r) => [r.sup, r.desc, r.qty]);
      const isFilled = (r) => !!(r.sup.value.trim() || r.desc.value.trim() || r.qty.value.trim());

      function setKind(k) {
        kind = k;
        forStock.setAttribute("aria-pressed", String(k === "stock"));
        if (forJob) forJob.setAttribute("aria-pressed", String(k === "job"));
        findBox.hidden = k !== "job";
        err.textContent = "";
      }

      function addRow() {
        const mk = (cls, ph, max, label) => el("input", { class: "hs-input " + cls, type: "text", maxlength: max, autocomplete: "off", placeholder: ph, "aria-label": label });
        const sup = mk("", "Supplier", "200", "Supplier");
        const desc = mk("", "Item", "500", "Item");
        const qty = mk("jc-qty", "Qty", "9", "Quantity");
        qty.setAttribute("inputmode", "decimal");
        const x = el("button", { type: "button", class: "jc-x", text: "×", "aria-label": "Remove row" });
        const node = el("div", { class: "ai-row" }, el("div", { class: "ai-sup" }, sup), el("div", { class: "ai-item" }, desc), el("div", { class: "ai-qty" }, qty), el("div", { class: "ai-x" }, x));
        const r = { node, sup, desc, qty, x, picked: null }; // picked: the stock list item chosen for this row
        rows.push(r);
        list.append(node);
        const unpick = () => {
          if (r.picked && (r.picked.item !== desc.value.trim() || r.picked.supplier.toLowerCase() !== sup.value.trim().toLowerCase())) r.picked = null;
        };
        typeahead(sup, {
          openOnFocus: true,
          load: (text) => (kind === "stock" ? S.supplierLoad(text) : api("/api/orders/suppliers?q=" + encodeURIComponent(text))),
          render: (li, name) => (li.textContent = name),
          pick: (name) => {
            sup.value = name;
            unpick();
            desc.focus();
            update();
          },
        });
        // The stock list's names are offered for stock only, as before.
        typeahead(desc, {
          openOnFocus: true,
          load: async (text) => (kind === "stock" ? S.itemLoad(text, sup) : []),
          render: S.renderItem,
          pick: (i) => {
            sup.value = i.supplier;
            desc.value = i.item;
            r.picked = i;
            qty.focus();
            update();
          },
        });
        sup.addEventListener("input", unpick);
        desc.addEventListener("input", unpick);
        x.addEventListener("click", () => {
          const at = rows.indexOf(r);
          drop(r);
          update();
          const next = rows[Math.min(at, rows.length - 1)];
          if (next) next.sup.focus();
        });
        return r;
      }

      function drop(r) {
        rows.splice(rows.indexOf(r), 1);
        r.node.remove();
      }

      function update() {
        if (!rows.length || isFilled(rows[rows.length - 1])) addRow();
        const last = rows[rows.length - 1];
        for (const r of rows) r.x.hidden = r === last;
        const n = rows.filter(isFilled).length;
        go.disabled = n === 0;
        go.textContent = n > 1 ? "Add " + n + " items" : "Add item";
        sum.replaceChildren(el("b", { text: plural(n) }), document.createTextNode(" to add, To order"));
      }

      list.addEventListener("input", () => {
        err.textContent = "";
        for (const i of inputs()) i.removeAttribute("aria-invalid");
        update();
      });
      // Enter moves along the row instead of sending the form.
      list.addEventListener("keydown", (e) => {
        if (e.key !== "Enter" || e.defaultPrevented || !(e.target instanceof HTMLInputElement)) return;
        e.preventDefault();
        const next = inputs()[inputs().indexOf(e.target) + 1];
        if (next) next.focus();
      });

      forStock.addEventListener("click", () => setKind("stock"));
      if (forJob) {
        forJob.addEventListener("click", () => {
          setKind("job");
          if (!job) find.focus();
        });
        if (job) find.value = jobLabel(job);
        if (can("jobs.view")) {
          typeahead(find, {
            firstActive: true,
            minChars: 1,
            noneText: "No open jobs match.",
            load: async (text) => {
              if (job) return [];
              const res = await api("/api/job-records?q=" + encodeURIComponent(text));
              return (Array.isArray(res) ? res : []).filter((j) => !j.archived).slice(0, 10);
            },
            render: (li, j) => {
              if (j.jobNumber) li.append(el("span", { class: "jc-jno", text: j.jobNumber }));
              li.append(el("span", { class: "jc-sname", text: j.name }));
              if (j.clientName) li.append(el("span", { class: "jc-sclient", text: j.clientName }));
              if (has.has(j.id)) li.append(el("span", { class: "jc-has", text: "Has a card" }));
            },
            pick: (j) => {
              job = { jobId: j.id, jobNumber: j.jobNumber || null, name: j.name, client: j.clientName || null };
              find.value = jobLabel(job);
              find.removeAttribute("aria-invalid");
              err.textContent = "";
              const r = rows.find((x) => !x.sup.value.trim()) || rows[0];
              r.sup.focus();
            },
          });
          find.addEventListener("input", () => {
            if (job && find.value !== jobLabel(job)) job = null;
            find.removeAttribute("aria-invalid");
            err.textContent = "";
          });
          find.addEventListener("keydown", (e) => {
            if (e.key === "Enter") e.preventDefault(); // picking only, never sends
          });
        } else find.readOnly = true;
      }

      form.append(
        el("div", { class: "ai-for" }, el("span", { class: "hs-label", text: "It is for" }), forStock, forJob, findBox),
        list,
        err,
        el("div", { class: "jc-dfoot" }, sum, el("div", { class: "cc-dialog-actions" }, cancel, go))
      );
      cancel.addEventListener("click", () => dlg.close());

      function bad(msg, input, rowNo) {
        err.textContent = (rowNo ? "Row " + rowNo + ": " : "") + msg;
        if (input) {
          input.setAttribute("aria-invalid", "true");
          input.focus();
        }
      }

      function lock(on) {
        ctl.busy(on);
        for (const n of form.querySelectorAll("button, input")) n.disabled = on;
        if (!on) update();
      }

      let sending = false;
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        if (sending) return;
        err.textContent = "";
        if (kind === "job" && !job) return bad("Pick the job from the list", find);
        const filled = rows.filter(isFilled);
        if (!filled.length) return bad("Add at least one item");
        const lines = [];
        for (let i = 0; i < filled.length; i++) {
          const r = filled[i];
          const supplier = r.sup.value.trim();
          const item = r.desc.value.trim();
          const q = r.qty.value.trim();
          if (!supplier) return bad("Type the supplier", r.sup, i + 1);
          if (!item) return bad("Type the item", r.desc, i + 1);
          if (!q) return bad("Type the quantity", r.qty, i + 1);
          if (!(/^\d+(\.\d{1,2})?$/.test(q) && Number(q) > 0 && Number(q) <= 99999)) return bad(QTY_SENTENCE, r.qty, i + 1);
          lines.push({ supplier, item, quantity: Number(q), picked: r.picked });
        }
        sending = true;
        lock(true);
        let at = 0;
        try {
          if (kind === "job") {
            const body = { lines: lines.map((l) => ({ supplier: l.supplier, description: l.item, quantity: l.quantity })) };
            await api("/api/job-records/" + encodeURIComponent(job.jobId) + "/orders/batch", { method: "POST", body: JSON.stringify(body) });
          } else {
            for (; at < lines.length; at++) {
              const l = lines[at];
              const body = { month, supplier: l.supplier, item: l.item, quantity: l.quantity };
              if (l.picked) body.stockItemId = l.picked.id;
              await api("/api/stock-lines", { method: "POST", body: JSON.stringify(body) });
              saved++;
              drop(filled[at]); // in: never sent twice
            }
          }
        } catch (ex) {
          sending = false;
          const left = filled.slice(at);
          lock(false);
          const why = ex instanceof TypeError ? "Couldn't reach the server. Try again." : ex.message;
          err.textContent = (kind === "stock" && at ? plural(at) + " added. The rest not yet: " : "") + why;
          const m = /^Row (\d+)/.exec(why);
          const hit = left[m ? Number(m[1]) - 1 : 0];
          (hit ? hit.sup : go).focus();
          return;
        }
        ctl.finish({ count: lines.length });
      });

      setKind(kind);
      addRow();
      update();
      setTimeout(() => rows[0].sup.focus(), 0);
    });

    if (!done && !saved) return;
    const wasJob = kind === "job" && done;
    const n = wasJob ? done.count : saved;
    const text = plural(n) + " added to " + (wasJob ? jobLabel(job) : "the " + S.monthLabel(month) + " stock order") + ".";
    P.say(text + (wasJob && saved ? " " + plural(saved) + " added to workshop stock." : ""), "ok");
    if (wasJob && P.currentView() === "cards") {
      await J.reload();
      J.openCard(J.cardFor(job.jobId) || job);
      P.reloadOthers("cards");
    } else P.reloadOthers();
  }

  window.AddItem = { open };

  const btn = document.getElementById("addItem");
  btn.addEventListener("click", () => open());
  (async () => {
    await (window.cc && window.cc.ready ? window.cc.ready : Promise.resolve());
    btn.hidden = !can("orders.view");
  })();
})();
