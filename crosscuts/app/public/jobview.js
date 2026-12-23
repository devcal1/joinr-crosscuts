// Jobs on a phone (docs/plans/phone-access-plan.md): the list (search, My jobs or All), and with ?id= the short
// view of one job: Location, Notes, Quote, Photos. No API of its own: /api/job-records, its notes and Joinr
// quote, and /api/photos.
(function () {
  "use strict";
  const main = document.getElementById("jv");
  const can = (k) => !!(window.cc && window.cc.can(k));
  const PAGE = 40; // cards at a time

  function el(tag, props, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === "class") n.className = v;
      else if (k === "text") n.textContent = v;
      else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? "" : v);
    }
    n.append(...kids.filter((x) => x != null && x !== false));
    return n;
  }
  const money = (c) => (c / 100).toLocaleString("en-AU", { style: "currency", currency: "AUD" });
  const iso = (v) => new Date(/Z|[+-]\d\d:?\d\d$/.test(v) ? v : v.replace(" ", "T") + "Z");
  const day = (v, year) => iso(v).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: year ? "numeric" : undefined, timeZone: "Australia/Sydney" });
  const clock = (v) => iso(v).toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Australia/Sydney" });
  const msg = (text) => el("p", { class: "jv-msg", role: "status", text });

  function badge(j) {
    const quiet = ["lead", "quoted", "won", "lost", "archived", "complete", "invoiced"].includes(j.pipelineStage);
    return el("span", { class: "hs-badge " + (quiet ? "hs-badge-na" : "hs-badge-teal"), text: window.JobProgress.stageName(j, j.pipelineStage, "Quoted") });
  }
  const number = (j) => el("span", { class: "jv-lab", text: j.quoteNumber || j.jobNumber || "" });

  // ---------------------------------------------------------------- the list
  function list() {
    const kept = (() => { try { return JSON.parse(sessionStorage.getItem("cc.jobview")) || {}; } catch { return {}; } })();
    const state = { mine: kept.mine !== false, q: kept.q || "", rows: [], shown: PAGE, seq: 0 };
    const q = el("input", { class: "hs-input", type: "search", placeholder: "Name, number, client or address", "aria-label": "Find a job", autocomplete: "off" });
    q.value = state.q;
    const seg = el("div", { class: "jv-seg", role: "group", "aria-label": "Which jobs" });
    for (const [mine, text] of [[true, "My jobs"], [false, "All"]]) {
      seg.append(el("button", { type: "button", "data-mine": String(mine), text, onclick: () => { state.mine = mine; load(); } }));
    }
    const box = el("div", {}, msg("Loading..."));
    main.replaceChildren(el("h1", { text: "Jobs" }), q, seg, box);

    function draw() {
      const cards = state.rows.slice(0, state.shown).map((j) =>
        el("a", { class: "jv-card", href: "/jobview.html?id=" + j.id },
          el("div", { class: "jv-row jv-ends" }, number(j), badge(j)),
          el("h2", { text: j.name }),
          el("p", { class: "jv-sub", text: [j.clientName, j.siteAddress || "no site address yet"].filter(Boolean).join(" \u00b7 ") })));
      if (!cards.length) cards.push(msg(state.q ? "No jobs match." : state.mine ? "No jobs are yours yet. Tap All to see every job." : "No jobs."));
      if (state.rows.length > state.shown) {
        cards.push(el("button", { type: "button", class: "hs-btn jv-wide", text: `Show more (${state.rows.length - state.shown})`, onclick: () => { state.shown += PAGE; draw(); } }));
      }
      box.replaceChildren(...cards);
    }
    async function load() {
      const mine = ++state.seq;
      state.q = q.value.trim();
      state.shown = PAGE;
      try { sessionStorage.setItem("cc.jobview", JSON.stringify({ mine: state.mine, q: state.q })); } catch { /* blocked */ }
      for (const b of seg.children) b.setAttribute("aria-pressed", String(b.dataset.mine === String(state.mine)));
      try {
        const rows = await api("/api/job-records?archived=0" + (state.mine ? "&mine=1" : "") + (state.q ? "&q=" + encodeURIComponent(state.q) : ""));
        if (mine !== state.seq) return;
        state.rows = rows.sort((a, b) => String(b.lastActivityAt || "").localeCompare(String(a.lastActivityAt || "")));
        draw();
      } catch (e) {
        if (mine === state.seq) box.replaceChildren(msg("The jobs could not be loaded. " + e.message));
      }
    }
    let wait = null;
    q.addEventListener("input", () => { clearTimeout(wait); wait = setTimeout(load, 250); });
    load();
  }

  // ---------------------------------------------------------------- one job
  const section = (title, ...kids) => el("section", { "aria-label": title }, el("h2", { class: "jv-sec", text: title }), ...kids);

  function location_(j) {
    const card = el("div", { class: "jv-card" }, el("h3", { text: j.siteAddress || "No site address yet" }), j.clientName ? el("p", { class: "jv-sub", text: j.clientName }) : null);
    const acts = el("div", { class: "jv-two" });
    if (j.siteAddress) {
      acts.append(el("a", { class: "hs-btn hs-btn-primary", target: "_blank", rel: "noopener", text: "Open in Maps",
        href: "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(j.siteAddress) }));
    }
    const tel = String(j.clientPhone || "").replace(/[^\d+]/g, "");
    if (tel) acts.append(el("a", { class: "hs-btn", href: "tel:" + tel, text: "Call client" }));
    card.append(acts);
    return section("Location", card);
  }

  function noteCard(n) {
    const pics = n.files.filter((f) => f.image), rest = n.files.filter((f) => !f.image);
    return el("div", { class: "jv-card" },
      el("p", { class: "jv-sub", text: `${n.author.name} \u00b7 ${day(n.createdAt)}, ${clock(n.createdAt)}` }),
      el("p", { class: "jv-text", text: n.body }),
      pics.length ? el("div", { class: "jv-thumbs" }, ...pics.map((f) => el("a", { href: f.url, target: "_blank", rel: "noopener" }, el("img", { src: f.url, alt: f.name, loading: "lazy" })))) : null,
      rest.length ? el("div", { class: "jv-files" }, ...rest.map((f) => el("a", { href: f.url, target: "_blank", rel: "noopener", text: f.name }))) : null);
  }

  function notes(j) {
    const cards = el("div");
    const load = async () => {
      try {
        const d = await api(`/api/job-records/${j.id}/notes`);
        cards.replaceChildren(...d.notes.map(noteCard));
        if (!d.notes.length && !j.notes) cards.append(msg("No notes yet."));
      } catch (e) {
        cards.replaceChildren(msg("The notes could not be loaded. " + e.message));
      }
    };
    load();
    return section("Notes",
      j.notes ? el("div", { class: "jv-card jv-sum" }, el("p", { class: "jv-lab", text: "Job summary" }), el("p", { class: "jv-text", text: j.notes })) : null,
      cards,
      el("button", { type: "button", class: "hs-btn jv-wide", text: "Add note or photo", onclick: () => addNote(j, load) }));
  }

  function addNote(j, done) {
    const text = el("textarea", { class: "hs-input", rows: "4", maxlength: "4000" });
    const files = el("input", { class: "hs-input", type: "file", accept: "image/jpeg,image/png", multiple: true });
    const err = el("p", { class: "cc-dialog-error", role: "alert" });
    const save = el("button", { type: "submit", class: "hs-btn hs-btn-primary", text: "Save" });
    const dlg = el("dialog", { class: "cc-dialog jv-dlg", "aria-label": "Add note or photo", onclose: () => dlg.remove() });
    const form = el("form", { class: "cc-dialog-form" },
      el("h2", { class: "cc-dialog-title", text: "Add note or photo" }),
      el("label", {}, el("span", { class: "hs-label", text: "Note" }), text),
      el("label", {}, el("span", { class: "hs-label", text: "Photos" }), files),
      err,
      el("div", { class: "cc-dialog-actions" }, el("button", { type: "button", class: "hs-btn hs-btn-quiet", text: "Cancel", onclick: () => dlg.close() }), save));
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const pics = [...files.files];
      if (!text.value.trim() && !pics.length) { err.textContent = "Write a note or choose a photo."; return; }
      err.textContent = "";
      save.disabled = true;
      save.textContent = "Saving";
      let note;
      try {
        note = await api(`/api/job-records/${j.id}/notes`, { method: "POST", body: JSON.stringify({ body: text.value.trim() || (pics.length > 1 ? "Photos" : "Photo") }) });
      } catch (ex) {
        err.textContent = ex instanceof TypeError ? "No signal. Try again." : ex.message;
        save.disabled = false;
        save.textContent = "Save";
        return;
      }
      // The note is in: a photo that fails is named, and nothing is sent twice.
      const missed = [];
      for (const f of pics) {
        const body = new FormData();
        body.append("file", f);
        const ok = await fetch(`/api/job-records/${j.id}/notes/${note.id}/files`, { method: "POST", body }).then((r) => r.ok, () => false);
        if (!ok) missed.push(f.name);
      }
      dlg.close();
      if (missed.length) toast("The note is saved, but not: " + missed.join(", "), 8000);
      done();
    });
    dlg.append(form);
    document.body.append(dlg);
    dlg.showModal();
    text.focus();
  }

  async function quote(j, slot) {
    const d = await api(`/api/job-records/${j.id}/joinr-quote`);
    const number = d.quoteNumber || j.quoteNumber;
    const q = d.quote;
    const total = q && q.totals && q.totals.incGstCents != null ? q.totals.incGstCents : j.valueCents;
    if (!number && total == null) return;
    const won = j.joinrWonAt || j.wonAt;
    const card = el("div", { class: "jv-card" },
      el("div", { class: "jv-row jv-ends" }, el("h3", { text: number || "Value" }), total != null ? el("b", { text: money(total) }) : null),
      el("p", { class: "jv-sub", text: [total != null && "Inc GST", won && "accepted " + day(won, true)].filter(Boolean).join(" \u00b7 ") }));
    if (q && q.rooms && q.rooms.length) card.append(el("ul", { class: "jv-rooms" }, ...q.rooms.map((r) => el("li", { text: r.name || "Room" }))));
    if (d.status !== "not-linked" && can("jobs.value")) {
      const err = el("p", { class: "jv-err", role: "alert" });
      const btn = el("button", { type: "button", class: "hs-btn jv-wide", text: "Open quote PDF", onclick: async () => {
        btn.disabled = true;
        btn.textContent = "Getting the quote";
        err.textContent = "";
        try {
          const st = await api(`/api/job-records/${j.id}/joinr-quote/pdf-status`);
          if (!st || !st.has) throw new Error("The quote PDF isn't available right now.");
          location.href = `/api/job-records/${j.id}/joinr-quote/pdf`;
        } catch (e) {
          err.textContent = e.message;
        }
        btn.disabled = false;
        btn.textContent = "Open quote PDF";
      } });
      card.append(btn, err);
    }
    slot.append(section("Quote", card));
  }

  async function photos(j, slot) {
    const rows = await api("/api/photos?jobId=" + j.id);
    slot.append(section("Photos", rows.length
      ? el("div", { class: "jv-thumbs" }, ...rows.map((p) => el("a", { href: p.url, target: "_blank", rel: "noopener" }, el("img", { src: p.thumbUrl, alt: p.tags || "Job photo", loading: "lazy" }))))
      : msg("No photos yet.")));
  }

  async function job(id) {
    const back = el("a", { class: "jv-back", href: "/jobview.html", text: "\u2039 Jobs" });
    let j;
    try {
      j = await api("/api/job-records/" + id);
    } catch (e) {
      main.replaceChildren(back, msg(e.status === 404 ? "That job isn't in Crosscuts." : "The job could not be loaded. " + e.message));
      return;
    }
    document.title = j.name + " - Crosscuts";
    const quoteSlot = el("div"), photoSlot = el("div");
    main.replaceChildren(back, el("div", { class: "jv-row" }, number(j), badge(j)), el("h1", { text: j.name }), location_(j), notes(j), quoteSlot, photoSlot);
    quote(j, quoteSlot).catch((e) => quoteSlot.append(section("Quote", msg("The quote could not be loaded. " + e.message))));
    if (can("photos.search") || can("photos.admin")) photos(j, photoSlot).catch((e) => photoSlot.append(section("Photos", msg("The photos could not be loaded. " + e.message))));
  }

  // The page needs to know who is here, so it starts once the menu bar does.
  document.addEventListener("cc:ready", () => {
    const id = new URLSearchParams(location.search).get("id");
    if (/^[1-9]\d*$/.test(id || "")) job(id);
    else list();
  }, { once: true });
})();
