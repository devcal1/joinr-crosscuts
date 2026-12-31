// Job create/edit page (job.html or job.html?id=N). Talks to /api/job-records.
(function () {
  // The one list of pipeline stages, shared with the Pipeline board (jobprogress.js).
  // 0.2.1 (docs/plans/m22-project-jobs.md section 2): design_ordering shows as Projects or Ordering;
  // the page works in the shown names (job.pipelineStage), which the server takes as move targets.
  const STAGES = window.JobProgress.STAGES;
  // Set automatically by the board (and later accounts); only users.admin may set them by hand.
  const DERIVED = new Set(["on_board", "complete", "invoiced"]);
  const MANUAL = ["quoted", "won", "projects", "ordering", "ready_to_cut", "lost", "archived"];
  const shownStage = (j) => (j ? j.pipelineStage || j.stage : null);
  // Mirror of jobstage.allowedTargets (docs/plans/m3-contracts.md section 2); the server stays authoritative.
  function allowedTargets(from) {
    if (from === "on_board") return [];
    if (from === "complete" || from === "invoiced") return ["archived"];
    return MANUAL.filter((s) => s !== from);
  }

  // This Sydney week's Monday (YYYY-MM-DD), to match lib/time.js sydneyMonday.
  function sydneyMondayStr() {
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney", year: "numeric", month: "2-digit", day: "2-digit" })
      .format(new Date()).split("-").map(Number);
    const d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    return d.toISOString().slice(0, 10);
  }
  // The server refuses a non-admin hand move while the job has week rows this week or
  // later, whatever its stage. onBoardWeeks lists its week starts.
  function boardLocked(j) {
    if (!j) return false;
    if (j.stage === "on_board") return true;
    // Complete and invoiced are exempt (finished rows; archived is their only target).
    if (j.stage === "complete" || j.stage === "invoiced") return false;
    const mon = sydneyMondayStr();
    return Array.isArray(j.onBoardWeeks) && j.onBoardWeeks.some((w) => w >= mon);
  }

  // Permissions come from the shell (window.cc.can) when it is present. If it is
  // not, assume allowed: the server enforces everything regardless.
  function can(key) {
    return window.cc && typeof window.cc.can === "function" ? !!window.cc.can(key) : true;
  }

  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  function fmtDate(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || "");
    return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : s || "";
  }
  const sydneyToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  // "20 Oct", with the year when it isn't this one.
  function fmtShort(s) {
    const t = fmtDate(s);
    return t.endsWith(" " + sydneyToday().slice(0, 4)) ? t.slice(0, -5) : t;
  }
  function fmtTimeAmPm(t) {
    const m = /^(\d{2}):(\d{2})$/.exec(t || "");
    return m ? `${((+m[1] + 11) % 12) + 1}:${m[2]} ${+m[1] < 12 ? "am" : "pm"}` : "";
  }
  const fmtWeekday = (s) => new Date(s + "T00:00:00Z").toLocaleDateString("en-AU", { timeZone: "UTC", weekday: "short" }) + " " + fmtShort(s);

  // --- field definitions: key (API name), label, input type, group ----------
  // type: text | tel | email | textarea | int | bool3 | benchtop | date | url | money | stage | archived | materials
  // (materials is read-only here: the Materials ordered button sets it, never the form)
  const GROUPS = [
    {
      title: "Job",
      fields: [
        { key: "name", label: "Job name", type: "text", wide: true, required: true },
        { key: "stage", label: "Stage", type: "stage" },
        { key: "jobType", label: "Job type", type: "text", hint: "e.g. kitchen, vanity, wardrobe" },
        { key: "quoteNumber", label: "Quote number", type: "text", hint: "e.g. JRQ22961; printed on the invoices" },
      ],
    },
    {
      title: "Client",
      fields: [
        { key: "clientName", label: "Client name", type: "text" },
        { key: "clientPhone", label: "Phone", type: "tel" },
        { key: "clientEmail", label: "Email", type: "email" },
        { key: "clientAbn", label: "Client ABN", type: "text", hint: "Optional. Printed on invoices." },
        { key: "clientPo", label: "Client PO", type: "text", hint: "Optional. The client's own order number; printed on invoices as Your PO." },
        { key: "siteAddress", label: "Site address", type: "text", wide: true },
      ],
    },
    {
      title: "Spec",
      fields: [
        { key: "sheetCount", label: "Sheets", type: "int" },
        { key: "isTwoPac", label: "Two-pac", type: "bool3" },
        { key: "benchtop", label: "Benchtop", type: "benchtop" },
      ],
    },
    {
      title: "Value",
      valueOnly: true,
      fields: [{ key: "valueCents", label: "Value (AUD)", type: "money", hint: "Dollars. Stored as cents." }],
    },
    {
      title: "Dates",
      fields: [
        { key: "enquiryDate", label: "Enquiry", type: "date" },
        { key: "quotedDate", label: "Quoted", type: "date" },
        { key: "wonDate", label: "Won", type: "date" },
        { key: "designSignedOffDate", label: "Design signed off", type: "date" },
        { key: "materialsOrderedDate", label: "Materials ordered", type: "materials" },
        { key: "readyToCutDate", label: "Ready to cut", type: "date" },
        // 0.2.2 (m23-contracts section 4): the project manager's date; Promised is the confirmed one.
        { key: "requestedInstallDate", label: "Requested install", type: "date" },
        { key: "promisedInstallDate", label: "Promised install", type: "date" },
        { key: "completedDate", label: "Completed", type: "date" },
      ],
    },
    {
      title: "Links",
      fields: [
        { key: "designFolderUrl", label: "Design folder", type: "url", wide: true },
        { key: "joinrQuoteUrl", label: "Joinr quote", type: "url", wide: true },
        { key: "externalRef", label: "External reference", type: "text", hint: "Must be unique across jobs." },
      ],
    },
    {
      title: "Notes",
      fields: [
        { key: "notes", label: "Notes", type: "textarea", wide: true },
        { key: "archived", label: "Archived (hidden from default lists and the board job picker)", type: "archived", wide: true },
      ],
    },
  ];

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

  const params = new URLSearchParams(location.search);
  const idParam = params.get("id");
  const jobId = idParam && /^\d+$/.test(idParam) ? Number(idParam) : null;
  const isNew = jobId == null;

  const formEl = document.getElementById("form");
  const titleEl = document.getElementById("title");
  const metaEl = document.getElementById("meta");
  const stageLineEl = document.getElementById("stageLine");
  const peopleEl = document.getElementById("people");
  const bannerEl = document.getElementById("banner");
  const invoicesEl = document.getElementById("invoices");
  const invoicesBody = document.getElementById("invoicesBody");

  const INVOICE_KINDS = { deposit: "Deposit", progress: "Progress", final: "Final", extra: "Extra" };
  const INVOICE_BADGE = { pending: "hs-badge-na", due: "hs-badge-check", issued: "hs-badge-na", paid: "hs-badge-teal", waived: "hs-badge-na", void: "hs-badge-na" };
  // $12,345.67 from integer cents (no float arithmetic).
  function fmtMoneyCents(c) {
    if (c == null) return "";
    const a = Math.abs(c);
    return (c < 0 ? "-" : "") + "$" + String(Math.floor(a / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ",") + "." + String(a % 100).padStart(2, "0");
  }

  let job = null; // last server copy (null while creating)
  let inputs = {}; // key -> element
  let statusEl = null;
  let saveBtn = null;

  // --- value <-> input conversion -------------------------------------------
  function toInput(f, v) {
    switch (f.type) {
      case "money":
        return v == null ? "" : (v / 100).toFixed(2);
      case "bool3":
        return v == null ? "" : v ? "1" : "0";
      case "archived":
        return !!v;
      default:
        return v == null ? "" : String(v);
    }
  }

  // Returns the API value for an input, or throws Error with a message.
  function fromInput(f, node) {
    if (f.type === "archived") return node.checked;
    // A half-typed date or number reads as "", which would clear the saved one.
    if (node.validity && node.validity.badInput) throw new Error(`${f.label} is not finished: complete it or clear it`);
    const raw = node.value.trim();
    switch (f.type) {
      case "textarea":
        return node.value; // notes keep their whitespace; "" clears
      case "int": {
        if (raw === "") return null;
        if (!/^\d+$/.test(raw)) throw new Error(`${f.label} must be a whole number`);
        return Number(raw);
      }
      case "money": {
        if (raw === "") return null;
        const cleaned = raw.replace(/[$,\s]/g, "");
        if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) throw new Error(`${f.label} must be a dollar amount like 1250.50`);
        return Math.round(Number(cleaned) * 100);
      }
      case "bool3":
        return raw === "" ? null : raw === "1";
      case "url":
        if (raw !== "" && !/^https?:\/\/\S+$/i.test(raw)) throw new Error(`${f.label} must start with http:// or https://`);
        return raw === "" ? null : raw;
      case "stage":
        return raw === "" ? null : raw;
      default:
        return raw === "" ? null : raw;
    }
  }

  // --- building the form -----------------------------------------------------
  function buildInput(f) {
    let node;
    const common = { id: "f-" + f.key, name: f.key };
    switch (f.type) {
      case "textarea":
        node = el("textarea", { ...common, class: "hs-input" });
        break;
      case "stage":
        node = el("select", { ...common, class: "hs-input" });
        for (const [v, label] of STAGES) {
          const opt = el("option", { value: v, text: label + (DERIVED.has(v) ? " (automatic)" : "") });
          node.append(opt);
        }
        break;
      case "bool3":
        node = el("select", { ...common, class: "hs-input" });
        node.append(el("option", { value: "", text: "Not set" }), el("option", { value: "1", text: "Yes" }), el("option", { value: "0", text: "No" }));
        break;
      case "benchtop":
        node = el("select", { ...common, class: "hs-input" });
        node.append(
          el("option", { value: "", text: "Not set" }),
          el("option", { value: "laminate", text: "Laminate" }),
          el("option", { value: "stone", text: "Stone" }),
          el("option", { value: "none", text: "None" })
        );
        break;
      case "archived":
        node = el("input", { ...common, type: "checkbox" });
        break;
      case "materials": {
        // Read-only: the date is set by the Materials ordered button in the Orders section,
        // which also starts the progress invoice.
        node = el("div", { id: common.id, class: "matordered" });
        const when = el("span", { class: "matordered-when" });
        node.append(when);
        node.__when = when;
        break;
      }
      case "date":
        node = el("input", { ...common, class: "hs-input", type: "date" });
        break;
      case "int":
        node = el("input", { ...common, class: "hs-input", type: "number", min: "0", step: "1", inputmode: "numeric" });
        break;
      case "money":
        node = el("input", { ...common, class: "hs-input", type: "text", inputmode: "decimal", placeholder: "0.00" });
        break;
      case "url":
        node = el("input", { ...common, class: "hs-input", type: "url", placeholder: "https://" });
        break;
      case "tel":
        node = el("input", { ...common, class: "hs-input", type: "tel" });
        break;
      case "email":
        node = el("input", { ...common, class: "hs-input", type: "email" });
        break;
      default:
        node = el("input", { ...common, class: "hs-input", type: "text" });
    }
    return node;
  }

  function showValueField() {
    if (isNew) return can("jobs.value");
    return job != null && "valueCents" in job; // server omits it without jobs.value
  }

  // One field: its label, input (registered in `inputs`), hint and link-out.
  function buildField(f) {
    const node = buildInput(f);
    inputs[f.key] = node;
    const field = el("div", { class: "field" + (f.wide ? " wide" : "") });
    if (f.type === "archived") {
      field.append(
        el("label", { for: node.id, class: "jobs-check" }, node, document.createTextNode(" " + f.label))
      );
    } else {
      field.append(el("label", { for: node.id, text: f.label + (f.required ? " *" : "") }), node);
    }
    if (f.hint) field.append(el("div", { class: "hint muted", text: f.hint }));
    if (f.type === "url") {
      const out = el("a", { class: "linkout", target: "_blank", rel: "noopener noreferrer", hidden: true, text: "Open link" });
      field.append(out);
      const sync = () => {
        const v = node.value.trim();
        out.hidden = !/^https?:\/\/\S+$/i.test(v);
        if (!out.hidden) out.href = v;
      };
      node.addEventListener("input", sync);
      node.__sync = sync;
    }
    return field;
  }

  function buildForm() {
    if (!isNew) return buildCards();
    formEl.replaceChildren();
    inputs = {};
    for (const g of GROUPS) {
      if (g.valueOnly && !showValueField()) continue;
      const grid = el("div", { class: "grid" });
      for (const f of g.fields) grid.append(buildField(f));
      formEl.append(el("fieldset", {}, el("legend", { class: "hs-sectionbar", text: g.title }), grid));
    }

    const actions = el("div", { class: "jobform-actions" });
    statusEl = el("div", { class: "status muted", role: "status" });
    saveBtn = el("button", { type: "submit", class: "hs-btn hs-btn-primary", text: isNew ? "Create job" : "Save changes" });
    actions.append(statusEl, el("a", { class: "hs-btn hs-btn-quiet", href: "/jobs.html", text: "Cancel" }), saveBtn);
    formEl.append(actions);
  }

  // ---- Overview cards (0.2.26, docs/plans/jobpage-contracts.md section A; two cards since 0.2.61) ----
  // Progress (the stages with their dates, then the dates that are not a stage) and Details (only what is
  // filled in, then one line naming what is not). Each has one Edit (jobs.edit) with all its fields, PATCHing
  // only the ones that changed. One card is open at a time; unsaved edits ask before switching or leaving.
  // A new job keeps the full form above. The notes are edited on the Notes tab (jobnotes.js).
  const CARDS = [
    { key: "dates", title: "Progress", edit: "Edit dates", fields: ["enquiryDate", "quotedDate", "wonDate", "designSignedOffDate", "materialsOrderedDate", "readyToCutDate", "requestedInstallDate", "promisedInstallDate", "completedDate"] },
    {
      key: "details",
      title: "Details",
      edit: "Edit",
      fields: ["name", "stage", "jobType", "quoteNumber", "archived", "clientName", "clientPhone", "clientEmail", "clientAbn", "clientPo", "siteAddress", "sheetCount", "isTwoPac", "benchtop", "valueCents", "designFolderUrl", "joinrQuoteUrl", "externalRef"],
      heads: { name: "Job", clientName: "Client", sheetCount: "Spec and value", designFolderUrl: "Links" },
    },
  ];
  const FIELD = {};
  for (const g of GROUPS) for (const f of g.fields) FIELD[f.key] = f;
  let cardBoxes = {}; // card key -> section element
  let openCard = null; // the card being edited, or null
  let statusCard = "dates"; // the card whose foot shows statusEl

  const cardOf = (key) => CARDS.find((c) => c.key === key);
  function cardFields(c) {
    return c.fields.filter((k) => !(k === "valueCents" && !showValueField())).map((k) => FIELD[k]);
  }

  // ---- read mode ----

  // The check measure to show: the next one booked, else the last one done.
  function checkMeasure() {
    const all = window.JobProject && window.JobProject.data ? window.JobProject.data.checkMeasures : [];
    const booked = all.filter((c) => c.status === "booked").sort((a, b) => (a.date + (a.time || "")).localeCompare(b.date + (b.time || "")));
    return booked.find((c) => c.date >= sydneyToday()) || booked[0] || all.find((c) => c.status === "done") || null;
  }

  function keyDates() {
    const out = [];
    const add = (label, text, off) => out.push(el("span", { class: "ov-date" }, el("span", { class: "ov-k", text: label }), " ", el("span", { class: off ? "muted" : "ov-datev", text })));
    if (job.enquiryDate) add("Enquiry", fmtDate(job.enquiryDate));
    const cm = checkMeasure();
    if (cm) add("Check measure", fmtWeekday(cm.date) + (cm.time ? ", " + fmtTimeAmPm(cm.time) : "") + (cm.status === "done" ? " (done)" : ""));
    if (job.requestedInstallDate) add("Requested install", fmtDate(job.requestedInstallDate));
    if (job.promisedInstallDate) add("Promised install", fmtDate(job.promisedInstallDate));
    else if (job.requestedInstallDate) add("Promised install", "Scheduling confirms it", true);
    const dated = CARDS[0].fields.some((k) => job[k]);
    if (!out.length && !dated) out.push(el("span", { class: "muted", text: "No dates entered yet." }));
    if (boardLocked(job)) out.push(el("span", { class: "muted", text: "This job moves with the board." }));
    return el("div", { class: "ov-dates" }, ...out);
  }

  // The job's spec on one row: "38 sheets, two-pac, stone benchtop".
  function specText() {
    const bits = [];
    if (job.sheetCount != null) bits.push(job.sheetCount + (job.sheetCount === 1 ? " sheet" : " sheets"));
    if (job.isTwoPac != null) bits.push(job.isTwoPac ? "two-pac" : "no two-pac");
    if (job.benchtop) bits.push(job.benchtop === "none" ? "no benchtop" : job.benchtop + " benchtop");
    const t = bits.join(", ");
    return t.charAt(0).toUpperCase() + t.slice(1);
  }

  function link(url, text) {
    if (!/^https?:\/\/\S+$/i.test(url)) return document.createTextNode(url);
    return el("a", { href: url, target: "_blank", rel: "noopener noreferrer", title: url, text });
  }
  const telLink = (v) => el("a", { href: "tel:" + String(v).replace(/[^\d+]/g, ""), text: v });

  function detailsBody() {
    const j = job;
    const text = (v) => (v == null || v === "" ? null : document.createTextNode(String(v)));
    const groups = [
      ["Client", [
        ["Name", text(j.clientName), "client name"],
        ["Phone", j.clientPhone ? telLink(j.clientPhone) : null, "phone"],
        ["Email", j.clientEmail ? el("a", { href: "mailto:" + j.clientEmail, text: j.clientEmail }) : null, "email"],
        ["Client ABN", text(j.clientAbn), "client ABN"],
        ["Client PO", text(j.clientPo), "client PO"],
        ["Site address", text(j.siteAddress), "site address"],
      ]],
      ["Job", [
        ["Type", text(j.jobType), "job type"],
        ["Quote number", text(j.quoteNumber), "quote number"],
        ["Spec", text(specText()), null],
        ...(showValueField() ? [["Value inc GST", j.valueCents == null ? null : text(fmtMoneyCents(j.valueCents)), "value"]] : []),
        ["Design folder", j.designFolderUrl ? link(j.designFolderUrl, "Open link") : null, "design folder"],
        ["Joinr quote", j.joinrQuoteUrl ? link(j.joinrQuoteUrl, "Open in Joinr") : null, "Joinr quote link"],
        ["External reference", text(j.externalRef), "external reference"],
        ...(j.archived && shownStage(j) !== "archived" ? [["Archived", text("Yes"), null]] : []),
      ]],
    ];
    const missing = [];
    const out = [];
    for (const [title, rows] of groups) {
      const kv = el("dl", { class: "ov-kv" });
      for (const [label, node, name] of rows) {
        if (node) kv.append(el("dt", { class: "ov-k", text: label }), el("dd", { class: "ov-v" }, node));
        else if (name) missing.push(name);
        if (label === "Spec") {
          if (j.sheetCount == null) missing.push("sheets");
          if (j.isTwoPac == null) missing.push("two-pac");
          if (!j.benchtop) missing.push("benchtop");
        }
      }
      if (kv.childElementCount) out.push(el("h3", { class: "ov-sub", text: title }), kv);
    }
    if (!out.length) {
      out.push(el("p", { class: "ov-none muted", text: "Nothing filled in yet." + (j.source === "board_quick_add" ? " This job was added from the board with only its name." : "") }));
    }
    if (missing.length) {
      const line = el("div", { class: "ov-missing" }, el("span", { text: "Not filled in: " + missing.join(", ") }));
      if (can("jobs.edit")) {
        const b = el("button", { type: "button", class: "hs-btn hs-btn-sm", text: "Add details" });
        b.addEventListener("click", () => openEdit("details"));
        line.append(b);
      }
      out.push(line);
    }
    return out;
  }

  function editBody(c) {
    inputs = {};
    const grid = el("div", { class: "grid" });
    for (const f of cardFields(c)) {
      if (c.heads && c.heads[f.key]) grid.append(el("h3", { class: "ov-sub ov-subwide", text: c.heads[f.key] }));
      grid.append(buildField(f));
    }
    saveBtn = el("button", { type: "submit", class: "hs-btn hs-btn-primary", text: "Save" });
    const cancel = el("button", { type: "button", class: "hs-btn hs-btn-quiet", text: "Cancel" });
    cancel.addEventListener("click", () => cancelEdit());
    return el("div", { class: "ov-editbody" }, grid, el("div", { class: "ov-actions" }, cancel, saveBtn));
  }

  function renderCard(c) {
    const box = cardBoxes[c.key];
    if (!box) return;
    const editing = openCard === c.key;
    box.classList.toggle("is-editing", editing);
    const head = el("div", { class: "ov-head" }, el("h2", { class: "ov-h", text: c.title }));
    const right = el("span", { class: "jo-bar" });
    if (c.key === "dates") right.append(el("span", { id: "stageHint", class: "ov-hint" }));
    if (!editing && can("jobs.edit")) {
      const b = el("button", { type: "button", class: "hs-btn hs-btn-quiet ov-edit", text: c.edit, "aria-label": c.key === "dates" ? "Edit dates" : "Edit details" });
      b.addEventListener("click", () => openEdit(c.key));
      right.append(b);
    }
    head.append(right);
    const parts = c.key === "dates" ? [head, stageLineEl] : [head];
    if (editing) parts.push(editBody(c));
    else if (c.key === "dates") parts.push(keyDates());
    else parts.push(...detailsBody());
    // What was said about this card (Saved, or why not) sits where the buttons were.
    if (statusCard === c.key) parts.push(statusEl);
    box.replaceChildren(...parts);
    if (c.key === "dates") stageHint();
  }

  // Redraws every card that is not being edited (after a save, a permission change, a refill).
  function refreshCards() {
    for (const c of CARDS) if (openCard !== c.key) renderCard(c);
  }

  function buildCards() {
    formEl.replaceChildren();
    inputs = {};
    openCard = null;
    cardBoxes = {};
    saveBtn = null;
    statusCard = "dates";
    statusEl = el("div", { class: "status muted ov-status", role: "status" });
    const box = (c) => (cardBoxes[c.key] = el("section", { class: "ov-card", "aria-label": c.title }));
    const [dates, details] = CARDS.map(box);
    dates.classList.add("ov-progress");
    formEl.append(dates, el("div", { class: "ov-two" }, $("steps"), details));
    refreshCards();
  }

  // True when the open card holds something not saved.
  function isDirty() {
    if (isNew || !openCard || !job) return false;
    try {
      if (Object.keys(collect()).length) return true;
    } catch (e) {
      return true; // a half-typed value is still an edit
    }
    if (inputs.stage) {
      const cur = shownStage(job) === "lead" ? "quoted" : shownStage(job);
      const picked = fromInput({ type: "stage" }, inputs.stage);
      if (picked && picked !== cur) return true;
    }
    return false;
  }

  // Takes a newer server copy while a card may be open: the fields the user has not touched follow it, so
  // a later Save doesn't put their old values back; what they typed stays.
  function adoptJob(next) {
    const untouched = [];
    if (openCard && job) {
      for (const [key, node] of Object.entries(inputs)) {
        const f = FIELD[key];
        if (!f || f.type === "materials" || (node.validity && node.validity.badInput)) continue;
        if (f.type === "archived" ? node.checked === !!job[key] : node.value === toInput(f, formValue(f, job))) untouched.push([f, node]);
      }
    }
    job = next;
    for (const [f, node] of untouched) {
      if (f.type === "archived") node.checked = !!job[f.key];
      else node.value = toInput(f, formValue(f, job));
      if (node.__sync) node.__sync();
    }
  }

  function closeCard() {
    const k = openCard;
    openCard = null;
    inputs = {};
    saveBtn = null;
    if (k) renderCard(cardOf(k));
  }

  function cancelEdit() {
    setStatus("", "muted");
    closeCard();
  }

  async function openEdit(key) {
    if (openCard === key) return;
    const was = openCard;
    if (was && isDirty()) {
      const ok = await confirmDialog("Discard your changes?", "The " + cardOf(was).title + " card has changes that are not saved.", "Discard", "Keep editing");
      if (!ok || openCard !== was) return;
    }
    setStatus("", "muted");
    closeCard();
    openCard = key;
    const before = statusCard;
    statusCard = key;
    if (before !== key) renderCard(cardOf(before));
    renderCard(cardOf(key));
    fill();
    const first = formEl.querySelector(".ov-card.is-editing .hs-input");
    if (first && first.focus) first.focus();
  }

  // The install date saved from Orders & materials (jobmaterials.js): keep this copy and card in step.
  document.addEventListener("cc:job-changed", (ev) => {
    if (isNew || !job || !ev.detail || !("requestedInstallDate" in ev.detail)) return;
    adoptJob({ ...job, requestedInstallDate: ev.detail.requestedInstallDate });
    refreshCards();
  });

  // The job as the server has it now: after something else on the page (a project manager, a send) changed it.
  window.JobOverview = {
    async refresh() {
      if (isNew || !job) return;
      let next;
      try { next = await api("/api/job-records/" + jobId); } catch (e) { return; }
      adoptJob(next);
      if (openCard) applyAccess();
      else fill();
      renderMeta();
      renderOrdersSummary();
      if (window.JobTabs) window.JobTabs.refreshFacts();
      loadInvoicesTable(); // a part may have fallen due at the new stage
    },
  };
  document.addEventListener("cc:job-project", () => {
    if (isNew || !job || !cardBoxes.dates) return;
    if (openCard !== "dates") renderCard(cardOf("dates")); // the check measure
    attend();
  });
  window.addEventListener("beforeunload", (e) => {
    if (isDirty()) {
      e.preventDefault();
      e.returnValue = "";
    }
  });

  // The value a field shows. A job still at the retired lead stage reads as Quoted (saving moves it there).
  function formValue(f, j) {
    if (f.key !== "stage") return j[f.key];
    const st = shownStage(j);
    return st === "lead" ? "quoted" : st;
  }

  function fill() {
    for (const g of GROUPS) {
      for (const f of g.fields) {
        const node = inputs[f.key];
        if (!node) continue;
        const v = job ? formValue(f, job) : f.key === "stage" ? "quoted" : null;
        if (f.type === "materials") fillMaterials(node, v);
        else if (f.type === "archived") node.checked = !!v;
        else node.value = toInput(f, v);
        if (node.__sync) node.__sync();
      }
    }
    applyAccess();
  }

  // Read-only for users without jobs.edit; derived stages locked for non-admins.
  function applyAccess() {
    const editable = can("jobs.edit");
    renderPeople();
    renderStageLine();
    if (job) renderMore();
    for (const node of Object.values(inputs)) if (!node.__when) node.disabled = !editable;
    if (inputs.materialsOrderedDate) fillMaterials(inputs.materialsOrderedDate, job ? job.materialsOrderedDate : null);
    if (inputs.stage && editable) {
      const isAdmin = can("users.admin");
      if (isAdmin) {
        // Admins see every option; the server applies the override rules.
        for (const opt of inputs.stage.options) opt.disabled = false;
        inputs.stage.title = "";
      } else if (isNew) {
        // A new job starts in a manual stage.
        for (const opt of inputs.stage.options) opt.disabled = DERIVED.has(opt.value);
        inputs.stage.title = "On board, Complete and Invoiced are set automatically.";
      } else {
        // The pipeline rules: only the stages allowedTargets() gives, plus where the job is now.
        const cur = shownStage(job);
        const locked = boardLocked(job);
        const ok = new Set(locked ? [] : allowedTargets(cur));
        for (const opt of inputs.stage.options) opt.disabled = opt.value !== cur && !ok.has(opt.value);
        if (locked) {
          inputs.stage.disabled = true;
          inputs.stage.title = "Moves from the board";
        } else if (cur === "complete" || cur === "invoiced") {
          inputs.stage.title = "Complete and invoiced jobs can only be archived.";
        } else {
          inputs.stage.title = "On board, Complete and Invoiced are set automatically.";
        }
      }
    }
    if (saveBtn) saveBtn.hidden = !editable;
    if (!isNew) refreshCards();
    const notes = [];
    if (!editable) notes.push(el("div", { class: "hs-callout ro-banner", text: "You can view this job but not edit it." }));
    if (job && job.cancelledAt) notes.push(el("div", { class: "hs-callout hs-callout-orange ro-banner", text: window.JobProgress.cancelledNote(job) }));
    bannerEl.replaceChildren(...notes);
    attend();
  }

  // The materials-ordered date is read-only here. The Materials ordered button lives in the
  // Orders section (renderOrdersSummary).
  function fillMaterials(node, v) {
    node.__when.textContent = v ? fmtDate(v) : "Not yet";
  }

  // 0.2.37 (docs/plans/invoices-tab-plan.md): the job's invoice split bar (splitbar.js), editable by
  // invoices.edit holders. Saving refreshes the invoices below (unissued parts follow the split).
  function mountSplit(d) {
    const host = document.getElementById("invoiceSplit");
    if (!host || !window.ccSplitBar) return;
    const save = (bodyObj, msg) =>
      api("/api/invoices/split/" + jobId, { method: "PUT", body: JSON.stringify(bodyObj) }).then((r) => {
        setStatus(msg, "ok");
        loadInvoicesTable();
        return r;
      });
    window.ccSplitBar.mount(host, {
      data: d,
      editable: can("invoices.edit"),
      title: "How this job is invoiced" + (d.valueCents != null ? ", job value " + fmtMoneyCents(d.valueCents) + " inc GST" : ", no job value yet"),
      onSave: (parts) => save({ parts }, "Invoice split saved."),
      onReset: () => save({ reset: true }, "Invoice split reset to the company default."),
    });
  }
  // Reload only the table (the split bar keeps its state).
  function loadInvoicesTable() {
    return loadInvoices(true);
  }

  // 0.2.59 (docs/plans/invoice-one-source-plan.md): the job's issued invoices, then the ones still to come in
  // grey. View only: they are made, issued and sent in Accounts > Invoices. Voided ones are left out.
  let invoicesSeq = 0;
  async function loadInvoices(tableOnly) {
    if (!invoicesEl) return;
    if (isNew || !can("accounts.view")) {
      invoicesEl.hidden = true;
      return;
    }
    const mine = ++invoicesSeq;
    document.getElementById("invoicesOpen").href = "/invoices.html?job=" + jobId;
    let list;
    let split;
    try {
      [list, split] = await Promise.all([api("/api/invoices/job/" + jobId), api("/api/invoices/split/" + jobId)]);
    } catch (e) {
      if (mine !== invoicesSeq) return;
      invoicesEl.hidden = false;
      invoicesBody.replaceChildren(el("p", { class: "muted", text: e.message }));
      return;
    }
    if (!tableOnly) mountSplit(split);
    if (mine !== invoicesSeq) return;
    invoicesEl.hidden = false;
    const pct = (p) => Number(Number(p).toFixed(2)) + "%";
    const table = el("table", { class: "hs-table jobinv-table" });
    table.append(
      el("thead", {}, el("tr", {}, ...["Invoice", "Number", "Status", "Amount", "Issued", "Due", "Paid"].map((h, i) => el("th", { class: i === 3 ? "num" : "", text: h }))))
    );
    const tb = el("tbody");

    for (const inv of list.filter((i) => i.status === "issued" || i.status === "paid")) {
      const part = inv.status === "issued" && inv.paidCents > 0;
      const status = inv.overdue ? "Overdue" : part ? "Part paid" : inv.status === "paid" ? "Paid" : inv.sentDate ? "Sent" : "Issued";
      const name = inv.partLabel ? inv.partLabel + (inv.partFixed ? "" : " " + pct(inv.partPct)) : (INVOICE_KINDS[inv.kind] || inv.kind) + (inv.lines.length ? ": " + inv.lines[0].description : "");
      tb.append(
        el(
          "tr",
          {},
          // One recorded from MYOB has no copy here to open.
          el("td", {}, inv.origin === "myob" ? document.createTextNode(name) : el("a", { href: `/invoice.html?id=${inv.id}&from=job&job=${jobId}`, text: name })),
          el("td", { text: inv.number || "" }),
          el("td", {}, el("span", { class: "hs-badge " + (inv.overdue ? "hs-badge-stop" : INVOICE_BADGE[inv.status] || "hs-badge-na"), text: status })),
          el("td", { class: "num", text: fmtMoneyCents(inv.totalCents) }),
          // 0.2.64: a one-click Paid from MYOB catch-up has its dates not known.
          el("td", { text: inv.issueDate ? fmtDate(inv.issueDate) : inv.origin === "myob" && inv.status === "paid" ? "Not known" : "" }),
          el("td", { text: fmtDate(inv.dueDate) }),
          el("td", { text: inv.paidDate ? fmtDate(inv.paidDate) : inv.status === "paid" ? "Not known" : "" })
        )
      );
    }

    const future = (name, words, cents) =>
      tb.append(
        el("tr", { class: "jobinv-future" }, el("td", { text: name }), el("td"), el("td", { text: words }), el("td", { class: "num", text: cents == null ? "" : fmtMoneyCents(cents) }), el("td"), el("td"), el("td"))
      );
    const byId = new Map(list.map((i) => [i.id, i]));
    const stage = (v) => (split.stages.find((s) => s.value === v) || { label: v }).label;
    for (const p of split.parts) {
      const st = p.invoice && p.invoice.status;
      if (st === "issued" || st === "paid") continue;
      const draft = st ? byId.get(p.invoice.id) : null;
      const words = split.noInvoice
        ? "No invoice needed"
        : st === "waived" ? "Not being invoiced"
        : st === "pending" ? "Needs a job value"
        : st === "due" ? "Ready, not issued yet"
        : "Future, at " + stage(p.ready);
      future(p.label + (p.fixedCents != null ? "" : " " + pct(p.pct)), words, st === "due" && draft ? draft.totalCents : p.cents);
    }
    for (const x of list.filter((i) => i.kind === "extra" && (i.status === "pending" || i.status === "due"))) {
      future("Extra: " + (x.lines.length ? x.lines[0].description : ""), x.status === "due" ? "Ready, not issued yet" : "Future, when the job is complete", x.totalCents);
    }
    table.append(tb);
    invoicesBody.replaceChildren(el("div", { class: "jobinv-wrap" }, table));
    attendInvoices(list, split);
  }

  // Money waiting, on Needs attention and the tab. Only ever run with accounts.view: loadInvoices stops without
  // it, and the server refuses both answers.
  function attendInvoices(list, split) {
    const A = window.JobAttention;
    if (!A) return;
    const out = [];
    const name = (i) => (i.number ? i.number + ", " : "") + (i.partLabel || INVOICE_KINDS[i.kind] || i.kind);
    const overdue = list.filter((i) => i.overdue);
    for (const i of overdue) out.push({ late: true, tab: "invoices", text: `Invoice ${name(i)} is overdue: ${fmtMoneyCents(i.totalCents - (i.paidCents || 0))} was due ${fmtDate(i.dueDate)}` });
    const partOf = (id) => split.parts.find((p) => p.invoice && p.invoice.id === id);
    const due = split.noInvoice ? [] : list.filter((i) => i.status === "due");
    const words = due.map((i) => {
      const p = partOf(i.id);
      const what = i.kind === "extra" ? "Extra" : p ? p.label + (p.fixedCents != null ? "" : " " + Number(Number(p.pct).toFixed(2)) + "%") : name(i);
      return what + (i.totalCents == null ? "" : ` (${fmtMoneyCents(i.totalCents)})`);
    });
    if (due.length) out.push({ tab: "invoices", text: `${A.list(words)} ${due.length === 1 ? "is" : "are"} ready, not issued yet` });
    const noValue = split.noInvoice ? [] : list.filter((i) => i.status === "pending" && i.kind !== "extra");
    if (noValue.length) out.push({ tab: "invoices", text: `${A.list(noValue.map((i) => (partOf(i.id) || {}).label || name(i)))} ${noValue.length === 1 ? "needs" : "need"} a job value before it can be invoiced` });
    const unsent = list.filter((i) => i.status === "issued" && !i.sentDate && i.origin !== "myob" && !i.overdue);
    if (unsent.length) out.push({ tab: "invoices", text: `${unsent.map((i) => "Invoice " + name(i)).join(", ")}: issued, not sent yet` });
    A.lines("invoices", out);
    A.count("invoices", "invoices", overdue.length ? { n: overdue.length, word: "overdue", late: true } : { n: due.length, word: "ready", plain: true });
  }

  // The names on this job (jobpeople.js): shown to everyone who can see the job, with add/remove me for jobs.edit.
  function renderPeople() {
    if (!window.JobPeople || !peopleEl) return;
    JobPeople.renderBlock(peopleEl, isNew ? null : job, {
      onChange: (j) => {
        if (job && j) job.people = j.people;
        renderPeople();
      },
      onError: (m) => toast(m),
    });
  }

  // What sits under each stage on the rail: its date, or where it is up to.
  function stageNotes(cur) {
    const weeks = job.onBoardWeeks || [];
    const week = weeks.find((w) => w >= sydneyMondayStr()) || weeks[weeks.length - 1];
    const p = job.orderingProgress;
    const n = {
      quoted: job.quotedDate ? fmtShort(job.quotedDate) : "",
      won: job.wonDate ? fmtShort(job.wonDate) : "",
      projects: job.designSignedOffDate ? "Signed off " + fmtShort(job.designSignedOffDate) : "",
      ordering: job.materialsOrderedDate ? "Ordered " + fmtShort(job.materialsOrderedDate) : p && p.total ? `${p.ordered} of ${p.total} ordered` : "",
      ready_to_cut: job.readyToCutDate ? fmtShort(job.readyToCutDate) : "",
      on_board: week ? "Week of " + fmtShort(week) : "",
      complete: job.completedDate ? fmtShort(job.completedDate) : "",
    };
    if (!n[cur]) n[cur] = "Now";
    return n;
  }

  // The stages this user may move the job to. Only a hand move; the board and Accounts make the others.
  function moveTargets() {
    return new Set(can("jobs.edit") && !boardLocked(job) ? allowedTargets(shownStage(job) === "lead" ? "quoted" : shownStage(job)) : []);
  }

  // The status line (look C, Todd 2026-12-06), on Overview only since 0.2.61: one rail of the pipeline stages
  // filling teal up to the job's % complete (jobprogress.js), each with its date. The stages this user may
  // move the job to are buttons; Lost and Archived are under More. Each move asks first, then goes by
  // POST /api/job-records/:id/stage (jobs.edit), which audits job.stage with from, to, who and when.
  function renderStageLine() {
    if (!stageLineEl) return;
    stageLineEl.replaceChildren();
    stageLineEl.hidden = isNew || !job;
    if (stageLineEl.hidden) return;
    let cur = shownStage(job);
    if (cur === "lead") cur = "quoted";
    stageLineEl.append(window.JobProgress.rail(job, { current: cur, targets: moveTargets(), onMove: moveStageTo, notes: stageNotes(cur) }));
    stageHint();
  }

  function stageHint() {
    const n = document.getElementById("stageHint");
    if (!n || !job) return;
    const onRail = [...moveTargets()].some((s) => s !== "lost" && s !== "archived");
    n.textContent = onRail ? "Click a stage to move the job there. It asks first." : can("jobs.edit") && boardLocked(job) ? "Moves from the board." : "";
  }

  // ---- More: the rare moves, and where the job came from (the stage history and merge links are there too) ----
  function renderMore() {
    const targets = moveTargets();
    $("joMoves").replaceChildren(
      ...["lost", "archived"].filter((s) => targets.has(s)).map((s) => {
        const b = el("button", { type: "button", class: "jo-mi" + (s === "lost" ? " jo-mi-stop" : ""), text: `Move to ${stageLabel(s)}...` });
        b.addEventListener("click", () => {
          if (window.JobTabs) window.JobTabs.closeMenu();
          moveStageTo(s);
        });
        return b;
      })
    );
    const hist = $("joHistory");
    hist.hidden = !can("audit.view");
    hist.href = "/audit.html?entityType=job&entityId=" + encodeURIComponent(jobId) + "&action=job.stage";
  }

  // ---- what the job itself is waiting on (jobattention.js); the other sections add their own lines ----
  function attend() {
    const A = window.JobAttention;
    if (!A || isNew || !job) return;
    const closed = job.archived || ["complete", "invoiced", "lost", "archived"].includes(job.stage);
    A.setClosed(closed);
    const edit = can("jobs.edit");
    const proj = window.JobProject && window.JobProject.data;
    const boss = proj ? proj.job.owner : job.owner;
    A.lines("manager", boss || closed ? [] : [{ text: "No project manager", label: proj && proj.can.setOwner ? "Choose one above" : null }]);
    const gaps = [!job.clientName && "client", !job.siteAddress && "site address", showValueField() && job.valueCents == null && "job value"].filter(Boolean);
    A.lines("details", closed || !gaps.length ? [] : [{ text: `No ${A.list(gaps, "or")} yet`, ...(edit ? { label: "Add details", act: () => openEdit("details") } : {}) }]);
    const asks = ["won", "projects", "ordering"].includes(shownStage(job)) && !closed && !job.requestedInstallDate;
    A.lines("install", asks ? [{ text: "No requested install date yet", ...(edit ? { label: "Edit dates", act: () => openEdit("dates") } : {}) }] : []);
    const late = !closed && job.promisedInstallDate && job.promisedInstallDate < sydneyToday() && !job.installedDate;
    A.lines("promised", late ? [{ late: true, text: `Promised install was ${fmtDate(job.promisedInstallDate)}, and it is not marked installed` }] : []);
    const p = job.orderingProgress;
    A.lines("board", job.boardOrdering ? [{ text: "On board (ordering)" + (p && p.total ? `: ${p.ordered} of ${p.total} order lines ordered` : ""), tab: "orders" }] : []);
  }

  const stageLabel = (v) => (STAGES.find((s) => s[0] === v) || [v, v])[1];

  async function moveStageTo(to) {
    let from = shownStage(job);
    if (from === "lead") from = "quoted";
    // 0.2.37: an unsent invoice part this move would leave behind gets a warning (Todd: moves stay allowed).
    const held = await heldInvoice(to);
    const ok = await confirmDialog(
      held ? `The ${held} invoice hasn't been sent. Move anyway?` : `Move ${job.name} from ${stageLabel(from)} to ${stageLabel(to)}?`,
      held
        ? `Moving ${job.name} to ${stageLabel(to)} leaves the ${held} invoice waiting in Accounts > Invoices until it is sent. The change is recorded in the job's audit trail.`
        : "The change is recorded in the job's audit trail with your name and the time.",
      held ? "Move anyway" : "Move",
      "Cancel",
      held ? "hs-btn hs-btn-check" : "hs-btn hs-btn-primary"
    );
    if (!ok) return;
    try {
      adoptJob(await api("/api/job-records/" + jobId + "/stage", {
        method: "POST",
        body: JSON.stringify({ stage: to, from: shownStage(job) }),
      }));
      setStatus(`Moved to ${stageLabel(to)}.`, "ok");
    } catch (e) {
      setStatus("The stage was not changed: " + e.message, "err");
      try { adoptJob(await api("/api/job-records/" + jobId)); } catch (e2) { /* keep the last copy */ }
    }
    if (openCard) applyAccess();
    else fill();
    renderMeta();
    if (window.JobTabs) window.JobTabs.refreshFacts(); // the stage badge in the header
    loadInvoicesTable(); // a part may have fallen due at the new stage
    if (window.JobStone) window.JobStone.refresh();
  }

  // A UTC timestamp ("...T...Z", or SQLite's "YYYY-MM-DD HH:MM:SS") as its Sydney day, YYYY-MM-DD.
  function sydneyDay(v) {
    const s = String(v);
    const d = new Date(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s) ? s.replace(" ", "T") + "Z" : s);
    if (Number.isNaN(d.getTime())) return s.slice(0, 10);
    return new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  }

  function renderMeta() {
    renderPeople();
    renderStageLine();
    metaEl.replaceChildren();
    if (!job) return;
    renderMore();
    attend();
    const bits = [];
    const FROM = { board_quick_add: "Added from the board", manual: "Made by hand", joinr: "Made from Joinr" };
    const made = job.createdAt ? " on " + fmtDate(sydneyDay(job.createdAt)) : "";
    bits.push((FROM[job.source] || "Source: " + job.source + ". Made") + made + ".");
    if (job.stageChangedAt) bits.push(`Stage changed ${fmtDate(sydneyDay(job.stageChangedAt))}.`);
    const weeks = job.onBoardWeeks || [];
    if (weeks.length) bits.push(`On the board the ${weeks.length === 1 ? "week" : "weeks"} of ${weeks.map(fmtDate).join(", ")}.`);
    if (job.inBacklog) bits.push("In the To start list.");
    for (const b of bits) metaEl.append(el("p", { text: b }));
  }

  function setStatus(msg, kind) {
    statusEl.textContent = msg || "";
    statusEl.className = "status " + (kind || "muted");
  }

  // Build the request body: everything on create, only changed fields on edit.
  function collect() {
    const body = {};
    for (const g of GROUPS) {
      for (const f of g.fields) {
        const node = inputs[f.key];
        if (!node) continue;
        // Read-only: the server answers 400 if materialsOrderedDate is sent on create or edit.
        if (f.type === "materials") continue;
        const v = fromInput(f, node);
        if (isNew) {
          if (f.key === "name") {
            if (v == null) throw new Error("Job name is required");
            body.name = v;
          } else if (f.key === "stage") {
            if (v && v !== "quoted") body.stage = v; // quoted is the server default
          } else if (f.key === "archived") {
            if (v) body.archived = true;
          } else if (v != null && v !== "") {
            body[f.key] = v;
          }
        } else {
          // The stage goes by its own request after the fields (see onSubmit).
          if (f.key === "stage") continue;
          if (f.key === "name" && v == null) throw new Error("Job name is required");
          const before = job[f.key];
          // Only send what changed (valueCents is absent from `job` without jobs.value, and is then not rendered).
          if ((v ?? null) !== (before ?? null)) body[f.key] = v;
        }
      }
    }
    return body;
  }

  async function onSubmit(ev) {
    ev.preventDefault();
    if (!can("jobs.edit")) return;
    let body;
    try {
      body = collect();
    } catch (e) {
      setStatus(e.message, "err");
      return;
    }
    // The chosen stage, when it differs from the saved one (existing jobs only).
    const newStage = isNew || !inputs.stage ? null : fromInput({ type: "stage" }, inputs.stage);
    // The stage as this page last saw it, taken before the field PATCH (which returns the
    // current job): a concurrent move then shows up as a 409 instead of being overwritten.
    const seenStage = isNew ? null : shownStage(job);
    const stageChanged = !isNew && !!newStage && newStage !== seenStage;
    const hasFields = Object.keys(body).length > 0;
    if (!isNew && !hasFields && !stageChanged) {
      setStatus("No changes to save.", "muted");
      return;
    }
    if (stageChanged) {
      const held = await heldInvoice(newStage);
      const go = await confirmDialog(
        held
          ? `The ${held} invoice hasn't been sent. Move anyway?`
          : `Move ${job.name} from ${stageLabel(seenStage === "lead" ? "quoted" : seenStage)} to ${stageLabel(newStage)}?`,
        (held ? `It stays waiting in Accounts > Invoices until it is sent. ` : "") +
          "The change is recorded in the job's audit trail with your name and the time." + (hasFields ? " Your other changes are saved too." : ""),
        held ? "Move anyway" : "Move", "Cancel", held ? "hs-btn hs-btn-check" : "hs-btn hs-btn-primary"
      );
      if (!go) return;
    }
    const btn = saveBtn;
    let leaving = false;
    btn.disabled = true;
    setStatus("Saving...", "muted");
    try {
      if (isNew) {
        const created = await api("/api/job-records", { method: "POST", body: JSON.stringify(body) });
        leaving = true; // the button stays off, so a second click can't make a second job
        location.replace("/job.html?id=" + created.id);
        return;
      }
      if (hasFields) job = await api("/api/job-records/" + jobId, { method: "PATCH", body: JSON.stringify(body) });
      let stageError = null;
      if (stageChanged) {
        try {
          const isAdmin = can("users.admin");
          const viaStage = MANUAL.includes(newStage) && allowedTargets(seenStage).includes(newStage);
          if (viaStage || !isAdmin) {
            // The pipeline path. A non-admin's other moves also go here, so the server gives the reason.
            job = await api("/api/job-records/" + jobId + "/stage", {
              method: "POST",
              body: JSON.stringify({ stage: newStage, from: seenStage }),
            });
          } else {
            // The admin's override: a derived stage, or a move out of a locked stage.
            job = await api("/api/job-records/" + jobId, { method: "PATCH", body: JSON.stringify({ stage: newStage }) });
          }
        } catch (e) {
          stageError = e.message;
          // Show where the job really is.
          try { job = await api("/api/job-records/" + jobId); } catch (e2) { /* keep the last copy */ }
        }
      }
      titleEl.textContent = job.name;
      document.title = job.name + " - Crosscuts";
      // 0.2.26: the card goes back to read mode; it stays open when the stage was refused.
      if (!stageError) closeCard();
      fill();
      renderMeta();
      renderInspection(); // two-pac may have changed
      if (window.JobStone) window.JobStone.refresh(); // M12: the benchtop or archived flag may have changed
      loadInvoicesTable(); // a value or a new stage may have made one due
      if (stageError) {
        setStatus((hasFields ? "Saved, but the stage was not changed: " : "The stage was not changed: ") + stageError, "err");
      } else {
        setStatus("Saved.", "ok");
      }
      // Orders & materials shows the same date.
      if ("requestedInstallDate" in body && window.JobMaterials) window.JobMaterials.refresh();
      if (stageChanged && window.JobTabs) window.JobTabs.refreshFacts();
    } catch (e) {
      setStatus(e.message, "err");
    } finally {
      if (!leaving) btn.disabled = false;
    }
  }

  // =====================================================================================
  // The orders summary, then the Inspection and Photos sections (docs/plans/m3-contracts.md section 6).
  // Each section is a section.jo-sec with an hs-sectionbar heading; the ids are the bell-link targets.
  // =====================================================================================
  const $ = (id) => document.getElementById(id);
  const inspectionEl = $("inspection");
  const photosEl = $("photos");
  let sectionsReady = false;

  // A fetch that keeps api()'s 401 -> login redirect, for the multipart upload (api() forces a JSON
  // content type). The promise never resolves when the page is navigating away.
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

  function setLine(node, msg, kind) {
    node.textContent = msg || "";
    node.className = "jo-status " + (kind || "muted");
  }

  // A modal on the shell's cc-dialog frame. `build(dlg)` fills it.
  function openDialog(label, build) {
    const dlg = el("dialog", { class: "cc-dialog jo-dialog", "aria-label": label });
    document.body.append(dlg);
    dlg.addEventListener("close", () => dlg.remove());
    dlg.addEventListener("mousedown", (e) => {
      if (e.target === dlg) dlg.close();
    });
    build(dlg);
    dlg.showModal();
    return dlg;
  }

  // Resolves true only when the confirm button is pressed. Red is for this destructive confirm.
  // yesClass: the confirm button's class (red by default; a non-destructive confirm passes its own).
  // 0.2.37: "Deposit 10%" when moving this job to `to` would leave that part's invoice unsent, else null.
  async function heldInvoice(to) {
    if (!jobId) return null;
    try {
      const r = await api("/api/job-records/" + jobId + "/held-invoice?to=" + encodeURIComponent(to));
      return r.held ? `${r.held.label} ${Number(Number(r.held.pct).toFixed(2))}%` : null;
    } catch (e) {
      return null;
    }
  }

  function confirmDialog(title, note, confirmLabel, keepLabel, yesClass) {
    return new Promise((resolve) => {
      let answer = false;
      const dlg = openDialog(title, (d) => {
        const keep = el("button", { type: "button", class: "hs-btn", text: keepLabel });
        const yes = el("button", { type: "button", class: yesClass || "hs-btn hs-btn-stop", text: confirmLabel });
        keep.addEventListener("click", () => d.close());
        yes.addEventListener("click", () => {
          answer = true;
          d.close();
        });
        d.append(
          el(
            "div",
            { class: "cc-dialog-form" },
            el("h2", { class: "cc-dialog-title", text: title }),
            el("p", { class: "cc-dialog-note", text: note }),
            el("div", { class: "cc-dialog-actions" }, keep, yes)
          )
        );
      });
      dlg.addEventListener("close", () => resolve(answer));
    });
  }

  function tableWrap(table) {
    return el("div", { class: "jo-wrap" }, table);
  }
  function headRow(labels) {
    return el("thead", {}, el("tr", {}, ...labels.map((h) => el("th", { text: h }))));
  }

  // Keeps the job copy and the form's Materials ordered field in step with a mutation's response,
  // without touching anything the user has typed in the form. A progress invoice may now be due.
  function applyJobState(s) {
    if (!s || !job) return;
    job.materialsOrderedDate = s.materialsOrderedDate;
    job.materialsInDate = s.materialsInDate;
    if (inputs.materialsOrderedDate) fillMaterials(inputs.materialsOrderedDate, job.materialsOrderedDate);
    renderStageLine();
    renderOrdersSummary();
    loadInvoicesTable(); // not the split bar, which may hold changes not saved yet
  }

  // ---- Orders summary --------------------------------------------------------------------
  // Materials ordered / in, above the status lanes; the order lines themselves are jobmaterials.js.
  function renderOrdersSummary() {
    const box = $("ordersSummary");
    if (!box || !job) return;
    const ordered = el(
      "div",
      { class: "jo-sumitem" },
      el("span", { class: "jo-sumlabel", text: "Materials ordered" }),
      el("span", { class: "jo-sumval", text: job.materialsOrderedDate ? fmtDate(job.materialsOrderedDate) : "Not yet" })
    );
    if (!job.materialsOrderedDate && can("orders.mark_ordered")) {
      const btn = el("button", { type: "button", class: "hs-btn hs-btn-sm", text: "Mark materials ordered" });
      btn.addEventListener("click", onMaterialsOrdered);
      ordered.append(btn);
    }
    const inn = el(
      "div",
      { class: "jo-sumitem" },
      el("span", { class: "jo-sumlabel", text: "Materials in" }),
      el("span", { class: "jo-sumval", text: job.materialsInDate ? fmtDate(job.materialsInDate) : "Not yet" })
    );
    box.replaceChildren(ordered, inn);
  }

  async function onMaterialsOrdered(ev) {
    const btn = ev.currentTarget;
    btn.disabled = true;
    const status = $("ordersStatus");
    setLine(status, "Marking materials ordered...", "muted");
    try {
      const j = await api("/api/job-records/" + jobId + "/materials-ordered", { method: "POST", body: "{}" });
      applyJobState(j);
      setLine(status, "Materials marked ordered.", "ok");
    } catch (e) {
      setLine(status, e.message, "err");
      btn.disabled = false;
    }
  }

  // ---- Inspection ------------------------------------------------------------------------
  const INSPECTION_STATUS = {
    booked: ["Booked", "hs-badge-teal"],
    done: ["Done", "hs-badge-go"],
    cancelled: ["Cancelled", "hs-badge-na"],
  };
  let inspections = [];
  let inspectionsAllowed = true;

  // Shown for two-pac jobs, or for any job that has an inspection.
  function renderInspection() {
    if (!sectionsReady || isNew || !job) return;
    const show = inspectionsAllowed && (job.isTwoPac === true || inspections.length > 0);
    inspectionEl.hidden = !show;
    if (!show) return;
    const canEdit = can("inspections.edit");
    $("inspectionOpen").hidden = !canEdit;
    if (!canEdit) toggleForm("inspectionOpen", "inspectionForm", false);
    const live = inspections.filter((i) => i.status === "booked");
    $("inspectionNote").textContent = live.length || inspections.some((i) => i.status === "done") ? "" : "None booked";
    const past = live.filter((i) => i.date < sydneyToday());
    if (window.JobAttention) {
      window.JobAttention.lines("inspection", past.map((i) => ({ late: true, tab: "workshop", text: `Inspection was booked for ${fmtDate(i.date)}` + (canEdit ? ": mark it done or cancel it" : ", and is not marked done") })));
      window.JobAttention.count("workshop", "inspection", { n: past.length, late: true });
    }
    const body = $("inspectionBody");
    if (!inspections.length) {
      body.replaceChildren();
      return;
    }
    const table = el("table", { class: "hs-table jo-table jo-insp" });
    table.append(headRow(["Date", "Time", "Host", "Notes", "Status", "Actions"]));
    const tb = el("tbody");
    for (const i of inspections) {
      const [label, badge] = INSPECTION_STATUS[i.status] || [i.status, "hs-badge-na"];
      const actions = el("td", { class: "jo-acts" });
      if (canEdit && i.status !== "cancelled") {
        const edit = el("button", { type: "button", class: "hs-btn", text: "Edit" });
        edit.addEventListener("click", () => editInspection(i));
        actions.append(edit);
        if (i.status === "booked") {
          const done = el("button", { type: "button", class: "hs-btn hs-btn-primary", text: "Done" });
          done.addEventListener("click", () => inspectionAction(i, "done"));
          const cancel = el("button", { type: "button", class: "hs-btn", text: "Cancel" });
          cancel.addEventListener("click", () => inspectionAction(i, "cancel"));
          actions.append(done, cancel);
        }
      }
      tb.append(
        el(
          "tr",
          { class: i.status === "cancelled" ? "jo-cancelled" : "" },
          el("td", { class: "jo-strong", text: fmtDate(i.date) }),
          el("td", { text: i.time || "" }),
          el("td", { text: i.host }),
          el("td", { class: "jo-text", text: i.notes }),
          el("td", {}, el("span", { class: "hs-badge " + badge, text: label })),
          actions
        )
      );
    }
    table.append(tb);
    body.replaceChildren(tableWrap(table));
  }

  // A form that opens from a button in its section's bar.
  function toggleForm(btnId, formId, open) {
    const f = $(formId);
    f.hidden = open === undefined ? !f.hidden : !open;
    $(btnId).setAttribute("aria-expanded", f.hidden ? "false" : "true");
    if (f.hidden) return;
    const first = f.querySelector("input");
    if (first) first.focus();
  }

  async function loadInspections() {
    try {
      inspections = await api("/api/job-records/" + jobId + "/inspections");
      inspectionsAllowed = true;
    } catch (e) {
      inspections = [];
      inspectionsAllowed = false; // no access to inspections: the section stays out of the way
    }
    renderInspection();
  }

  async function inspectionAction(i, what) {
    const status = $("inspectionStatus");
    if (what === "cancel") {
      const ok = await confirmDialog(
        "Cancel this inspection?",
        fmtDate(i.date) + (i.time ? " at " + i.time : "") + (i.host ? ", host " + i.host : "") + ". Scheduling is told it was cancelled.",
        "Cancel inspection",
        "Keep inspection"
      );
      if (!ok) return;
    }
    for (const b of $("inspectionBody").querySelectorAll("button")) b.disabled = true;
    setLine(status, "Saving...", "muted");
    try {
      if (what === "done") await api("/api/inspections/" + i.id, { method: "PATCH", body: JSON.stringify({ status: "done" }) });
      else await api("/api/inspections/" + i.id + "/cancel", { method: "POST", body: "{}" });
      setLine(status, what === "done" ? "Marked done." : "Inspection cancelled.", "ok");
    } catch (e) {
      setLine(status, e.message, "err");
    }
    await loadInspections();
  }

  function dlgField(id, label, input) {
    input.id = id;
    return el("div", { class: "cc-field" }, el("label", { class: "cc-field-label", for: id, text: label }), input);
  }

  function editInspection(i) {
    openDialog("Edit inspection", (d) => {
      const date = el("input", { class: "hs-input", type: "date", required: true });
      const time = el("input", { class: "hs-input", type: "time" });
      const host = el("input", { class: "hs-input", type: "text", maxlength: "200", autocomplete: "off" });
      const notes = el("textarea", { class: "hs-input", rows: "3" });
      date.value = i.date || "";
      time.value = i.time || "";
      host.value = i.host || "";
      notes.value = i.notes || "";
      const err = el("p", { class: "cc-dialog-error", role: "alert" });
      const cancel = el("button", { type: "button", class: "hs-btn", text: "Close" });
      const save = el("button", { type: "submit", class: "hs-btn hs-btn-primary", text: "Save" });
      cancel.addEventListener("click", () => d.close());
      const form = el(
        "form",
        { class: "cc-dialog-form", novalidate: true },
        el("h2", { class: "cc-dialog-title", text: "Edit inspection" }),
        dlgField("ie-date", "Date", date),
        dlgField("ie-time", "Time", time),
        dlgField("ie-host", "Host", host),
        dlgField("ie-notes", "Notes", notes),
        err,
        el("div", { class: "cc-dialog-actions" }, cancel, save)
      );
      form.addEventListener("submit", async (ev) => {
        ev.preventDefault();
        if (!date.value) {
          err.textContent = "Date is required.";
          return;
        }
        if (time.validity.badInput) {
          err.textContent = "The time is not finished: complete it or clear it.";
          return;
        }
        save.disabled = true;
        err.textContent = "";
        try {
          await api("/api/inspections/" + i.id, {
            method: "PATCH",
            body: JSON.stringify({ date: date.value, time: time.value || null, host: host.value.trim(), notes: notes.value.trim() }),
          });
          d.close();
          setLine($("inspectionStatus"), "Inspection saved.", "ok");
          await loadInspections();
        } catch (e) {
          err.textContent = e.message;
          save.disabled = false;
        }
      });
      d.append(form);
    });
  }

  async function onBook(ev) {
    ev.preventDefault();
    const status = $("inspectionStatus");
    const date = $("iDate").value;
    if (!date) {
      setLine(status, "Date is required.", "err");
      $("iDate").focus();
      return;
    }
    if ($("iTime").validity.badInput) {
      setLine(status, "The time is not finished: complete it or clear it.", "err");
      $("iTime").focus();
      return;
    }
    const btn = $("iBook");
    btn.disabled = true;
    setLine(status, "Booking...", "muted");
    try {
      await api("/api/job-records/" + jobId + "/inspections", {
        method: "POST",
        body: JSON.stringify({ date, time: $("iTime").value || null, host: $("iHost").value.trim(), notes: $("iNotes").value.trim() }),
      });
      for (const id of ["iDate", "iTime", "iNotes"]) $(id).value = "";
      toggleForm("inspectionOpen", "inspectionForm", false);
      setLine(status, "Inspection booked.", "ok");
      await loadInspections();
    } catch (e) {
      setLine(status, e.message, "err");
    } finally {
      btn.disabled = false;
    }
  }

  // ---- Planner (docs/plans/m7-contracts.md section 14.3) ------------------------------------
  // The job's hand-made planner events in the next 90 days (at most 20) that this viewer may see:
  // the server applies the planner's layer rules, so no one sees another person's Personal events
  // or another department's. The layer is named in words; the markers belong to the Planner page.
  const plannerEl = $("planner");

  // "09:00" -> "9:00"
  function fmtTime(t) {
    const m = /^(\d{2}):(\d{2})$/.exec(t || "");
    return m ? Number(m[1]) + ":" + m[2] : t || "";
  }

  function renderPlanner(rows, more, labels) {
    const body = $("plannerBody");
    if (!rows.length) {
      body.replaceChildren(el("p", { class: "muted jo-empty", text: "Nothing on the planner for this job." }));
      return;
    }
    const table = el("table", { class: "hs-table jo-table jo-planner" });
    table.append(headRow(["Date", "Event", "Layer", ""]));
    const tb = el("tbody");
    for (const it of rows) {
      const date = el("td", { class: "jo-strong jo-dates" });
      date.append(el("span", { text: fmtDate(it.start) + (it.end && it.end !== it.start ? " – " + fmtDate(it.end) : "") }));
      const time = it.allDay || !it.startTime ? "All day" : fmtTime(it.startTime) + (it.endTime ? "–" + fmtTime(it.endTime) : "");
      date.append(el("span", { class: "jo-note", text: time }));
      const open = el("a", {
        class: "hs-btn",
        href: "/planner.html?date=" + encodeURIComponent(it.start) + "&event=" + encodeURIComponent(it.id),
        text: "Open",
      });
      open.setAttribute("aria-label", "Open " + it.title + " in the planner");
      tb.append(
        el(
          "tr",
          {},
          date,
          el("td", { class: "jo-text", text: it.title }),
          el("td", { text: labels[it.layer] || it.layer }),
          el("td", { class: "jo-open" }, open)
        )
      );
    }
    table.append(tb);
    const parts = [tableWrap(table)];
    if (more) parts.push(el("p", { class: "muted jo-more", text: "And more on the planner" }));
    body.replaceChildren(...parts);
  }

  async function loadPlanner() {
    let data, meta;
    try {
      [data, meta] = await Promise.all([api("/api/planner/job/" + jobId), api("/api/planner/layers")]);
    } catch (e) {
      setLine($("plannerStatus"), "The planner could not be loaded.", "err");
      return;
    }
    setLine($("plannerStatus"), "", "muted");
    const labels = {};
    for (const l of (meta && meta.layers) || []) labels[l.id] = l.label;
    renderPlanner((data && data.rows) || [], !!(data && data.more), labels);
  }

  // ---- Photos ----------------------------------------------------------------------------
  let photos = [];

  function renderPhotos() {
    const body = $("photosBody");
    if (!photos.length) {
      body.replaceChildren(el("p", { class: "muted jo-empty", text: "No photos linked to this job yet. Photos and files added to notes also show here." }));
      return;
    }
    const grid = el("div", { class: "jo-photos" });
    for (const p of photos) {
      const img = el("img", { src: p.thumbUrl, alt: p.tags ? p.tags : "Job photo", loading: "lazy" });
      if (p.width && p.height) {
        img.setAttribute("width", String(p.width));
        img.setAttribute("height", String(p.height));
      }
      const a = el("a", { class: "jo-thumb", href: p.url, target: "_blank", rel: "noopener", title: p.tags || "Open the full photo" }, img);
      const note = p.review === "pending" ? "Waiting for approval" : p.review === "off_search" ? "Not in photo search" : "";
      grid.append(el("figure", { class: "jo-photo" }, a, p.tags ? el("figcaption", { text: p.tags }) : null, note ? el("figcaption", { class: "muted", text: note }) : null));
    }
    body.replaceChildren(grid);
  }

  async function loadPhotos() {
    try {
      photos = await api("/api/photos?jobId=" + jobId);
    } catch (e) {
      setLine($("photosStatus"), e.message, "err");
      return;
    }
    renderPhotos();
  }

  async function onUpload(ev) {
    ev.preventDefault();
    const status = $("photosStatus");
    const files = $("pFiles").files;
    if (!files || !files.length) {
      setLine(status, "Choose at least one photo.", "err");
      return;
    }
    const btn = $("pUpload");
    btn.disabled = true;
    setLine(status, "Uploading " + files.length + (files.length === 1 ? " photo..." : " photos..."), "muted");
    try {
      const fd = new FormData();
      fd.append("jobId", String(jobId));
      fd.append("source", "job"); // WIP, and waits on Photos > To approve before photo search
      fd.append("tags", $("pTags").value);
      for (const f of files) fd.append("photos", f);
      const res = await authFetch("/api/photos", { method: "POST", body: fd });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Upload failed (" + res.status + ")");
      const made = (data.created || []).length;
      const failed = (data.failed || []).length;
      setLine(status, "Uploaded " + made + (made === 1 ? " photo" : " photos") + (failed ? ", " + failed + " failed." : "."), failed ? "err" : "ok");
      $("pFiles").value = "";
      $("pTags").value = "";
      if (!failed) toggleForm("photosOpen", "photoForm", false);
      await loadPhotos();
    } catch (e) {
      setLine(status, e.message, "err");
    } finally {
      btn.disabled = false;
    }
  }

  // ---- Tasks and Comments (docs/plans/m4-contracts.md section 6) -----------------------------
  // The widgets are shared: ccTasks (taskui.js) is the task dialog, ccComments (comments.js) the thread.
  const tasksEl = $("tasks");
  const commentsEl = $("comments");
  let tasksSeq = 0;

  function dueText(t) {
    return t.dueDate ? fmtDate(t.dueDate) : "No date";
  }

  // The Tasks section's message line for Done / Undo: text, or a node holding the Undo button; null clears it.
  function sayTaskDone(what, kind) {
    const line = $("tasksStatus");
    if (what == null) return setLine(line, "", "muted");
    setLine(line, "", kind === "err" ? "err" : "ok");
    line.append(what);
  }

  function renderTasks(rows) {
    const body = $("tasksBody");
    if (!rows.length) {
      body.replaceChildren(el("p", { class: "muted jo-empty", text: "No tasks on this job yet." }));
      return;
    }
    const table = el("table", { class: "hs-table jo-table jo-tasks" });
    table.append(headRow(["Task", "For", "Due", "Status", ""]));
    const tb = el("tbody");
    for (const t of rows) {
      const open = t.status === "open";
      const openIt = () => openTaskDialog(t.id);
      const title = el("button", { type: "button", class: "jo-linkbtn", "data-cc-badge-link": `/tasks.html?task=${t.id}`, text: t.title });
      title.addEventListener("click", (ev) => {
        ev.stopPropagation();
        openIt();
      });
      const due = el("td", { class: t.overdue ? "jo-overdue-red" : "" });
      due.append(document.createTextNode(dueText(t)));
      if (t.overdue) due.append(el("span", { class: "jo-overdue-tag jo-overdue-red", text: "Overdue" }));
      const [label, badge] = open ? ["Open", "hs-badge-teal"] : t.status === "done" ? ["Done", "hs-badge-go"] : ["Cancelled", "hs-badge-na"];
      const tr = el(
        "tr",
        { class: "jo-taskrow" + (open ? "" : " jo-cancelled") },
        el("td", { class: "jo-strong jo-text" }, title),
        el("td", { text: t.assignee ? t.assignee.name : "" }),
        due,
        el("td", {}, el("span", { class: "hs-badge " + badge, text: label }))
      );
      // 0.2.24: Done on the row (open tasks; ccTasks.canMarkDone decides), with Undo for 8 seconds.
      const doneCell = el("td", { class: "jo-donecell" });
      const doneBtn = window.ccTasks && window.ccTasks.doneButton(t, { onChange: loadTasks, say: sayTaskDone });
      if (doneBtn) doneCell.append(doneBtn);
      tr.append(doneCell);
      tr.addEventListener("click", openIt);
      tb.append(tr);
    }
    table.append(tb);
    $("tasksBody").replaceChildren(tableWrap(table));
    if (window.cc && window.cc.refreshBadges) window.cc.refreshBadges();
  }

  // Open tasks due within a week, and any overdue, on Needs attention; the tab counts every open one.
  function attendTasks(rows) {
    const A = window.JobAttention;
    if (!A) return;
    const open = rows.filter((t) => t.status === "open");
    const week = new Date(Date.parse(sydneyToday() + "T00:00:00Z") + 7 * 86400000).toISOString().slice(0, 10);
    const soon = open.filter((t) => t.overdue || (t.dueDate && t.dueDate <= week));
    A.lines("tasks", soon.map((t) => ({ late: !!t.overdue, tab: "planner", text: `Task ${t.overdue ? "overdue, was due" : "due"} ${fmtWeekday(t.dueDate)}: ${t.title}` })));
    A.count("planner", "tasks", { n: open.length, late: open.some((t) => t.overdue), plain: true });
  }

  async function loadTasks() {
    const mine = ++tasksSeq;
    let data;
    try {
      data = await api("/api/tasks?view=job&jobId=" + jobId);
    } catch (e) {
      if (mine === tasksSeq) setLine($("tasksStatus"), e.message, "err");
      return;
    }
    if (mine !== tasksSeq) return;
    setLine($("tasksStatus"), "", "muted");
    renderTasks(data.rows || []);
    attendTasks(data.rows || []);
  }

  function openTaskDialog(id) {
    if (window.ccTasks) window.ccTasks.openTask(id, { onChange: loadTasks });
  }

  function onNewTask() {
    if (window.ccTasks) window.ccTasks.newTask({ jobId: jobId, jobName: job ? job.name : "", onChange: loadTasks });
  }

  function startTasksAndComments(list) {
    if (can("tasks.use")) {
      tasksEl.hidden = false;
      $("newTask").addEventListener("click", onNewTask);
      list.push(loadTasks());
    }
    if (can("jobs.view")) {
      commentsEl.hidden = false;
      if (window.ccComments) {
        window.ccComments.mount($("commentsBody"), "job", jobId, { canWrite: can("messages.use"), heading: false, bar: $("commentsBar") });
      }
    }
  }

  // ---- From Joinr (docs/plans/m6-contracts.md section 6) ---------------------------------
  // Shown only when GET /api/joinr/job/:id returns the intake record linked to this job.
  // All Joinr text goes in through textContent; the link is only http(s).
  const joinrEl = $("joinr");
  let joinrSeq = 0;

  function fmtInstant(iso) {
    const d = new Date(iso);
    if (!iso || Number.isNaN(d.getTime())) return "";
    const p = new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
    return fmtDate(p);
  }
  function agoText(iso) {
    const t = Date.parse(iso || "");
    if (Number.isNaN(t)) return "";
    const s = Math.max(0, Math.round((Date.now() - t) / 1000));
    if (s < 60) return "just now";
    const m = Math.round(s / 60);
    if (m < 60) return m + (m === 1 ? " minute ago" : " minutes ago");
    const h = Math.round(m / 60);
    if (h < 48) return h + (h === 1 ? " hour ago" : " hours ago");
    return Math.round(h / 24) + " days ago";
  }
  function joinrEventText(it) {
    switch (it.lastEvent) {
      case "unwon":
        if (it.joinrStatus === "cancelled") return "The quote was revised in Joinr (this version was cancelled).";
        return "Joinr says this quote is no longer won (now " + it.joinrStatus + ").";
      case "deleted": return "This quote was deleted in Joinr.";
      case "won": return "Joinr marked a quote won again (a new revision, or won once more).";
      default: return "This quote was edited in Joinr.";
    }
  }
  function sumItem(label, ...kids) {
    return el("div", { class: "jo-sumitem" }, el("span", { class: "jo-sumlabel", text: label }), ...kids);
  }

  function renderJoinr(it) {
    joinrEl.hidden = false;
    if (window.JobAttention) {
      window.JobAttention.lines("guard", it.changed ? [{ tab: "quote", text: "Changed in Joinr: " + joinrEventText(it) + " Not acknowledged yet" }] : []);
      window.JobAttention.count("quote", "joinr", { n: it.changed ? 1 : 0, word: "change" });
    }
    const url = typeof (it.quote && it.quote.url) === "string" && /^https?:\/\/\S+$/i.test(it.quote.url) ? it.quote.url : null;
    const status = String(it.joinrStatus || "");
    const items = [sumItem("Quote number", el("span", { class: "jo-sumval", text: it.quoteNumber || "None" }))];
    // 0.2.42 (joinr-revision-guard-plan section 2): the Joinr revision the job was built from.
    const g = it.guard;
    if (g && g.linked) {
      const built = g.heldQuoteId
        ? "Joinr revision " + (g.heldRevision == null ? "?" : g.heldRevision) + (g.heldWonAt ? ", won " + fmtInstant(g.heldWonAt) : "")
        : "Not recorded yet";
      items.push(sumItem("Job built from", el("span", { class: "jo-sumval jo-built", text: built })));
    }
    if (url) {
      items.push(sumItem("Quote", el("a", { class: "jo-sumval", href: url, target: "_blank", rel: "noopener noreferrer", text: "Open in Joinr" })));
    }
    items.push(
      sumItem("Status in Joinr", el("span", { class: "jo-sumval", text: status ? status.charAt(0).toUpperCase() + status.slice(1) : "Unknown" })),
      sumItem("Last seen", el("span", { class: "jo-sumval", text: [fmtInstant(it.lastSeenAt), agoText(it.lastSeenAt)].filter(Boolean).join(", ") || "Unknown" }))
    );
    if (it.state === "accepted" || it.state === "linked") {
      const who = it.decidedBy && it.decidedBy.id == null && it.decidedBy.name ? " automatically" : it.decidedBy && it.decidedBy.name ? " by " + it.decidedBy.name : "";
      const on = it.decidedAt ? " on " + fmtInstant(it.decidedAt) : "";
      items.push(sumItem("Decision", el("span", { class: "jo-sumval", text: (it.state === "linked" ? "Linked" : "Accepted") + who + on })));
    }
    // M12 (m12-contracts sections 4.5 and 9.1): each room's benchtop text as typed in Joinr, cleaned
    // as the server's benchtopText: strings only, trimmed, each cut to 200 (never splitting a
    // surrogate pair), blanks and duplicates dropped, order kept.
    const raw = it.quote && it.quote.raw && Array.isArray(it.quote.raw.benchtops) ? it.quote.raw.benchtops : [];
    const cut = (s, max) => {
      if (s.length <= max) return s;
      const c = s.charCodeAt(max - 1);
      return s.slice(0, c >= 0xd800 && c <= 0xdbff ? max - 1 : max);
    };
    const tops = [...new Set(raw.filter((s) => typeof s === "string").map((s) => s.trim()).filter(Boolean).map((s) => cut(s, 200)))];
    if (tops.length) items.push(sumItem("Benchtop (as typed)", el("span", { class: "jo-sumval jt-astyped", text: tops.join("; ") })));
    const nodes = [el("div", { class: "jo-summary jo-joinr" }, ...items)];

    // 0.2.65 (docs/plans/joinr-choose-plan.md): Acknowledge is replaced by a choice. Edited or re-won: a
    // Job / Joinr table (joinrchoose.js). No longer won or deleted: keep it, Open in Joinr, or Move to Lost.
    // After the alert is cleared, a line stays while the job and Joinr still differ.
    const edit = can("jobs.edit");
    const gone = !!(g && g.reason === "not_won");
    if (it.changed) {
      const note = el(
        "div",
        { class: "hs-callout hs-callout-orange jo-joinr-changed" },
        el("h3", { text: "Changed in Joinr" }),
        el("p", { class: "jo-joinr-p", text: joinrEventText(it) })
      );
      if (gone) {
        if (g.blocked) note.append(el("p", { class: "jo-joinr-p muted", text: "Ordering and invoicing are on hold until this is settled." }));
        if (edit) {
          const acts = el("div", { class: "jo-joinr-acts" });
          const keep = el("button", { type: "button", class: "hs-btn hs-btn-primary", text: "The job is still going: keep it" });
          keep.addEventListener("click", () => ackJoinr(it, keep));
          acts.append(keep);
          if (url) acts.append(el("a", { class: "hs-btn", href: url, target: "_blank", rel: "noopener noreferrer", text: "Open in Joinr" }));
          if (job && moveTargets().has("lost")) {
            const lost = el("button", { type: "button", class: "hs-btn", text: "Move the job to Lost..." });
            lost.addEventListener("click", () => moveStageTo("lost"));
            acts.append(lost);
          }
          note.append(acts, el("p", { class: "jo-joinr-p muted jo-joinr-small", text: "Keep it clears the alert. If Joinr marks the quote won again, the choice of version appears here." }));
        }
      } else if (edit && window.JoinrChoose) {
        const host = el("div", { class: "jc" });
        note.append(host);
        window.JoinrChoose.table(host, { jobId, quoteNumber: it.quoteNumber, onSaved: choiceSaved });
      } else {
        note.append(el("p", { class: "jo-joinr-p muted", text: "This job has not been changed." }));
        if (it.differences && it.differences.length) {
          const ul = el("ul", { class: "jo-joinr-diff" });
          for (const d of it.differences) {
            ul.append(el("li", {}, el("b", { text: d.label + ": " }), document.createTextNode("job " + d.job + ", Joinr " + d.joinr)));
          }
          note.append(el("p", { class: "jo-joinr-p muted", text: "Where this job and Joinr now differ:" }), ul);
        }
      }
      nodes.push(note);
    } else if (!gone && it.differs && it.differs.count) {
      const n = it.differs.count;
      const line = el(
        "div",
        { class: "jo-joinr-differs" },
        el(
          "p",
          { class: "jo-joinr-p" },
          el("b", { text: "This job differs from Joinr" }),
          document.createTextNode(" "),
          el("span", { class: "muted", text: `in ${n} ${n === 1 ? "place" : "places"} (${it.differs.labels.join(", ")}).` })
        )
      );
      if (edit && window.JoinrChoose) {
        const open = el("button", { type: "button", class: "hs-btn", text: "Choose which is right..." });
        open.addEventListener("click", () => {
          open.hidden = true;
          const host = el("div", { class: "jc" });
          line.append(host);
          window.JoinrChoose.table(host, { jobId, quoteNumber: it.quoteNumber, onSaved: choiceSaved });
        });
        line.firstChild.append(document.createTextNode(" "), open);
      }
      nodes.push(line);
    }
    $("joinrBody").replaceChildren(...nodes);
  }

  async function loadJoinr(keepMsg) {
    const mine = ++joinrSeq;
    let res;
    try {
      res = await authFetch("/api/joinr/job/" + jobId, { headers: { Accept: "application/json" } });
    } catch (e) {
      if (mine === joinrSeq) joinrEl.hidden = true;
      return;
    }
    if (mine !== joinrSeq) return;
    if (!res.ok) {
      // 404: not from Joinr. 403 and anything else: nothing to show.
      joinrEl.hidden = true;
      return;
    }
    let it;
    try {
      it = await res.json();
    } catch (e) {
      joinrEl.hidden = true;
      return;
    }
    if (mine !== joinrSeq) return;
    if (!it || typeof it !== "object" || !it.id) {
      joinrEl.hidden = true;
      return;
    }
    if (!keepMsg) setLine($("joinrStatus"), "", "muted");
    renderJoinr(it);
  }

  // 0.2.65: after Save choices, the parts the choice can change: the details and value, the From Joinr
  // section, the guard banner, the Materials lanes and the invoices.
  async function choiceSaved(out, d) {
    if (out && out.job) {
      adoptJob(out.job);
      if (openCard) applyAccess();
      else fill();
      renderMeta();
    }
    if (window.JobTabs) window.JobTabs.refreshFacts();
    document.dispatchEvent(new CustomEvent("cc:job-changed")); // the job list's row (jobs.js): name, Out of step tag
    await loadJoinr(true);
    setLine($("joinrStatus"), window.JoinrChoose.savedText(out, d), "ok");
    if (window.JobGuard) window.JobGuard.render();
    if (window.JobMaterials) window.JobMaterials.refresh();
    loadInvoices();
  }

  async function ackJoinr(it, btn) {
    const status = $("joinrStatus");
    btn.disabled = true;
    setLine(status, "Saving...", "muted");
    try {
      await api("/api/joinr/intake/" + it.id + "/acknowledge", { method: "POST", body: "{}" });
      setLine(status, "Kept. The alert is cleared.", "ok");
    } catch (e) {
      setLine(status, e.message, "err");
      btn.disabled = false;
      return;
    }
    await loadJoinr(true);
  }

  // ---- start-up --------------------------------------------------------------------------
  // Permissions come from the shell, so wait for it before deciding what to show.
  async function pageReady() {
    if (document.readyState !== "complete") await new Promise((r) => window.addEventListener("load", r, { once: true }));
    if (window.cc && window.cc.ready) await window.cc.ready;
  }

  function jumpToHash() {
    const id = window.JobTabs && window.JobTabs.hashId();
    const target = id && document.getElementById(id);
    if (target && !target.hidden) target.scrollIntoView();
  }

  async function startSections() {
    await pageReady();
    sectionsReady = true;
    const tasks = [];
    if (can("jobs.view")) tasks.push(loadJoinr());
    // The whole Joinr quote (jobquote.js; task J4): money in it only for jobs.value holders, by the server.
    if (can("jobs.view") && window.JobQuote) tasks.push(window.JobQuote.start({ jobId }));
    if (can("jobs.view")) {
      // 0.2.43 (docs/plans/orders-materials-plan.md): Orders & materials is one set of status lanes
      // (jobmaterials.js) showing every order line. This file keeps the Materials ordered / in summary above them.
      if (window.JobMaterials) {
        tasks.push(window.JobMaterials.start({
          jobId,
          can,
          onJobState: applyJobState,
        }));
      }
      renderOrdersSummary();
      // M12: the Benchtops section (jobstone.js), before the #benchtops jump.
      if (window.JobStone) tasks.push(window.JobStone.start({ jobId, can }));
    }
    if (can("jobs.view") || can("scheduling.view")) {
      $("inspectionForm").addEventListener("submit", onBook);
      $("inspectionOpen").addEventListener("click", () => toggleForm("inspectionOpen", "inspectionForm"));
      const me = window.cc && window.cc.me;
      if (me && me.displayName && !$("iHost").value) $("iHost").value = me.displayName;
      tasks.push(loadInspections());
    }
    if (can("planner.view")) {
      plannerEl.hidden = false;
      tasks.push(loadPlanner());
    }
    if (can("photos.search") || can("photos.admin")) {
      photosEl.hidden = false;
      $("photosOpen").hidden = !can("photos.admin");
      $("photosOpen").addEventListener("click", () => toggleForm("photosOpen", "photoForm"));
      $("photoForm").addEventListener("submit", onUpload);
      tasks.push(loadPhotos());
    }
    startTasksAndComments(tasks);
    tasks.push(loadInvoices());
    await Promise.allSettled(tasks);
    jumpToHash();
  }

  async function init() {
    if (isNew) {
      titleEl.textContent = "New job";
      document.title = "New job - Crosscuts";
      buildForm();
      fill();
    } else {
      try {
        job = await api("/api/job-records/" + jobId);
      } catch (e) {
        // jobs.html sent us to the job looked at last, and it has gone: back to the list instead.
        if (e.status === 404) {
          let sentHere = false;
          try {
            sentHere = sessionStorage.getItem("cc.jobs.opened") === String(jobId);
            localStorage.removeItem("cc.jobs.last");
            sessionStorage.removeItem("cc.jobs.opened");
          } catch (err) { /* storage blocked */ }
          if (sentHere) { location.replace("/jobs.html"); return; }
        }
        titleEl.textContent = "Job not found";
        formEl.replaceChildren(el("p", { class: "muted", text: e.message }));
        return;
      }
      titleEl.textContent = job.name;
      document.title = job.name + " - Crosscuts";
      buildForm();
      fill();
      renderMeta();
      startSections();
    }
    formEl.addEventListener("submit", onSubmit);
    // The shell may finish loading permissions after first paint.
    window.addEventListener("load", applyAccess);
    document.addEventListener("cc:ready", applyAccess);
  }

  init();
})();
