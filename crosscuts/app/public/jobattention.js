// What a job is waiting on (0.2.61, docs/plans/simplify-plan.md piece 2): the Needs attention list on the job
// page's Overview, and the counts on its tabs. It asks the server for nothing: each section script says what
// it found in the answers it already has, so a person only ever sees lines for the sections they can open.
//
//   JobAttention.lines(key, [{text, late?, tab?, label?, act?}])   replaces what this key said before
//   JobAttention.count(tab, key, {n, late?, word?, plain?})        "6 to check"; keys on one tab add up
//
// late: overdue, so red and first. tab: the line links to that tab. act: a button that runs instead.
(function () {
  "use strict";

  const ORDER = ["promised", "guard", "manager", "details", "install", "measure", "orders", "list", "board", "stone", "issues", "inspection", "invoices", "tasks"];
  const TAB_LABEL = { quote: "Quote", notes: "Notes", orders: "Orders & materials", invoices: "Invoices", planner: "Planner & tasks", workshop: "Workshop" };
  // A finished, lost or archived job no longer waits on these, unless they are overdue.
  const WORK = new Set(["orders", "list", "check", "stone"]);
  let closed = false;
  const said = new Map();
  const counts = new Map(); // tab -> Map(key -> {n, late, word, plain})

  function el(tag, props, ...kids) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === "class") node.className = v;
      else if (k === "text") node.textContent = v;
      else if (v !== false && v != null) node.setAttribute(k, v);
    }
    for (const kid of kids) if (kid != null) node.append(kid);
    return node;
  }

  function where(l) {
    if (l.act) {
      const b = el("button", { type: "button", class: "ja-go", text: l.label });
      b.addEventListener("click", l.act);
      return b;
    }
    if (!l.tab) return l.label ? el("span", { class: "ja-note", text: l.label }) : null;
    const a = el("a", { class: "ja-go", href: "#tab-" + l.tab, text: l.label || TAB_LABEL[l.tab] });
    a.addEventListener("click", (ev) => {
      if (!window.JobTabs || ev.ctrlKey || ev.metaKey || ev.shiftKey) return;
      ev.preventDefault();
      window.JobTabs.open(l.tab);
      window.scrollTo(0, 0);
    });
    return a;
  }

  function draw() {
    const box = document.getElementById("attention");
    const list = document.getElementById("attentionList");
    if (!box || !list) return;
    const all = [];
    for (const key of ORDER) for (const l of said.get(key) || []) if (l.late || !closed || !WORK.has(key)) all.push(l);
    all.sort((a, b) => (b.late ? 1 : 0) - (a.late ? 1 : 0));
    list.replaceChildren(...all.map((l) => el("li", {}, el("span", { class: l.late ? "ja-late" : "", text: l.text }), where(l))));
    box.hidden = !all.length;
  }

  function drawCount(tab) {
    const btn = document.getElementById("tab-" + tab);
    if (!btn) return;
    let n = 0;
    let late = false;
    let plain = true;
    let word = "";
    for (const [key, c] of counts.get(tab) || []) {
      if (!c.n || (closed && !c.late && WORK.has(key))) continue;
      n += c.n;
      late = late || !!c.late;
      plain = plain && !!c.plain;
      word = c.word || word;
    }
    let s = btn.querySelector(".jo-tabn");
    if (!n) {
      if (s) s.remove();
      return;
    }
    if (!s) {
      // Straight after the tab's name: the shell's red count must stay the button's last child.
      s = el("span", {});
      btn.insertBefore(s, btn.firstChild.nextSibling);
    }
    s.className = "jo-tabn" + (late ? " is-late" : plain ? "" : " is-att");
    s.textContent = " " + n + (word ? " " + word : "");
  }

  window.JobAttention = {
    lines(key, lines) {
      said.set(key, lines || []);
      draw();
    },
    count(tab, key, c) {
      if (!counts.has(tab)) counts.set(tab, new Map());
      counts.get(tab).set(key, c || { n: 0 });
      drawCount(tab);
    },
    setClosed(v) {
      if (closed === !!v) return;
      closed = !!v;
      draw();
      for (const tab of counts.keys()) drawCount(tab);
    },
    // "a", "a and b", "a, b and c"
    list(parts, last) {
      return parts.length < 2 ? parts.join("") : parts.slice(0, -1).join(", ") + " " + (last || "and") + " " + parts[parts.length - 1];
    },
  };
})();
