// Photo search through the tunnel (docs/plans/phone-access-plan.md): sent only there, by lib/remote.js withShell.
// Gives the page its heading, a job filter to people who can see jobs, and Add photos to people with
// photos.admin: choose photos, tags, Finished or WIP. It runs before search.js, which it filters.
(function () {
  const add = (parent, tag, props) => parent.appendChild(Object.assign(document.createElement(tag), props));
  const hero = document.querySelector(".hero");
  const head = document.createElement("div");
  head.className = "pq-head";
  add(head, "h1", { textContent: "Photos" });
  hero.prepend(head);

  // The job filter, first in the line of tags.
  let job = "";
  window.photoAdmin = { keep: (p) => !job || String(p.jobId) === job, tile() {}, loaded() {}, shown() {} };
  async function jobFilter() {
    const res = await fetch("/api/job-records?archived=0").catch(() => null);
    if (!res || !res.ok) return;
    const chips = document.getElementById("tg-chips");
    const line = document.createElement("div");
    line.className = "pq-line";
    chips.before(line);
    const pick = add(line, "select", { className: "pq-job" });
    pick.setAttribute("aria-label", "Show photos for");
    add(pick, "option", { value: "", textContent: "All jobs" });
    for (const j of await res.json()) add(pick, "option", { value: String(j.id), textContent: j.name });
    line.append(chips);
    pick.addEventListener("change", () => {
      job = pick.value;
      const g = window.photoAdmin.grid;
      if (g) g.use(g.photos());
    });
  }

  document.addEventListener("cc:ready", () => {
    if (window.cc.can("jobs.view")) jobFilter();
    if (!window.cc.can("photos.admin") || head.querySelector("button")) return;
    add(head, "button", { type: "button", className: "hs-btn hs-btn-primary", textContent: "Add photos", onclick: open });
  });

  function open() {
    const dlg = add(document.body, "dialog", { className: "cc-dialog pq-add" });
    dlg.setAttribute("aria-label", "Add photos");
    dlg.addEventListener("close", () => dlg.remove());
    const form = add(dlg, "form", { className: "cc-dialog-form" });
    add(form, "h2", { className: "cc-dialog-title", textContent: "Add photos" });
    const field = (label, props) => {
      const l = add(form, "label", {});
      add(l, "span", { className: "hs-label", textContent: label });
      return add(l, "input", { className: "hs-input", ...props });
    };
    const files = field("Photos", { type: "file", accept: "image/jpeg,image/png,image/webp", multiple: true, required: true });
    const tags = field("Tags for all of them, separated by commas", { type: "text", placeholder: "kitchen, oak, shaker", autocomplete: "off" });
    const check = add(form, "label", { className: "pq-check" });
    const wip = add(check, "input", { type: "checkbox" });
    add(check, "span", { textContent: "Work in progress, not finished" });
    const err = add(form, "p", { className: "cc-dialog-error" });
    err.setAttribute("role", "alert");
    const acts = add(form, "div", { className: "cc-dialog-actions" });
    add(acts, "button", { type: "button", className: "hs-btn hs-btn-quiet", textContent: "Cancel", onclick: () => dlg.close() });
    const save = add(acts, "button", { type: "submit", className: "hs-btn hs-btn-primary", textContent: "Add photos" });

    // What already went up, so pressing Add photos again after a lost signal carries on instead of starting over.
    let done = 0;
    let failed = 0;
    files.addEventListener("change", () => { done = failed = 0; });

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      err.textContent = "";
      save.disabled = true;
      const all = [...files.files];
      try {
        // A few at a time, so a weak signal loses little.
        for (let i = done; i < all.length; i += 3) {
          save.textContent = `Adding ${Math.min(i + 3, all.length)} of ${all.length}`;
          const body = new FormData();
          for (const f of all.slice(i, i + 3)) body.append("photos", f);
          body.append("tags", tags.value);
          body.append("wip", wip.checked ? "1" : "0");
          const res = await fetch("/api/photos", { method: "POST", body });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error || (i ? `The first ${i} went up, then it stopped.` : "The photos did not go up."));
          failed += (data.failed || []).length;
          done = Math.min(i + 3, all.length);
        }
        if (failed) {
          const message = `${failed} of ${all.length} could not be read. The rest are in.`;
          files.value = ""; // the rest are in: sending the same choice again would double them
          done = failed = 0;
          throw new Error(message);
        }
        location.reload();
      } catch (ex) {
        err.textContent = ex instanceof TypeError ? (done ? `No signal. The first ${done} went up. Try again for the rest.` : "No signal. Try again.") : ex.message;
        save.disabled = false;
        save.textContent = "Add photos";
      }
    });
    dlg.showModal();
  }
})();
