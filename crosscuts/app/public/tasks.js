// Tasks page: the shared task queue. Talks to /api/tasks (see routes/tasks.js and
// docs/plans/m4-contracts.md sections 4 and 6). The task dialog is taskui.js.
// 0.2.61 (docs/plans/simplify-plan.md): each view says how many tasks it holds, overdue ones come first, and
// the repeats of one recurring task in a section share one row (Done ticks the oldest).
(function () {
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const VIEWS = ["mine", "raised", "open", "done"];
  const EMPTY = {
    mine: "Nothing assigned to you.",
    raised: "You haven't raised any open tasks.",
    open: "No open tasks.",
    done: "No finished tasks yet.",
  };
  const STATUS = {
    open: ["Open", "hs-badge-teal"],
    done: ["Done", "hs-badge-go"],
    cancelled: ["Cancelled", "hs-badge-na"],
  };

  function el(tag, props, ...kids) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === "class") node.className = v;
      else if (k === "text") node.textContent = v;
      else if (v === true) node.setAttribute(k, "");
      else if (v !== false && v != null) node.setAttribute(k, v);
    }
    for (const kid of kids) if (kid != null) node.append(kid);
    return node;
  }

  function fmtDate(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || "");
    if (!m) return "";
    const day = `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]}`;
    return m[1] === today().slice(0, 4) ? day : `${day} ${m[1]}`;
  }
  // Today in Sydney, "2026-12-21". The server decides what is overdue; this only splits the rest.
  function today() {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  }

  const params = new URLSearchParams(location.search);
  let view = VIEWS.includes(params.get("view")) ? params.get("view") : "mine";

  const viewsEl = document.getElementById("views");
  const countEl = document.getElementById("count");
  const messageEl = document.getElementById("message");
  const rowsEl = document.getElementById("rows");
  const emptyEl = document.getElementById("empty");
  const newBtn = document.getElementById("newTask");

  let rows = [];
  let counts = null; // {mine, raised, open}
  const opened = new Set(); // the stacked rows opened, by stack key
  let seq = 0; // the newest list request wins
  let dialogOpen = false;

  function setMessage(msg, kind) {
    messageEl.textContent = msg || "";
    messageEl.className = "tk-pagemsg " + (kind || "");
  }

  // The message line for Done / Undo: text, or a node holding the Undo button; null clears it.
  function sayDone(what, kind) {
    if (what == null) return setMessage("", "");
    messageEl.className = "tk-pagemsg " + (kind || "");
    messageEl.replaceChildren(what);
  }

  function renderViews() {
    window.ccTaskViews.draw(viewsEl, view, counts, (key) => {
      view = key;
      opened.clear();
      history.replaceState(null, "", key === "mine" ? location.pathname : `${location.pathname}?view=${key}`);
      renderViews();
      load();
    });
  }

  const isMe = (p) => !!(p && p.id != null && window.cc && window.cc.me && Number(p.id) === Number(window.cc.me.id));
  const plural = (n, one) => n + " " + one + (n === 1 ? "" : "s");

  // The small line under a task: only what the view does not already say. A name shows when it isn't you.
  function subLine(t, repeats) {
    const bits = [];
    if (t.recurring) bits.push("Recurring");
    if (repeats) bits.push(repeats);
    if (t.team) bits.push("with the " + t.assignee.name);
    const same = !t.team && !t.recurring && Number(t.assignee.id) === Number(t.createdBy.id);
    if (!t.team && !isMe(t.assignee)) bits.push((same ? "for and from " : "for ") + t.assignee.name);
    if (!t.recurring && !same && !isMe(t.createdBy)) bits.push("from " + t.createdBy.name);
    if (t.job) bits.push(el("a", { href: `/job.html?id=${t.job.id}`, text: t.job.name }));
    if (t.commentCount) bits.push(plural(t.commentCount, "comment"));
    if (t.files.length) bits.push(plural(t.files.length, "file"));
    if (!bits.length) return null;
    const line = el("span", { class: "tk-sub" });
    bits.forEach((b, i) => line.append(i ? " \u00b7 " : "", b));
    return line;
  }

  function titleLink(t, text) {
    const href = `/tasks.html?task=${t.id}`;
    const link = el("a", { class: "tk-title-link", href, "data-cc-badge-link": href, text });
    link.addEventListener("click", (e) => {
      if (e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
      e.preventDefault();
      openTask(t.id);
    });
    return link;
  }

  function dueText(t) {
    const cls = "tk-due" + (t.overdue ? " tk-overdue" : t.dueDate ? "" : " tk-nodate");
    return el("span", { class: cls, text: t.dueDate ? "Due " + fmtDate(t.dueDate) : "No date" });
  }

  function doneCell(t, name) {
    const cell = el("span", { class: "tk-donecell" });
    if (view === "done") {
      const [label, badge] = STATUS[t.status] || [t.status, "hs-badge-na"];
      cell.append(el("span", { class: "hs-badge " + badge, text: label }));
    } else {
      // 0.2.24: Done on the row.
      const btn = window.ccTasks && window.ccTasks.doneButton(t, { onChange: load, say: sayDone, name });
      if (btn) {
        btn.classList.add("hs-btn-primary");
        cell.append(btn);
      }
    }
    return cell;
  }

  // The whole row does what its title does; links and buttons inside it do their own thing.
  function onRow(node, fn) {
    node.addEventListener("click", (e) => {
      if (e.target.closest("a") || e.target.closest("button")) return;
      fn();
    });
    return node;
  }

  function taskRow(t) {
    const li = el("li", { class: "tk-row" + (t.status === "cancelled" ? " tk-cancelled" : "") },
      el("div", { class: "tk-t" }, titleLink(t, t.title), subLine(t)), dueText(t), doneCell(t));
    return onRow(li, () => openTask(t.id));
  }

  // "7 Dec, 14 Dec and 21 Dec"; past six, the first and the last. Opening the row lists every one.
  function datesText(list) {
    const d = list.map((t) => fmtDate(t.dueDate)).filter(Boolean);
    if (!d.length) return "";
    if (d.length > 6) return `: ${d[0]} to ${d[d.length - 1]}`;
    return ": " + (d.length === 1 ? d[0] : d.slice(0, -1).join(", ") + " and " + d[d.length - 1]);
  }

  // Repeats of one recurring task, oldest first: one row saying how many. Done ticks the oldest; opened, it
  // shows them all, each with its own date, link and Done.
  function stackRow(key, list, word) {
    const first = list[0];
    const named = (t) => (t.dueDate ? `${t.title}, due ${fmtDate(t.dueDate)}` : t.title);
    const open = opened.has(key);
    const id = "tk-all-" + first.id;
    const btn = el("button", { type: "button", class: "tk-title-link tk-stack", "aria-expanded": open ? "true" : "false", "aria-controls": id, text: first.title });
    const show = el("span", { class: "tk-show", "aria-hidden": "true" });
    const line = subLine(first, `${list.length} ${word}${datesText(list)}`);
    line.append(" \u00b7 ", show);
    // A red new disc for a task inside, while the row is shut (the shell draws each one).
    const discs = el("span", { class: "tk-discs" });
    for (const t of list) discs.append(el("span", { "data-cc-badge-link": `/tasks.html?task=${t.id}` }));
    const all = el("ul", { class: "tk-list tk-all", id });
    for (const t of list) {
      all.append(onRow(el("li", { class: "tk-row" }, el("div", { class: "tk-t" }, titleLink(t, t.dueDate ? "Due " + fmtDate(t.dueDate) : t.title)), doneCell(t, named(t))), () => openTask(t.id)));
    }
    const set = (on) => {
      btn.setAttribute("aria-expanded", on ? "true" : "false");
      show.textContent = on ? "Hide" : list.length === 2 ? "Show both" : "Show all " + list.length;
      all.hidden = !on;
      discs.hidden = on;
      if (on) opened.add(key);
      else opened.delete(key);
    };
    set(open);
    const toggle = () => set(btn.getAttribute("aria-expanded") !== "true");
    btn.addEventListener("click", toggle);
    const top = onRow(el("div", { class: "tk-row" }, el("div", { class: "tk-t" }, btn, discs, line), dueText(first), doneCell(first, named(first))), toggle);
    return el("li", { class: "tk-stackli" }, top, all);
  }

  // Rows for one section: a recurring task's repeats (the same task, for the same person or team) share one.
  function rowsFor(list, section, word) {
    const groups = new Map();
    for (const t of list) {
      const key = t.recurringId && view !== "done" ? [section, t.recurringId, t.team || t.assignee.id, t.title].join("|") : "task|" + t.id;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(t);
    }
    return Array.from(groups, ([key, g]) => (g.length > 1 ? stackRow(key, g, word) : taskRow(g[0])));
  }

  function render() {
    emptyEl.hidden = rows.length > 0;
    if (!rows.length) emptyEl.textContent = EMPTY[view];
    const total = counts && view !== "done" ? counts[view] : null;
    const part = total !== null && total > rows.length;
    countEl.textContent = part ? `The first ${rows.length} of ${total}.` : view === "done" && rows.length >= 50 ? "The latest 50." : plural(rows.length, "task");
    countEl.classList.toggle("tk-sr", !part && !(view === "done" && rows.length >= 50)); // the view's button already shows it
    const now = today();
    const sections = view === "done" ? [["done", "", "", rows]] : [
      ["over", "Overdue", "overdue", rows.filter((t) => t.overdue)],
      ["today", "Due today", "due today", rows.filter((t) => !t.overdue && t.dueDate && t.dueDate <= now)],
      ["later", "Coming up", "coming up", rows.filter((t) => t.dueDate && t.dueDate > now)],
      ["nodate", "No date", "without a date", rows.filter((t) => !t.dueDate)],
    ];
    rowsEl.replaceChildren();
    for (const [key, label, word, list] of sections) {
      if (!list.length) continue;
      const box = el("section", { class: "tk-sec is-" + key });
      if (label) box.append(el("h2", { class: "tk-sech" }, label + " ", el("span", { text: String(list.length) })));
      box.append(el("ul", { class: "tk-list" }, ...rowsFor(list, key, word)));
      rowsEl.append(box);
    }
    if (window.cc && window.cc.refreshBadges) window.cc.refreshBadges();
  }

  async function load() {
    const mine = ++seq;
    let data;
    try {
      data = await api("/api/tasks?view=" + view);
    } catch (e) {
      if (mine === seq) {
        countEl.textContent = "";
        setMessage(e.message, "err");
      }
      return;
    }
    if (mine !== seq) return;
    setMessage("", "");
    rows = data.rows;
    counts = data.counts || null;
    renderViews();
    render();
  }

  function openTask(id, scrollToComments) {
    if (!window.ccTasks) return;
    dialogOpen = true;
    // Opening a task clears its red new disc's alert (the disc stays until you leave the page).
    window.cc && window.cc.markLinkRead && window.cc.markLinkRead(`/tasks.html?task=${id}`);
    window.ccTasks.openTask(id, {
      onChange: load,
      scrollToComments: !!scrollToComments,
      onClose: () => {
        dialogOpen = false;
        const p = new URLSearchParams(location.search);
        if (p.has("task")) {
          p.delete("task");
          const qs = p.toString();
          history.replaceState(null, "", location.pathname + (qs ? "?" + qs : ""));
        }
        load();
      },
    });
  }

  newBtn.addEventListener("click", () => {
    if (!window.ccTasks) return;
    dialogOpen = true;
    window.ccTasks.newTask({
      onChange: load,
      onClose: () => {
        dialogOpen = false;
      },
    });
  });

  // Coming back to the tab refreshes the list (unless a dialog is mid-edit).
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && !dialogOpen) load();
  });

  // The names and buttons depend on who is signed in, so wait for the shell.
  function start() {
    renderViews();
    load();
    if (params.get("task") && /^\d+$/.test(params.get("task"))) openTask(params.get("task"), location.hash === "#comments");
  }
  if (window.cc && window.cc.loaded) start();
  else document.addEventListener("cc:ready", start, { once: true });
})();
