// Settings > Catalogue filter (/settings.html#catalogue; 0.2.43, docs/plans/orders-materials-plan.md, Todd
// 2026-12-09). Owner only: nothing is loaded for anyone without catalogue.admin, and the API refuses them.
// Lists the Joinr catalogue items seen on won quotes by Joinr section, each with a switch: Order line or
// Not ordered. Switching one off asks first, saying how many not-yet-ordered lines will drop off how many
// jobs (ordered and received lines stay); switching on says how many lines came back. A section's All on /
// All off works the same way. The server holds every rule (lib/catalogue.js). Text goes in as text nodes.
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var NEW_DAYS = 14;
  var TITLES = {
    boardEdge: "Board & Edge", benchtops: "Benchtops", drawers: "Drawers", innerDrawers: "Inner drawers",
    handles: "Handles", hardware: "Hardware", roomExtras: "Room extras",
  };
  var ORDER = ["boardEdge", "benchtops", "drawers", "innerDrawers", "handles", "hardware", "roomExtras"];
  var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  var items = [];
  var lastQuote = null;
  var show = "all";
  var busy = false;
  var undo = null; // {ids, orderable, label}

  function h(tag, attrs) {
    var el = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (k === "class") el.className = v;
      else if (k === "text") el.textContent = v;
      else if (v === true) el.setAttribute(k, "");
      else if (v !== false && v != null) el.setAttribute(k, v);
    });
    for (var i = 2; i < arguments.length; i++) {
      var c = arguments[i];
      if (c == null || c === false) continue;
      el.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
    }
    return el;
  }

  async function api(method, url, body) {
    var res = await fetch(url, {
      method: method,
      credentials: "same-origin",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    var data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    if (!res.ok) throw new Error((data && data.error) || "Something went wrong (" + res.status + ")");
    return data;
  }

  function day(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || ""));
    return m ? Number(m[3]) + " " + MONTHS[Number(m[2]) - 1] : "";
  }

  function status(msg, kind) {
    var n = $("ctStatus");
    n.replaceChildren();
    n.className = "ct-status " + (kind || "");
    if (msg) n.appendChild(document.createTextNode(msg));
    if (undo && kind === "ok") {
      n.appendChild(document.createTextNode(" "));
      var b = h("button", { type: "button", class: "hs-btn hs-btn-sm hs-btn-quiet", id: "ctUndo", text: "Undo" });
      b.addEventListener("click", runUndo);
      n.appendChild(b);
    }
  }

  const plural = (n, one, many) => n + " " + (n === 1 ? one : many);
  function isNew(it) {
    return Date.now() - Date.parse(it.firstSeenAt) < NEW_DAYS * 86400000;
  }
  function sectionTitle(id) {
    var it = items.find(function (x) { return x.section === id && x.sectionTitle; });
    return (it && it.sectionTitle) || TITLES[id] || id;
  }

  function said(r, orderable, label) {
    if (orderable) {
      return "Switched on: " + label + ". " + (r.returned ? plural(r.returned, "line came", "lines came") + " back on " + plural(r.jobIds.length, "job", "jobs") + ", not sent yet." : "No lines came back.");
    }
    var t = "Switched off: " + label + ". ";
    t += r.dropped ? plural(r.dropped, "not-yet-ordered line", "not-yet-ordered lines") + " dropped off " + plural(r.jobIds.length, "job", "jobs") : "No lines dropped off";
    if (r.ordersRemoved) t += " (" + plural(r.ordersRemoved, "To order line", "To order lines") + " removed from Orders)";
    t += "; ordered lines stay" + (r.kept ? " (" + r.kept + " kept)" : "") + ".";
    return t;
  }

  // ---- drawing ----

  function switchBtn(it) {
    var b = h(
      "button",
      { type: "button", class: "ct-sw", role: "switch", "aria-checked": it.orderable ? "true" : "false", "aria-label": it.name + ": becomes an order line", "data-id": String(it.id) },
      h("span", { class: "ct-track", "aria-hidden": "true" }),
      h("span", { class: "ct-swl", text: it.orderable ? "Order line" : "Not ordered" })
    );
    b.disabled = busy;
    return b;
  }

  function visible() {
    var q = $("ctFind").value.trim().toLowerCase();
    var sec = $("ctSection").value;
    return items.filter(function (it) {
      if (sec && it.section !== sec) return false;
      if (q && it.name.toLowerCase().indexOf(q) < 0) return false;
      if (show === "off" && it.orderable) return false;
      if (show === "new" && !isNew(it)) return false;
      return true;
    });
  }

  function sections() {
    var ids = Array.from(new Set(items.map(function (it) { return it.section; })));
    ids.sort(function (a, b) {
      var ia = ORDER.indexOf(a), ib = ORDER.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
    });
    return ids;
  }

  function render() {
    var segs = document.querySelectorAll(".ct-segb");
    var off = items.filter(function (it) { return !it.orderable; }).length;
    var nw = items.filter(isNew).length;
    segs.forEach(function (b) {
      var k = b.getAttribute("data-show");
      b.textContent = (k === "all" ? "All " + items.length : k === "off" ? "Off " + off : "New " + nw);
      b.setAttribute("aria-pressed", k === show ? "true" : "false");
    });
    $("ctLast").textContent = lastQuote && lastQuote.at ? "Last seen on a quote: " + (lastQuote.quoteNumber ? lastQuote.quoteNumber + ", " : "") + day(lastQuote.at) : "";
    var body = $("ctBody");
    if (!items.length) {
      body.replaceChildren(h("p", { class: "ct-empty", text: "No Joinr catalogue items yet. They appear here as won quotes come in." }));
      return;
    }
    var vis = visible();
    if (!vis.length) {
      body.replaceChildren(h("p", { class: "ct-empty", text: "Nothing matches." }));
      return;
    }
    var tb = h("tbody");
    sections().forEach(function (sec) {
      var rows = vis.filter(function (it) { return it.section === sec; });
      if (!rows.length) return;
      var all = items.filter(function (it) { return it.section === sec; });
      var offN = all.filter(function (it) { return !it.orderable; }).length;
      var acts = h(
        "span",
        { class: "ct-secacts" },
        h("button", { type: "button", class: "hs-btn hs-btn-sm hs-btn-quiet", "data-bulk": sec, "data-on": "1", text: "All on" }),
        h("button", { type: "button", class: "hs-btn hs-btn-sm hs-btn-quiet", "data-bulk": sec, "data-on": "0", text: "All off" })
      );
      tb.appendChild(
        h(
          "tr",
          { class: "ct-sec" },
          h("td", { colspan: "5" }, acts, h("b", { text: sectionTitle(sec) }), h("span", { class: "ct-sub", text: plural(all.length, "item", "items") + (offN ? ", " + offN + " off" : "") + " · Joinr section " + sec }))
        )
      );
      rows.forEach(function (it) {
        tb.appendChild(
          h(
            "tr",
            { class: it.orderable ? "" : "ct-off" },
            h("td", { class: "ct-name" }, it.name, isNew(it) ? h("span", { class: "hs-badge hs-badge-teal ct-new", text: "New" }) : null),
            h("td", { class: "ct-num", text: String(it.jobCount) }),
            h("td", {}, it.lastQuoteNumber || "", " ", h("span", { class: "ct-mut", text: day(it.lastSeenAt) })),
            h("td", { class: "ct-num" + (it.openLines ? "" : " ct-mut"), text: String(it.openLines) }),
            h("td", {}, switchBtn(it))
          )
        );
      });
    });
    body.replaceChildren(
      h(
        "table",
        { class: "ct-table" },
        h(
          "thead",
          {},
          h("tr", {}, h("th", { scope: "col", text: "Joinr item" }), h("th", { scope: "col", class: "ct-num", text: "On jobs" }), h("th", { scope: "col", text: "Last seen" }), h("th", { scope: "col", class: "ct-num", text: "Not-yet-ordered lines" }), h("th", { scope: "col", text: "Becomes" }))
        ),
        tb
      )
    );
  }

  // ---- switching ----

  function askOff(list, label, back) {
    var lines = list.reduce(function (s, it) { return s + it.openLines; }, 0);
    var jobs = list.reduce(function (s, it) { return s + it.openJobs; }, 0);
    var box = $("ctConfirm");
    var keep = h("button", { type: "button", class: "hs-btn hs-btn-sm", text: "Keep " + (list.length === 1 ? "it" : "them") + " on" });
    var go = h("button", { type: "button", class: "hs-btn hs-btn-sm hs-btn-check", text: "Switch off" });
    var panel = h(
      "div",
      { class: "ct-confirm", role: "alertdialog", "aria-labelledby": "ctConfirmH" },
      h("h2", { id: "ctConfirmH", text: "Switch off " + label + "?" }),
      h(
        "p",
        {},
        lines
          ? "Not-yet-ordered lines will drop off " + plural(jobs, "open job", "open jobs") + " (" + plural(lines, "line", "lines") + "). That includes lines sent to Ordering but not yet ordered: their To order lines on Ordering > Orders go too. Ordered and received lines stay, and so do lines covered from stock."
          : "No job has a not-yet-ordered line of " + (list.length === 1 ? "it" : "them") + ", so nothing drops off. Ordered and received lines stay."
      ),
      h("div", { class: "ct-confirmacts" }, keep, go)
    );
    box.replaceChildren(panel);
    go.focus();
    return new Promise(function (resolve) {
      function done(v) {
        box.replaceChildren();
        if (back && back.isConnected) back.focus();
        resolve(v);
      }
      keep.addEventListener("click", function () { done(false); });
      go.addEventListener("click", function () { done(true); });
      panel.addEventListener("keydown", function (e) { if (e.key === "Escape") done(false); });
    });
  }

  async function setItems(list, orderable, label, opener) {
    if (busy || !list.length) return;
    if (!orderable && !(await askOff(list, label, opener))) return;
    busy = true;
    render();
    status("Saving...", "");
    try {
      var r;
      if (list.length === 1) r = await api("PATCH", "/api/catalogue-items/" + list[0].id, { orderable: orderable });
      else r = await api("POST", "/api/catalogue-items/bulk", { ids: list.map(function (it) { return it.id; }), orderable: orderable });
      undo = { ids: list.map(function (it) { return it.id; }), orderable: !orderable, label: label };
      await load();
      busy = false;
      render();
      status(said(r, orderable, label), "ok");
    } catch (e) {
      busy = false;
      try { await load(); } catch (e2) { /* offline: draw the list as it was, with the switches working */ }
      render();
      status(e.message, "err");
    }
    var again = opener && opener.getAttribute("data-id") && document.querySelector('.ct-sw[data-id="' + opener.getAttribute("data-id") + '"]');
    if (again) again.focus();
  }

  async function runUndo() {
    if (!undo) return;
    var u = undo;
    undo = null;
    var list = items.filter(function (it) { return u.ids.indexOf(it.id) >= 0; });
    await setItems(list, u.orderable, u.label, null);
  }

  async function load() {
    var r = await api("GET", "/api/catalogue-items");
    items = r.items;
    lastQuote = r.lastQuote;
    var sel = $("ctSection");
    var cur = sel.value;
    sel.replaceChildren(h("option", { value: "", text: "All sections" }));
    sections().forEach(function (s) { sel.appendChild(h("option", { value: s, text: sectionTitle(s) })); });
    sel.value = cur;
  }

  document.addEventListener("click", function (ev) {
    var t = ev.target.closest && ev.target.closest("button");
    if (!t || t.disabled || !t.closest('[data-pane="catalogue"]')) return;
    if (t.classList.contains("ct-sw")) {
      var it = items.find(function (x) { return x.id === Number(t.getAttribute("data-id")); });
      if (it) setItems([it], !it.orderable, it.name, t);
    } else if (t.hasAttribute("data-bulk")) {
      var sec = t.getAttribute("data-bulk");
      var on = t.getAttribute("data-on") === "1";
      var list = items.filter(function (x) { return x.section === sec && x.orderable !== on; });
      if (!list.length) {
        status("Every item in " + sectionTitle(sec) + " is already " + (on ? "on" : "off") + ".", "");
        return;
      }
      setItems(list, on, plural(list.length, "item", "items") + " in " + sectionTitle(sec), t);
    } else if (t.hasAttribute("data-show")) {
      show = t.getAttribute("data-show");
      render();
    }
  });
  $("ctFind").addEventListener("input", render);
  $("ctSection").addEventListener("change", render);

  if (window.cc && window.cc.ready) {
    window.cc.ready.then(function () {
      if (window.cc.can("catalogue.admin")) load().then(render, function (e) { status(e.message, "err"); });
    });
  }
})();
