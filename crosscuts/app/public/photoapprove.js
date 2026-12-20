// Photos > To approve (0.2.57, docs/plans/photo-approval-plan.md): photos grouped by job and day, with
// Approve, Keep off search and Delete, and the tagging machine's settings for admins. Uses shared.js
// (api). Every piece of user or model text is set with textContent or value.
(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const FROM = { shift: "End of shift", job: "Job page", invoice: "Invoice" };
  let view = "pending";
  let photos = [];
  const tiles = new Map(); // photo id -> { photo, root, tags, note }
  let loadSeq = 0;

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
  function say(text, kind) {
    $("paStatus").textContent = text;
    $("paStatus").className = "pa-status" + (kind ? " pa-" + kind : "");
  }
  // created_at is "YYYY-MM-DD HH:MM:SS" in UTC.
  const day = (p) =>
    new Date(p.createdAt.replace(" ", "T") + "Z").toLocaleDateString("en-AU", { timeZone: "Australia/Sydney", weekday: "short", day: "numeric", month: "short", year: "numeric" });
  const plural = (n) => n + (n === 1 ? " photo" : " photos");

  function showCount(n) {
    document.dispatchEvent(new CustomEvent("cc:photo-count", { detail: n }));
  }
  function showTagging(t) {
    $("paTagging").textContent =
      t.state === "off" || t.state === "offline"
        ? t.message + (t.waiting ? " " + plural(t.waiting) + " waiting for tags. You can still approve them." : "")
        : t.waiting ? plural(t.waiting) + " waiting for tags." : "";
  }

  async function save(photo, changes) {
    const saved = await api("/api/photos/" + photo.id, { method: "PATCH", body: JSON.stringify(changes) });
    photo.tags = saved.tags;
    photo.wip = saved.wip;
    if (changes.tags !== undefined && photo.tagState) photo.tagState = "done";
  }

  function drawNote(t) {
    const p = t.photo;
    t.note.replaceChildren();
    if (p.tagState === "waiting") t.note.append("Waiting for tags.");
    if (p.tagState === "failed") {
      const again = el("button", { class: "hs-btn hs-btn-quiet", type: "button", text: "Try again" });
      again.addEventListener("click", guarded(async () => {
        await api("/api/photo-approval/" + p.id + "/retry", { method: "POST", body: "{}" });
        p.tagState = "waiting";
        drawNote(t);
      }));
      t.note.append("Couldn't suggest tags. ", again);
    }
    t.note.hidden = !t.note.childNodes.length;
  }

  function button(text, cls, run) {
    const b = el("button", { class: "hs-btn " + cls, type: "button", text });
    b.addEventListener("click", async () => {
      b.disabled = true;
      try {
        await run();
      } catch (e) {
        say(e.message, "err");
      } finally {
        b.disabled = false;
      }
    });
    return b;
  }

  function gone(ids, n) {
    const set = new Set(ids);
    photos = photos.filter((p) => !set.has(p.id));
    showCount(n);
    render();
  }
  async function review(ids, to, done) {
    const r = await api("/api/photo-approval/review", { method: "POST", body: JSON.stringify({ ids, review: to }) });
    gone(ids, r.pending);
    say(plural(ids.length) + " " + done, "ok");
  }
  async function remove(p) {
    const extra = p.onIssue ? " It is also on a job issue, and will disappear from there." : "";
    if (!confirm("Delete this photo from Crosscuts, including its job? This can't be undone." + extra)) return;
    await api("/api/photos/" + p.id, { method: "DELETE" });
    gone([p.id], (await api("/api/photo-approval/count")).pending);
    say("1 photo deleted.", "ok");
  }

  function tile(p) {
    const tags = el("textarea", { class: "hs-input", "aria-label": "Tags, separated by commas", placeholder: "Tags, separated by commas", rows: "3" });
    tags.value = p.tags;
    tags.addEventListener("change", async () => {
      try {
        await save(p, { tags: tags.value });
        tags.value = p.tags;
        drawNote(t);
      } catch (e) {
        say("The tags weren't saved: " + e.message, "err");
      }
    });
    const wip = el("select", { class: "hs-input", "aria-label": "Finished or WIP" }, el("option", { value: "1", text: "WIP" }), el("option", { value: "0", text: "Finished" }));
    wip.value = p.wip ? "1" : "0";
    wip.addEventListener("change", async () => {
      try {
        await save(p, { wip: wip.value === "1" });
      } catch (e) {
        say("That wasn't saved: " + e.message, "err");
      }
      wip.value = p.wip ? "1" : "0";
    });
    const note = el("p", { class: "pa-note" });
    const actions = el("div", { class: "pa-actions" }, button("Approve", "hs-btn-primary", () => review([p.id], "approved", "approved.")));
    if (view === "pending") actions.append(button("Keep off search", "", () => review([p.id], "off_search", "kept off search.")));
    actions.append(button("Delete", "hs-btn-stop", () => remove(p)));
    const root = el("article", { class: "pa-photo" },
      el("a", { href: p.url, target: "_blank", rel: "noopener", title: "Open the full photo" }, el("img", { src: p.thumbUrl, alt: "Photo added " + day(p), loading: "lazy" })),
      el("div", { class: "pa-body" },
        tags, note, wip,
        el("p", { class: "pa-note", text: [FROM[p.source], p.by, p.onIssue ? "on a job issue" : ""].filter(Boolean).join(", ") }),
        actions));
    const t = { photo: p, root, tags, note };
    tiles.set(p.id, t);
    drawNote(t);
    return root;
  }

  function render() {
    // Tiles are kept between draws, so tags being typed elsewhere on the page are never lost.
    const groups = new Map();
    for (const p of photos) {
      const key = (p.jobId || 0) + "|" + day(p);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(p);
    }
    for (const id of [...tiles.keys()]) if (!photos.some((p) => p.id === id)) tiles.delete(id);
    $("paGroups").replaceChildren(...[...groups.values()].map((list) => {
      const p = list[0];
      const title = el("h2", null, p.jobId ? el("a", { href: "/job.html?id=" + p.jobId, text: p.jobName || "Job " + p.jobId }) : "Job photos");
      const all = button("Approve all " + list.length, "", () => review(list.map((x) => x.id), "approved", "approved."));
      return el("section", { class: "pa-group" },
        el("div", { class: "pa-grouphead" }, el("div", null, title, el("span", { class: "pa-sub", text: day(p) + ", " + plural(list.length) })), list.length > 1 ? all : null),
        el("div", { class: "pa-grid" }, ...list.map((x) => (tiles.has(x.id) ? tiles.get(x.id).root : tile(x)))));
    }));
    if (!photos.length) $("paGroups").append(el("p", { class: "pa-intro", text: view === "pending" ? "Nothing to approve." : "No photos are kept off search." }));
  }

  async function load() {
    const mine = ++loadSeq;
    const r = await api("/api/photo-approval?view=" + view);
    if (mine !== loadSeq) return;
    tiles.clear();
    photos = r.photos;
    showCount(r.pending);
    showTagging(r.tagging);
    render();
  }

  // While photos wait for tags, fill them in as they arrive. A box being typed in is left alone.
  async function refreshTags() {
    if (document.hidden || !photos.some((p) => p.tagState === "waiting")) return;
    const mine = loadSeq;
    const r = await api("/api/photo-approval?view=" + view);
    if (mine !== loadSeq) return;
    showTagging(r.tagging);
    for (const fresh of r.photos) {
      const t = tiles.get(fresh.id);
      if (!t || t.photo.tagState !== "waiting" || fresh.tagState === "waiting") continue;
      if (document.activeElement === t.tags || t.tags.value !== t.photo.tags) continue;
      t.photo.tags = t.tags.value = fresh.tags;
      t.photo.tagState = fresh.tagState;
      drawNote(t);
    }
  }
  setInterval(() => refreshTags().catch(() => {}), 20000);

  for (const b of document.querySelectorAll(".pa-views button")) {
    b.addEventListener("click", async () => {
      view = b.dataset.view;
      for (const x of document.querySelectorAll(".pa-views button")) x.setAttribute("aria-pressed", x === b ? "true" : "false");
      say("");
      try {
        await load();
      } catch (e) {
        say(e.message, "err");
      }
    });
  }

  $("paForm").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const out = $("paSaved");
    $("paSave").disabled = true;
    out.className = "pa-status";
    out.textContent = "Testing...";
    try {
      const r = await api("/api/photo-approval/settings", { method: "PUT", body: JSON.stringify({ url: $("paUrl").value.trim() || null, model: $("paModel").value.trim() }) });
      $("paUrl").value = r.url || "";
      out.textContent = "Saved. " + r.message;
      out.classList.add(r.ok ? "pa-ok" : "pa-err");
    } catch (e) {
      out.textContent = e.message;
      out.classList.add("pa-err");
    } finally {
      $("paSave").disabled = false;
    }
  });

  (async () => {
    try {
      await (window.cc && window.cc.ready);
      await load();
      say("");
      if (window.cc && window.cc.can("users.admin")) {
        const s = await api("/api/photo-approval/settings");
        $("paUrl").value = s.url || "";
        $("paModel").value = s.model;
        $("paSettings").hidden = false;
        $("paSettings").open = !s.url;
      }
    } catch (e) {
      say(e.message, "err");
    }
  })();
})();
