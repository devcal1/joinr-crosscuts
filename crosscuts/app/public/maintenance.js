// Workshop > Maintenance (0.2.6, docs/plans/m27-contracts.md section 4). Lists the maintenance items
// from /api/maintenance: Due now first (overdue in red), then Coming up by date, then Paused folded.
// Clicking an item opens its dialog, which holds Edit, Pause or Resume, and Delete (Delete asks
// first). Each open occurrence has Confirm actioned (with an optional note). ?item=ID opens that
// item. Every piece of user text is set with textContent.
(function () {
  "use strict";

  var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  function $(id) { return document.getElementById(id); }
  function el(tag, props) {
    var node = document.createElement(tag);
    var p = props || {};
    Object.keys(p).forEach(function (k) {
      var v = p[k];
      if (k === "class") node.className = v;
      else if (k === "text") node.textContent = v;
      else if (v === true) node.setAttribute(k, "");
      else if (v !== false && v != null) node.setAttribute(k, v);
    });
    for (var i = 2; i < arguments.length; i++) if (arguments[i] != null) node.append(arguments[i]);
    return node;
  }
  function fmt(d) {
    if (!d) return "";
    var p = d.slice(0, 10).split("-");
    return Number(p[2]) + " " + MONTHS[Number(p[1]) - 1] + " " + p[0];
  }
  // "Tue 22 Dec", with the year when it isn't this year's.
  function fmtDay(d) {
    var p = d.slice(0, 10).split("-").map(Number);
    var wd = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay()];
    return wd + " " + p[2] + " " + MONTHS[p[1] - 1] + (String(p[0]) === state.today.slice(0, 4) ? "" : " " + p[0]);
  }
  function stamp(iso) {
    try {
      return new Date(iso).toLocaleDateString("en-AU", { timeZone: "Australia/Sydney", day: "numeric", month: "short", year: "numeric" });
    } catch (e) {
      return fmt(iso);
    }
  }

  async function api(method, url, body) {
    var opts = { method: method, headers: { Accept: "application/json" } };
    if (body !== undefined) {
      opts.headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(body);
    }
    var res = await fetch(url, opts);
    if (res.status === 204) return null;
    var data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    if (!res.ok) throw new Error((data && data.error) || "Something went wrong (" + res.status + ")");
    return data;
  }

  var statusEl = $("mtStatus");
  var rowsEl = $("mtRows");
  var dlg = $("mtDlg");
  var doneDlg = $("mtDoneDlg");
  var state = null;
  var editing = null;
  var confirming = null; // {item, occ}

  function setStatus(t) { statusEl.textContent = t || ""; }

  function doneText(it) {
    return it.lastDone ? "Last done " + stamp(it.lastDone.at) + " by " + it.lastDone.by.name : "";
  }

  // What every row says under its title: what to do, then when it was last done.
  function subLines(it) {
    var out = [];
    if (it.notes) out.push(el("span", { class: "mt-note", text: it.notes }));
    if (it.lastDone) out.push(el("span", { class: "mt-sub", text: doneText(it) }));
    return out;
  }

  // The next date is already confirmed (today's, or one confirmed early): the server gives the date
  // after it once that day has passed.
  function nextIsDone(it) {
    return !!(it.nextDue && it.lastDone && it.lastDone.dueDate >= it.nextDue);
  }

  function confirmButton(it, o) {
    var b = el("button", { type: "button", class: "hs-btn hs-btn-primary", text: "Confirm actioned", "aria-label": "Confirm " + it.title + " actioned, due " + fmt(o.dueDate) });
    b.addEventListener("click", function () { openDone(it, o); });
    return b;
  }

  // One occurrence due today or earlier.
  function dueCard(it, o) {
    var title = el("button", { type: "button", class: "mt-item mt-open", text: it.title });
    title.addEventListener("click", function () { openDialog(it); });
    var when = o.overdue
      ? "Overdue: due " + fmtDay(o.dueDate) + " (" + o.daysOverdue + (o.daysOverdue === 1 ? " day)" : " days)")
      : "Due today, " + fmtDay(o.dueDate);
    var rest = it.repeatText + (it.active ? (it.nextDue && it.nextDue !== o.dueDate ? ", next " + fmtDay(it.nextDue) : "") : ", paused");
    var main = el("div", { class: "mt-due-main" }, title, el("span", { class: "mt-line" }, el("span", { class: "mt-when", text: when }), " \u00b7 " + rest));
    main.append.apply(main, subLines(it));
    return el("div", { class: "mt-due" + (o.overdue ? " mt-over" : "") }, main, confirmButton(it, o));
  }

  // One line of Coming up or Paused. `o` is an occurrence already open ahead of its date (the
  // item's "show it this many days before"): it can be confirmed early.
  function row(it, date, o) {
    var main = el("span", { class: "mt-row-main" }, el("span", { class: "mt-item", text: it.title }));
    main.append.apply(main, subLines(it));
    var b = el("button", { type: "button", class: "mt-rowbtn" }, el("span", { class: "mt-date", text: date }), main, el("span", { class: "mt-rep", text: it.repeatText }));
    b.addEventListener("click", function () { openDialog(it); });
    return el("li", null, b, o ? confirmButton(it, o) : null);
  }

  function render() {
    var items = state.items;
    $("mtWrap").hidden = items.length === 0;
    $("mtEmpty").hidden = items.length > 0;
    var due = [];
    var next = [];
    var done = [];
    var off = [];
    items.forEach(function (it) {
      var shown = false;
      it.open.forEach(function (o) {
        shown = true;
        if (o.dueDate <= state.today) due.push({ date: o.dueDate, it: it, o: o });
        else next.push({ date: o.dueDate, it: it, o: o });
      });
      // An item with nothing open shows once: by its next date, or folded when paused or ended.
      if (!it.active) off.push(row(it, "Paused"));
      else if (shown) return;
      else if (nextIsDone(it)) done.push(row(it, "Done for " + fmtDay(it.nextDue)));
      else if (it.nextDue) next.push({ date: it.nextDue, it: it, o: null });
      else off.push(row(it, "Ended"));
    });
    function byDate(a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : a.it.title.localeCompare(b.it.title); }
    due.sort(byDate);
    next.sort(byDate);

    $("mtDueN").textContent = due.length ? String(due.length) : "";
    $("mtDueN").className = due.some(function (d) { return d.o.overdue; }) ? "mt-overdue" : "";
    $("mtDueNone").hidden = due.length > 0;
    $("mtDue").replaceChildren.apply($("mtDue"), due.map(function (d) { return dueCard(d.it, d.o); }));
    $("mtNextSec").hidden = next.length + done.length === 0;
    rowsEl.replaceChildren.apply(rowsEl, next.map(function (d) { return row(d.it, fmtDay(d.date), d.o); }).concat(done));
    var ended = off.length - items.filter(function (it) { return !it.active; }).length;
    $("mtPausedFold").hidden = off.length === 0;
    $("mtPausedH").textContent = (ended === 0 ? "Paused" : ended === off.length ? "Ended" : "Paused or ended") + " (" + off.length + ")";
    $("mtPaused").replaceChildren.apply($("mtPaused"), off);
  }

  // /maintenance.html?item=ID opens that item (once, on the first load).
  function openFromAddress() {
    var id = new URLSearchParams(location.search).get("item");
    if (!id) return;
    var it = state.items.filter(function (x) { return String(x.id) === id; })[0];
    if (!it) {
      setStatus("That maintenance item is no longer on the list.");
      return;
    }
    if (!it.active || (!it.nextDue && !it.open.length)) $("mtPausedFold").open = true;
    openDialog(it);
  }

  async function load(msg) {
    var first = !state;
    try {
      state = await api("GET", "/api/maintenance");
      render();
      setStatus(msg || "");
      if (first) openFromAddress();
    } catch (e) {
      setStatus(e.message);
    }
  }

  async function act(fn, msg) {
    try {
      await fn();
      await load(msg);
    } catch (e) {
      await load(e.message);
    }
    $("mtTitle").focus();
  }

  // ---------- Add / Edit ----------

  function showCustom() {
    var custom = $("mRepeat").value === "custom";
    Array.prototype.forEach.call(document.querySelectorAll(".mt-custom"), function (n) { n.hidden = !custom; });
  }
  $("mRepeat").addEventListener("change", showCustom);

  function openDialog(it) {
    editing = it || null;
    $("mtDlgTitle").textContent = it ? "Edit maintenance item" : "Add maintenance item";
    $("mTitle").value = it ? it.title : "";
    $("mNotes").value = it ? it.notes : "";
    $("mRepeat").value = it ? it.repeat : "monthly";
    $("mEvery").value = it && it.repeatEvery ? it.repeatEvery : 3;
    $("mUnit").value = it && it.repeatUnit ? it.repeatUnit : "month";
    $("mStart").value = it ? it.startDate : state.today;
    $("mEnd").value = it && it.endDate ? it.endDate : "";
    $("mLead").value = it ? it.leadDays : 0;
    $("mError").textContent = "";
    var facts = [];
    if (it) {
      facts.push(nextIsDone(it) ? "Done for " + fmtDay(it.nextDue) + "; the next date shows after that day." : it.nextDue ? "Next due " + fmtDay(it.nextDue) + "." : it.active ? "Ended: no more dates." : "Paused.");
      facts.push(it.lastDone ? doneText(it) + " (due " + fmt(it.lastDone.dueDate) + ")" + (it.lastDone.note ? ": " + it.lastDone.note : ".") : "Not done yet.");
    }
    $("mFacts").textContent = facts.join(" ");
    $("mFacts").hidden = !it;
    $("mMore").hidden = !it;
    $("mToggle").textContent = it && !it.active ? "Resume" : "Pause";
    showCustom();
    asOpened = formText();
    dlg.showModal();
    // A new item starts at its name; an existing one opens without the phone's keyboard.
    if (it) $("mtDlgTitle").focus();
    else $("mTitle").focus();
  }

  // Pause, Resume and Delete close the dialog, so anything typed and not saved is asked about first.
  var asOpened = "";
  function formText() {
    return ["mTitle", "mNotes", "mRepeat", "mEvery", "mUnit", "mStart", "mEnd", "mLead"].map(function (id) { return $(id).value; }).join("\n");
  }
  function unsaved() {
    if (formText() === asOpened) return false;
    $("mError").textContent = "Save or cancel your changes first.";
    return true;
  }

  $("mToggle").addEventListener("click", function () {
    var it = editing;
    if (!it || unsaved()) return;
    dlg.close();
    act(function () { return api("POST", "/api/maintenance/" + it.id + (it.active ? "/pause" : "/resume"), { updatedAt: it.updatedAt }); }, it.active ? "Paused: " + it.title + "." : "Resumed: " + it.title + " starts again from today.");
  });
  $("mDelete").addEventListener("click", function () {
    var it = editing;
    if (!it) return;
    if (!confirm("Delete “" + it.title + "”? It will not come up again, and its open Workshop tasks are cancelled. What has been recorded stays.")) return;
    dlg.close();
    act(function () { return api("DELETE", "/api/maintenance/" + it.id); }, "Deleted: " + it.title + ".");
  });

  $("mtAdd").addEventListener("click", function () { if (state) openDialog(null); });
  $("mCancel").addEventListener("click", function () { dlg.close(); });

  $("mtForm").addEventListener("submit", async function (e) {
    e.preventDefault();
    var body = {
      title: $("mTitle").value,
      notes: $("mNotes").value,
      repeat: $("mRepeat").value,
      startDate: $("mStart").value,
      endDate: $("mEnd").value || null,
      leadDays: Number($("mLead").value || 0),
      repeatEvery: null,
      repeatUnit: null,
    };
    if (body.repeat === "custom") {
      body.repeatEvery = Number($("mEvery").value);
      body.repeatUnit = $("mUnit").value;
    }
    if (editing) body.updatedAt = editing.updatedAt;
    var save = $("mSave");
    save.disabled = true;
    try {
      if (editing) await api("PATCH", "/api/maintenance/" + editing.id, body);
      else await api("POST", "/api/maintenance", body);
      dlg.close();
      await load(editing ? "Saved." : "Added.");
      $("mtTitle").focus();
    } catch (err) {
      $("mError").textContent = err.message;
    } finally {
      save.disabled = false;
    }
  });

  // ---------- Confirm actioned ----------

  function openDone(it, o) {
    confirming = { item: it, occ: o };
    $("mtDoneWhat").textContent = it.title + ", due " + fmt(o.dueDate) + ".";
    $("mtDoneNote").value = "";
    $("mtDoneError").textContent = "";
    doneDlg.showModal();
    $("mtDoneNote").focus();
  }

  $("mtDoneCancel").addEventListener("click", function () { doneDlg.close(); });

  $("mtDoneForm").addEventListener("submit", async function (e) {
    e.preventDefault();
    if (!confirming) return;
    var save = $("mtDoneSave");
    save.disabled = true;
    try {
      await api("POST", "/api/maintenance/occurrences/" + confirming.occ.taskId + "/done", { note: $("mtDoneNote").value });
      doneDlg.close();
      await load("Confirmed actioned: " + confirming.item.title + ".");
      $("mtTitle").focus();
    } catch (err) {
      $("mtDoneError").textContent = err.message;
    } finally {
      save.disabled = false;
    }
  });

  load();
})();
