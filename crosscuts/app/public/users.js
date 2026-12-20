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

  // 0.2.60: the settings cards moved to Settings. An old address that names one (/users.html#backups, in
  // alerts already sent) goes to the same place there, also when this page is already open.
  function forwardOldAddress() {
    const id = location.hash.slice(1);
    if (!id || /^user=/.test(id) || document.getElementById(id)) return false;
    location.replace("/settings.html" + location.hash);
    return true;
  }
  if (forwardOldAddress()) return;
  window.addEventListener("hashchange", forwardOldAddress);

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
