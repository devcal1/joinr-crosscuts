(function () {
  const listEl = document.getElementById("workerList");
  const personSelect = document.getElementById("newWorkerPerson");
  const addBtn = document.getElementById("addWorkerBtn");

  // api(), toast(), guarded(), hueColors() now live in shared.js, loaded before this file.

  async function loadWorkers() {
    const workers = await api("/api/workers");
    render(workers);
    await loadCandidates();
  }

  // 0.2.34 (board exception 10): current employees who aren't on the board. New people are added on
  // Admin > Employees.
  async function loadCandidates() {
    let people = [];
    try {
      people = (await api("/api/workers/candidates")).people || [];
    } catch (e) {
      people = [];
    }
    const first = document.createElement("option");
    first.value = "";
    first.textContent = people.length ? "Put an employee on the board" : "Everyone current is on the board (add people on Admin > People)";
    const opts = people.map((p) => {
      const o = document.createElement("option");
      o.value = String(p.personId);
      o.textContent = p.name;
      return o;
    });
    personSelect.replaceChildren(first, ...opts);
    addBtn.disabled = people.length === 0;
  }

  // True while render clears the list: removing a focused name makes the browser blur it.
  let rebuilding = false;
  function render(workers) {
    // A name being edited keeps its typing, its focus and its cursor.
    const el = document.activeElement;
    const naming = el && el.dataset.workerId && listEl.contains(el)
      ? { id: el.dataset.workerId, draft: el.value === el.dataset.loaded ? null : el.value, sel: [el.selectionStart, el.selectionEnd, el.selectionDirection] }
      : null;
    rebuilding = true;
    listEl.innerHTML = "";
    rebuilding = false;
    for (const w of workers) {
      const row = document.createElement("div");
      row.className = "worker-row" + (w.archived ? " archived" : "");

      const swatch = document.createElement("div");
      swatch.className = "swatch";
      swatch.style.background = hueChip(w).bg;
      row.appendChild(swatch);

      const nameInput = document.createElement("input");
      nameInput.className = "input";
      nameInput.type = "text";
      nameInput.value = w.name;
      nameInput.dataset.workerId = w.id;
      nameInput.dataset.loaded = w.name; // what it held before any typing
      nameInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") nameInput.blur();
      });
      nameInput.addEventListener("blur", guarded(async () => {
        if (rebuilding) return; // the redraw took the box away; nobody has finished typing
        const value = nameInput.value.trim();
        if (!value || value === w.name) {
          nameInput.value = w.name;
          return;
        }
        await api(`/api/workers/${w.id}`, { method: "PATCH", body: JSON.stringify({ name: value }) });
        await loadWorkers();
      }));
      row.appendChild(nameInput);

      const hueWrap = document.createElement("div");
      hueWrap.className = "hue-row";
      const hueInput = document.createElement("input");
      hueInput.type = "range";
      hueInput.min = 0;
      hueInput.max = 359;
      hueInput.value = w.hue;
      hueInput.addEventListener("input", () => {
        swatch.style.background = hueChip(Number(hueInput.value)).bg;
      });
      hueInput.addEventListener("change", guarded(async () => {
        await api(`/api/workers/${w.id}`, { method: "PATCH", body: JSON.stringify({ hue: Number(hueInput.value) }) });
        await loadWorkers();
      }));
      hueWrap.appendChild(hueInput);
      row.appendChild(hueWrap);

      const archiveBtn = document.createElement("button");
      archiveBtn.type = "button";
      archiveBtn.className = "btn btn-secondary";
      archiveBtn.textContent = w.archived ? "Restore" : "Archive";
      archiveBtn.addEventListener("click", guarded(async () => {
        await api(`/api/workers/${w.id}`, { method: "PATCH", body: JSON.stringify({ archived: !w.archived }) });
        await loadWorkers();
      }));
      row.appendChild(archiveBtn);

      listEl.appendChild(row);
    }
    const nameInput = naming && listEl.querySelector(`[data-worker-id="${naming.id}"]`);
    if (nameInput) {
      if (naming.draft !== null) nameInput.value = naming.draft;
      nameInput.focus({ preventScroll: true });
      nameInput.setSelectionRange(...naming.sel);
    }
  }

  const addWorker = guarded(async () => {
    const personId = Number(personSelect.value);
    if (!personId) return;
    await api("/api/workers", { method: "POST", body: JSON.stringify({ personId }) });
    await loadWorkers();
  });
  addBtn.addEventListener("click", addWorker);

  loadWorkers().catch((e) => {
    listEl.textContent = `Couldn't load workers: ${e.message}`;
  });
})();
