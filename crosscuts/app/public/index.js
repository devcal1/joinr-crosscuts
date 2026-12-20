// Personal dashboard (0.2.35, docs/plans/dashboard-plan.md): the routine rail, then Yesterday, Today
// and Tomorrow, then Waiting on you and New (messages and alerts). Routines keep a fixed slot (only
// their state changes); dated work goes by the day it happens. 0.2.46 (dashboard-actions-plan.md): a line
// carries a button for what can be done on the spot, or one that opens its page; a pressed line stays,
// struck through, with Undo until the day ends; the foot of each day is that day's board. Each source is fetched once and split
// by day here. "Today" is the server's Sydney date (from /api/dashboard/routines), never the
// browser's clock. Every part is gated on window.cc (shell/shell.js) and stays hidden until loaded.
(function () {
  "use strict";

  var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  var WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  var LONG_WD = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  var BOARD_DAYS = ["mon", "tue", "wed", "thu", "fri"];
  var UNDATED_SHOWN = 3;
  var THEN_DAYS = 7;
  var RUN_GAP = 4; // calendar days: a Friday and the Tuesday after are one run
  // /api/my-work lines that are routines now (section 3), and the slot each one is. A line goes only when
  // that slot is on this person's rail.
  var ROUTINE_LINES = { morning: "morning", shiftReport: "shift", stockCount: "stockCount", loanMonths: "loans" };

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
    var todo = 0;
    ctx.rail = {};
    rows.forEach(function (r) {
      ctx.rail[r.key] = true;
      var due = r.state === "due" || r.state === "overdue";
      if (due) todo++;
      // Nothing to do: the name and its state on one line. How often it comes round (dash-rc) shows when
      // the row is pointed at or reached with the keyboard.
      var box = el("div", "dash-rt st-" + r.state + (due ? "" : " is-quiet"));
      var a = el("a", "dash-ra");
      a.href = safeLink(r.href) || "/";
      box.setAttribute("data-key", r.key);
      box.setAttribute("data-state", r.state);
      var words = el("span", "dash-rw");
      words.appendChild(el("span", "dash-rn", r.label));
      var s = el("span", "dash-rs", r.text);
      s.insertBefore(el("span", "dash-sr", STATE_WORD[r.state] + ": "), s.firstChild);
      words.appendChild(s);
      a.appendChild(words);
      a.appendChild(el("span", "dash-rc", r.cadence));
      box.appendChild(a);
      var act = due && r.taskId ? routineAct(r) : null;
      if (due && !act) a.appendChild(openMark(ROUTINE_OPEN[r.key] || "Open"));
      var pressed = doneRows().filter(function (d) { return d.item.section === "rail" && d.item.slot === r.key; }).pop();
      if (act || pressed) {
        var acts = el("span", "dash-rb");
        if (act) acts.appendChild(actButton(act));
        if (pressed) acts.appendChild(undoButton(pressed.key, pressed.item.title));
        box.appendChild(acts);
      }
      list.appendChild(box);
    });
    if (data && data.more > 0) {
      var m = el("a", "dash-rmore", data.more + " more recurring " + (data.more === 1 ? "task" : "tasks"));
      m.href = "/tasks.html";
      if (data.moreOverdue) m.appendChild(el("span", "dash-late", ", " + data.moreOverdue + " overdue"));
      list.appendChild(m);
    }
    todo += Number(data && data.moreOverdue) || 0;
    $("rt-n").textContent = todo ? todo + " to do" : "";
    if (rows.length) {
      $("dash-rail").hidden = false;
      showGrid("has-rail");
    }
  }

  // ------------------------------------------------------------- the buttons ---
  // An act: {key, b (the button), said, run() -> a truthy result, or null when the person cancelled, item}.
  // The key says what it is ("order:12"), so Undo works from the key alone, after a reload too.
  var ROUTINE_OPEN = { stockCount: "Count", boardCount: "Count", payRun: "Review" };
  var WAITING_OPEN = { toConfirm: "Confirm", toOrder: "Order" };
  // shown: the items that are rows under Today, by name ("order:12"); wait: the last answers for Waiting on you.
  var ctx = { cc: null, R: null, D: null, src: null, done: {}, busy: {}, ver: 0, waitSeq: 0, shown: {}, rail: {}, wait: null, daysIn: false }; // done: key -> the line as pressed; busy: keys being sent; ver: goes up with each press or undo
  function doneRows() { return Object.keys(ctx.done).map(function (k) { return { key: k, item: ctx.done[k] }; }); }

  function send(method, path, body) {
    return api(path, body === undefined ? { method: method } : { method: method, body: JSON.stringify(body) });
  }
  function idOf(key) { return encodeURIComponent(key.slice(key.indexOf(":") + 1)); }
  // "stock:<type>:<id>": the id may hold colons.
  function stockOf(key) {
    var rest = key.slice(6);
    var at = rest.indexOf(":");
    return { type: rest.slice(0, at), id: rest.slice(at + 1) };
  }
  var UNDO = {
    task: function (k) { return send("POST", "/api/tasks/" + idOf(k) + "/reopen"); },
    maint: function (k) { return send("POST", "/api/maintenance/occurrences/" + idOf(k) + "/reopen"); },
    order: function (k) { return send("PATCH", "/api/orders/" + idOf(k), { status: "ordered" }); },
    stock: function (k) { return window.OrderUI.sendReceived(stockOf(k), { undo: true }); },
    invoice: function (k) { return send("POST", "/api/invoices/" + idOf(k) + "/unpaid"); },
    inspection: function (k) { return send("PATCH", "/api/inspections/" + idOf(k), { status: "booked" }); },
    booking: function (k) { return send("POST", "/api/vehicle-bookings/" + idOf(k) + "/done", { done: false }); },
    plan: function () { return Promise.resolve(); }, // its saved row is the tick
  };

  // A small confirmation in the shared dialog frame.
  function ask(title, what, hint, submit, run) {
    var ui = window.OrderUI.ui;
    return ui.dialog({ title: title, note: what + ".", hint: hint, submit: submit, run: function () { return ui.sendVia(run); } });
  }
  function taskAct(t) {
    if (!window.ccTasks || !window.ccTasks.canMarkDone(t)) return null;
    return { key: "task:" + t.id, b: "Done", said: "Done", run: function () { return send("POST", "/api/tasks/" + t.id + "/done"); } };
  }
  function routineAct(r) {
    var maint = r.key.indexOf("maintenance:") === 0;
    return {
      key: (maint ? "maint:" : "task:") + r.taskId, b: "Done", said: "Done",
      item: { kind: "Routine", title: r.label, href: r.href, section: "rail", slot: r.key },
      run: function () { return send("POST", maint ? "/api/maintenance/occurrences/" + r.taskId + "/done" : "/api/tasks/" + r.taskId + "/done", {}); },
    };
  }
  function orderAct(l) {
    if (!window.OrderUI.actions(l).receive) return null;
    return { key: "order:" + l.id, b: "Received", said: "Received", run: function () { return window.OrderUI.receive(l); } };
  }
  function stockAct(it) {
    return {
      key: "stock:" + it.type + ":" + it.id, b: "Received", said: "Received",
      run: function () {
        return window.OrderUI.receiveItem(
          { name: window.OrderUI.stockName(it), orderedDate: it.orderedDate, deliveryNote: it.deliveryNote },
          function (body) { return window.OrderUI.sendReceived(it, body); }
        );
      },
    };
  }
  // A planner line's button: what it is decides it, and whether this login may do it.
  function plannerAct(e) {
    var can = ctx.cc.can;
    var id = String(e.id || "").split(":").pop();
    if (e.done) return null;
    if (e.source === "event") return { key: "plan:" + e.id, b: "Done", said: "Done", run: function () { return Promise.resolve(true); } };
    if (e.source === "invoice_due" && can("invoices.edit")) {
      return { key: "invoice:" + id, b: "Paid", said: "Paid", run: function () {
        return ask("Mark paid?", e.title, "It is marked paid with today's date.", "Mark paid", function () { return send("POST", "/api/invoices/" + id + "/paid", {}); });
      } };
    }
    if (e.source === "inspection" && can("inspections.edit")) {
      return { key: "inspection:" + id, b: "Done", said: "Done", run: function () {
        return ask("Inspection done?", e.title, "It is marked done on the job.", "Mark done", function () { return send("PATCH", "/api/inspections/" + id, { status: "done" }); });
      } };
    }
    if (e.source === "vehicle_booking" && can("maintenance.manage")) {
      return { key: "booking:" + id, b: "Done", said: "Done", run: function () {
        return ask("Vehicle booking done?", e.title, "It is marked done on the Vehicles page.", "Mark done", function () { return send("POST", "/api/vehicle-bookings/" + id + "/done", { done: true }); });
      } };
    }
    return null;
  }

  // "Open" and the like sit inside the line's own link, so there is one stop for the keyboard.
  function openMark(word) { return el("span", "hs-btn dash-b", word); }
  function actButton(act) {
    var b = el("button", "hs-btn hs-btn-primary dash-b", act.b);
    b.type = "button";
    b.setAttribute("data-act", act.key);
    b.disabled = !!ctx.busy[act.key];
    b.setAttribute("aria-label", act.b + ": " + act.item.title);
    b.addEventListener("click", function () { press(act); });
    return b;
  }
  function undoButton(key, title) {
    var b = el("button", "hs-btn hs-btn-quiet dash-b dash-undo", "Undo");
    b.type = "button";
    b.setAttribute("data-undo", key);
    b.disabled = !!ctx.busy[key];
    b.setAttribute("aria-label", "Undo: " + title);
    b.addEventListener("click", function () { undo(key, title); });
    return b;
  }
  function focusOn(attr, key) {
    var list = Array.prototype.filter.call(document.querySelectorAll("[" + attr + "]"), function (n) { return n.getAttribute(attr) === key; });
    var n = list.filter(function (x) { return x.closest("#day-today, #dash-rail"); })[0] || list[0];
    if (n) n.focus();
  }
  // The same line can show twice (Yesterday's Left undone and Today's Overdue): both lock together.
  // Kept in ctx.busy too, so a redraw for another line doesn't turn a button being sent back on.
  function lock(key, on) {
    if (on) ctx.busy[key] = true;
    else delete ctx.busy[key];
    document.querySelectorAll("[data-act], [data-undo]").forEach(function (n) {
      if (n.getAttribute("data-act") === key || n.getAttribute("data-undo") === key) n.disabled = on;
    });
  }
  // Everything again from the server, then the counts in the menu bar and Waiting on you.
  function reload() {
    var ver = ctx.ver;
    return api("/api/dashboard/routines").then(function (R) {
      return loadDays(ctx.cc, R, ver).then(function () {
        if (ver !== ctx.ver) return reload(); // another line was pressed meanwhile: these answers are old
        renderRoutines(R);
        after();
      });
    });
  }
  function after() {
    if (window.cc.refreshCounts) window.cc.refreshCounts();
    renderWaiting(ctx.cc);
  }

  function press(act) {
    var row = { key: act.key, item: Object.assign({ said: act.said }, act.item) };
    lock(act.key, true);
    say(null);
    act.run()
      .then(function (res) {
        if (!res) { lock(act.key, false); return null; } // cancelled
        if (res.refused) { delete ctx.busy[act.key]; return reload(); } // the dialog said why; show the line as it is now
        // The action is done by now; only a planner tick is lost if its row can't be saved.
        var saved = send("PUT", "/api/dashboard/done", row);
        if (act.key.indexOf("plan:") !== 0) saved = saved.catch(function () { return null; });
        return saved
          .then(function () {
            delete ctx.busy[act.key];
            ctx.ver++;
            ctx.done[act.key] = row.item;
            if (row.item.section === "rail") return reload();
            renderDays();
            return after();
          })
          .then(function () { focusOn("data-undo", act.key); });
      })
      .catch(function (e) {
        // Someone may have done it already: show the lines as they are, and say why.
        delete ctx.busy[act.key];
        return reload().catch(function () { lock(act.key, false); }).then(function () { say(e.message, "err"); });
      });
  }
  function undo(key, title) {
    lock(key, true);
    say(null);
    UNDO[key.slice(0, key.indexOf(":"))](key)
      .then(function () { return send("DELETE", "/api/dashboard/done?key=" + encodeURIComponent(key)); })
      .then(function () {
        delete ctx.busy[key];
        delete ctx.done[key];
        ctx.ver++;
        return reload();
      })
      .then(function () { focusOn("data-act", key); })
      .catch(function (e) {
        delete ctx.busy[key];
        return reload().catch(function () { lock(key, false); }).then(function () { say("Couldn't undo " + title + ": " + e.message, "err"); });
      });
  }

  // ------------------------------------------------------------------- items ---
  // An item: {kind, title, tm, st ('over'|'due'|'done'|'later'|''), href, date, time, timed, order,
  // act (a button, above), open (a word: a button-look inside the link), doneKey (pressed today)}
  function itemNode(it) {
    var row = el("div", "dash-it" + (it.st ? " st-" + it.st : "") + (it.timed ? " timed" : ""));
    var a = el(it.href ? "a" : "span", "dash-l");
    if (it.href) a.href = it.href;
    a.title = it.title;
    a.appendChild(el("span", "dash-kk", it.kind));
    a.appendChild(el("span", "dash-tt", it.title));
    if (it.tm) a.appendChild(el("span", "dash-tm", it.tm));
    if (it.open && it.href) a.appendChild(openMark(it.open));
    row.appendChild(a);
    if (it.doneKey) {
      row.classList.add("is-pressed");
      row.appendChild(el("span", "dash-said", it.said));
      row.appendChild(undoButton(it.doneKey, it.title));
    } else if (it.act) row.appendChild(actButton(it.act));
    return row;
  }
  function section(body, label, cls, items) {
    if (!items.length) return 0;
    if (label) body.appendChild(el("div", "dash-sec" + (cls ? " " + cls : ""), label));
    items.forEach(function (it) { body.appendChild(itemNode(it)); });
    return items.length;
  }
  function byTime(a, b) {
    return (a.time || "").localeCompare(b.time || "") || a.title.localeCompare(b.title);
  }
  function byDate(a, b) {
    return (a.date || "").localeCompare(b.date || "") || (a.order || 0) - (b.order || 0) || (a.time || "").localeCompare(b.time || "") || a.title.localeCompare(b.title);
  }

  // Today's message line (a refusal, mostly); null clears it.
  function say(what, kind) {
    var msg = $("dash-note");
    msg.className = "dash-note" + (kind === "err" ? " err" : "");
    if (what == null) { msg.textContent = ""; msg.hidden = true; return; }
    msg.textContent = what;
    msg.hidden = false;
  }

  // ----------------------------------------------------------- the sources ---
  var PLANNER_KIND = {
    event: "Planner", check_measure: "Planner", promised_install: "Install", inspection: "Inspection",
    leave: "Leave", invoice_due: "Invoice", invoices_overdue: "Invoice", vehicle_expiry: "Vehicle",
    vehicle_booking: "Vehicle", materials_ordered: "Delivery", materials_due: "Delivery", materials_in: "Delivery",
  };
  var OPENS = { vehicle_expiry: 1, check_measure: 1, invoice_due: 1, materials_due: 1 }; // planner lines with a page to act on
  var KIND_ORDER = { Delivery: 1, Task: 2, Invoice: 3, Planner: 4, Inspection: 4, Leave: 4, Vehicle: 4, Install: 6, Mfg: 7 };

  function get(url, ok) {
    return ok ? api(url).catch(function () { return null; }) : Promise.resolve(null);
  }

  // Board rows: one per job and panel over the weeks fetched (the board keeps a row per week), with the
  // days it runs and who is on it. A workshop login (a linked worker, no board.edit) sees only their
  // own rows and days.
  function boardRows(cc, weeks, workerId) {
    var own = workerId != null && !cc.can("board.edit");
    var jobLink = cc.can("jobs.view");
    var byKey = {};
    var out = [];
    weeks.forEach(function (w) {
      ["installing", "manufacturing"].forEach(function (panel) {
        (w[panel] || []).forEach(function (r) {
          BOARD_DAYS.concat(["wknd"]).forEach(function (key, i) {
            var cell = (r.cells && r.cells[key]) || [];
            var on = own ? cell.some(function (c) { return Number(c.workerId) === Number(workerId); }) : cell.length > 0 || !!(r.flags && r.flags[key]);
            if (!on) return;
            var k = panel + "|" + (r.jobId || "row" + r.rowId);
            var row = byKey[k];
            if (!row) {
              row = byKey[k] = {
                panel: panel, kind: panel === "installing" ? "Install" : "Mfg", title: r.jobName || "Job", jobId: r.jobId,
                href: jobLink && r.jobId ? "/job.html?id=" + encodeURIComponent(r.jobId) : "/schedule.html", crew: {},
              };
              out.push(row);
            }
            var d = addDays(w.start, i); // the Weekend cell counts as its Saturday
            row.crew[d] = (row.crew[d] || []).concat(cell);
          });
        });
      });
    });
    out.forEach(function (row) { row.days = Object.keys(row.crew).sort(); });
    return out;
  }
  function slotOf(d) { return weekday(d) === 0 ? addDays(d, -1) : d; } // a Sunday is in Saturday's cell
  // The row's first board day in [a, b], or undefined.
  function rowDay(row, a, b) {
    return row.days.filter(function (d) { return d >= slotOf(a) && d <= b; })[0];
  }
  // Where a day sits in the job's run, as [word, "start"|"end"|""]. Days no more than RUN_GAP apart are
  // one run, so a weekend doesn't split it. A run that reaches the edge of the weeks fetched has no
  // known start (or end), so it never claims one.
  function runWord(row, d, span) {
    var days = row.days;
    var i = days.indexOf(d);
    var a = i;
    var z = i;
    while (a > 0 && addDays(days[a - 1], RUN_GAP) >= days[a]) a--;
    while (z < days.length - 1 && addDays(days[z], RUN_GAP) >= days[z + 1]) z++;
    var startKnown = addDays(span.from, RUN_GAP) <= days[a];
    var endKnown = addDays(days[z], RUN_GAP) <= span.to;
    if (startKnown && endKnown && a === z) return ["One day", "end"];
    if (endKnown && i === z) return ["Last day", "end"];
    if (startKnown && i === a) return ["Starts", "start"];
    if (!startKnown) return ["Carries on", ""];
    return ["Day " + (i - a + 1) + (endKnown ? " of " + (z - a + 1) : ""), ""];
  }
  // when: "today", "on Monday". link: only Today carries Open board (the board is on the menu too). A day
  // with nothing on the board is one line at the foot of its column. Returns how many rows it drew.
  function boardHalf(host, rows, a, b, span, when, link, summary) {
    host.replaceChildren();
    host.hidden = false;
    var any = rows.some(function (r) { return rowDay(r, a, b); });
    host.classList.toggle("is-empty", !any);
    var head = el("div", any ? "dash-bh" : "dash-foot");
    head.appendChild(any ? el("h3", null, "On the board") : el("span", null, ownBoard() ? "Board: you're not on it " + when : "Board: nothing on " + when.replace(/^on /, "")));
    if (link) {
      var open = el("a", any ? null : "hs-btn hs-btn-quiet dash-b", "Open board");
      open.href = "/schedule.html";
      if (summary) open.title = summary;
      head.appendChild(open);
    }
    host.appendChild(head);
    if (!any) return 0;
    var body = el("div", "dash-pb");
    host.appendChild(body);
    var n = 0;
    [["installing", "Installing"], ["manufacturing", "Manufacturing"]].forEach(function (p) {
      var list = rows.filter(function (r) { return r.panel === p[0] && rowDay(r, a, b); });
      if (!list.length) return;
      n += list.length;
      body.appendChild(el("div", "dash-sec", p[1] + " · " + list.length));
      list.forEach(function (r) {
        var d = rowDay(r, a, b);
        var row = el("div", "dash-mv");
        var name = el("a", "dash-mj", r.title);
        name.href = r.href;
        row.appendChild(name);
        // Job % complete (look C): a slot filled by fillProgress() once the numbers are in.
        if (r.jobId && window.JobProgress) {
          var slot = el("span", "dash-pct");
          slot.setAttribute("data-job", String(r.jobId));
          row.appendChild(slot);
        }
        var w = runWord(r, d, span);
        row.appendChild(el("span", "dash-run" + (w[1] ? " is-" + w[1] : ""), w[0]));
        var crew = el("span", "dash-crew");
        var seen = {};
        r.crew[d].forEach(function (c) {
          if (seen[c.workerId]) return;
          seen[c.workerId] = true;
          var chip = el("span", "dash-chip", c.name);
          var col = hueChip(c);
          chip.style.background = col.bg;
          chip.style.color = col.fg;
          crew.appendChild(chip);
        });
        if (crew.children.length) row.appendChild(crew);
        body.appendChild(row);
      });
    });
    return n;
  }
  // A linked worker who can't edit the board sees only their own rows (boardRows).
  function ownBoard() { return ctx.R.workerId != null && !ctx.cc.can("board.edit"); }

  // The board halves take only the room they need, so the day's list above gets the rest. They start at one
  // height in all three days when that leaves every list whole; otherwise each is as tall as its own rows.
  // A half never takes more than 43% of the column unless the list above leaves more free.
  function sizeHalves() {
    var days = ["day-yest", "day-today", "day-tom"].map($).filter(function (d) {
      var h = d.querySelector(".dash-half");
      h.style.flexBasis = "";
      return !h.hidden && !h.classList.contains("is-empty");
    });
    if (!days.length || !window.matchMedia("(min-width: 1100px) and (min-height: 600px)").matches) return;
    // How tall a scrolling part's rows are, whatever height it has now.
    function rowsOf(box) {
      var last = box.lastElementChild;
      return last ? Math.ceil(last.getBoundingClientRect().bottom - box.getBoundingClientRect().top + box.scrollTop + parseFloat(getComputedStyle(box).paddingBottom)) : 0;
    }
    var sizes = days.map(function (d) {
      var h = d.querySelector(".dash-half");
      var note = d.querySelector(".dash-note");
      var room = d.clientHeight - d.firstElementChild.offsetHeight - (note ? note.offsetHeight : 0);
      return { half: h, need: h.firstChild.offsetHeight + rowsOf(h.querySelector(".dash-pb")) + 1, free: room - rowsOf(d.querySelector(".dash-pb")), most: d.clientHeight * 0.43 };
    });
    var tallest = Math.max.apply(null, sizes.map(function (z) { return z.need; }));
    var level = sizes.every(function (z) { return z.free >= tallest; });
    sizes.forEach(function (z) { z.half.style.flexBasis = Math.round(level ? tallest : Math.min(z.need, Math.max(z.most, z.free))) + "px"; });
  }

  function plannerItem(e, d, st) {
    var timed = !e.allDay && !!e.startTime;
    var href = safeLink(e.link) || ("/planner.html?date=" + encodeURIComponent(e.start) + "&event=" + encodeURIComponent(e.id));
    var kind = PLANNER_KIND[e.source] || "Planner";
    return {
      kind: kind, title: e.title, st: st, href: href, date: d, timed: timed,
      time: timed ? e.startTime : "", tm: timed ? fmtTime(e.startTime) : "", order: KIND_ORDER[kind] || 4,
      ref: e.source === "vehicle_booking" ? "booking:" + String(e.id || "").split(":").pop() : "",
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
        open.push({ date: l.expectedDate, title: orderItem(l) + ": " + (l.jobName || ""), href: "/deliveries.html", act: orderAct(l), ref: "order:" + l.id });
      });
    });
    var st = dl.stock || {};
    (st.items || []).forEach(function (s) {
      if (s.expectedDate) open.push({ date: s.expectedDate, title: window.OrderUI.stockName(s), href: safeLink(s.link) || "/deliveries.html", act: stockAct(s), ref: "stock:" + s.type + ":" + s.id });
    });
    (dl.recent || []).forEach(function (l) {
      received.push({ date: l.receivedDate, title: orderItem(l) + ": " + (l.jobName || ""), href: "/deliveries.html" });
    });
    (st.recent || []).forEach(function (s) {
      received.push({ date: s.receivedDate, title: window.OrderUI.stockName(s), href: safeLink(s.link) || "/deliveries.html" });
    });
    return { open: open, received: received };
  }

  function taskHref(t) { return "/tasks.html?task=" + encodeURIComponent(t.id); }

  // ---------------------------------------------------------------- the days ---
  // ver: ctx.ver when the caller started; answers older than a press since then are not shown.
  function loadDays(cc, R, ver) {
    var D = daysFor(R.date);
    var planner = cc.can("planner.view");
    var board = cc.can("board.view");
    var deliveries = cc.can("orders.receive");
    var tasks = cc.can("tasks.use");
    if (!planner && !board && !deliveries && !tasks) return Promise.resolve();
    return Promise.all([
      get("/api/planner/events?from=" + D.yFrom + "&to=" + D.thenTo, planner),
      // The week before yesterday's to two weeks after it, so a job's run is seen whole.
      get("/api/schedule?week=" + addDays(D.yFrom, -7), board),
      get("/api/schedule?week=" + addDays(D.yFrom, 7), board),
      get("/api/orders/deliveries", deliveries),
      get("/api/tasks?view=mine&limit=200", tasks),
      get("/api/tasks?view=done&limit=100", tasks),
      get("/api/dashboard/week", board),
      get("/api/dashboard/done", true),
    ]).then(function (res) {
      if (ver !== ctx.ver) return;
      ctx.R = R;
      ctx.D = D;
      ctx.src = {
        planner: res[0], weeks: [res[1], res[2]].reduce(function (a, s) { return a.concat((s && s.weeks) || []); }, []),
        deliveries: res[3], mine: res[4], done: res[5], week: res[6],
      };
      ctx.done = {};
      ((res[7] && res[7].rows) || []).forEach(function (r) { ctx.done[r.key] = r.item; });
      renderDays();
      showGrid("has-days");
      ["day-yest", "day-today", "day-tom"].forEach(function (id) { $(id).hidden = false; });
    });
  }

  // Job % complete on the board rows: one request for every job shown (GET /api/job-records/progress),
  // then the number in each row's slot (no pips: the crew needs the room). A slot with nothing to show is removed.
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
          var n = j && j.percentComplete != null ? window.JobProgress.pips(j, { compact: true }) : null;
          if (n) s.replaceChildren(n);
          else s.remove();
        });
        sizeHalves();
      })
      .catch(function () { slots.forEach(function (s) { s.remove(); }); });
  }

  function renderDays() {
    var cc = ctx.cc;
    var R = ctx.R;
    var D = ctx.D;
    var src = ctx.src;
    var Y = { undone: [], done: [] };
    var T = { overdue: [], timed: [], day: [], undated: [] };
    ctx.shown = {};
    var M = { timed: [], day: [], then: [] };

    // One of today's lines. A line pressed today shows from its saved row instead (just below).
    function today(sec, it) {
      if (it.act) {
        if (ctx.done[it.act.key]) return;
        if (it.ref) ctx.shown[it.ref] = true;
        it.act.item = { kind: it.kind, title: it.title, tm: it.timed ? "" : it.tm, href: it.href, date: it.date, time: it.timed ? it.time : "", section: sec, order: it.order };
      } else if (it.ref || it.doneKey) ctx.shown[it.ref || it.doneKey] = true;
      ({ over: T.overdue, timed: T.timed, day: T.day, undated: T.undated })[sec].push(it);
      if (sec === "over" && inRange(it.date, D.yFrom, D.yTo)) Y.undone.push(Object.assign({}, it, { tm: "" }));
    }
    doneRows().forEach(function (d) {
      var x = d.item;
      if (x.section === "rail") return;
      today(x.section, {
        kind: x.kind || "", title: x.title, tm: x.time ? fmtTime(x.time) : x.tm, href: safeLink(x.href), date: x.date || "",
        time: x.time || "", timed: !!x.time, order: x.order, said: x.said || "Done", doneKey: d.key,
      });
    });

    // Board rows: each day's own are its board half; only what starts later goes in Then.
    var rows = boardRows(cc, src.weeks, R.workerId);
    var installingOn = {}; // "jobId|date" -> true, to drop a promised install already on the board
    rows.forEach(function (row) {
      if (row.panel === "installing") {
        row.days.forEach(function (d) {
          installingOn[row.jobId + "|" + d] = true;
          if (weekday(d) === 6) installingOn[row.jobId + "|" + addDays(d, 1)] = true;
        });
      }
      var first = rowDay(row, D.thenFrom, D.thenTo);
      if (first && !rowDay(row, D.todayFrom, D.todayTo) && !rowDay(row, D.tom, D.tom)) {
        M.then.push(thenItem({ title: row.title, href: row.href, date: first, order: KIND_ORDER[row.kind] }, row.kind));
      }
    });

    // Deliveries.
    var dl = deliveryItems(src.deliveries);
    dl.open.forEach(function (x) {
      var it = { kind: "Delivery", title: x.title, href: x.href, date: x.date, order: 1, ref: x.ref };
      var on = { act: x.act, open: x.act ? "" : "Open" };
      if (x.date < D.todayFrom) today("over", Object.assign({}, it, on, { st: "over", tm: dMon(x.date) }));
      else if (inRange(x.date, D.todayFrom, D.todayTo)) today("day", Object.assign({}, it, on, { st: "due" }));
      else if (x.date === D.tom) M.day.push(it);
      else if (inRange(x.date, D.thenFrom, D.thenTo)) M.then.push(thenItem(Object.assign({}, it, { st: "later" }), "Delivery"));
    });
    dl.received.forEach(function (x) {
      if (inRange(x.date, D.yFrom, D.yTo)) Y.done.push({ kind: "Delivery", title: x.title, href: x.href, date: x.date, st: "done", order: 1 });
    });

    // Tasks (recurring ones are routines; they stay out of the days).
    ((src.mine && src.mine.rows) || []).forEach(function (t) {
      if (t.recurring) return;
      var it = { kind: "Task", title: t.title, href: taskHref(t), date: t.dueDate, order: 2 };
      var act = { act: taskAct(t) };
      if (!t.dueDate) today("undated", Object.assign({}, it, act));
      else if (t.dueDate < D.todayFrom) today("over", Object.assign({}, it, act, { st: "over", tm: dMon(t.dueDate) }));
      else if (inRange(t.dueDate, D.todayFrom, D.todayTo)) today("day", Object.assign({}, it, act, { st: "due" }));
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
        if (!e.overdue) Y.done.push(yi); // an open one comes with Today's Overdue, below
      }
      // Overdue: open items dated before today (and Accounts' "N invoices overdue" on today).
      if (e.overdue && (e.start < D.todayFrom || e.source === "invoices_overdue")) {
        var o = plannerItem(e, e.start, "over");
        if (!o.timed || e.source === "invoices_overdue") o.tm = e.source === "invoices_overdue" ? "" : dMon(e.start);
        else o.tm = dMon(e.start);
        o.timed = false;
        o.act = plannerAct(e);
        if (!o.act) o.open = "Open";
        today("over", o);
        return;
      }
      if (on(D.todayFrom, D.todayTo) && !dropPromise(D.todayFrom)) {
        var td = e.start < D.todayFrom ? D.todayFrom : e.start;
        var it = plannerItem(e, td, e.source === "invoice_due" ? "due" : "");
        if (it.timed && D.todayTo !== D.todayFrom) it.tm = wdDay(td).split(" ")[0] + " " + it.tm;
        if (e.done) it.st = "done";
        it.act = plannerAct(e);
        if (!it.act && OPENS[e.source]) it.open = "Open";
        today(it.timed ? "timed" : "day", it);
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
    var yn = 0;
    yn += section(yb, "Left undone", "st-over", Y.undone.sort(byDate));
    yn += section(yb, "Done", "", Y.done.sort(byDate));
    var board = src.weeks.length > 0;
    // Nothing in the list and nothing on the board: the column narrows and says so.
    var slim = !yn && !(board && rows.some(function (r) { return rowDay(r, D.yFrom, D.yTo); }));
    grid.classList.toggle("yest-slim", slim);
    if (!yn) {
      yb.appendChild(el("p", "dash-nothing", "Nothing left undone."));
      if (slim && board) yb.appendChild(el("p", "dash-nothing", ownBoard() ? "You weren't on the board." : "Nothing was on the board."));
    }
    var yword = D.yTo === addDays(R.date, -1) && D.yFrom === D.yTo ? "Yesterday" : "Last working day";
    var short = slim || yword !== "Yesterday"; // "Fri 18" fits the column; the words are kept for screen readers
    $("day-yest-h").textContent = (short ? "" : yword + " · ") + wdDay(D.yFrom);
    if (short) $("day-yest-h").insertBefore(el("span", "dash-sr", yword + ", "), $("day-yest-h").firstChild);

    // ---- Today
    var tb = $("day-today-body");
    tb.replaceChildren();
    $("day-today-h").textContent = "Today · " + wdDay(D.todayFrom) + (D.todayTo !== D.todayFrom ? "–" + parse(D.todayTo).getUTCDate() : "");
    var tn = 0;
    function left(list) { return list.filter(function (it) { return !it.doneKey && it.st !== "done"; }).length; }
    var late = left(T.overdue);
    T.overdue.sort(function (a, b) { return (a.order - b.order) || byDate(a, b); });
    tn += section(tb, "Overdue" + (late ? " · " + late : ""), late ? "st-over" : "", T.overdue);
    tn += section(tb, "At a time", "", T.timed.sort(byTime));
    tn += section(tb, "Today", "", T.day.sort(function (a, b) { return (a.order - b.order) || byDate(a, b); }));
    if (T.undated.length) {
      var undated = T.undated.filter(function (it) { return !it.doneKey; });
      var shown = undated.slice(0, UNDATED_SHOWN);
      tn += section(tb, "No date", "", T.undated.filter(function (it) { return it.doneKey || shown.indexOf(it) >= 0; }));
      if (undated.length > shown.length) {
        tb.appendChild(itemNode({ kind: "Task", title: (undated.length - shown.length) + " more without a date", href: "/tasks.html", st: "later" }));
      }
    }
    if (!tn) tb.appendChild(el("p", "dash-nothing", "Nothing on"));
    // To do: what has a button. A person on leave or a promised install is only news.
    function toDo(list) { return left(list.filter(function (it) { return it.act || it.open; })); }
    var todo = late + toDo(T.timed) + toDo(T.day) + toDo(T.undated);
    $("day-today-n").textContent = todo ? todo + " to do" : "";

    // ---- Tomorrow
    var mb = $("day-tom-body");
    mb.replaceChildren();
    $("day-tom-h").textContent = (D.tom === addDays(D.todayTo, 1) && D.todayTo === R.date ? "Tomorrow" : "Next working day") + " · " + wdDay(D.tom);
    var mn = 0;
    mn += section(mb, "", "", M.timed.sort(byTime));
    mn += section(mb, M.timed.length ? "All day" : "", "", M.day.sort(function (a, b) { return (a.order - b.order) || byDate(a, b); }));
    mn += section(mb, "Then", "", M.then.sort(byDate));
    if (!mn) mb.appendChild(el("p", "dash-nothing", "Nothing on"));
    var mday = M.timed.length + M.day.length;
    $("day-tom-n").textContent = [mday ? String(mday) : "", M.then.length ? "then " + M.then.length : ""].filter(Boolean).join(", ");
    // ---- The board half of each day
    if (board) {
      var span = { from: src.weeks[0].start, to: addDays(src.weeks[src.weeks.length - 1].start, 6) };
      var wk = src.week;
      boardHalf($("day-yest-board"), rows, D.yFrom, D.yTo, span, "on " + LONG_WD[weekday(D.yFrom)]);
      if (slim) $("day-yest-board").hidden = true; // said in the column itself
      boardHalf($("day-today-board"), rows, D.todayFrom, D.todayTo, span, D.todayTo === D.todayFrom ? "today" : "this weekend", true,
        wk ? "This week: " + wk.manufacturing + " mfg, " + wk.installing + " install, " + wk.backlog + " waiting" : "");
      boardHalf($("day-tom-board"), rows, D.tom, D.tom, span, "on " + LONG_WD[weekday(D.tom)]);
      fillProgress();
      sizeHalves();
    }
    ctx.daysIn = true;
    drawWaiting();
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

  // ------------------------------------------------------------ right column ---
  function showSide(id) {
    $(id).hidden = false;
    $("dash-side").hidden = false;
    showGrid("has-side");
  }
  function rowLink(href, text, cls, word) {
    var a = el("a", "dash-row" + (cls ? " " + cls : ""));
    a.href = href;
    a.appendChild(el("span", "dash-m", text));
    a.appendChild(openMark(word || "Open"));
    var li = el("li");
    li.appendChild(a);
    return li;
  }

  // Waiting on you: /api/my-work without the lines that are routines now, plus the stock order lines
  // (stock.order) and the alarm leavers (alarms.manage), each one line. A line goes only when every item it
  // counts (its refs, lib/mywork.js) is already a row under Today on this person's own dashboard, so it is
  // drawn once the days are in, and again whenever they change.
  function renderWaiting(cc) {
    var seq = ++ctx.waitSeq;
    var jobs = [
      api("/api/my-work").catch(function () { return null; }),
      get("/api/stock/summary", cc.can("stock.order")),
      get("/api/alarms/summary", cc.can("alarms.manage")),
    ];
    Promise.all(jobs).then(function (res) {
      if (seq !== ctx.waitSeq) return; // a newer one is on its way
      ctx.wait = res;
      drawWaiting();
    });
  }
  function onTheDay(it) {
    return Array.isArray(it.refs) && it.refs.length >= it.count && it.refs.every(function (k) { return ctx.shown[k]; });
  }
  function drawWaiting() {
    var res = ctx.wait;
    if (!res || !ctx.daysIn) return;
    var list = $("waiting-list");
    list.replaceChildren();
    var n = 0;
    ((res[0] && res[0].items) || []).forEach(function (it) {
      if (ctx.rail[ROUTINE_LINES[it.key]] || onTheDay(it)) return;
      list.appendChild(rowLink(safeLink(it.href) || "/", it.text, "", WAITING_OPEN[it.key]));
      n++;
    });
    var s = res[1];
    if (s) {
      (s.stockToOrder || []).forEach(function (m) {
        var k = Number(m.toOrder) || 0;
        if (!k) return;
        list.appendChild(rowLink("/orders.html?stock=" + encodeURIComponent(m.month), "Stock order " + m.label + ": " + k + " to order", "", "Order"));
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
    $("waiting").hidden = !n;
    if (!n) return;
    $("waiting-n").textContent = String(n);
    showSide("waiting");
  }

  // New: one line for each channel with unread messages, then the alerts.
  // Alerts: how many are new, as the bell says it (its label is kept up to date by the shell), so the two
  // never disagree. See all opens the bell's own list, which is where alerts are read.
  function renderAlerts(cc) {
    var bell = $("cc-bell-btn");
    if (cc.dev || !bell) return;
    $("alerts-all").addEventListener("click", function () { cc.openAlerts(); });
    function draw() {
      var m = /(\d+) unread/.exec(bell.getAttribute("aria-label") || "");
      var n = m ? Number(m[1]) : 0;
      $("alerts-n").textContent = n ? n + " new" : "None new";
      $("alerts-n").classList.toggle("dash-unread", n > 0);
      $("alerts-section").hidden = false;
      showSide("new");
    }
    new MutationObserver(draw).observe(bell, { attributes: true, attributeFilter: ["aria-label"] });
    cc.refreshCounts().then(draw);
  }

  function renderMessages(cc) {
    if (!cc.can("messages.use")) return;
    api("/api/messages/channels")
      .then(function (data) {
        var list = $("messages-list");
        ((data && data.rows) || []).forEach(function (ch) {
          var n = Number(ch.unread) || 0;
          if (!n) return;
          var a = el("a", "dash-row");
          a.href = "/messages.html?channel=" + encodeURIComponent(ch.slug);
          a.appendChild(el("span", "dash-m", "Messages: " + ch.name));
          a.appendChild(el("span", "dash-s dash-unread", n + " new"));
          var li = el("li");
          li.appendChild(a);
          list.appendChild(li);
        });
        if (list.children.length) showSide("new");
      })
      .catch(function () { /* optional; leave it hidden */ });
  }

  function init(cc) {
    grid = $("dash-grid");
    ctx.cc = cc;
    renderGreeting(cc);
    renderDayNoteButton(cc);
    if (renderHint(cc)) return;
    api("/api/dashboard/routines")
      .then(function (R) {
        if (!R) return;
        var ver = ctx.ver;
        renderRoutines(R);
        return loadDays(cc, R, ver).then(function () {
          if (ver !== ctx.ver) return reload(); // a routine was pressed while the days were loading
          // A routine ticked earlier today gets its Undo once the saved rows are in.
          if (doneRows().some(function (d) { return d.item.section === "rail"; })) renderRoutines(R);
        });
      })
      .catch(function () { /* the rest of the page still loads */ })
      .then(function () {
        // No days for this login (or they failed): nothing is a row there, so every line shows.
        if (ctx.daysIn) return;
        ctx.daysIn = true;
        drawWaiting();
      });
    renderWaiting(cc);
    renderAlerts(cc);
    renderMessages(cc);
    window.addEventListener("resize", function () { if (ctx.daysIn && ctx.src) sizeHalves(); });
    // Left open overnight: "Today" would still be yesterday, so load afresh when the page is next looked at.
    var opened = sydneyDate(new Date().toISOString());
    document.addEventListener("visibilitychange", function () {
      if (document.hidden || document.querySelector("dialog[open]")) return;
      if (sydneyDate(new Date().toISOString()) !== opened) location.reload();
    });
  }

  if (window.cc && window.cc.loaded) init(window.cc);
  else document.addEventListener("cc:ready", function () { init(window.cc); });
})();
