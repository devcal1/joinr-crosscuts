// The invoice split bar (0.2.37, docs/plans/invoices-tab-plan.md; Todd chose mockup C). Shared by
// the job page's Invoices section and Accounts > Invoices (each job's split and the company default).
//
//   ccSplitBar.mount(host, cfg) -> { refresh(data) }
//     cfg.data      the split: { parts: [{label, pct, ready, next, cents?, locked?, invoice?}],
//                   valueCents?, extras?: {count, cents}, stages: [{value, label}], readyStages, nextStages }
//     cfg.editable  true for invoices.edit holders
//     cfg.onSave    (parts) => Promise of new data; called by Save
//     cfg.onReset   optional () => Promise of new data; shows "Reset to default"
//     cfg.title     optional heading text
//
// One bar across the job value: drag a teal divider (or focus it and use the arrow keys) to move %
// between two parts, click a part to edit its name, exact %, "ready at" and "moves job to". Parts
// already invoiced (issued, paid or sent) are locked. Everything is text content, never innerHTML.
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
        return { label: p.label, pct: p.pct, ready: p.ready, next: p.next, locked: !!p.locked, invoice: p.invoice || null };
      });
      sel = -1;
      dirty = false;
      render();
    }
    function total() {
      return round2(parts.reduce(function (s, p) { return s + Number(p.pct || 0); }, 0));
    }
    function centsOf(i) {
      var v = data.valueCents;
      if (v == null) return null;
      var share = function (p) { return Math.round((v * Math.round(Number(p.pct) * 100)) / 10000); };
      if (i < parts.length - 1) return share(parts[i]);
      var s = 0;
      for (var k = 0; k < parts.length - 1; k++) s += share(parts[k]);
      return v - s;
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
      render();
    }

    // Drag a divider between parts i and i+1.
    function startDrag(i, ev, bar) {
      if (!cfg.editable || parts[i].locked || parts[i + 1].locked) return;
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
      if (!cfg.editable || parts[i].locked || parts[i + 1].locked) return;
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
        seg.append(el("span", "sb-seg-main", pctText(p.pct) + (c != null ? " · " + money(c) : "")));
        seg.append(el("span", "sb-seg-sub", p.label + ": " + labelOf(p.ready) + " → " + labelOf(p.next)));
        var st = statusOf(p);
        if (st) seg.append(el("span", "sb-seg-st", st));
        seg.title = p.label + ", " + pctText(p.pct) + (c != null ? ", " + money(c) : "") + (st ? ", " + st : "");
        seg.setAttribute("aria-label", seg.title + ". Ready at " + labelOf(p.ready) + ", sending moves the job to " + labelOf(p.next));
        seg.addEventListener("click", function () {
          sel = sel === i ? -1 : i;
          render();
        });
        bar.append(seg);
        if (i < parts.length - 1) {
          var canMove = cfg.editable && !p.locked && !parts[i + 1].locked;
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

      if (sel >= 0 && parts[sel]) root.append(editor(sel));

      var foot = el("div", "sb-foot");
      var left = el("div", "sb-actions");
      if (cfg.editable) {
        var add = el("button", "hs-btn hs-btn-sm", "Add part");
        add.type = "button";
        add.disabled = parts.length >= 6 || !parts.some(function (p) { return !p.locked && Number(p.pct) >= 2; });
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
          save.disabled = total() !== 100;
          save.addEventListener("click", function () {
            run(function () {
              return cfg.onSave(parts.map(function (p) { return { label: p.label, pct: Number(p.pct), ready: p.ready, next: p.next }; }));
            });
          });
          left.append(cancel, save);
        }
      }
      foot.append(left);
      var right = el("div", "sb-total");
      var t = total();
      right.append(el("span", t === 100 ? "sb-ok" : "sb-warn", "Total " + pctText(t)));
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
        // Take the difference from the next unlocked part (the one before, for the last part).
        var j = -1;
        for (var k = i + 1; k < parts.length; k++) if (!parts[k].locked) { j = k; break; }
        if (j < 0) for (var k2 = i - 1; k2 >= 0; k2--) if (!parts[k2].locked) { j = k2; break; }
        var d = round2(v - Number(p.pct));
        if (j >= 0 && Number(parts[j].pct) - d >= 1) parts[j].pct = round2(Number(parts[j].pct) - d);
        p.pct = v;
        change();
      });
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
      box.append(field("Name", name), field("%", pct), field("Ready at", ready), field("Sending moves job to", next));
      if (cfg.editable && !p.locked && parts.length > 1) {
        var rm = el("button", "hs-btn hs-btn-sm hs-btn-stop", "Remove part");
        rm.type = "button";
        rm.addEventListener("click", function () {
          var gone = Number(p.pct);
          parts.splice(i, 1);
          // Its share goes to the neighbouring unlocked part.
          var j = -1;
          for (var k = Math.min(i, parts.length - 1); k >= 0; k--) if (!parts[k].locked) { j = k; break; }
          if (j < 0) for (var k2 = i; k2 < parts.length; k2++) if (!parts[k2].locked) { j = k2; break; }
          if (j >= 0) parts[j].pct = round2(Number(parts[j].pct) + gone);
          sel = -1;
          change();
        });
        box.append(rm);
      }
      if (p.locked) box.append(el("p", "sb-note", "Already invoiced: the name can change, the % and stages can't."));
      return box;
    }

    // A new part before the final: half of the biggest unlocked part's share.
    function addPart() {
      var j = -1;
      parts.forEach(function (p, k) { if (!p.locked && (j < 0 || Number(p.pct) > Number(parts[j].pct))) j = k; });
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
