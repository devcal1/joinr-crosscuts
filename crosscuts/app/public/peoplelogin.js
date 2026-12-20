// People > Login and access (0.2.61, docs/plans/simplify-plan.md piece 7): everything the Users page did to one
// login. employees.js makes one with PeopleLogin(kit) and calls it only for a viewer who holds users.admin;
// the rules are the server's (routes/users.js), this only draws them. Permission names come from
// GET /api/users/meta (keyNames, lib/permissions.js KEY_NAMES): none is written here.
(function () {
  "use strict";

  const ROLE_LABELS = {
    admin: "Admin",
    accounts: "Accounts",
    design_pm: "Projects",
    scheduling: "Scheduling",
    showroom: "Showroom",
    workshop: "Workshop",
    ordering: "Ordering",
    workshop_manager: "Workshop Manager",
    clock: "Workshop clock",
  };
  const roleLabel = (r) => ROLE_LABELS[r] || r;

  // The rule is the server's (lib/username.js); the check here saves a round trip.
  const USERNAME_MESSAGE =
    "Username must be a name (2-32 characters: letters, numbers, dot, dash, underscore) or an email address (up to 64 characters)";
  const USERNAME_PLAIN = /^[a-z0-9._-]{2,32}$/;
  const USERNAME_EMAIL = /^[a-z0-9._+-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/;
  const validUsername = (v) => v.length >= 2 && v.length <= 64 && (USERNAME_PLAIN.test(v) || USERNAME_EMAIL.test(v));
  const USERNAME_HINT = "What they type to sign in: a name or an email address. Not case-sensitive.";
  const FEW = 8; // permissions named in the summary before "and N more"

  function fmtWhen(iso) {
    if (!iso) return "Never";
    const d = new Date(iso);
    if (isNaN(d)) return String(iso);
    return d.toLocaleString("en-AU", { timeZone: "Australia/Sydney", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
  }

  // kit: {el, btn, api, openDialog, kv, box, setStatus, users(), meta(), me(), applyUser(u), reload()}
  window.PeopleLogin = function (kit) {
    const { el, btn, api, openDialog, kv, box } = kit;
    const path = (u, rest) => "/api/users/" + u.id + (rest || "");
    const ownerOnly = () => new Set(kit.meta().ownerOnlyKeys || []);
    const amOwner = () => !!kit.me().isOwner;

    let draft = null; // {id, roles}: role ticks not saved yet, kept while other things on the tab change
    let open = { id: null, lock: false, all: false }; // the folds this person's tab has open

    function keyName(key) {
      for (const g of Object.values(kit.meta().keyNames || {})) if (g[key]) return g[key];
      return key;
    }
    function presetKeys(roles) {
      const s = new Set();
      for (const r of roles) for (const k of kit.meta().presets[r] || []) s.add(k);
      return s;
    }
    const sameRoles = (a, b) => a.slice().sort().join() === b.slice().sort().join();
    const ownerMark = () => el("span", { class: "hs-badge hs-badge-teal", text: "Owner" });

    // Runs a change and shows a refusal in the page's status line; the tab is redrawn either way, so a
    // control never shows something the server did not take.
    async function run(u, fn, done) {
      try {
        const out = await fn();
        if (out && out.id === u.id) kit.applyUser(out);
        else await kit.reload();
        kit.setStatus(done || "");
      } catch (e) {
        kit.applyUser(u);
        kit.setStatus(e.message, true);
      }
    }

    // ---- fields shared by Add person and Give a login ----
    function loginFields(preset) {
      const p = preset || {};
      return [
        { key: "username", label: "Username", value: p.username || "", max: 64, plain: true, hint: USERNAME_HINT },
        { key: "displayName", label: "Shown as", value: p.displayName || "", max: 80, hint: p.displayHint || "" },
        { key: "password", label: "First password", plain: true, hint: "At least 8 characters. Tell them in person; they choose their own the first time they sign in." },
        { key: "roles", label: "Roles", type: "checks", options: kit.meta().roles.map((r) => [r, roleLabel(r)]), value: [], hint: "Roles decide what they can do. Tick more than one if needed." },
      ];
    }
    // The values ready to send, or throws. `fallback`: the name to show when that box is empty.
    function loginBody(v, fallback) {
      const username = String(v.username || "").trim().toLowerCase();
      const displayName = String(v.displayName || "").trim() || fallback || "";
      if (!validUsername(username)) throw new Error(USERNAME_MESSAGE);
      if (kit.users().some((x) => x.username.toLowerCase() === username)) throw new Error("That username is already taken");
      if (!displayName) throw new Error("Type the name to show for them.");
      if (String(v.password || "").length < 8) throw new Error("The first password must be at least 8 characters.");
      return { username, displayName, password: v.password, roles: v.roles || [] };
    }
    // Makes the login, then links it to the board worker. Returns {user, linkError}: the login is made even
    // when the link is refused.
    async function makeLogin(body, workerId) {
      let user = await api("POST", "/api/users", body);
      let linkError = null;
      if (workerId != null) {
        try { user = await api("PUT", path(user, "/worker"), { workerId }); } catch (e) { linkError = e.message; }
      }
      return { user, linkError };
    }

    function give(person, email) {
      const name = String(person.name || "");
      const shown = person.firstName ? (person.firstName + " " + (person.surname || "")).trim() : person.baseName || name;
      openDialog({
        title: "Give " + name + " a login",
        note: person.workerId != null
          ? "The login is linked to their board worker, so it shows here as one person."
          : "They aren't on the board, so this login can't be linked to their file. It will have its own line in the list, marked Login only.",
        fields: loginFields({ displayName: shown, username: validUsername(String(email || "").toLowerCase()) ? String(email).toLowerCase() : "" }),
        submit: "Make the login",
        conflict: false,
        onSubmit: async (v) => {
          const r = await makeLogin(loginBody(v, shown), person.workerId);
          await kit.reload(person.workerId != null && !r.linkError ? null : "u" + r.user.id);
          if (r.linkError) kit.setStatus("The login was made, but it isn't linked to their board worker: " + r.linkError + " Pick the board worker below.", true);
          else kit.setStatus("Login made for " + r.user.displayName + ".");
        },
      });
    }

    // ---- the Login card ----
    function workerPick(u) {
      const meta = kit.meta();
      const taken = new Map();
      for (const x of kit.users()) if (x.workerId != null && x.id !== u.id) taken.set(x.workerId, x.displayName);
      const sel = el("select", { class: "hs-input", id: "editWorker", "aria-label": "Board worker" }, el("option", { value: "", text: "None" }));
      for (const w of meta.workers || []) {
        if (w.archived && w.id !== u.workerId) continue;
        const other = taken.get(w.id);
        sel.append(el("option", { value: String(w.id), text: w.name + (w.archived ? " (archived)" : "") + (other ? " - linked to " + other : ""), disabled: !!other }));
      }
      sel.value = u.workerId == null ? "" : String(u.workerId);
      sel.addEventListener("change", () => {
        const v = sel.value;
        run(u, () => api("PUT", path(u, "/worker"), { workerId: v === "" ? null : Number(v) }), v === "" ? "Board worker cleared." : "Board worker saved.");
      });
      const w = (meta.workers || []).find((x) => x.id === u.workerId);
      return el("div", { class: "em-worker" }, sel, w ? kit.swatch(w.hue) : null);
    }

    function rename(u) {
      openDialog({
        title: "Change username",
        note: "The name " + u.displayName + " types to sign in. Their password, roles and everything else stay as they are, and they stay signed in.",
        fields: [{ key: "username", label: "New username", value: u.username, max: 64, plain: true, hint: "A name or an email address." }],
        conflict: false,
        onSubmit: async (v) => {
          const username = String(v.username).trim().toLowerCase();
          if (!validUsername(username)) throw new Error(USERNAME_MESSAGE);
          if (username === u.username.toLowerCase()) throw new Error("That is already their username");
          kit.applyUser(await api("PATCH", path(u, "/username"), { username }));
          kit.setStatus("Username changed.");
        },
      });
    }
    function editName(u) {
      openDialog({
        title: "Edit name",
        note: "The name shown around Crosscuts for this login. It doesn't change their employee file or the board.",
        fields: [{ key: "displayName", label: "Shown as", value: u.displayName, max: 80, required: true }],
        conflict: false,
        onSubmit: async (v) => {
          const displayName = v.displayName.trim();
          if (displayName !== u.displayName) kit.applyUser(await api("PATCH", path(u), { displayName }));
          kit.setStatus("Saved.");
        },
      });
    }
    function resetPassword(u) {
      openDialog({
        title: "Reset password",
        note: u.displayName + " is signed out everywhere and chooses a new password the next time they sign in.",
        fields: [{ key: "password", label: "New temporary password", plain: true, required: true, hint: "At least 8 characters. Tell them in person." }],
        submit: "Reset password",
        conflict: false,
        onSubmit: async (v) => {
          if (v.password.length < 8) throw new Error("Password must be at least 8 characters");
          await api("POST", path(u, "/password"), { password: v.password });
          await kit.reload();
          kit.setStatus("Password reset. They must change it the next time they sign in.");
        },
      });
    }
    // The owner hands ownership to another enabled admin, typing their username and the owner's own password.
    // The page then loads again, since the menu and what it may show both change.
    function transfer(u) {
      const pass = { key: "password", label: "Your password", type: "password", required: true, autocomplete: "current-password" };
      openDialog({
        title: "Transfer ownership",
        note: u.displayName + " becomes the owner and can do everything. You stay an admin, without the owner-only things unless they allow them again.",
        fields: [{ key: "confirm", label: "Type " + u.username + " to confirm", max: 64, plain: true, required: true }, pass],
        submit: "Transfer",
        submitClass: "hs-btn-check",
        conflict: false,
        onSubmit: async (v) => {
          try {
            await api("POST", path(u, "/owner"), { confirmUsername: v.confirm, password: v.password });
          } finally { pass.input.value = ""; }
          location.reload();
          await new Promise(() => {});
        },
      });
    }

    function loginCard(u, locked) {
      const self = u.id === kit.me().id;
      const status = el("span", { class: "em-tags" },
        el("span", { class: "hs-badge " + (u.disabled ? "hs-badge-stop" : "hs-badge-go"), text: u.disabled ? "Disabled" : "Active" }),
        u.mustChangePassword ? el("span", { class: "hs-badge hs-badge-check", text: "Must change password" }) : null,
        u.isOwner ? ownerMark() : null);
      const rows = [
        ["Signs in as", document.createTextNode(u.username + (self ? " (you)" : ""))],
        ["Shown as", document.createTextNode(u.displayName)],
        ["Status", status],
        ["Last signed in", document.createTextNode(fmtWhen(u.lastLoginAt))],
        ["Signed in now on", document.createTextNode(u.activeSessions + (u.activeSessions === 1 ? " device" : " devices"))],
      ];
      if (!locked) rows.push(["Board worker", workerPick(u)]);
      const body = [kv(rows)];
      if (locked) {
        body.push(el("p", { class: "em-lock", id: "usOwnerLock", text: "Only the owner can change the owner's login." }));
        return box("Login", body);
      }
      body.push(el("p", { class: "em-fhint", text: "Linking a board worker joins this login to that person's file and gives their name its colour. One login for each worker. Saves straight away." }));

      // Only the owner resets the password of someone who was allowed an owner-only thing.
      const keys = ownerOnly();
      const held = amOwner() ? null : u.overrides.find((o) => o.effect === "grant" && keys.has(o.key));
      const acts = el("div", { class: "em-tools" });
      if (!held) acts.append(btn("Reset password", "hs-btn-sm", () => resetPassword(u)));
      const ren = btn("Change username", "hs-btn-sm", () => rename(u));
      ren.id = "usRename";
      acts.append(ren, btn("Edit name", "hs-btn-sm", () => editName(u)));
      body.push(acts);
      if (held) body.push(el("p", { class: "em-lock", id: "usResetLock", text: "Only the owner can reset this password (they were allowed: " + keyName(held.key) + ")." }));

      const out = btn("Sign out everywhere (" + u.activeSessions + ")", "hs-btn-sm hs-btn-stop", () => {
        if (!confirm("Sign " + u.displayName + " out of every device?")) return;
        run(u, () => api("POST", path(u, "/sessions/revoke")), "Signed out everywhere.");
      });
      out.id = "signOutAll";
      const tog = btn(u.disabled ? "Enable account" : "Disable account", "hs-btn-sm" + (u.disabled ? "" : " hs-btn-stop"), () => {
        if (!u.disabled && !confirm("Disable " + u.displayName + "? They'll be signed out everywhere and can't sign in.")) return;
        run(u, () => api("PATCH", path(u), { disabled: !u.disabled }), u.disabled ? "Account enabled." : "Account disabled.");
      });
      tog.id = "toggleDisabled";
      if (self && !u.disabled) { tog.disabled = true; tog.title = "You can't disable your own account"; }
      const lock = el("div", { class: "em-tools" }, out, tog);
      const canTransfer = amOwner() && !u.isOwner && !u.disabled && u.roles.includes("admin");
      if (canTransfer) {
        const t = btn("Transfer ownership", "hs-btn-sm hs-btn-check", () => transfer(u));
        t.id = "usTransfer";
        lock.append(t);
      }
      const fold = el("details", { class: "em-fold", open: open.lock || u.disabled },
        el("summary", {}, el("b", { text: "Lock out" }), el("span", { text: "Sign out everywhere, " + (u.disabled ? "enable" : "disable") + " the account" + (canTransfer ? ", hand over ownership" : "") })),
        lock);
      fold.addEventListener("toggle", () => { open.lock = fold.open; });
      body.push(fold);
      return box("Login", body);
    }

    // ---- What they can do ----
    function setException(u, key, value) {
      const cur = (u.overrides.find((o) => o.key === key) || {}).effect || "default";
      if (value === cur) return;
      const p = path(u, "/overrides/" + encodeURIComponent(key));
      run(u, () => (value === "default" ? api("DELETE", p) : api("PUT", p, { effect: value })), "Saved.");
    }
    function addException(u) {
      const has = new Set(u.perms);
      const keys = ownerOnly();
      const groups = Object.entries(kit.meta().keyNames || {}).map(([dept, names]) => [dept, Object.entries(names).map(([k, name]) =>
        [k, name + (has.has(k) ? " (they can now)" : "") + (keys.has(k) && !amOwner() ? " (only the owner can change this)" : ""), keys.has(k) && !amOwner()])]);
      openDialog({
        title: "Add an exception",
        note: "For " + u.displayName + " only. Their roles don't change.",
        fields: [
          { key: "effect", label: "What to do", type: "select", options: [["grant", "Allow this"], ["revoke", "Block this"]], value: "grant" },
          { key: "key", label: "Which thing", type: "select", options: [["", "Choose one"]], groups, value: "", required: true },
        ],
        conflict: false,
        onSubmit: async (v) => {
          kit.applyUser(await api("PUT", path(u, "/overrides/" + encodeURIComponent(v.key)), { effect: v.effect }));
          kit.setStatus("Saved.");
        },
      });
    }

    function exceptionLine(u, o) {
      const locked = ownerOnly().has(o.key) && !amOwner();
      const name = keyName(o.key);
      return el("li", {},
        el("span", { class: "em-exwhat" }, el("b", { text: o.effect === "grant" ? "Allowed: " : "Blocked: " }), document.createTextNode(name)),
        locked ? el("span", { class: "em-blank", text: "Only the owner can change this" })
          : btn(u.isOwner ? "Clear" : "Remove", "hs-btn-sm hs-btn-quiet", () => setException(u, o.key, "default"), "Remove the exception for " + name));
    }

    function allList(u) {
      const preset = presetKeys(u.roles);
      const now = new Set(u.perms);
      const by = new Map(u.overrides.map((o) => [o.key, o.effect]));
      const keys = ownerOnly();
      const list = el("div", { class: "em-perm", id: "overrideList" });
      for (const [dept, names] of Object.entries(kit.meta().keyNames || {})) {
        list.append(el("h4", { text: dept }));
        for (const [key, name] of Object.entries(names)) {
          const locked = keys.has(key) && !amOwner();
          const cur = by.get(key) || "default";
          const seg = el("div", { class: "em-seg", role: "group", "aria-label": name });
          for (const [v, label] of [["default", preset.has(key) ? "Role: yes" : "Role: no"], ["grant", "Allow"], ["revoke", "Block"]]) {
            const b = el("button", { type: "button", "data-v": v, "aria-pressed": String(cur === v), text: label, on: { click: () => setException(u, key, v) } });
            b.disabled = locked;
            seg.append(b);
          }
          list.append(el("div", { class: "em-permrow", "data-key": key, title: key },
            el("span", { class: now.has(key) ? "is-yes" : "is-no" }, document.createTextNode(name),
              keys.has(key) ? el("small", { text: locked ? "Only the owner can change this" : "Owner only" }) : null),
            seg));
        }
      }
      return list;
    }

    function accessCard(u, locked, who) {
      const meta = kit.meta();
      const total = meta.keys.length;
      const nodes = [];
      if (!locked) {
        if (!draft || draft.id !== u.id) draft = { id: u.id, roles: u.roles.slice() };
        nodes.push(el("p", { class: "em-note", text: "Roles set the starting point. Tick more than one if needed." }));
        const save = btn("Save roles", "hs-btn-sm hs-btn-primary", async () => {
          const roles = draft.roles.slice();
          await run(u, async () => {
            const out = await api("PATCH", path(u), { roles });
            draft = null;
            return out;
          }, "Roles saved.");
        });
        save.id = "saveProfile";
        save.hidden = sameRoles(draft.roles, u.roles);
        const checks = el("div", { class: "em-roles", id: "editRoles" }, ...meta.roles.map((r) => {
          const cb = el("input", { type: "checkbox", value: r });
          cb.checked = draft.roles.includes(r);
          cb.addEventListener("change", () => {
            draft.roles = [...checks.querySelectorAll("input:checked")].map((x) => x.value);
            save.hidden = sameRoles(draft.roles, u.roles);
          });
          return el("label", {}, cb, document.createTextNode(roleLabel(r)));
        }));
        nodes.push(checks, save);
      } else nodes.push(kv([["Roles", document.createTextNode(u.roles.map(roleLabel).join(", ") || "None")]]));

      const names = [];
      const now = new Set(u.perms);
      for (const g of Object.values(meta.keyNames || {})) for (const [k, n] of Object.entries(g)) if (now.has(k)) names.push(n);
      const some = names.length > FEW ? names.slice(0, FEW).join(". ") + ". And " + (names.length - FEW) + " more." : names.length ? names.join(". ") + "." : "Nothing yet. Tick a role and save it.";
      const from = u.isOwner ? "Owner" : u.roles.length === 1 ? "From the " + roleLabel(u.roles[0]) + " role" : u.roles.length ? "From " + u.roles.length + " roles" : "No role";
      nodes.push(el("div", { class: "em-can" },
        el("div", {},
          el("b", { id: "effectiveCount", text: u.isOwner ? "The owner can do everything" : "Can do " + names.length + " of " + total + " things" }),
          u.isOwner ? null : el("span", { class: "em-blank", text: some })),
        el("span", { class: "hs-badge hs-badge-na", text: from })));

      const ex = u.overrides;
      if (!locked && (!u.isOwner || ex.length)) {
        const add = u.isOwner ? null : btn("Add an exception", "hs-btn-sm", () => addException(u));
        nodes.push(el("div", { class: "em-can" },
          el("div", {}, el("span", { text: u.isOwner ? "Left over from before, and doing nothing:" : ex.length ? (ex.length === 1 ? "1 exception for this person" : ex.length + " exceptions for this person") : "No exceptions for this person" })),
          add));
        if (ex.length) nodes.push(el("ul", { class: "em-ex" }, ...ex.map((o) => exceptionLine(u, o))));
      }
      if (!locked && !u.isOwner) {
        const fold = el("details", { class: "em-fold", id: "usAll", open: open.all },
          el("summary", {}, el("b", { text: "Show all " + total }), el("span", { text: "Grouped by department, in plain words" })),
          allList(u));
        fold.addEventListener("toggle", () => { open.all = fold.open; });
        nodes.push(fold);
      }
      return box("What " + who + " can do", nodes);
    }

    // The tab. u: the login, or null; person: the employee file's person, or null (a login with no file).
    function render(body, u, person, email) {
      if (!u) {
        const name = String(person.name || "This person");
        body.replaceChildren(
          el("div", { class: "em-line" }, el("b", { text: "Login" }), el("span", { text: name + " has no login" }),
            person.archived ? null : btn("Give " + (person.firstName || person.baseName || name) + " a login", "hs-btn-sm hs-btn-primary", () => give(person, email))),
          person.workerId != null
            ? el("p", { class: "em-blank", text: "If they already sign in with a login marked Login only, open that one and pick them under Board worker instead." })
            : el("p", { class: "em-blank", text: "They aren't on the board, so a login can't be linked to this file. If they have one, it is in the list marked Login only." }));
        return;
      }
      if (open.id !== u.id) open = { id: u.id, lock: false, all: false };
      const locked = u.isOwner && !amOwner();
      const who = (person && person.firstName) || u.displayName;
      const nodes = [el("div", { class: "em-grid is-top" }, loginCard(u, locked), accessCard(u, locked, who))];
      if (!person) {
        nodes.unshift(el("p", { class: "em-note", text: !kit.canFiles() ? "Their employee file, if they have one, is for people who can see Accounts."
          : u.workerId == null ? "This login isn't linked to an employee file. Someone who is on the board is joined up by picking their board worker here; office staff keep a line of their own."
            : "The board worker this login is linked to has no employee file." }));
      }
      body.replaceChildren(...nodes);
    }

    return { render, loginFields, loginBody, makeLogin, ownerMark, roleLabel };
  };
})();
