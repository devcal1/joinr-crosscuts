(function () {
  // Logged out (or locked) mid-session: go to the login page instead of showing an error.
  // The promise never resolves because the page is navigating away.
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

  const TOP_TAGS = 20;

  // The Photos page (admin.html) uses this grid too, and sets window.photoAdmin (admin.js) to add to it.
  // On photo search, the page everyone else gets, it is never set; away on a phone photosaway.js sets the job filter.
  const admin = window.photoAdmin || null;

  const input = document.getElementById("search-input");
  const grid = document.getElementById("grid");
  const resultCount = document.getElementById("result-count");
  const emptyState = document.getElementById("empty-state");
  const gridMore = document.getElementById("grid-more");
  const slider = document.getElementById("pw-slider");
  const chipBar = document.getElementById("tg-chips");
  const lightbox = document.getElementById("lightbox");
  const lightboxDialog = document.getElementById("lightbox-dialog");
  const lightboxImg = document.getElementById("lightbox-img");
  const lightboxClose = document.getElementById("lightbox-close");

  let allPhotos = [];
  const pool = () => (admin ? allPhotos.filter(admin.keep) : allPhotos); // what the slider and the tags count
  let fuse = null;
  let tagCounts = []; // [{tag, count}] over the photos the slider shows, most used first
  let show = "finished"; // the slider: "finished", "all" or "wip". Always starts on finished.
  const selected = new Set(); // chosen tags (all must match)
  let showAllTags = false;
  let lastFocus = null; // the tile that opened the lightbox

  // The same rule as lib/tags.js splitTags: trim, lowercase, drop empties, de-duplicate.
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

  function renderCount(n) {
    resultCount.textContent = `${n.toLocaleString("en-AU")} ${n === 1 ? "photo" : "photos"}`;
  }

  // — tag chips —
  function chipButton(tag, count) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "hs-pill tg-chip";
    chip.setAttribute("aria-pressed", selected.has(tag) ? "true" : "false");
    chip.appendChild(document.createTextNode(tag));
    const n = document.createElement("span");
    n.className = "tg-count";
    n.textContent = String(count);
    chip.appendChild(n);
    chip.addEventListener("click", () => {
      if (selected.has(tag)) selected.delete(tag);
      else selected.add(tag);
      renderChips();
      applyFilter();
      // renderChips rebuilt the buttons: put focus back on the one just used.
      for (const b of chipBar.querySelectorAll(".tg-chip")) {
        if (b.firstChild.nodeValue === tag) {
          b.focus();
          break;
        }
      }
    });
    return chip;
  }

  function renderChips() {
    chipBar.innerHTML = "";
    if (tagCounts.length === 0) {
      chipBar.hidden = true;
      return;
    }
    chipBar.hidden = false;
    // Top 20 by count; a chosen tag always stays visible, even outside the top 20.
    const shown = showAllTags
      ? tagCounts
      : tagCounts.filter((t, i) => i < TOP_TAGS || selected.has(t.tag));
    for (const t of shown) chipBar.appendChild(chipButton(t.tag, t.count));

    if (tagCounts.length > TOP_TAGS) {
      const more = document.createElement("button");
      more.type = "button";
      more.className = "hs-btn hs-btn-quiet tg-more";
      more.setAttribute("aria-expanded", showAllTags ? "true" : "false");
      more.textContent = showAllTags ? "Fewer tags" : `All tags (${tagCounts.length})`;
      more.addEventListener("click", () => {
        showAllTags = !showAllTags;
        renderChips();
        chipBar.querySelector(".tg-more").focus();
      });
      chipBar.appendChild(more);
    }

    if (selected.size > 0) {
      const clear = document.createElement("button");
      clear.type = "button";
      clear.className = "hs-btn hs-btn-quiet tg-clear";
      clear.textContent = "Clear";
      clear.addEventListener("click", () => {
        selected.clear();
        renderChips();
        applyFilter();
        const first = chipBar.querySelector(".tg-chip");
        if (first) first.focus();
      });
      chipBar.appendChild(clear);
    }
  }

  // — the Finished / All / WIP slider —
  const inShow = (p, which) => which === "all" || !!p.wip === (which === "wip");

  // The tag chips count only the photos the slider shows, most used first (as lib/tags.js countTags).
  function countTags() {
    const counts = new Map();
    for (const p of pool()) {
      if (inShow(p, show)) for (const t of splitTags(p.tags)) counts.set(t, (counts.get(t) || 0) + 1);
    }
    tagCounts = [...counts].map(([tag, count]) => ({ tag, count }));
    tagCounts.sort((a, b) => b.count - a.count || (a.tag < b.tag ? -1 : 1));
    for (const t of [...selected]) if (!counts.has(t)) selected.delete(t);
  }

  function renderSlider() {
    slider.dataset.show = show;
    const photos = pool();
    for (const b of slider.querySelectorAll("button")) {
      b.setAttribute("aria-pressed", b.dataset.show === show ? "true" : "false");
      b.querySelector(".pw-n").textContent = fuse ? photos.filter((p) => inShow(p, b.dataset.show)).length.toLocaleString("en-AU") : "";
    }
  }

  slider.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b || b.dataset.show === show) return;
    show = b.dataset.show;
    countTags();
    renderSlider();
    renderChips();
    applyFilter();
  });

  // — photo tiles —
  function makeTile(photo) {
    // A real button, so Tab, Enter and Space open the photo.
    const tile = document.createElement("button");
    tile.type = "button";
    tile.className = "tile";
    const marked = show === "all" && photo.wip;
    tile.setAttribute("aria-label", (marked ? "WIP: " : "") + (photo.tags || "Job photo"));
    tile.addEventListener("click", () => (admin && admin.open ? admin.open(photo, tile) : openLightbox(photo, tile)));

    const img = document.createElement("img");
    img.loading = "lazy";
    img.src = photo.thumbUrl;
    img.alt = "";
    if (photo.width && photo.height) {
      img.style.aspectRatio = `${photo.width} / ${photo.height}`;
    }
    tile.appendChild(img);

    if (marked) {
      const mark = document.createElement("span");
      mark.className = "tile-wip";
      mark.textContent = "WIP";
      tile.appendChild(mark);
    }
    if (photo.tags) {
      const cap = document.createElement("span");
      cap.className = "tile-cap";
      cap.textContent = photo.tags;
      tile.appendChild(cap);
    }
    if (admin) admin.tile(photo, tile);
    return tile;
  }

  // Photos go in a batch at a time, each into the shortest column, so thousands never load at once.
  const BATCH = 60;
  let shown = []; // the photos that match
  let placed = 0; // how many of them are on the page
  let cols = []; // [{el, height}]
  const columnCount = () => (innerWidth <= 760 ? 2 : innerWidth <= 1100 ? 3 : 4);

  function addBatch(n) {
    for (const photo of shown.slice(placed, placed + n)) {
      const col = cols.reduce((a, b) => (b.height < a.height ? b : a));
      col.el.appendChild(makeTile(photo));
      col.height += (photo.width && photo.height ? photo.height / photo.width : 1) + 0.04; // + the gap
      placed++;
    }
    more.unobserve(gridMore); // observing again reports whether the end is still in view
    if (placed < shown.length) more.observe(gridMore);
  }

  function layout(n) {
    grid.innerHTML = "";
    placed = 0;
    cols = Array.from({ length: columnCount() }, () => {
      const el = document.createElement("div");
      el.className = "grid-col";
      grid.appendChild(el);
      return { el, height: 0 };
    });
    addBatch(n);
  }

  const more = new IntersectionObserver((entries) => {
    if (entries[entries.length - 1].isIntersecting) addBatch(BATCH);
  }, { rootMargin: "1200px" });

  addEventListener("resize", () => {
    if (cols.length && cols.length !== columnCount()) layout(Math.max(placed, BATCH));
  });

  function render(photos, keepPlace) {
    shown = photos;
    if (admin) admin.shown(photos, keepPlace); // before the tiles are drawn
    const y = window.scrollY;
    layout(keepPlace ? Math.max(placed, BATCH) : BATCH);
    if (keepPlace) window.scrollTo(0, y);
    renderCount(photos.length);
    grid.style.display = photos.length ? "" : "none";
    emptyState.style.display = photos.length ? "none" : "block";
  }

  // keepPlace: the photos changed, not the filters, so the page stays where it was scrolled to.
  function applyFilter(keepPlace) {
    if (!fuse) return; // photos still loading (or failed to) — nothing to search yet
    // The slider and the chosen tags narrow the set first (every one must match)...
    let some = pool().filter((p) => inShow(p, show));
    if (selected.size > 0) {
      some = some.filter((p) => {
        const own = splitTags(p.tags);
        for (const t of selected) if (!own.includes(t)) return false;
        return true;
      });
    }
    // ...then the fuzzy search ranks within that set.
    const q = input.value.trim();
    if (!q) {
      render(some, keepPlace);
      return;
    }
    const inPool = new Set(some);
    render(fuse.search(q).map((r) => r.item).filter((p) => inPool.has(p)), keepPlace);
  }

  // — lightbox —
  function isOpen() {
    return lightbox.classList.contains("open");
  }

  function setBackgroundInert(on) {
    for (const el of document.querySelectorAll(".hero, .results")) el.inert = on;
  }

  function openLightbox(photo, tile) {
    lastFocus = tile || document.activeElement;
    lightboxImg.src = photo.url;
    lightboxImg.alt = photo.tags || "Job photo";
    lightboxDialog.setAttribute("aria-label", photo.tags || "Job photo");
    lightbox.classList.add("open");
    setBackgroundInert(true);
    lightboxClose.focus();
  }

  function closeLightbox() {
    if (!isOpen()) return;
    lightbox.classList.remove("open");
    lightboxImg.src = "";
    setBackgroundInert(false);
    if (lastFocus && document.contains(lastFocus)) lastFocus.focus();
    lastFocus = null;
  }

  if (lightbox) {
    lightbox.addEventListener("click", (e) => {
      if (e.target === lightbox) closeLightbox();
    });
    lightboxClose.addEventListener("click", closeLightbox);
    document.addEventListener("keydown", (e) => {
      if (!isOpen()) return;
      if (e.key === "Escape") {
        e.preventDefault();
        closeLightbox();
      } else if (e.key === "Tab") {
        // Close is the only control inside the dialog: keep focus on it.
        e.preventDefault();
        lightboxClose.focus();
      }
    });
  }

  input.addEventListener("input", () => applyFilter());

  function use(photos, keepPlace) {
    allPhotos = photos;
    if (admin) admin.loaded(photos);
    fuse = new Fuse(allPhotos, {
      keys: ["tags"],
      threshold: 0.35,
      ignoreLocation: true,
    });
    countTags();
    renderSlider();
    renderChips();
    // applyFilter, not render(allPhotos): honours anything typed while the
    // photos were still loading.
    applyFilter(keepPlace);
  }

  async function load() {
    try {
      const res = await authFetch("/api/photos");
      if (!res.ok) throw new Error();
      use(await res.json());
    } catch {
      resultCount.textContent = "Couldn't load photos.";
    }
  }

  if (admin) admin.grid = { photos: () => allPhotos, use, load };
  load();
})();
