// Documents page: admin files in folders. Talks to /api/documents (routes/documents.js,
// docs/plans/documents-plan.md). Files open through /api/files/:id. All text from the server is put
// in the page with textContent, never as HTML.
(function () {
  "use strict";

  const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  // The server is the real check; this just saves a wasted upload.
  const ALLOWED_EXT = ["pdf", "xlsx", "xls", "csv", "docx", "png", "jpg", "jpeg"];
  const MAX_BYTES = 25 * 1024 * 1024;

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
  const $ = (id) => document.getElementById(id);

  function fmtStamp(iso) {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    const parts = {};
    for (const p of new Intl.DateTimeFormat("en-AU", {
      timeZone: "Australia/Sydney",
      day: "numeric",
      month: "numeric",
      year: "numeric",
    }).formatToParts(d)) parts[p.type] = p.value;
    return `${parts.day} ${MONTH_SHORT[Number(parts.month) - 1]} ${parts.year}`;
  }
  function fmtDate(ymd) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd || "");
    return m ? `${Number(m[3])} ${MONTH_SHORT[Number(m[2]) - 1]} ${m[1]}` : String(ymd || "");
  }
  function fmtSize(n) {
    if (n < 1024) return n + " B";
    if (n < 1024 * 1024) return (n / 1024).toFixed(n < 10240 ? 1 : 0) + " KB";
    return (n / (1024 * 1024)).toFixed(1) + " MB";
  }

  function toLogin() {
    location.href = "/login.html?next=" + encodeURIComponent(location.pathname + location.search);
    return new Promise(() => {});
  }
  async function readError(res) {
    const body = await res.json().catch(() => ({}));
    return new Error(body.error || `Request failed (${res.status})`);
  }
  const call = (path, options) => api(path, options);
  async function postForm(path, form) {
    const res = await fetch(path, { method: "POST", body: form, credentials: "same-origin" });
    if (res.status === 401) return toLogin();
    if (!res.ok) throw await readError(res);
    return res.json();
  }

  // --- state ---------------------------------------------------------------------------------
  let seq = 0; // the newest list request wins
  let folders = [];
  const dlg = $("dlg");

  function setMessage(msg, kind) {
    const m = $("message");
    m.textContent = msg || "";
    m.className = "dc-message " + (kind || "");
  }

  // --- the list -------------------------------------------------------------------------------
  function expiryCell(d) {
    const td = el("td", { class: "dc-exp" });
    if (d.expiryState === "none") return td;
    if (d.expiryState === "out") td.append(el("span", { class: "dc-exp-out", text: "Expired" }));
    else if (d.expiryState === "soon") {
      const n = d.expiryDays;
      td.append(el("span", { class: "dc-exp-soon", text: n === 0 ? "Expires today" : `Expires in ${n} ${n === 1 ? "day" : "days"}` }));
    }
    td.append(el("span", { class: "dc-exp-date", text: fmtDate(d.expiry) }));
    return td;
  }

  function docRow(d) {
    const title = el("td", { class: "dc-title" });
    // Opens in a new tab: a PDF inline, anything else downloads with its own name.
    title.append(el("a", { href: d.file.url, target: "_blank", rel: "noopener", text: d.title }));
    if (d.notes) title.append(el("span", { class: "dc-notes", text: d.notes }));
    const file = el("td", null, el("span", { text: d.file.name }), el("span", { class: "dc-fname", text: fmtSize(d.file.size) }));
    const by = el("td", { class: "dc-when" }, el("span", { text: d.uploadedBy ? d.uploadedBy.name : "" }), el("span", { class: "dc-by", text: fmtStamp(d.createdAt) }));
    const edit = el("button", { type: "button", class: "hs-btn", text: "Edit" });
    edit.addEventListener("click", () => openEdit(d));
    const rep = el("button", { type: "button", class: "hs-btn", text: "Replace file" });
    rep.addEventListener("click", () => openReplace(d));
    const rm = el("button", { type: "button", class: "hs-btn hs-btn-stop", text: "Remove" });
    rm.addEventListener("click", () => openRemove(d));
    return el("tr", null, title, file, expiryCell(d), by, el("td", { class: "dc-acts" }, edit, rep, rm));
  }

  function folderBlock(f, docs, searching) {
    const rename = el("button", { type: "button", class: "hs-btn", text: "Rename" });
    rename.addEventListener("click", () => openRenameFolder(f));
    const rm = el("button", { type: "button", class: "hs-btn hs-btn-stop", text: "Remove" });
    rm.addEventListener("click", () => openRemoveFolder(f));
    const head = el(
      "div",
      { class: "hs-sectionbar" },
      el("h2", { text: f.name }),
      el("span", { class: "dc-folder-n", text: docs.length + (docs.length === 1 ? " document" : " documents") }),
      el("span", { class: "dc-folder-acts" }, rename, rm)
    );
    const block = el("section", { class: "dc-folder" }, head);
    if (!docs.length) {
      block.append(el("div", { class: "dc-folder-empty", text: searching ? "No documents match." : "This folder is empty." }));
      return block;
    }
    const tbody = el("tbody");
    for (const d of docs) tbody.append(docRow(d));
    const table = el(
      "table",
      { class: "hs-table dc-table" },
      el(
        "thead",
        null,
        el("tr", null, el("th", { text: "Document" }), el("th", { text: "File" }), el("th", { text: "Expiry" }), el("th", { text: "Uploaded by" }), el("th", { text: "" }))
      ),
      tbody
    );
    block.append(el("div", { class: "dc-wrap" }, table));
    return block;
  }

  function render() {
    const q = $("q").value.trim().toLowerCase();
    const box = $("folders");
    box.replaceChildren();
    let shown = 0;
    let total = 0;
    for (const f of folders) {
      total += f.documents.length;
      const docs = q ? f.documents.filter((d) => (d.title + " " + d.notes).toLowerCase().includes(q)) : f.documents;
      // While searching, folders with no match are left out.
      if (q && !docs.length) continue;
      shown += docs.length;
      box.append(folderBlock(f, docs, !!q));
    }
    const none = !folders.length;
    $("empty").hidden = !none && !(q && !shown);
    if (none) $("empty").textContent = "No folders yet. Use New folder to make one, then Upload document.";
    else if (q && !shown) $("empty").textContent = "No documents match.";
    $("count").textContent = (q ? `${shown} of ${total}` : String(total)) + (total === 1 ? " document" : " documents");
    $("upload").disabled = none;
  }

  async function load() {
    const mine = ++seq;
    try {
      const data = await call("/api/documents");
      if (mine !== seq) return;
      folders = data.folders || [];
      render();
    } catch (e) {
      if (mine !== seq) return;
      $("count").textContent = "";
      setMessage("Could not load the documents: " + e.message, "err");
    }
  }

  // --- dialogs ----------------------------------------------------------------------------------
  dlg.addEventListener("mousedown", (e) => {
    if (e.target === dlg) dlg.close();
  });
  function errorLine() {
    return el("p", { class: "cc-dialog-error", role: "alert" });
  }
  function field(label, node, id) {
    return el("div", { class: "cc-field" }, el("label", { class: "cc-field-label", for: id, text: label }), node);
  }
  function closeBtn(label) {
    const b = el("button", { type: "button", class: "hs-btn hs-btn-quiet", text: label || "Cancel" });
    b.addEventListener("click", () => dlg.close());
    return b;
  }
  function show(root) {
    dlg.replaceChildren(root);
    if (!dlg.open) dlg.showModal();
  }
  async function busy(root, errEl, fn) {
    const btns = [...root.querySelectorAll("button")];
    const was = btns.map((b) => b.disabled);
    btns.forEach((b) => (b.disabled = true));
    errEl.textContent = "";
    try {
      await fn();
    } catch (e) {
      errEl.textContent = e.message;
    } finally {
      btns.forEach((b, i) => (b.disabled = was[i]));
    }
  }
  function folderSelect(id, value) {
    const sel = el("select", { id, class: "hs-input" });
    for (const f of folders) sel.append(el("option", { value: String(f.id), text: f.name }));
    if (value != null) sel.value = String(value);
    return sel;
  }
  function checkFile(f) {
    if (!f) throw new Error("Choose a file");
    const ext = (f.name.split(".").pop() || "").toLowerCase();
    if (f.name.indexOf(".") < 0 || !ALLOWED_EXT.includes(ext)) {
      throw new Error("That file type isn't allowed. Use PDF, xlsx, xls, CSV, docx, PNG or JPEG.");
    }
    if (f.size === 0) throw new Error("That file is empty");
    if (f.size > MAX_BYTES) throw new Error("That file is too big (25 MB at most)");
  }
  // A half-typed date reads as "": without this the document would save with no expiry, and no bell.
  function checkExpiry(input) {
    if (input.validity.badInput) throw new Error("Expiry must be a whole date");
  }
  const FILE_ACCEPT = ALLOWED_EXT.map((x) => "." + x).join(",");
  const FILE_HINT = "PDF, Excel (xlsx, xls), CSV, Word (docx), PNG or JPEG, up to 25 MB.";

  function folderNameDialog(heading, id, current, submit) {
    const err = errorLine();
    const name = el("input", { id: "fdName", class: "hs-input", type: "text", maxlength: "100", autocomplete: "off", required: true });
    name.value = current || "";
    const save = el("button", { type: "submit", class: "hs-btn hs-btn-primary", text: "Save" });
    const root = el(
      "form",
      { class: "cc-dialog-form", novalidate: true },
      el("h2", { class: "cc-dialog-title", id: "dlgTitle", text: heading }),
      field("Folder name", name, "fdName"),
      err,
      el("div", { class: "cc-dialog-actions" }, closeBtn(), save)
    );
    root.addEventListener("submit", (ev) => {
      ev.preventDefault();
      busy(root, err, async () => {
        if (!name.value.trim()) throw new Error("Folder name is required");
        await submit(name.value.trim());
        if (root.isConnected) dlg.close(); // another form may be open by now
        await load();
      });
    });
    show(root);
    name.focus();
    name.select();
  }
  function openNewFolder() {
    folderNameDialog("New folder", "new", "", async (name) => {
      await call("/api/documents/folders", { method: "POST", body: JSON.stringify({ name }) });
      setMessage("Folder created", "ok");
    });
  }
  function openRenameFolder(f) {
    folderNameDialog("Rename folder", f.id, f.name, async (name) => {
      if (name !== f.name) await call("/api/documents/folders/" + f.id, { method: "PATCH", body: JSON.stringify({ name }) });
      setMessage("Folder renamed", "ok");
    });
  }
  function openRemoveFolder(f) {
    const err = errorLine();
    const yes = el("button", { type: "button", class: "hs-btn hs-btn-stop", text: "Remove folder" });
    const root = el(
      "div",
      { class: "cc-dialog-form" },
      el("h2", { class: "cc-dialog-title", id: "dlgTitle", text: "Remove this folder?" }),
      el("p", { class: "cc-dialog-note", text: `${f.name} will be removed. A folder that still holds documents can't be removed.` }),
      err,
      el("div", { class: "cc-dialog-actions" }, closeBtn("Keep it"), yes)
    );
    yes.addEventListener("click", () => {
      busy(root, err, async () => {
        await call("/api/documents/folders/" + f.id, { method: "DELETE" });
        if (root.isConnected) dlg.close(); // another form may be open by now
        await load();
        setMessage("Folder removed", "ok");
      });
    });
    show(root);
  }

  function openUpload() {
    const err = errorLine();
    const title = el("input", { id: "upTitle", class: "hs-input", type: "text", maxlength: "200", autocomplete: "off", required: true });
    const folder = folderSelect("upFolder", null);
    const expiry = el("input", { id: "upExpiry", class: "hs-input", type: "date" });
    const notes = el("textarea", { id: "upNotes", class: "hs-input", maxlength: "2000", rows: "3" });
    const file = el("input", { id: "upFile", class: "hs-input", type: "file", accept: FILE_ACCEPT });
    const save = el("button", { type: "submit", class: "hs-btn hs-btn-primary", text: "Upload" });
    const root = el(
      "form",
      { class: "cc-dialog-form", novalidate: true },
      el("h2", { class: "cc-dialog-title", id: "dlgTitle", text: "Upload document" }),
      field("Title", title, "upTitle"),
      el("div", { class: "dc-two" }, field("Folder", folder, "upFolder"), field("Expiry date (optional)", expiry, "upExpiry")),
      field("Notes", notes, "upNotes"),
      field("File", file, "upFile"),
      el("p", { class: "dc-hint", text: FILE_HINT }),
      err,
      el("div", { class: "cc-dialog-actions" }, closeBtn(), save)
    );
    // The title starts from the file's name until the person types their own.
    let touched = false;
    title.addEventListener("input", () => {
      touched = true;
    });
    file.addEventListener("change", () => {
      const f = file.files && file.files[0];
      if (f && !touched) title.value = f.name.replace(/\.[^.]+$/, "");
    });
    root.addEventListener("submit", (ev) => {
      ev.preventDefault();
      busy(root, err, async () => {
        const f = file.files && file.files[0];
        checkFile(f);
        if (!title.value.trim()) throw new Error("Title is required");
        checkExpiry(expiry);
        const form = new FormData();
        form.append("title", title.value.trim());
        form.append("folderId", folder.value);
        form.append("notes", notes.value);
        form.append("expiry", expiry.value);
        form.append("file", f, f.name);
        await postForm("/api/documents", form);
        if (root.isConnected) dlg.close(); // another form may be open by now
        await load();
        setMessage("Document uploaded", "ok");
      });
    });
    show(root);
    title.focus();
  }

  function openEdit(d) {
    const err = errorLine();
    const title = el("input", { id: "edTitle", class: "hs-input", type: "text", maxlength: "200", autocomplete: "off", required: true });
    title.value = d.title;
    const folder = folderSelect("edFolder", d.folderId);
    const expiry = el("input", { id: "edExpiry", class: "hs-input", type: "date" });
    expiry.value = d.expiry || "";
    const notes = el("textarea", { id: "edNotes", class: "hs-input", maxlength: "2000", rows: "3" });
    notes.value = d.notes || "";
    const save = el("button", { type: "submit", class: "hs-btn hs-btn-primary", text: "Save" });
    const root = el(
      "form",
      { class: "cc-dialog-form", novalidate: true },
      el("h2", { class: "cc-dialog-title", id: "dlgTitle", text: "Edit document" }),
      el("p", { class: "cc-dialog-note", text: "File: " + d.file.name }),
      field("Title", title, "edTitle"),
      el("div", { class: "dc-two" }, field("Folder", folder, "edFolder"), field("Expiry date (optional)", expiry, "edExpiry")),
      field("Notes", notes, "edNotes"),
      err,
      el("div", { class: "cc-dialog-actions" }, closeBtn(), save)
    );
    root.addEventListener("submit", (ev) => {
      ev.preventDefault();
      busy(root, err, async () => {
        checkExpiry(expiry);
        const patch = {};
        if (title.value.trim() !== d.title) {
          if (!title.value.trim()) throw new Error("Title is required");
          patch.title = title.value.trim();
        }
        if (Number(folder.value) !== d.folderId) patch.folderId = Number(folder.value);
        if (expiry.value !== (d.expiry || "")) patch.expiry = expiry.value;
        if (notes.value.trim() !== (d.notes || "")) patch.notes = notes.value;
        if (!Object.keys(patch).length) {
          dlg.close();
          return;
        }
        await call("/api/documents/" + d.id, { method: "PATCH", body: JSON.stringify(patch) });
        if (root.isConnected) dlg.close(); // another form may be open by now
        await load();
        setMessage("Document saved", "ok");
      });
    });
    show(root);
    title.focus();
  }

  function openReplace(d) {
    const err = errorLine();
    const file = el("input", { id: "rpFile", class: "hs-input", type: "file", accept: FILE_ACCEPT });
    const save = el("button", { type: "submit", class: "hs-btn hs-btn-primary", text: "Replace" });
    const root = el(
      "form",
      { class: "cc-dialog-form", novalidate: true },
      el("h2", { class: "cc-dialog-title", id: "dlgTitle", text: "Replace file" }),
      el("p", { class: "cc-dialog-note", text: `${d.title}: the current file (${d.file.name}) will no longer be available.` }),
      field("New file", file, "rpFile"),
      el("p", { class: "dc-hint", text: FILE_HINT }),
      err,
      el("div", { class: "cc-dialog-actions" }, closeBtn(), save)
    );
    root.addEventListener("submit", (ev) => {
      ev.preventDefault();
      busy(root, err, async () => {
        const f = file.files && file.files[0];
        checkFile(f);
        const form = new FormData();
        form.append("file", f, f.name);
        await postForm("/api/documents/" + d.id + "/file", form);
        if (root.isConnected) dlg.close(); // another form may be open by now
        await load();
        setMessage("File replaced", "ok");
      });
    });
    show(root);
    file.focus();
  }

  function openRemove(d) {
    const err = errorLine();
    const yes = el("button", { type: "button", class: "hs-btn hs-btn-stop", text: "Remove document" });
    const root = el(
      "div",
      { class: "cc-dialog-form" },
      el("h2", { class: "cc-dialog-title", id: "dlgTitle", text: "Remove this document?" }),
      el("p", { class: "cc-dialog-note", text: `${d.title} will be hidden and its file can no longer be opened.` }),
      err,
      el("div", { class: "cc-dialog-actions" }, closeBtn("Keep it"), yes)
    );
    yes.addEventListener("click", () => {
      busy(root, err, async () => {
        await call("/api/documents/" + d.id, { method: "DELETE" });
        if (root.isConnected) dlg.close(); // another form may be open by now
        await load();
        setMessage("Document removed", "ok");
      });
    });
    show(root);
  }

  // --- start -------------------------------------------------------------------------------------
  $("q").addEventListener("input", render);
  $("newFolder").addEventListener("click", openNewFolder);
  $("upload").addEventListener("click", openUpload);
  load();
})();
