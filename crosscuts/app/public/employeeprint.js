// The Employee Details form (/employeeprint.html; docs/plans/employees-contracts.md section 7). Gated by
// accounts.view (lib/pages.js). Two pages laid out like J:\Admin\Staff\Employee Details.pdf.
//
//   ?id=N      this person's form, filled in. POST /api/employees/N/print writes the employee.print audit row
//              and answers the full unmasked file ({ person, details, bank: [slot0, slot1?, slot2?] }).
//   ?blank=1   the empty form with tick boxes and the printed defaults (EFT, Fortnightly). No data call.
//
// The page has a Print button and never prints on its own. Every value goes in through textContent; classes are pp-.
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const COMPANY = "Joinr Industries Pty Ltd t/a TH Cabinets | ABN: 30 659 850 692 | ACN: 659 850 692";
  const STATUS = [["full_time", "Full Time"], ["part_time", "Part time"], ["casual", "Casual"], ["temporary", "Temporary"]];

  function el(tag, props, ...kids) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === "class") node.className = v;
      else if (k === "text") node.textContent = v;
      else if (k === "style") node.setAttribute("style", v);
      else if (v === true) node.setAttribute(k, "");
      else if (v !== false && v != null) node.setAttribute(k, v);
    }
    for (const kid of kids) if (kid != null) node.append(kid);
    return node;
  }
  function g(o, k) {
    if (!o) return undefined;
    if (o[k] !== undefined) return o[k];
    return o[k.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase())];
  }
  // A value as plain text. A masked object ({ set, last3 }) never prints; the print answer sends plain strings.
  function plain(v) {
    if (v == null) return "";
    if (typeof v === "object") return v.value != null ? String(v.value) : "";
    return String(v).trim();
  }
  function dmy(d) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d || "");
    return m ? m[3] + " / " + m[2] + " / " + m[1] : "";
  }
  function setStatus(msg) { $("ppStatus").textContent = msg || ""; }

  function refuse(msg) {
    $("ppSheets").replaceChildren(el("p", { class: "pp-error", text: msg }));
    $("ppPrint").disabled = true;
    document.title = "Employee Details form - Crosscuts";
  }
  function failText(e) {
    const m = (e && e.message) || "";
    if (/not found/i.test(m)) return "There is no such employee.";
    if (/forbidden|permission|access|not allowed/i.test(m)) return "You don't have access to this form.";
    return m || "That didn't load. Reload to try again.";
  }

  // ---- building blocks ----
  function field(label, value, opts) {
    const o = opts || {};
    const f = el("div", { class: "pp-f" + (o.tall ? " is-tall" : "") });
    const l = el("span", { class: "pp-l", text: label });
    if (o.unit) l.append(el("span", { class: "pp-u", text: o.unit }));
    f.append(l, el("span", { class: "pp-v", text: plain(value) }));
    return f;
  }
  function row(cols, ...fields) {
    return el("div", { class: "pp-row", style: "grid-template-columns:" + cols }, ...fields);
  }
  // A section heading; head2 is the label that sits on the right of the heading (for example RELATIONSHIP).
  function section(title, head2, ...body) {
    const head = el("div", { class: "pp-sechead" + (head2 ? "" : " is-one") }, el("span", { class: "pp-sech", text: title }));
    if (head2) head.append(el("div", { class: "pp-f is-head" }, el("span", { class: "pp-l", text: head2[0] }), el("span", { class: "pp-v", text: plain(head2[1]) })));
    return el("section", { class: "pp-sec" }, head, ...body);
  }
  function tick(label, on) {
    return el("span", { class: "pp-tick" }, el("span", { class: "pp-box", text: on ? "X" : "" }), document.createTextNode(label));
  }
  function sheet(n, ...kids) {
    return el("article", { class: "pp-sheet", "aria-label": "Page " + n + " of 2" },
      el("div", { class: "pp-top" }, el("span", { class: "pp-brand", text: "TH Cabinets" }), el("span", { class: "pp-title", text: "Employee Details" })),
      ...kids,
      el("div", { class: "pp-foot" }, el("span", { text: COMPANY }), el("span", { text: "Page " + n + " of 2" })));
  }

  function build(data, isBlank) {
    const d = (data && data.details) || {};
    const p = (data && data.person) || {};
    const v = (k) => (isBlank ? "" : plain(g(d, k)));
    const banks = {};
    ((data && data.bank) || []).forEach((b, i) => { if (b) banks[b.slot != null ? b.slot : i] = b; });
    const bv = (slot, k) => (isBlank || !banks[slot] ? "" : plain(g(banks[slot], k)));

    const name = isBlank ? "" : [plain(g(p, "firstName")), plain(g(p, "surname"))].filter(Boolean).join(" ") || plain(p.name);
    const status = v("status");
    const hours = v("ordinaryHours");

    // ---- page 1 ----
    const employee = section("Employee", null,
      field("Name", name),
      field("Address", v("address")),
      row("1fr 1fr", field("Date of birth (DOB)", dmy(v("dob")), { unit: isBlank ? "DD / MM / YYYY" : "" }), field("Date of commencement", dmy(v("commenced")), { unit: isBlank ? "DD / MM / YYYY" : "" })),
      row("1fr 1fr", field("Mobile", v("mobile")), field("Phone", v("phone"))),
      field("Email", v("email")),
      field("Tax file no.", v("tfn")));

    const statusField = el("div", { class: "pp-f" }, el("span", { class: "pp-l", text: "Employment status" }),
      el("div", { class: "pp-ticks" }, ...STATUS.map(([k, l]) => tick(l, status === k))));
    const employment = section("Employment", null,
      statusField,
      field("Other (specify)", v("statusOther")),
      field("Ordinary hours of work (eg part time / full time)", hours ? hours + " hours a week" : "", { unit: isBlank ? "Hours" : "" }),
      row("1fr 1fr", field("Payment method", isBlank ? "EFT" : v("payMethod") || "EFT"), field("Payment period", isBlank ? "Fortnightly" : v("payPeriod") || "Fortnightly")));

    // As the paper form: Name and Relationship side by side under the heading.
    const contact = (title, pre) => section(title, null,
      row("1fr 1fr", field("Name", v(pre + "Name")), field("Relationship", v(pre + "Relationship"))),
      row("1fr 1fr", field("Mobile", v(pre + "Mobile")), field("Phone", v(pre + "Phone"))),
      field("Address", v(pre + "Address")));
    const kin = contact("Next of kin details", "kin");
    const emergency = contact("Emergency contact", "emg");

    const superSec = section("Superannuation details", null,
      row("1fr 1fr", field("Superannuation fund", v("superFund")), field("Membership number", v("superMember"))),
      row("1fr 1fr", field("USI number", v("superUsi")), field("Super fund ABN", v("superAbn"))));

    // ---- page 2 ----
    const account = (slot, other) => {
      const title = "Bank details";
      // As the paper form: Account name and Bank name side by side under the heading.
      const sec = section(title, null,
        row("1fr 1fr", field("Account name", bv(slot, "accountName")), field("Bank name", bv(slot, "bankName"))),
        row("1fr 1fr 1fr", field("Branch", bv(slot, "branch")), field("BSB", bv(slot, "bsb")), field("Account number", bv(slot, "accountNumber"))));
      sec.firstChild.firstChild.append(el("small", { text: other ? "Other account" : "Main account" }));
      if (other) sec.append(row("1fr 2fr", field("Amount", bv(slot, "amount")), field("Description", bv(slot, "description"))));
      return sec;
    };

    const text = (title, question, key, short) => section(title, null,
      question ? el("p", { class: "pp-q", text: question }) : null,
      el("div", { class: "pp-ans" + (short ? " is-short" : ""), text: v(key) }));

    const closing = el("p", { class: "pp-note", text: "This form is to be completed by all new employees and given to the Office Manager. For our records, please also provide copies of all relevant qualifications and training courses attended prior to employment." });

    return [
      sheet(1, employee, employment, kin, emergency, superSec),
      sheet(2, account(0, false), account(1, true), account(2, true),
        text("Health", "Do you have any health or medical condition(s) that we should be aware of as your employer? Please give details including treatment required if necessary (for example, diabetes, epilepsy, allergies to medications or food):", "health", true),
        text("WorkCover", "Do you have any current or previous WorkCover claims? (please provide details in relation to the workplace, injury incurred and date of injury - more information may be required on request)", "workcover", true),
        text("Comments or other information", "", "comments", true),
        closing),
    ];
  }

  function show(nodes, title, msg) {
    $("ppSheets").replaceChildren(...nodes);
    document.title = title;
    $("ppPrint").disabled = false;
    setStatus(msg);
  }

  async function start() {
    const params = new URLSearchParams(location.search);
    $("ppPrint").addEventListener("click", () => window.print());
    if (window.cc && window.cc.ready) { try { await window.cc.ready; } catch (e) { /* shell failed */ } }
    if (params.get("blank") === "1") {
      show(build(null, true), "Employee Details form (blank) - Crosscuts", "The blank form for a new starter. Nothing is logged.");
      return;
    }
    const id = params.get("id");
    if (!id || !/^w?\d+$/.test(id)) { refuse("There is no such employee. Open this page from an employee's file."); return; }
    $("ppBack").href = "/employees.html?id=" + id;
    let data;
    try {
      const res = await fetch("/api/employees/" + encodeURIComponent(id) + "/print", { method: "POST", headers: { Accept: "application/json" } });
      if (res.status === 401) { location.href = "/login.html?next=" + encodeURIComponent(location.pathname + location.search); return; }
      let body = null;
      try { body = await res.json(); } catch (e) { body = null; }
      if (!res.ok) throw new Error((body && body.error) || "Something went wrong (" + res.status + ")");
      data = body;
    } catch (e) {
      refuse(e instanceof TypeError ? "Couldn't reach the server. Reload to try again." : failText(e));
      return;
    }
    const p = data.person || {};
    show(build(data, false), "Employee Details - " + (p.name || "form") + " - Crosscuts", "Printing shows the full numbers. This view was logged.");
  }
  start();
})();
