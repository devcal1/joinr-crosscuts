// Helper handbook page (0.2.38, docs/plans/agents-contracts.md section 8). Read with the helper's key;
// the owner (agent.owner) sees Edit and Versions. The text is shown formatted: # headings, - lists,
// | tables |, **bold**. Nothing here is trusted as HTML: everything is built as text nodes.
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var dept = new URLSearchParams(location.search).get("dept") || "ordering";
  var LABELS = { ordering: "Ordering", projects: "Projects" };
  // Release 1.1: the Ordering helper reads both handbooks; each links to the other.
  var OTHER = { ordering: "projects", projects: "ordering" };
  var current = null;

  function h(tag, attrs, children) {
    var el = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === "class") el.className = attrs[k];
      else if (k === "text") el.textContent = attrs[k];
      else el.setAttribute(k, attrs[k]);
    });
    (children || []).forEach(function (c) { if (c) el.appendChild(typeof c === "string" ? document.createTextNode(c) : c); });
    return el;
  }

  async function api(method, url, body) {
    var opts = { method: method, credentials: "same-origin", headers: { Accept: "application/json" } };
    if (body !== undefined) { opts.headers["Content-Type"] = "application/json"; opts.body = JSON.stringify(body); }
    var res = await fetch(url, opts);
    var data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    if (!res.ok) throw new Error((data && data.error) || "Something went wrong (" + res.status + ")");
    return data;
  }

  function inline(parent, text) {
    String(text).split(/(\*\*[^*]+\*\*)/).forEach(function (p) {
      if (/^\*\*[^*]+\*\*$/.test(p)) parent.appendChild(h("strong", { text: p.slice(2, -2) }));
      else if (p) parent.appendChild(document.createTextNode(p.replace(/`/g, "")));
    });
  }

  function render(text) {
    var view = $("hbView");
    view.replaceChildren();
    var lines = String(text || "").split("\n");
    var list = null, para = [];
    function flush() {
      if (para.length) { var p = h("p"); inline(p, para.join(" ")); view.appendChild(p); para = []; }
    }
    for (var i = 0; i < lines.length; i++) {
      var l = lines[i];
      if (!l.trim()) { flush(); list = null; continue; }
      var m = /^(#{1,4})\s+(.*)$/.exec(l);
      if (m) { flush(); list = null; var hd = h(m[1].length <= 2 ? "h2" : "h3"); inline(hd, m[2]); view.appendChild(hd); continue; }
      if (/^---+$/.test(l.trim())) { flush(); list = null; continue; }
      if (/^\|/.test(l)) {
        flush(); list = null;
        var rows = [];
        while (i < lines.length && /^\|/.test(lines[i])) { rows.push(lines[i]); i++; }
        i--;
        var cells = function (r) { return r.replace(/^\||\|$/g, "").split("|").map(function (c) { return c.trim(); }); };
        var table = h("table");
        var head = h("tr");
        cells(rows[0]).forEach(function (c) { var th = h("th"); inline(th, c); head.appendChild(th); });
        table.appendChild(h("thead", {}, [head]));
        var tb = h("tbody");
        rows.slice(2).forEach(function (r) {
          var tr = h("tr");
          cells(r).forEach(function (c) { var td = h("td"); inline(td, c); tr.appendChild(td); });
          tb.appendChild(tr);
        });
        table.appendChild(tb);
        view.appendChild(table);
        continue;
      }
      var li = /^\s*(?:[-*]|\d+\.)\s+(.*)$/.exec(l);
      if (li) {
        flush();
        if (!list) { list = h("ul"); view.appendChild(list); }
        var item = h("li"); inline(item, li[1]); list.appendChild(item);
        continue;
      }
      list = null;
      para.push(l.trim());
    }
    flush();
  }

  function showError(msg) { $("hbError").textContent = msg || ""; $("hbError").hidden = !msg; }

  function fill(d) {
    current = d;
    render(d.body);
    $("hbMeta").textContent = d.updatedAt
      ? "Last changed " + new Date(d.updatedAt).toLocaleString("en-AU", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }) + (d.updatedBy ? " by " + d.updatedBy : "")
      : "";
  }

  function count() { $("hbCount").textContent = $("hbBody").value.length + " of 30000 characters"; }

  async function load() {
    $("hbTitle").textContent = (LABELS[dept] || dept) + " helper handbook";
    document.title = (LABELS[dept] || dept) + " helper handbook - Crosscuts";
    var other = OTHER[dept];
    if (other) {
      $("hbSwitch").replaceChildren(
        document.createTextNode("The helper also reads the "),
        h("a", { href: "/handbook.html?dept=" + other, text: LABELS[other] + " handbook" }),
        document.createTextNode(".")
      );
    }
    try {
      fill(await api("GET", "/api/agents/handbooks/" + encodeURIComponent(dept)));
    } catch (err) { showError(err.message); }
  }

  async function loadVersions() {
    var data = await api("GET", "/api/agents/handbooks/" + encodeURIComponent(dept) + "/versions");
    var rows = $("hbVersionRows");
    rows.replaceChildren();
    if (!data.versions.length) rows.appendChild(h("p", { class: "hb-meta", text: "No earlier versions yet." }));
    data.versions.forEach(function (v) {
      var btn = h("button", { class: "hs-btn hs-btn-sm", type: "button", text: "Restore" });
      btn.addEventListener("click", async function () {
        if (!confirm("Put this earlier version back? The current text is kept as a version too.")) return;
        try { fill(await api("POST", "/api/agents/handbooks/" + encodeURIComponent(dept) + "/versions/" + v.id + "/restore")); await loadVersions(); }
        catch (err) { showError(err.message); }
      });
      rows.appendChild(h("div", { class: "hb-version" }, [
        h("span", { text: new Date(v.savedAt).toLocaleString("en-AU", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }) + (v.savedBy ? ", " + v.savedBy : "") + ", " + v.length + " characters" }),
        btn,
      ]));
    });
  }

  function editing(on) {
    $("hbForm").hidden = !on;
    $("hbView").hidden = on;
    $("hbEdit").hidden = on;
    if (on) { $("hbBody").value = current ? current.body : ""; count(); $("hbBody").focus(); }
  }

  $("hbBody").addEventListener("input", count);
  $("hbEdit").addEventListener("click", function () { editing(true); });
  $("hbCancel").addEventListener("click", function () { editing(false); });
  $("hbForm").addEventListener("submit", async function (e) {
    e.preventDefault();
    showError("");
    $("hbSave").disabled = true;
    try { fill(await api("PUT", "/api/agents/handbooks/" + encodeURIComponent(dept), { body: $("hbBody").value })); editing(false); }
    catch (err) { showError(err.message); }
    finally { $("hbSave").disabled = false; }
  });
  $("hbVersions").addEventListener("click", async function () {
    var box = $("hbVersionList");
    box.hidden = !box.hidden;
    if (!box.hidden) { try { await loadVersions(); } catch (err) { showError(err.message); } }
  });

  function start(cc) {
    if (cc && cc.can && cc.can("agent.owner")) { $("hbEdit").hidden = false; $("hbVersions").hidden = false; }
    load();
  }
  document.addEventListener("cc:ready", function () { start(window.cc); });
})();
