// The row of views at the top of /tasks.html and /admintasks.html (0.2.61, docs/plans/simplify-plan.md):
// Mine, Raised by me, All open, Done, and Recurring for admins (users.admin), which is its own page.
//   ccTaskViews.draw(host, current, counts, onPick)
// counts: {mine, raised, open} from GET /api/tasks. onPick(view), when given, changes the view in place;
// without it the views are ordinary links to the Tasks page.
(function () {
  "use strict";
  var VIEWS = [["mine", "Mine"], ["raised", "Raised by me"], ["open", "All open"], ["done", "Done"], ["recurring", "Recurring"]];

  function hrefOf(view) {
    if (view === "recurring") return "/admintasks.html";
    return view === "mine" ? "/tasks.html" : "/tasks.html?view=" + view;
  }

  function draw(host, current, counts, onPick) {
    var can = function (key) { return !!(window.cc && window.cc.can(key)); };
    var focused = host.contains(document.activeElement) ? document.activeElement.getAttribute("data-view") : null;
    host.replaceChildren();
    VIEWS.forEach(function (v) {
      if (!can(v[0] === "recurring" ? "users.admin" : "tasks.use")) return;
      var a = document.createElement("a");
      a.className = "hs-btn";
      a.href = hrefOf(v[0]);
      a.setAttribute("data-view", v[0]);
      if (v[0] === current) a.setAttribute("aria-current", "page");
      a.textContent = v[1];
      if (counts && counts[v[0]] !== undefined) {
        var n = document.createElement("b");
        n.textContent = String(counts[v[0]]);
        a.append(" ", n);
      }
      if (onPick && v[0] !== "recurring") {
        a.addEventListener("click", function (e) {
          if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return; // a new tab, as any link
          e.preventDefault();
          if (v[0] !== current) onPick(v[0]);
        });
      }
      host.append(a);
      if (v[0] === focused) a.focus();
    });
  }

  window.ccTaskViews = { draw: draw, hrefOf: hrefOf };
})();
