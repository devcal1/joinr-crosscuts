// Photos, for people with photos.admin (admin.html, sent at /search.html): the tabs, Select and its changes to
// many photos, one photo's details, and Add photos. search.js draws the Library's grid, the same one the
// showroom has, and calls the functions in window.photoAdmin; photoapprove.js draws the other two tabs.
// Uses shared.js (api, toast). Every piece of user text is set with textContent or value.
(function () {
  "use strict";
  // Logged out (or locked) mid-session: go to the login page instead of showing an error.
  // The promise never resolves because the page is navigating away. For uploads; the rest uses api().
  async function authFetch(url, options) {
    const res = await fetch(url, options);
    if (res.status === 401 && !location.pathname.startsWith("/login.html")) {
      const body = await res.clone().json().catch(() => ({}));
      const next = encodeURIComponent(location.pathname + location.search);
      location.href = (body.locked ? "/login.html?locked=1&next=" : "/login.html?next=") + next;
      return new Promise(() => {});
    }
    return res;
  }

  const $ = (id) => document.getElementById(id);
  const RECENT_DAYS = 180;
  // "lead" is retired but old rows may hold it; they count as quoted, so still open.
  const OPEN_STAGES = new Set(["lead", "quoted", "won", "design_ordering", "ready_to_cut", "on_board"]);

  let canJobs = false; // jobs.view: the job picker, link and filter exist only for holders
  let jobsList = []; // [{id, name}] open and recently finished jobs, for the pickers

  const num = (n) => n.toLocaleString("en-AU");
  const photosWord = (n) => num(n) + (n === 1 ? " photo" : " photos");
  const why = (e) => (e instanceof TypeError ? "Couldn't reach Crosscuts." : e.message);
  const send = (method, path, body) => api(path, { method, body: JSON.stringify(body) });
  function say(el, message, kind) {
    el.textContent = message;
    el.className = "status" + (kind ? " " + kind : "");
  }
  // created_at is "YYYY-MM-DD HH:MM:SS" in UTC.
  const DAY = { timeZone: "Australia/Sydney", day: "numeric", month: "short", year: "numeric" };
  const plainDay = new Intl.DateTimeFormat("en-AU", DAY);
  const weekDay = new Intl.DateTimeFormat("en-AU", { ...DAY, weekday: "short" });
  const day = (p, weekday) => (weekday ? weekDay : plainDay).format(new Date(p.createdAt.replace(" ", "T") + "Z")).replace(",", "");

  // The same rule as lib/tags.js splitTags (the server applies it again on save).
  function splitTags(value) {
    const seen = new Set();
    const out = [];
    for (const raw of String(value || "").split(",")) {
      const t = raw.trim().toLowerCase();
      if (t && !seen.has(t)) {
        seen.add(t);
        out.push(t);
      }
    }
    return out;
  }

  function withAppendedTags(existingValue, tagsToAdd) {
    // Normalize additions through the same splitter as the existing value, so
    // a suggestion like "matte black, brass hardware" can't defeat the dedupe
    // or smuggle a comma into a single tag.
    tagsToAdd = tagsToAdd.flatMap((t) => splitTags(t));
    const existing = splitTags(existingValue);
    const existingLower = new Set(existing.map((t) => t.toLowerCase()));
    for (const t of tagsToAdd) {
      if (!existingLower.has(t.toLowerCase())) {
        existing.push(t);
        existingLower.add(t.toLowerCase());
      }
    }
    return existing.join(", ");
  }

  // — what search.js asks for —
  let jobFilter = "all"; // "all", "none" or a job id as a string
  const ticked = new Set(); // ids selected for a change to many at once
  let matching = []; // the Library photos that match its filters, whether drawn yet or not
  const page = (window.photoAdmin = {
    grid: null, // search.js: photos(), use(photos, keepPlace), load()
    review: null, // photoapprove.js: show(tab), refresh(), decide(ids, review), gone(ids, counts)
    stale: false, // a photo was approved since the Library was loaded
    // Which photos the Library holds for the job chosen.
    keep: (p) => jobFilter === "all" || (jobFilter === "none" ? p.jobId == null : p.jobId === Number(jobFilter)),
    loaded(photos) {
      $("n-library").textContent = num(photos.length);
      fillJobFilter(photos);
    },
    // Ticks go whenever the filters change, so nothing out of sight is ever changed. After a change to many
    // (keepPlace) they stay on the photos that still show.
    shown(photos, keepPlace) {
      matching = photos;
      if (keepPlace) {
        const ids = new Set(photos.map((p) => p.id));
        for (const id of [...ticked]) if (!ids.has(id)) ticked.delete(id);
      } else {
        ticked.clear();
        if (!changing) say($("sel-status"), "");
      }
      drawBar();
    },
    tile(photo, tile) {
      tile.dataset.id = photo.id;
      if (!photo.tags) tile.append(Object.assign(document.createElement("span"), { className: "tile-cap", textContent: "No tags yet" }));
      markTile(tile);
    },
    open(photo, tile) {
      if (!selecting) return openDetails(photo, "library");
      if (ticked.has(photo.id)) ticked.delete(photo.id);
      else ticked.add(photo.id);
      say($("sel-status"), "");
      markTile(tile);
      drawBar();
    },
    openDetails,
    setCounts,
    splitTags,
    day,
    photosWord,
    why,
  });

  // — tabs —
  let tab = "library";
  const tabFromAddress = () => ({ "#approve": "approve", "#off": "off" })[location.hash] || "library";

  function drawTab() {
    for (const b of $("p-tabs").children) b.setAttribute("aria-pressed", String(b.dataset.tab === tab));
    $("tab-library").hidden = tab !== "library";
    $("tab-review").hidden = tab === "library";
    $("sel-start").hidden = $("add-open").hidden = tab !== "library";
  }
  function showTab(name) {
    tab = name;
    setSelecting(false);
    drawTab();
    window.scrollTo(0, 0);
    if (tab !== "library") page.review.show(tab);
    else if (page.stale) {
      page.stale = false;
      page.grid.load();
    }
  }
  $("p-tabs").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b || b.dataset.tab === tab) return;
    history.replaceState(null, "", location.pathname + location.search + (b.dataset.tab === "library" ? "" : "#" + b.dataset.tab));
    showTab(b.dataset.tab);
  });
  addEventListener("hashchange", () => {
    if (tabFromAddress() !== tab) showTab(tabFromAddress());
  });

  // {pending, offSearch} from the server. The menu shows the first one too (shell.js).
  function setCounts(c) {
    $("n-approve").textContent = num(c.pending);
    $("n-approve").classList.toggle("p-attn", c.pending > 0);
    $("n-off").textContent = num(c.offSearch);
    document.dispatchEvent(new CustomEvent("cc:photo-count", { detail: c.pending }));
  }

  // — jobs —
  function fillJobOptions(select, currentId, currentName) {
    select.innerHTML = "";
    const none = document.createElement("option");
    none.value = "";
    none.textContent = "No job";
    select.appendChild(none);
    let seen = currentId == null;
    for (const job of jobsList) {
      const opt = document.createElement("option");
      opt.value = String(job.id);
      opt.textContent = job.name;
      select.appendChild(opt);
      if (job.id === currentId) seen = true;
    }
    if (!seen) {
      // A photo linked to an older job still shows it.
      const opt = document.createElement("option");
      opt.value = String(currentId);
      opt.textContent = currentName || "Job " + currentId;
      select.appendChild(opt);
    }
    select.value = currentId == null ? "" : String(currentId);
  }

  async function loadJobs() {
    const cutoff = Date.now() - RECENT_DAYS * 24 * 60 * 60 * 1000;
    try {
      jobsList = (await api("/api/job-records?archived=0"))
        .filter((j) => {
          if (OPEN_STAGES.has(j.stage)) return true;
          if (j.stage === "complete" || j.stage === "invoiced") {
            const at = Date.parse(j.stageChangedAt);
            return Number.isFinite(at) && at >= cutoff;
          }
          return false; // lost, archived and older jobs are left out
        })
        .map((j) => ({ id: j.id, name: j.name }));
    } catch {
      toast("Couldn't load the job list.", 5000);
    }
    fillJobOptions($("job-id"), null);
  }

  // The job filter lists each job that has photos, plus All and the ones with no job. A job whose photos
  // are all gone can't stay chosen.
  function fillJobFilter(photos) {
    const byId = new Map();
    for (const p of photos) if (p.jobId != null) byId.set(p.jobId, p.jobName || "Job " + p.jobId);
    const jobs = [...byId].sort((a, b) => a[1].localeCompare(b[1], undefined, { sensitivity: "base" }));
    if (jobFilter !== "all" && jobFilter !== "none" && !byId.has(Number(jobFilter))) jobFilter = "all";
    $("job-filter").replaceChildren(...[["all", "All jobs"], ["none", "Not linked to a job"], ...jobs].map(([value, label]) => new Option(label, value)));
    $("job-filter").value = jobFilter;
  }
  $("job-filter").addEventListener("change", () => {
    jobFilter = $("job-filter").value;
    page.grid.use(page.grid.photos());
  });

  // — Select: change many photos at once —
  const BULK_SIZE = 500; // MAX_BULK in routes/photos.js: more than this go in batches
  const selBar = $("sel-bar");
  const selActions = $("sel-actions");
  const selTagForm = $("sel-tag-form");
  const selTagInput = $("sel-tag-input");
  const selJobForm = $("sel-job-form");
  const selJobSelect = $("sel-job-select");
  const selStatus = $("sel-status");
  let selecting = false;
  let selForm = null; // the open form in the bar (tag or job), or null for the buttons
  let changing = false;

  function markTile(tile) {
    const on = selecting && ticked.has(Number(tile.dataset.id));
    let box = tile.querySelector(".p-tick");
    if (!selecting) {
      if (box) box.remove();
      tile.removeAttribute("role");
      tile.removeAttribute("aria-checked");
    } else {
      if (!box) {
        box = document.createElement("input");
        box.type = "checkbox";
        box.className = "p-tick";
        box.tabIndex = -1;
        box.setAttribute("aria-hidden", "true"); // the tile itself is the tick box for the keyboard and screen readers
        tile.append(box);
      }
      box.checked = on;
      tile.setAttribute("role", "checkbox");
      tile.setAttribute("aria-checked", String(on));
    }
    tile.classList.toggle("p-on", on);
  }
  const markTiles = () => document.querySelectorAll("#grid .tile").forEach(markTile);

  function drawBar() {
    if (ticked.size === 0) selForm = null;
    selBar.hidden = !selecting;
    $("sel-count").textContent = num(ticked.size) + " selected";
    selActions.hidden = selForm !== null;
    selTagForm.hidden = selForm !== selTagForm;
    selJobForm.hidden = selForm !== selJobForm;
    for (const el of selBar.querySelectorAll("button, input, select")) el.disabled = changing;
    if (changing) return;
    for (const b of selActions.children) b.disabled = ticked.size === 0;
    $("sel-clear").disabled = ticked.size === 0;
    $("select-all").disabled = matching.length === 0 || ticked.size === matching.length;
  }

  function setSelecting(on) {
    selecting = on;
    ticked.clear();
    selForm = null;
    say(selStatus, "");
    $("sel-start").setAttribute("aria-pressed", String(on));
    $("sel-start").textContent = on ? "Stop selecting" : "Select";
    markTiles();
    drawBar();
  }

  $("sel-start").addEventListener("click", () => setSelecting(!selecting));
  $("sel-done").addEventListener("click", () => {
    setSelecting(false);
    $("sel-start").focus({ preventScroll: true });
  });
  $("select-all").addEventListener("click", () => {
    for (const p of matching) ticked.add(p.id);
    say(selStatus, "");
    markTiles();
    drawBar();
  });
  $("sel-clear").addEventListener("click", () => {
    ticked.clear();
    say(selStatus, "");
    markTiles();
    drawBar();
    $("select-all").focus({ preventScroll: true });
  });

  // Sends a change for every ticked photo, up to 500 at a time. sendBatch(ids) returns how many it changed. If
  // a batch fails, the ones already done lose their tick and the rest keep it, so the same button carries on.
  async function changeTicked(sendBatch, doneWords, leaves) {
    if (changing || ticked.size === 0) return;
    const ids = [...ticked];
    const left = new Set(); // photos no longer in the Library
    let done = 0;
    let changed = 0;
    let error = null;
    changing = true;
    const held = [document.querySelector(".p-head"), $("tab-library")]; // filters and tiles hold still until it finishes
    for (const el of held) el.inert = true;
    say(selStatus, "Saving " + photosWord(ids.length) + "…");
    drawBar();
    while (done < ids.length) {
      const batch = ids.slice(done, done + BULK_SIZE);
      try {
        changed += await sendBatch(batch);
      } catch (e) {
        error = why(e);
        break;
      }
      done += batch.length;
      if (leaves) for (const id of batch) left.add(id);
      if (done < ids.length) say(selStatus, "Saved " + num(done) + " of " + num(ids.length) + "…");
    }
    changing = false;
    for (const el of held) el.inert = false;
    if (error) {
      for (const id of ids.slice(0, done)) ticked.delete(id);
      say(selStatus, done ? num(done) + " of " + num(ids.length) + " done, then it stopped. " + error + " The rest are still selected." : error, "error");
    } else {
      const same = leaves ? 0 : ids.length - changed;
      say(selStatus, photosWord(leaves ? ids.length : changed) + " " + doneWords + (same ? ", " + num(same) + " already " + (same === 1 ? "was" : "were") : "") + ".", "ok");
      selForm = null;
    }
    if (done) page.grid.use(page.grid.photos().filter((p) => !left.has(p.id)), true);
    else drawBar();
    // The buttons were off while it ran, which drops the focus.
    if (document.activeElement === document.body) $("sel-done").focus({ preventScroll: true });
  }

  const setTicked = (set, doneWords) =>
    changeTicked(async (ids) => {
      const r = await send("POST", "/api/photos/bulk", { ids, set });
      const saved = new Map(r.photos.map((p) => [p.id, p]));
      for (const p of page.grid.photos()) if (saved.has(p.id)) Object.assign(p, saved.get(p.id));
      return r.changed;
    }, doneWords);

  function openSelForm(form, field) {
    selForm = form;
    say(selStatus, "");
    drawBar();
    field.focus();
  }

  $("sel-finished").addEventListener("click", () => setTicked({ wip: false }, "marked Finished"));
  $("sel-wip").addEventListener("click", () => setTicked({ wip: true }, "marked WIP"));

  $("sel-tag").addEventListener("click", () => {
    const tags = new Set(page.grid.photos().flatMap((p) => splitTags(p.tags)));
    $("sel-tag-list").replaceChildren(...[...tags].sort().map((t) => new Option("", t)));
    selTagInput.value = "";
    openSelForm(selTagForm, selTagInput);
  });
  selTagForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const tags = splitTags(selTagInput.value).join(", ");
    if (!tags) {
      say(selStatus, "Type a tag first.", "error");
      selTagInput.focus();
      return;
    }
    setTicked({ addTag: tags }, "tagged " + tags);
  });

  $("sel-job").addEventListener("click", () => {
    fillJobOptions(selJobSelect, null);
    selJobSelect.options[0].textContent = "No job (remove the link)";
    const pick = new Option("Choose a job", "pick");
    pick.disabled = true;
    selJobSelect.prepend(pick);
    selJobSelect.value = "pick";
    openSelForm(selJobForm, selJobSelect);
  });
  selJobForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const value = selJobSelect.value;
    if (value === "pick") {
      say(selStatus, "Choose a job first.", "error");
      selJobSelect.focus();
      return;
    }
    if (value === "") setTicked({ jobId: null }, "unlinked");
    else setTicked({ jobId: Number(value) }, "linked to " + selJobSelect.selectedOptions[0].textContent);
  });
  for (const back of selBar.querySelectorAll("[data-sel-back]")) {
    back.addEventListener("click", () => {
      const opener = selForm === selTagForm ? $("sel-tag") : $("sel-job");
      selForm = null;
      say(selStatus, "");
      drawBar();
      opener.focus();
    });
  }

  $("sel-off").addEventListener("click", () =>
    changeTicked(async (ids) => {
      setCounts(await send("POST", "/api/photo-approval/review", { ids, review: "off_search" }));
      return ids.length;
    }, "kept off search", true)
  );
  $("sel-delete").addEventListener("click", () => {
    const n = ticked.size;
    const onJobs = page.grid.photos().some((p) => ticked.has(p.id) && p.jobId != null);
    const ask = n === 1 ? "Delete 1 photo from Crosscuts" + (onJobs ? ", including its job?" : "?") : "Delete " + num(n) + " photos from Crosscuts" + (onJobs ? ", including from their jobs?" : "?");
    if (!confirm(ask + " This can't be undone.")) return;
    changeTicked(async (ids) => (await send("POST", "/api/photos/bulk-delete", { ids })).deleted, "deleted", true);
  });

  // — one photo's details —
  const dlg = $("photo-dlg");
  const tagsBox = $("d-tags");
  const dStatus = $("d-status");
  let at = null; // {photo, from, changed, failed}: the photo that is open, and the tab it was opened on
  let saving = Promise.resolve(); // one save at a time

  function openDetails(photo, from) {
    at = { photo, from, changed: false, failed: null };
    $("d-img").src = photo.url;
    $("d-img").alt = photo.tags || "Job photo";
    $("d-full").href = photo.url;
    tagsBox.value = photo.tags;
    $("d-chips").replaceChildren();
    say(dStatus, "");
    drawWip();
    if (canJobs) {
      fillJobOptions($("d-job"), photo.jobId, photo.jobName);
      drawJobLink();
    }
    const meta = from === "library" ? ["Uploaded " + day(photo)] : [page.review.from(photo), day(photo, true), photo.onIssue ? "on a job issue" : ""];
    $("d-meta").textContent = meta.filter(Boolean).join(", ");
    $("d-review").hidden = from === "library";
    $("d-off").hidden = from === "off";
    dlg.showModal();
    $("d-close").focus();
  }

  function drawWip() {
    for (const b of $("d-wip").children) b.setAttribute("aria-pressed", String((b.dataset.wip === "1") === at.photo.wip));
  }
  function drawJobLink() {
    const p = at.photo;
    $("d-job-link").hidden = p.jobId == null;
    $("d-job-link").href = "/job.html?id=" + p.jobId;
    $("d-job-link").textContent = p.jobId == null ? "" : "Open " + (p.jobName || "Job " + p.jobId);
  }

  // PATCH /api/photos/:id, after any save still going, then the photo as the server kept it.
  function save(changes) {
    const mine = at;
    const job = saving.then(async () => {
      const saved = await send("PATCH", "/api/photos/" + mine.photo.id, changes);
      mine.changed = true;
      mine.photo.tags = saved.tags;
      mine.photo.wip = saved.wip;
      if ("jobId" in saved) Object.assign(mine.photo, { jobId: saved.jobId, jobName: saved.jobName });
      if (changes.tags !== undefined && mine.photo.tagState) mine.photo.tagState = "done";
    });
    saving = job.catch(() => {});
    return job;
  }
  // A tag box grows with its tags (admin.css). Enter saves, as in a one-line box, and a pasted line break is a comma.
  function tagBox(box) {
    box.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || e.isComposing) return;
      e.preventDefault();
      box.blur();
    });
    box.addEventListener("input", () => {
      if (box.value.includes("\n")) box.value = box.value.replace(/\s*\n\s*/g, ", ");
    });
  }
  page.tagBox = tagBox;
  tagBox(tagsBox);

  // True when the tags typed are saved (or there was nothing to save).
  async function saveTags() {
    const mine = at;
    const typed = tagsBox.value;
    if (!mine) return true;
    if (splitTags(typed).join(", ") === mine.photo.tags) return true;
    try {
      await save({ tags: typed });
      if (at === mine && tagsBox.value === typed) {
        tagsBox.value = mine.photo.tags;
        say(dStatus, "Tags saved.", "ok");
      }
      return true;
    } catch (e) {
      mine.failed = typed;
      if (at === mine) say(dStatus, "The tags weren't saved. " + why(e), "error");
      return false;
    }
  }
  tagsBox.addEventListener("change", saveTags);

  // Closing saves what was typed. If that fails the photo stays open; a second Close leaves the tags as they were.
  async function closeDetails() {
    const mine = at;
    if (!mine) return;
    if (tagsBox.value !== mine.failed && !(await saveTags())) return;
    await saving;
    if (at === mine) dlg.close();
  }
  dlg.addEventListener("close", () => {
    const was = at;
    at = null;
    $("d-img").removeAttribute("src");
    if (!was || !was.changed) return;
    if (was.from === "library") page.grid.use(page.grid.photos(), true);
    else page.review.refresh();
  });
  dlg.addEventListener("cancel", (e) => {
    e.preventDefault();
    closeDetails();
  });
  dlg.addEventListener("click", (e) => {
    if (e.target === dlg) closeDetails();
  });
  $("d-close").addEventListener("click", closeDetails);

  $("d-wip").addEventListener("click", async (e) => {
    const b = e.target.closest("button");
    if (!b || (b.dataset.wip === "1") === at.photo.wip) return;
    const mine = at;
    try {
      await save({ wip: b.dataset.wip === "1" });
      if (at === mine) drawWip();
    } catch (err) {
      if (at === mine) say(dStatus, "That wasn't saved. " + why(err), "error");
    }
  });
  $("d-job").addEventListener("change", async () => {
    const mine = at;
    const p = mine.photo;
    const value = $("d-job").value;
    try {
      await save({ jobId: value === "" ? null : Number(value) });
      if (at === mine) say(dStatus, "Job saved.", "ok");
    } catch (err) {
      if (at !== mine) return;
      fillJobOptions($("d-job"), p.jobId, p.jobName);
      say(dStatus, "The job wasn't saved. " + why(err), "error");
    }
    if (at === mine) drawJobLink();
  });

  // Runs a button of the dialog's that ends with the photo leaving its tab.
  function leaving(id, run) {
    $(id).addEventListener("click", async () => {
      const mine = at;
      $(id).disabled = true;
      try {
        if (await run(mine)) {
          mine.changed = false; // run() has already redrawn the tab
          if (at === mine) dlg.close();
        }
      } catch (e) {
        if (at === mine) say(dStatus, why(e), "error");
      } finally {
        $(id).disabled = false;
      }
    });
  }
  const decide = (to) => async (mine) => {
    if (!(await saveTags())) return false;
    await saving;
    await page.review.decide([mine.photo.id], to);
    return true;
  };
  leaving("d-approve", decide("approved"));
  leaving("d-off", decide("off_search"));
  leaving("d-delete", (mine) => deletePhoto(mine.photo, mine.from));

  // Asks, deletes one photo for good, and takes it off its tab. False when the person said no.
  async function deletePhoto(p, from) {
    const extra = p.onIssue ? " It is also on a job issue, and will disappear from there." : "";
    if (!confirm("Delete this photo from Crosscuts" + (p.jobId ? ", including its job" : "") + "? This can't be undone." + extra)) return false;
    await api("/api/photos/" + p.id, { method: "DELETE" });
    if (from === "library") page.grid.use(page.grid.photos().filter((x) => x !== p), true);
    else page.review.gone([p.id], await api("/api/photo-approval/count").catch(() => null));
    toast("1 photo deleted.");
    return true;
  }
  page.deletePhoto = deletePhoto;

  // — tag suggestions —
  async function suggestTagsForFile(file) {
    const formData = new FormData();
    formData.append("photo", file);
    const res = await authFetch("/api/suggest-tags", { method: "POST", body: formData });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(body.error || "Failed to get suggestions");
      err.code = body.code;
      throw err;
    }
    return body.tags || [];
  }

  async function fetchPhotoAsFile(url) {
    const res = await authFetch(url);
    if (!res.ok) throw new Error("Couldn't load the photo");
    const blob = await res.blob();
    return new File([blob], "photo", { type: blob.type || "image/webp" });
  }

  // Run fn over items with at most `limit` in flight, returning
  // Promise.allSettled-shaped results in input order.
  async function mapWithLimit(items, limit, fn) {
    const results = new Array(items.length);
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (next < items.length) {
          const i = next++;
          try {
            results[i] = { status: "fulfilled", value: await fn(items[i]) };
          } catch (reason) {
            results[i] = { status: "rejected", reason };
          }
        }
      })
    );
    return results;
  }

  function suggestionErrorMessage(err) {
    if (err.code === "NOT_CONFIGURED") {
      return "Tag suggestions aren't set up yet — see the README for how to add a free Gemini API key.";
    }
    return err.message || "Couldn't get suggestions for this photo.";
  }

  // A suggested-tag chip: clicking it runs onPick(tag) and removes itself on
  // success, leaving the chip in place on failure (onPick says what went wrong).
  function makeTagChip(tag, onPick) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "tag-chip hs-pill";
    chip.textContent = tag;
    chip.addEventListener("click", async () => {
      try {
        await onPick(tag);
        chip.remove();
      } catch {
        // still there to try again
      }
    });
    return chip;
  }

  function formatUploadFailures(failed) {
    return failed.map((f) => `${f.filename} (${f.error})`).join("; ");
  }

  $("d-suggest").addEventListener("click", async () => {
    const mine = at;
    const btn = $("d-suggest");
    btn.disabled = true;
    btn.textContent = "Suggesting…";
    $("d-chips").replaceChildren();
    try {
      // The 700px thumb, not the original: plenty for tagging, and a full
      // 20MB+ DSLR original base64-expands past Gemini's inline size cap.
      const tags = await suggestTagsForFile(await fetchPhotoAsFile(mine.photo.thumbUrl));
      if (at !== mine) return;
      say(dStatus, tags.length ? "" : "No suggestions for this photo.", "error");
      for (const tag of tags) {
        $("d-chips").append(makeTagChip(tag, async (t) => {
          tagsBox.value = withAppendedTags(tagsBox.value, [t]);
          if (!(await saveTags())) throw new Error("not saved");
        }));
      }
    } catch (err) {
      if (at === mine) say(dStatus, suggestionErrorMessage(err), "error");
    } finally {
      btn.disabled = false;
      btn.textContent = "Suggest tags";
    }
  });

  // — Add photos —
  const addDlg = $("add-dlg");
  const form = $("upload-form");
  const filesInput = $("files");
  const tagsInput = $("tags");
  const uploadBtn = $("upload-btn");
  const filePreview = $("file-preview");
  const suggestBtn = $("suggest-tags-btn");
  const suggestChips = $("suggest-chips");
  const wipSelect = $("wip");
  const bulkWipSelect = $("bulk-wip");
  const setStatus = (message, kind) => say($("upload-status"), message, kind);
  let uploading = false; // the dialog stays open until it finishes
  let previewUrls = [];

  $("add-open").addEventListener("click", () => addDlg.showModal());
  addDlg.addEventListener("cancel", (e) => {
    if (uploading) e.preventDefault();
  });
  for (const b of addDlg.querySelectorAll("[data-add-close]")) b.addEventListener("click", () => addDlg.close());
  for (const b of addDlg.querySelectorAll("[data-add]")) {
    b.addEventListener("click", () => {
      for (const x of addDlg.querySelectorAll("[data-add]")) {
        x.setAttribute("aria-pressed", String(x === b));
        $(x.dataset.add).hidden = x !== b;
      }
    });
  }
  function setUploading(on) {
    uploading = on;
    for (const b of addDlg.querySelectorAll("[data-add], [data-add-close], #upload-btn")) b.disabled = on;
    $("bulk-import-btn").disabled = on || bulkGroups.length === 0;
  }

  function clearFilePreview() {
    for (const url of previewUrls) URL.revokeObjectURL(url);
    previewUrls = [];
    filePreview.innerHTML = "";
  }

  function clearSuggestions() {
    suggestChips.innerHTML = "";
  }

  filesInput.addEventListener("change", () => {
    clearFilePreview();
    clearSuggestions();
    setStatus("");
    for (const file of filesInput.files) {
      const url = URL.createObjectURL(file);
      previewUrls.push(url);
      const img = document.createElement("img");
      img.loading = "lazy";
      img.src = url;
      img.alt = file.name;
      filePreview.appendChild(img);
    }
  });

  // Mirrors upload.array("photos", 100)'s maxCount in server.js — a single
  // request over that cap is rejected wholesale, so batches are chunked here.
  // Keep both in sync by hand if either changes.
  const MAX_FILES_PER_REQUEST = 100;

  // Shared by the single-form upload and the bulk-folder import — POSTs a
  // batch of files with one tag string (chunked to the server's per-request
  // cap) and returns the combined {created, failed} split. Throws only if the
  // first chunk fails outright, before anything has been recorded; a failure
  // after earlier chunks landed becomes failed[] entries instead, so the
  // caller never mistakes a partial import for a clean miss.
  async function uploadPhotos(files, tags, wip, jobId) {
    const created = [];
    const failed = [];
    for (let i = 0; i < files.length; i += MAX_FILES_PER_REQUEST) {
      const chunk = files.slice(i, i + MAX_FILES_PER_REQUEST);
      try {
        const formData = new FormData();
        for (const file of chunk) formData.append("photos", file);
        formData.append("tags", tags);
        formData.append("wip", wip);
        if (jobId) formData.append("jobId", jobId);
        const res = await authFetch("/api/photos", { method: "POST", body: formData });
        const body = await res.json().catch(() => ({}));
        if (!res.ok && !body.created) {
          throw new Error(body.error || "Upload failed");
        }
        created.push(...(body.created || []));
        failed.push(...(body.failed || []));
      } catch (e) {
        if (created.length === 0 && failed.length === 0) throw e;
        failed.push(...chunk.map((f) => ({ filename: f.name, error: e.message || "network error" })));
      }
    }
    return { created, failed };
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!filesInput.files.length) return;

    setUploading(true);
    setStatus(`Uploading ${photosWord(filesInput.files.length)}…`);
    try {
      const { created, failed } = await uploadPhotos([...filesInput.files], tagsInput.value, wipSelect.value, canJobs ? $("job-id").value : "");
      if (failed.length === 0) {
        setStatus("");
        form.reset();
        addDlg.close();
        toast(photosWord(created.length) + " added.", 4000);
      } else {
        setStatus(`Uploaded ${created.length} of ${created.length + failed.length}. Failed: ${formatUploadFailures(failed)}`, "error");
        // Keep the typed tags and Finished or WIP for the retry, but clear the file selection so
        // re-submitting can't duplicate the photos that already made it in.
        const tags = tagsInput.value;
        const wip = wipSelect.value;
        form.reset();
        tagsInput.value = tags;
        wipSelect.value = wip;
      }
      clearFilePreview();
      clearSuggestions();
      await page.grid.load();
    } catch (err) {
      setStatus(why(err) || "Upload failed.", "error");
    } finally {
      setUploading(false);
    }
  });

  suggestBtn.addEventListener("click", async () => {
    if (!filesInput.files.length) {
      setStatus("Choose photos first, then suggest tags.", "error");
      return;
    }

    suggestBtn.disabled = true;
    clearSuggestions();
    setStatus(`Looking at ${filesInput.files.length} photo(s)…`);

    // Capped concurrency: an uncapped fan-out of full-size uploads buffers
    // multiples of 25MB in server memory and burns through the free Gemini
    // tier's per-minute rate limit in one burst.
    const results = await mapWithLimit([...filesInput.files], 3, suggestTagsForFile);
    suggestBtn.disabled = false;

    const notConfigured = results.some((r) => r.status === "rejected" && r.reason?.code === "NOT_CONFIGURED");
    if (notConfigured) {
      setStatus("Tag suggestions aren't set up yet — see the README for how to add a free Gemini API key.", "error");
      return;
    }

    const suggested = new Set();
    for (const r of results) {
      if (r.status === "fulfilled") {
        for (const tag of r.value) suggested.add(tag);
      }
    }

    if (suggested.size === 0) {
      const firstError = results.find((r) => r.status === "rejected")?.reason?.message;
      setStatus(firstError || "Couldn't get any suggestions — try tagging manually.", "error");
      return;
    }

    const okCount = results.filter((r) => r.status === "fulfilled").length;
    setStatus(okCount === results.length ? "" : `Got suggestions from ${okCount} of ${results.length} photo(s).`);
    for (const tag of suggested) {
      suggestChips.appendChild(makeTagChip(tag, (t) => {
        tagsInput.value = withAppendedTags(tagsInput.value, [t]);
      }));
    }
  });

  // — Bulk folder import —
  // ALLOWED_EXT/MAX_BULK_FILE_BYTES mirror ALLOWED_MIME/MAX_FILE_BYTES in
  // server.js — this is just a client-side pre-filter for a better UX
  // (skip obviously-bad files before uploading), the server enforces the
  // real limit regardless. Keep both in sync by hand if either changes.
  const ALLOWED_EXT = new Set([".jpg", ".jpeg", ".png", ".webp"]);
  const MAX_BULK_FILE_BYTES = 25 * 1024 * 1024;
  const IGNORE_FILENAMES = new Set(["thumbs.db", "desktop.ini", ".ds_store"]);

  const bulkFolderInput = document.getElementById("bulk-folder");
  const bulkReview = document.getElementById("bulk-review");
  const bulkReviewTbody = document.getElementById("bulk-review-tbody");
  const bulkSkippedEl = document.getElementById("bulk-skipped");
  const bulkImportBtn = document.getElementById("bulk-import-btn");
  const bulkStatusEl = document.getElementById("bulk-status");

  let bulkGroups = []; // [{ folder, tagInput: HTMLInputElement, checkbox: HTMLInputElement, files: File[] }]

  function setBulkStatus(message, kind) {
    bulkStatusEl.textContent = message;
    bulkStatusEl.className = "status" + (kind ? " " + kind : "");
  }

  function extOf(filename) {
    const i = filename.lastIndexOf(".");
    return i === -1 ? "" : filename.slice(i).toLowerCase();
  }

  function formatBytes(bytes) {
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  function groupFilesByFolder(fileList) {
    const groups = new Map(); // folder name -> File[]
    const skipped = []; // { path, reason }

    for (const file of fileList) {
      const relPath = file.webkitRelativePath || file.name;
      const parts = relPath.split("/");
      const baseName = parts[parts.length - 1];

      if (IGNORE_FILENAMES.has(baseName.toLowerCase())) continue;

      if (parts.length < 2) {
        skipped.push({ path: relPath, reason: "not inside a subfolder" });
        continue;
      }
      const folder = parts[parts.length - 2];

      if (!ALLOWED_EXT.has(extOf(baseName))) {
        skipped.push({ path: relPath, reason: "unsupported file type" });
        continue;
      }
      if (file.size > MAX_BULK_FILE_BYTES) {
        skipped.push({ path: relPath, reason: `over ${formatBytes(MAX_BULK_FILE_BYTES)} limit` });
        continue;
      }

      if (!groups.has(folder)) groups.set(folder, []);
      groups.get(folder).push(file);
    }

    return { groups, skipped };
  }

  function renderBulkReview(groups, skipped) {
    bulkReviewTbody.innerHTML = "";
    bulkGroups = [];

    for (const [folder, files] of groups) {
      const tr = document.createElement("tr");

      const checkTd = document.createElement("td");
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.checked = true;
      checkTd.appendChild(checkbox);
      tr.appendChild(checkTd);

      const folderTd = document.createElement("td");
      folderTd.textContent = folder;
      tr.appendChild(folderTd);

      const tagTd = document.createElement("td");
      const tagInput = document.createElement("input");
      tagInput.className = "hs-input tags-input";
      tagInput.value = folder.toLowerCase();
      tagTd.appendChild(tagInput);
      tr.appendChild(tagTd);

      const countTd = document.createElement("td");
      const totalBytes = files.reduce((sum, f) => sum + f.size, 0);
      countTd.textContent = `${files.length} (${formatBytes(totalBytes)})`;
      tr.appendChild(countTd);

      bulkReviewTbody.appendChild(tr);
      bulkGroups.push({ folder, tagInput, checkbox, files, tr });
    }

    if (skipped.length === 0) {
      bulkSkippedEl.textContent = "";
    } else {
      const reasons = skipped.slice(0, 5).map((s) => `${s.path} (${s.reason})`).join(", ");
      const more = skipped.length > 5 ? ` and ${skipped.length - 5} more` : "";
      bulkSkippedEl.textContent = `Skipping ${skipped.length} file(s): ${reasons}${more}.`;
    }

    bulkReview.hidden = bulkGroups.length === 0;
    bulkImportBtn.disabled = bulkGroups.length === 0;
    if (bulkGroups.length) setBulkStatus("");
    else setBulkStatus("No images found in that folder." + (bulkSkippedEl.textContent ? " " + bulkSkippedEl.textContent : ""), "error");
  }

  function clearBulk() {
    bulkFolderInput.value = "";
    bulkGroups = [];
    bulkReview.hidden = true;
    bulkImportBtn.disabled = true;
    setBulkStatus("");
  }

  bulkFolderInput.addEventListener("change", () => {
    const { groups, skipped } = groupFilesByFolder(bulkFolderInput.files);
    renderBulkReview(groups, skipped);
  });

  $("bulk-cancel-btn").addEventListener("click", clearBulk);

  bulkImportBtn.addEventListener("click", async () => {
    const selected = bulkGroups.filter((g) => g.checkbox.checked);
    if (selected.length === 0) {
      setBulkStatus("Nothing selected to import.", "error");
      return;
    }

    setUploading(true);
    let done = 0;
    const problems = []; // per-folder summary strings for anything that wasn't a clean full success

    for (const group of selected) {
      done += 1;
      setBulkStatus(`Importing ${done}/${selected.length}: ${group.folder} (${group.files.length} photos)…`);
      try {
        const { created, failed } = await uploadPhotos(group.files, group.tagInput.value, bulkWipSelect.value);
        if (failed.length > 0) {
          const duplicateNote = created.length > 0
            ? ` (re-importing this folder would duplicate the ${created.length} that succeeded)`
            : "";
          problems.push(`${group.folder}: ${failed.length} of ${group.files.length} failed — ${formatUploadFailures(failed)}${duplicateNote}`);
        } else {
          // Imported clean — uncheck and lock the row so a retry after
          // "Finished with issues" can't re-send it and duplicate its photos.
          group.checkbox.checked = false;
          group.checkbox.disabled = true;
          group.tagInput.disabled = true;
          group.tr.style.opacity = "0.55";
        }
      } catch (e) {
        problems.push(`${group.folder}: ${e.message || "network error"}`);
      }
    }

    setUploading(false);
    if (problems.length === 0) {
      clearBulk();
      addDlg.close();
      toast(`Imported ${selected.length} ${selected.length === 1 ? "folder" : "folders"}.`, 4000);
    } else {
      setBulkStatus(`Finished with issues: ${problems.join(" | ")}`, "error");
    }

    await page.grid.load();
  });

  // — start —
  tab = tabFromAddress();
  drawTab();

  document.addEventListener("DOMContentLoaded", async () => {
    if (tab !== "library") page.review.show(tab);
    else api("/api/photo-approval/count").then(setCounts).catch(() => {}); // the tabs still work without their counts
    await window.cc.ready;
    canJobs = window.cc.can("jobs.view");
    $("paSettings").hidden = !window.cc.can("users.admin");
    $("job-filter").hidden = !canJobs;
    $("job-filter").classList.remove("p-wait");
    if (!canJobs) return;
    $("job-field").hidden = $("d-job-field").hidden = $("sel-job").hidden = false;
    await loadJobs();
  });
})();
