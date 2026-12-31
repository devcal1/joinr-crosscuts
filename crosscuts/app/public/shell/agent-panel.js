// Department helper panel (0.2.38, docs/plans/agents-contracts.md section 8).
//
// shell.js loads this on every shell page except the Board and Workers, for people with agent.ordering.
// 0.2.39 (Todd, 2026-12-07): a slim HELPER tab on the right edge of the screen (only when the helper
// is available) opens and closes a right-hand panel: the conversation, the cards the helper proposes
// (Confirm / Discard, CONFIRM typed for what can't be undone), Todd's suggestions to approve, past
// chats and the handbook link. The panel's left edge drags to make it wider (360 px to 75% of the
// window). Open or closed, the width and the current chat are kept per login in this browser, so the
// chat carries on from page to page; an answer left mid-way is picked up on the next page.
// The server decides everything; this file only shows it. No icons.
(function () {
  "use strict";
  if (window.ccAgentPanel) return;
  window.ccAgentPanel = true;
  if (/^\/(schedule|workers|login|setup)\.html$/.test(location.pathname)) return;

  var dept = "ordering";
  var LABEL = { ordering: "Ordering and Projects" }[dept] || dept;
  var MIN_W = 360;
  var DEFAULT_W = 420;
  var POLL_MS = 3000;
  var POLL_MAX_MS = 120000;
  var unloading = false;
  window.addEventListener("pagehide", function () { unloading = true; });
  window.addEventListener("beforeunload", function () { unloading = true; });

  // ---------- kept per login in this browser: {open, width, conversationId, pending} ----------
  var storeKey = null;
  function loadStore() {
    if (!storeKey) return {};
    try { return JSON.parse(localStorage.getItem(storeKey) || "{}") || {}; } catch (e) { return {}; }
  }
  function saveStore(patch) {
    if (!storeKey) return;
    try {
      var s = loadStore();
      Object.keys(patch).forEach(function (k) {
        if (patch[k] === null || patch[k] === undefined) delete s[k];
        else s[k] = patch[k];
      });
      localStorage.setItem(storeKey, JSON.stringify(s));
    } catch (e) { /* private mode or full: carry on without */ }
  }
  function maxW() { return Math.max(MIN_W, Math.floor(window.innerWidth * 0.75)); }
  function clampW(w) { return Math.min(maxW(), Math.max(MIN_W, Math.round(Number(w) || DEFAULT_W))); }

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

  async function api(method, url, body) {
    var sent = method === "GET" && window.ccPage.answer(url); // it came with the page
    if (sent) return sent;
    var opts = { method: method, credentials: "same-origin", headers: { Accept: "application/json" } };
    if (body !== undefined) {
      opts.headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(body);
    }
    var res = await fetch(url, opts);
    var data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    if (!res.ok) {
      var err = new Error((data && data.error) || "Something went wrong (" + res.status + ")");
      err.status = res.status;
      throw err;
    }
    return data;
  }

  // ---------- the answer text: short paragraphs and "- " lists, **bold** ----------
  function inline(parent, text) {
    var parts = String(text).split(/(\*\*[^*]+\*\*)/);
    parts.forEach(function (p) {
      if (/^\*\*[^*]+\*\*$/.test(p)) parent.appendChild(h("strong", { text: p.slice(2, -2) }));
      else if (p) parent.appendChild(document.createTextNode(p));
    });
  }
  function renderText(el, text) {
    el.replaceChildren();
    var list = null;
    String(text || "").split(/\n/).forEach(function (line) {
      var m = /^\s*(?:[-*]|\d+\.)\s+(.*)$/.exec(line);
      if (m) {
        if (!list) { list = h("ul"); el.appendChild(list); }
        var li = h("li"); inline(li, m[1]); list.appendChild(li);
        return;
      }
      list = null;
      if (!line.trim()) return;
      var p = h("p"); inline(p, line.replace(/^#+\s*/, "")); el.appendChild(p);
    });
  }

  // ---------- state ----------
  var state = { open: false, conversationId: null, turns: 0, view: 0, asking: false, waiting: false, available: false, owner: false, width: DEFAULT_W };
  var root, panel, body, log, input, sendBtn, sugBox, noteEl, tab;

  function setConversation(id, turns) {
    state.conversationId = id || null;
    state.turns = id ? turns || 0 : 0;
    saveStore({ conversationId: state.conversationId });
  }

  function timeLabel(iso) {
    try {
      return new Date(iso).toLocaleString("en-AU", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
    } catch (e) { return iso; }
  }

  // ---------- cards ----------
  function cardEl(c, opts) {
    opts = opts || {};
    var pending = c.status === "pending";
    var done = c.status === "confirmed" || c.status === "approved";
    var el = h("div", {
      class: "cc-agent-card" + (pending ? " cc-agent-card-pending" : done ? " cc-agent-card-done" : ""),
      "data-card": String(c.id),
    });
    var p = c.preview || {};
    el.appendChild(h("p", { class: "cc-agent-card-label", text: c.title + (c.mode === "suggestion" ? " (suggestion)" : "") }));
    if (opts.forOwner) el.appendChild(h("p", { class: "cc-agent-card-who", text: "From " + ((c.requestedBy && c.requestedBy.name) || "someone") + ", " + timeLabel(c.createdAt) }));
    if (p.job) {
      el.appendChild(
        h("p", { class: "cc-agent-card-job" }, [p.jobId ? h("a", { href: "/job.html?id=" + p.jobId, text: p.job }) : p.job])
      );
    }
    if (p.supplier) el.appendChild(h("p", { class: "cc-agent-card-job", text: p.supplier }));
    if (p.lines && p.lines.length) el.appendChild(h("ul", {}, p.lines.map(function (l) { return h("li", { text: l }); })));
    if (p.changes && p.changes.length) {
      el.appendChild(h("ul", { class: "cc-agent-card-changes" }, p.changes.map(function (l) { return h("li", { text: l }); })));
    }
    var actionsRow = h("div", { class: "cc-agent-card-actions" });
    var errEl = h("p", { class: "cc-agent-card-error", role: "alert", hidden: true });
    function showErr(msg) { errEl.textContent = msg; errEl.hidden = !msg; }

    if (pending && (c.mode === "action" || opts.forOwner)) {
      if (c.warning) el.appendChild(h("p", { class: "cc-agent-card-warn", text: c.warning }));
      var typed = null;
      if (c.needsTyped) {
        typed = h("input", {
          class: "hs-input cc-agent-typed",
          type: "text",
          autocomplete: "off",
          spellcheck: "false",
          placeholder: "Type CONFIRM",
          "aria-label": "Type CONFIRM to go ahead",
        });
        actionsRow.appendChild(typed);
      }
      var go = h("button", { class: "hs-btn hs-btn-primary hs-btn-sm", type: "button", text: opts.forOwner ? "Approve" : "Confirm" });
      if (typed) {
        go.disabled = true;
        typed.addEventListener("input", function () { go.disabled = typed.value.trim() !== "CONFIRM"; });
      }
      go.addEventListener("click", async function () {
        showErr("");
        go.disabled = true;
        try {
          var url = "/api/agents/actions/" + c.id + (opts.forOwner ? "/approve" : "/confirm");
          var out = await api("POST", url, { confirmText: typed ? typed.value : undefined });
          el.replaceWith(cardEl(out, opts));
          refreshSuggestions();
        } catch (err) {
          showErr(err.message);
          if (err.status === 409 || err.status === 400 && !typed) {
            // stale or refused: show the card's new state
            try { el.replaceWith(withError(cardEl(await api("GET", "/api/agents/actions/" + c.id), opts), err.message)); } catch (e) { /* keep */ }
          }
          go.disabled = typed ? typed.value.trim() !== "CONFIRM" : false;
        }
      });
      actionsRow.appendChild(go);
      if (opts.forOwner) {
        var no = h("button", { class: "hs-btn hs-btn-sm", type: "button", text: "Decline" });
        no.addEventListener("click", async function () {
          var reason = window.prompt("Decline this suggestion. A reason for them (optional):", "");
          if (reason === null) return;
          showErr("");
          try {
            el.replaceWith(cardEl(await api("POST", "/api/agents/actions/" + c.id + "/decline", { reason: reason }), opts));
            refreshSuggestions();
          } catch (err) { showErr(err.message); }
        });
        actionsRow.appendChild(no);
      } else {
        var drop = h("button", { class: "hs-btn hs-btn-quiet hs-btn-sm", type: "button", text: "Discard" });
        drop.addEventListener("click", async function () {
          showErr("");
          try { el.replaceWith(cardEl(await api("POST", "/api/agents/actions/" + c.id + "/discard"), opts)); } catch (err) { showErr(err.message); }
        });
        actionsRow.appendChild(drop);
      }
      el.appendChild(actionsRow);
    } else if (pending && c.mode === "suggestion") {
      el.appendChild(h("p", { class: "cc-agent-card-state", text: "Sent to Todd to approve." }));
      var withdraw = h("button", { class: "hs-btn hs-btn-quiet hs-btn-sm", type: "button", text: "Withdraw" });
      withdraw.addEventListener("click", async function () {
        showErr("");
        try { el.replaceWith(cardEl(await api("POST", "/api/agents/actions/" + c.id + "/discard"), opts)); } catch (err) { showErr(err.message); }
      });
      actionsRow.appendChild(withdraw);
      el.appendChild(actionsRow);
    } else {
      el.appendChild(stateLine(c));
    }
    el.appendChild(errEl);
    return el;
  }

  function withError(el, msg) {
    if (msg) el.appendChild(h("p", { class: "cc-agent-card-error", role: "alert", text: msg }));
    return el;
  }

  function stateLine(c) {
    var who = c.decidedBy && c.decidedBy.name ? " by " + c.decidedBy.name : "";
    var words = {
      confirmed: "Done.",
      approved: "Approved" + who + ".",
      discarded: c.mode === "suggestion" ? "Withdrawn." : "Discarded.",
      declined: "Declined" + who + (c.declineReason ? ": " + c.declineReason : "."),
      stale: "Not saved: this changed since the card was made. Ask the helper again.",
      failed: "Not saved" + (c.error ? ": " + c.error : "."),
    }[c.status] || c.status;
    var line = h("p", { class: "cc-agent-card-state", text: words + " " });
    var r = c.result || {};
    if (r.poId) line.appendChild(h("a", { href: "/orderprint.html?mode=po&id=" + r.poId, text: r.poNumber || "Supplier order" }));
    else if (r.jobId && (c.status === "confirmed" || c.status === "approved")) line.appendChild(h("a", { href: "/job.html?id=" + r.jobId, text: "Open the job" }));
    return line;
  }

  // ---------- messages ----------
  function addMessage(role, text) {
    var el = h("div", { class: "cc-agent-msg " + (role === "user" ? "cc-agent-msg-user" : role === "error" ? "cc-agent-msg-error" : "cc-agent-msg-assistant") });
    if (role === "assistant") renderText(el, text);
    else el.textContent = text;
    log.appendChild(el);
    scrollDown();
    return el;
  }
  function scrollDown() { body.scrollTop = body.scrollHeight; }

  function welcome() {
    log.replaceChildren(
      h("p", {
        class: "cc-agent-note",
        text:
          "Ask about orders, deliveries and stock, or where any job stands, active or past. Or ask for a change: order lines, marking ordered, receiving, stock, project steps and check measures, materials and hardware, the project owner, a job’s stage, or your own Planner bookings and reminders. Every change comes back as a card for you to confirm.",
      })
    );
  }

  // ---------- asking (server-sent events over fetch) ----------
  async function ask(text) {
    if (state.asking || state.waiting) return;
    state.asking = true;
    sendBtn.disabled = true;
    // Kept until the answer arrives here: if the person leaves mid-answer, the next page picks it up.
    saveStore({ pending: { text: text, at: Date.now(), conversationId: state.conversationId, turns: state.turns } });
    var settled = false;
    var view = state.view; // a new or past chat opened mid-answer keeps its own conversation
    addMessage("user", text);
    var answer = addMessage("assistant", "");
    var answerText = "";
    var cardsBox = h("div");
    log.appendChild(cardsBox);
    try {
      var res = await fetch("/api/agents/" + dept + "/ask", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
        body: JSON.stringify({ conversationId: state.conversationId, text: text }),
      });
      if (!res.ok || !res.body) {
        settled = true; // refused before it started: nothing will be stored
        var data = null;
        try { data = await res.json(); } catch (e) { data = null; }
        throw new Error((data && data.error) || "The " + LABEL + " helper isn't available right now.");
      }
      var reader = res.body.getReader();
      var decoder = new TextDecoder();
      var buf = "";
      for (;;) {
        var chunk = await reader.read();
        if (chunk.done) break;
        buf += decoder.decode(chunk.value, { stream: true });
        var idx;
        while ((idx = buf.indexOf("\n\n")) >= 0) {
          var raw = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          var ev = "message", dataLine = "";
          raw.split("\n").forEach(function (l) {
            if (l.indexOf("event: ") === 0) ev = l.slice(7);
            else if (l.indexOf("data: ") === 0) dataLine += l.slice(6);
          });
          var d = {};
          try { d = JSON.parse(dataLine || "{}"); } catch (e) { d = {}; }
          if (ev === "text") {
            answerText += d.text || "";
            renderText(answer, answerText);
            scrollDown();
          } else if (ev === "card") {
            cardsBox.appendChild(cardEl(d));
            scrollDown();
          } else if (ev === "done") {
            settled = true;
            if (view === state.view) setConversation(d.conversationId || state.conversationId, state.turns + 1);
            saveStore({ pending: null });
          } else if (ev === "error") {
            settled = true;
            saveStore({ pending: null });
            if (!answerText) answer.remove();
            addMessage("error", d.message || "The helper isn't available right now.");
          }
        }
      }
      if (!answerText && answer.parentNode && !cardsBox.childNodes.length) answer.remove();
    } catch (err) {
      if (!answerText) answer.remove();
      if (unloading && !settled) return; // leaving the page: the next page picks the answer up
      addMessage("error", err.message);
      if (/full/i.test(err.message)) setConversation(null);
    } finally {
      // Also after beforeunload: the person may have chosen Stay, or the link was a download.
      if (settled) saveStore({ pending: null });
      state.asking = false;
      sendBtn.disabled = !state.available;
      if (state.open) input.focus();
      // The stream dropped without an answer or an error: the server may still store it.
      if (!settled) resumePending(true);
    }
  }

  // ---------- an answer left mid-way on another page (or a dropped stream) ----------
  // The server finishes and stores the turn even when the person has gone. Until it lands, a quiet line
  // says so and the conversation is checked every 3 s, for at most 2 minutes.
  function resumePending(shown) {
    var p = loadStore().pending;
    if (!p || !p.text) return false;
    if (p.conversationId && p.conversationId === state.conversationId && state.turns > (p.turns || 0)) {
      saveStore({ pending: null }); // it landed before this page loaded, and is on show
      return false;
    }
    state.waiting = true;
    input.disabled = true;
    sendBtn.disabled = true;
    if (!shown) addMessage("user", p.text);
    var line = h("p", { class: "cc-agent-note cc-agent-waiting", text: "Still working on the last answer…" });
    log.appendChild(line);
    scrollDown();
    var started = Date.now();
    var finish = function (ok) {
      state.waiting = false;
      saveStore({ pending: null });
      line.remove();
      input.disabled = !state.available;
      sendBtn.disabled = !state.available;
      if (!ok) addMessage("error", "The last answer didn't come through. Try asking again.");
    };
    var check = async function () {
      try {
        if (p.conversationId) {
          var c = await api("GET", "/api/agents/" + dept + "/conversations/" + p.conversationId);
          if ((c.turns || 0) > (p.turns || 0)) { finish(true); showConversation(c); return; }
        } else {
          var list = await api("GET", "/api/agents/" + dept + "/conversations");
          var hit = (list.conversations || []).find(function (c) {
            return c.first === p.text && Date.parse(c.lastAt) >= p.at - 10 * 60 * 1000;
          });
          if (hit) { finish(true); await openConversation(hit.id); return; }
        }
      } catch (e) {
        if (e.status === 404) { finish(false); return; }
      }
      if (Date.now() - started >= POLL_MAX_MS) { finish(false); return; }
      setTimeout(check, POLL_MS);
    };
    check();
    return true;
  }

  // ---------- suggestions (Todd) ----------
  async function refreshSuggestions() {
    if (!state.owner || !sugBox) return;
    try {
      var data = await api("GET", "/api/agents/actions");
      sugBox.replaceChildren();
      if (!data.suggestions.length) { sugBox.hidden = true; return; }
      sugBox.hidden = false;
      sugBox.appendChild(h("p", { class: "cc-agent-section-title", text: "Suggestions (" + data.suggestions.length + ")" }));
      data.suggestions.forEach(function (c) { sugBox.appendChild(cardEl(c, { forOwner: true })); });
    } catch (e) { /* leave as is */ }
  }

  // ---------- history ----------
  async function showHistory() {
    try {
      var data = await api("GET", "/api/agents/" + dept + "/conversations");
      log.replaceChildren(h("p", { class: "cc-agent-section-title", text: "Past chats (last 90 days)" }));
      if (!data.conversations.length) log.appendChild(h("p", { class: "cc-agent-note", text: "No past chats yet." }));
      data.conversations.forEach(function (c) {
        log.appendChild(
          h("button", { class: "cc-agent-history-item", type: "button", onclick: function () { openConversation(c.id); } }, [
            h("span", { class: "cc-agent-history-when", text: timeLabel(c.lastAt) }),
            (c.first || "(no question)").slice(0, 120),
          ])
        );
      });
    } catch (err) {
      addMessage("error", err.message);
    }
  }

  function showConversation(c) {
    state.view++;
    setConversation(c.full ? null : c.id, c.turns);
    log.replaceChildren();
    c.messages.forEach(function (m) { addMessage(m.role, m.text); });
    c.cards.forEach(function (card) { log.appendChild(cardEl(card)); });
    if (c.full) addMessage("error", "This chat is full. Your next question starts a new one.");
    scrollSoon();
  }

  async function openConversation(id, quiet) {
    try {
      showConversation(await api("GET", "/api/agents/" + dept + "/conversations/" + id));
      return true;
    } catch (err) {
      if (quiet) { setConversation(null); return false; }
      addMessage("error", err.message);
      return false;
    }
  }

  // Cards waiting on the person that aren't already in the chat on show.
  async function showPendingCards() {
    try {
      var data = await api("GET", "/api/agents/actions");
      var mine = data.mine.filter(function (c) { return !log.querySelector('[data-card="' + c.id + '"]'); });
      if (mine.length) {
        log.appendChild(h("p", { class: "cc-agent-section-title", text: "Waiting for you" }));
        mine.forEach(function (c) { log.appendChild(cardEl(c)); });
        scrollSoon();
      }
    } catch (e) { /* ignore */ }
  }

  // Keep the newest at the bottom in view, after layout (the panel may have just been shown).
  function scrollSoon() {
    scrollDown();
    requestAnimationFrame(scrollDown);
  }

  // ---------- panel ----------
  function applyWidth(w) {
    state.width = clampW(w);
    root.style.setProperty("--cc-agent-w", state.width + "px");
    if (handle) handle.setAttribute("aria-valuenow", String(state.width));
  }

  // The panel's left edge: drag it (or use the arrow keys on it) to make the chat wider or narrower.
  var handle = null;
  function buildHandle() {
    handle = h("div", {
      class: "cc-agent-resize",
      role: "separator",
      tabindex: "0",
      "aria-orientation": "vertical",
      "aria-label": "Drag to make the helper wider or narrower",
      "aria-valuemin": String(MIN_W),
    });
    var dragging = false;
    handle.addEventListener("pointerdown", function (e) {
      if (e.button !== 0) return;
      e.preventDefault();
      dragging = true;
      try { handle.setPointerCapture(e.pointerId); } catch (err) { /* older browsers */ }
      document.documentElement.classList.add("cc-agent-dragging");
    });
    handle.addEventListener("pointermove", function (e) {
      if (!dragging) return;
      applyWidth(document.documentElement.clientWidth - e.clientX); // the panel sits left of any scrollbar
    });
    var end = function () {
      if (!dragging) return;
      dragging = false;
      document.documentElement.classList.remove("cc-agent-dragging");
      saveStore({ width: state.width });
    };
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
    handle.addEventListener("lostpointercapture", end);
    handle.addEventListener("keydown", function (e) {
      var step = e.shiftKey ? 80 : 20;
      if (e.key === "ArrowLeft") applyWidth(state.width + step);
      else if (e.key === "ArrowRight") applyWidth(state.width - step);
      else return;
      e.preventDefault();
      saveStore({ width: state.width });
    });
    return handle;
  }

  function build() {
    root = h("div", { class: "cc-agent-root" });
    panel = h("aside", { class: "cc-agent", id: "cc-agent-panel", role: "complementary", "aria-label": LABEL + " helper", hidden: true });
    panel.appendChild(buildHandle());
    var close = h("button", { class: "hs-btn hs-btn-quiet hs-btn-sm", type: "button", text: "Close" });
    close.addEventListener("click", function () { setOpen(false); });
    var fresh = h("button", { class: "hs-btn hs-btn-sm", type: "button", text: "New chat" });
    fresh.addEventListener("click", function () {
      if (state.waiting) return;
      state.view++;
      setConversation(null);
      welcome();
      showPendingCards();
      input.focus();
    });
    panel.appendChild(h("div", { class: "cc-agent-head" }, [h("h2", { class: "cc-agent-title", text: LABEL + " helper" }), fresh, close]));
    body = h("div", { class: "cc-agent-body" });
    sugBox = h("div", { class: "cc-agent-section", hidden: true });
    log = h("div", { "aria-live": "polite" });
    body.appendChild(sugBox);
    body.appendChild(log);
    panel.appendChild(body);
    input = h("textarea", { class: "hs-input cc-agent-input", rows: "2", maxlength: "2000", placeholder: "Ask the " + LABEL + " helper", "aria-label": "Your question" });
    sendBtn = h("button", { class: "hs-btn hs-btn-primary", type: "submit", text: "Send" });
    var form = h("form", { class: "cc-agent-form" }, [input, sendBtn]);
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      var t = input.value.trim();
      if (!t || state.asking || state.waiting) return; // keep what is typed until it can be sent
      input.value = "";
      ask(t);
    });
    input.addEventListener("keydown", function (e) {
      if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); form.requestSubmit ? form.requestSubmit() : form.dispatchEvent(new Event("submit")); }
    });
    var hist = h("button", { type: "button", text: "Past chats" });
    hist.addEventListener("click", showHistory);
    noteEl = h("p", { class: "cc-agent-note", hidden: true });
    panel.appendChild(
      h("div", { class: "cc-agent-foot" }, [
        noteEl,
        form,
        h("div", { class: "cc-agent-links" }, [hist, h("a", { href: "/handbook.html?dept=" + dept, text: "Handbook" })]),
      ])
    );
    // The edge tab: on the right edge when closed, on the panel's left edge when open.
    tab = h("button", {
      class: "cc-agent-tab",
      type: "button",
      "aria-expanded": "false",
      "aria-controls": "cc-agent-panel",
      title: "Open or close the " + LABEL + " helper",
      text: "Helper",
    });
    tab.addEventListener("click", function () { setOpen(!state.open); });
    root.appendChild(tab);
    root.appendChild(panel);
    document.body.appendChild(root);
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && state.open && panel.contains(document.activeElement) && !panel.querySelector(".cc-agent-typed:focus")) {
        setOpen(false);
      }
    });
    window.addEventListener("resize", function () { applyWidth(state.width); });
    welcome();
  }

  // quiet: restoring the state on page load, so focus stays with the page.
  function setOpen(open, quiet) {
    state.open = open;
    panel.hidden = !open;
    root.classList.toggle("cc-agent-open", open);
    tab.setAttribute("aria-expanded", open ? "true" : "false");
    saveStore({ open: open });
    if (open) {
      refreshSuggestions();
      scrollSoon();
      if (!quiet && !input.disabled) input.focus();
    } else if (!quiet && panel.contains(document.activeElement)) {
      tab.focus();
    }
  }

  async function start() {
    if (!window.cc || !window.cc.me || !window.cc.me.id) return;
    if (document.body.classList.contains("tv-mode")) return;
    storeKey = "cc.helper." + dept + "." + window.cc.me.id;
    var st;
    try { st = await api("GET", "/api/agents/status"); } catch (e) { return; }
    state.owner = !!st.owner;
    state.available = !!st.available;
    var params = new URLSearchParams(location.search);
    var wantSuggestion = params.get("suggestion");
    // Todd can still approve waiting suggestions when the helper itself is paused or off.
    if (!st.available && !(state.owner && wantSuggestion)) return;
    var kept = loadStore();
    build();
    applyWidth(kept.width || DEFAULT_W);
    if (!st.available) {
      noteEl.textContent = st.message || "The helper isn't available right now.";
      noteEl.hidden = false;
      input.disabled = true;
      sendBtn.disabled = true;
    }
    var wantOpen = !!(wantSuggestion || params.get("helper") === "1" || kept.open);
    if (wantOpen) setOpen(true, true);
    if (st.available) {
      if (kept.conversationId) await openConversation(kept.conversationId, true);
      await showPendingCards();
      resumePending();
    }
    if (wantSuggestion) {
      await refreshSuggestions();
      var card = sugBox && sugBox.querySelector('[data-card="' + CSS.escape(wantSuggestion) + '"]');
      if (card) card.scrollIntoView({ block: "start" });
    } else {
      scrollSoon();
    }
  }

  if (window.cc && window.cc.ready) window.cc.ready.then(start);
  else document.addEventListener("cc:ready", start);
})();
