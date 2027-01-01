// Crosscuts shared shell: the top bar used by every page except login, setup
// and photo search (Todd, 2026-10-13: the board and Workers use it too).
//
//   <div id="cc-shell"></div>
//   <script src="/shell/shell.js"></script>
//
// Self-contained, no framework. Reads GET /api/auth/me, shows only the
// departments the user may use, and exposes window.cc = { me, can(key), ... }.
// Fires `cc:ready` on document once the user is known (also: cc.ready promise).
(function () {
  "use strict";
  if (window.cc && window.cc.__shell) return;

  // The loading cursor (shell/busy.js, the seventh named exception in CLAUDE.md). Every page loads it
  // from its <head>; a page that does not still gets it from here (later, so it misses early requests).
  if (!window.ccBusy) {
    var busyScript = document.createElement("script");
    busyScript.src = window.ccPage.asset("/shell/busy.js");
    document.head.appendChild(busyScript);
  }

  // Menu 3.1 (docs/plans/menu-plan.md): the bar is the wordmark, a Dashboard link, one button per
  // department (each opens a short list of its pages), then a fixed right-hand cluster for
  // everyone: Planner, Tasks, Messages, Alerts and the user's name. A department shows only the
  // pages the user can see, and only when there is at least one. dept = the layer colour its
  // thin rule takes (the fourth named exception in CLAUDE.md); Photos and Admin stay plain.
  var DEPARTMENTS = [
    {
      id: "scheduling",
      // The department's Notes page: the last line of its list (Todd, 2026-12-21).
      home: { href: "/notes.html?dept=scheduling", key: "notes.scheduling" },
      label: "Scheduling",
      dept: "scheduling",
      items: [
        { label: "Board", href: "/schedule.html", key: "board.view" },
        // 0.2.32 (Todd, 2026-12-04): Pipeline is in Projects only.
        // 0.2.61 (Todd, 2026-12-21): the weekly check has its own line (it sits on the notes page).
        { label: "Morning check", href: "/notes.html?dept=scheduling#morningCheck", key: "board.edit" },
        // 0.2.61: was Admin > Availability.
        { label: "Leave", href: "/availability.html", key: "leave.edit" },
        { label: "Workers", href: "/workers.html", key: "workers.edit" },
      ],
    },
    {
      id: "design",
      // 0.2.32 (Todd, 2026-12-04): Projects message board hidden. The name opens /projects.html (the
      // Projects dashboard and Intake, no notes wall); /notes.html?dept=design still works by URL.
      home: { href: "/projects.html", key: ["notes.design", "design.view"] },
      label: "Projects",
      dept: "design",
      items: [
        { label: "Jobs", href: "/jobs.html", key: "jobs.view" },
        { label: "Pipeline", href: "/pipeline.html", key: "jobs.view" },
        // 0.2.32 (Todd, 2026-12-04): Benchtops moved from the menu to a Tools tile.
        // 2026-10-18 (Todd): the tools page holds the batten calculator (and later tools).
        { label: "Tools", href: "/tools.html", key: "design.view" },
      ],
    },
    {
      // Ordering (Todd, 2026-10-12): its own department. M10: Orders by orders.view (no job pages
      // needed); Deliveries for whoever receives them. M11 (docs/plans/m11-contracts.md section 10):
      // the drawer, stock and paint orders and the board stocktake.
      id: "ordering",
      // 0.2.32 (Todd, 2026-12-04): Ordering message board hidden. No home, so the name just opens
      // the menu (like Photos); /notes.html?dept=ordering still works by URL.
      label: "Ordering",
      dept: "ordering",
      items: [
        { label: "Orders", href: "/orders.html", key: "orders.view" },
        { label: "Deliveries", href: "/deliveries.html", key: "orders.receive" },
        // 0.2.32 (Todd, 2026-12-04): Drawer order page removed.
        // 0.2.61: the three counts and To reserve are one page (lib/pages.js opens it to any of their keys).
        { label: "Stock", href: "/stock.html", key: ["stock.count", "stock.order", "orders.mark_ordered"] },
        // 0.2.32 (Todd, 2026-12-04): Paint order page removed.
      ],
    },
    {
      id: "accounts",
      // The department's Notes page: the last line of its list (Todd, 2026-12-21).
      home: { href: "/notes.html?dept=accounts", key: "notes.accounts" },
      label: "Accounts",
      dept: "accounts",
      items: [
        // 0.2.37 (docs/plans/invoices-tab-plan.md): the invoicing work list, first in Accounts.
        { label: "Invoices", href: "/invoices.html", key: "accounts.view" },
        // 0.2.61: Overdue Invoices is its third view, Payments and overdue (/accounts.html).
        { label: "Pay runs", href: "/payruns.html", key: "accounts.view" },
        { label: "BAS sales", href: "/bas.html", key: "accounts.view" },
        { label: "Supplier accounts", href: "/suppliers.html", key: "accounts.view" },
        // M13 (docs/plans/m13-contracts.md section 9): owner-only key, grantable to an Accounts login.
        // 0.2.7 (docs/plans/m28-contracts.md section 4): or loans.maintain (an array: any one will do).
        { label: "Loans", href: "/loans.html", key: ["loans.manage", "loans.maintain"] },
        // 0.2.12: the company card ledger, same access as Loans.
        { label: "AMEX", href: "/amex.html", key: ["loans.manage", "loans.maintain"] },
        { label: "Reports", href: "/reports.html", key: "accounts.view" },
        // M13 (docs/plans/m13-contracts.md section 9): owner-only key. 0.2.61: was in Admin.
        { label: "Bonuses", href: "/bonuses.html", key: "bonuses.manage" },
      ],
    },
    {
      // 0.2.2 (docs/plans/m23-contracts.md section 7): Workshop, the sixth department. Its name opens
      // the Workshop notes wall; M27 adds Maintenance under it. Plain, like Photos and Admin (no rule).
      id: "workshop",
      home: { href: "/notes.html?dept=workshop", key: "notes.workshop" },
      label: "Workshop",
      // 0.2.4: the end-of-shift report.
      items: [
        { label: "End of shift", href: "/shift.html", key: "shift.report" },
        // 0.2.6 (docs/plans/m27-contracts.md sections 4 and 5).
        { label: "Maintenance", href: "/maintenance.html", key: "maintenance.manage" },
        // 0.2.7 (m28-contracts.md section 1): the register and its bookings. 0.2.61: listed here only,
        // accounts staff included.
        { label: "Vehicles", href: "/vehicles.html", key: ["accounts.view", "maintenance.manage"] },
      ],
    },
    {
      id: "photos",
      label: "Photos",
      items: [
        { label: "Photos", href: "/search.html", key: ["photos.search", "photos.admin"] },
        // 0.2.61: Photo admin and To approve are tabs of this page. The count of photos waiting is added by photoCount().
      ],
    },
    {
      id: "admin",
      // The department's Notes page: the last line of its list (Todd, 2026-12-21).
      home: { href: "/notes.html?dept=admin", key: "notes.admin" },
      label: "Admin",
      items: [
        // 0.2.61: Users and Employees are one page; each tab needs its own key.
        { label: "People", href: "/employees.html", key: ["accounts.view", "users.admin"] },
        // 0.2.48 (docs/plans/documents-plan.md): admin files in folders, with expiry dates and a bell.
        { label: "Documents", href: "/documents.html", key: "accounts.view" },
        { label: "Audit", href: "/audit.html", key: "audit.view" },
        // 0.2.60 (docs/plans/simplify-plan.md): the app's setup, one section at a time. 0.2.61: and the
        // benchtop lists, the catalogue filter (owner only) and the automatic messages.
        { label: "Settings", href: "/settings.html", key: "users.admin" },
        // M13 (docs/plans/m13-contracts.md section 9): owner-only key.
        { label: "Alarms", href: "/alarms.html", key: "alarms.manage" },
      ],
    },
  ];

  // 0.2.61 (Todd, 2026-12-21: trimmed department menus, with the merges; docs/plans/simplify-plan.md):
  // two pages that share one menu entry. Each keeps its address and its key; the entry opens the first
  // one this person may see, and a row of tabs under the bar leads to the other.
  var MERGES = [
    { label: "Reports", pages: ["/reports.html", "/bas.html"] },
    { label: "Loans and AMEX", pages: ["/loans.html", "/amex.html"] },
  ];

  // Pages that belong to a nav link but have a different path.
  var PAGE_ALIASES = {
    "/job.html": "/jobs.html",
    "/invoice.html": "/invoices.html",
    "/payrun.html": "/payruns.html",
    "/payprint.html": "/payruns.html",
    // M13 (docs/plans/m13-contracts.md section 9).
    "/bonusprint.html": "/bonuses.html",
    "/loanprint.html": "/loans.html",
    "/amexprint.html": "/amex.html",
    // 2026-10-18: the batten calculator is a tool, so the menu lights up Tools.
    "/battens.html": "/tools.html",
    "/index.html": "/",
    // 0.2.0: the benchtop designer and its print belong to Benchtops.
    // 0.2.32 (Todd, 2026-12-04): Benchtops moved from the menu to a Tools tile, so they light up Tools.
    "/stone.html": "/tools.html",
    "/benchtop.html": "/tools.html",
    "/benchtopprint.html": "/tools.html",
    // 0.2.1: a job's project page and its printed order list belong to the Pipeline.
    "/project.html": "/jobs.html",
    "/projectorder.html": "/jobs.html",
    // 0.2.61: pages that became a part of another one. The server forwards the old addresses
    // (lib/pages.js FORWARDS); these keep their alerts counted on the right entry.
    "/accounts.html": "/invoices.html",
    "/boards.html": "/stock.html",
    "/edges.html": "/stock.html",
    "/reserve.html": "/stock.html",
    "/admin.html": "/search.html",
    "/photoapprove.html": "/search.html",
    "/users.html": "/employees.html",
    "/benchtopadmin.html": "/settings.html",
    "/catalogue.html": "/settings.html",
  };

  var path = location.pathname;
  var onAuthPage = /^\/(login|setup)\.html$/.test(path);

  var perms = new Set();
  var devMode = false;
  // Away from the workshop, for the roles with a short list of pages (lib/remote.js): their tabs, else null.
  var awayTabs = null;
  var resolveReady;
  var cc = (window.cc = {
    __shell: true,
    me: null,
    session: null,
    dev: false,
    loaded: false,
    can: function (key) {
      return devMode || perms.has(key);
    },
    ready: new Promise(function (resolve) {
      resolveReady = resolve;
    }),
    // Alerts, for pages that show them too (the dashboard).
    // Deferred, so the click that asked for it finishes bubbling (and reaches the outside-click
    // handler) before the panel opens.
    openAlerts: function () { setTimeout(openAlerts, 0); },
    openAlert: function (n) { openAlert(n); },
    refreshAlerts: function () { return pollCount(); },
    // M4: re-poll the Tasks, Messages and Alerts counts now (after reading messages, closing a task).
    refreshCounts: function () { return pollCount(); },
    timeAgo: function (iso) { return timeAgo(iso); },
  });

  // ---------- small DOM helpers ----------
  function h(tag, attrs, children) {
    var el = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        var v = attrs[k];
        if (v === false || v === null || v === undefined) return;
        if (k === "class") el.className = v;
        else if (k === "text") el.textContent = v;
        else if (k.slice(0, 2) === "on") el.addEventListener(k.slice(2), v);
        else el.setAttribute(k, v === true ? "" : v);
      });
    }
    (children || []).forEach(function (c) {
      if (c) el.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
    });
    return el;
  }

  function ensureStyles() {
    ["/shell/shell.css", "/tokens.css"].forEach(window.ccPage.style);
  }

  // ---------- auth redirect + requests ----------
  function loginUrl(locked) {
    var next = encodeURIComponent(location.pathname + location.search);
    return (locked ? "/login.html?locked=1&next=" : "/login.html?next=") + next;
  }
  function goLogin(locked) {
    if (onAuthPage) return;
    location.href = loginUrl(locked);
  }
  function post(url, body) {
    return fetch(url, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body || {}),
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        return { ok: res.ok, status: res.status, body: data || {} };
      });
    });
  }
  // A 401 from a dialog can also mean "wrong current password", so only treat it as
  // a lost session when the body says so.
  function sessionLost(r) {
    return r.status === 401 && (r.body.locked || /not logged in|locked/i.test(r.body.error || ""));
  }

  // ---------- dialogs ----------
  function openDialog(opts) {
    // opts: { title, note, fields:[{name,label,type,autocomplete,inputmode,pattern,maxlength}], submit,
    //         extra: {label, run}, onSubmit(values) -> Promise<{ok,status,body}>, success }
    var errorEl = h("p", { class: "cc-dialog-error", role: "alert" });
    var inputs = {};
    var fieldEls = opts.fields.map(function (f) {
      var input = h("input", {
        class: "hs-input",
        id: "cc-f-" + opts.id + "-" + f.name,
        name: f.name,
        type: f.type || "text",
        autocomplete: f.autocomplete,
        inputmode: f.inputmode,
        pattern: f.pattern,
        maxlength: f.maxlength,
        minlength: f.minlength,
        required: f.optional ? false : true,
      });
      inputs[f.name] = input;
      return h("div", { class: "cc-field" }, [
        h("label", { class: "cc-field-label", for: input.id, text: f.label }),
        input,
      ]);
    });
    var submitBtn = h("button", { class: "hs-btn hs-btn-primary", type: "submit", text: opts.submit });
    var cancelBtn = h("button", { class: "hs-btn", type: "button", text: "Cancel" });
    var actions = [];
    var extraBtn = null;
    if (opts.extra) {
      extraBtn = h("button", { class: "hs-btn hs-btn-quiet", type: "button", text: opts.extra.label });
      actions.push(extraBtn);
    }
    actions.push(cancelBtn, submitBtn);

    var form = h("form", { class: "cc-dialog-form", novalidate: false }, [
      h("h2", { class: "cc-dialog-title", text: opts.title }),
      opts.note ? h("p", { class: "cc-dialog-note", text: opts.note }) : null,
    ].concat(fieldEls, [errorEl, h("div", { class: "cc-dialog-actions" }, actions)]));
    var dlg = h("dialog", { class: "cc-dialog", "aria-label": opts.title }, [form]);
    document.body.appendChild(dlg);

    function close() {
      dlg.close();
    }
    dlg.addEventListener("close", function () {
      dlg.remove();
    });
    // Click on the backdrop closes the dialog.
    dlg.addEventListener("mousedown", function (e) {
      if (e.target === dlg) close();
    });
    cancelBtn.addEventListener("click", close);

    function busy(on) {
      submitBtn.disabled = on;
      if (extraBtn) extraBtn.disabled = on;
    }
    function run(fn) {
      errorEl.textContent = "";
      errorEl.classList.remove("cc-dialog-ok");
      busy(true);
      fn()
        .then(function (r) {
          busy(false);
          if (sessionLost(r)) return goLogin(!!r.body.locked);
          if (r.ok) {
            errorEl.classList.add("cc-dialog-ok");
            errorEl.textContent = opts.success;
            setTimeout(close, 900);
          } else {
            errorEl.textContent = r.body.error || "Something went wrong (" + r.status + ").";
          }
        })
        .catch(function () {
          busy(false);
          errorEl.textContent = "Couldn't reach the server. Try again.";
        });
    }
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      var values = {};
      Object.keys(inputs).forEach(function (k) { values[k] = inputs[k].value; });
      var problem = opts.validate && opts.validate(values);
      if (problem) {
        errorEl.classList.remove("cc-dialog-ok");
        errorEl.textContent = problem;
        return;
      }
      run(function () { return opts.onSubmit(values); });
    });
    if (extraBtn) {
      extraBtn.addEventListener("click", function () {
        var values = {};
        Object.keys(inputs).forEach(function (k) { values[k] = inputs[k].value; });
        var problem = opts.extra.validate && opts.extra.validate(values);
        if (problem) {
          errorEl.classList.remove("cc-dialog-ok");
          errorEl.textContent = problem;
          return;
        }
        run(function () { return opts.extra.run(values); });
      });
    }
    dlg.showModal();
    var first = fieldEls.length ? inputs[opts.fields[0].name] : submitBtn;
    first.focus();
    return dlg;
  }

  function openPasswordDialog(note) {
    openDialog({
      id: "pw",
      title: "Change password",
      note: note || "Use at least 8 characters.",
      submit: "Change password",
      success: "Password changed.",
      fields: [
        { name: "currentPassword", label: "Current password", type: "password", autocomplete: "current-password" },
        { name: "newPassword", label: "New password", type: "password", autocomplete: "new-password", minlength: 8 },
        { name: "confirm", label: "Confirm new password", type: "password", autocomplete: "new-password", minlength: 8 },
      ],
      validate: function (v) {
        if (v.newPassword.length < 8) return "The new password must be at least 8 characters.";
        if (v.newPassword !== v.confirm) return "The new passwords don't match.";
        return "";
      },
      onSubmit: function (v) {
        return post("/api/auth/password", { currentPassword: v.currentPassword, newPassword: v.newPassword });
      },
    });
  }

  function openPinDialog() {
    var pinOk = function (v) {
      return /^\d{4,6}$/.test(v.pin) ? "" : "A PIN is 4 to 6 digits.";
    };
    openDialog({
      id: "pin",
      title: "Set PIN",
      note: "A PIN unlocks this device quickly after it has been locked. It only works on a device you chose to remember.",
      submit: "Set PIN",
      success: "PIN saved.",
      fields: [
        { name: "currentPassword", label: "Current password", type: "password", autocomplete: "current-password" },
        { name: "pin", label: "New PIN (4 to 6 digits)", type: "password", inputmode: "numeric", pattern: "[0-9]*", maxlength: 6, autocomplete: "off" },
      ],
      validate: pinOk,
      onSubmit: function (v) {
        return post("/api/auth/pin", { currentPassword: v.currentPassword, pin: v.pin });
      },
      extra: {
        label: "Remove PIN",
        validate: function (v) { return v.currentPassword ? "" : "Enter your current password to remove the PIN."; },
        run: function (v) { return post("/api/auth/pin", { currentPassword: v.currentPassword, pin: null }); },
      },
    });
    // PIN field is required for Set but not for Remove: the browser's own validation
    // would block Remove, and the extra button doesn't submit the form, so this is fine.
  }

  // ---------- actions ----------
  function doLock() {
    post("/api/auth/lock").then(function (r) {
      if (r.ok || r.status === 401 || r.status === 404) location.href = loginUrl(true);
      else window.alert("Couldn't lock this session. Try again.");
    }).catch(function () { window.alert("Couldn't reach the server."); });
  }
  function doSignOut() {
    post("/api/auth/logout").then(function (r) {
      if (r.ok || r.status === 401 || r.status === 404) location.href = "/login.html";
      else window.alert("Couldn't sign out. Try again.");
    }).catch(function () { window.alert("Couldn't reach the server."); });
  }

  // ---------- menus ----------
  // A real mouse (not touch): department menus open on hover.
  var canHover = window.matchMedia("(hover: hover) and (pointer: fine)");
  function closeAllPopups(except) {
    Array.prototype.forEach.call(document.querySelectorAll("#cc-shell [data-cc-toggle]"), function (btn) {
      if (btn === except) return;
      setOpen(btn, false);
    });
  }
  function setOpen(btn, open) {
    var target = document.getElementById(btn.getAttribute("aria-controls"));
    if (!target) return;
    btn.setAttribute("aria-expanded", open ? "true" : "false");
    if (target.classList.contains("cc-menu")) target.hidden = !open;
    else target.classList.toggle("cc-open", open);
  }
  function menuItems(menu) {
    return Array.prototype.slice.call(menu.querySelectorAll('[role="menuitem"]'));
  }

  // User menu: role=menu with arrow-key navigation.
  function buildUserMenu(displayName) {
    var menu = h("div", { class: "cc-menu", id: "cc-user-menu", role: "menu", "aria-label": "Account", hidden: true }, [
      h("div", { class: "cc-menu-head" }, [h("strong", { text: displayName }), "Signed in"]),
      h("hr", { class: "cc-menu-sep" }),
      // Your own leave (0.2.73). Not the owner, who approves it, nor the workshop clock's login.
      cc.me && !cc.me.isOwner && !(perms.size === 1 && perms.has("clock.use")) ? menuItem("Plan leave", function () { location.href = "/planleave.html"; }) : null,
      menuItem("Change password", function () { openPasswordDialog(); }), // not the click event as its note
    ].concat(themeItems(), [
      menuItem("Set PIN", openPinDialog),
      menuItem("Lock", doLock),
      h("hr", { class: "cc-menu-sep" }),
      menuItem("Sign out", doSignOut),
    ]));
    var btn = h(
      "button",
      {
        class: "cc-btn",
        type: "button",
        id: "cc-user-btn",
        "data-cc-toggle": "",
        "aria-haspopup": "menu",
        "aria-expanded": "false",
        "aria-controls": "cc-user-menu",
      },
      [h("span", { class: "cc-user-name", text: displayName })]
    );
    btn.setAttribute("aria-label", "Account menu for " + displayName);
    // The name can be cut with an ellipsis on a narrow bar; the tooltip shows it in full.
    btn.setAttribute("title", displayName);

    function open(focusIndex) {
      closeAllPopups(btn);
      setOpen(btn, true);
      var items = menuItems(menu);
      if (items.length) items[focusIndex === "last" ? items.length - 1 : 0].focus();
    }
    function close(returnFocus) {
      setOpen(btn, false);
      if (returnFocus) btn.focus();
    }
    btn.addEventListener("click", function () {
      if (btn.getAttribute("aria-expanded") === "true") close(false);
      else open();
    });
    btn.addEventListener("keydown", function (e) {
      if (e.key === "ArrowDown") { e.preventDefault(); open(); }
      else if (e.key === "ArrowUp") { e.preventDefault(); open("last"); }
    });
    menu.addEventListener("keydown", function (e) {
      var items = menuItems(menu);
      var i = items.indexOf(document.activeElement);
      if (e.key === "ArrowDown") { e.preventDefault(); items[(i + 1) % items.length].focus(); }
      else if (e.key === "ArrowUp") { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
      else if (e.key === "Home") { e.preventDefault(); items[0].focus(); }
      else if (e.key === "End") { e.preventDefault(); items[items.length - 1].focus(); }
      else if (e.key === "Escape") { e.preventDefault(); close(true); }
      else if (e.key === "Tab") { close(false); }
    });
    menu.addEventListener("click", function (e) {
      if (e.target.closest && e.target.closest('[role="menuitem"]')) close(false);
    });
    return { btn: btn, menu: menu };
  }
  // Dark / Light / Teal mode (docs/plans/theme-plan.md, theme-teal-plan.md): three text items, the current
  // one marked "(on)". A click switches at once, no reload, then saves to the login. A failed save puts
  // the page back. Text label only.
  var THEMES = [["dark", "Dark mode"], ["light", "Light mode"], ["teal", "Teal mode"]];
  function themeItems() {
    var items = [];
    function relabel() {
      var cur = window.ccTheme ? window.ccTheme.get() : "dark";
      items.forEach(function (it) { it.el.textContent = it.label + (it.value === cur ? " (on)" : ""); });
    }
    THEMES.forEach(function (t) {
      var el = menuItem(t[1], function () {
        if (!window.ccTheme) return;
        var before = window.ccTheme.get();
        if (before === t[0]) return;
        window.ccTheme.set(t[0]);
        relabel();
        var revert = function (msg) {
          window.ccTheme.set(before);
          relabel();
          window.alert(msg);
        };
        fetch("/api/auth/me/theme", {
          method: "PUT",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ theme: t[0] }),
        }).then(function (res) {
          if (!res.ok) revert("Couldn't save your colour choice. Try again.");
        }).catch(function () { revert("Couldn't reach the server."); });
      });
      el.id = "cc-theme-item-" + t[0];
      items.push({ el: el, value: t[0], label: t[1] });
    });
    relabel();
    return items.map(function (it) { return it.el; });
  }

  function menuItem(label, onClick) {
    return h("button", { class: "cc-menu-item", type: "button", role: "menuitem", tabindex: "-1", onclick: onClick }, [
      label,
    ]);
  }

  // ---------- alerts (the bell) ----------
  // A text button with an unread badge. The count is polled every 60 s and on window focus;
  // a 401 (signed out or locked elsewhere) simply stops the polling, it never redirects.
  var ALERT_POLL_MS = 60000;
  var alerts = { btn: null, badge: null, panel: null, list: null, readAll: null, older: null, unread: 0, timer: null, running: false, stopped: false };
  // M4: the Tasks and Messages buttons beside Alerts share the same poll.
  // On phones the bar buttons hide and the same counts show in the Menu panel (tasksNav, messagesNav).
  var counts = { tasks: null, messages: null, tasksNav: null, messagesNav: null };

  // background = true: a poll the page did not wait for; the loading cursor ignores it (busy.js).
  function getJson(url, background) {
    var sent = window.ccPage.answer(url); // it came with the page
    if (sent) return Promise.resolve({ ok: true, status: 200, body: sent });
    return fetch(url, { credentials: "same-origin", headers: { Accept: "application/json" }, ccBackground: !!background }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (body) {
        return { ok: res.ok, status: res.status, body: body || {} };
      });
    });
  }
  function timeAgo(iso) {
    var t = Date.parse(iso);
    if (isNaN(t)) return "";
    var m = Math.floor(Math.max(0, Date.now() - t) / 60000);
    if (m < 1) return "just now";
    if (m < 60) return m + " min ago";
    var hr = Math.floor(m / 60);
    if (hr < 24) return hr + (hr === 1 ? " hour ago" : " hours ago");
    var d = Math.floor(hr / 24);
    if (d < 7) return d + (d === 1 ? " day ago" : " days ago");
    return new Date(t).toLocaleDateString("en-AU", { timeZone: "Australia/Sydney", day: "numeric", month: "short" });
  }
  // Links are site-relative; anything else is ignored.
  function safeLink(link) {
    return typeof link === "string" && /^\/(?![\/\\])/.test(link) ? link : "";
  }
  function alertsOpen() {
    return !!alerts.btn && alerts.btn.getAttribute("aria-expanded") === "true";
  }
  function setUnread(n) {
    alerts.unread = n;
    if (!alerts.btn) return;
    alerts.badge.hidden = n < 1;
    alerts.badge.textContent = n > 99 ? "99+" : String(n);
    alerts.btn.setAttribute("aria-label", n > 0 ? "Alerts, " + n + " unread" : "Alerts");
    alerts.readAll.disabled = n < 1;
  }
  function stopAlerts() {
    alerts.stopped = true;
    if (alerts.timer) clearInterval(alerts.timer);
    alerts.timer = null;
    window.removeEventListener("focus", pollAll);
  }
  function pollCount() {
    if (alerts.stopped || !alerts.btn) return Promise.resolve();
    return getJson("/api/notifications/unread-count", true)
      .then(function (r) {
        if (r.status === 401) return stopAlerts();
        if (!r.ok) return;
        var n = Number(r.body.unread) || 0;
        var changed = n !== alerts.unread;
        setUnread(n);
        var nt = Number(r.body.tasks) || 0, late = Number(r.body.tasksOverdue) > 0, nm = Number(r.body.messages) || 0;
        setCount(counts.tasks, nt, late);
        setCount(counts.tasksNav, nt, late);
        setCount(counts.messages, nm, false);
        setCount(counts.messagesNav, nm, false);
        if (changed && alertsOpen()) loadAlerts();
      })
      .catch(function () { /* offline: try again next time */ });
  }
  // A count button: a link with a badge. attend = orange (an overdue task).
  // 0.2.61: Recurring tasks is a tab of Tasks, so someone who holds only users.admin gets the button too.
  function canTasks() { return cc.can("tasks.use") || cc.can("users.admin"); }
  function tasksHref() { return cc.can("tasks.use") ? "/tasks.html" : "/admintasks.html"; }
  function buildCount(label, href, noun, cls) {
    var badge = h("span", { class: "cc-bell-badge", hidden: true, "aria-hidden": "true", text: "0" });
    var link = h("a", { class: cls || "cc-btn cc-count", href: href, "aria-label": label, "aria-current": path === href || (path === "/admintasks.html" && label === "Tasks") ? "page" : false }, [label, badge]);
    return { link: link, badge: badge, label: label, noun: noun };
  }
  function setCount(c, n, attend) {
    if (!c) return;
    c.badge.hidden = n < 1;
    c.badge.textContent = n > 99 ? "99+" : String(n);
    c.badge.classList.toggle("cc-badge-attend", !!attend && n > 0);
    c.link.setAttribute("aria-label", n > 0 ? c.label + ", " + n + " " + c.noun + (attend ? ", some overdue" : "") : c.label);
  }
  function startAlerts() {
    if (alerts.running || devMode || onAuthPage) return;
    alerts.running = true;
    alerts.timer = setInterval(pollAll, ALERT_POLL_MS);
    window.addEventListener("focus", pollAll);
    pollAll();
    // The page was fetched when the pointer reached its link, maybe minutes ago: look again soon.
    if (window.ccPage.prefetched) setTimeout(function () { if (!alerts.stopped) pollAll(); }, 10500);
  }

  function markRead(id) {
    return post("/api/notifications/" + id + "/read").catch(function () {});
  }
  // Mark one alert read, then follow its link (or just refresh when it has none).
  function openAlert(n) {
    var href = safeLink(n.link);
    var go = function () {
      if (href) location.assign(href);
      else { pollCount(); if (alertsOpen()) loadAlerts(); }
    };
    if (n.readAt) return go();
    markRead(n.id).then(go);
  }
  function alertItem(n) {
    var unread = !n.readAt;
    var href = safeLink(n.link);
    var item = h(href ? "a" : "button", {
      class: "cc-bell-item" + (unread ? " cc-unread" : ""),
      href: href || false,
      type: href ? false : "button",
    }, [
      unread ? h("span", { class: "cc-sr", text: "Unread: " }) : null,
      h("span", { class: "cc-bell-title", text: n.title }),
      n.body ? h("span", { class: "cc-bell-body", text: n.body }) : null,
      h("span", { class: "cc-bell-time", text: timeAgo(n.createdAt) }),
    ]);
    item.addEventListener("click", function (e) {
      if (href && (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey)) {
        if (unread) markRead(n.id); // opened in a new tab: let the browser do that
        return;
      }
      e.preventDefault();
      openAlert(n);
    });
    return item;
  }
  function alertNote(text) {
    alerts.list.textContent = "";
    alerts.list.appendChild(h("li", { class: "cc-bell-empty", text: text }));
  }
  // 0.2.61: three or more alerts of one kind in a row fold into one line (the newest one's title and how
  // many more). Opening it shows them all; only opening an alert marks it read.
  function alertRun(run) {
    var unread = run.filter(function (n) { return !n.readAt; }).length;
    var more = run.length - 1;
    var list = h("ul", { class: "cc-bell-sub", hidden: true }, run.map(function (n) { return h("li", { class: "cc-bell-subli" }, [alertItem(n)]); }));
    var btn = h("button", { class: "cc-bell-item cc-bell-run" + (unread ? " cc-unread" : ""), type: "button", "aria-expanded": "false" }, [
      h("span", { class: "cc-bell-title", text: run[0].title }),
      h("span", { class: "cc-bell-more", text: "and " + more + " more like this" + (unread ? ", " + unread + " new in all" : "") }),
    ]);
    btn.addEventListener("click", function () {
      list.hidden = !list.hidden;
      btn.setAttribute("aria-expanded", list.hidden ? "false" : "true");
    });
    return [btn, list];
  }
  function appendAlerts(rows) {
    for (var i = 0; i < rows.length;) {
      var j = i + 1;
      while (rows[i].kind && j < rows.length && rows[j].kind === rows[i].kind) j++;
      var fold = j - i >= 3;
      if (!fold) j = i + 1;
      var li = h("li", { class: "cc-bell-li" }, fold ? alertRun(rows.slice(i, j)) : [alertItem(rows[i])]);
      li.setAttribute("data-id", String(rows[j - 1].id)); // the oldest in it: "Show older" pages from here
      alerts.list.appendChild(li);
      i = j;
    }
  }
  function setOlder(more) {
    alerts.older.hidden = !more;
    alerts.older.disabled = false;
  }
  // M4: "Show older" pages back by id.
  function loadOlder() {
    var last = alerts.list.querySelector(".cc-bell-li:last-child");
    var before = last ? last.getAttribute("data-id") : "";
    if (!before) return;
    alerts.older.disabled = true;
    getJson("/api/notifications?limit=30&before=" + encodeURIComponent(before))
      .then(function (r) {
        if (!r.ok) { alerts.older.disabled = false; return; }
        appendAlerts(r.body.rows || []);
        setOlder(!!r.body.more);
      })
      .catch(function () { alerts.older.disabled = false; });
  }
  function loadAlerts() {
    return getJson("/api/notifications?limit=30")
      .then(function (r) {
        setOlder(false);
        if (r.status === 401) { stopAlerts(); return alertNote("Your session has ended. Sign in again."); }
        if (!r.ok) return alertNote("Couldn't load alerts.");
        var rows = r.body.rows || [];
        setUnread(Number(r.body.unread) || 0);
        if (!rows.length) return alertNote("No alerts");
        alerts.list.textContent = "";
        appendAlerts(rows);
        setOlder(!!r.body.more);
        // Keyboard users who opened an empty panel land on the first alert once it arrives.
        if (document.activeElement === alerts.panel) {
          var first = alerts.list.querySelector(".cc-bell-item");
          if (first) first.focus();
        }
      })
      .catch(function () { alertNote("Couldn't reach the server."); });
  }
  function openAlerts() {
    if (!alerts.btn || alertsOpen()) return;
    closeAllPopups(alerts.btn);
    setOpen(alerts.btn, true);
    alerts.panel.focus();
    loadAlerts();
  }
  function closeAlerts(returnFocus) {
    if (!alerts.btn) return;
    setOpen(alerts.btn, false);
    if (returnFocus) alerts.btn.focus();
  }

  function buildBell() {
    // 0.2.24: the Alerts count is the red "new" disc (ninth named exception).
    var badge = h("span", { class: "cc-new", hidden: true, "aria-hidden": "true", text: "0" });
    var btn = h(
      "button",
      {
        class: "cc-btn cc-bell",
        type: "button",
        id: "cc-bell-btn",
        "data-cc-toggle": "",
        "aria-haspopup": "dialog",
        "aria-expanded": "false",
        "aria-controls": "cc-bell-menu",
        "aria-label": "Alerts",
      },
      ["Alerts", badge]
    );
    var readAll = h("button", { class: "cc-btn cc-btn-quiet cc-btn-sm", type: "button", disabled: true, text: "Mark all read" });
    var list = h("ul", { class: "cc-bell-list" });
    var older = h("button", { class: "cc-btn cc-btn-quiet cc-btn-sm cc-bell-older", type: "button", hidden: true, text: "Show older" });
    var panel = h("div", { class: "cc-bell-menu", id: "cc-bell-menu", role: "dialog", "aria-label": "Alerts", tabindex: "-1" }, [
      h("div", { class: "cc-bell-head" }, [h("span", { class: "cc-bell-heading", text: "Alerts" }), readAll]),
      list,
      older,
    ]);
    alerts.btn = btn; alerts.badge = badge; alerts.panel = panel; alerts.list = list; alerts.readAll = readAll; alerts.older = older;
    older.addEventListener("click", loadOlder);

    btn.addEventListener("click", function () {
      if (alertsOpen()) closeAlerts(false);
      else openAlerts();
    });
    btn.addEventListener("keydown", function (e) {
      if (e.key === "ArrowDown" && !alertsOpen()) { e.preventDefault(); openAlerts(); }
    });
    readAll.addEventListener("click", function () {
      post("/api/notifications/read-all").then(function () {
        setUnread(0);
        loadAlerts();
        badges.rows = [];
        badges.seen = {};
        drawBadges();
      }).catch(function () {});
    });
    panel.addEventListener("keydown", function (e) {
      var stops = Array.prototype.slice.call(panel.querySelectorAll("button:not(:disabled), a[href]"));
      var i = stops.indexOf(document.activeElement);
      if (e.key === "ArrowDown") { e.preventDefault(); if (stops.length) stops[(i + 1) % stops.length].focus(); }
      else if (e.key === "ArrowUp") { e.preventDefault(); if (stops.length) stops[(i - 1 + stops.length) % stops.length].focus(); }
    });
    // Tabbing out of the panel closes it; clicking inside it never does.
    panel.addEventListener("focusout", function (e) {
      var to = e.relatedTarget;
      if (to && !panel.contains(to) && to !== btn) closeAlerts(false);
    });
    setUnread(alerts.unread);
    return { btn: btn, panel: panel };
  }

  // ---------- red "new" badges (0.2.24, docs/plans/badges-plan.md section 2) ----------
  // Every unread alert links to a page. GET /api/notifications/unread-places says where; the badge
  // follows the link: the department and its page in the menu, the section heading on the page
  // (data-cc-badge="issues"), the row on a list (data-cc-badge-link="/tasks.html?task=12") and the
  // job tab holding the sections. Opening the page marks its alerts read (bell and menu drop at once);
  // the badges on that page stay until you leave ("seen this visit"). The disc is the ninth named
  // exception in CLAUDE.md; only this shell sets it.
  var KIND_SECTION = {
    "job.issue": "issues",
    "shift.state": "issues",
    "comment.new": "comments",
    "materials.in": "orders",
    "job.all_ordered": "orders",
    "order.delivery_note": "orders",
    "orders.eta_nudge": "orders",
    "drawers.check": "orders",
    "inspection.booked": "inspection",
    "inspection.moved": "inspection",
    "inspection.cancelled": "inspection",
    "stock.reserve": "reservations",
    "joinr.job": "joinr",
    "job.installed": "meta",
    "job.pm_assigned": "meta",
    "job.unassigned": "meta",
    "employee.qual_expiry": "quals",
  };
  function sectionOf(row) {
    var k = row.kind || "", p = linkParts(row.link).path;
    // An Intake link is the Intake section whatever its kind (joinr-sync uses several kinds).
    if (p === "/intake.html") return "intake";
    var s = KIND_SECTION[row.kind];
    if (s) return s;
    if (/^invoice\./.test(k) && p === "/job.html") return "invoices";
    if (/^task\./.test(k)) return "tasks";
    return "";
  }
  var badges = { rows: [], seen: {}, loaded: false, menu: [], deptDiscs: {}, tabs: [] };

  // A link as {path, params, key}: no #hash, query parameters in sorted order.
  function linkParts(link) {
    var u;
    try { u = new URL(String(link || ""), location.origin); } catch (e) { return { path: "", params: new URLSearchParams(), key: "" }; }
    // 0.2.59: an invoice used to open on /accounts.html; its stored alerts count for where it opens now.
    if (u.pathname === "/accounts.html" && (u.searchParams.has("invoice") || u.searchParams.has("filter"))) {
      u.pathname = "/invoices.html";
      if (u.searchParams.has("filter")) u.searchParams.set("view", "all");
    }
    // 0.2.60: backups and the helpers moved from the Users page to Settings; their stored alerts count there.
    if (u.pathname === "/users.html" && /^#(backups|helpersCard)$/.test(u.hash)) u.pathname = "/settings.html";
    // 0.2.61: a job's project page is on the job page, and To reserve is one of the Stock page's lists,
    // which counts as a place of its own: opening another list must not mark its alerts read.
    if (u.pathname === "/project.html") u.pathname = "/job.html";
    var part = "";
    if (u.pathname === "/reserve.html" || (u.pathname === "/stock.html" && /^#reserved/.test(u.hash))) { u.pathname = "/stock.html"; part = "#reserved"; }
    var pairs = [];
    u.searchParams.forEach(function (v, k) { pairs.push([k, v]); });
    pairs.sort(function (a, b) { return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0; });
    var q = pairs.map(function (p) { return encodeURIComponent(p[0]) + "=" + encodeURIComponent(p[1]); }).join("&");
    return { path: u.pathname, params: u.searchParams, key: u.pathname + (q ? "?" + q : "") + part };
  }
  function bareLink(link) {
    var s = String(link || "");
    var i = s.indexOf("#");
    return i >= 0 ? s.slice(0, i) : s;
  }
  // The keys that count as "this page". On the Projects landing page an Intake card opened by
  // ?item=N is also where the old /intake.html?item=N alerts point.
  // The page as opened (busy.js keeps it before page scripts rewrite the address) and as it is now.
  // The opening address counts only for the first look (badges.landingDone): once the page has moved
  // on (a dialog closed, a filter changed), a later alert for that old address is new: the poll stops
  // marking it read (the discs drawn for the opening visit still count it).
  function hereKeys(withLanding) {
    var keys = [];
    [withLanding ? window.ccLandingUrl : null, location.pathname + location.search + location.hash].forEach(function (u) {
      if (!u) return;
      var k = linkParts(u).key;
      if (keys.indexOf(k) < 0) keys.push(k);
    });
    return keys;
  }
  // The Projects landing page holds Intake (0.2.24), so every Intake alert is "here" on it.
  function onProjectsHome() {
    return [window.ccLandingUrl, location.pathname + location.search].some(function (u) {
      if (!u) return false;
      var p = linkParts(u);
      // 0.2.32: the Projects home is /projects.html.
      return p.path === "/projects.html";
    });
  }
  function isHere(link, keys) {
    var p = linkParts(link);
    if (keys.indexOf(p.key) >= 0) return true;
    return p.path === "/intake.html" && onProjectsHome();
  }
  function discEl() {
    return h("span", { class: "cc-new", hidden: true, "aria-hidden": "true", text: "0" });
  }
  function setDisc(el, n) {
    el.hidden = n < 1;
    el.textContent = n > 9 ? "9+" : String(n);
    el.setAttribute("data-cc-count", String(n));
    if (n > 0) el.title = n + " new"; else el.removeAttribute("title");
  }
  // The disc that is the last child of el (made when missing).
  function discIn(el) {
    var d = el.lastElementChild;
    if (d && d.classList.contains("cc-new") && d.hasAttribute("data-cc-disc")) return d;
    d = discEl();
    d.setAttribute("data-cc-disc", "1");
    el.appendChild(d);
    return d;
  }
  function visibleRows() {
    var out = [], ids = {};
    Object.keys(badges.seen).forEach(function (id) { out.push(badges.seen[id]); ids[id] = 1; });
    badges.rows.forEach(function (r) { if (!ids[r.id]) out.push(r); });
    return out;
  }
  // Which menu target (a page item, or a department's home) an alert counts toward: the first that
  // matches, preferring Projects for the pages Scheduling shares with it.
  function menuTargetFor(row) {
    var lp = linkParts(row.link);
    var p = PAGE_ALIASES[lp.path] || lp.path;
    var dept = lp.params.get("dept");
    // 0.2.32: Intake lives on /projects.html; a home with no ?dept= matches on its path alone.
    if (lp.path === "/intake.html") { p = "/projects.html"; dept = null; }
    var hits = badges.menu.filter(function (t) {
      if (t.home && t.dept) return p === "/notes.html" && dept === t.dept;
      return t.paths.indexOf(p) >= 0;
    });
    if (!hits.length) return null;
    for (var i = 0; i < hits.length; i++) if (hits[i].deptId === "design") return hits[i];
    return hits[0];
  }
  function pagePath(row) {
    var p = linkParts(row.link).path;
    return PAGE_ALIASES[p] || p;
  }
  function drawBadges() {
    var all = visibleRows();
    var keys = hereKeys(true);
    var pageRows = all.filter(function (r) { return isHere(r.link, keys); });
    // Section headings.
    Array.prototype.forEach.call(document.querySelectorAll("[data-cc-badge]"), function (el) {
      var section = el.getAttribute("data-cc-badge");
      setDisc(discIn(el), pageRows.filter(function (r) { return sectionOf(r) === section; }).length);
    });
    // List rows.
    var byKey = {};
    all.forEach(function (r) { var k = linkParts(r.link).key; byKey[k] = (byKey[k] || 0) + 1; });
    Array.prototype.forEach.call(document.querySelectorAll("[data-cc-badge-link]"), function (el) {
      setDisc(discIn(el), byKey[linkParts(el.getAttribute("data-cc-badge-link")).key] || 0);
    });
    // Job tabs: the sum of the headings in the tab's panel.
    Array.prototype.forEach.call(document.querySelectorAll(".jo-tab[aria-controls]"), function (btn) {
      var panel = document.getElementById(btn.getAttribute("aria-controls"));
      var sum = 0;
      if (panel) Array.prototype.forEach.call(panel.querySelectorAll("[data-cc-badge] > .cc-new[data-cc-disc]"), function (d) { sum += Number(d.getAttribute("data-cc-count")) || 0; });
      setDisc(discIn(btn), sum);
    });
    // The menu: unread alerts only (the ones just opened are already read).
    var perTarget = new Map(), perDept = {};
    badges.rows.forEach(function (r) {
      var t = menuTargetFor(r);
      if (!t) return;
      perTarget.set(t, (perTarget.get(t) || 0) + 1);
      perDept[t.deptId] = (perDept[t.deptId] || 0) + 1;
    });
    badges.menu.forEach(function (t) { t.discs.forEach(function (d) { setDisc(d, perTarget.get(t) || 0); }); });
    badges.tabs.forEach(function (t) { setDisc(t.disc, badges.rows.filter(function (r) { return pagePath(r) === t.path; }).length); });
    Object.keys(badges.deptDiscs).forEach(function (id) {
      badges.deptDiscs[id].forEach(function (d) { setDisc(d, perDept[id] || 0); });
    });
  }
  // Post read-link for each distinct stored link.
  function postReadLinks(rows) {
    var done = {}, calls = [];
    rows.forEach(function (r) {
      var b = bareLink(r.link);
      if (!b || done[b]) return;
      done[b] = 1;
      calls.push(post("/api/notifications/read-link", { link: b }).catch(function () {}));
    });
    return Promise.all(calls);
  }
  // Opening an item in the page (a task dialog, a card): its alerts read, its disc kept for this visit.
  function markLinkRead(link) {
    var key = linkParts(link).key;
    var moved = badges.rows.filter(function (r) { return linkParts(r.link).key === key; });
    if (!moved.length) return Promise.resolve();
    moved.forEach(function (r) { badges.seen[r.id] = r; });
    badges.rows = badges.rows.filter(function (r) { return !badges.seen[r.id]; });
    drawBadges();
    return postReadLinks(moved).then(function () { return pollCount(); });
  }
  function pollPlaces() {
    if (alerts.stopped) return Promise.resolve();
    return getJson("/api/notifications/unread-places", true)
      .then(function (r) {
        if (r.status === 401) return stopAlerts();
        if (!r.ok) return;
        var rows = Array.isArray(r.body.rows) ? r.body.rows : [];
        var keys = hereKeys(!badges.landingDone);
        badges.landingDone = true;
        var fresh = rows.filter(function (x) { return !badges.seen[x.id] && isHere(x.link, keys); });
        fresh.forEach(function (x) { badges.seen[x.id] = x; });
        badges.rows = rows.filter(function (x) { return !badges.seen[x.id]; });
        badges.loaded = true;
        drawBadges();
        if (fresh.length) postReadLinks(fresh).then(function () { return pollCount(); });
      })
      .catch(function () { /* offline: try again next time */ });
  }
  function pollAll() {
    return Promise.all([pollCount(), pollPlaces()]);
  }
  cc.refreshBadges = function () { drawBadges(); };
  cc.markLinkRead = markLinkRead;

  // ---------- render ----------
  function isCurrent(href) {
    var here = PAGE_ALIASES[path] || path;
    // A link to one part of a page (Morning check) is current only while the address names that part.
    var hash = href.indexOf("#");
    if (hash >= 0) return location.hash === href.slice(hash) && isCurrent(href.slice(0, hash));
    var q = href.indexOf("?");
    if (q < 0) return here === href;
    // A link with a query (the department Notes pages) is current for its own ?dept= only.
    return here === href.slice(0, q) &&
      new URLSearchParams(location.search).get("dept") === new URLSearchParams(href.slice(q)).get("dept");
  }

  // A department menu: a button (the department's name) that only opens a small list of its pages, the
  // department's Notes last (0.2.61; until then the name opened Notes itself). A department with one
  // page for this person is a plain link to it. Disclosure pattern: aria-expanded/aria-controls, Escape
  // closes and refocuses the button, only one popup is open at a time (closeAllPopups). In the collapsed
  // Menu panel each department is a heading that folds its list (shell.css).
  // A department's home page: one key, or a list of keys of which any one will do (0.2.0: the
  // Projects page shows the notes wall and the Projects dashboard, so design.view opens it too).
  function canHome(home) {
    var keys = Array.isArray(home.key) ? home.key : [home.key];
    return keys.some(function (k) { return cc.can(k); });
  }

  // The menu entries for the pages this person may see: merged pages as one, the department's Notes last.
  function entriesOf(d, allowed) {
    var out = [], byMerge = {};
    allowed.forEach(function (it) {
      var e = { label: it.label, href: it.href, paths: [it.href] };
      var i = MERGES.findIndex(function (m) { return m.pages.indexOf(it.href) >= 0; });
      if (i < 0) { out.push(e); return; }
      if (byMerge[i]) { byMerge[i].label = MERGES[i].label; byMerge[i].paths.push(it.href); return; }
      byMerge[i] = e;
      out.push(e);
    });
    out.forEach(function (e) {
      // The first page in MERGES order, so the entry opens the first tab.
      var m = e.paths.length > 1 && MERGES.filter(function (x) { return x.pages.indexOf(e.href) >= 0; })[0];
      if (m) e.href = m.pages.filter(function (p) { return e.paths.indexOf(p) >= 0; })[0];
    });
    if (d.home && canHome(d.home)) {
      var q = d.home.href.indexOf("?");
      var notes = q >= 0;
      // Projects opens with its own page; everywhere else the home is the Notes wall, listed last.
      out[notes ? "push" : "unshift"]({
        label: notes ? (out.length ? "Notes" : d.label + " notes") : d.label,
        href: d.home.href,
        home: true,
        paths: [notes ? d.home.href.slice(0, q) : d.home.href],
        dept: notes ? new URLSearchParams(d.home.href.slice(q)).get("dept") : null,
      });
    }
    return out;
  }
  function entryCurrent(e) {
    return isCurrent(e.href) || e.paths.length > 1 && e.paths.some(isCurrent);
  }
  // A link's text in its own node, so a disc or a count beside it is never wiped (photoCount).
  function entryLink(cls, e, deptId) {
    var disc = discEl();
    badges.menu.push({ deptId: deptId, home: !!e.home, dept: e.dept || null, paths: e.paths, discs: [disc] });
    return h("a", { class: cls, href: e.href, "aria-current": entryCurrent(e) ? "page" : false }, [
      h("span", { text: e.label, "data-cc-photos": e.href === "/search.html" ? e.label : false }),
      disc,
    ]);
  }

  // The tabs of a merged entry, on each of its pages: a plain row under the bar.
  function drawTabs(root) {
    var old = document.getElementById("cc-tabs");
    if (old) old.remove();
    badges.tabs = [];
    var group = MERGES.filter(function (m) { return m.pages.indexOf(path) >= 0; })[0];
    if (!group) return;
    var items = [];
    DEPARTMENTS.forEach(function (d) { d.items.forEach(function (it) { if (group.pages.indexOf(it.href) >= 0 && canHome(it)) items.push(it); }); });
    if (items.length < 2) return;
    items.sort(function (a, b) { return group.pages.indexOf(a.href) - group.pages.indexOf(b.href); });
    root.insertAdjacentElement("afterend", h("nav", { class: "cc-tabs", id: "cc-tabs", "aria-label": group.label }, items.map(function (it) {
      var disc = discEl();
      badges.tabs.push({ path: it.href, disc: disc });
      return h("a", { class: "cc-tab", href: it.href, "aria-current": path === it.href ? "page" : false }, [
        h("span", { text: it.label, "data-cc-photos": it.href === "/search.html" ? it.label : false }),
        disc,
      ]);
    })));
  }

  function buildDepartment(d, entries) {
    if (entries.length === 1) {
      var solo = entryLink("cc-dept-btn cc-dept-solo" + (d.dept ? " cc-dept-ruled" : ""), entries[0], d.id);
      return h("li", { class: "cc-dept" + (d.dept ? " cc-dept-" + d.dept : "") }, [solo]);
    }
    var panelId = "cc-dept-" + d.id;
    var current = entries.some(entryCurrent);
    var btn = h("button", {
      class: "cc-dept-btn" + (d.dept ? " cc-dept-ruled" : ""),
      type: "button",
      "data-cc-toggle": "",
      "aria-expanded": "false",
      "aria-controls": panelId,
      "aria-current": current ? "true" : false,
      text: d.label,
    });
    // In the collapsed Menu panel the heading folds the department's list; the current one starts open.
    var head = h("button", { class: "cc-dept-head", id: "cc-dh-" + d.id, type: "button", "aria-expanded": current ? "true" : "false", "aria-controls": panelId, text: d.label });
    head.addEventListener("click", function () {
      head.setAttribute("aria-expanded", head.getAttribute("aria-expanded") === "true" ? "false" : "true");
    });
    // Red "new" discs: on the department's name (its total) and on each page item.
    var deptDiscs = (badges.deptDiscs[d.id] = []);
    var bd = discEl(); btn.appendChild(bd); deptDiscs.push(bd);
    var hd = discEl(); head.appendChild(hd); deptDiscs.push(hd);
    var list = h("ul", { class: "cc-dept-list" });
    entries.forEach(function (e) { list.appendChild(h("li", null, [entryLink("cc-dept-link", e, d.id)])); });
    var panel = h("div", { class: "cc-dept-panel", id: panelId, role: "group", "aria-labelledby": "cc-dh-" + d.id }, [list]);
    var li = h("li", { class: "cc-dept" + (d.dept ? " cc-dept-" + d.dept : "") }, [btn, head, panel]);

    function links() { return Array.prototype.slice.call(panel.querySelectorAll("a[href]")); }
    function open(focusFirst) {
      closeAllPopups(btn);
      setOpen(btn, true);
      if (focusFirst) { var l = links(); if (l.length) l[0].focus(); }
    }
    btn.addEventListener("click", function () {
      // A click on a menu the mouse has just opened keeps it open rather than shutting it.
      if (hoverOpened) { hoverOpened = false; return; }
      if (btn.getAttribute("aria-expanded") === "true") setOpen(btn, false);
      else open(false);
    });
    // With a mouse (Todd, 2026-10-13), pointing at a department opens it and moving away closes it,
    // after a short pause so the pointer can cross the gap to the list. Touch and the keyboard keep
    // the click/Enter behaviour, and the collapsed Menu panel (button hidden) is left alone.
    var hoverCloseTimer = null;
    var hoverOpened = false;
    li.addEventListener("mouseenter", function () {
      if (!canHover.matches || !btn.offsetParent) return;
      clearTimeout(hoverCloseTimer);
      if (btn.getAttribute("aria-expanded") !== "true") { open(false); hoverOpened = true; }
    });
    li.addEventListener("mouseleave", function () {
      if (!canHover.matches || !btn.offsetParent) return;
      clearTimeout(hoverCloseTimer);
      hoverCloseTimer = setTimeout(function () {
        hoverOpened = false;
        if (!li.contains(document.activeElement) || document.activeElement === btn) setOpen(btn, false);
      }, 250);
    });
    btn.addEventListener("keydown", function (e) {
      if (e.key === "ArrowDown") { e.preventDefault(); open(true); }
    });
    panel.addEventListener("keydown", function (e) {
      var l = links();
      var i = l.indexOf(document.activeElement);
      if (e.key === "ArrowDown") { e.preventDefault(); l[(i + 1) % l.length].focus(); }
      else if (e.key === "ArrowUp") { e.preventDefault(); l[(i - 1 + l.length) % l.length].focus(); }
      else if (e.key === "Home") { e.preventDefault(); l[0].focus(); }
      else if (e.key === "End") { e.preventDefault(); l[l.length - 1].focus(); }
    });
    // Tabbing out of the department closes its panel; clicking inside it never does.
    li.addEventListener("focusout", function (e) {
      var to = e.relatedTarget;
      if (to && !li.contains(to)) setOpen(btn, false);
    });
    return li;
  }

  function render(root, user) {
    root.textContent = "";
    badges.menu = [];
    badges.deptDiscs = {};
    if (awayTabs) return renderAway(root, user);
    drawTabs(root);
    // The spectrum rule sits above the bar, so it sticks with it.
    root.appendChild(h("div", { class: "hs-rule", "aria-hidden": "true" }));
    var bar = h("header", { class: "cc-bar" });
    var lockup = h("span", { class: "hs-lockup" }, ["TH ", h("b", { text: "CABINETS" })]);
    bar.appendChild(
      h(
        "a",
        { class: "cc-brand", href: "/", "aria-label": "Crosscuts home", "aria-current": path === "/" || path === "/index.html" ? "page" : false },
        [lockup, h("span", { class: "cc-brand-app", text: "Crosscuts" })]
      )
    );
    if (!user) {
      root.appendChild(bar);
      return;
    }

    var nav = h("nav", { class: "cc-nav", id: "cc-nav", "aria-label": "Main" });
    // Phones only (shell.css): the common features come first in the Menu panel, together.
    var withCounts = !devMode && !onAuthPage;
    var wantEveryday = cc.can("planner.view") || (withCounts && (canTasks() || cc.can("messages.use")));
    if (wantEveryday) {
      var cg = h("ul", { class: "cc-group cc-group-counts", "aria-labelledby": "cc-gl-counts" });
      var cl = h("li", { class: "cc-group-label", id: "cc-gl-counts", text: "Everyday" });
      cl.setAttribute("role", "presentation");
      cg.appendChild(cl);
      if (cc.can("planner.view")) {
        cg.appendChild(h("li", null, [
          h("a", { class: "cc-link cc-count-link", href: "/planner.html", "aria-current": path === "/planner.html" ? "page" : false, text: "Planner" }),
        ]));
      }
      if (withCounts && canTasks()) {
        counts.tasksNav = buildCount("Tasks", tasksHref(), "open", "cc-link cc-count-link");
        cg.appendChild(h("li", null, [counts.tasksNav.link]));
      }
      if (withCounts && cc.can("messages.use")) {
        counts.messagesNav = buildCount("Messages", "/messages.html", "unread", "cc-link cc-count-link");
        cg.appendChild(h("li", null, [counts.messagesNav.link]));
      }
      nav.appendChild(cg);
    }

    // Dashboard, then the department menus (fixed order, only those with a visible page).
    var depts = h("ul", { class: "cc-depts" });
    depts.appendChild(
      h("li", { class: "cc-dashboard" }, [
        h("a", { class: "cc-dash", href: "/", "aria-current": path === "/" || path === "/index.html" ? "page" : false, text: "Dashboard" }),
      ])
    );
    DEPARTMENTS.forEach(function (d) {
      // 0.2.7: an item's key may be a list, of which any one will do.
      var allowed = d.items.filter(function (it) {
        return (Array.isArray(it.key) ? it.key : [it.key]).some(function (k) { return cc.can(k); });
      });
      var entries = entriesOf(d, allowed);
      if (entries.length) depts.appendChild(buildDepartment(d, entries));
    });
    nav.appendChild(depts);

    var menuBtn = h(
      "button",
      { class: "cc-btn cc-menu-btn", type: "button", "data-cc-toggle": "", "aria-expanded": "false", "aria-controls": "cc-nav" },
      ["Menu"]
    );
    menuBtn.addEventListener("click", function () {
      var open = menuBtn.getAttribute("aria-expanded") !== "true";
      closeAllPopups(menuBtn);
      setOpen(menuBtn, open);
    });

    var um = buildUserMenu(user.displayName || user.username || "dev");

    // The bell needs a real session, so it is left out of dev mode and the auth pages.
    var right = h("div", { class: "cc-right" });
    // The common features, the same order for everyone: Planner, Tasks, Messages, Alerts, name.
    if (cc.can("planner.view")) {
      right.appendChild(
        h("a", { class: "cc-btn cc-count", href: "/planner.html", "aria-current": path === "/planner.html" ? "page" : false, text: "Planner" })
      );
    }
    if (!devMode && !onAuthPage) {
      // M4: Tasks and Messages (each only with its key), then Alerts.
      if (canTasks()) {
        counts.tasks = buildCount("Tasks", tasksHref(), "open");
        right.appendChild(counts.tasks.link);
      }
      if (cc.can("messages.use")) {
        counts.messages = buildCount("Messages", "/messages.html", "unread");
        right.appendChild(counts.messages.link);
      }
      var bell = buildBell();
      right.appendChild(bell.btn);
      right.appendChild(bell.panel);
    }
    right.appendChild(um.btn);
    right.appendChild(um.menu);
    bar.appendChild(menuBtn);
    bar.appendChild(nav);
    bar.appendChild(right);
    root.appendChild(bar);
  }

  // Away from the workshop: the lockup, the person's name, then one line of tabs in place of the Menu.
  function renderAway(root, user) {
    var um = buildUserMenu(user.displayName || user.username);
    root.appendChild(h("div", { class: "hs-rule", "aria-hidden": "true" }));
    root.appendChild(h("header", { class: "cc-bar cc-bar-away" }, [
      h("a", { class: "cc-brand", href: "/", "aria-label": "Crosscuts home" }, [h("span", { class: "hs-lockup" }, ["TH ", h("b", { text: "CABINETS" })])]),
      h("div", { class: "cc-right" }, [um.btn, um.menu]),
    ]));
    if (!awayTabs.length) return;
    root.appendChild(h("nav", { class: "cc-away-tabs", "aria-label": "Main" }, awayTabs.map(function (t) {
      return h("a", { href: t.href, "aria-current": path === t.href ? "page" : false, text: t.label });
    })));
  }

  // Global dismissal for popups.
  document.addEventListener("click", function (e) {
    if (!e.target.closest || !e.target.closest("#cc-shell")) closeAllPopups(null);
    else if (!e.target.closest(".cc-right") && !e.target.closest(".cc-menu-btn") && !e.target.closest(".cc-dept")) closeAllPopups(null);
  });
  document.addEventListener("keydown", function (e) {
    if (e.key !== "Escape") return;
    var open = document.querySelector('#cc-shell [data-cc-toggle][aria-expanded="true"]');
    if (open && open.id !== "cc-user-btn") {
      closeAllPopups(null);
      open.focus();
    }
  });

  // ---------- department helper (0.2.38, docs/plans/agents-contracts.md section 8) ----------
  // 0.2.39 (Todd, 2026-12-07): on every shell page except the Board and Workers (and never in TV mode
  // or on login/setup), for people with the helper's key, the panel's script and styles load. The panel
  // checks availability itself and adds the HELPER edge tab. If the script fails, the page is unaffected.
  // 0.2.57: how many photos wait on Photos > To approve, beside its tab and its menu entry. The page itself sends
  // cc:photo-count after each decision.
  function photoCount() {
    if (onAuthPage || !cc.can("photos.admin")) return;
    var show = function (n) {
      Array.prototype.forEach.call(document.querySelectorAll("[data-cc-photos]"), function (s) {
        s.textContent = s.getAttribute("data-cc-photos") + (n > 0 ? " (" + n + ")" : "");
      });
    };
    document.addEventListener("cc:photo-count", function (e) { show(Number(e.detail) || 0); });
    getJson("/api/photo-approval/count", true)
      .then(function (r) { if (r.ok) show(Number(r.body.pending) || 0); })
      .catch(function () { /* offline: the link still works */ });
  }

  function loadAgentPanel() {
    if (window.ccAgentPanel || onAuthPage) return;
    if (/^\/(schedule|workers)\.html$/.test(path)) return;
    if (document.body.classList.contains("tv-mode")) return;
    if (!cc.can("agent.ordering")) return;
    document.head.appendChild(h("link", { rel: "stylesheet", href: window.ccPage.asset("/shell/agent-panel.css") }));
    var s = document.createElement("script");
    s.src = window.ccPage.asset("/shell/agent-panel.js");
    s.async = true;
    document.body.appendChild(s);
  }

  // ---------- boot ----------
  function boot() {
    var root = document.getElementById("cc-shell");
    if (!root) {
      root = h("div", { id: "cc-shell" });
      document.body.insertBefore(root, document.body.firstChild);
    }
    ensureStyles();
    // Bottom spectrum rule: a plain block after the page content.
    if (!document.getElementById("cc-foot-rule")) {
      document.body.appendChild(h("div", { class: "hs-rule cc-foot-rule", id: "cc-foot-rule", "aria-hidden": "true" }));
    }

    var finish = function (user, session, remote) {
      awayTabs = user && remote && !remote.full ? remote.tabs : null;
      cc.away = !!awayTabs; // on a role's short list of pages, whose full board is view only
      cc.me = user;
      cc.session = session || null;
      // The login's saved choice wins over this browser's last one (a new device).
      if (user && user.theme && window.ccTheme && window.ccTheme.get() !== user.theme) window.ccTheme.set(user.theme);
      perms = new Set((user && user.perms) || []);
      cc.dev = devMode;
      cc.loaded = true;
      if (!onAuthPage || user) render(root, user);
      if (user && !awayTabs) startAlerts();
      resolveReady(cc);
      document.dispatchEvent(new Event("cc:ready"));
      if (user && !devMode && !awayTabs) loadAgentPanel();
      if (user && !devMode && !awayTabs) photoCount();
      if (user && user.mustChangePassword && !devMode) {
        openPasswordDialog(
          user.passwordReason === "expired"
            ? "Your password is six months old. Please choose a new one before carrying on."
            : "An administrator set this password for you. Please choose your own before carrying on."
        );
      }
    };
    var fallback = function () {
      devMode = true;
      finish({ id: 0, username: "dev", displayName: "dev", roles: [], perms: [], mustChangePassword: false }, null);
    };

    // No answer, or a 5xx while the server restarts: ask again. (The dev fallback would show every
    // menu, as "dev", to whoever loaded the page just then.)
    var askMe = function () {
      fetch("/api/auth/me", { credentials: "same-origin", headers: { Accept: "application/json" } })
      .then(function (res) {
        if (res.status >= 500) { setTimeout(askMe, 3000); return; }
        if (res.status === 401) {
          return res.json().catch(function () { return {}; }).then(function (body) {
            if (onAuthPage) return finish(null, null);
            goLogin(!!body.locked); // navigating away; leave the page as it is
          });
        }
        if (!res.ok) return fallback(); // 404 (auth not merged yet), ...
        return res.json().then(function (data) {
          if (!data || !data.user) return fallback();
          finish(data.user, data.session, data.remote);
        });
      }, function () { setTimeout(askMe, 3000); })
      .catch(fallback);
    };
    // The answer to /me came with the page: the whole bar is there at once. The rest waits until every script
    // has had its own DOMContentLoaded, as it always could while /me was being asked for.
    var sent = window.ccPage.answer("/api/auth/me");
    if (sent && sent.user) {
      awayTabs = sent.remote && !sent.remote.full ? sent.remote.tabs : null;
      perms = new Set(sent.user.perms || []);
      render(root, sent.user);
      setTimeout(function () { finish(sent.user, sent.session, sent.remote); }, 0);
      return;
    }
    render(root, null); // brand only, so the bar doesn't jump while /me loads
    askMe();
  }

  // Back can bring this page back as it was left, still running. Someone may have signed out since: check, and
  // bring the counts up to date.
  window.addEventListener("pageshow", function (e) {
    if (!e.persisted || onAuthPage || devMode || !cc.me) return;
    fetch("/api/auth/me", { credentials: "same-origin", headers: { Accept: "application/json" }, ccBackground: true }).then(function (res) {
      return res.json().then(function (body) {
        if (res.status === 401) goLogin(!!body.locked);
        else if (res.ok && body.user && body.user.id !== cc.me.id) location.reload();
        else if (!awayTabs) pollAll();
      });
    }).catch(function () { /* offline: the next request will tell */ });
  });

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
