(function () {
  // api(), toast(), guarded() come from /shared.js, loaded before this file.
  const $ = (id) => document.getElementById(id);

  const ROLE_LABELS = {
    admin: "Admin",
    accounts: "Accounts",
    design_pm: "Projects",
    scheduling: "Scheduling",
    showroom: "Showroom",
    workshop: "Workshop",
    ordering: "Ordering",
    workshop_manager: "Workshop Manager",
  };

  let meta = { roles: [], keys: [], presets: {}, ownerOnlyKeys: [], ownerId: null, workers: [] };
  let users = [];
  let selectedId = null;
  let myId = null; // best effort, from cc.me; stays null if unavailable
  let amOwner = false; // M13: the viewer is the owner (cc.me.isOwner); the server enforces the rules

  // M13 (docs/plans/m13-contracts.md section 10.1): the owner-only keys from GET /api/users/meta.
  const ownerOnly = () => new Set(meta.ownerOnlyKeys || []);
  // The first owner-only key (in KEYS order) a user holds by a grant override, or null: only the
  // owner may reset that login's password (section 3.4).
  function grantedOwnerKey(u) {
    const keys = ownerOnly();
    const granted = new Set(u.overrides.filter((o) => o.effect === "grant").map((o) => o.key));
    return meta.keys.find((k) => keys.has(k) && granted.has(k)) || null;
  }
  // The OWNER mark (uppercase and letterspaced by users.css).
  const ownerMark = () => h("span", { class: "us-owner", text: "Owner" });

  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === false || v == null) continue;
      if (k === "class") el.className = v;
      else if (k === "text") el.textContent = v;
      else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? "" : v);
    }
    for (const kid of kids.flat()) {
      if (kid == null || kid === false) continue;
      el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }

  const roleLabel = (r) => ROLE_LABELS[r] || r;
  const selected = () => users.find((u) => u.id === selectedId) || null;

  function fmtDate(iso) {
    if (!iso) return "Never";
    const d = new Date(iso);
    if (isNaN(d)) return iso;
    return d.toLocaleString("en-AU", {
      timeZone: "Australia/Sydney",
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  }

  // Keys the given roles hand out, before any override.
  function presetKeys(roles) {
    const s = new Set();
    for (const r of roles) for (const k of meta.presets[r] || []) s.add(k);
    return s;
  }

  function roleChecks(container, checked) {
    container.innerHTML = "";
    for (const role of meta.roles) {
      const cb = h("input", { type: "checkbox", value: role });
      cb.checked = checked.includes(role);
      container.append(h("label", {}, cb, roleLabel(role)));
    }
  }

  const checkedRoles = (container) =>
    [...container.querySelectorAll("input:checked")].map((cb) => cb.value);

  // --- Loading ---

  async function load() {
    users = await api("/api/users");
    renderTable();
    renderDetail();
  }

  // Replace one user in place from an API response, then redraw.
  function applyUser(u, resetForm) {
    const i = users.findIndex((x) => x.id === u.id);
    if (i >= 0) users[i] = u;
    else users.push(u);
    renderTable();
    renderDetail(resetForm);
  }

  // --- Table ---

  function renderTable() {
    const body = $("userRows");
    body.innerHTML = "";
    $("emptyMsg").hidden = users.length > 0;
    $("userTable").hidden = users.length === 0;
    for (const u of users) {
      const tr = h("tr", { class: (u.id === selectedId ? "selected " : "") + (u.disabled ? "is-disabled" : "") });
      tr.addEventListener("click", () => select(u.id));
      const nameBtn = h("a", { class: "user-name", href: "#", text: u.displayName });
      nameBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        select(u.id);
      });
      tr.append(
        h("td", {}, nameBtn, u.isOwner ? ownerMark() : null),
        h("td", { text: u.username }),
        h(
          "td",
          { class: "roles" },
          u.roles.length ? u.roles.map((r) => h("span", { class: "hs-pill hs-pill-na", text: roleLabel(r) })) : h("span", { class: "text-muted", text: "none" }),
          u.overrides.length ? h("span", { class: "hs-pill hs-pill-check", text: `${u.overrides.length} override${u.overrides.length === 1 ? "" : "s"}` }) : null
        ),
        h(
          "td",
          {},
          u.disabled ? h("span", { class: "hs-badge hs-badge-stop", text: "Disabled" }) : h("span", { class: "hs-badge hs-badge-go", text: "Active" }),
          u.mustChangePassword ? h("span", { class: "hs-badge hs-badge-check", text: "Must change password" }) : null
        ),
        h("td", { text: fmtDate(u.lastLoginAt) }),
        h("td", { class: "num", text: String(u.activeSessions) })
      );
      body.append(tr);
    }
  }

  function select(id) {
    selectedId = id;
    renderTable();
    renderDetail();
    $("detail").scrollIntoView({ block: "nearest", behavior: "smooth" });
  }

  // After an ownership transfer the page reloads and opens the new owner's detail (#user=<id>).
  function selectFromHash() {
    const m = /^#user=(\d+)$/.exec(location.hash);
    if (!m) return;
    history.replaceState(null, "", location.pathname + location.search);
    if (users.some((u) => u.id === Number(m[1]))) select(Number(m[1]));
  }

  // --- Detail panel ---

  function renderDetail(resetForm) {
    const u = selected();
    $("detail").hidden = !u;
    if (!u) return;
    const self = myId !== null && u.id === myId;

    $("detailTitle").replaceChildren(`${u.displayName} (${u.username})${self ? " - you" : ""}`, u.isOwner ? ownerMark() : "");

    // M13 (section 10.1): nobody but the owner changes the owner's login, so anyone else sees the
    // owner's detail without its controls (the effective keys still show).
    const locked = u.isOwner && !amOwner;
    $("usOwnerLock").hidden = !locked;
    $("usDetailGrid").hidden = locked;

    // Only the owner resets the password of a login holding an owner-only key by a grant override.
    const heldKey = amOwner ? null : grantedOwnerKey(u);
    $("usResetBox").hidden = !!heldKey;
    $("usResetLock").hidden = !heldKey;
    $("usResetLock").textContent = heldKey ? `Only the owner can reset this password (they hold ${heldKey}).` : "";

    // Transfer ownership: the owner, on another enabled admin's detail.
    $("usTransferBox").hidden = !(amOwner && !u.isOwner && !u.disabled && u.roles.includes("admin"));
    // Reset the edit form only when switching user or after a profile save, so
    // changing an override doesn't wipe a half-typed name or unsaved role ticks.
    if (resetForm || $("detail").dataset.forUser !== String(u.id)) {
      $("detail").dataset.forUser = String(u.id);
      $("editDisplayName").value = u.displayName;
      $("resetPassword").value = "";
      roleChecks($("editRoles"), u.roles);
    }

    const tog = $("toggleDisabled");
    tog.textContent = u.disabled ? "Enable account" : "Disable account";
    tog.classList.toggle("hs-btn-stop", !u.disabled);
    tog.disabled = self && !u.disabled;
    tog.title = self && !u.disabled ? "You can't disable your own account" : "";

    $("signOutAll").textContent = `Sign out everywhere (${u.activeSessions})`;

    renderWorker(u);
    renderOverrides(u);
    renderEffective(u);
  }

  // The "Board worker" picker (migration 033): none, or a worker not already linked to another login.
  // The swatch shows the chosen worker's colour (hueColors() in shared.js).
  function renderWorker(u) {
    const sel = $("editWorker");
    const taken = new Map();
    for (const x of users) if (x.workerId != null && x.id !== u.id) taken.set(x.workerId, x.displayName);
    sel.replaceChildren(h("option", { value: "", text: "None" }));
    for (const w of meta.workers || []) {
      if (w.archived && w.id !== u.workerId) continue;
      const other = taken.get(w.id);
      const label = w.name + (w.archived ? " (archived)" : "") + (other ? " - linked to " + other : "");
      sel.append(h("option", { value: String(w.id), text: label, disabled: !!other }));
    }
    sel.value = u.workerId == null ? "" : String(u.workerId);
    const w = (meta.workers || []).find((x) => x.id === u.workerId);
    const sw = $("usWorkerSwatch");
    sw.hidden = !w;
    if (w && typeof hueColors === "function") sw.style.background = hueColors(w.hue).fg;
  }

  function renderOverrides(u) {
    const list = $("overrideList");
    list.innerHTML = "";
    // M13: the owner holds every key, so Default/Grant/Revoke are pointless there. A leftover
    // override (from before M13 or a transfer) shows with Clear only. Only the owner sees this
    // (anyone else gets the locked detail).
    $("usOverrideIntro").hidden = u.isOwner;
    $("usOwnerKeys").hidden = !u.isOwner;
    if (u.isOwner) {
      list.hidden = !u.overrides.length;
      for (const o of u.overrides) {
        list.append(
          h(
            "div",
            { class: "ov-row" },
            h("div", { class: "ov-key" }, o.key, h("small", { text: `leftover ${o.effect} override` })),
            h("button", {
              type: "button",
              class: "hs-btn hs-btn-quiet us-clear",
              text: "Clear",
              "aria-label": `Clear the leftover override for ${o.key}`,
              onclick: () => setOverride(u, o.key, "default", o.effect),
            }),
            h("div", { class: "ov-eff on", text: "allowed" })
          )
        );
      }
      return;
    }
    list.hidden = false;
    const preset = presetKeys(u.roles);
    const effective = new Set(u.perms);
    const byKey = new Map(u.overrides.map((o) => [o.key, o.effect]));
    const keysOwnerOnly = ownerOnly();
    for (const key of meta.keys) {
      const cur = byKey.get(key) || "default";
      const inPreset = preset.has(key);
      const isOwnerKey = keysOwnerOnly.has(key);
      // Only the owner grants or revokes an owner-only key (for anyone, themselves included).
      const lockedKey = isOwnerKey && !amOwner;
      const noteId = lockedKey ? `us-oknote-${key.replace(/[^a-z0-9]/gi, "-")}` : null;
      const seg = h("div", { class: "seg", role: "group", "aria-label": `Override for ${key}` });
      for (const [v, label] of [["default", "Default"], ["grant", "Grant"], ["revoke", "Revoke"]]) {
        seg.append(
          h("button", {
            type: "button",
            "data-v": v,
            "aria-pressed": String(cur === v),
            "aria-describedby": noteId,
            disabled: lockedKey,
            text: label,
            onclick: () => setOverride(u, key, v, cur),
          })
        );
      }
      const on = effective.has(key);
      list.append(
        h(
          "div",
          { class: "ov-row" + (lockedKey ? " us-row-locked" : "") },
          h(
            "div",
            { class: "ov-key" },
            key,
            h("small", { text: inPreset ? "from role" : "not in role" }),
            isOwnerKey && !lockedKey ? h("small", { class: "us-ownerkey", text: "owner only" }) : null,
            lockedKey ? h("small", { class: "us-ownerkey", id: noteId, text: "Only the owner can grant this" }) : null
          ),
          seg,
          h("div", { class: "ov-eff " + (on ? "on" : "off"), text: on ? "allowed" : "denied" })
        )
      );
    }
  }

  function renderEffective(u) {
    const preset = presetKeys(u.roles);
    $("effectiveCount").textContent = `(${u.perms.length} of ${meta.keys.length})`;
    const box = $("effectiveChips");
    box.innerHTML = "";
    if (!u.perms.length) box.append(h("span", { class: "text-muted", text: "No permissions." }));
    for (const k of u.perms) {
      // The owner holds every key as the owner, not by an override.
      const fromRole = preset.has(k);
      const title = fromRole ? "From role" : u.isOwner ? "Held as the owner" : "Granted by override";
      box.append(h("span", { class: "chip hs-pill " + (fromRole ? "hs-pill-na" : "granted"), text: k, title }));
    }
  }

  // --- Actions ---

  const setOverride = guarded(async (u, key, value, current) => {
    if (value === current) return;
    const path = `/api/users/${u.id}/overrides/${encodeURIComponent(key)}`;
    const updated =
      value === "default"
        ? await api(path, { method: "DELETE" })
        : await api(path, { method: "PUT", body: JSON.stringify({ effect: value }) });
    applyUser(updated);
  });

  $("saveProfile").addEventListener(
    "click",
    guarded(async () => {
      const u = selected();
      if (!u) return;
      const displayName = $("editDisplayName").value.trim();
      const roles = checkedRoles($("editRoles"));
      const body = {};
      if (displayName !== u.displayName) body.displayName = displayName;
      if (roles.slice().sort().join() !== u.roles.slice().sort().join()) body.roles = roles;
      if (!Object.keys(body).length) return toast("Nothing to save");
      applyUser(await api(`/api/users/${u.id}`, { method: "PATCH", body: JSON.stringify(body) }), true);
      toast("Saved");
    })
  );

  $("editWorker").addEventListener(
    "change",
    guarded(async () => {
      const u = selected();
      if (!u) return;
      const v = $("editWorker").value;
      try {
        applyUser(await api(`/api/users/${u.id}/worker`, { method: "PUT", body: JSON.stringify({ workerId: v === "" ? null : Number(v) }) }));
        toast(v === "" ? "Board worker cleared" : "Board worker saved");
      } catch (e) {
        renderWorker(u); // put the picker back to what is stored
        throw e;
      }
    })
  );

  // 2026-10-20 (Todd): change a login's username (PATCH /api/users/:id/username). Their password,
  // roles, overrides, worker link and sessions are untouched; only the name they type to sign in
  // changes. The rule is the server's (lib/username.js); the check here just saves a round trip.
  const USERNAME_MESSAGE =
    "Username must be a name (2-32 characters: letters, numbers, dot, dash, underscore) or an email address (up to 64 characters)";
  const USERNAME_PLAIN = /^[a-z0-9._-]{2,32}$/;
  const USERNAME_EMAIL = /^[a-z0-9._+-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/;
  function validUsername(v) {
    return v.length >= 2 && v.length <= 64 && (USERNAME_PLAIN.test(v) || USERNAME_EMAIL.test(v));
  }

  $("usRename").addEventListener("click", async () => {
    const u = selected();
    if (!u || !window.OrderUI) return;
    const ui = OrderUI.ui;
    const input = h("input", { class: "hs-input", type: "text", autocomplete: "off", autocapitalize: "none", spellcheck: "false", maxlength: "64", value: u.username });
    const done = await ui.dialog({
      title: "Change username",
      note: `The name ${u.displayName} types to sign in. Their password, roles and everything else stay as they are, and they stay signed in. A name or an email address.`,
      fields: [ui.field("New username", input)],
      submit: "Save",
      focus: input,
      run: async () => {
        const username = input.value.trim().toLowerCase();
        if (!validUsername(username)) throw new Error(USERNAME_MESSAGE);
        if (username === u.username.toLowerCase()) throw new Error("That is already their username");
        return await api(`/api/users/${u.id}/username`, { method: "PATCH", body: JSON.stringify({ username }) });
      },
    });
    if (done && done.id === u.id) {
      applyUser(done);
      toast("Username changed");
    }
  });

  $("toggleDisabled").addEventListener(
    "click",
    guarded(async () => {
      const u = selected();
      if (!u) return;
      if (!u.disabled && !confirm(`Disable ${u.displayName}? They'll be signed out everywhere and can't sign in.`)) return;
      applyUser(await api(`/api/users/${u.id}`, { method: "PATCH", body: JSON.stringify({ disabled: !u.disabled }) }), true);
      toast(u.disabled ? "Account enabled" : "Account disabled");
    })
  );

  $("signOutAll").addEventListener(
    "click",
    guarded(async () => {
      const u = selected();
      if (!u) return;
      if (!confirm(`Sign ${u.displayName} out of every device?`)) return;
      await api(`/api/users/${u.id}/sessions/revoke`, { method: "POST" });
      toast("Signed out everywhere");
      await load();
    })
  );

  $("resetBtn").addEventListener(
    "click",
    guarded(async () => {
      const u = selected();
      if (!u) return;
      const password = $("resetPassword").value;
      if (password.length < 8) return toast("Password must be at least 8 characters");
      if (!confirm(`Reset ${u.displayName}'s password? They'll be signed out everywhere.`)) return;
      await api(`/api/users/${u.id}/password`, { method: "POST", body: JSON.stringify({ password }) });
      $("resetPassword").value = "";
      toast("Password reset. They must change it at next sign-in.");
      await load();
    })
  );

  // M13 (section 10.1): the owner hands ownership to another enabled admin, typing their username
  // and the owner's own password (POST /api/users/:id/owner). A refusal shows its sentence in the
  // dialog; on success the page reloads (cc.me, the menu and the list) on the new owner's detail.
  $("usTransfer").addEventListener("click", async () => {
    const u = selected();
    if (!u || !window.OrderUI) return;
    const ui = OrderUI.ui;
    const confirmInput = h("input", { class: "hs-input", type: "text", autocomplete: "off", autocapitalize: "none", spellcheck: "false", maxlength: "64" });
    const passwordInput = h("input", { class: "hs-input", type: "password", autocomplete: "current-password", maxlength: "200" });
    const done = await ui.dialog({
      title: "Transfer ownership",
      note: `${u.displayName} becomes the owner and gets every key. You stay an admin without the owner-only keys unless they grant them back.`,
      fields: [ui.field(`Type ${u.username} to confirm`, confirmInput), ui.field("Your password", passwordInput)],
      submit: "Transfer",
      submitClass: "hs-btn-check",
      focus: confirmInput,
      run: async () => {
        if (!confirmInput.value.trim()) throw new Error(`Type ${u.username} to confirm`);
        if (!passwordInput.value) throw new Error("Enter your password");
        try {
          return await api(`/api/users/${u.id}/owner`, {
            method: "POST",
            body: JSON.stringify({ confirmUsername: confirmInput.value, password: passwordInput.value }),
          });
        } finally {
          passwordInput.value = "";
        }
      },
    });
    if (done && done.to) {
      location.hash = `user=${done.to.id}`;
      location.reload();
    }
  });

  $("detailClose").addEventListener("click", () => {
    selectedId = null;
    delete $("detail").dataset.forUser;
    renderTable();
    renderDetail();
  });

  // --- Add user ---

  function openAdd(open) {
    $("addForm").hidden = !open;
    if (open) {
      roleChecks($("newRoles"), []);
      $("newUsername").focus();
    } else {
      $("addForm").reset();
    }
  }
  $("addToggle").addEventListener("click", () => openAdd($("addForm").hidden));
  $("addCancel").addEventListener("click", () => openAdd(false));

  $("addForm").addEventListener(
    "submit",
    guarded(async (e) => {
      e.preventDefault();
      const body = {
        username: $("newUsername").value.trim().toLowerCase(),
        displayName: $("newDisplayName").value.trim(),
        password: $("newPassword").value,
        roles: checkedRoles($("newRoles")),
      };
      const created = await api("/api/users", { method: "POST", body: JSON.stringify(body) });
      openAdd(false);
      toast(`Created ${created.displayName}`);
      await load();
      select(created.id);
    })
  );

  // --- Business details and invoicing ---

  const TEXT_FIELDS = {
    tradingName: "setTradingName",
    legalName: "setLegalName",
    abn: "setAbn",
    address: "setAddress",
    phone: "setPhone",
    email: "setEmail",
    bankAccountName: "setBankAccountName",
    bsb: "setBsb",
    accountNumber: "setAccountNumber",
    contactName: "setContactName",
    contactEmail: "setContactEmail",
    contactPhone: "setContactPhone",
    payId: "setPayId",
    website: "setWebsite",
    termsRef: "setTermsRef",
    lateWording: "setLateWording",
  };
  const NUMBERING = ["setPrefix", "setNextNumber", "setPad"];
  let numberLocked = false;

  function showSettingsError(msg) {
    $("settingsError").textContent = msg || "";
    $("settingsError").hidden = !msg;
  }

  function fillSettings(s) {
    for (const [field, id] of Object.entries(TEXT_FIELDS)) $(id).value = s.business[field] || "";
    $("setTermsText").value = s.invoice.termsText || "";
    $("setPrefix").value = s.invoice.prefix;
    $("setNextNumber").value = s.invoice.nextNumber;
    $("setPad").value = s.invoice.pad;
    $("setDefaultDays").value = s.invoice.defaultDays;
    $("setLeadWeeks").value = s.board ? s.board.leadWeeks : 2;
    $("setShiftTime").value = s.shift ? s.shift.reminderTime : "16:00";
    numberLocked = !!s.invoice.numberLocked;
    for (const id of NUMBERING) $(id).disabled = numberLocked;
    $("setLockNote").hidden = !numberLocked;
  }

  // Whole-number fields: "" or a non-integer is a mistake the person should see, not a silent skip.
  function intField(id, label) {
    const raw = $(id).value.trim();
    if (!/^\d+$/.test(raw)) throw new Error(`${label} must be a whole number`);
    return Number(raw);
  }

  async function loadSettings() {
    fillSettings(await api("/api/settings"));
  }

  $("settingsForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    showSettingsError("");
    const btn = $("settingsSave");
    btn.disabled = true;
    try {
      const business = {};
      for (const [field, id] of Object.entries(TEXT_FIELDS)) business[field] = $(id).value;
      const invoice = { termsText: $("setTermsText").value, defaultDays: intField("setDefaultDays", "Default days to pay") };
      // Locked numbering is left out of the request; the server would also accept the unchanged values.
      if (!numberLocked) {
        invoice.prefix = $("setPrefix").value;
        invoice.nextNumber = intField("setNextNumber", "Next number");
        invoice.pad = intField("setPad", "Number padding");
      }
      const board = { leadWeeks: intField("setLeadWeeks", "Board lead (weeks)") };
      const shift = { reminderTime: $("setShiftTime").value };
      fillSettings(await api("/api/settings", { method: "PUT", body: JSON.stringify({ business, invoice, board, shift }) }));
      toast("Saved");
    } catch (err) {
      showSettingsError(err.message);
    } finally {
      btn.disabled = false;
    }
  });

  $("roundupBtn").addEventListener(
    "click",
    guarded(async () => {
      if (!confirm("Send the invoice round-up now to everyone who can edit invoices?")) return;
      const r = await api("/api/notifications/roundup/run", { method: "POST" });
      toast(r && r.sent > 0 ? `Round-up sent to ${r.sent} ${r.sent === 1 ? "person" : "people"}` : "Nothing to report");
    })
  );

  guarded(loadSettings)();

  // --- Joinr connection ---

  const JOINR_DEFAULT_URL = "https://app.joinr.com.au";
  const JOINR_URL_HINT =
    "Leave empty to use the standard address. Changing the address removes the saved key; enter the key for the new address.";
  let joinrKeyFromEnv = false;
  let joinrUrlFromEnv = false;

  function showJoinrError(msg) {
    $("joinrError").textContent = msg || "";
    $("joinrError").hidden = !msg;
  }

  function showJoinrResult(msg, ok) {
    const el = $("joinrTestResult");
    el.textContent = msg || "";
    el.className = "joinr-result" + (msg ? (ok ? " ok" : " bad") : "");
    el.hidden = !msg;
  }

  function renderJoinrStatus(s) {
    const el = $("joinrStatus");
    el.textContent = "";
    if (!s || !s.configured) {
      el.textContent = "Not connected: no API key is set.";
      return;
    }
    let line = s.lastRunAt ? `Last checked ${fmtDate(s.lastRunAt)}` : "Not checked yet";
    if (s.lastOkAt) line += `. Last successful check ${fmtDate(s.lastOkAt)}`;
    el.append(line + ".");
    if (s.lastError) {
      el.append(h("span", { class: "joinr-err", text: `Last error${s.lastErrorAt ? ` (${fmtDate(s.lastErrorAt)})` : ""}: ${s.lastError}` }));
    }
  }

  function fillJoinr(s) {
    // The standard address shows as the placeholder, not as a value to edit.
    $("joinrUrl").value = s.baseUrl && s.baseUrl !== JOINR_DEFAULT_URL ? s.baseUrl : "";
    $("joinrKey").value = "";
    joinrUrlFromEnv = !!s.baseUrlFromEnv;
    $("joinrUrl").disabled = joinrUrlFromEnv;
    $("joinrUrlHint").textContent = joinrUrlFromEnv
      ? `Set by the server's environment (JOINR_BASE_URL)${s.baseUrl ? `: ${s.baseUrl}` : ""}. Change it there.`
      : JOINR_URL_HINT;
    joinrKeyFromEnv = !!(s.key && s.key.fromEnv);
    const configured = !!(s.key && s.key.configured);
    $("joinrKeyHint").textContent = configured
      ? `Set, ending ••••${s.key.last4 || ""}${joinrKeyFromEnv ? " (set by the server's environment)" : ""}`
      : "Not set";
    $("joinrKey").placeholder = configured ? "Enter a new key to replace it" : "Paste the key from Joinr";
    $("joinrKey").disabled = joinrKeyFromEnv;
    $("joinrRemove").hidden = !configured || joinrKeyFromEnv;
    $("joinrTest").disabled = !configured;
    $("joinrImport").disabled = !configured;
    renderJoinrStatus(s.sync);
  }

  async function loadJoinr() {
    fillJoinr(await api("/api/joinr/settings"));
  }

  $("joinrSave").addEventListener("click", async () => {
    showJoinrError("");
    showJoinrResult("");
    const btn = $("joinrSave");
    btn.disabled = true;
    try {
      // An address set by the environment is not sent (the field is disabled).
      const body = joinrUrlFromEnv ? {} : { baseUrl: $("joinrUrl").value.trim() };
      const key = $("joinrKey").value.trim();
      if (key) body.apiKey = key;
      fillJoinr(await api("/api/joinr/settings", { method: "PUT", body: JSON.stringify(body) }));
      toast("Saved");
    } catch (err) {
      showJoinrError(err.message);
    } finally {
      btn.disabled = false;
    }
  });

  $("joinrTest").addEventListener(
    "click",
    guarded(async () => {
      showJoinrError("");
      if ($("joinrKey").value.trim()) {
        showJoinrResult("Save the new key first; the test uses what is saved.", false);
        return;
      }
      showJoinrResult("Testing...", true);
      const btn = $("joinrTest");
      btn.disabled = true;
      try {
        const r = await api("/api/joinr/test", { method: "POST" });
        showJoinrResult(r.ok ? `Connection OK. Joinr is at position ${r.cursor}.` : `Failed: ${r.error}`, r.ok);
      } catch (err) {
        showJoinrResult("");
        throw err;
      } finally {
        btn.disabled = false;
      }
    })
  );

  $("joinrRemove").addEventListener(
    "click",
    guarded(async () => {
      if (!confirm("Remove the Joinr API key? New won quotes will stop arriving until a key is set again.")) return;
      showJoinrError("");
      showJoinrResult("");
      fillJoinr(await api("/api/joinr/settings/key", { method: "DELETE" }));
      toast("Key removed");
    })
  );

  $("joinrImport").addEventListener(
    "click",
    guarded(async () => {
      if (!confirm("Import every quote that is currently won in Joinr? Each one not already in Crosscuts becomes a Won job straight away (or is linked to the one job with its quote number), with a task for the Projects team. Quotes already there are not duplicated.")) return;
      showJoinrError("");
      showJoinrResult("Importing...", true);
      const btn = $("joinrImport");
      btn.disabled = true;
      try {
        const r = await api("/api/joinr/import", { method: "POST" });
        if (r && r.ok && r.truncated) {
          // Stopped at the page limit: what came in is kept; running it again continues.
          showJoinrResult(`Imported ${r.items} ${r.items === 1 ? "item" : "items"}. ${r.message || "Stopped early; run it again to continue."}`, false);
        } else if (r && r.ok) {
          showJoinrResult(`Import finished: ${r.items} ${r.items === 1 ? "item" : "items"}.`, true);
        } else {
          showJoinrResult(`Import failed: ${(r && r.error) || "unknown error"}`, false);
        }
        await loadJoinr();
      } catch (err) {
        // The server's own message (for example "Not built") is the useful part.
        showJoinrResult(`Import failed: ${err.message}`, false);
      } finally {
        btn.disabled = false;
      }
    })
  );

  guarded(loadJoinr)();

  // --- Invoice email (0.2.13): the Resend key and the From address ---
  let mailKeyFromEnv = false;
  function showMailError(msg) {
    $("mailError").textContent = msg || "";
    $("mailError").hidden = !msg;
  }
  function fillMail(s) {
    $("mailFrom").value = s.from || "";
    $("mailKey").value = "";
    mailKeyFromEnv = !!(s.key && s.key.fromEnv);
    const configured = !!(s.key && s.key.configured);
    $("mailKeyHint").textContent = configured
      ? `Set, ending ••••${s.key.last4 || ""}${mailKeyFromEnv ? " (set by the server's environment)" : ""}`
      : "Not set: invoices can't be emailed until a key is saved";
    $("mailKey").placeholder = configured ? "Enter a new key to replace it" : "Paste the key from Resend";
    $("mailKey").disabled = mailKeyFromEnv;
    $("mailRemove").hidden = !configured || mailKeyFromEnv;
  }
  async function loadMail() {
    fillMail(await api("/api/invoice-email/settings"));
  }
  $("mailSave").addEventListener("click", async () => {
    showMailError("");
    const btn = $("mailSave");
    btn.disabled = true;
    try {
      const body = { from: $("mailFrom").value.trim() };
      const key = $("mailKey").value.trim();
      if (key) body.apiKey = key;
      fillMail(await api("/api/invoice-email/settings", { method: "PUT", body: JSON.stringify(body) }));
      toast("Saved");
    } catch (err) {
      showMailError(err.message);
    } finally {
      btn.disabled = false;
    }
  });
  $("mailRemove").addEventListener(
    "click",
    guarded(async () => {
      if (!confirm("Remove the Resend API key? Invoices can't be emailed until a key is saved again.")) return;
      showMailError("");
      fillMail(await api("/api/invoice-email/settings/key", { method: "DELETE" }));
    })
  );
  guarded(loadMail)();

  // --- Department helpers (0.2.38, docs/plans/agents-contracts.md section 8): key, on/off, cap ---
  function showAgError(msg) {
    $("agError").textContent = msg || "";
    $("agError").hidden = !msg;
  }
  let agKeyFromEnv = false;
  function fillAgents(s) {
    $("agKey").value = "";
    agKeyFromEnv = !!(s.key && s.key.fromEnv);
    const configured = !!(s.key && s.key.configured);
    $("agKeyHint").textContent = configured
      ? `Set, ending ••••${s.key.last4 || ""}${agKeyFromEnv ? " (set by the server's environment)" : ""}`
      : "Not set: the helpers stay off until a key is saved";
    $("agKey").placeholder = configured ? "Enter a new key to replace it" : "Paste the key from the Claude Console";
    $("agKey").disabled = agKeyFromEnv;
    $("agRemove").hidden = !configured || agKeyFromEnv;
    $("agCap").value = String(s.monthlyCapUsd);
    $("agSpent").textContent = `This month so far: US$${Number(s.monthToDateUsd).toFixed(2)}${s.warnAt80 ? " (over 80% of the cap)" : ""}`;
    $("agOn").checked = !!s.enabled;
    $("agOrdering").checked = !!(s.ordering && s.ordering.enabled);
  }
  async function loadAgents() {
    if (!(window.cc && window.cc.can && window.cc.can("agent.manage"))) return;
    $("helpersCard").hidden = false;
    fillAgents(await api("/api/agents/settings"));
  }
  $("agSave").addEventListener("click", async () => {
    showAgError("");
    const btn = $("agSave");
    btn.disabled = true;
    try {
      const key = $("agKey").value.trim();
      if (key) fillAgents(await api("/api/agents/key", { method: "PUT", body: JSON.stringify({ key }) }));
      const cap = Number($("agCap").value);
      fillAgents(
        await api("/api/agents/settings", {
          method: "PUT",
          body: JSON.stringify({ enabled: $("agOn").checked, ordering: { enabled: $("agOrdering").checked }, monthlyCapUsd: cap }),
        })
      );
      toast("Saved");
    } catch (err) {
      showAgError(err.message);
    } finally {
      btn.disabled = false;
    }
  });
  $("agRemove").addEventListener(
    "click",
    guarded(async () => {
      if (!confirm("Remove the Claude API key? The helpers stop until a key is saved again.")) return;
      showAgError("");
      fillAgents(await api("/api/agents/key", { method: "DELETE" }));
    })
  );
  // 0.2.41: Send the Monday Ordering digest now (agent.manage).
  $("agDigestSend").addEventListener(
    "click",
    guarded(async () => {
      if (!confirm("Send the Ordering digest now? The order managers get a bell and it is posted in the Ordering channel.")) return;
      showAgError("");
      const btn = $("agDigestSend");
      btn.disabled = true;
      try {
        const out = await api("/api/agents/digests/send-now", { method: "POST", body: "{}" });
        if (out.sent) location.href = "/digest.html?id=" + out.digest.id;
        else toast(out.message || "Nothing to send");
      } catch (err) {
        showAgError(err.message);
      } finally {
        btn.disabled = false;
      }
    })
  );
  if (window.cc && window.cc.ready) window.cc.ready.then(() => guarded(loadAgents)());

  // --- Job % complete (Todd 2026-12-06): the stage table, GET/PUT /api/settings/progress ---
  let pctShown = [];
  function showPctError(msg) {
    $("pctError").textContent = msg || "";
    $("pctError").hidden = !msg;
  }
  function pctInput(id, value, label) {
    const input = h("input", { class: "hs-input us-pct-in", id, type: "number", min: "0", max: "100", step: "1", "aria-label": label });
    input.value = String(value);
    return input;
  }
  function fillPct(d) {
    pctShown = d.stages;
    $("pctRows").replaceChildren(
      ...d.stages.map((s) =>
        h(
          "tr",
          {},
          h("td", { text: s.label }),
          h("td", {}, pctInput("pct-from-" + s.key, s.from, s.label + (s.ranged ? " from %" : " %"))),
          h("td", {}, s.ranged ? pctInput("pct-to-" + s.key, s.to, s.label + " to %") : h("span", { class: "text-muted", text: "One number" }))
        )
      )
    );
  }
  async function savePct(body, btn) {
    showPctError("");
    btn.disabled = true;
    try {
      fillPct(await api("/api/settings/progress", { method: "PUT", body: JSON.stringify(body) }));
      toast("Saved");
    } catch (err) {
      showPctError(err.message);
    } finally {
      btn.disabled = false;
    }
  }
  $("pctSave").addEventListener("click", () => {
    const table = {};
    try {
      for (const s of pctShown) {
        const from = intField("pct-from-" + s.key, s.label + (s.ranged ? " from" : ""));
        table[s.key] = { from, to: s.ranged ? intField("pct-to-" + s.key, s.label + " to") : from };
      }
    } catch (err) {
      showPctError(err.message);
      return;
    }
    savePct({ table }, $("pctSave"));
  });
  $("pctReset").addEventListener("click", () => {
    if (!confirm("Put every stage back to the starting table (Quoted 5 up to Invoiced 100)?")) return;
    savePct({ reset: true }, $("pctReset"));
  });
  guarded(async () => fillPct(await api("/api/settings/progress")))();

  // --- Default suppliers by section (docs/plans/jobpage-contracts.md section C) ---
  let msShown = [];
  function showMsError(msg) {
    $("msError").textContent = msg || "";
    $("msError").hidden = !msg;
  }
  function fillMs(d) {
    msShown = d.sections;
    $("msGrid").replaceChildren(
      ...d.sections.map((s) => {
        const field = h("div", { class: "field" });
        const input = h("input", { class: "hs-input", id: "ms-" + s.section, type: "text", maxlength: "200", autocomplete: "off", value: s.supplier || "" });
        input.value = s.supplier || "";
        field.append(h("label", { for: "ms-" + s.section, text: s.label }), input);
        return field;
      })
    );
  }
  $("msSave").addEventListener("click", async () => {
    showMsError("");
    const btn = $("msSave");
    btn.disabled = true;
    try {
      const sections = {};
      for (const s of msShown) sections[s.section] = $("ms-" + s.section).value.trim();
      fillMs(await api("/api/material-section-suppliers", { method: "PUT", body: JSON.stringify({ sections }) }));
      toast("Saved");
    } catch (err) {
      showMsError(err.message);
    } finally {
      btn.disabled = false;
    }
  });
  guarded(async () => fillMs(await api("/api/material-section-suppliers")))();

  // --- Backups (docs/plans/backup-contracts.md section 10) ---
  // Everything shown comes from GET /api/backup/status: states and fixed sentences only, never a
  // passphrase, password or address. All text goes in through textContent (h() with text).

  // The same sentence as lib/backup/sentences.js FIX_FIRST.
  const BK_FIX_FIRST =
    "The NAS refused the last copy's password or module. Place the NAS files again with the backup helper first: repeated refusals could make the NAS block the Umbrel.";
  const BK_POLL_MS = 3000;
  let bkPollTimer = null;
  // After Back up now: the newest finished run id seen just before it was pressed. Runs with a
  // higher id are this press's (or the run it joined), whatever the browser's clock says.
  let bkWatching = null;

  function bkBytes(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n < 0) return "";
    if (n < 1024) return `${n} ${n === 1 ? "byte" : "bytes"}`;
    const units = ["KB", "MB", "GB", "TB"];
    let v = n / 1024;
    let i = 0;
    while (v >= 1024 && i < units.length - 1) {
      v /= 1024;
      i += 1;
    }
    return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
  }

  const bkPlural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const bkSydneyDay = (d) => new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney" }).format(d);
  const bkSydneyHour = (d) =>
    Number(new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Sydney", hour: "numeric", hourCycle: "h23" }).format(d));

  // "Tonight at 1:30 am", "Today at 3:45 pm", "Saturday at 1:30 am", or the full date.
  function bkWhen(iso) {
    const d = new Date(iso);
    if (isNaN(d)) return "";
    const now = new Date();
    if (d.getTime() <= now.getTime() + 30000) return "Due now";
    const time = d.toLocaleTimeString("en-AU", { timeZone: "Australia/Sydney", hour: "numeric", minute: "2-digit" }).toLowerCase();
    const day = bkSydneyDay(d);
    const today = bkSydneyDay(now);
    const tomorrow = bkSydneyDay(new Date(now.getTime() + 86400000));
    const small = bkSydneyHour(d) < 6;
    if (day === today) return `${small && bkSydneyHour(now) < 6 ? "Tonight" : "Today"} at ${time}`;
    if (day === tomorrow) return `${small ? "Tonight" : "Tomorrow"} at ${time}`;
    if (d.getTime() - now.getTime() < 7 * 86400000) {
      const weekday = d.toLocaleDateString("en-AU", { timeZone: "Australia/Sydney", weekday: "long" });
      return `${weekday} at ${time}`;
    }
    return fmtDate(iso);
  }

  const BK_TRIGGER = { manual: "Back up now", schedule: "scheduled", startup: "catch-up after a restart" };

  function bkRunLine(run) {
    const when = fmtDate(run.finishedAt || run.startedAt);
    const by = BK_TRIGGER[run.trigger] || run.trigger;
    return `${when}, ${by}`;
  }

  function bkSnapshotState(s) {
    switch (s.snapshot.state) {
      case "ready":
        return ["On", "bk-good"];
      case "off":
        return ["Off: the backup passphrase is not on the server", "bk-attend"];
      case "invalid":
        return ["Not usable: the backup passphrase file is not usable (one line, at least 12 characters)", "bk-attend"];
      case "no_7zip":
        return ["7-Zip is missing", "bk-attend"];
      default:
        return [String(s.snapshot.state), "bk-attend"];
    }
  }

  function bkCopyState(s) {
    const c = s.copy;
    const f = c.files || {};
    switch (c.state) {
      case "off":
        return [c.lastSuccess ? "Off: the NAS address and password files are not on the server" : "Not set up", "bk-attend"];
      case "half":
        return [`Half set up: ${f.nasUrl === "missing" ? "nas-url" : "nas-password"} is missing`, "bk-attend"];
      case "invalid": {
        const bad = [];
        if (f.nasUrl === "not_usable") bad.push("nas-url is not an rsync://account@IP/module address");
        if (f.nasPassword === "not_usable") bad.push("nas-password is not usable");
        return [`Not usable: ${bad.length ? bad.join(" and ") : "a NAS file is not usable"}`, "bk-attend"];
      }
      case "locked":
        return [`Locked: ${BK_FIX_FIRST}`, "bk-attend"];
      case "ready":
        if (!s.tools.rsync) return ["Set up, but rsync is missing from the app image", "bk-attend"];
        if (s.snapshot.passphrase !== "set") return ["Set up, but it waits for the backup passphrase", "bk-attend"];
        return ["Set up", "bk-good"];
      default:
        return [String(c.state), "bk-attend"];
    }
  }

  // One kind's facts as hs-kvt rows: [label, text, class, sub-line].
  function bkFacts(container, rows) {
    container.innerHTML = "";
    for (const [label, text, cls, sub] of rows) {
      container.append(
        h("div", { class: "k", text: label }),
        h("div", { class: "v" + (cls ? ` ${cls}` : "") }, h("span", { text }), sub ? h("span", { class: "bk-sub", text: sub }) : null)
      );
    }
  }

  function bkKindRows(s, kind, stateCell, noun) {
    const k = s[kind];
    const rows = [["State", stateCell[0], stateCell[1]]];
    const running = s.running && s.running.kind === kind;
    if (running) {
      rows.push(["Last", "Running now.", "bk-good", `Started ${fmtDate(s.running.startedAt)}`]);
    } else if (k.last) {
      rows.push(["Last", k.last.sentence, k.last.status === "failed" ? "bk-attend" : "", bkRunLine(k.last)]);
      if (k.last.status === "failed" && k.lastSuccess) {
        rows.push(["Last good", fmtDate(k.lastSuccess.finishedAt || k.lastSuccess.startedAt), ""]);
      }
    } else {
      rows.push(["Last", `No ${noun} yet.`, ""]);
    }
    if (!s.scheduleOn) rows.push(["Next", "Not scheduled on this server", ""]);
    else if (k.retryAt) rows.push(["Next try", bkWhen(k.retryAt), "bk-attend"]);
    else if (k.nextAt) rows.push(["Next", bkWhen(k.nextAt), ""]);
    if (k.overdue) {
      const since = k.lastSuccess ? `since ${fmtDate(k.lastSuccess.finishedAt || k.lastSuccess.startedAt)}` : "yet";
      rows.push(["Overdue", kind === "copy" ? `No proven copy ${since}` : `No good snapshot ${since}`, "bk-attend"]);
    }
    return rows;
  }

  function bkKindLabel(a) {
    if (a.kind === "manual") return "Back up now";
    if (a.kind === "premerge") return "Before an employee merge";
    if (a.kind === "premigrate") {
      const m = a.migration != null ? a.migration : Number((/premigrate-(\d+)-/.exec(a.name) || [])[1]);
      return Number.isFinite(m) ? `Before migration ${String(m).padStart(3, "0")}` : "Before migration";
    }
    return "Nightly";
  }

  function bkArchives(s) {
    const body = $("bkArchiveRows");
    body.innerHTML = "";
    if (!s.archives.length) {
      body.append(h("tr", {}, h("td", { colspan: "3", class: "text-muted", text: "No archives yet." })));
    }
    for (const a of s.archives) {
      body.append(
        h("tr", {}, h("td", { text: fmtDate(a.made) }), h("td", { text: bkKindLabel(a) }), h("td", { class: "num", text: bkBytes(a.bytes) }))
      );
    }
    const t = s.totals;
    let line = `${bkPlural(t.archives, "archive", "archives")}, ${bkBytes(t.archiveBytes)}`;
    if (t.unverified) line += `; ${t.unverified} unverified set aside`;
    line += ".";
    if (t.blobsTracked) line += ` ${bkPlural(t.blobsTracked, "private file", "private files")} encrypted for the NAS, ${t.blobsProven} proved there.`;
    $("bkTotals").textContent = line;
  }

  function bkShowResult(msg, cls) {
    const el = $("bkResult");
    el.textContent = msg || "";
    el.className = "bk-result" + (msg && cls ? ` ${cls}` : "");
    el.hidden = !msg;
  }

  function renderBackups(s) {
    const banner = $("bkBanner");
    banner.hidden = s.enabled;
    banner.textContent = s.enabled ? "" : "Backups are switched off on this server.";
    bkFacts($("bkSnapshot"), bkKindRows(s, "snapshot", bkSnapshotState(s), "snapshot"));
    bkFacts($("bkCopy"), bkKindRows(s, "copy", bkCopyState(s), "copy"));
    bkArchives(s);
    const btn = $("backupRun");
    btn.disabled = !!s.running || !s.enabled;
    btn.textContent = s.running ? "Backing up…" : "Back up now";
  }

  // The newest finished run id in a status (0 when there is none). A run still going is left out,
  // so a run that Back up now joins counts as this press's.
  function bkNewestFinishedId(s) {
    let newest = 0;
    for (const run of (s && s.recent) || []) {
      if (run && run.status !== "running" && Number(run.id) > newest) newest = Number(run.id);
    }
    return newest;
  }

  // After a run this page started: the new sentences, in orange if either job failed.
  function bkFinished(s) {
    const after = bkWatching;
    bkWatching = null;
    const mine = (run) => run && run.status !== "running" && Number(run.id) > after;
    const parts = [];
    let failed = false;
    for (const run of [s.snapshot.last, s.copy.last]) {
      if (!mine(run)) continue;
      parts.push(`${run.kind === "copy" ? "Copy" : "Snapshot"}: ${run.sentence}`);
      if (run.status === "failed") failed = true;
    }
    if (parts.length) bkShowResult(parts.join(" "), failed ? "bk-attend" : "bk-good");
    else bkShowResult("");
  }

  async function loadBackups() {
    clearTimeout(bkPollTimer);
    bkPollTimer = null;
    const s = await api("/api/backup/status");
    renderBackups(s);
    if (s.running) {
      // Poll only while a run is in progress.
      bkPollTimer = setTimeout(bkPoll, BK_POLL_MS);
    } else if (bkWatching !== null) {
      bkFinished(s);
    }
  }

  // One poll while a run is in progress. A failed poll stops polling, gives the button back and
  // says so in one short line (the run itself carries on on the server).
  async function bkPoll() {
    try {
      await loadBackups();
    } catch (err) {
      clearTimeout(bkPollTimer);
      bkPollTimer = null;
      bkWatching = null;
      const btn = $("backupRun");
      btn.disabled = false;
      btn.textContent = "Back up now";
      bkShowResult("The backup status could not be read. Reload the page to see how the run went.", "bk-attend");
    }
  }

  $("backupRun").addEventListener("click", async () => {
    const btn = $("backupRun");
    btn.disabled = true;
    bkShowResult("");
    try {
      // The newest finished run before this press, from a fresh status: the runs after it are ours.
      const before = await api("/api/backup/status");
      const after = bkNewestFinishedId(before);
      const r = await api("/api/backup/run", { method: "POST" });
      bkWatching = after;
      bkShowResult(r && r.joined ? "A backup is already running. Waiting for it to finish…" : "Backing up…", "bk-good");
    } catch (err) {
      // 409 and 429 carry a fixed sentence in {error}.
      bkShowResult(err.message, "bk-attend");
      btn.disabled = false;
      return;
    }
    await bkPoll();
  });

  guarded(loadBackups)();

  // --- Boot ---

  guarded(async () => {
    meta = await api("/api/users/meta");
    // Who am I? Used only to disable self-destructive buttons and hide what only the owner may
    // use (cc.me.isOwner, M13); the server enforces the rules.
    const cc = window.cc && window.cc.ready ? await window.cc.ready : null;
    if (cc && cc.me && !cc.dev) {
      myId = cc.me.id;
      amOwner = !!cc.me.isOwner;
    }
    await load();
    selectFromHash();
  })();
})();
