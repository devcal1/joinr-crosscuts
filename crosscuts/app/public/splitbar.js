// The invoice split bar (0.2.37, docs/plans/invoices-tab-plan.md; Todd chose mockup C). Shared by
// the job page's Invoices section and Accounts > Invoices (each job's split and the company default).
//
//   ccSplitBar.mount(host, cfg) -> { refresh(data) }
//     cfg.data      the split: { parts: [{label, pct, fixedCents?, ready, next, cents?, locked?, invoice?}],
//                   valueCents?, problem?, extras?: {count, cents}, stages: [{value, label}], readyStages, nextStages }
//     cfg.editable  true for invoices.edit holders
//     cfg.onSave    (parts) => Promise of new data; called by Save
//     cfg.onReset   optional () => Promise of new data; shows "Reset to default"
//     cfg.title     optional heading text
//
// One bar across the job value: drag a teal divider (or focus it and use the arrow keys) to move %
// between two parts, click a part to edit its name, exact %, "ready at" and "moves job to". Parts
// already invoiced (issued, paid or sent) are locked. With a job value a part can be typed in dollars instead
// (0.2.59): it keeps that amount when the value changes, and the % parts share the rest. Everything is text content, never innerHTML.
(function () {
  "use strict";

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  }
  function money(c) {
    if (c == null) return "";
    var a = Math.abs(c);
    var d = String(Math.floor(a / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return (c < 0 ? "-" : "") + "$" + d + "." + String(a % 100).padStart(2, "0");
  }
  function pctText(p) {
    return Number(Number(p).toFixed(2)) + "%";
  }
  function round2(n) {
    return Math.round(n * 100) / 100;
  }
  // "5,000" or "$5000.50" -> cents, by string handling; null when it isn't an amount.
  function parseCents(raw) {
    var m = /^\$?\s*(\d{1,3}(?:,\d{3})+|\d{1,9})(?:\.(\d{1,2}))?$/.exec(String(raw).trim());
    if (!m) return null;
    return Number(m[1].replace(/,/g, "")) * 100 + Number((m[2] || "").padEnd(2, "0"));
  }

  function mount(host, cfg) {
    var data = cfg.data;
    var parts = [];
    var sel = -1;
    var dirty = false;
    var root = el("div", "sb");
    host.replaceChildren(root);

    function labelOf(stage) {
      if (!stage) return "Stays put";
      var s = (data.stages || []).find(function (x) { return x.value === stage; });
      return s ? s.label : stage;
    }
    function load(d) {
      data = d;
      parts = d.parts.map(function (p) {
        var fixed = p.fixedCents != null ? p.fixedCents : null;
        // When the dollar parts no longer fit, show what they really are of the value now.
        var pct = fixed != null && d.problem && d.valueCents > 0 ? round2((100 * fixed) / d.valueCents) : p.pct;
        return { label: p.label, pct: pct, fixedCents: fixed, cents: p.cents, makeUp: p.makeUpCents || 0, ready: p.ready, next: p.next, locked: !!p.locked, invoice: p.invoice || null };
      });
      sel = -1;
      dirty = false;
      render();
    }
    function total() {
      return round2(parts.reduce(function (s, p) { return s + Number(p.pct || 0); }, 0));
    }
    function isFixed(p) { return p.fixedCents != null; }
    function anyFixed() { return parts.some(isFixed); }
    // As lib/invoicesplit.js: the last % part takes the rounding. Until something changes, the server's own figures.
    function centsOf(i) {
      var v = data.valueCents;
      if (v == null) return null;
      if (!dirty && parts[i].cents !== undefined) return parts[i].cents;
      if (parts[i].locked && parts[i].cents != null) return parts[i].cents; // what it was issued for
      if (isFixed(parts[i])) return parts[i].fixedCents;
      var share = function (p) { return p.locked && p.cents != null ? p.cents : isFixed(p) ? p.fixedCents : Math.round((v * Math.round(Number(p.pct) * 100)) / 10000); };
      var last = -1;
      parts.forEach(function (p, k) { if (!isFixed(p)) last = k; });
      if (i !== last) return share(parts[i]);
      return parts.reduce(function (s, p, k) { return k === last ? s : s - share(p); }, v);
    }
    // Do the parts add up to the whole job?
    function adds() {
      if (!anyFixed()) return total() === 100;
      if (parts.every(isFixed)) return parts.reduce(function (s, p) { return s + p.fixedCents; }, 0) === data.valueCents;
      return Math.abs(total() - 100) < 0.005 && parts.every(function (p, i) { return centsOf(i) > 0; });
    }
    // Part i changed: the next free % part (the one before, for the last part) takes up the difference. For a
    // part typed in dollars (toLast) it is the last free one, so the parts between keep their round %.
    function absorb(i, toLast) {
      var free = function (k) { return k !== i && !parts[k].locked && !isFixed(parts[k]); };
      var j = -1;
      for (var k = i + 1; k < parts.length && (toLast || j < 0); k++) if (free(k)) j = k;
      for (var k2 = i - 1; k2 >= 0 && j < 0; k2--) if (free(k2)) j = k2;
      if (j < 0) return;
      var left = round2(100 - parts.reduce(function (s, p, k3) { return k3 === j ? s : s + Number(p.pct); }, 0));
      if (left >= 0.01) parts[j].pct = left;
    }
    // A divider moves only between two free % parts.
    function movable(i) {
      return cfg.editable && [parts[i], parts[i + 1]].every(function (p) { return !p.locked && !isFixed(p); });
    }
    function statusOf(p) {
      var inv = p.invoice;
      if (!inv) return "";
      if (inv.status === "paid") return "Paid";
      if (inv.sentDate) return "Sent";
      if (inv.status === "issued") return "Issued, not sent";
      if (inv.status === "pending") return "Needs value";
      if (inv.status === "due") return "Ready to send";
      if (inv.status === "waived") return "Waived";
      return "";
    }
    function change() {
      dirty = true;
      errEl.textContent = "";
      render();
    }

    // Drag a divider between parts i and i+1.
    function startDrag(i, ev, bar) {
      if (!movable(i)) return;
      ev.preventDefault();
      var rect = bar.getBoundingClientRect();
      var left = 0;
      for (var k = 0; k < i; k++) left += Number(parts[k].pct);
      var pair = Number(parts[i].pct) + Number(parts[i + 1].pct);
      function move(e) {
        var x = ((e.clientX - rect.left) / rect.width) * 100 - left;
        var a = Math.max(1, Math.min(pair - 1, Math.round(x)));
        parts[i].pct = a;
        parts[i + 1].pct = round2(pair - a);
        dirty = true;
        render();
      }
      function up() {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
      }
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
    }
    function nudge(i, d) {
      if (!movable(i)) return;
      var a = round2(Number(parts[i].pct) + d);
      var b = round2(Number(parts[i + 1].pct) - d);
      if (a < 1 || b < 1) return;
      parts[i].pct = a;
      parts[i + 1].pct = b;
      change();
    }

    function render() {
      root.replaceChildren();
      if (cfg.title) root.append(el("div", "sb-title", cfg.title));

      var bar = el("div", "sb-bar");
      parts.forEach(function (p, i) {
        var seg = el("button", "sb-seg" + (p.locked ? " sb-seg-locked" : "") + (i === sel ? " sb-seg-sel" : ""));
        seg.type = "button";
        seg.style.flex = "0 0 " + Number(p.pct) + "%";
        var c = centsOf(i);
        seg.append(el("span", "sb-seg-main", isFixed(p) ? money(c != null ? c : p.fixedCents) : pctText(p.pct) + (c != null ? " · " + money(c) : "")));
        seg.append(el("span", "sb-seg-sub", p.label + ": " + labelOf(p.ready) + " → " + labelOf(p.next)));
        var st = statusOf(p);
        if (st) seg.append(el("span", "sb-seg-st", st));
        seg.title = p.label + (isFixed(p) ? "" : ", " + pctText(p.pct)) + (c != null ? ", " + money(c) : "") + (st ? ", " + st : "");
        seg.setAttribute("aria-label", seg.title + ". Ready at " + labelOf(p.ready) + ", sending moves the job to " + labelOf(p.next));
        seg.addEventListener("click", function () {
          sel = sel === i ? -1 : i;
          render();
        });
        bar.append(seg);
        if (i < parts.length - 1) {
          var canMove = movable(i);
          var h = el("span", "sb-handle" + (canMove ? "" : " sb-handle-off"));
          if (canMove) {
            h.tabIndex = 0;
            h.setAttribute("role", "slider");
            h.setAttribute("aria-label", "Divider between " + p.label + " and " + parts[i + 1].label);
            h.setAttribute("aria-valuemin", "1");
            h.setAttribute("aria-valuemax", String(Number(p.pct) + Number(parts[i + 1].pct) - 1));
            h.setAttribute("aria-valuenow", String(p.pct));
            h.addEventListener("pointerdown", function (ev) { startDrag(i, ev, bar); });
            h.addEventListener("keydown", function (ev) {
              if (ev.key === "ArrowLeft" || ev.key === "ArrowDown") { ev.preventDefault(); nudge(i, -1); focusHandle(i); }
              if (ev.key === "ArrowRight" || ev.key === "ArrowUp") { ev.preventDefault(); nudge(i, 1); focusHandle(i); }
            });
          }
          bar.append(h);
        }
      });
      root.append(bar);
      var ticks = el("div", "sb-ticks");
      ["0", "25%", "50%", "75%", "100%"].forEach(function (t) { ticks.append(el("span", "", t)); });
      root.append(ticks);
      parts.forEach(function (p, i) {
        if (dirty || !p.makeUp) return;
        root.append(el("p", "sb-note sb-makeup", p.label + " is " + money(Math.abs(p.makeUp)) + (p.makeUp > 0 ? " more" : " less") + " than its share, to make up for what is already issued."));
      });
      if (data.problem && !dirty) root.append(el("p", "sb-problem", data.problem + "."));

      if (sel >= 0 && parts[sel]) root.append(editor(sel));

      var foot = el("div", "sb-foot");
      var left = el("div", "sb-actions");
      if (cfg.editable) {
        var add = el("button", "hs-btn hs-btn-sm", "Add part");
        add.type = "button";
        add.disabled = parts.length >= 6 || !parts.some(function (p) { return !p.locked && !isFixed(p) && Number(p.pct) >= 2; });
        add.addEventListener("click", addPart);
        left.append(add);
        if (cfg.onReset) {
          var rs = el("button", "hs-btn hs-btn-sm", "Reset to default");
          rs.type = "button";
          rs.addEventListener("click", function () { run(cfg.onReset); });
          left.append(rs);
        }
        if (dirty) {
          var cancel = el("button", "hs-btn hs-btn-sm hs-btn-quiet", "Cancel");
          cancel.type = "button";
          cancel.addEventListener("click", function () { load(data); });
          var save = el("button", "hs-btn hs-btn-sm hs-btn-primary", "Save split");
          save.type = "button";
          save.disabled = !adds();
          save.addEventListener("click", function () {
            run(function () {
              return cfg.onSave(parts.map(function (p) { return isFixed(p) ? { label: p.label, fixedCents: p.fixedCents, ready: p.ready, next: p.next } : { label: p.label, pct: Number(p.pct), ready: p.ready, next: p.next }; }));
            });
          });
          left.append(cancel, save);
        }
      }
      foot.append(left);
      var right = el("div", "sb-total");
      var good = adds();
      var words = "Total " + pctText(total());
      if (anyFixed()) words = good ? "Total " + money(data.valueCents) : "The parts don't add up to " + money(data.valueCents) + " (" + pctText(total()) + ")";
      right.append(el("span", good ? "sb-ok" : "sb-warn", words));
      if (data.extras && data.extras.count) {
        right.append(el("span", "sb-extras", " · Extras: " + data.extras.count + ", " + money(data.extras.cents) + ", go with the final"));
      }
      foot.append(right);
      root.append(foot);
      root.append(errEl);
    }

    function focusHandle(i) {
      var hs = root.querySelectorAll(".sb-handle");
      if (hs[i]) hs[i].focus();
    }

    function editor(i) {
      var p = parts[i];
      var box = el("div", "sb-edit");
      var ro = !cfg.editable;
      function field(label, input) {
        var l = el("label", "sb-field");
        l.append(el("span", "hs-label", label), input);
        return l;
      }
      var name = el("input", "hs-input");
      name.value = p.label;
      name.maxLength = 60;
      name.disabled = ro;
      name.addEventListener("input", function () { p.label = name.value; dirty = true; });
      name.addEventListener("change", render);
      var pct = el("input", "hs-input sb-pct");
      pct.type = "number";
      pct.min = "1";
      pct.max = "100";
      pct.step = "0.01";
      pct.value = String(p.pct);
      pct.disabled = ro || p.locked;
      pct.addEventListener("change", function () {
        var v = round2(Number(pct.value));
        if (!(v > 0)) return render();
        p.pct = v;
        p.fixedCents = null;
        absorb(i);
        change();
      });
      // The same part in dollars. Typing an amount fixes it; typing a % frees it again.
      var amount = null;
      if (data.valueCents > 0) {
        var shown = centsOf(i);
        amount = el("input", "hs-input sb-amt");
        amount.inputMode = "decimal";
        amount.autocomplete = "off";
        amount.value = shown == null ? "" : money(shown).slice(1);
        amount.disabled = ro || p.locked;
        amount.addEventListener("change", function () {
          var c = parseCents(amount.value);
          if (c === shown) return render();
          if (c == null || c < 1 || c > data.valueCents) {
            errEl.textContent = "Type an amount up to the job value, " + money(data.valueCents) + ".";
            return;
          }
          errEl.textContent = "";
          p.fixedCents = c;
          p.pct = Math.max(0.01, round2((100 * c) / data.valueCents));
          absorb(i, true);
          change();
        });
      }
      function stageSelect(list, value, allowNone) {
        var s = el("select", "hs-input");
        if (allowNone) {
          var o0 = el("option", "", "Stays put");
          o0.value = "";
          s.append(o0);
        }
        list.forEach(function (v) {
          var o = el("option", "", labelOf(v));
          o.value = v;
          s.append(o);
        });
        s.value = value || "";
        s.disabled = ro || p.locked;
        return s;
      }
      var ready = stageSelect(data.readyStages, p.ready, false);
      ready.addEventListener("change", function () { p.ready = ready.value; change(); });
      var next = stageSelect(data.nextStages, p.next, true);
      next.addEventListener("change", function () { p.next = next.value || null; change(); });
      box.append(field("Name", name), field("%", pct));
      if (amount) box.append(field("Or dollars inc GST", amount));
      box.append(field("Ready at", ready), field("Sending moves job to", next));
      if (cfg.editable && !p.locked && parts.length > 1) {
        var rm = el("button", "hs-btn hs-btn-sm hs-btn-stop", "Remove part");
        rm.type = "button";
        rm.addEventListener("click", function () {
          var gone = Number(p.pct);
          parts.splice(i, 1);
          // Its share goes to the neighbouring free % part.
          var j = -1;
          for (var k = Math.min(i, parts.length - 1); k >= 0; k--) if (!parts[k].locked && !isFixed(parts[k])) { j = k; break; }
          if (j < 0) for (var k2 = i; k2 < parts.length; k2++) if (!parts[k2].locked && !isFixed(parts[k2])) { j = k2; break; }
          if (j >= 0) parts[j].pct = round2(Number(parts[j].pct) + gone);
          sel = -1;
          change();
        });
        box.append(rm);
      }
      if (p.locked) box.append(el("p", "sb-note", "Already invoiced: the name can change, the amount and stages can't."));
      else if (isFixed(p)) box.append(el("p", "sb-note", "Stays " + money(p.fixedCents) + " if the job value changes. Type a % instead to let it move with the value."));
      return box;
    }

    // A new part before the final: half of the biggest unlocked part's share.
    function addPart() {
      var j = -1;
      parts.forEach(function (p, k) { if (!p.locked && !isFixed(p) && (j < 0 || Number(p.pct) > Number(parts[j].pct))) j = k; });
      if (j < 0 || Number(parts[j].pct) < 2) return;
      var half = Math.floor(Number(parts[j].pct) / 2);
      parts[j].pct = round2(Number(parts[j].pct) - half);
      var at = Math.max(1, parts.length - 1);
      var before = parts[at - 1];
      parts.splice(at, 0, { label: "Part " + (parts.length + 1), pct: half, ready: before ? before.ready : "won", next: null, locked: false, invoice: null });
      sel = at;
      change();
    }

    var errEl = el("p", "cc-dialog-error sb-err");
    errEl.setAttribute("role", "alert");
    function run(fn) {
      errEl.textContent = "";
      Promise.resolve()
        .then(fn)
        .then(function (d) { if (d) load(d); })
        .catch(function (e) { errEl.textContent = e && e.message ? e.message : String(e); });
    }

    load(data);
    return { refresh: load };
  }

  window.ccSplitBar = { mount: mount };
})();
