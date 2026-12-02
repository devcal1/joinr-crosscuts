/* Light / dark mode boot script (docs/plans/theme-plan.md). Loaded first in <head>, synchronously, so the
   page paints in the right theme with no flash. Dark is the default (no attribute); light sets
   <html data-theme="light">. The choice is remembered per browser in localStorage["cc-theme"]; the
   shell corrects it from the login's saved choice (GET /api/auth/me) and saves changes. No dependencies. */
(function () {
  "use strict";
  var KEY = "cc-theme";
  var root = document.documentElement;
  function stored() {
    try { return window.localStorage.getItem(KEY) === "light" ? "light" : "dark"; } catch (e) { return "dark"; }
  }
  function apply(theme) {
    if (theme === "light") root.setAttribute("data-theme", "light");
    else root.removeAttribute("data-theme");
  }
  window.ccTheme = {
    get: function () { return root.getAttribute("data-theme") === "light" ? "light" : "dark"; },
    set: function (theme) {
      theme = theme === "light" ? "light" : "dark";
      apply(theme);
      try { window.localStorage.setItem(KEY, theme); } catch (e) { /* private window or blocked storage */ }
    },
  };
  apply(stored());
})();
