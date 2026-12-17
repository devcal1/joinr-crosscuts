// The Employees page (0.2.28; docs/plans/employees-plan.md, employees-contracts.md section 3).
// The list on the left (GET /api/employees), the chosen person's file on the right (GET /api/employees/:id)
// with four tabs: Details, Qualifications, Admin log, Documents. Admins (users.admin) write; Accounts
// (accounts.view) reads, shows masked numbers and prints. Every piece of user text is set with textContent.
(function () {
  "use strict";

  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const DOT = "•••• ";
  const TABS = [["details", "Details"], ["quals", "Qualifications"], ["log", "Admin log"], ["docs", "Documents"]];
  const STATUS = [["full_time", "Full time"], ["part_time", "Part time"], ["casual", "Casual"], ["temporary", "Temporary"], ["other", "Other (specify)"]];
  const KINDS = [["note", "Note"], ["review", "Review"], ["pay_rise", "Pay rise"], ["warning", "Warning"], ["leave", "Leave"], ["incident", "Incident"], ["training", "Training"], ["equipment", "Equipment issued"], ["hours", "Hours change"], ["paperwork", "Paperwork"]];
  const KIND_LABEL = Object.fromEntries(KINDS);
  const FILTERS = ["current", "attention", "past", "archived"];
  const LAST_KEY = "cc.employees.last";

  const $ = (id) => document.getElementById(id);
  function el(tag, props, ...kids) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === "class") node.className = v;
      else if (k === "text") node.textContent = v;
      else if (k === "on") for (const [ev, fn] of Object.entries(v)) node.addEventListener(ev, fn);
      else if (v === true) node.setAttribute(k, "");
      else if (v !== false && v != null) node.setAttribute(k, v);
    }
    for (const kid of kids) if (kid != null) node.append(kid);
    return node;
  }
  function btn(text, cls, onClick, label) {
    return el("button", { type: "button", class: "hs-btn" + (cls ? " " + cls : ""), text, "aria-label": label || null, on: { click: onClick } });
  }
  function sget(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function sset(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* blocked */ } }
  function can(key) { return window.cc && typeof window.cc.can === "function" ? !!window.cc.can(key) : false; }

  // The server's keys are camelCase; a snake_case twin is tolerated.
  function g(o, k) {
    if (!o) return undefined;
    if (o[k] !== undefined) return o[k];
    return o[k.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase())];
  }
  function str(v) { return v == null ? "" : String(v); }
  function arr(x, key) { return Array.isArray(x) ? x : x && Array.isArray(x[key]) ? x[key] : []; }
  function fmt(d) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d || "");
    return m ? Number(m[3]) + " " + MONTHS[Number(m[2]) - 1] + " " + m[1] : "";
  }
  function fmtStamp(s) {
    const d = new Date(s);
    return isNaN(d) ? fmt(s) : fmt(d.toLocaleDateString("en-CA", { timeZone: "Australia/Sydney" }));
  }
  function today() { return new Date().toLocaleDateString("en-CA", { timeZone: "Australia/Sydney" }); }
  function years(d) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d || "");
    if (!m) return "";
    const n = (Date.parse(today()) - Date.parse(d.slice(0, 10))) / (365.25 * 864e5);
    if (n < 0) return "";
    return n < 1 ? Math.round(n * 12) + " months" : Math.floor(n) + " years";
  }

  async function api(method, url, body) {
    const opts = { method, headers: { Accept: "application/json" } };
    if (body instanceof FormData) opts.body = body;
    else if (body !== undefined) { opts.headers["Content-Type"] = "application/json"; opts.body = JSON.stringify(body); }
    let res;
    try { res = await fetch(url, opts); } catch (e) { throw new Error("Couldn't reach the server. Try again."); }
    if (res.status === 401) {
      location.href = "/login.html?next=" + encodeURIComponent(location.pathname + location.search + location.hash);
      return new Promise(() => {});
    }
    if (res.status === 204) return null;
    let data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    if (!res.ok) {
      const err = new Error((data && data.error) || "Something went wrong (" + res.status + ")");
      err.status = res.status;
      throw err;
    }
    return data;
  }

  // ---------------------------------------------------------------- state
  const params = new URLSearchParams(location.search);
  const phone = window.matchMedia ? window.matchMedia("(max-width: 719px)") : { matches: false };
  let canEdit = false;
  let filter = FILTERS.includes(params.get("filter")) ? params.get("filter") : "current";
  let list = [];
  let curId = null; // string: "12" or "w5"
  let file = null;
  let tab = "details";
  let qualTypes = [];
  let listSeq = 0;
  let fileSeq = 0;

  function setStatus(msg, err) {
    const s = $("emStatus");
    s.textContent = msg || "";
    s.classList.toggle("is-err", !!err);
  }

  // ---------------------------------------------------------------- heights, as the Jobs page does
  function heights() {
    const sh = $("cc-shell");
    document.documentElement.style.setProperty("--shell-h", (sh ? Math.round(sh.getBoundingClientRect().height) : 0) + "px");
  }
  heights();
  window.addEventListener("resize", heights);
  window.addEventListener("load", heights);
  if (window.ResizeObserver && $("cc-shell")) new ResizeObserver(heights).observe($("cc-shell"));

  // ---------------------------------------------------------------- the list
  function tagsFor(f) {
    const out = [];
    if (f && f.expired) out.push(el("span", { class: "hs-badge hs-badge-stop", text: "Expired" }));
    else if (f && f.dueSoon) out.push(el("span", { class: "hs-badge hs-badge-check", text: "Due soon" }));
    if (f && f.paperworkMissing) out.push(el("span", { class: "hs-badge hs-badge-check", text: "Paperwork missing" }));
    return out;
  }

  async function loadList() {
    const mine = ++listSeq;
    const p = new URLSearchParams({ filter });
    const q = $("emQ").value.trim();
    if (q) p.set("q", q);
    let rows;
    try { rows = arr(await api("GET", "/api/employees?" + p), "employees"); } catch (e) {
      if (mine !== listSeq) return;
      $("emRows").replaceChildren(el("p", { class: "em-empty", text: "Couldn't load the list: " + e.message }));
      return;
    }
    if (mine !== listSeq) return;
    list = rows;
    renderList();
  }

  function renderList() {
    for (const b of $("emFilters").querySelectorAll("[data-filter]")) {
      b.setAttribute("aria-pressed", b.dataset.filter === filter ? "true" : "false");
    }
    const box = $("emRows");
    if (!list.length) {
      box.replaceChildren(el("p", { class: "em-empty", text: filter === "attention" ? "Nobody needs attention." : filter === "archived" ? "Nobody is archived." : "Nobody matches." }));
      $("emCount").textContent = "";
      return;
    }
    box.replaceChildren(...list.map((e) => {
      const id = String(e.id);
      const tags = e.archived ? [] : tagsFor(e.flags);
      const sub = e.archived
        ? (e.mergedInto ? "Merged into " + str(e.mergedInto.name) : "Archived" + (e.role ? " | " + str(e.role) : ""))
        : str(e.role) + (e.finished ? (e.role ? " | " : "") + "Finished " + fmt(e.finished) : "");
      const row = el("button", { type: "button", class: "em-row" + (id === curId ? " is-open" : "") + (e.archived ? " is-archived" : ""), "data-id": id, on: { click: () => openPerson(id, true) } },
        el("span", { class: "em-rowname", text: str(e.name) }),
        el("span", { class: "em-rowrole", text: sub }));
      if (tags.length) row.append(el("span", { class: "em-tags" }, ...tags));
      if (id === curId) row.setAttribute("aria-current", "true");
      return row;
    }));
    $("emCount").textContent = list.length + (list.length === 1 ? " person" : " people");
  }

  $("emFilters").addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-filter]");
    if (!b) return;
    filter = b.dataset.filter;
    loadList();
  });
  let qTimer = null;
  $("emQ").addEventListener("input", () => { clearTimeout(qTimer); qTimer = setTimeout(loadList, 200); });

  // ---------------------------------------------------------------- opening a person
  function urlFor(id, t) {
    return "/employees.html" + (id ? "?id=" + encodeURIComponent(id) : "") + (id && t ? "#" + t : "");
  }
  function showLayout() {
    const r = $("emRoot");
    r.classList.toggle("em-hasfile", !!curId);
    r.classList.toggle("em-nofile", !curId);
  }

  async function openPerson(id, push) {
    curId = id ? String(id) : null;
    file = null;
    showLayout();
    renderList();
    if (!curId) {
      $("emFile").replaceChildren(el("p", { class: "em-pick", text: "Choose a person from the list." }));
      if (push) history.pushState(null, "", urlFor(null)); else history.replaceState(null, "", urlFor(null));
      return;
    }
    sset(LAST_KEY, curId);
    const url = urlFor(curId, tab);
    if (push) history.pushState(null, "", url); else history.replaceState(null, "", url);
    $("emFile").replaceChildren(el("p", { class: "em-pick", text: "Loading..." }));
    await loadFile();
    if (phone.matches) window.scrollTo(0, 0);
  }

  async function loadFile() {
    const mine = ++fileSeq;
    const id = curId;
    let f;
    try { f = await api("GET", "/api/employees/" + encodeURIComponent(id)); } catch (e) {
      if (mine !== fileSeq) return;
      $("emFile").replaceChildren(backButton(), el("p", { class: "em-pick", text: "Couldn't open this file: " + e.message }));
      return;
    }
    if (mine !== fileSeq) return;
    file = f;
    renderFile();
  }

  // After a write, a board worker's first write makes their pay row: the list then carries a numeric id for
  // their worker id, and the file moves to it.
  async function afterWrite() {
    await loadList();
    if (/^w\d+$/.test(curId || "")) {
      const wid = Number(curId.slice(1));
      const row = list.find((r) => Number(r.workerId) === wid && !/^w/.test(String(r.id)));
      if (row) {
        curId = String(row.id);
        sset(LAST_KEY, curId);
        history.replaceState(null, "", urlFor(curId, tab));
      }
    }
    await loadFile();
    renderList();
  }

  function backButton() {
    return btn("All employees", "hs-btn-quiet em-back", () => openPerson(null, true));
  }

  // ---------------------------------------------------------------- the file frame
  function person() { return (file && file.person) || {}; }
  function det() { return (file && file.details) || {}; }
  function qualCount() {
    return arr(file && file.quals, "quals").filter((q) => q.state === "out" || q.state === "soon").length;
  }
  function statusLabel(s) { const m = STATUS.find((x) => x[0] === s); return m ? m[1] : ""; }

  function renderFile() {
    const p = person();
    const d = det();
    const started = g(d, "commenced");
    const st = g(d, "status");
    const stText = st === "other" ? str(g(d, "statusOther")) || "Other" : statusLabel(st);
    const sub = [str(g(d, "role")), stText, started ? "started " + fmt(started) : ""].filter(Boolean).join(" | ");
    const quals = arr(file.quals, "quals");
    const flags = { expired: quals.some((q) => q.state === "out"), dueSoon: quals.some((q) => q.state === "soon") };
    const tags = tagsFor(flags);
    if (g(d, "finished")) tags.push(el("span", { class: "hs-badge hs-badge-na", text: "Finished " + fmt(g(d, "finished")) }));
    if (p.mergedInto) tags.push(el("span", { class: "hs-badge hs-badge-na", text: "Merged into " + str(p.mergedInto.name) }));
    else if (p.archived) tags.push(el("span", { class: "hs-badge hs-badge-na", text: "Archived" }));
    const head = el("div", { class: "em-fhead" },
      el("h2", { text: str(p.name || (g(p, "firstName") + " " + g(p, "surname")).trim()) }),
      el("p", { text: sub || "No role set" }));
    if (tags.length) head.append(el("div", { class: "em-tags" }, ...tags));
    if (p.mergedInto) {
      head.append(el("p", { class: "em-merged" }, document.createTextNode("This file was merged into "),
        el("a", { href: urlFor(String(p.mergedInto.id)), text: str(p.mergedInto.name), on: { click: (ev) => { ev.preventDefault(); openPerson(String(p.mergedInto.id), true); } } }),
        document.createTextNode(". Merges can't be undone.")));
    } else if (canEdit) {
      const acts = el("div", { class: "em-factions" });
      if (p.archived) acts.append(btn("Restore", "hs-btn-sm", () => restorePerson()));
      else {
        acts.append(btn("Merge into another file", "hs-btn-sm", () => openMerge(currentRef(), null)));
        acts.append(btn("Archive", "hs-btn-sm", () => archivePerson()));
      }
      head.append(acts);
    }
    const n = qualCount();
    const tabs = el("div", { class: "em-tabs", role: "tablist" }, ...TABS.map(([k, label]) => {
      const t = el("button", { type: "button", class: "em-tab", role: "tab", "data-tab": k, "aria-selected": k === tab ? "true" : "false", on: { click: () => switchTab(k) } }, document.createTextNode(label));
      if (k === "quals" && n) t.append(el("span", { class: "em-n", text: " (" + n + ")" }));
      return t;
    }));
    $("emFile").replaceChildren(backButton(), head, tabs, el("div", { class: "em-body", id: "emBody" }));
    document.title = (p.name || "Employees") + " - Crosscuts";
    renderTab();
  }

  function switchTab(k) {
    tab = k;
    history.replaceState(null, "", urlFor(curId, tab));
    renderFile();
  }

  function renderTab() {
    const body = $("emBody");
    if (!body) return;
    if (tab === "details") body.replaceChildren(...detailsNodes());
    else if (tab === "quals") renderQuals(body);
    else if (tab === "log") renderLog(body);
    else renderDocs(body);
  }

  // ---------------------------------------------------------------- dialogs
  // fields: {key, label, type: text|textarea|date|number|select|check|secret|file, ...}. Returns nothing; onSubmit(values)
  // gets {key: value}; a secret that was left empty is left out (keep), a Cleared one is "".
  function openDialog(opts) {
    const dlg = el("dialog", { class: "cc-dialog em-dialog", "aria-label": opts.title });
    const form = el("form", { class: "cc-dialog-form", method: "dialog", novalidate: true });
    const getters = {};
    const errBox = el("p", { class: "cc-dialog-error", role: "alert" });
    form.append(el("h2", { class: "cc-dialog-title", text: opts.title }));
    if (opts.note) form.append(el("p", { class: "cc-dialog-note", text: opts.note }));
    for (const f of opts.fields) {
      const wrap = el("label", { class: "em-field" });
      let input;
      if (f.type === "check") {
        wrap.className = "em-checkrow";
        input = el("input", { type: "checkbox" });
        input.checked = !!f.value;
        wrap.append(input, document.createTextNode(f.label));
        getters[f.key] = () => input.checked;
        if (f.onChange) input.addEventListener("change", () => f.onChange(input.checked));
        form.append(wrap);
        continue;
      }
      wrap.append(el("span", { class: "hs-label", text: f.label }));
      if (f.type === "textarea") {
        input = el("textarea", { class: "hs-input", rows: f.rows || 3, maxlength: f.max || 2000 });
        input.value = str(f.value);
        getters[f.key] = () => input.value;
      } else if (f.type === "select") {
        input = el("select", { class: "hs-input" }, ...f.options.map(([v, l]) => el("option", { value: v, text: l })));
        input.value = str(f.value);
        getters[f.key] = () => input.value;
      } else if (f.type === "secret") {
        let cleared = false;
        input = el("input", { class: "hs-input", type: "text", maxlength: 200, autocomplete: "off", placeholder: f.set ? DOT + f.last3 + " (leave empty to keep)" : "Not given" });
        const clear = btn("Clear", "hs-btn-sm hs-btn-stop", () => {
          cleared = !cleared;
          input.value = "";
          input.disabled = cleared;
          clear.textContent = cleared ? "Undo clear" : "Clear";
          input.placeholder = cleared ? "Will be removed on Save" : DOT + f.last3 + " (leave empty to keep)";
        });
        getters[f.key] = () => (cleared ? "" : input.value.trim() === "" ? undefined : input.value.trim());
        wrap.append(el("div", { class: "em-secret" }, input, f.set ? clear : null));
        if (f.hint) wrap.append(el("p", { class: "em-fhint", text: f.hint }));
        form.append(wrap);
        continue;
      } else if (f.type === "file") {
        input = el("input", { class: "hs-input", type: "file", accept: "application/pdf,image/*" });
        getters[f.key] = () => (input.files && input.files[0]) || null;
      } else {
        input = el("input", { class: "hs-input", type: f.type || "text", maxlength: f.max || 200 });
        if (f.type === "number") { input.step = f.step || "any"; input.min = "0"; }
        if (f.maxDate) input.max = f.maxDate;
        if (f.list) input.setAttribute("list", f.list);
        input.value = str(f.value);
        getters[f.key] = () => input.value;
      }
      if (f.required) input.required = true;
      f.input = input;
      wrap.append(input);
      if (f.hint) wrap.append(el("p", { class: "em-fhint", text: f.hint }));
      form.append(wrap);
    }
    if (opts.datalist) form.append(opts.datalist);
    form.append(errBox);
    const save = el("button", { type: "submit", class: "hs-btn hs-btn-primary", text: opts.submit || "Save" });
    const actions = el("div", { class: "cc-dialog-actions" }, btn("Cancel", "hs-btn-quiet", () => dlg.close()));
    const extraBtn = opts.extra ? opts.extra(dlg, errBox) : null;
    if (extraBtn) actions.append(extraBtn);
    actions.append(save);
    form.append(actions);
    dlg.append(form);
    form.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const values = {};
      for (const [k, fn] of Object.entries(getters)) { const v = fn(); if (v !== undefined) values[k] = v; }
      for (const f of opts.fields) {
        if (f.required && f.type !== "check" && f.type !== "secret" && !str(values[f.key]).trim()) { errBox.textContent = f.label + " is needed."; return; }
      }
      save.disabled = true;
      errBox.textContent = "";
      try {
        await opts.onSubmit(values);
        dlg.close();
      } catch (e) {
        errBox.textContent = e.status === 409 && opts.conflict !== false ? "Someone else changed this. Close this box and reload the page, then try again." : e.message;
      } finally {
        save.disabled = false;
      }
    });
    dlg.addEventListener("close", () => dlg.remove());
    document.body.append(dlg);
    dlg.showModal();
    const first = dlg.querySelector("input:not([type=checkbox]):not(:disabled), textarea, select");
    if (first) first.focus();
    return dlg;
  }

  // ---------------------------------------------------------------- Details
  function blank() { return el("span", { class: "em-blank", text: "Not given" }); }
  function textVal(v) { const s = str(v).trim(); return s ? document.createTextNode(s) : blank(); }
  function dateVal(v) { const s = fmt(v); return s ? document.createTextNode(s) : blank(); }

  // A sensitive value: "•••• 781" with Show / Hide. Show asks the server (audited); Hide masks it again.
  function secretVal(m, field) {
    if (!m || !m.set) return blank();
    const span = el("span", { class: "em-mask", text: DOT + str(m.last3) });
    const b = el("button", { type: "button", class: "hs-btn hs-btn-sm hs-btn-quiet", text: "Show" });
    let shown = false;
    b.addEventListener("click", async () => {
      if (shown) {
        span.textContent = DOT + str(m.last3);
        b.textContent = "Show";
        shown = false;
        return;
      }
      b.disabled = true;
      try {
        const r = await api("POST", "/api/employees/" + encodeURIComponent(curId) + "/reveal", { field });
        span.textContent = str(r && r.value);
        b.textContent = "Hide";
        shown = true;
      } catch (e) {
        setStatus(e.status === 404 ? "Nothing is stored there." : "Couldn't show it: " + e.message, true);
      } finally { b.disabled = false; }
    });
    const wrap = document.createDocumentFragment();
    wrap.append(span, document.createTextNode(" "), b);
    return wrap;
  }

  function kv(rows) {
    const dl = el("dl", { class: "em-kv" });
    for (const [label, node] of rows) dl.append(el("dt", { text: label }), el("dd", {}, node));
    return dl;
  }
  function box(title, body, onEdit, sub, wide) {
    const h = el("h3", {}, document.createTextNode(title));
    if (sub) h.append(el("span", { class: "em-sub", text: sub }));
    if (canEdit && onEdit) h.append(btn("Edit", "hs-btn-sm", onEdit, "Edit " + title));
    return el("section", { class: "em-box" + (wide ? " em-wide" : "") }, h, ...(Array.isArray(body) ? body : [body]));
  }
  // Empty dates and hours are sent as null (cleared), not as "".
  function nullEmpty(values) {
    const out = { ...values };
    for (const k of ["dob", "commenced", "finished", "ordinaryHours"]) if (k in out && out[k] === "") out[k] = null;
    return out;
  }
  function save(section, values) {
    return api("PUT", "/api/employees/" + encodeURIComponent(curId) + "/details", { section, values: nullEmpty(values), updatedAt: file.updatedAt }).then(() => afterWrite());
  }
  function editSection(title, section, fields, note) {
    openDialog({ title: "Edit " + title.toLowerCase(), note, fields, onSubmit: (v) => save(section, v) });
  }
  function sv(k) { return str(g(det(), k)); }
  function secretField(key, label, m) {
    return { key, label, type: "secret", set: !!(m && m.set), last3: m ? str(m.last3) : "" };
  }

  function detailsNodes() {
    const p = person();
    const d = det();
    const boxes = [];
    const personName = str(p.name);
    const first = str(g(p, "firstName") || g(d, "firstName"));
    const sur = str(g(p, "surname") || g(d, "surname"));

    boxes.push(box("Employee", kv([
      ["Name", personName ? el("span", {}, document.createTextNode(personName), sur ? null : el("span", { class: "em-blank", text: " (pay surname not set)" })) : blank()],
      ["Role", textVal(g(d, "role"))],
      ["Address", textVal(g(d, "address"))],
      ["Date of birth", dateVal(g(d, "dob"))],
      ["Date of commencement", (() => { const c = g(d, "commenced"); return c ? document.createTextNode(fmt(c) + (years(c) ? " (" + years(c) + ")" : "")) : blank(); })()],
      ["Mobile", textVal(g(d, "mobile"))],
      ["Phone", textVal(g(d, "phone"))],
      ["Email", textVal(g(d, "email"))],
      ["Finish date", dateVal(g(d, "finished"))],
      ["Tax file no.", secretVal(g(d, "tfn"), "tfn")],
    ]), () => editSection("Employee", "employee", [
      { key: "firstName", label: "First name", value: first, required: true, hint: "The name and surname are the pay run's, so they change there too." },
      { key: "surname", label: "Surname", value: sur },
      { key: "role", label: "Role", value: sv("role") },
      { key: "address", label: "Address", type: "textarea", rows: 2, value: sv("address") },
      { key: "dob", label: "Date of birth", type: "date", value: sv("dob") },
      { key: "commenced", label: "Date of commencement", type: "date", value: sv("commenced") },
      { key: "mobile", label: "Mobile", value: sv("mobile") },
      { key: "phone", label: "Phone", value: sv("phone") },
      { key: "email", label: "Email", type: "email", value: sv("email") },
      { key: "finished", label: "Finish date", type: "date", value: sv("finished"), hint: "Setting one moves this person to Past. It doesn't change the pay run's On pay run switch." },
      secretField("tfn", "Tax file no.", g(d, "tfn")),
    ])));

    const status = str(g(d, "status"));
    const statusRow = el("span", {}, ...STATUS.map(([v, l]) => el("span", { class: "em-opt" + (v === status ? " is-on" : ""), text: l })));
    const hours = g(d, "ordinaryHours");
    boxes.push(box("Employment", kv([
      ["Employment status", status ? statusRow : blank()],
      ["Other (specify)", textVal(g(d, "statusOther"))],
      ["Ordinary hours of work", hours != null && hours !== "" ? document.createTextNode(hours + " hours a week") : blank()],
      ["Payment method", textVal(g(d, "payMethod"))],
      ["Payment period", textVal(g(d, "payPeriod"))],
      ["Board worker", document.createTextNode(p.workerId != null || p.onBoard ? "Yes" : "No (pay only)")],
    ]), () => editSection("Employment", "employment", [
      { key: "status", label: "Employment status", type: "select", options: [["", "Not set"], ...STATUS], value: status },
      { key: "statusOther", label: "Other (specify)", value: sv("statusOther") },
      { key: "ordinaryHours", label: "Ordinary hours of work (a week)", type: "number", step: "0.1", value: sv("ordinaryHours") },
      { key: "payMethod", label: "Payment method", value: sv("payMethod") || "EFT" },
      { key: "payPeriod", label: "Payment period", value: sv("payPeriod") || "Fortnightly" },
    ])));

    for (const [title, section, pre] of [["Next of kin details", "kin", "kin"], ["Emergency contact", "emergency", "emg"]]) {
      boxes.push(box(title, kv([
        ["Name", textVal(g(d, pre + "Name"))],
        ["Relationship", textVal(g(d, pre + "Relationship"))],
        ["Mobile", textVal(g(d, pre + "Mobile"))],
        ["Phone", textVal(g(d, pre + "Phone"))],
        ["Address", textVal(g(d, pre + "Address"))],
      ]), () => editSection(title, section, [
        { key: pre + "Name", label: "Name", value: sv(pre + "Name") },
        { key: pre + "Relationship", label: "Relationship", value: sv(pre + "Relationship") },
        { key: pre + "Mobile", label: "Mobile", value: sv(pre + "Mobile") },
        { key: pre + "Phone", label: "Phone", value: sv(pre + "Phone") },
        { key: pre + "Address", label: "Address", type: "textarea", rows: 2, value: sv(pre + "Address") },
      ])));
    }

    boxes.push(box("Superannuation details", kv([
      ["Superannuation fund", textVal(g(d, "superFund"))],
      ["Membership number", secretVal(g(d, "superMember"), "super_member")],
      ["USI number", textVal(g(d, "superUsi"))],
      ["Super fund ABN", textVal(g(d, "superAbn"))],
    ]), () => editSection("Superannuation details", "super", [
      { key: "superFund", label: "Superannuation fund", value: sv("superFund") },
      secretField("superMember", "Membership number", g(d, "superMember")),
      { key: "superUsi", label: "USI number", value: sv("superUsi") },
      { key: "superAbn", label: "Super fund ABN", value: sv("superAbn") },
    ])));

    // Bank details: the main account (slot 0) and up to two other accounts, each its own box.
    const banks = arr(file.bank, "bank").filter(Boolean);
    const bySlot = {};
    banks.forEach((b, i) => { bySlot[b.slot != null ? b.slot : i] = b; });
    boxes.push(bankBox(0, bySlot[0]));
    for (const s of [1, 2]) if (bySlot[s]) boxes.push(bankBox(s, bySlot[s]));

    const grid = el("div", { class: "em-grid" }, ...boxes);
    const out = [grid];
    const free = [1, 2].find((s) => !bySlot[s]);
    if (canEdit && free) {
      out.push(el("p", { class: "em-tools" }, btn("Add other account", "hs-btn-sm", () => editBank(free, null)),
        el("span", { class: "em-blank", text: "Up to two other accounts, each with an amount and description, as on the form." })));
    }

    const text = (title, question, key, section) => box(title, [
      question ? el("p", { class: "em-q", text: question }) : null,
      el("p", { class: "em-ans" }, str(g(d, key)).trim() ? document.createTextNode(str(g(d, key))) : el("span", { class: "em-blank", text: "Nothing written" })),
    ], () => editSection(title, section, [{ key, label: title, type: "textarea", rows: 6, value: sv(key) }]));
    out.push(el("div", { class: "em-grid is-one" },
      text("Health", "Any health or medical condition(s) we should be aware of as your employer, including treatment required.", "health", "health"),
      text("WorkCover", "Any current or previous WorkCover claims (workplace, injury and date of injury).", "workcover", "workcover"),
      text("Comments or other information", "", "comments", "comments")));

    const idForPrint = encodeURIComponent(curId);
    out.push(el("p", { class: "em-tools" },
      el("a", { class: "hs-btn", href: "/employeeprint.html?id=" + idForPrint, target: "_blank", rel: "noopener", text: "Print as Employee Details form" }),
      el("a", { class: "hs-btn", href: "/employeeprint.html?blank=1", target: "_blank", rel: "noopener", text: "Blank form for a new starter" }),
      el("span", { class: "em-blank", text: "Printing shows the full numbers and is logged. The signed paper form is kept under Documents." })));
    return out;
  }

  function bankBox(slot, b) {
    b = b || {};
    const other = slot > 0;
    const rows = [
      ["Account name", textVal(g(b, "accountName"))],
      ["Bank name", textVal(g(b, "bankName"))],
      ["Branch", textVal(g(b, "branch"))],
      ["BSB", secretVal(g(b, "bsb"), "bank." + slot + ".bsb")],
      ["Account number", secretVal(g(b, "accountNumber"), "bank." + slot + ".account_number")],
    ];
    if (other) rows.push(["Amount", textVal(g(b, "amount"))], ["Description", textVal(g(b, "description"))]);
    return box("Bank details", kv(rows), () => editBank(slot, b), other ? "Other account" : "Main account");
  }

  function editBank(slot, b) {
    const other = slot > 0;
    const v = (k) => str(g(b || {}, k));
    const fields = [
      { key: "accountName", label: "Account name", value: v("accountName") },
      { key: "bankName", label: "Bank name", value: v("bankName") },
      { key: "branch", label: "Branch", value: v("branch") },
      secretField("bsb", "BSB", g(b || {}, "bsb")),
      secretField("accountNumber", "Account number", g(b || {}, "accountNumber")),
    ];
    if (other) fields.push({ key: "amount", label: "Amount", value: v("amount"), hint: 'As written, for example "$200" or "10%".' }, { key: "description", label: "Description", value: v("description") });
    openDialog({
      title: (b ? "Edit " : "Add ") + (other ? "other account" : "main account"),
      fields,
      conflict: false,
      onSubmit: (values) => api("PUT", "/api/employees/" + encodeURIComponent(curId) + "/bank/" + slot, values).then(() => afterWrite()),
      extra: other && b ? (dlg, errBox) => btn("Remove account", "hs-btn-stop", async () => {
        if (!confirm("Remove this other bank account?")) return;
        try {
          await api("DELETE", "/api/employees/" + encodeURIComponent(curId) + "/bank/" + slot);
          dlg.close();
          await afterWrite();
        } catch (e) { errBox.textContent = e.message; }
      }) : null,
    });
  }

  // ---------------------------------------------------------------- Qualifications
  async function loadTypes() {
    try { qualTypes = arr(await api("GET", "/api/employees/qual-types"), "types"); } catch (e) { qualTypes = []; }
  }

  function stateBadge(q) {
    if (q.held === false || q.state === "none") return el("span", { class: "hs-badge hs-badge-na", text: "Not held" });
    if (q.state === "out") return el("span", { class: "hs-badge hs-badge-stop", text: "Expired" });
    if (q.state === "soon") return el("span", { class: "hs-badge hs-badge-check", text: "Due in " + q.days + (q.days === 1 ? " day" : " days") });
    return el("span", { class: "hs-badge hs-badge-go", text: "Current" });
  }
  function hasFile(q) { return !!(q.hasFile || q.fileId || q.file); }

  async function renderQuals(body) {
    body.replaceChildren(el("p", { class: "em-loading", text: "Loading..." }));
    const mine = fileSeq;
    await loadTypes();
    if (mine !== fileSeq || tab !== "quals" || !$("emBody")) return;
    const quals = arr(file.quals, "quals");
    const rows = quals.map((q) => {
      const held = q.held !== false;
      const tr = el("tr");
      tr.append(el("td", { class: "em-nm", "data-label": "Qualification" }, document.createTextNode(str(q.name)),
        held && q.note ? el("span", { class: "em-sm", text: q.note }) : null));
      tr.append(el("td", { "data-label": "Number or level" }, held && q.number ? document.createTextNode(q.number) : el("span", { class: "em-muted", text: "-" })));
      tr.append(el("td", { "data-label": "Expires" }, held ? (q.expiry ? document.createTextNode(fmt(q.expiry)) : q.noExpiry ? document.createTextNode("No expiry") : el("span", { class: "em-muted", text: "-" })) : null));
      tr.append(el("td", { "data-label": "State" }, stateBadge(q)));
      const acts = el("td", { class: "em-acts" });
      if (held && hasFile(q)) acts.append(el("a", { class: "hs-btn hs-btn-sm", href: q.file && q.file.url ? q.file.url : "/api/employees/" + encodeURIComponent(curId) + "/quals/" + q.id + "/file", target: "_blank", rel: "noopener", text: "File" }));
      if (canEdit) {
        if (held) {
          acts.append(btn("Edit", "hs-btn-sm", () => editQual(q), "Edit " + q.name));
          acts.append(btn("Remove", "hs-btn-sm hs-btn-stop", () => removeQual(q), "Remove " + q.name));
        } else acts.append(btn("Add", "hs-btn-sm", () => editQual(q), "Add " + q.name));
      }
      tr.append(acts);
      return tr;
    });
    const nodes = [];
    if (!rows.length) nodes.push(el("p", { class: "em-note", text: "No qualifications on the list yet." }));
    else nodes.push(el("table", { class: "em-tbl" },
      el("thead", {}, el("tr", {}, ...["Qualification", "Number or level", "Expires", "State", ""].map((h) => el("th", { text: h })))),
      el("tbody", {}, ...rows)));
    if (canEdit) {
      nodes.push(el("p", { class: "em-tools" }, btn("Add another qualification", "", () => editQual(null))));
      nodes.push(typesBox());
    }
    body.replaceChildren(...nodes);
  }

  function editQual(q) {
    // q: a held row (edit), a not-held settings row (add with its typeId), or null (an extra, by name).
    const held = q && q.held !== false;
    const extra = !q;
    const names = new Set();
    qualTypes.filter((t) => !t.retired).forEach((t) => names.add(t.name));
    arr(file.quals, "quals").forEach((r) => { if (r.name) names.add(r.name); });
    const dl = el("datalist", { id: "emQualNames" }, ...[...names].sort().map((n) => el("option", { value: n })));
    const noExp = !!(held && q.noExpiry);
    const fields = [];
    if (extra) fields.push({ key: "name", label: "Qualification name", required: true, list: "emQualNames" });
    fields.push(
      { key: "number", label: "Number or level", value: held ? str(q.number) : "" },
      { key: "issued", label: "Issued", type: "date", value: held ? str(q.issued) : "" },
      { key: "expiry", label: "Expires", type: "date", value: held ? str(q.expiry) : "" },
      { key: "noExpiry", label: "No expiry", type: "check", value: noExp, onChange: (on) => setExpiry(on) },
      { key: "note", label: "Note", type: "textarea", rows: 2, value: held ? str(q.note) : "" },
      { key: "file", label: held && hasFile(q) ? "Replace file (certificate or photo)" : "File (certificate or photo, optional)", type: "file" });
    const expField = fields.find((f) => f.key === "expiry");
    let dlg = null;
    function setExpiry(off) {
      if (!expField.input) return;
      expField.input.disabled = off;
      if (off) expField.input.value = "";
    }
    dlg = openDialog({
      title: (held ? "Edit " : "Add ") + (extra ? "qualification" : str(q.name)),
      fields,
      datalist: dl,
      conflict: false,
      onSubmit: async (v) => {
        const data = { number: v.number.trim(), issued: v.issued || null, expiry: v.noExpiry ? null : v.expiry || null, noExpiry: !!v.noExpiry, note: v.note.trim() };
        if (extra) data.name = v.name.trim();
        else if (!held) data.typeId = q.typeId;
        let body = data;
        if (v.file) {
          body = new FormData();
          for (const [k, val] of Object.entries(data)) if (val !== undefined) body.append(k, val === null ? "" : String(val));
          body.append("file", v.file, v.file.name);
        }
        const base = "/api/employees/" + encodeURIComponent(curId) + "/quals";
        const res = held ? await api("PUT", base + "/" + q.id, body) : await api("POST", base, body);
        void res;
        await afterWrite();
      },
    });
    setExpiry(noExp);
  }

  async function removeQual(q) {
    if (!confirm("Remove " + q.name + " for " + str(person().name) + "? It stays in the audit log.")) return;
    try {
      await api("DELETE", "/api/employees/" + encodeURIComponent(curId) + "/quals/" + q.id);
      await afterWrite();
    } catch (e) { setStatus(e.message, true); }
  }

  // The settings list: admins add, rename, reorder and retire names.
  function typesBox() {
    const wrap = el("div", {});
    wrap.append(el("h3", { class: "em-h3", text: "Qualifications list" }),
      el("p", { class: "em-note", text: "These names show for everyone, held or not. Retiring a name hides it from people who don't hold it." }));
    const ul = el("ul", { class: "em-types" });
    const types = qualTypes.slice().sort((a, b) => (a.sort || 0) - (b.sort || 0) || a.id - b.id);
    types.forEach((t, i) => {
      const li = el("li", { class: t.retired ? "is-retired" : "" }, el("span", { class: "em-tn", text: t.name }));
      if (t.retired) li.append(el("span", { class: "hs-badge hs-badge-na", text: "Retired" }));
      const up = btn("Up", "hs-btn-sm", () => moveType(types, i, -1), "Move " + t.name + " up");
      const dn = btn("Down", "hs-btn-sm", () => moveType(types, i, 1), "Move " + t.name + " down");
      up.disabled = i === 0;
      dn.disabled = i === types.length - 1;
      li.append(up, dn,
        btn("Rename", "hs-btn-sm", () => renameType(t)),
        btn(t.retired ? "Restore" : "Retire", "hs-btn-sm" + (t.retired ? "" : " hs-btn-stop"), () => typeChange(t, { retired: !t.retired })));
      ul.append(li);
    });
    wrap.append(ul);
    const input = el("input", { class: "hs-input", type: "text", maxlength: 200, placeholder: "New qualification name", "aria-label": "New qualification name" });
    const add = btn("Add to list", "hs-btn-primary", async () => {
      const name = input.value.trim();
      if (!name) return;
      try { await api("POST", "/api/employees/qual-types", { name }); input.value = ""; await refreshQuals(); } catch (e) { setStatus(e.status === 409 ? "That name is already on the list." : e.message, true); }
    });
    wrap.append(el("div", { class: "em-inline" }, input, add));
    return wrap;
  }
  async function refreshQuals() { await loadFile(); }
  async function typeChange(t, patch) {
    try { await api("PUT", "/api/employees/qual-types/" + t.id, patch); await refreshQuals(); } catch (e) { setStatus(e.message, true); }
  }
  function renameType(t) {
    openDialog({
      title: "Rename qualification",
      fields: [{ key: "name", label: "Name", value: t.name, required: true }],
      conflict: false,
      onSubmit: async (v) => { await api("PUT", "/api/employees/qual-types/" + t.id, { name: v.name.trim() }); await refreshQuals(); },
    });
  }
  async function moveType(types, i, dir) {
    const order = types.slice();
    const j = i + dir;
    if (j < 0 || j >= order.length) return;
    [order[i], order[j]] = [order[j], order[i]];
    try {
      for (let k = 0; k < order.length; k++) {
        const want = (k + 1) * 10;
        if (order[k].sort !== want) await api("PUT", "/api/employees/qual-types/" + order[k].id, { sort: want });
      }
      await refreshQuals();
    } catch (e) { setStatus(e.message, true); }
  }

  // ---------------------------------------------------------------- Admin log
  async function renderLog(body) {
    const id = curId;
    const nodes = [];
    if (canEdit) {
      const kind = el("select", { class: "hs-input", "aria-label": "Kind" }, ...KINDS.map(([v, l]) => el("option", { value: v, text: l })));
      const date = el("input", { class: "hs-input", type: "date", value: today(), max: today(), "aria-label": "Date" });
      const text = el("textarea", { class: "hs-input", rows: 1, maxlength: 2000, placeholder: "What happened", "aria-label": "What happened" });
      const add = el("button", { type: "submit", class: "hs-btn hs-btn-primary", text: "Add to log" });
      const err = el("p", { class: "em-note is-err", role: "alert" });
      const form = el("form", { novalidate: true });
      form.append(el("div", { class: "em-add" }, kind, date, text, add), err);
      form.addEventListener("submit", async (ev) => {
        ev.preventDefault();
        err.textContent = "";
        if (!text.value.trim()) { err.textContent = "Write what happened first."; return; }
        if (!date.value) { err.textContent = "Pick a date."; return; }
        add.disabled = true;
        try {
          const res = await api("POST", "/api/employees/" + encodeURIComponent(id) + "/log", { date: date.value, kind: kind.value, body: text.value.trim() });
          void res;
          text.value = "";
          if (/^w/.test(curId)) { await afterWrite(); return; }
          await fill();
        } catch (e) { err.textContent = e.message; } finally { add.disabled = false; }
      });
      nodes.push(form);
    }
    nodes.push(el("p", { class: "em-note", text: "Entries can only be added, never edited or deleted. To correct one, add a new entry." }));
    const listBox = el("div", {}, el("p", { class: "em-loading", text: "Loading..." }));
    nodes.push(listBox);
    body.replaceChildren(...nodes);
    async function fill() {
      let rows;
      try { rows = arr(await api("GET", "/api/employees/" + encodeURIComponent(curId) + "/log"), "entries"); } catch (e) {
        listBox.replaceChildren(el("p", { class: "em-note is-err", text: "Couldn't load the log: " + e.message }));
        return;
      }
      if (!listBox.isConnected) return;
      if (!rows.length) { listBox.replaceChildren(el("p", { class: "em-note", text: "Nothing logged yet." })); return; }
      listBox.replaceChildren(el("ul", { class: "em-log" }, ...rows.map((r) => {
        const attend = r.kind === "warning" || r.kind === "incident";
        const by = (r.createdBy && r.createdBy.name) || r.createdByName || "";
        return el("li", {},
          el("span", { class: "em-d", text: fmt(r.date) }),
          el("div", {},
            attend ? el("span", { class: "hs-badge hs-badge-check", text: KIND_LABEL[r.kind] || r.kind }) : el("span", { class: "em-t", text: KIND_LABEL[r.kind] || str(r.kind) }),
            el("div", { class: "em-txt", text: str(r.body) }),
            el("div", { class: "em-by", text: "Written by " + (by || "unknown") + (r.createdAt ? " on " + fmtStamp(r.createdAt) : "") })));
      })));
    }
    await fill();
  }

  // ---------------------------------------------------------------- Documents
  async function renderDocs(body) {
    body.replaceChildren(el("p", { class: "em-loading", text: "Loading..." }));
    const id = curId;
    async function fill() {
      let rows;
      try { rows = arr(await api("GET", "/api/employees/" + encodeURIComponent(curId) + "/documents"), "documents"); } catch (e) {
        body.replaceChildren(el("p", { class: "em-note is-err", text: "Couldn't load the documents: " + e.message }));
        return;
      }
      if (curId !== id || tab !== "docs" || !body.isConnected) return;
      const nodes = [];
      if (!rows.length) nodes.push(el("p", { class: "em-note", text: "No documents yet." }));
      else nodes.push(el("table", { class: "em-tbl" },
        el("thead", {}, el("tr", {}, ...["File", "Added", "By", ""].map((h) => el("th", { text: h })))),
        el("tbody", {}, ...rows.map((r) => {
          const fname = (r.file && r.file.name) || "";
          const label = r.label || fname || "Document";
          const tr = el("tr");
          tr.append(el("td", { class: "em-nm", "data-label": "File" },
            el("a", { href: r.url || "/api/employees/" + encodeURIComponent(curId) + "/documents/" + r.id, target: "_blank", rel: "noopener", text: label }),
            fname && fname !== label ? el("span", { class: "em-sm", text: fname }) : null));
          tr.append(el("td", { "data-label": "Added", text: fmtStamp(r.createdAt) }));
          tr.append(el("td", { "data-label": "By", text: str((r.createdBy && r.createdBy.name) || "") }));
          const acts = el("td", { class: "em-acts" });
          if (canEdit) acts.append(btn("Remove", "hs-btn-sm hs-btn-stop", async () => {
            if (!confirm("Remove " + label + "? The file stays in the store and the audit log.")) return;
            try { await api("DELETE", "/api/employees/" + encodeURIComponent(curId) + "/documents/" + r.id); await fill(); } catch (e) { setStatus(e.message, true); }
          }, "Remove " + label));
          tr.append(acts);
          return tr;
        }))));
      if (canEdit) {
        const label = el("input", { class: "hs-input", type: "text", maxlength: 200, placeholder: "Label, for example Signed form", "aria-label": "Label" });
        const f = el("input", { class: "hs-input", type: "file", accept: "application/pdf,image/*", "aria-label": "File" });
        const add = el("button", { type: "submit", class: "hs-btn hs-btn-primary", text: "Add file" });
        const err = el("p", { class: "em-note is-err", role: "alert" });
        const form = el("form", { class: "em-inline", novalidate: true }, label, f, add);
        form.addEventListener("submit", async (ev) => {
          ev.preventDefault();
          err.textContent = "";
          if (!f.files || !f.files[0]) { err.textContent = "Choose a file first."; return; }
          const fd = new FormData();
          fd.append("label", label.value.trim());
          fd.append("file", f.files[0], f.files[0].name);
          add.disabled = true;
          try {
            const res = await api("POST", "/api/employees/" + encodeURIComponent(curId) + "/documents", fd);
            void res;
            if (/^w/.test(curId)) { await afterWrite(); return; }
            await fill();
          } catch (e) { err.textContent = e.message; add.disabled = false; }
        });
        nodes.push(form, err, el("p", { class: "em-blank", text: "Kept in the uploads folder, so the backup copies it. Signed forms, contracts, certificates and licences." }));
      }
      body.replaceChildren(...nodes);
    }
    await fill();
  }

  // ---------------------------------------------------------------- Add employee
  function addEmployee() {
    openAddDialog();
  }
  async function openAddDialog() {
    let unlinked = [];
    try {
      const rows = arr(await api("GET", "/api/employees?filter=current"), "employees");
      unlinked = rows.filter((r) => /^w\d+$/.test(String(r.id)));
    } catch (e) { /* the typed-name way still works */ }
    const fields = [];
    if (unlinked.length) {
      fields.push({ key: "workerId", label: "Board worker", type: "select", options: [["", "Someone new (type the name below)"], ...unlinked.map((r) => [r.workerId != null ? String(r.workerId) : String(r.id).slice(1), str(r.name)])], value: "", hint: "A board worker who has no employee file yet." });
    }
    fields.push(
      { key: "firstName", label: "First name" },
      { key: "surname", label: "Surname" },
      { key: "onBoard", label: "Also put on the board", type: "check", value: false });
    // 0.2.34 (docs/plans/employee-merge-plan.md): a name that looks like someone already here is warned
    // about once; Add anyway goes ahead.
    let warned = "";
    let dlg = null;
    const warnBox = el("div", { class: "em-alike", role: "alert", hidden: true });
    dlg = openDialog({
      title: "Add employee",
      note: "New people are added here only. Tick Also put on the board for someone who works on the board; the board shows their first name.",
      fields,
      conflict: false,
      submit: "Add employee",
      onSubmit: async (v) => {
        let body;
        if (v.workerId) body = { workerId: Number(v.workerId) };
        else {
          const first = str(v.firstName).trim();
          const sur = str(v.surname).trim();
          if (!first || !sur) throw new Error("Type a first name and a surname, or pick a board worker.");
          body = { firstName: first, surname: sur, onBoard: !!v.onBoard };
          const key = first.toLowerCase() + "|" + sur.toLowerCase();
          if (warned !== key) {
            let matches = [];
            try { matches = arr(await api("GET", "/api/employees/lookalike?" + new URLSearchParams({ firstName: first, surname: sur })), "matches"); } catch (e) { matches = []; }
            if (matches.length) {
              warned = key;
              const m = matches[0];
              const more = matches.length > 1 ? " (and " + (matches.length - 1) + " more)" : "";
              warnBox.replaceChildren(
                el("p", { text: first + " " + sur + " may already be here as " + str(m.name) + (m.onBoard ? " (board)" : "") + more + ". Open that file instead?" }),
                el("div", { class: "em-alike-acts" }, btn("Open that file", "hs-btn-sm", () => { dlg.close(); filter = "current"; openPerson(String(m.id), true).then(loadList); })));
              warnBox.hidden = false;
              const save = dlg.querySelector("button[type=submit]");
              if (save) save.textContent = "Add anyway";
              throw new Error("");
            }
          }
        }
        const res = await api("POST", "/api/employees", body);
        filter = "current";
        $("emQ").value = "";
        await loadList();
        loadDuplicates();
        if (res && res.id != null) await openPerson(String(res.id), true);
      },
    });
    const err = dlg.querySelector(".cc-dialog-error");
    if (err) err.before(warnBox);
  }

  // ---------------------------------------------------------------- Archive, Restore (0.2.34)
  function currentRef() {
    const p = person();
    return { id: String(p.id != null ? p.id : curId), name: str(p.name), onBoard: !!p.onBoard };
  }
  function archivePerson() {
    const p = person();
    openDialog({
      title: "Archive " + str(p.name),
      note: (p.onBoard
        ? "They leave Employees, the pay run, the pick lists and the board's worker list. Past board weeks, pay runs and bonuses keep their name. "
        : "They leave Employees, the pay run and the pick lists. Past pay runs and bonuses keep their name. ")
        + "Their qualification alerts stop. Restore, under the Archived filter, brings them back.",
      fields: [],
      submit: "Archive",
      conflict: false,
      onSubmit: async () => {
        await api("POST", "/api/employees/" + encodeURIComponent(curId) + "/archive");
        await afterWrite();
        loadDuplicates();
      },
    });
  }
  async function restorePerson() {
    try {
      await api("POST", "/api/employees/" + encodeURIComponent(curId) + "/restore");
      setStatus(str(person().name) + " restored.");
    } catch (e) { setStatus(e.message, true); return; }
    await afterWrite();
    loadDuplicates();
  }

  // ---------------------------------------------------------------- Merge into another file (0.2.34)
  const COUNT_LABEL = [
    ["timesheets", "timesheet", "timesheets"],
    ["dayNotes", "pay run note", "pay run notes"],
    ["details", "details form", "details forms"],
    ["bankAccounts", "bank account", "bank accounts"],
    ["quals", "qualification", "qualifications"],
    ["logEntries", "admin log entry", "admin log entries"],
    ["documents", "document", "documents"],
    ["bonusShares", "bonus share", "bonus shares"],
    ["bonusJobs", "bonus job ran or checked", "bonus jobs ran or checked"],
    ["bonusHolder", "bonus holder place", "bonus holder places"],
    ["alarmSlots", "alarm code", "alarm codes"],
    ["boardDays", "board day", "board days"],
    ["leave", "leave entry", "leave entries"],
    ["login", "login", "logins"],
  ];
  function mergeDialog(title) {
    const dlg = el("dialog", { class: "cc-dialog em-dialog em-mergedlg", "aria-label": title });
    document.body.append(dlg);
    dlg.addEventListener("close", () => dlg.remove());
    dlg.showModal();
    return dlg;
  }
  function frame(dlg, title, note, ...kids) {
    dlg.replaceChildren(el("div", { class: "cc-dialog-form" },
      el("h2", { class: "cc-dialog-title", text: title }),
      note ? el("p", { class: "cc-dialog-note", text: note }) : null,
      ...kids));
  }
  function sideBox(kind, x) {
    const facts = [x.onBoard ? "On the board" + (x.baseName && x.baseName !== x.name ? " as " + x.baseName : "") : "Not on the board"];
    if (x.login) facts.push("Login: " + x.login);
    if (x.archived) facts.push("Archived");
    return el("div", { class: "em-side is-" + kind },
      el("span", { class: "em-sidelabel", text: kind === "dup" ? "Duplicate (archived after)" : "Kept" }),
      el("span", { class: "em-sidename", text: str(x.name) }),
      el("span", { class: "em-sidesub", text: facts.join(" | ") }));
  }

  async function pickStep(dlg, dup) {
    let rows = [];
    try {
      const sets = await Promise.all(["current", "past", "archived"].map((f) => api("GET", "/api/employees?filter=" + f)));
      rows = sets.flatMap((x) => arr(x, "employees")).filter((r) => String(r.id) !== String(dup.id) && !r.mergedInto);
    } catch (e) { rows = []; }
    const input = el("input", { class: "hs-input", type: "search", placeholder: "Find the file to keep", "aria-label": "Find the file to keep", autocomplete: "off" });
    const box = el("div", { class: "em-picklist", role: "listbox", "aria-label": "Files" });
    const draw = () => {
      const q = input.value.trim().toLowerCase();
      const hits = rows.filter((r) => !q || str(r.name).toLowerCase().includes(q) || str(r.role).toLowerCase().includes(q)).slice(0, 40);
      box.replaceChildren(...(hits.length
        ? hits.map((r) => el("button", { type: "button", class: "em-pickrow", role: "option", on: { click: () => confirmStep(dlg, dup, { id: String(r.id), name: r.name }, () => pickStep(dlg, dup)) } },
          el("span", { class: "em-rowname", text: str(r.name) }),
          el("span", { class: "em-rowrole", text: r.archived ? "Archived" : str(r.role) || (r.workerId != null ? "Board worker" : "") })))
        : [el("p", { class: "em-empty", text: "Nobody matches." })]));
    };
    input.addEventListener("input", draw);
    frame(dlg, "Merge " + dup.name + " into another file", "Pick the file to keep. Everything on this file moves to it, and this file is archived as merged.",
      input, box, el("div", { class: "cc-dialog-actions" }, btn("Cancel", "hs-btn-quiet", () => dlg.close())));
    draw();
    input.focus();
  }

  async function confirmStep(dlg, dup, keep, back) {
    frame(dlg, "Merge files", "Checking what would move...");
    let pv;
    try { pv = await api("GET", "/api/employees/" + encodeURIComponent(dup.id) + "/merge-preview?into=" + encodeURIComponent(keep.id)); } catch (e) {
      frame(dlg, "Merge files", null, el("p", { class: "cc-dialog-error", role: "alert", text: e.message }),
        el("div", { class: "cc-dialog-actions" }, back ? btn("Back", "hs-btn-quiet", back) : null, btn("Close", "", () => dlg.close())));
      return;
    }
    const moves = COUNT_LABEL.filter(([k]) => pv.counts[k] > 0).map(([k, one, many]) => pv.counts[k] + " " + (pv.counts[k] === 1 ? one : many));
    const list = el("ul", { class: "em-moves" }, ...(moves.length ? moves.map((m) => el("li", { text: m })) : [el("li", { class: "em-muted", text: "Nothing else is attached to the duplicate." })]));
    const boardNote = pv.board === "both"
      ? "Both are on the board: board weeks, leave and a login move to the kept worker, which keeps its name and colour. The duplicate worker is archived."
      : pv.board === "link" ? "Only the duplicate is on the board: its board worker moves to the kept file." : "";
    const payNote = pv.joinsPayRun ? "The kept file is off the pay run and the duplicate is on it: the kept file goes on the pay run." : "";
    const clash = pv.clashes.length ? el("div", { class: "em-clash", role: "alert" }, ...pv.clashes.map((c) => el("p", { text: c }))) : null;
    const status = el("p", { class: "cc-dialog-error", role: "alert" });
    const yes = el("button", { type: "button", class: "hs-btn hs-btn-stop", text: "Merge" });
    yes.disabled = !pv.ok;
    yes.addEventListener("click", async () => {
      yes.disabled = true;
      status.textContent = "";
      try {
        const done = await api("POST", "/api/employees/" + encodeURIComponent(dup.id) + "/merge", { into: keep.id });
        dlg.close();
        filter = "current";
        await loadList();
        loadDuplicates();
        await openPerson(String(done.kept), true);
        setStatus(pv.dup.name + " was merged into " + pv.keep.name + ".");
      } catch (e) {
        status.textContent = e.message;
        yes.disabled = false;
      }
    });
    const swap = btn("Swap", "hs-btn-quiet", () => confirmStep(dlg, { id: String(pv.keep.id), name: pv.keep.name }, { id: String(pv.dup.id), name: pv.dup.name }, back));
    frame(dlg, "Merge files", "Everything on the duplicate moves to the file you keep. Blank details on the kept file are filled from the duplicate; anything that differed is written into one admin log entry on the kept file.",
      el("div", { class: "em-pair" }, sideBox("dup", pv.dup), sideBox("keep", pv.keep)),
      el("span", { class: "em-sidelabel", text: "Moves to the kept file" }), list,
      boardNote ? el("p", { class: "em-fhint", text: boardNote }) : null,
      payNote ? el("p", { class: "em-fhint", text: payNote }) : null,
      clash,
      el("p", { class: "em-warn", text: "The duplicate is archived and marked merged. A merge can't be undone." }),
      status,
      el("div", { class: "cc-dialog-actions" }, back ? btn("Back", "hs-btn-quiet", back) : null, swap, btn("Cancel", "hs-btn-quiet", () => dlg.close()), yes));
  }

  function openMerge(dup, keep) {
    const dlg = mergeDialog("Merge into another file");
    if (keep) confirmStep(dlg, dup, keep, null);
    else pickStep(dlg, dup);
    return dlg;
  }

  // ---------------------------------------------------------------- Possible duplicates (0.2.34)
  // Pairs whose names look alike (the Add dialog's rule), for editors only and only when there are any.
  async function loadDuplicates() {
    const box = $("emDup");
    if (!canEdit) { box.hidden = true; return; }
    let rows = [];
    try { rows = arr(await api("GET", "/api/employees/duplicates"), "duplicates"); } catch (e) { box.hidden = true; return; }
    box.hidden = rows.length === 0;
    if (!rows.length) return;
    const open = box.open;
    const who = (x) => str(x.name) + (x.onBoard ? " (board)" : "");
    box.replaceChildren(el("summary", { text: "Possible duplicates (" + rows.length + ")" }),
      el("div", { class: "em-dupbody" }, ...rows.map((d) => {
        const no = btn("Not the same person", "hs-btn-sm hs-btn-quiet", async () => {
          no.disabled = true;
          try { await api("POST", "/api/employees/not-duplicate", { a: String(d.a.id), b: String(d.b.id) }); } catch (e) { no.disabled = false; setStatus(e.message, true); return; }
          loadDuplicates();
        });
        return el("div", { class: "em-dupitem" },
          el("span", { class: "em-dupwhat", text: who(d.a) + " and " + who(d.b) }),
          el("div", { class: "em-dupbtns" },
            btn("Merge...", "hs-btn-sm", () => openMerge({ id: String(d.a.id), name: d.a.name }, { id: String(d.b.id), name: d.b.name })),
            no));
      })));
    box.open = open || rows.length <= 3;
  }

  $("emAdd").addEventListener("click", addEmployee);

  // ---------------------------------------------------------------- start, back button
  window.addEventListener("popstate", () => {
    const p = new URLSearchParams(location.search);
    const id = p.get("id");
    const t = location.hash.replace("#", "");
    if (TABS.some((x) => x[0] === t)) tab = t;
    if (id !== curId) {
      // An open dialog belongs to the person being left: its Save would write to the next one's file.
      for (const d of document.querySelectorAll("dialog.em-dialog[open]")) d.close();
      openPerson(id, false);
    } else if (file) renderFile();
  });

  async function start() {
    if (window.cc && window.cc.ready) { try { await window.cc.ready; } catch (e) { /* shell failed */ } }
    canEdit = can("users.admin");
    $("emAdd").hidden = !canEdit;
    loadDuplicates();
    const h = location.hash.replace("#", "");
    if (TABS.some((x) => x[0] === h)) tab = h;
    const idParam = params.get("id");
    showLayout();
    await loadList();
    let id = idParam;
    if (!id && !phone.matches) {
      const last = sget(LAST_KEY);
      if (last && list.some((r) => String(r.id) === last)) id = last;
      // As the Jobs page: with no remembered person, open the first one (desktop only).
      else if (list.length) id = String(list[0].id);
    }
    if (id) await openPerson(id, false);
    else { curId = null; showLayout(); }
  }
  start();
})();
