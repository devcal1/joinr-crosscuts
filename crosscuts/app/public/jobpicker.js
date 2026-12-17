// The job picker (0.2.33, docs/plans/job-merge-plan.md; board exception 9). A suggestion list under a
// text input: jobs, then open Joinr quotes, then "Create new job". It replaces the native datalist on
// the board's Add job boxes, and is the search in the merge and link dialogs.
//
//   JobPicker.attach(input, {
//     kind: "both" | "jobs" | "quotes",   // what to list (default both)
//     won: false,                         // quotes: include won ones (the link dialog)
//     exclude: jobId,                     // leave this job out (the merge dialog)
//     create: true,                       // a last line "Create new job '...'" (the board)
//     onPick(item),                       // item {kind:'job'|'quote'|'new', ...}
//   })
//
// The list is drawn fixed under the input, so nothing on the page moves. Keyboard: up and down,
// Enter takes the highlighted line (with none highlighted Enter is left to the page), Escape closes.
// Needs api() from shared.js. Screen only: the list is hidden in print.
(function () {
  "use strict";

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function attach(input, opts) {
    opts = opts || {};
    const kind = opts.kind || "both";
    const list = el("ul", "jpk-list");
    list.setAttribute("role", "listbox");
    list.hidden = true;
    (opts.host || document.body).appendChild(list);
    input.setAttribute("autocomplete", "off");
    input.setAttribute("role", "combobox");
    input.setAttribute("aria-autocomplete", "list");
    input.setAttribute("aria-expanded", "false");

    let items = [];
    let active = -1;
    let seq = 0;
    let timer = null;

    function place() {
      const r = input.getBoundingClientRect();
      list.style.left = r.left + "px";
      list.style.top = r.bottom + 2 + "px";
      list.style.width = Math.max(r.width, 280) + "px";
      // Near the bottom of the window the list opens upward.
      const room = window.innerHeight - r.bottom - 8;
      if (room < 180 && r.top > room) {
        list.style.top = "auto";
        list.style.bottom = window.innerHeight - r.top + 2 + "px";
        list.style.maxHeight = Math.max(120, r.top - 8) + "px";
      } else {
        list.style.bottom = "auto";
        list.style.maxHeight = Math.max(120, room) + "px";
      }
    }

    function close() {
      clearTimeout(timer);
      seq++; // a search still on its way must not reopen the list
      list.hidden = true;
      input.setAttribute("aria-expanded", "false");
      input.removeAttribute("aria-activedescendant");
      active = -1;
      items = [];
    }

    function mark() {
      [...list.children].forEach((li, i) => li.setAttribute("aria-selected", i === active ? "true" : "false"));
      if (active >= 0) {
        input.setAttribute("aria-activedescendant", list.children[active].id);
        list.children[active].scrollIntoView({ block: "nearest" });
      } else input.removeAttribute("aria-activedescendant");
    }

    function pick(item) {
      close();
      if (opts.onPick) opts.onPick(item);
    }

    function line(item, i) {
      const li = el("li", "jpk-item jpk-" + item.kind);
      li.id = "jpk-" + Math.random().toString(36).slice(2, 8) + "-" + i;
      li.setAttribute("role", "option");
      li.setAttribute("aria-selected", "false");
      if (item.kind === "new") {
        li.append(el("span", "jpk-new", "Create new job"), el("span", "jpk-name", "‘" + item.name + "’"));
      } else if (item.kind === "job") {
        const top = el("span", "jpk-top");
        if (item.jobNumber) top.append(el("span", "jpk-no", item.jobNumber));
        top.append(el("span", "jpk-name", item.name));
        top.append(el("span", "jpk-tag", "Job"));
        li.append(top);
        const sub = [item.clientName, item.siteAddress].filter(Boolean).join(" · ");
        if (sub) li.append(el("span", "jpk-sub", sub));
      } else {
        const top = el("span", "jpk-top");
        top.append(el("span", "jpk-no", item.quoteNumber || "Quote"));
        top.append(el("span", "jpk-name", item.label || item.siteAddress || item.clientName || ""));
        top.append(el("span", "jpk-tag jpk-tag-quote", "Quote"));
        li.append(top);
        const sub = [item.clientName, item.siteAddress].filter(Boolean).join(" · ");
        if (sub) li.append(el("span", "jpk-sub", sub));
      }
      li.addEventListener("mousedown", (ev) => {
        ev.preventDefault();
        pick(item);
      });
      return li;
    }

    function draw(typed) {
      list.replaceChildren(...items.map(line));
      if (!items.length) {
        close();
        return;
      }
      list.hidden = false;
      input.setAttribute("aria-expanded", "true");
      place();
      active = -1;
      mark();
    }

    async function search() {
      const typed = input.value.trim();
      const mine = ++seq;
      if (!typed) {
        close();
        return;
      }
      let res;
      try {
        const p = new URLSearchParams({ q: typed, kind });
        if (opts.won) p.set("won", "1");
        if (opts.exclude) p.set("exclude", String(opts.exclude));
        res = await api("/api/job-records/search?" + p);
      } catch (e) {
        res = { jobs: [], quotes: [] };
      }
      if (mine !== seq) return; // a newer search superseded this one
      items = [...(res.jobs || []), ...(res.quotes || [])];
      if (opts.create) items.push({ kind: "new", name: typed });
      if (!(res.jobs || []).length && !(res.quotes || []).length && !opts.create) {
        list.replaceChildren(el("li", "jpk-none", "Nothing matches."));
        list.hidden = false;
        place();
        items = [];
        return;
      }
      draw(typed);
    }

    input.addEventListener("input", () => {
      clearTimeout(timer);
      timer = setTimeout(search, 150);
    });
    input.addEventListener("keydown", (ev) => {
      if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
        if (list.hidden) {
          if (input.value.trim()) search();
          return;
        }
        if (!items.length) return;
        ev.preventDefault();
        const n = items.length;
        active = ev.key === "ArrowDown" ? (active + 1) % n : (active - 1 + n) % n;
        mark();
      } else if (ev.key === "Enter") {
        if (!list.hidden && active >= 0 && items[active]) {
          ev.preventDefault();
          ev.stopImmediatePropagation(); // the page's own Enter handler must not also run
          pick(items[active]);
        }
      } else if (ev.key === "Escape") {
        if (!list.hidden) {
          ev.preventDefault();
          ev.stopPropagation();
          close();
        }
      }
    }, true);
    input.addEventListener("blur", () => setTimeout(close, 120));
    const reposition = () => { if (!list.hidden) place(); };
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, true);
    // The input may be rebuilt away (the board redraws its panels): its list, listeners and this
    // observer go with it, so nothing piles up across redraws.
    const watch = new MutationObserver(() => {
      if (document.body.contains(input)) return;
      list.remove();
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", reposition, true);
      watch.disconnect();
    });
    watch.observe(document.body, { childList: true, subtree: true });

    return { close, search };
  }

  window.JobPicker = { attach };
})();
