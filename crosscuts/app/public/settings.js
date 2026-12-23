// Settings (0.2.60, docs/plans/simplify-plan.md, B): the app's setup, one section at a time. The
// cards came from the Users page with their ids; each Save sends only its own card's fields.
(function () {
  // api(), toast(), guarded() come from /shared.js, loaded before this file.
  const $ = (id) => document.getElementById(id);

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

  // --- Sections: the address names one (#backups), or anything inside one (#helpersCard) ---

  const panes = [...document.querySelectorAll("[data-pane]")];
  const tabs = [...document.querySelectorAll("#seSide a")];

  const can = (key) => !!(window.cc && window.cc.can && window.cc.can(key));

  // Opens the folds around an element, and the element itself when it is a fold.
  function unfold(el) {
    for (let d = el; d; d = d.parentElement) if (d.tagName === "DETAILS") d.open = true;
  }

  // scroll: bring what the address names into view (not wanted when the page first opens on a section).
  function showSection(scroll) {
    const name = location.hash.slice(1);
    let pane = panes.find((p) => p.dataset.pane === name);
    let target = null;
    if (!pane && name) {
      target = document.getElementById(name);
      pane = target && !target.hidden ? target.closest("[data-pane]") : null;
      if (!pane) target = null;
    }
    // Catalogue filter is the owner's: for anyone else its address opens the first section.
    if (pane && pane.dataset.needs && !can(pane.dataset.needs)) pane = null;
    if (!pane) target = null;
    pane = pane || panes[0];
    for (const p of panes) p.hidden = p !== pane;
    for (const t of tabs) {
      if (t.dataset.s === pane.dataset.pane) t.setAttribute("aria-current", "true");
      else t.removeAttribute("aria-current");
    }
    if (target) unfold(target);
    const top = pane.getBoundingClientRect().top;
    if (target) target.scrollIntoView({ block: "start" });
    // On a phone the sections sit under the list, so a picked one may be out of sight.
    else if (scroll && (top < 0 || top > window.innerHeight * 0.6)) pane.scrollIntoView({ block: "start" });
  }
  window.addEventListener("hashchange", () => showSection(true));
  // A link to the section already in the address changes nothing, so show it by hand.
  document.addEventListener("click", (e) => {
    const a = e.target.closest && e.target.closest('a[href^="#"]');
    if (a && a.getAttribute("href") === location.hash) {
      e.preventDefault();
      showSection(true);
    }
  });

  // --- Needs attention: what is failed or not set, from what the sections loaded ---

  // source -> [{section, hash, text, tag}]; each section fills its own as it loads or saves.
  const attention = new Map();
  const SOURCES = ["backups", "business", "joinr", "mail", "helpers"];

  function setAttention(source, items) {
    attention.set(source, items);
    const all = SOURCES.flatMap((s) => attention.get(s) || []);
    $("seAttn").hidden = !all.length;
    $("seAttnTitle").textContent = `Needs attention (${all.length})`;
    $("seAttnList").replaceChildren(
      ...all.map((it) => h("li", {}, it.text + " ", h("a", { href: "#" + it.hash, text: it.link })))
    );
    for (const t of tabs) {
      const mine = all.filter((it) => it.section === t.dataset.s);
      const tag = t.querySelector(".se-tag");
      tag.hidden = !mine.length;
      const same = mine.every((it) => it.tag === mine[0].tag);
      tag.textContent = !mine.length ? "" : mine.length === 1 ? mine[0].tag : `${mine.length} ${same ? mine[0].tag : "to check"}`;
    }
  }

  // The key fact in a fold's summary; attend = orange (failed or not set).
  function setFact(id, text, attend) {
    const el = $(id + "Fact");
    el.textContent = text;
    el.classList.toggle("se-attend", !!attend);
  }

  // A section's first load. If it fails, its error says so and its Save stays off, so an empty form
  // can't be saved over what is stored.
  async function firstLoad(load, showError, factId) {
    try {
      await load();
    } catch (err) {
      showError(`This could not be loaded (${err.message}). Reload the page.`);
      if (factId) {
        setFact(factId, "Could not be loaded", true);
        $(factId).open = true;
      }
    }
  }

  const filled = (v) => !!(v && String(v).trim());
  // "ABN", "ABN and address", "trading name, ABN and address".
  const listWords = (w) => (w.length < 2 ? w.join("") : `${w.slice(0, -1).join(", ")} and ${w[w.length - 1]}`);
  const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);

  // --- Business and invoices, and Jobs and the board (both GET/PUT /api/settings) ---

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
  // The optional lines in "Contact and payment on invoices".
  const CONTACT = ["contactName", "contactEmail", "contactPhone", "payId", "website", "termsRef", "lateWording"];
  // What a refusal starts with -> the field it is about, so a shut fold opens on its own error.
  const ERROR_FIELDS = {
    "ABN": "setAbn", "Address": "setAddress", "Trading name": "setTradingName", "Legal name": "setLegalName",
    "Phone": "setPhone", "Email": "setEmail", "Account name": "setBankAccountName", "BSB": "setBsb",
    "Account number": "setAccountNumber", "Accounts contact name": "setContactName", "Accounts email": "setContactEmail",
    "Accounts phone": "setContactPhone", "PayID": "setPayId", "Website": "setWebsite", "Terms reference": "setTermsRef",
    "Late payment wording": "setLateWording", "Terms is": "setTermsText", "Prefix": "setPrefix", "Invoice numbering": "setPrefix",
    "Next number": "setNextNumber", "Number padding": "setPad", "Payment days": "setDefaultDays", "Default days": "setDefaultDays",
  };
  const NUMBERING = ["setPrefix", "setNextNumber", "setPad"];
  let numberLocked = false;

  function showSettingsError(msg) {
    $("settingsError").textContent = msg || "";
    $("settingsError").hidden = !msg;
    const start = msg && Object.keys(ERROR_FIELDS).find((k) => msg.startsWith(k));
    if (start) unfold($(ERROR_FIELDS[start]));
  }

  function fillBusiness(s) {
    for (const [field, id] of Object.entries(TEXT_FIELDS)) $(id).value = s.business[field] || "";
    $("setTermsText").value = s.invoice.termsText || "";
    $("setPrefix").value = s.invoice.prefix;
    $("setNextNumber").value = s.invoice.nextNumber;
    $("setPad").value = s.invoice.pad;
    $("setDefaultDays").value = s.invoice.defaultDays;
    numberLocked = !!s.invoice.numberLocked;
    for (const id of NUMBERING) $(id).disabled = numberLocked;
    $("setLockNote").hidden = !numberLocked;
    businessFacts(s.business, s.invoice);
  }

  // The folds' summaries and Needs attention, from what is stored (the same checks as invoice.js).
  function businessFacts(b, inv) {
    const missing = [];
    if (!filled(b.tradingName) && !filled(b.legalName)) missing.push("trading name");
    if (!filled(b.abn)) missing.push("ABN");
    if (!filled(b.address)) missing.push("address");
    const bank = [];
    if (!filled(b.bankAccountName)) bank.push("account name");
    if (!filled(b.bsb)) bank.push("BSB");
    if (!filled(b.accountNumber)) bank.push("account number");
    const optional = CONTACT.filter((f) => filled(b[f])).length;
    setFact("foldBusiness", missing.length ? `${capital(listWords(missing))} not set` : `${b.tradingName || b.legalName}, ABN ${b.abn}`, missing.length);
    setFact("foldBank", !bank.length ? `${b.bankAccountName}, BSB ${b.bsb}` : bank.length === 3 ? "Not set" : `${capital(listWords(bank))} not set`, bank.length);
    setFact("foldContact", `Optional, ${optional ? `${optional} of ${CONTACT.length}` : "none"} filled in`);
    const next = `${inv.prefix}${String(inv.nextNumber).padStart(inv.pad, "0")}`;
    setFact("foldNumbers", `${next} next, ${inv.defaultDays} ${inv.defaultDays === 1 ? "day" : "days"} to pay`);
    if (missing.length) $("foldBusiness").open = true;
    const items = [];
    const item = (hash, text) => items.push({ section: "business", hash, link: "Business", tag: "not set", text });
    if (missing.length) item("foldBusiness", `Invoices can't be issued: ${listWords(missing)} not set.`);
    if (bank.length) item("foldBank", `Invoices don't tell the client where to pay: ${bank.length === 3 ? "bank details" : listWords(bank)} not set.`);
    setAttention("business", items);
  }

  function showJobsError(msg) {
    $("jobsError").textContent = msg || "";
    $("jobsError").hidden = !msg;
  }
  function fillJobs(s) {
    $("setLeadWeeks").value = s.board ? s.board.leadWeeks : 2;
  }

  // Whole-number fields: "" or a non-integer is a mistake the person should see, not a silent skip.
  function intField(id, label) {
    const raw = $(id).value.trim();
    if (!/^\d+$/.test(raw)) throw new Error(`${label} must be a whole number`);
    return Number(raw);
  }

  async function loadSettings() {
    const s = await api("/api/settings");
    fillBusiness(s);
    fillJobs(s);
    $("settingsSave").disabled = $("jobsSave").disabled = false;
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
      fillBusiness(await api("/api/settings", { method: "PUT", body: JSON.stringify({ business, invoice }) }));
      toast("Saved");
    } catch (err) {
      showSettingsError(err.message);
    } finally {
      btn.disabled = false;
    }
  });

  // Board lead: its own form, so saving it never touches the business details.
  $("jobsForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    showJobsError("");
    const btn = $("jobsSave");
    btn.disabled = true;
    try {
      const board = { leadWeeks: intField("setLeadWeeks", "Board lead (weeks)") };
      fillJobs(await api("/api/settings", { method: "PUT", body: JSON.stringify({ board }) }));
      toast("Saved");
    } catch (err) {
      showJobsError(err.message);
    } finally {
      btn.disabled = false;
    }
  });

  firstLoad(loadSettings, (msg) => {
    showSettingsError(msg);
    showJobsError(msg);
  });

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
    joinrFacts(configured, s.sync || {});
  }

  function joinrFacts(configured, sync) {
    const failed = configured && !!sync.lastError;
    setFact(
      "joinrCard",
      !configured ? "Not connected: no API key is set" : failed ? "The last check had an error" : sync.lastOkAt ? `Connected, last checked ${fmtDate(sync.lastOkAt)}` : "Key set, not checked yet",
      !configured || failed
    );
    if (failed) $("joinrCard").open = true;
    const item = { section: "connections", hash: "joinrCard", link: "Joinr" };
    setAttention(
      "joinr",
      !configured
        ? [{ ...item, tag: "not set", text: "Joinr is not connected: no API key is set." }]
        : failed
          ? [{ ...item, tag: "error", text: `Joinr: the last check had an error. ${sync.lastError.replace(/[.]?$/, ".")}` }]
          : []
    );
  }

  async function loadJoinr() {
    fillJoinr(await api("/api/joinr/settings"));
    $("joinrSave").disabled = false;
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

  firstLoad(loadJoinr, showJoinrError, "joinrCard");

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
    setFact("mailCard", configured ? `Key set, from ${s.from || "no address"}` : "Not set: invoices can't be emailed", !configured);
    setAttention(
      "mail",
      configured ? [] : [{ section: "connections", hash: "mailCard", link: "Invoice email", tag: "not set", text: "Invoices can't be emailed: no Resend key is set." }]
    );
  }
  async function loadMail() {
    fillMail(await api("/api/invoice-email/settings"));
    $("mailSave").disabled = false;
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
  firstLoad(loadMail, showMailError, "mailCard");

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
    const spent = `US$${Number(s.monthToDateUsd).toFixed(2)} of US$${s.monthlyCapUsd} this month`;
    const warn = configured && !!s.enabled && !!s.warnAt80;
    setFact("helpersCard", !configured ? "Off: no key is set" : s.enabled ? `On, ${spent}` : `Off, ${spent}`, warn);
    setAttention(
      "helpers",
      warn ? [{ section: "connections", hash: "helpersCard", link: "Department helpers", tag: "near cap", text: `Department helpers have used over 80% of the monthly cap: ${spent}.` }] : []
    );
  }
  async function loadAgents() {
    if (!can("agent.manage")) return;
    $("helpersCard").hidden = false;
    if (location.hash === "#helpersCard") showSection(true); // the address named it before it could show
    fillAgents(await api("/api/agents/settings"));
    $("agSave").disabled = false;
  }
  $("agSave").addEventListener("click", async () => {
    showAgError("");
    const btn = $("agSave");
    btn.disabled = true;
    try {
      // All read first: saving the key redraws the card from what is stored.
      const key = $("agKey").value.trim();
      const enabled = $("agOn").checked;
      const ordering = { enabled: $("agOrdering").checked };
      const cap = Number($("agCap").value);
      if (key) fillAgents(await api("/api/agents/key", { method: "PUT", body: JSON.stringify({ key }) }));
      fillAgents(
        await api("/api/agents/settings", {
          method: "PUT",
          body: JSON.stringify({ enabled, ordering, monthlyCapUsd: cap }),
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
  if (window.cc && window.cc.ready) window.cc.ready.then(() => firstLoad(loadAgents, showAgError, "helpersCard"));

  // --- Photo tagging machine (0.2.57; here since 0.2.61): its address and model ---
  function showTagError(msg) {
    $("tagError").textContent = msg || "";
    $("tagError").hidden = !msg;
  }
  function tagResult(msg, ok) {
    $("tagResult").textContent = msg || "";
    $("tagResult").className = "joinr-result" + (msg ? (ok ? " ok" : " bad") : "");
    $("tagResult").hidden = !msg;
  }
  function fillTagging(s) {
    $("tagUrl").value = s.url || "";
    $("tagModel").value = s.model || "";
    setFact("tagCard", s.url ? `On, ${s.model}` : "Off: no address is set");
  }
  $("tagSave").addEventListener("click", async () => {
    showTagError("");
    tagResult("Testing...", true);
    const btn = $("tagSave");
    btn.disabled = true;
    try {
      const s = await api("/api/photo-approval/settings", {
        method: "PUT",
        body: JSON.stringify({ url: $("tagUrl").value.trim() || null, model: $("tagModel").value.trim() }),
      });
      fillTagging(s);
      tagResult("Saved. " + s.message, s.ok);
    } catch (err) {
      tagResult("");
      showTagError(err.message);
    } finally {
      btn.disabled = false;
    }
  });
  firstLoad(async () => {
    fillTagging(await api("/api/photo-approval/settings"));
    $("tagSave").disabled = false;
  }, showTagError, "tagCard");

  // --- Away from the workshop (lib/remote.js): GET and PUT /api/remote/settings {hostname, teamDomain, aud} ---
  function showAwayError(msg) {
    $("awayError").textContent = msg || "";
    $("awayError").hidden = !msg;
  }
  function awayResult(msg, ok) {
    $("awayResult").textContent = msg || "";
    $("awayResult").className = "joinr-result" + (msg ? (ok ? " ok" : " bad") : "");
    $("awayResult").hidden = !msg;
  }
  function fillAway(s) {
    $("awayHost").value = s.hostname || "";
    $("awayTeam").value = s.teamDomain || "";
    $("awayAud").value = s.aud || "";
    setFact("awayCard", !s.on ? "Off" : s.keysOk ? `On, ${s.hostname}` : "On, but Cloudflare isn't answering");
  }
  $("awaySave").addEventListener("click", async () => {
    showAwayError("");
    awayResult("");
    $("awaySave").disabled = true;
    try {
      const s = await api("/api/remote/settings", {
        method: "PUT",
        body: JSON.stringify({ hostname: $("awayHost").value, teamDomain: $("awayTeam").value, aud: $("awayAud").value }),
      });
      fillAway(s);
      if (!s.on) awayResult("Saved. Nothing gets in from outside.", true);
      else if (s.keysOk) awayResult("Saved. Cloudflare answered.", true);
      else awayResult("Saved, but Cloudflare did not answer. Check the team domain.", false);
    } catch (err) {
      showAwayError(err.message);
    } finally {
      $("awaySave").disabled = false;
    }
  });
  firstLoad(async () => {
    fillAway(await api("/api/remote/settings"));
    const owner = !!(await window.cc.ready).me.isOwner;
    for (const id of ["awayHost", "awayTeam", "awayAud", "awaySave"]) $(id).disabled = !owner;
  }, showAwayError, "awayCard");

  // --- Automatic messages (0.2.61, lib/automessages.js): GET /api/settings/messages, PUT .../messages/:id {on} ---
  const REMINDER_MODE = { off: "Off", approval: "Ready for approval", auto: "Automatic" };
  let msgCanSwitch = false;

  function showMsgError(msg) {
    $("msgError").textContent = msg || "";
    $("msgError").hidden = !msg;
  }

  async function switchMessage(m, on, btn) {
    if (btn.getAttribute("aria-pressed") === "true") return;
    showMsgError("");
    const both = btn.parentElement.querySelectorAll("button");
    both.forEach((b) => { b.disabled = true; });
    try {
      fillMessages(await api("/api/settings/messages/" + m.id, { method: "PUT", body: JSON.stringify({ on }) }));
      toast(`${m.name}: ${on ? "on" : "off"}`);
    } catch (err) {
      showMsgError(`${m.name}: ${err.message}`);
      $("msgError").scrollIntoView({ block: "nearest" });
    } finally {
      both.forEach((b) => { b.disabled = false; });
    }
  }

  function messageRow(m) {
    const state = msgCanSwitch
      ? h("div", { class: "msg-sw", role: "group", "aria-label": m.name },
          h("button", { type: "button", "data-on": "1", text: "On", onclick: (e) => switchMessage(m, true, e.currentTarget) }),
          h("button", { type: "button", "data-on": "0", text: "Off", onclick: (e) => switchMessage(m, false, e.currentTarget) }))
      : h("span", { class: "hs-badge msg-state" });
    const extra = document.querySelector(`#msgExtras [data-extra="${m.id}"]`);
    return h("tr", { "data-msg": m.id },
      h("td", { "data-l": "Message" }, h("b", { text: m.name }), m.note ? h("small", { text: m.note }) : null, extra),
      h("td", { "data-l": "Goes to", text: m.who }),
      h("td", { "data-l": "When", text: m.when }),
      h("td", { "data-l": "State" }, state, h("small", { class: "msg-held", hidden: true })));
  }

  // The rows are drawn once and then only their states change, so a time being typed stays.
  function fillMessages(d) {
    msgCanSwitch = d.canSwitch;
    const rows = $("msgRows");
    if (!rows.children.length) {
      for (const el of document.querySelectorAll("#msgExtras [data-can]")) if (!can(el.dataset.can)) el.remove();
      rows.append(...d.messages.map(messageRow));
      $("setShiftTime").value = d.messages.find((m) => m.id === "shift_reminder").time;
    }
    for (const m of d.messages) {
      const tr = rows.querySelector(`[data-msg="${m.id}"]`);
      for (const b of tr.querySelectorAll(".msg-sw button")) b.setAttribute("aria-pressed", String((b.dataset.on === "1") === m.on));
      const badge = tr.querySelector(".msg-state");
      if (badge) {
        badge.textContent = m.on ? "On" : "Off";
        badge.className = "hs-badge msg-state " + (m.on ? "hs-badge-teal" : "hs-badge-na");
      }
      const held = tr.querySelector(".msg-held");
      held.textContent = m.on ? m.held : "";
      held.hidden = !held.textContent;
    }
    const mode = d.clientReminders.mode;
    $("msgClientReminders").textContent = REMINDER_MODE[mode];
    $("msgClientReminders").className = "hs-badge " + (mode === "off" ? "hs-badge-na" : "hs-badge-check");
    $("msgRecurring").textContent = `${d.recurringActive} active. Open the list`;
  }

  $("shiftSave").addEventListener("click", async () => {
    showMsgError("");
    const reminderTime = $("setShiftTime").value;
    if (!reminderTime) return showMsgError("Give the end-of-shift reminder a time, or switch it Off.");
    $("shiftSave").disabled = true;
    try {
      await api("/api/settings", { method: "PUT", body: JSON.stringify({ shift: { reminderTime } }) });
      fillMessages(await api("/api/settings/messages"));
      toast("Saved");
    } catch (err) {
      showMsgError(err.message);
    } finally {
      $("shiftSave").disabled = false;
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

  // 0.2.41: Send the Monday Ordering digest now (agent.manage).
  $("agDigestSend").addEventListener(
    "click",
    guarded(async () => {
      if (!confirm("Send the Ordering digest now? The order managers get an alert and it is posted in the Ordering channel.")) return;
      showMsgError("");
      const btn = $("agDigestSend");
      btn.disabled = true;
      try {
        const out = await api("/api/agents/digests/send-now", { method: "POST", body: "{}" });
        if (out.sent) location.href = "/digest.html?id=" + out.digest.id;
        else toast(out.message || "Nothing to send");
      } catch (err) {
        showMsgError(err.message);
      } finally {
        btn.disabled = false;
      }
    })
  );

  // Once the login is known: the owner's signposts, the messages, and Catalogue filter if the address names it.
  if (window.cc && window.cc.ready) {
    window.cc.ready.then(() => {
      for (const el of document.querySelectorAll(".se-else [data-can]")) el.hidden = !can(el.dataset.can);
      for (const t of tabs) {
        const pane = panes.find((p) => p.dataset.pane === t.dataset.s);
        if (pane.dataset.needs) t.hidden = !can(pane.dataset.needs);
      }
      if (location.hash === "#catalogue") showSection(false);
      firstLoad(async () => {
        fillMessages(await api("/api/settings/messages"));
        $("shiftSave").disabled = false;
        // The address may name something that was just moved into its row (#setShiftTime).
        if (location.hash && document.querySelector("#msgRows [id='" + location.hash.slice(1).replace(/[^\w-]/g, "") + "']")) showSection(true);
      }, showMsgError);
    });
  }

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
  firstLoad(async () => {
    fillPct(await api("/api/settings/progress"));
    $("pctSave").disabled = false;
  }, showPctError);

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
  firstLoad(async () => {
    fillMs(await api("/api/material-section-suppliers"));
    $("msSave").disabled = false;
  }, showMsError);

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
    setFact("bkArchives", `${bkPlural(t.archives, "archive", "archives")}, ${bkBytes(t.archiveBytes)}${t.unverified ? `, ${t.unverified} unverified` : ""}`, t.unverified);
  }

  function bkShowResult(msg, cls) {
    const el = $("bkResult");
    el.textContent = msg || "";
    el.className = "bk-result" + (msg && cls ? ` ${cls}` : "");
    el.hidden = !msg;
  }

  // One line for each kind that can't run, failed or is overdue; the section has the detail.
  function bkAttention(s) {
    const items = [];
    const item = (tag, text) => items.push({ section: "backups", hash: "backups", link: "Backups", tag, text });
    if (!s.enabled) item("off", "Backups are switched off on this server.");
    else {
      for (const [kind, name, [state, cls]] of [["snapshot", "Snapshots", bkSnapshotState(s)], ["copy", "Copy to the NAS", bkCopyState(s)]]) {
        const k = s[kind];
        const what = kind === "copy" ? "copy to the NAS" : "snapshot";
        if (cls === "bk-attend") item(k.state === "off" ? "off" : "to fix", `${name}: ${state.charAt(0).toLowerCase()}${state.slice(1).replace(/\.$/, "")}.`);
        else if (k.last && k.last.status === "failed") item("failed", `The last ${what} failed: ${k.last.sentence}`);
        else if (k.overdue) item("overdue", `The ${what} is overdue.`);
      }
    }
    setAttention("backups", items);
  }

  function renderBackups(s) {
    const banner = $("bkBanner");
    banner.hidden = s.enabled;
    banner.textContent = s.enabled ? "" : "Backups are switched off on this server.";
    bkFacts($("bkSnapshot"), bkKindRows(s, "snapshot", bkSnapshotState(s), "snapshot"));
    bkFacts($("bkCopy"), bkKindRows(s, "copy", bkCopyState(s), "copy"));
    bkArchives(s);
    bkAttention(s);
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

  // --- Workshop clock (0.2.62, GET /api/clock/settings): read only ---

  async function loadClock() {
    const c = await api("/api/clock/settings");
    const lunch = (c.lunchChoices || []).map((m) => (m === 0 ? "None" : m === 60 ? "1 hour" : `${m} min`)).join(", ");
    const logins = c.logins || [];
    const live = logins.filter((u) => !u.disabled);
    bkFacts($("clockFacts"), [
      ["Round to", `Nearest ${c.roundMin} minutes, in and out (the exact press is kept too)`],
      ["Lunch choices at clock-out", lunch],
      ["Tablet sign-in", live.length ? live.map((u) => `${u.displayName} (${u.username})`).join(", ") : "No Workshop clock login yet",
        live.length ? "" : "bk-attend", live.length ? "Last signed in: " + live.map((u) => fmtDate(u.lastLoginAt)).join(", ") : "Add a login with the Workshop clock role on Admin > People"],
      ["On the tablets", `${c.onTablets} people (everyone on the pay run), ${c.withPin} with a PIN`],
      ["Not clocked out alert", c.missedAlertOn ? "On: to Accounts, weekdays 9:00 am" : "Off (switched under Automatic messages)"],
    ]);
  }
  firstLoad(loadClock, (msg) => {
    $("clockError").textContent = msg;
    $("clockError").hidden = false;
  });

  firstLoad(loadBackups, (msg) => {
    bkShowResult(msg, "bk-attend");
    for (const id of ["bkSnapshot", "bkCopy"]) bkFacts($(id), [["State", "Could not be read", "bk-attend"]]);
  });

  showSection(false);
})();
