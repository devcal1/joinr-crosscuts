/* Dark / light / teal boot script (docs/plans/theme-plan.md, theme-teal-plan.md). Loaded first in <head>,
   synchronously, so the page paints in the right theme with no flash. Dark is the default (no attribute);
   light sets <html data-theme="light"> and teal sets data-theme="teal". The choice is remembered per browser in localStorage["cc-theme"]; the
   shell corrects it from the login's saved choice (GET /api/auth/me) and saves changes. No dependencies. */
(function () {
  "use strict";
  var KEY = "cc-theme";
  var root = document.documentElement;
  function clean(theme) { return theme === "light" || theme === "teal" ? theme : "dark"; }
  function stored() {
    try { return clean(window.localStorage.getItem(KEY)); } catch (e) { return "dark"; }
  }
  function apply(theme) {
    if (theme === "light" || theme === "teal") root.setAttribute("data-theme", theme);
    else root.removeAttribute("data-theme");
  }
  window.ccTheme = {
    get: function () { return clean(root.getAttribute("data-theme")); },
    set: function (theme) {
      theme = clean(theme);
      apply(theme);
      try { window.localStorage.setItem(KEY, theme); } catch (e) { /* private window or blocked storage */ }
    },
  };
  apply(stored());
})();
