// The Send to order card popup on the job page's Orders & materials tab (0.2.44, Todd 2026-12-10; mockup
// review/order-card; docs/how-to-orders-materials.md). jobmaterials.js opens it: OrderCard.open({jobId, opener,
// onSaved}). It lists every line of the job by section, editable, as the last check before ordering:
//   - Save stores the lines, finished or not; Save & send also puts every ticked line on the job's card on
//     Orders. Both are one POST, and the server decides everything (lib/ordercard.js, lib/projectjobs.js);
//   - orange is a gap that holds up sending: no supplier, no quantity, or no colour in a coloured section;
//   - a line already ordered, received or reserved from stock shows locked;
//   - if someone else changed the list, nothing is saved, the typing stays, and "Load the latest" brings in
//     their changes under yours.
// Only what the person changed is sent. All text goes in through textContent and value. Classes are oc-.
// The note drawing is the one icon here: a named style exception for this popup only (Todd, 2026-12-10).
(function () {
  "use strict";

  const NOTE_ICON = '<svg class="oc-noteicon" viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true" focusable="false"><path d="M3.5 3.5h13v9l-4 4h-9z"/><path d="M12.5 16.5v-4h4"/><path d="M6.5 7.5h7M6.5 10.5h4"/></svg>';

  // [field, heading, max length]; Notes has its own box under the row.
  const COLS = [
    ["name", "Item", 300],
    ["qty", "Qty", 12],
    ["supplier", "Supplier", 200],
    ["code", "Code", 100],
    ["colour", "Colour", 100],
    ["finish", "Finish", 100],
  ];
  const FIELDS = [...COLS.map((c) => c[0]), "notes"];
  const LOCKS = { ordered: "Ordered", received: "Received", stock: "From stock", paint: "Paint order" };

  function el(tag, props, ...kids) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === "class") node.className = v;
      else if (k === "text") node.textContent = v;
      else if (v === true) node.setAttribute(k, "");
      else if (v !== false && v != null) node.setAttribute(k, v);
    }
    for (const kid of kids) if (kid != null && kid !== false) node.append(kid);
    return node;
  }

  // api() (shared.js) keeps only the message and leaves the page on a 401; the popup must keep the typing.
  async function post(path, body) {
    const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const out = await res.json().catch(() => ({}));
    if (res.ok) return out;
    const signedOut = "You have been signed out. Sign in again in another tab, then press the button again: your typing is still here.";
    const e = new Error(res.status === 401 ? signedOut : out.error || "Request failed (" + res.status + ")");
    e.stale = !!out.stale;
    throw e;
  }

  const errText = (e) => (e instanceof TypeError ? "Couldn't reach the server. Your typing is still here." : e.message);
  const qtyStr = (q) => (q == null ? "" : String(Math.round(q * 1000) / 1000));

  let isOpen = false;

  async function open(opts) {
    if (isOpen) return;
    isOpen = true;
    try {
      build(opts, await api("/api/job-records/" + opts.jobId + "/order-card"));
    } catch (e) {
      isOpen = false;
      throw e;
    }
  }

  function build(opts, first) {
    let data = first;
    let rows = [];
    let busy = false;
    const coloured = new Set(data.colourSections);
    const canSend = data.can.send;

    // ---- the frame ----
    const dlg = el("dialog", { class: "cc-dialog oc-dialog", id: "ocDialog", "aria-labelledby": "ocTitle" });
    const install = el("input", { class: "hs-input", type: "date", id: "ocInstall" });
    const chk = el("div", { class: "oc-chk" });
    const tbody = el("tbody");
    const msg = el("span", { class: "oc-msg", id: "ocMsg", role: "status" });
    const errBox = el("div", { class: "oc-err", id: "ocErr", role: "alert", hidden: true });
    const addBtn = el("button", { type: "button", class: "hs-btn", id: "ocAdd", text: "Add a line" });
    const cancelBtn = el("button", { type: "button", class: "hs-btn hs-btn-quiet", id: "ocCancel", text: "Cancel" });
    const saveBtn = el("button", { type: "button", class: "hs-btn", id: "ocSave", text: "Save" });
    const goBtn = el("button", { type: "button", class: "hs-btn hs-btn-primary oc-go", id: "ocSend", "aria-describedby": "ocMsg", text: "Save & send" });
    const jobName = (data.job.number ? data.job.number + " " : "") + data.job.name;
    const heads = ["Send", ...COLS.map((c) => c[1]), "Notes"];
    const body = el(
      "div",
      { class: "oc-body" },
      el("table", { class: "oc-table" }, el("thead", {}, el("tr", {}, ...heads.map((h, i) => el("th", { scope: "col", class: "oc-c" + i, text: h })))), tbody)
    );
    dlg.append(
      el(
        "div",
        { class: "oc-pop" },
        el(
          "div",
          { class: "oc-head" },
          el(
            "div",
            { class: "oc-titles" },
            el("h2", { id: "ocTitle", class: "oc-title", text: "Send to order card" }),
            el("p", { class: "oc-sub", text: jobName + ". Final check: fill in colours and details, then send to Orders." })
          ),
          el("label", { class: "oc-install" }, el("span", { class: "oc-lab", text: "Requested install" }), install)
        ),
        chk,
        body,
        errBox,
        el("div", { class: "oc-foot" }, addBtn, msg, cancelBtn, saveBtn, goBtn)
      )
    );

    // ---- the rows ----

    const shown = (l) => Object.fromEntries(FIELDS.map((k) => [k, k === "qty" ? qtyStr(l.qty) : l[k] || ""]));
    const make = (l, more) => ({
      section: l.section,
      state: l.state,
      orderId: l.orderId,
      locked: !!LOCKS[l.state],
      cancelled: !!l.cancelled,
      orig: shown(l),
      cur: shown(l),
      origSend: l.send,
      send: l.send,
      sug: new Set(l.suggested || []),
      noteOpen: false,
      ...more,
    });
    const rowOf = (l) => make(l, { id: l.id });
    const newRow = () => make({ section: "other", state: "unsent", orderId: null, send: true }, { id: null });

    const dirtyFields = (r) => (r.locked ? [] : FIELDS.filter((k) => r.cur[k].trim() !== r.orig[k].trim()));
    const blank = (r) => r.id == null && FIELDS.every((k) => !r.cur[k].trim());
    const rowDirty = (r) => (r.id == null ? !blank(r) : dirtyFields(r).length > 0 || (!r.locked && r.send !== r.origSend));
    const installDirty = () => install.value !== (data.requestedInstallDate || "");
    const dirty = () => installDirty() || rows.some(rowDirty);

    const qtyOf = (r) => (r.cur.qty.trim() === "" ? null : Number(r.cur.qty));
    const qtyBad = (r) => r.cur.qty.trim() !== "" && !(Number.isFinite(qtyOf(r)) && qtyOf(r) >= 0);
    const rowName = (r) => r.cur.name.trim() || "this line";

    // The same test as lib/materials.js missingOf, plus the item's own name.
    function gaps(r) {
      if (!r.send || r.locked || blank(r)) return [];
      const out = [];
      if (!r.cur.name.trim()) out.push("name");
      if (!(qtyOf(r) > 0)) out.push("qty");
      if (!r.cur.supplier.trim()) out.push("supplier");
      if (coloured.has(r.section) && !r.cur.colour.trim()) out.push("colour");
      return out;
    }

    function noteState(r) {
      const has = !!r.cur.notes.trim();
      r.noteBtn.classList.toggle("oc-has", has);
      r.noteBtn.title = has ? r.cur.notes : "Add a note";
      r.noteBtn.setAttribute("aria-label", has ? "Notes for " + rowName(r) + ": " + r.cur.notes : "Add a note for " + rowName(r));
    }

    function drawNote(r) {
      r.area = el("textarea", { class: "hs-input", rows: "2", maxlength: "1000" });
      r.area.value = r.cur.notes;
      r.area.disabled = r.locked || !r.send;
      r.area.addEventListener("input", () => {
        r.cur.notes = r.area.value;
        noteState(r);
        check();
      });
      const lab = el("label", { class: "oc-nlab" }, el("span", { class: "oc-lab", text: "Notes for " + rowName(r) }), r.area);
      r.noteRow = el("tr", { class: "oc-nrow" }, el("td"), el("td", { colspan: "7" }, lab));
      r.tr.after(r.noteRow);
    }

    function toggleNote(r) {
      r.noteOpen = !r.noteOpen;
      r.noteBtn.setAttribute("aria-expanded", String(r.noteOpen));
      if (!r.noteOpen) {
        r.noteRow.remove();
        return;
      }
      drawNote(r);
      if (!r.area.disabled) r.area.focus();
    }

    function setOff(r) {
      r.tr.classList.toggle("oc-off", !r.send && !r.locked);
      for (const k of Object.keys(r.inputs)) r.inputs[k].disabled = r.locked || !r.send;
      if (r.noteOpen && r.area) r.area.disabled = r.locked || !r.send;
    }

    function sendCell(r) {
      const cell = el("td", { class: "oc-c0" });
      if (r.locked) {
        cell.append(el("span", { class: "oc-st", text: LOCKS[r.state] }));
        return cell;
      }
      r.box = el("input", { type: "checkbox", "aria-label": "Send " + rowName(r) });
      r.box.checked = r.send;
      // Taking a sent line off the card removes an order line, so it needs the key that sends.
      if (r.state === "to_order" && !canSend) {
        r.box.disabled = true;
        r.box.title = "On the order card. Only someone who can send orders can take it off.";
      }
      r.box.addEventListener("change", () => {
        r.send = r.box.checked;
        setOff(r);
        check();
      });
      cell.append(r.box);
      if (r.cancelled) cell.append(el("span", { class: "oc-st oc-was", text: "Was cancelled" }));
      return cell;
    }

    function fieldCell(r, [k, label, max], i) {
      const inp = el("input", {
        class: "hs-input" + (k === "name" ? " oc-name" : "") + (r.sug.has(k) && !r.locked ? " oc-sug" : ""),
        type: "text",
        maxlength: String(max),
        autocomplete: "off",
        "aria-label": label + " for " + rowName(r),
        inputmode: k === "qty" ? "decimal" : null,
        list: k === "supplier" ? "jmSuppliers" : null,
      });
      inp.value = r.cur[k];
      inp.title = k === "name" ? r.cur.name : "";
      inp.addEventListener("input", () => {
        r.cur[k] = inp.value;
        r.sug.delete(k);
        inp.classList.remove("oc-sug");
        if (k === "name") {
          inp.title = inp.value;
          noteState(r);
        }
        check();
      });
      r.inputs[k] = inp;
      return el("td", { class: "oc-c" + (i + 1) }, el("span", { class: "oc-lab oc-plab", "aria-hidden": "true", text: label }), inp);
    }

    function drawRow(r) {
      r.tr = el("tr", { class: "oc-line" + (r.locked ? " oc-lock" : "") + (r.locked || r.cancelled ? " oc-tagged" : "") }, sendCell(r));
      r.inputs = {};
      COLS.forEach((c, i) => r.tr.append(fieldCell(r, c, i)));
      r.noteBtn = el("button", { type: "button", class: "oc-note", "aria-expanded": String(r.noteOpen) });
      r.noteBtn.innerHTML = NOTE_ICON; // a constant drawing, no data in it
      r.noteBtn.addEventListener("click", () => toggleNote(r));
      r.tr.append(el("td", { class: "oc-c7" }, r.noteBtn));
      noteState(r);
      setOff(r);
      return r.tr;
    }

    function draw() {
      tbody.replaceChildren();
      const ids = data.sections.map((s) => s.id);
      const odd = [...new Set(rows.map((r) => r.section))].filter((s) => !ids.includes(s)).map((s) => ({ id: s, label: String(s).replace(/_/g, " ") }));
      for (const s of data.sections.concat(odd)) {
        const ls = rows.filter((r) => r.section === s.id);
        if (!ls.length) continue;
        tbody.append(el("tr", { class: "oc-sec" }, el("th", { colspan: "8", scope: "colgroup", text: s.label })));
        for (const r of ls) {
          tbody.append(drawRow(r));
          if (r.noteOpen) drawNote(r);
        }
      }
      if (!rows.length) tbody.append(el("tr", { class: "oc-none" }, el("td", { colspan: "8", text: "No lines yet. Add a line to start." })));
      check();
    }

    // ---- what is missing, and whether it can be sent ----

    // [why Save & send is off ("" when it is on), true when there is nothing for this person to fix]
    function whyOff(on, must, colours) {
      if (!canSend) return ["You can fill this in and Save. Sending needs someone who can add order lines.", true];
      if (!data.stageOk) return ["This job's stage can't be sent to Orders. You can still Save.", false];
      if (!install.value) return ["Enter a requested install date.", false];
      if (!on.length && !rows.some((r) => r.locked)) return ["Tick at least one line.", false];
      if (must || colours) return ["Save & send is off until every orange box is filled in, or the line is unticked.", false];
      if (data.sent && !data.changed && !rows.some(rowDirty) && !on.some((r) => r.state === "unsent")) return ["Nothing on the card has changed since it was sent.", true];
      return ["", true];
    }

    function check() {
      let colours = 0;
      let must = 0;
      const on = rows.filter((r) => r.send && !r.locked && !blank(r));
      for (const r of rows) {
        const g = gaps(r);
        if (g.includes("colour")) colours += 1;
        if (g.some((k) => k !== "colour")) must += 1;
        for (const [k, label] of COLS) {
          const miss = g.includes(k) || (k === "qty" && !r.locked && qtyBad(r));
          r.inputs[k].classList.toggle("oc-miss", miss);
          r.inputs[k].placeholder = miss ? label + "?" : "";
          if (miss) r.inputs[k].setAttribute("aria-invalid", "true");
          else r.inputs[k].removeAttribute("aria-invalid");
        }
      }
      const suppliers = new Set(on.map((r) => r.cur.supplier.trim().toLowerCase()).filter(Boolean)).size;
      const b = (n) => el("b", { text: String(n) });
      chk.replaceChildren(
        el("span", {}, b(on.length), on.length === 1 ? " line to " : " lines to ", b(suppliers), suppliers === 1 ? " supplier" : " suppliers"),
        colours ? el("span", { class: "oc-att" }, b(colours), " without a colour") : el("span", { class: "oc-ok", text: "All colours in" }),
        must ? el("span", { class: "oc-att" }, b(must), " missing a supplier or quantity") : "",
        el("span", { class: "oc-key" }, el("span", { class: "oc-sug", text: "Teal text" }), " is a suggestion from the last order")
      );
      const [why, quiet] = whyOff(on, must, colours);
      goBtn.disabled = busy || !!why;
      msg.className = "oc-msg" + (quiet ? "" : " oc-att");
      const said = why || (data.sent ? "Updates the job's card on Orders. Ordered lines don't change." : "Creates the job's card on Orders, ready to order.");
      if (msg.textContent !== said) msg.textContent = said;
    }

    // ---- saving ----

    function payload(send) {
      const val = (r, k) => (k === "qty" ? qtyOf(r) : r.cur[k].trim());
      const lines = [];
      for (const r of rows) {
        if (r.id == null || !rowDirty(r)) continue;
        const l = { id: r.id };
        for (const k of dirtyFields(r)) l[k] = val(r, k);
        if (r.send !== r.origSend) l.send = r.send;
        lines.push(l);
      }
      const added = rows
        .filter((r) => r.id == null && !blank(r))
        .map((r) => ({ section: r.section, send: r.send, ...Object.fromEntries(FIELDS.map((k) => [k, val(r, k)])) }));
      const seen = rows.filter((r) => r.id != null).map((r) => ({ id: r.id, state: r.state, orderId: r.orderId }));
      const out = { fingerprint: data.fingerprint, seen, lines, added, send };
      if (installDirty()) out.requestedInstallDate = install.value || null;
      return out;
    }

    function showErr(text, stale) {
      errBox.hidden = !text;
      errBox.replaceChildren(el("span", { text: text || "" }));
      if (!stale) return;
      const b = el("button", { type: "button", class: "hs-btn hs-btn-sm hs-btn-check", id: "ocReload", text: "Load the latest, keep my typing" });
      b.addEventListener("click", reload);
      errBox.append(b);
      b.focus();
    }

    function setBusy(on) {
      busy = on;
      for (const b of [addBtn, cancelBtn, saveBtn]) b.disabled = on;
      body.inert = on;
      dlg.setAttribute("aria-busy", String(on));
      check();
    }

    async function save(send, btn) {
      if (busy) return;
      for (const r of rows) {
        const k = r.locked || blank(r) ? null : !r.cur.name.trim() ? "name" : qtyBad(r) ? "qty" : null;
        if (!k) continue;
        showErr(k === "name" ? "Type the item for the line with no name." : rowName(r) + ": the quantity must be a number.");
        r.inputs[k].focus();
        return;
      }
      if (install.validity.badInput) { // a half-typed date reads as "", which would clear the saved one
        showErr("Requested install must be a real date");
        install.focus();
        return;
      }
      showErr("");
      const sending = payload(send);
      setBusy(true);
      msg.textContent = send ? "Sending to Orders..." : "Saving...";
      let out;
      try {
        out = await post("/api/job-records/" + opts.jobId + "/order-card", sending);
      } catch (e) {
        setBusy(false);
        btn.focus();
        showErr(errText(e) + (e.stale ? " Your typing is still here." : ""), e.stale);
        return;
      }
      shut();
      if ("requestedInstallDate" in sending) {
        document.dispatchEvent(new CustomEvent("cc:job-changed", { detail: { requestedInstallDate: sending.requestedInstallDate } }));
      }
      opts.onSaved(out);
    }

    // Someone else changed the list: bring theirs in and keep what was typed here, line by line.
    async function reload() {
      setBusy(true);
      let fresh;
      try {
        fresh = await api("/api/job-records/" + opts.jobId + "/order-card");
      } catch (e) {
        setBusy(false);
        showErr(errText(e), true);
        return;
      }
      const myDate = installDirty() ? install.value : null;
      const lost = [];
      const mine = new Map(rows.filter((r) => r.id != null).map((r) => [r.id, r]));
      const next = fresh.lines.map((l) => {
        const r = rowOf(l);
        const old = mine.get(l.id);
        mine.delete(l.id);
        if (!old) return r;
        r.noteOpen = old.noteOpen;
        if (!rowDirty(old)) return r;
        if (r.locked) {
          lost.push(r.cur.name);
          return r;
        }
        for (const k of dirtyFields(old)) {
          r.cur[k] = old.cur[k];
          r.sug.delete(k);
        }
        if (old.send !== old.origSend) r.send = old.send;
        return r;
      });
      for (const old of mine.values()) if (rowDirty(old)) lost.push(old.orig.name);
      rows = next.concat(rows.filter((r) => r.id == null));
      data = fresh;
      install.value = myDate == null ? data.requestedInstallDate || "" : myDate;
      draw();
      setBusy(false);
      showErr("The latest is loaded and your typing is kept" + (lost.length ? ", except on " + lost.join(", ") + ", which can't be changed here any more." : ". Check it, then save again."));
      saveBtn.focus();
    }

    // ---- closing ----

    function shut() {
      window.removeEventListener("beforeunload", warn);
      isOpen = false;
      dlg.close();
      dlg.remove();
      if (opts.opener && opts.opener.isConnected) opts.opener.focus();
    }

    function warn(e) {
      if (!dirty()) return;
      e.preventDefault();
      e.returnValue = "";
    }

    let asking = false;
    function tryClose() {
      if (busy || asking) return;
      if (!dirty()) {
        shut();
        return;
      }
      asking = true;
      const back = document.activeElement;
      let gone = false;
      const keep = el("button", { type: "button", class: "hs-btn", text: "Keep editing" });
      const drop = el("button", { type: "button", class: "hs-btn hs-btn-stop", text: "Close without saving" });
      const ask = el(
        "dialog",
        { class: "cc-dialog jo-dialog", id: "ocAsk", "aria-labelledby": "ocAskT" },
        el(
          "div",
          { class: "cc-dialog-form" },
          el("h2", { id: "ocAskT", class: "cc-dialog-title", text: "Close without saving?" }),
          el("p", { class: "cc-dialog-note", text: "What you changed here has not been saved." }),
          el("div", { class: "cc-dialog-actions" }, keep, drop)
        )
      );
      keep.addEventListener("click", () => ask.close());
      drop.addEventListener("click", () => {
        gone = true;
        ask.close();
      });
      ask.addEventListener("close", () => {
        ask.remove();
        asking = false;
        if (gone) shut();
        else if (back && back.isConnected) back.focus();
      });
      document.body.append(ask);
      ask.showModal();
    }

    dlg.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      tryClose();
    });
    dlg.addEventListener("cancel", (e) => {
      if (e.target !== dlg) return;
      e.preventDefault();
      tryClose();
    });
    cancelBtn.addEventListener("click", tryClose);
    saveBtn.addEventListener("click", () => save(false, saveBtn));
    goBtn.addEventListener("click", () => save(true, goBtn));
    install.addEventListener("input", check);
    addBtn.addEventListener("click", () => {
      const r = newRow();
      rows.push(r);
      draw();
      r.tr.scrollIntoView({ block: "center" });
      r.inputs.name.focus();
    });
    window.addEventListener("beforeunload", warn);

    rows = data.lines.map(rowOf);
    install.value = data.requestedInstallDate || "";
    document.body.append(dlg);
    draw();
    dlg.showModal();
    install.focus();
  }

  window.OrderCard = { open };
})();
