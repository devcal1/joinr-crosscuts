// Personal dashboard (0.2.35, docs/plans/dashboard-plan.md): the routine rail, then Yesterday, Today
// and Tomorrow, then Waiting on you, Notifications and Messages. Routines keep a fixed slot (only
// their state changes); dated work goes by the day it happens. Each source is fetched once and split
// by day here. "Today" is the server's Sydney date (from /api/dashboard/routines), never the
// browser's clock. Every part is gated on window.cc (shell/shell.js) and stays hidden until loaded.
(function () {
  "use strict";

  var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  var WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  var BOARD_DAYS = ["mon", "tue", "wed", "thu", "fri"];
  var UNDATED_SHOWN = 3;
  var THEN_DAYS = 7;
  // /api/my-work lines that are routines now (section 3).
  var ROUTINE_LINES = { morning: 1, shiftReport: 1, stockCount: 1, loanMonths: 1 };

  function $(id) { return document.getElementById(id); }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  }
  function safeLink(s) {
    return typeof s === "string" && /^\/(?!\/)/.test(s) ? s : "";
  }

  // ------------------------------------------------------------------ dates ---
  function parse(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s || "");
    return m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : null;
  }
  function iso(d) { return d.toISOString().slice(0, 10); }
  function addDays(s, n) {
    var d = parse(s);
    d.setUTCDate(d.getUTCDate() + n);
    return iso(d);
  }
  function weekday(s) { return parse(s).getUTCDay(); } // 0 = Sunday
  function isWeekend(s) { var w = weekday(s); return w === 0 || w === 6; }
  function mondayOf(s) { var w = weekday(s); return addDays(s, w === 0 ? -6 : 1 - w); }
  // "27 Nov"
  function dMon(s) { var d = parse(s); return d ? d.getUTCDate() + " " + MONTHS[d.getUTCMonth()] : ""; }
  // "Fri 27"
  function wdDay(s) { var d = parse(s); return WD[d.getUTCDay()] + " " + d.getUTCDate(); }
  // "9:00"
  function fmtTime(t) {
    var m = /^(\d{2}):(\d{2})/.exec(t || "");
    return m ? Number(m[1]) + ":" + m[2] : "";
  }
  var SYD = new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney", year: "numeric", month: "2-digit", day: "2-digit" });
  function sydneyDate(isoStamp) {
    var t = Date.parse(isoStamp || "");
    return Number.isFinite(t) ? SYD.format(new Date(t)) : "";
  }

  // The days (section 2). Yesterday is the previous working day with any weekend folded in; Today
  // is today (at the weekend, the weekend); Tomorrow is the next working day; Then runs from the day
  // after Today (a Friday's weekend too) to a week past Tomorrow.
  function daysFor(today) {
    var w = weekday(today);
    var todayFrom = today;
    var todayTo = w === 6 ? addDays(today, 1) : today;
    var y = addDays(todayFrom, -1);
    while (isWeekend(y)) y = addDays(y, -1);
    var t = addDays(todayTo, 1);
    while (isWeekend(t)) t = addDays(t, 1);
    return {
      today: today,
      yFrom: y, yTo: addDays(todayFrom, -1),
      todayFrom: todayFrom, todayTo: todayTo,
      tom: t,
      thenFrom: addDays(todayTo, 1), thenTo: addDays(t, THEN_DAYS),
    };
  }
  function inRange(d, a, b) { return !!d && d >= a && d <= b; }

  // ---------------------------------------------------------------- greeting ---
  function renderGreeting(cc) {
    var parts = {};
    new Intl.DateTimeFormat("en-AU", {
      timeZone: "Australia/Sydney", weekday: "long", day: "numeric", month: "long", hour: "numeric", hourCycle: "h23",
    }).formatToParts(new Date()).forEach(function (p) { parts[p.type] = p.value; });
    var hour = parseInt(parts.hour, 10);
    var word = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
    var name = (cc.me && cc.me.displayName) || "";
    $("greeting").textContent = name ? word + ", " + name : word;
    $("today").textContent = parts.weekday + " " + parts.day + " " + parts.month;
  }

  // Admins: Add day note (docs/plans/payrun-notes-plan.md), the shared dialog from daynote.js.
  function renderDayNoteButton(cc) {
    if (!cc.can("users.admin") || !window.DayNote) return;
    var b = el("button", "hs-btn hs-btn-primary", "Add day note");
    b.type = "button";
    b.addEventListener("click", function () { window.DayNote.open({}); });
    $("dash-acts").appendChild(b);
  }

  // Someone whose keys give the dashboard nothing to show (the showroom) gets a line pointing at the menu.
  var WORKING = ["board.view", "accounts.view", "planner.view", "tasks.use", "messages.use", "orders.receive", "shift.report", "stock.count", "maintenance.manage", "invoices.edit", "users.admin"];
  function renderHint(cc) {
    if (WORKING.some(function (k) { return cc.can(k); })) return false;
    var hint = $("menu-hint");
    hint.textContent = cc.can("photos.search")
      ? "Open Photos from the menu above to search finished-job photos."
      : "Use the menu above to open the pages you can use.";
    hint.hidden = false;
    return true;
  }

  // ---------------------------------------------------------------- the grid ---
  var grid;
  function showGrid(part) {
    grid.classList.add(part);
    grid.hidden = false;
  }

  // ---------------------------------------------------------------- routines ---
  var STATE_WORD = { done: "Done", due: "Due", overdue: "Overdue", later: "Not due yet" };
  function renderRoutines(data) {
    var list = $("rt-list");
    list.replaceChildren();
    var rows = (data && data.routines) || [];
    rows.forEach(function (r) {
      var a = el("a", "dash-rt st-" + r.state);
      a.href = safeLink(r.href) || "/";
      a.title = r.label + " · " + r.cadence + " · " + r.text;
      a.setAttribute("data-key", r.key);
      a.setAttribute("data-state", r.state);
      a.appendChild(el("span", "dash-rn", r.label));
      a.appendChild(el("span", "dash-rc", r.cadence));
      var s = el("span", "dash-rs", r.text);
      s.insertBefore(el("span", "dash-sr", STATE_WORD[r.state] + ": "), s.firstChild);
      a.appendChild(s);
      list.appendChild(a);
    });
    if (data && data.more > 0) {
      var m = el("a", "dash-rmore", data.more + " more recurring " + (data.more === 1 ? "task" : "tasks"));
      m.href = "/tasks.html";
      list.appendChild(m);
    }
    if (rows.length) {
      $("dash-rail").hidden = false;
      showGrid("has-rail");
    }
  }

  // ------------------------------------------------------------------- items ---
  // An item: {kind, title, tm, st ('over'|'due'|'done'|'later'|''), href, date, time, timed, task, order}
  function itemNode(it, opts) {
    var row = el("div", "dash-it" + (it.st ? " st-" + it.st : "") + (it.timed ? " timed" : ""));
    var a = el(it.href ? "a" : "span");
    if (it.href) a.href = it.href;
    a.title = it.title;
    a.appendChild(el("span", "dash-kk", it.kind));
    a.appendChild(el("span", "dash-tt", it.title));
    // Job % complete (look C): a slot filled by fillProgress() once the numbers are in.
    if (it.jobId && window.JobProgress) {
      var slot = el("span", "dash-pct");
      slot.setAttribute("data-job", String(it.jobId));
      a.appendChild(slot);
    }
    if (it.tm) a.appendChild(el("span", "dash-tm" + (it.tmLong ? " dash-tm-long" : ""), it.tm));
    row.appendChild(a);
    if (it.task && opts && opts.done && window.ccTasks) {
      var b = window.ccTasks.doneButton(it.task, { onChange: opts.reload, say: say });
      if (b) row.appendChild(b);
    }
    return row;
  }
  function section(body, label, cls, items, opts) {
    if (!items.length) return 0;
    if (label) body.appendChild(el("div", "dash-sec" + (cls ? " " + cls : ""), label));
    items.forEach(function (it) { body.appendChild(itemNode(it, opts)); });
    return items.length;
  }
  function byTime(a, b) {
    return (a.time || "").localeCompare(b.time || "") || a.title.localeCompare(b.title);
  }
  function byDate(a, b) {
    return (a.date || "").localeCompare(b.date || "") || (a.order || 0) - (b.order || 0) || (a.time || "").localeCompare(b.time || "") || a.title.localeCompare(b.title);
  }

  // Today's Done / Undo line (taskui.js): text, or a node holding the Undo button; null clears it.
  function say(what, kind) {
    var msg = $("dash-note");
    msg.className = "dash-note" + (kind === "err" ? " err" : "");
    if (what == null) { msg.textContent = ""; msg.hidden = true; return; }
    msg.replaceChildren(what);
    msg.hidden = false;
  }

  // ----------------------------------------------------------- the sources ---
  var PLANNER_KIND = {
    event: "Planner", check_measure: "Planner", promised_install: "Install", inspection: "Inspection",
    leave: "Leave", invoice_due: "Invoice", invoices_overdue: "Invoice", vehicle_expiry: "Vehicle",
    vehicle_booking: "Vehicle", materials_ordered: "Delivery", materials_due: "Delivery", materials_in: "Delivery",
  };
  var KIND_ORDER = { Delivery: 1, Task: 2, Invoice: 3, Planner: 4, Inspection: 4, Leave: 4, Vehicle: 4, Install: 6, Mfg: 7 };

  function get(url, ok) {
    return ok ? api(url).catch(function () { return null; }) : Promise.resolve(null);
  }

  // Board rows (/api/schedule?week=yesterday): each row with the dates it runs. A workshop login
  // (a linked worker, no board.edit) sees only their own rows and days.
  function boardItems(cc, sched, workerId) {
    var out = [];
    if (!sched || !sched.weeks) return out;
    var own = workerId != null && !cc.can("board.edit");
    var jobLink = cc.can("jobs.view");
    sched.weeks.forEach(function (w) {
      ["installing", "manufacturing"].forEach(function (panel) {
        (w[panel] || []).forEach(function (r) {
          var dates = [];
          var names = {};
          BOARD_DAYS.concat(["wknd"]).forEach(function (key, i) {
            var cell = (r.cells && r.cells[key]) || [];
            var mine = !own || cell.some(function (c) { return Number(c.workerId) === Number(workerId); });
            var on = own ? mine : cell.length > 0 || !!(r.flags && r.flags[key]);
            if (!on) return;
            var ds = key === "wknd" ? [addDays(w.start, 5), addDays(w.start, 6)] : [addDays(w.start, i)];
            ds.forEach(function (d) {
              dates.push(d);
              names[d] = cell.map(function (c) { return c.name; });
            });
          });
          if (!dates.length) return;
          out.push({
            panel: panel,
            kind: panel === "installing" ? "Install" : "Mfg",
            title: r.jobName || "Job",
            jobId: r.jobId,
            href: jobLink && r.jobId ? "/job.html?id=" + encodeURIComponent(r.jobId) : "/schedule.html",
            dates: dates.sort(),
            names: names,
          });
        });
      });
    });
    return out;
  }
  function rowOn(row, a, b) {
    return row.dates.filter(function (d) { return inRange(d, a, b); });
  }
  function rowItem(row, d, st, withNames) {
    var n = row.dates.indexOf(d) + 1;
    var tm = n + "/" + row.dates.length;
    var long = withNames && row.panel === "installing" && row.names[d] && row.names[d].length;
    if (long) tm += " · " + row.names[d].join(", ");
    return { kind: row.kind, title: row.title, tm: tm, tmLong: !!long, st: st, href: row.href, date: d, order: KIND_ORDER[row.kind], jobId: row.jobId };
  }

  function plannerItem(e, d, st) {
    var timed = !e.allDay && !!e.startTime;
    var href = safeLink(e.link) || ("/planner.html?date=" + encodeURIComponent(e.start) + "&event=" + encodeURIComponent(e.id));
    var kind = PLANNER_KIND[e.source] || "Planner";
    return {
      kind: kind, title: e.title, st: st, href: href, date: d, timed: timed,
      time: timed ? e.startTime : "", tm: timed ? fmtTime(e.startTime) : "", order: KIND_ORDER[kind] || 4,
    };
  }

  // "Board 16mm, White, 22": an order line's text, then its quantity when it has one.
  function orderItem(l) {
    return (l.description || "Order line") + (l.quantity == null ? "" : ", " + Math.round(l.quantity * 100) / 100);
  }

  function deliveryItems(dl) {
    var open = [];
    var received = [];
    if (!dl) return { open: open, received: received };
    (dl.groups || []).forEach(function (g) {
      if (g.id === "nodate") return;
      (g.lines || []).forEach(function (l) {
        open.push({ date: l.expectedDate, title: orderItem(l) + ": " + (l.jobName || ""), href: "/deliveries.html" });
      });
    });
    var st = dl.stock || {};
    (st.items || []).forEach(function (s) {
      if (s.expectedDate) open.push({ date: s.expectedDate, title: s.label, href: safeLink(s.link) || "/deliveries.html" });
    });
    (dl.recent || []).forEach(function (l) {
      received.push({ date: l.receivedDate, title: orderItem(l) + ": " + (l.jobName || ""), href: "/deliveries.html" });
    });
    (st.recent || []).forEach(function (s) {
      received.push({ date: s.receivedDate, title: s.label, href: safeLink(s.link) || "/deliveries.html" });
    });
    return { open: open, received: received };
  }

  function taskHref(t) { return "/tasks.html?task=" + encodeURIComponent(t.id); }

  // ---------------------------------------------------------------- the days ---
  function loadDays(cc, R) {
    var D = daysFor(R.date);
    var planner = cc.can("planner.view");
    var board = cc.can("board.view");
    var deliveries = cc.can("orders.receive");
    var tasks = cc.can("tasks.use");
    if (!planner && !board && !deliveries && !tasks) return Promise.resolve();
    return Promise.all([
      get("/api/planner/events?from=" + D.yFrom + "&to=" + D.thenTo, planner),
      get("/api/schedule?week=" + D.yFrom, board),
      get("/api/orders/deliveries", deliveries),
      get("/api/tasks?view=mine&limit=200", tasks),
      get("/api/tasks?view=done&limit=100", tasks),
      get("/api/dashboard/week", board),
    ]).then(function (res) {
      renderDays(cc, R, D, { planner: res[0], sched: res[1], deliveries: res[2], mine: res[3], done: res[4], week: res[5] });
      fillProgress();
      showGrid("has-days");
      ["day-yest", "day-today", "day-tom"].forEach(function (id) { $(id).hidden = false; });
    });
  }

  // Job % complete on the board rows: one request for every job shown (GET /api/job-records/progress),
  // then pips and the number in each row's slot. A slot with nothing to show is removed.
  function fillProgress() {
    var slots = Array.prototype.slice.call(document.querySelectorAll(".dash-pct[data-job]"));
    var ids = [];
    slots.forEach(function (s) { var id = s.getAttribute("data-job"); if (ids.indexOf(id) < 0) ids.push(id); });
    if (!ids.length) return;
    api("/api/job-records/progress?ids=" + ids.slice(0, 500).join(","))
      .then(function (d) {
        var jobs = (d && d.jobs) || {};
        slots.forEach(function (s) {
          var j = jobs[s.getAttribute("data-job")];
          var n = j && j.percentComplete != null ? window.JobProgress.pips(j) : null;
          if (n) s.replaceChildren(n);
          else s.remove();
        });
      })
      .catch(function () { slots.forEach(function (s) { s.remove(); }); });
  }

  function renderDays(cc, R, D, src) {
    var reload = function () { return loadDays(cc, R); };
    var Y = { undone: [], carries: [], done: [] };
    var T = { overdue: [], timed: [], day: [], undated: [] };
    var M = { timed: [], day: [], then: [] };

    // Board rows.
    var rows = boardItems(cc, src.sched, R.workerId);
    var installingOn = {}; // "jobId|date" -> true, to drop a promised install already on the board
    rows.forEach(function (row) {
      if (row.panel === "installing") row.dates.forEach(function (d) { installingOn[row.jobId + "|" + d] = true; });
      var y = rowOn(row, D.yFrom, D.yTo);
      var t = rowOn(row, D.todayFrom, D.todayTo);
      if (y.length) {
        var last = y[y.length - 1];
        if (t.length) Y.carries.push(rowItem(row, last, "due"));
        else Y.done.push(rowItem(row, last, "done"));
      }
      if (t.length) T.day.push(rowItem(row, t[0], "", true));
      if (row.dates.indexOf(D.tom) >= 0) M.day.push(rowItem(row, D.tom, ""));
      else {
        var first = rowOn(row, D.thenFrom, D.thenTo).filter(function (d) { return d !== D.tom; })[0];
        if (first && !t.length) M.then.push(thenItem(rowItem(row, first, "later"), row.kind === "Install" ? "Install" : "Mfg"));
      }
    });

    // Deliveries.
    var dl = deliveryItems(src.deliveries);
    dl.open.forEach(function (x) {
      var it = { kind: "Delivery", title: x.title, href: x.href, date: x.date, order: 1 };
      if (x.date < D.todayFrom) {
        T.overdue.push(Object.assign({}, it, { st: "over", tm: dMon(x.date) }));
        if (inRange(x.date, D.yFrom, D.yTo)) Y.undone.push(Object.assign({}, it, { st: "over" }));
      } else if (inRange(x.date, D.todayFrom, D.todayTo)) T.day.push(Object.assign({}, it, { st: "due" }));
      else if (x.date === D.tom) M.day.push(it);
      else if (inRange(x.date, D.thenFrom, D.thenTo)) M.then.push(thenItem(Object.assign({}, it, { st: "later" }), "Delivery"));
    });
    dl.received.forEach(function (x) {
      if (inRange(x.date, D.yFrom, D.yTo)) Y.done.push({ kind: "Delivery", title: x.title, href: x.href, date: x.date, st: "done", order: 1 });
    });

    // Tasks (recurring ones are routines; they stay out of the days).
    var undated = [];
    ((src.mine && src.mine.rows) || []).forEach(function (t) {
      if (t.recurring) return;
      var it = { kind: "Task", title: t.title, href: taskHref(t), date: t.dueDate, task: t, order: 2 };
      if (!t.dueDate) { undated.push(it); return; }
      if (t.dueDate < D.todayFrom) {
        T.overdue.push(Object.assign({}, it, { st: "over", tm: dMon(t.dueDate) }));
        if (inRange(t.dueDate, D.yFrom, D.yTo)) Y.undone.push(Object.assign({}, it, { st: "over" }));
      } else if (inRange(t.dueDate, D.todayFrom, D.todayTo)) T.day.push(Object.assign({}, it, { st: "due", tm: "Due today" }));
      else if (t.dueDate === D.tom) M.day.push(it);
      else if (inRange(t.dueDate, D.thenFrom, D.thenTo)) M.then.push(thenItem(Object.assign({}, it, { st: "later" }), "Task"));
    });
    var me = cc.me && cc.me.id;
    ((src.done && src.done.rows) || []).forEach(function (t) {
      if (t.recurring || t.status !== "done") return;
      if (!(t.team || (t.assignee && Number(t.assignee.id) === Number(me)))) return;
      var d = sydneyDate(t.doneAt);
      if (inRange(d, D.yFrom, D.yTo)) Y.done.push({ kind: "Task", title: t.title, href: taskHref(t), date: d, st: "done", order: 2 });
    });

    // Planner (tasks and recurring tasks come from their own lists; deliveries from theirs when loaded).
    var events = ((src.planner && src.planner.events) || []).filter(function (e) {
      if (e.source === "task_due" || e.source === "recurring_task") return false;
      if (src.deliveries && /^materials_/.test(e.source || "")) return false;
      return true;
    });
    events.forEach(function (e) {
      var end = e.end || e.start;
      var on = function (a, b) { return e.start <= b && end >= a; };
      var dropPromise = function (d) { return e.source === "promised_install" && e.job && installingOn[e.job.id + "|" + d]; };
      // Yesterday.
      if (on(D.yFrom, D.yTo) && !dropPromise(e.start)) {
        var yi = plannerItem(e, e.start < D.yFrom ? D.yFrom : e.start, e.overdue ? "over" : "done");
        yi.timed = false; // the time sits on the right in Yesterday
        (e.overdue ? Y.undone : Y.done).push(yi);
      }
      // Overdue: open items dated before today (and Accounts' "N invoices overdue" on today).
      if (e.overdue && (e.start < D.todayFrom || e.source === "invoices_overdue")) {
        var o = plannerItem(e, e.start, "over");
        if (!o.timed || e.source === "invoices_overdue") o.tm = e.source === "invoices_overdue" ? "" : dMon(e.start);
        else o.tm = dMon(e.start);
        o.timed = false;
        T.overdue.push(o);
        return;
      }
      if (on(D.todayFrom, D.todayTo) && !dropPromise(D.todayFrom)) {
        var td = e.start < D.todayFrom ? D.todayFrom : e.start;
        var it = plannerItem(e, td, e.source === "invoice_due" ? "due" : "");
        if (it.timed && D.todayTo !== D.todayFrom) it.tm = wdDay(td).split(" ")[0] + " " + it.tm;
        (it.timed ? T.timed : T.day).push(it);
      }
      if (on(D.tom, D.tom) && !dropPromise(D.tom)) {
        var mt = plannerItem(e, D.tom, "");
        (mt.timed ? M.timed : M.day).push(mt);
      } else if (on(D.thenFrom, D.thenTo) && !on(D.todayFrom, D.todayTo)) {
        var td2 = e.start < D.thenFrom ? D.thenFrom : e.start;
        if (td2 !== D.tom && !dropPromise(td2)) M.then.push(thenItem(plannerItem(e, td2, "later"), null));
      }
    });

    // ---- Yesterday
    var yb = $("day-yest-body");
    yb.replaceChildren();
    $("day-yest-h").textContent = (D.yTo === addDays(R.date, -1) && D.yFrom === D.yTo ? "Yesterday" : "Last working day") + " · " + wdDay(D.yFrom);
    var yn = 0;
    yn += section(yb, "Left undone", "st-over", Y.undone.sort(byDate));
    yn += section(yb, "Carries on today", "st-due", Y.carries.sort(byDate));
    yn += section(yb, "Done", "", Y.done.sort(byDate));
    if (!yn) yb.appendChild(el("p", "dash-nothing", "Nothing on"));

    // ---- Today
    var tb = $("day-today-body");
    tb.replaceChildren();
    $("day-today-h").textContent = "Today · " + wdDay(D.todayFrom) + (D.todayTo !== D.todayFrom ? "–" + parse(D.todayTo).getUTCDate() : "");
    var opts = { done: true, reload: reload };
    var tn = 0;
    T.overdue.sort(function (a, b) { return (a.order - b.order) || byDate(a, b); });
    tn += section(tb, "Overdue · " + T.overdue.length, "st-over", T.overdue, opts);
    tn += section(tb, "At a time", "", T.timed.sort(byTime), opts);
    tn += section(tb, "Today", "", T.day.sort(function (a, b) { return (a.order - b.order) || byDate(a, b); }), opts);
    if (undated.length) {
      var shown = undated.slice(0, UNDATED_SHOWN);
      tn += section(tb, "No date", "", shown, opts);
      if (undated.length > shown.length) {
        var more = { kind: "Task", title: (undated.length - shown.length) + " more without a date", href: "/tasks.html", st: "later" };
        tb.appendChild(itemNode(more));
      }
    }
    if (!tn) tb.appendChild(el("p", "dash-nothing", "Nothing on"));
    $("day-today-n").textContent = tn ? tn + (tn === 1 ? " item" : " items") : "";
    renderQuickLinks(cc, src.week);

    // ---- Tomorrow
    var mb = $("day-tom-body");
    mb.replaceChildren();
    $("day-tom-h").textContent = (D.tom === addDays(D.todayTo, 1) && D.todayTo === R.date ? "Tomorrow" : "Next working day") + " · " + wdDay(D.tom);
    var mn = 0;
    mn += section(mb, "", "", M.timed.sort(byTime));
    mn += section(mb, M.timed.length ? "All day" : "", "", M.day.sort(function (a, b) { return (a.order - b.order) || byDate(a, b); }));
    mn += section(mb, "Then", "", M.then.sort(byDate));
    if (!mn) mb.appendChild(el("p", "dash-nothing", "Nothing on"));
    if (window.cc && window.cc.refreshBadges) window.cc.refreshBadges();
  }

  // A "Then" line: the day in the label column, the kind in words before the title.
  function thenItem(it, word) {
    var w = word || it.kind;
    return Object.assign({}, it, {
      kind: wdDay(it.date),
      title: w && w !== "Planner" ? w + ": " + it.title : it.title,
      tm: it.timed ? fmtTime(it.time) : "",
      timed: false,
      st: "later",
    });
  }

  // Today's foot: Planner, My tasks and the Board with this week's summary.
  function renderQuickLinks(cc, week) {
    var host = $("day-today-links");
    host.replaceChildren();
    function link(href, text) {
      var a = el("a", "hs-btn", text);
      a.href = href;
      host.appendChild(a);
    }
    if (cc.can("planner.view")) link("/planner.html", "Planner");
    if (cc.can("tasks.use")) link("/tasks.html", "My tasks");
    if (cc.can("board.view")) {
      var t = "Board";
      if (week) t += " · " + week.manufacturing + " mfg, " + week.installing + " install, " + week.backlog + " waiting";
      link("/schedule.html", t);
    }
    host.hidden = !host.children.length;
  }

  // ------------------------------------------------------------ right column ---
  function showSide(id) {
    $(id).hidden = false;
    $("dash-side").hidden = false;
    showGrid("has-side");
  }
  function rowLink(href, text, cls) {
    var a = el("a", "dash-row" + (cls ? " " + cls : ""));
    a.href = href;
    a.title = text;
    a.appendChild(el("span", "dash-m", text));
    var li = el("li");
    li.appendChild(a);
    return li;
  }

  // Waiting on you: /api/my-work without the lines that are routines now, plus the stock order lines
  // (stock.order) and the alarm leavers (alarms.manage), each one line.
  function renderWaiting(cc) {
    var jobs = [
      api("/api/my-work").catch(function () { return null; }),
      get("/api/stock/summary", cc.can("stock.order")),
      get("/api/alarms/summary", cc.can("alarms.manage")),
    ];
    Promise.all(jobs).then(function (res) {
      var list = $("waiting-list");
      list.replaceChildren();
      var n = 0;
      ((res[0] && res[0].items) || []).forEach(function (it) {
        if (ROUTINE_LINES[it.key]) return;
        list.appendChild(rowLink(safeLink(it.href) || "/", it.text));
        n++;
      });
      var s = res[1];
      if (s) {
        (s.stockToOrder || []).forEach(function (m) {
          var k = Number(m.toOrder) || 0;
          if (!k) return;
          list.appendChild(rowLink("/orders.html?stock=" + encodeURIComponent(m.month), "Stock order " + m.label + ": " + k + " to order"));
          n++;
        });
        (s.stockToSend || []).forEach(function (m) {
          list.appendChild(rowLink("/stock.html?period=" + encodeURIComponent(m.period), "Stock count " + m.label + " counted, not sent", "dash-attend"));
          n++;
        });
      }
      var leavers = (res[2] && Array.isArray(res[2].leavers)) ? res[2].leavers : [];
      if (leavers.length) {
        list.appendChild(rowLink("/alarms.html", leavers.length + (leavers.length === 1 ? " alarm slot held by a leaver" : " alarm slots held by leavers"), "dash-attend"));
        n++;
      }
      if (!n) return;
      $("waiting-n").textContent = String(n);
      showSide("waiting");
    });
  }

  // The latest five alerts, one line each (the body on hover). Each marks itself read and follows its link.
  function renderAlerts(cc) {
    if (cc.dev) return;
    $("alerts-all").addEventListener("click", function () { cc.openAlerts(); });
    api("/api/notifications?limit=5")
      .then(function (data) {
        if (!data) return;
        var list = $("alerts-list");
        var rows = data.rows || [];
        $("alerts-empty").hidden = rows.length > 0;
        rows.forEach(function (n) {
          var link = safeLink(n.link);
          var item = el(link ? "a" : "button", "dash-row dash-nrow" + (n.readAt ? "" : " dash-unr"));
          if (link) item.href = link;
          else item.type = "button";
          item.title = n.body ? n.title + " · " + n.body : n.title;
          var m = el("span", "dash-m", n.title);
          if (!n.readAt) m.insertBefore(el("span", "dash-sr", "Unread: "), m.firstChild);
          item.appendChild(m);
          item.appendChild(el("span", "dash-s", cc.timeAgo(n.createdAt)));
          item.addEventListener("click", function (e) {
            if (link && (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey)) return;
            e.preventDefault();
            cc.openAlert(n);
          });
          var li = el("li");
          li.appendChild(item);
          list.appendChild(li);
        });
        showSide("alerts-section");
      })
      .catch(function () { /* optional; leave it hidden */ });
  }

  // Messages: channels with unread messages, one per line; the rest folded into one line.
  function renderMessages(cc) {
    if (!cc.can("messages.use")) return;
    api("/api/messages/channels")
      .then(function (data) {
        if (!data) return;
        var list = $("messages-list");
        var rows = data.rows || [];
        $("messages-empty").hidden = rows.length > 0;
        var total = 0;
        var quiet = [];
        rows.forEach(function (ch) {
          var n = Number(ch.unread) || 0;
          if (!n) { quiet.push(ch.name); return; }
          total += n;
          var a = el("a", "dash-row");
          a.href = "/messages.html?channel=" + encodeURIComponent(ch.slug);
          a.appendChild(el("span", "dash-m", ch.name));
          a.appendChild(el("span", "dash-s dash-unread", n + " new"));
          var li = el("li");
          li.appendChild(a);
          list.appendChild(li);
        });
        if (quiet.length) {
          var q = el("a", "dash-row dash-quiet");
          q.href = "/messages.html";
          q.title = quiet.join(", ") + ": up to date";
          q.appendChild(el("span", "dash-m", quiet.join(", ")));
          q.appendChild(el("span", "dash-s", "Up to date"));
          var li = el("li");
          li.appendChild(q);
          list.appendChild(li);
        }
        var meta = $("messages-n");
        meta.textContent = total ? total + " new" : "";
        meta.className = "dash-meta" + (total ? " dash-unread" : "");
        showSide("messages");
      })
      .catch(function () { /* optional; leave it hidden */ });
  }

  function init(cc) {
    grid = $("dash-grid");
    renderGreeting(cc);
    renderDayNoteButton(cc);
    if (renderHint(cc)) return;
    api("/api/dashboard/routines")
      .then(function (R) {
        if (!R) return;
        renderRoutines(R);
        return loadDays(cc, R);
      })
      .catch(function () { /* the rest of the page still loads */ });
    renderWaiting(cc);
    renderAlerts(cc);
    renderMessages(cc);
  }

  if (window.cc && window.cc.loaded) init(window.cc);
  else document.addEventListener("cc:ready", function () { init(window.cc); });
})();
