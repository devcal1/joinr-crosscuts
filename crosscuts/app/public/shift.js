// The end-of-shift page (shift.html; 0.2.4, docs/plans/m25-contracts.md section 3). Today's jobs
// from this week's board rows the signed-in person is on, plus any found by search; per job: add
// photos (camera or library, several at once), raise an issue; then Send report, in a bar that stays
// at the foot of the window. The server checks everything again.
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const PANEL = { installing: "Install", manufacturing: "Manufacturing" };
  const PANEL_LONG = { installing: "Installing", manufacturing: "Manufacturing" };
  let data = null;
  let picks = {}; // how a job was left, as picked here and not sent yet: {jobId: key, or null for none}
  let added = [];
  // What each card holds that isn't on the server yet (the issue being typed, the last upload's
  // message), kept while the cards are drawn again after an upload.
  const kept = new Map(); // jobId -> {text, open, attach, msg, good}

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

  // Jobs added by search stay for the day on this phone (a convenience only).
  function addedKey(date) {
    return "cc.shift.added." + date;
  }
  function loadAdded(date) {
    try {
      const a = JSON.parse(sessionStorage.getItem(addedKey(date)) || "[]");
      return Array.isArray(a) ? a.filter((n) => Number.isInteger(n)) : [];
    } catch (e) {
      return [];
    }
  }
  function saveAdded() {
    try {
      sessionStorage.setItem(addedKey(data.date), JSON.stringify(added));
    } catch (e) { /* not kept */ }
  }

  // The picks stay on this phone until they are sent.
  const picksKey = (date) => "cc.shift.states." + date;
  function loadPicks(date) {
    try {
      return JSON.parse(sessionStorage.getItem(picksKey(date))) || {};
    } catch (e) {
      return {};
    }
  }
  function savePicks() {
    try {
      sessionStorage.setItem(picksKey(data.date), JSON.stringify(picks));
    } catch (e) { /* not kept */ }
  }
  const sentState = (id) => (data.report && data.report.jobStates[id]) || null;
  const stateOf = (id) => (id in picks ? picks[id] : sentState(id));
  const unsent = () => Object.keys(picks).some((id) => picks[id] !== sentState(id));
  // Finished needs photos: the jobs marked so that have none today.
  const needPhotos = () => data.jobs.filter((j) => !j.photosToday.length && data.states.some((s) => s.photo && s.key === stateOf(j.id)));

  // "How was it left?": one button per answer, for the panel the job was worked in (both for a job that was
  // added, or is on both). Pressing the picked one again clears it.
  function stateButtons(j) {
    const box = el("div", { class: "sh-states" });
    const panels = Object.keys(PANEL).filter((p) => !j.panels.length || j.panels.includes(p)).reverse();
    for (const p of panels) {
      const set = el("div", { class: "sh-state-set", role: "group", "aria-label": `${PANEL_LONG[p]}: how was ${j.name} left?` });
      for (const s of data.states.filter((x) => x.panel === p)) {
        const b = el("button", { class: "hs-btn sh-pick", type: "button", text: s.label, "aria-pressed": String(stateOf(j.id) === s.key), "data-key": j.id + ":" + s.key });
        b.addEventListener("click", () => {
          const now = stateOf(j.id) === s.key ? null : s.key;
          picks[j.id] = now;
          savePicks();
          $("shSendMsg").textContent = "";
          if (now === "finished_issues") kept.get(j.id).open = true; // say what they are
          render();
          const again = document.querySelector(`[data-key="${j.id}:${s.key}"]`);
          if (again) again.focus({ preventScroll: true });
        });
        set.append(b);
      }
      box.append(el("p", { class: "sh-h2", text: PANEL_LONG[p] }), set);
    }
    return box;
  }

  function plural(n, one, many) {
    return `${n} ${n === 1 ? one : many}`;
  }

  function time(iso) {
    return new Date(iso).toLocaleTimeString("en-AU", { timeZone: "Australia/Sydney", hour: "numeric", minute: "2-digit" });
  }

  // Resolves to a message about photos that could not be saved ("" for none).
  async function upload(jobId, files, msg) {
    const fd = new FormData();
    for (const f of files) fd.append("photos", f);
    msg.textContent = `Uploading ${files.length} ${files.length === 1 ? "photo" : "photos"}...`;
    const res = await fetch(`/api/shift/jobs/${jobId}/photos`, { method: "POST", body: fd });
    const body = await res.json().catch(() => ({}));
    if (!res.ok && !(body.created && body.created.length)) throw new Error(body.error || `Upload failed (${res.status})`);
    return body.failed && body.failed.length ? `${body.failed.length} could not be saved` : "";
  }

  function card(j) {
    const c = el("article", { class: "sh-card", "data-job": j.id });
    if (!kept.has(j.id)) kept.set(j.id, { text: "", open: false, attach: false, msg: "", good: false });
    const k = kept.get(j.id);
    const sub = el("p", { class: "sh-sub" });
    for (const p of j.panels) sub.append(el("span", { class: p === "installing" ? "hs-badge hs-badge-teal sh-panel" : "hs-badge sh-panel", text: PANEL[p] || p }));
    if (!j.panels.length) sub.append(el("span", { class: "hs-badge hs-badge-na sh-panel", text: "Added" }));
    sub.append(document.createTextNode([j.clientName, j.siteAddress].filter(Boolean).join(" · ")));
    c.append(el("h2", { text: j.name }), sub, el("p", { class: "sh-ask", text: "How was it left?" }), stateButtons(j));

    const photos = el("div", { class: "sh-photos" });
    for (const p of j.photosToday) photos.append(el("a", { href: p.url, target: "_blank", rel: "noopener" }, el("img", { src: p.thumbUrl, alt: "Photo", loading: "lazy" })));
    if (j.photosToday.length) c.append(photos);
    if (needPhotos().includes(j)) c.append(el("p", { class: "sh-need", text: "Add photos of the finished job. The report can't go without them." }));
    else c.append(el("p", { class: "sh-count", text: j.photosToday.length ? `${plural(j.photosToday.length, "photo", "photos")} today` : "No photos today" }));

    const msg = el("p", { class: k.good ? "sh-msg sh-good" : "sh-msg", role: "status", text: k.msg });
    const file = el("input", { class: "sh-file", type: "file", accept: "image/jpeg,image/png,image/webp,image/*", multiple: true, "aria-label": "Photos for " + j.name });
    const addBtn = el("button", { class: "hs-btn hs-btn-primary sh-main", type: "button", text: "Add photos", "aria-label": "Add photos to " + j.name });
    addBtn.addEventListener("click", () => file.click());
    file.addEventListener("change", async () => {
      if (!file.files.length) return;
      addBtn.disabled = true;
      msg.classList.remove("sh-good");
      try {
        Object.assign(k, { msg: "", good: false });
        k.msg = await upload(j.id, [...file.files], msg);
        await load();
      } catch (e) {
        msg.textContent = e.message;
        addBtn.disabled = false;
        file.value = ""; // so choosing the same photos again is a change
      }
    });
    const issueBtn = el("button", { class: "hs-btn sh-wide", type: "button", text: "Raise an issue", "aria-label": "Raise an issue on " + j.name });
    c.append(addBtn, file, msg, issueBtn);

    // The issue form, opened by Raise an issue.
    const text = el("textarea", { class: "hs-input", rows: "3", maxlength: "2000", "aria-label": "What is the issue?", placeholder: "What is the issue?" });
    text.value = k.text;
    text.addEventListener("input", () => { k.text = text.value; });
    const withPhotos = el("input", { type: "checkbox" });
    withPhotos.checked = k.attach;
    withPhotos.addEventListener("change", () => { k.attach = withPhotos.checked; });
    const send = el("button", { class: "hs-btn hs-btn-primary", type: "button", text: "Send issue" });
    const cancel = el("button", { class: "hs-btn hs-btn-quiet", type: "button", text: "Cancel" });
    const form = el("div", { class: "sh-issue", hidden: !k.open }, text);
    issueBtn.hidden = k.open;
    if (j.photosToday.length) form.append(el("label", { class: "sh-check" }, withPhotos, document.createTextNode("Attach today's photos")));
    form.append(el("div", { class: "sh-row" }, send, cancel));
    issueBtn.addEventListener("click", () => {
      k.open = true;
      form.hidden = false;
      issueBtn.hidden = true;
      text.focus();
    });
    cancel.addEventListener("click", () => {
      k.open = false;
      form.hidden = true;
      issueBtn.hidden = false;
    });
    send.addEventListener("click", async () => {
      send.disabled = true;
      try {
        await api(`/api/job-records/${j.id}/issues`, {
          method: "POST",
          body: JSON.stringify({ body: text.value, photoIds: withPhotos.checked ? j.photosToday.map((p) => p.id) : [] }),
        });
        // Said on the card, not in a toast: that would sit over Send report.
        Object.assign(k, { text: "", open: false, attach: false, msg: "Issue sent to the project manager and scheduling.", good: true });
        await load();
      } catch (e) {
        msg.classList.remove("sh-good");
        msg.textContent = e.message;
        send.disabled = false;
      }
    });
    c.append(form);

    if (j.issues.length) {
      const ul = el("ul", { class: "ji-list" });
      for (const i of j.issues) {
        ul.append(el("li", { class: "ji-item ji-open" },
          el("div", { class: "ji-head" }, el("span", { class: "hs-badge hs-badge-check", text: "Open issue" }), el("span", { class: "muted", text: i.raisedBy ? i.raisedBy.name : "" })),
          el("p", { class: "ji-body", text: i.body })));
      }
      c.append(el("div", { class: "sh-issue" }, ul));
    }
    return c;
  }

  function render() {
    $("shDate").textContent = new Date(data.date + "T12:00:00").toLocaleDateString("en-AU", { weekday: "long", day: "numeric", month: "long" });
    const none = !data.jobs.length;
    let status = "";
    if (!data.worker) status = "Today's jobs can't be listed yet, because your login isn't linked to your name on the board. Please ask the office to link it." + (none ? " Until then, add the job you worked on." : "");
    else if (none) status = "You're not on the board today. If you worked on a job, add it here.";
    $("shStatus").textContent = status;
    $("shStatus").hidden = !status;
    $("shAddBtn").textContent = none ? "Add a job" : "Add another job";
    if ($("shAdd").hidden) $("shAddBtn").hidden = false;
    $("shJobs").replaceChildren(...data.jobs.map(card));

    // Where the report is up to: the line at the top, and the bar at the foot.
    const sent = data.report ? time(data.report.sentAt) : "";
    const photos = data.jobs.reduce((n, j) => n + j.photosToday.length, 0);
    const issues = data.jobs.reduce((n, j) => n + j.issues.length, 0);
    const line = $("shSent");
    line.replaceChildren(
      el("b", { text: sent ? (unsent() ? `Changed since ${sent}, not sent` : `Sent ${sent}`) : "Not sent yet" }),
      " \u00b7 " + (none ? "no jobs yet" : [plural(data.jobs.length, "job", "jobs"), plural(photos, "photo", "photos"), plural(issues, "issue", "issues")].join(" \u00b7 "))
    );
    line.classList.toggle("is-sent", !!sent && !unsent());
    line.hidden = false;
    $("shDone").textContent = sent && !unsent() ? `Report sent at ${sent}. You can send it again to update it.` : "";
    $("shDone").hidden = !sent || unsent();
    if (!noteTouched) $("shNote").value = data.report ? data.report.note : "";
    syncBar();
  }

  // The note box holds the sent note until something is typed; after that it is left alone until the
  // report is sent again.
  let noteTouched = false;
  function syncBar() {
    const send = $("shSendBtn");
    send.textContent = data.report ? "Send again" : "Send report";
    send.classList.toggle("hs-btn-primary", !data.report || noteTouched || unsent());
    send.disabled = sending;
    $("shNoteBtn").textContent = $("shNote").value.trim() ? "Edit note" : "Add note";
    $("shNoteBtn").disabled = false;
  }

  function openNote() {
    $("shNoteSec").hidden = false;
    $("shNoteBtn").setAttribute("aria-expanded", "true");
    $("shNote").scrollIntoView({ block: "center" });
    $("shNote").focus({ preventScroll: true });
  }
  $("shNoteBtn").addEventListener("click", openNote);
  $("shNote").addEventListener("input", () => {
    noteTouched = true;
    syncBar();
  });

  $("shAddBtn").addEventListener("click", () => {
    $("shAdd").hidden = false;
    $("shAddBtn").hidden = true;
    $("shAddBtn").setAttribute("aria-expanded", "true");
    $("shSearch").focus();
  });
  function closeAdd() {
    $("shAdd").hidden = true;
    $("shAddBtn").hidden = false;
    $("shAddBtn").setAttribute("aria-expanded", "false");
  }

  // The page keeps room for the bar at its foot, whatever the bar holds.
  const bar = $("shBar");
  const root = document.documentElement;
  const fit = () => root.style.setProperty("--sh-bar-h", bar.offsetHeight + "px");
  if (window.ResizeObserver) new ResizeObserver(fit).observe(bar);
  fit();

  // While the on-screen keyboard is up the bar sits at the end of the page instead of over it. Told
  // by the window's height, not by focus: focus goes the moment a button is pressed, and the bar
  // would move out from under the finger.
  const view = window.visualViewport;
  const typing = () => document.activeElement && document.activeElement.matches("textarea, input[type=search]");
  let tallest = window.innerHeight;
  let wide = window.innerWidth;
  function keyboard() {
    if (window.innerWidth !== wide) {
      wide = window.innerWidth; // turned on its side: measure again
      tallest = window.innerHeight;
    }
    tallest = Math.max(tallest, window.innerHeight);
    const shown = view ? view.height * view.scale : window.innerHeight;
    const up = tallest - shown > 150;
    if (up === root.classList.contains("sh-typing") || (up && !typing())) return;
    root.classList.toggle("sh-typing", up);
    if (up) document.activeElement.scrollIntoView({ block: "center" });
  }
  (view || window).addEventListener("resize", keyboard);

  async function load() {
    const get = () => api("/api/shift/today" + (added.length ? "?add=" + added.join(",") : ""));
    const had = added.length;
    let next = await get();
    // The first load, or the first of a new day: the jobs added by search are that day's.
    if (!data || next.date !== data.date) {
      picks = loadPicks(next.date);
      added = loadAdded(next.date);
      if (had || added.length) next = await get();
    }
    data = next;
    render();
  }

  // Left open overnight: show today's jobs when the page is next looked at. Typing is kept.
  const sydneyToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  document.addEventListener("visibilitychange", () => {
    if (document.hidden || !data || sending || sydneyToday() === data.date) return;
    for (const k of kept.values()) Object.assign(k, { msg: "", good: false });
    load().catch(() => {}); // no connection yet: sending from the old day is refused
  });

  let searchTimer = null;
  $("shSearch").addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(async () => {
      const q = $("shSearch").value.trim();
      const out = $("shResults");
      if (q.length < 2) {
        out.replaceChildren();
        return;
      }
      try {
        const d = await api("/api/shift/jobs?q=" + encodeURIComponent(q));
        if ($("shSearch").value.trim() !== q) return; // typed on meanwhile: a newer search draws the list
        const shown = new Set(data.jobs.map((j) => j.id));
        out.replaceChildren(
          ...d.jobs
            .filter((j) => !shown.has(j.id))
            .map((j) => {
              const b = el("button", { class: "hs-btn", type: "button", text: j.name + (j.clientName ? " · " + j.clientName : "") });
              b.addEventListener("click", async () => {
                added.push(j.id);
                saveAdded();
                $("shSearch").value = "";
                out.replaceChildren();
                await load();
                closeAdd();
                const last = $("shJobs").lastElementChild;
                if (last) last.scrollIntoView({ block: "center" });
              });
              return el("li", {}, b);
            })
        );
        if (!out.children.length) out.append(el("li", { class: "muted", text: "No other live jobs match." }));
        // The box goes to the top of the window, so what was found isn't behind the foot bar or the keyboard.
        $("shSearch").scrollIntoView({ block: "start" });
      } catch (e) {
        out.replaceChildren(el("li", { class: "sh-msg", text: e.message }));
      }
    }, 250);
  });

  let sending = false;
  $("shSendBtn").addEventListener("click", async () => {
    if (sending || !data) return;
    const need = needPhotos();
    if (need.length) {
      $("shSendMsg").textContent = `Add photos of ${need.map((j) => j.name).join(" and ")} first. A finished job needs them.`;
      const card = document.querySelector(`[data-job="${need[0].id}"]`);
      if (card) card.scrollIntoView({ block: "center" });
      return;
    }
    sending = true;
    $("shSendBtn").disabled = true;
    $("shSendMsg").textContent = "";
    try {
      const note = $("shNote").value;
      const jobStates = {};
      for (const j of data.jobs) if (stateOf(j.id)) jobStates[j.id] = stateOf(j.id);
      await api("/api/shift/report", { method: "POST", body: JSON.stringify({ date: data.date, note, jobIds: data.jobs.map((j) => j.id), jobStates }) });
      picks = {};
      savePicks();
      if ($("shNote").value === note) {
        noteTouched = false; // nothing typed while it was going
        $("shNoteSec").hidden = true;
        $("shNoteBtn").setAttribute("aria-expanded", "false");
      }
      await load();
    } catch (e) {
      // fetch() itself fails with a TypeError when there is no connection.
      if (e.status === 409) await load().catch(() => {}); // the page was from an earlier day
      $("shSendMsg").textContent = e instanceof TypeError ? "Not sent. Check your connection and try again." : e.message;
    } finally {
      sending = false;
      syncBar();
    }
  });

  load().catch((e) => {
    $("shStatus").textContent = e.message;
  });
})();
