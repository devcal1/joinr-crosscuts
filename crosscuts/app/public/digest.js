// Monday Ordering digest page (0.2.41, docs/plans/agents-digest-plan.md). Shows one digest (?id=N, or
// the newest), its summary and the figures behind it, and the last 12 digests. ?preview=1 builds one
// without storing or sending it (agent.manage). Everything is built as text nodes.
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var params = new URLSearchParams(location.search);
  var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  var DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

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

  async function api(method, url) {
    var res = await fetch(url, { method: method, credentials: "same-origin", headers: { Accept: "application/json", "Content-Type": "application/json" }, body: method === "POST" ? "{}" : undefined });
    var data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    if (!res.ok) throw new Error((data && data.error) || "Something went wrong (" + res.status + ")");
    return data;
  }

  function day(s) {
    if (!s) return "";
    var d = new Date(s.slice(0, 10) + "T00:00:00Z");
    return DAYS[d.getUTCDay()] + " " + d.getUTCDate() + " " + MONTHS[d.getUTCMonth()] + " " + d.getUTCFullYear();
  }
  function shortDay(s) {
    if (!s) return "";
    var d = new Date(s.slice(0, 10) + "T00:00:00Z");
    return DAYS[d.getUTCDay()] + " " + d.getUTCDate() + " " + MONTHS[d.getUTCMonth()];
  }

  function showError(msg) {
    $("dgError").textContent = msg || "";
    $("dgError").hidden = !msg;
  }

  function jobLabel(i) {
    return (i.jobNumber ? i.jobNumber + " " : "") + i.jobName;
  }

  // One item row: the job (linked when it is a job) and a side note.
  function itemRow(i, side) {
    var name = i.jobId ? h("a", { href: "/job.html?id=" + encodeURIComponent(i.jobId), text: jobLabel(i) }) : h("span", { text: i.jobName });
    var first = h("span", {}, [name, i.supplier ? " · " + i.supplier : ""]);
    return h("li", {}, [first, side ? h("span", { class: "dg-side", text: side }) : null]);
  }

  function figure(title, count, href, rows, noneText) {
    var head = h("h2", {}, [count === null ? h("span", { class: "dg-count dg-count-blank", text: "0", "aria-hidden": "true" }) : h("span", { class: "dg-count", text: String(count) }), href ? h("a", { href: href, text: title }) : h("span", { text: title })]);
    var box = h("section", { class: "dg-fig" + (count === 0 ? " dg-zero" : "") }, [head]);
    if (rows && rows.length) box.appendChild(h("ul", {}, rows));
    else if (noneText) box.appendChild(h("p", { class: "dg-none", text: noneText }));
    return box;
  }

  function renderFigures(f) {
    var out = [];
    var sup = (f.toOrder.bySupplier || []).slice(0, 8).map(function (g) {
      return h("li", {}, [h("span", { text: g.supplier || "No supplier yet" }), h("span", { class: "dg-side", text: g.lines + (g.lines === 1 ? " line, " : " lines, ") + g.jobs + (g.jobs === 1 ? " job" : " jobs") })]);
    });
    out.push(figure("To order, by supplier", f.toOrder.lines, "/orders.html", sup, "Nothing to order."));
    out.push(figure("Oldest still to order", null, "/orders.html", f.toOrder.oldest.map(function (i) { return itemRow(i, ""); }), "None."));
    out.push(figure("Overdue deliveries", f.overdue.lines, "/deliveries.html", f.overdue.oldest.map(function (i) { return itemRow(i, "due " + shortDay(i.expectedDate)); }), "None overdue."));
    out.push(figure("Due this week", f.dueThisWeek.lines, "/deliveries.html", f.dueThisWeek.first.map(function (i) { return itemRow(i, shortDay(i.expectedDate)); }), "Nothing due this week."));
    out.push(figure("Ordered, no expected date", f.noExpectedDate.lines, "/deliveries.html", f.noExpectedDate.oldest.map(function (i) { return itemRow(i, ""); }), "Every ordered line has a date."));
    out.push(figure("All ordered, no install date", f.needsInstall.jobs, null, f.needsInstall.oldest.map(function (j) { return itemRow(j, j.requestedInstallDate ? "requested " + shortDay(j.requestedInstallDate) : "no requested date"); }), "None."));
    var stockRows = (f.stockToOrder.months || []).map(function (m) { return h("li", {}, [h("span", { text: m.label }), h("span", { class: "dg-side", text: m.toOrder + (m.toOrder === 1 ? " line" : " lines") })]); });
    out.push(figure("Stock lines to order", f.stockToOrder.lines, "/orders.html", stockRows, "None."));
    var countRows = [];
    if (f.stockCount) countRows.push(h("li", {}, [h("span", { text: "Count for " + f.stockCount.label }), h("span", { class: "dg-side", text: f.stockCount.overdue ? "overdue" : "due" })]));
    (f.countsNotSent || []).forEach(function (c) { countRows.push(h("li", {}, [h("span", { text: c.label }), h("span", { class: "dg-side", text: "counted, not sent" })])); });
    out.push(figure("Stock count", countRows.length, "/stock.html", countRows, "Nothing due or waiting to send."));
    $("dgFigures").replaceChildren.apply($("dgFigures"), out);
  }

  function render(d, current) {
    $("dgTitle").textContent = "Ordering digest";
    var bits = [d.week ? "Week of " + day(d.week) : "Built " + day(d.figures.today)];
    bits.push(d.source === "claude" ? "Summary written by Claude from the figures below" : "Summary not available this week; figures below");
    if (d.createdAt) bits.push("sent " + day(new Date(d.createdAt).toLocaleDateString("en-CA", { timeZone: "Australia/Sydney" })));
    if (d.forced) bits.push("sent with Send now");
    $("dgMeta").textContent = bits.join(" · ");
    $("dgSummary").textContent = d.summary;
    renderFigures(d.figures);
    $("dgView").hidden = false;
    document.title = "Ordering digest " + shortDay(d.week || d.figures.today) + " - Crosscuts";
    return current;
  }

  function renderList(rows, currentId) {
    if (!rows.length) return;
    $("dgListRows").replaceChildren.apply(
      $("dgListRows"),
      rows.map(function (r) {
        return h("div", { class: "dg-row" + (r.id === currentId ? " dg-current" : "") }, [
          h("a", { href: "/digest.html?id=" + r.id, text: day(r.week) + (r.forced ? " (Send now)" : "") }),
          h("span", { text: r.title.replace(/^Monday Ordering digest: /, "") }),
        ]);
      })
    );
    $("dgList").hidden = false;
  }

  async function load() {
    showError("");
    try {
      if (params.get("preview") === "1") {
        var p = await api("POST", "/api/agents/digests/preview");
        $("dgBanner").textContent = p.empty
          ? "Preview: every figure is zero, so no digest would be sent."
          : "Preview only: not stored or sent." + (p.helpersOn ? "" : " The helpers are switched off, so Monday's digest won't be sent.");
        $("dgBanner").hidden = false;
        render({ week: null, figures: p.figures, summary: p.empty ? "Nothing to report." : p.summary, source: p.source });
        return;
      }
      var list = (await api("GET", "/api/agents/digests")).digests || [];
      var id = Number(params.get("id")) || (list[0] && list[0].id);
      if (!id) {
        $("dgMeta").textContent = "No digest yet. The first goes out on a Monday at 7:00 when there is something to report.";
        return;
      }
      render(await api("GET", "/api/agents/digests/" + id));
      renderList(list, id);
    } catch (e) {
      showError(e.message);
    }
  }

  $("dgPrint").addEventListener("click", function () { window.print(); });
  load();
})();
