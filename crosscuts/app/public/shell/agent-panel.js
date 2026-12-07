// Department helper panel (0.2.38, docs/plans/agents-contracts.md section 8).
//
// shell.js loads this on pages whose header carries data-cc-agent="ordering", for people with
// agent.ordering. It adds an "ASK ORDERING" button to that header (only when the helper is available)
// and a right-hand panel: the conversation, the cards the helper proposes (Confirm / Discard, CONFIRM
// typed for what can't be undone), Todd's suggestions to approve, past chats and the handbook link.
// The server decides everything; this file only shows it. No icons.
(function () {
  "use strict";
  if (window.ccAgentPanel) return;
  window.ccAgentPanel = true;

  var host = document.querySelector("[data-cc-agent]");
  if (!host) return;
  var dept = host.getAttribute("data-cc-agent") || "ordering";
  var LABEL = { ordering: "Ordering" }[dept] || dept;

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
  var state = { open: false, conversationId: null, asking: false, status: null, owner: false };
  var panel, body, log, input, sendBtn, sugBox, noteEl, openBtn;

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
          "Ask about orders, deliveries and stock, or ask for a change: add or remove order lines, mark lines ordered, receive a delivery, add to stock. Every change comes back as a card for you to confirm.",
      })
    );
  }

  // ---------- asking (server-sent events over fetch) ----------
  async function ask(text) {
    if (state.asking) return;
    state.asking = true;
    sendBtn.disabled = true;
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
            state.conversationId = d.conversationId || state.conversationId;
          } else if (ev === "error") {
            if (!answerText) answer.remove();
            addMessage("error", d.message || "The helper isn't available right now.");
          }
        }
      }
      if (!answerText && answer.parentNode && !cardsBox.childNodes.length) answer.remove();
    } catch (err) {
      if (!answerText) answer.remove();
      addMessage("error", err.message);
      if (/full/i.test(err.message)) state.conversationId = null;
    } finally {
      state.asking = false;
      sendBtn.disabled = false;
      input.focus();
    }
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

  async function openConversation(id) {
    try {
      var c = await api("GET", "/api/agents/" + dept + "/conversations/" + id);
      state.conversationId = c.full ? null : c.id;
      log.replaceChildren();
      c.messages.forEach(function (m) { addMessage(m.role, m.text); });
      c.cards.forEach(function (card) { log.appendChild(cardEl(card)); });
      if (c.full) addMessage("error", "This chat is full. Your next question starts a new one.");
      scrollDown();
    } catch (err) {
      addMessage("error", err.message);
    }
  }

  async function showPendingCards() {
    try {
      var data = await api("GET", "/api/agents/actions");
      if (data.mine.length) {
        log.appendChild(h("p", { class: "cc-agent-section-title", text: "Waiting for you" }));
        data.mine.forEach(function (c) { log.appendChild(cardEl(c)); });
      }
    } catch (e) { /* ignore */ }
  }

  // ---------- panel ----------
  function build() {
    panel = h("aside", { class: "cc-agent", role: "dialog", "aria-label": LABEL + " helper", hidden: true });
    var close = h("button", { class: "hs-btn hs-btn-quiet hs-btn-sm", type: "button", text: "Close" });
    close.addEventListener("click", function () { setOpen(false); });
    var fresh = h("button", { class: "hs-btn hs-btn-sm", type: "button", text: "New chat" });
    fresh.addEventListener("click", function () { state.conversationId = null; welcome(); input.focus(); });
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
      if (!t) return;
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
    document.body.appendChild(panel);
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && state.open && !panel.querySelector(".cc-agent-typed:focus")) setOpen(false);
    });
    welcome();
  }

  function setOpen(open) {
    state.open = open;
    panel.hidden = !open;
    if (openBtn) openBtn.setAttribute("aria-expanded", open ? "true" : "false");
    if (open) {
      refreshSuggestions();
      input.focus();
    } else if (openBtn) {
      openBtn.focus();
    }
  }

  async function start() {
    var st;
    try { st = await api("GET", "/api/agents/status"); } catch (e) { return; }
    state.owner = !!st.owner;
    var params = new URLSearchParams(location.search);
    var wantSuggestion = params.get("suggestion");
    // Todd can still approve waiting suggestions when the helper itself is paused or off.
    if (!st.available && !(state.owner && wantSuggestion)) return;
    build();
    if (!st.available) {
      noteEl.textContent = st.message || "The helper isn't available right now.";
      noteEl.hidden = false;
      input.disabled = true;
      sendBtn.disabled = true;
    }
    openBtn = h("button", { class: "hs-btn cc-agent-open-btn", type: "button", "aria-expanded": "false", text: "Ask " + LABEL });
    openBtn.addEventListener("click", function () { setOpen(!state.open); });
    host.appendChild(openBtn);
    if (st.available) await showPendingCards();
    if (wantSuggestion || params.get("helper") === "1") setOpen(true);
  }

  if (window.cc && window.cc.ready) window.cc.ready.then(start);
  else document.addEventListener("cc:ready", start);
})();
