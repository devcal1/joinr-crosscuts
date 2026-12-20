// Photos > To approve and Kept off search (docs/plans/photo-approval-plan.md): photos grouped by job and day,
// with Approve, Keep off and Delete on each. Tabs of the Photos page since 0.2.61; admin.js shows them, opens a
// photo's details and holds the counts. The tagging machine's address is on the Settings page.
// Uses shared.js (api, toast). Every piece of user or model text is set with textContent or value.
(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const page = window.photoAdmin;
  const { day, photosWord, splitTags, why } = page;
  const FROM = { shift: "End of shift", job: "Job page", invoice: "Invoice" };
  const INTRO = {
    approve: "Photos from End of shift, job pages and invoices. They already show on their job. Approve one to add it to photo search, which the showroom can see.",
    off: "A photo kept off search stays on its job. Approve it here to add it to photo search, which the showroom can see.",
  };
  const BATCH = 60; // cards go in this many at a time as you scroll
  const MAX_IDS = 500; // the most one request may name (routes/photoapproval.js)

  let view = "approve"; // the tab: "approve" or "off"
  let photos = [];
  let limit = BATCH;
  let loadSeq = 0;
  const cards = new Map(); // photo id -> { photo, root, tags, flag, wip }
  const groups = new Map(); // job and day -> { root, sub, all, grid, list }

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
  function say(text, kind) {
    $("paStatus").textContent = text;
    $("paStatus").className = "pa-status" + (kind ? " pa-" + kind : "");
  }
  const oops = (text) => toast(text, 6000); // the line at the top may be out of sight
  const from = (p) => [FROM[p.source], p.by].filter(Boolean).join(", ");

  function showTagging(t) {
    $("paTagging").textContent = [
      t.message,
      t.waiting ? photosWord(t.waiting) + " waiting for tags." + (t.message ? " You can still approve them." : "") : "",
    ].filter(Boolean).join(" ");
  }

  async function save(photo, changes) {
    const saved = await api("/api/photos/" + photo.id, { method: "PATCH", body: JSON.stringify(changes) });
    photo.tags = saved.tags;
    photo.wip = saved.wip;
    if (changes.tags !== undefined && photo.tagState) photo.tagState = "done";
  }

  function button(text, cls, run) {
    const b = el("button", { class: "hs-btn " + cls, type: "button", text });
    b.addEventListener("click", async () => {
      b.disabled = true;
      try {
        await run();
      } catch (e) {
        oops(why(e));
      } finally {
        b.disabled = false;
      }
    });
    return b;
  }

  // — decisions —
  // counts: {pending, offSearch} from the server, or null when it couldn't be asked.
  function gone(ids, counts) {
    const set = new Set(ids);
    photos = photos.filter((p) => !set.has(p.id));
    if (counts) page.setCounts(counts);
    draw();
  }
  async function decide(ids, review) {
    for (let i = 0; i < ids.length; i += MAX_IDS) {
      const some = ids.slice(i, i + MAX_IDS);
      const counts = await api("/api/photo-approval/review", { method: "POST", body: JSON.stringify({ ids: some, review }) });
      if (review === "approved") page.stale = true;
      gone(some, counts);
    }
    toast(photosWord(ids.length) + (review === "approved" ? " approved." : " kept off search."));
  }

  // — one photo —
  // What a card shows that can change under it: tags, Finished or WIP, and a tagging failure.
  function fill(c) {
    const p = c.photo;
    if (document.activeElement !== c.tags) c.tags.value = p.tags;
    for (const b of c.wip.children) b.setAttribute("aria-pressed", String((b.dataset.wip === "1") === p.wip));
    c.flag.replaceChildren();
    if (p.tagState === "failed") {
      c.flag.append("Couldn't suggest tags. ", button("Try again", "hs-btn-quiet", async () => {
        await api("/api/photo-approval/" + p.id + "/retry", { method: "POST", body: "{}" });
        p.tagState = "waiting";
        fill(c);
      }));
    }
    c.flag.hidden = p.tagState !== "failed";
  }

  function card(p) {
    const tags = el("textarea", { class: "hs-input", rows: "1", "aria-label": "Tags, separated by commas", placeholder: "Tags, separated by commas" });
    tags.value = p.tags;
    page.tagBox(tags);
    tags.addEventListener("change", async () => {
      try {
        await save(p, { tags: tags.value });
        fill(c);
      } catch (e) {
        oops("The tags weren't saved. " + why(e));
      }
    });
    const wip = el("div", { class: "p-two", role: "group", "aria-label": "Finished or WIP" },
      el("button", { type: "button", "data-wip": "0", text: "Finished" }), el("button", { type: "button", "data-wip": "1", text: "WIP" }));
    wip.addEventListener("click", async (ev) => {
      const b = ev.target.closest("button");
      if (!b || (b.dataset.wip === "1") === p.wip) return;
      try {
        await save(p, { wip: b.dataset.wip === "1" });
        fill(c);
      } catch (e) {
        oops("That wasn't saved. " + why(e));
      }
    });
    const open = el("button", { class: "pa-open", type: "button", "aria-label": "Open photo added " + day(p, true) }, el("img", { src: p.thumbUrl, alt: "", loading: "lazy" }));
    open.addEventListener("click", () => page.openDetails(p, view));
    const flag = el("p", { class: "pa-note" });
    const note = el("p", { class: "pa-note pa-from", text: from(p) });
    const root = el("article", { class: "pa-photo" }, open,
      el("div", { class: "pa-body" },
        p.onIssue ? el("p", { class: "pa-flag", text: "On a job issue" }) : null,
        note, flag, tags, wip,
        el("div", { class: "p-acts" },
          button("Approve", "hs-btn-primary", () => decide([p.id], "approved")),
          view === "approve" ? button("Keep off", "", () => decide([p.id], "off_search")) : null,
          button("Delete", "hs-btn-stop", () => page.deletePhoto(p, view)))));
    const c = { photo: p, root, tags, flag, wip, note };
    cards.set(p.id, c);
    fill(c);
    return c;
  }

  // — the groups —
  function group(key, p) {
    const g = { list: [], sub: el("span", { class: "pa-sub" }), grid: el("div", { class: "pa-grid" }) };
    g.all = button("", "hs-btn-primary", () => decide(g.list.map((x) => x.id), "approved"));
    g.root = el("section", { class: "pa-group" },
      el("div", { class: "pa-grouphead" },
        el("div", null, el("h2", null, p.jobId ? el("a", { href: "/job.html?id=" + p.jobId, text: p.jobName || "Job " + p.jobId }) : "Job photos"), g.sub),
        g.all),
      g.grid);
    groups.set(key, g);
    return g;
  }

  // Adds and removes only what differs, so tags being typed elsewhere on the page are never lost.
  function draw() {
    const lists = new Map();
    for (const p of photos) {
      const key = (p.jobId || 0) + "|" + day(p, true);
      if (!lists.has(key)) lists.set(key, []);
      lists.get(key).push(p);
    }
    const here = new Set(photos.map((p) => p.id));
    for (const [id, c] of cards) if (!here.has(id)) { c.root.remove(); cards.delete(id); }
    for (const [key, g] of groups) if (!lists.has(key)) { g.root.remove(); groups.delete(key); }

    let left = limit;
    for (const [key, list] of lists) {
      if (left <= 0) break;
      const g = groups.get(key) || group(key, list[0]);
      g.list = list;
      // Who added them and from where is said once, unless it differs within the group.
      const same = list.every((p) => from(p) === from(list[0]));
      g.sub.textContent = [day(list[0], true), photosWord(list.length), same ? from(list[0]) : ""].filter(Boolean).join(" · ");
      g.all.textContent = "Approve all " + list.length;
      g.all.hidden = list.length < 2;
      if (!g.root.parentNode) $("paGroups").append(g.root);
      for (const p of list.slice(0, left)) {
        const c = cards.get(p.id) || card(p);
        c.note.hidden = same || !from(p);
        if (c.root.parentNode !== g.grid) g.grid.append(c.root);
      }
      left -= list.length;
    }
    say(photos.length ? "" : view === "approve" ? "Nothing to approve." : "No photos are kept off search.");
    more.unobserve($("pa-more")); // observing again reports whether the end is still in view
    if (limit < photos.length) more.observe($("pa-more"));
  }
  const more = new IntersectionObserver((entries) => {
    if (!entries[entries.length - 1].isIntersecting) return;
    limit += BATCH;
    draw();
  }, { rootMargin: "1200px" });

  function clear() {
    photos = [];
    limit = BATCH;
    cards.clear();
    groups.clear();
    $("paGroups").replaceChildren();
    more.unobserve($("pa-more"));
  }

  async function show(tab) {
    const mine = ++loadSeq;
    view = tab;
    clear();
    $("tab-review").setAttribute("aria-label", tab === "approve" ? "Photos to approve" : "Photos kept off search");
    $("paIntro").textContent = INTRO[tab];
    $("paTagging").textContent = "";
    say("Loading…");
    try {
      const r = await ask();
      if (mine !== loadSeq) return;
      photos = r.photos;
      page.setCounts(r);
      showTagging(r.tagging);
      draw();
    } catch (e) {
      if (mine === loadSeq) say(why(e), "err");
    }
  }
  const ask = () => api("/api/photo-approval?view=" + (view === "approve" ? "pending" : "off_search"));

  // A photo was changed in its details: its card, and its group if the job changed.
  function refresh() {
    groups.clear();
    $("paGroups").replaceChildren();
    for (const c of cards.values()) fill(c);
    draw();
  }

  // While photos wait for tags, fill them in as they arrive. A box being typed in is left alone.
  async function refreshTags() {
    if (document.hidden || $("tab-review").hidden || !photos.some((p) => p.tagState === "waiting")) return;
    const mine = loadSeq;
    const r = await ask();
    if (mine !== loadSeq) return;
    showTagging(r.tagging);
    const fresh = new Map(r.photos.map((p) => [p.id, p]));
    for (const p of photos) {
      const now = fresh.get(p.id);
      const c = cards.get(p.id);
      if (!now || p.tagState !== "waiting" || now.tagState === "waiting") continue;
      if (c && (document.activeElement === c.tags || splitTags(c.tags.value).join(", ") !== p.tags)) continue;
      p.tags = now.tags;
      p.tagState = now.tagState;
      if (c) fill(c);
    }
  }
  setInterval(() => refreshTags().catch(() => {}), 20000);

  page.review = { show, refresh, decide, gone, from };
})();
