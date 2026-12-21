// The client invoice (/invoice.html?id=<id>), design C "Payment first". Read-only: it shows GET /api/invoices/:id
// as an A4 sheet (and the PDF is this same page printed by the server, see lib/pdfrender.js). "Save as PDF" is the
// browser's own print dialog. Text goes in with textContent only. A blank setting leaves its line out: nothing on
// the sheet ever prints "null" or a placeholder. See docs/plans/invoice-lanes-plan.md and docs/how-to-invoice.md.
(function () {
  "use strict";

  // The picture in the top left of the invoice. To change it, replace the file public/assets/invoice-logo.svg
  // (a wide picture: its size is .inv-logo in invoice.css) or change this one line.
  var LOGO_SRC = "/assets/invoice-logo.svg";

  var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  var sheet = document.getElementById("sheet");
  var btnPdf = document.getElementById("btn-pdf");
  var btnBack = document.getElementById("btn-back");
  var qs = new URLSearchParams(location.search);
  var fromJobId = /^\d+$/.test(qs.get("job") || "") ? qs.get("job") : "";
  var fromJob = qs.get("from") === "job" && !!fromJobId;
  if (fromJob) {
    btnSendHide();
  }
  function btnSendHide() {
    // Send invoice, Send reminder and the email panel stay hidden, and ccInvoiceSend is never mounted.
    ["btn-send", "btn-remind", "inv-email"].forEach(function (i) {
      var n = document.getElementById(i);
      if (n) n.remove();
    });
  }
  var btnSend = document.getElementById("btn-send");
  var btnRemind = document.getElementById("btn-remind");
  var emailPanel = document.getElementById("inv-email");
  var stateEl = document.getElementById("inv-state");
  var noticeEl = document.getElementById("inv-notice");

  // ---- formatting ----------------------------------------------------------

  // 1234567 -> "$12,345.67"; negative -> "-$12.00".
  function money(cents) {
    var n = Number(cents) || 0;
    var abs = Math.abs(n);
    var dollars = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return (n < 0 ? "-" : "") + "$" + dollars + "." + String(abs % 100).padStart(2, "0");
  }

  // "2026-10-10" -> "10 Oct 2026". Anything else is returned as it came.
  function fmtDate(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s || "");
    if (!m) return s || "";
    return Number(m[3]) + " " + MONTHS[Number(m[2]) - 1] + " " + m[1];
  }

  // Stored as "XX XXX XXX XXX"; tidy a raw 11-digit value the same way.
  function fmtAbn(s) {
    var d = String(s || "").replace(/\s+/g, "");
    if (/^\d{11}$/.test(d)) return d.slice(0, 2) + " " + d.slice(2, 5) + " " + d.slice(5, 8) + " " + d.slice(8);
    return String(s || "").trim();
  }

  // Stored as "NNN-NNN".
  function fmtBsb(s) {
    var d = String(s || "").trim();
    if (/^\d{6}$/.test(d)) return d.slice(0, 3) + "-" + d.slice(3);
    return d;
  }

  function has(v) {
    return v !== null && v !== undefined && String(v).trim() !== "";
  }
  function txt(v) {
    return has(v) ? String(v).trim() : "";
  }

  // Whole days from one YYYY-MM-DD to another, or null.
  function daysBetween(a, b) {
    var ma = /^(\d{4})-(\d{2})-(\d{2})/.exec(a || "");
    var mb = /^(\d{4})-(\d{2})-(\d{2})/.exec(b || "");
    if (!ma || !mb) return null;
    var da = Date.UTC(+ma[1], +ma[2] - 1, +ma[3]);
    var db = Date.UTC(+mb[1], +mb[2] - 1, +mb[3]);
    return Math.round((db - da) / 86400000);
  }

  // ---- tiny DOM helpers (text only, never innerHTML) -----------------------

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  }
  function add(parent) {
    for (var i = 1; i < arguments.length; i++) if (arguments[i]) parent.appendChild(arguments[i]);
    return parent;
  }
  // A two-cell table row: label, value.
  function row2(label, value, valueCls) {
    var tr = el("tr");
    add(tr, el("td", "", label), el("td", valueCls || "", value));
    return tr;
  }

  // ---- what kind of invoice this is -----------------------------------------

  // Never issued: a draft (pending or due) or waived. These are not tax invoices and carry no number, except an
  // un-issued draft, which keeps the number it is issued with again (0.2.66).
  function isDraft(inv) {
    return inv.status === "pending" || inv.status === "due";
  }
  function unissued(inv) {
    return isDraft(inv) || inv.status === "waived";
  }

  function fileTitle(inv) {
    var name = (inv.job && inv.job.name) || "";
    // 0.2.66: an un-issued draft keeps its number, so it shows next to DRAFT.
    var first = !inv.number ? "DRAFT" : unissued(inv) ? "DRAFT " + inv.number : inv.number;
    return (first + " " + name).trim();
  }

  // The job's live details stand in only while the invoice was never issued; an issued, paid or void invoice
  // prints just what was frozen on it, so a reprint never changes.
  function liveJob(inv) {
    return unissued(inv) ? inv.job || {} : {};
  }

  // ---- the pieces ----------------------------------------------------------

  function mark(text) {
    var m = el("div", "inv-mark", text);
    m.setAttribute("aria-hidden", "true");
    return m;
  }

  function banner(text, extra) {
    var b = el("div", "inv-banner");
    add(b, el("p", "inv-banner-head", text), extra);
    return b;
  }

  // The business as GST registered: the legal name, "trading as" the trading name when they differ.
  function supplierName(biz) {
    var trading = txt(biz.tradingName);
    var legal = txt(biz.legalName);
    if (legal && trading && legal.toLowerCase() !== trading.toLowerCase()) return legal + " trading as " + trading;
    return legal || trading;
  }
  function shortName(biz) {
    return txt(biz.tradingName) || txt(biz.legalName);
  }

  // The accounts contact: name, phone, email (blank parts are left out).
  function contactLine(biz) {
    return [txt(biz.accountsName), txt(biz.accountsPhone), txt(biz.accountsEmail)].filter(Boolean).join("  \u00b7  ");
  }

  // The line at the foot of every page.
  function footLine(biz) {
    var parts = [shortName(biz)];
    if (has(biz.abn)) parts.push("ABN " + fmtAbn(biz.abn));
    if (has(biz.accountsPhone)) parts.push(txt(biz.accountsPhone));
    if (has(biz.accountsEmail)) parts.push(txt(biz.accountsEmail));
    if (has(biz.website)) parts.push(txt(biz.website));
    return parts.filter(Boolean).join("  \u00b7  ");
  }

  function buildHead(inv, biz) {
    var head = el("header", "inv-head");
    var logo = el("img", "inv-logo");
    logo.src = LOGO_SRC;
    logo.alt = "";
    head.appendChild(logo);

    var ttl = el("div", "inv-ttl");
    if (isDraft(inv)) {
      add(ttl, el("p", "inv-eyebrow", "Draft - not a tax invoice"), el("h1", "inv-h1", "Draft invoice"));
    } else if (inv.status === "waived") {
      add(ttl, el("p", "inv-eyebrow", "Not a tax invoice"), el("h1", "inv-h1", "Waived"));
    } else {
      add(ttl, el("p", "inv-eyebrow", "Tax invoice"), el("h1", "inv-h1", txt(inv.number)));
    }
    head.appendChild(ttl);

    var co = el("div", "inv-co");
    var name = supplierName(biz);
    if (name) co.appendChild(el("p", "inv-co-b", name));
    if (has(biz.abn)) co.appendChild(el("p", "inv-co-b", "ABN " + fmtAbn(biz.abn)));
    if (has(biz.address)) co.appendChild(el("p", "inv-pre", txt(biz.address)));
    var contact = contactLine(biz);
    if (contact) co.appendChild(el("p", "", contact));
    head.appendChild(co);
    return head;
  }

  function amountNode(cents) {
    var s = money(cents);
    var cls = "inv-amt" + (s.length > 13 ? " inv-amt-s" : s.length > 11 ? " inv-amt-m" : "");
    return el("p", cls, s);
  }

  function hasBank(biz) {
    return has(biz.bankAccountName) || has(biz.bsb) || has(biz.accountNumber);
  }

  // Pay by bank transfer. Only the lines that have something, and no box at all when there is nothing to pay to.
  function buildPayColumn(inv, biz) {
    if (!hasBank(biz) && !has(biz.payId)) return null;
    var col = el("div", "inv-b3");
    col.appendChild(el("p", "inv-lbl", hasBank(biz) ? "Pay by bank transfer" : "Pay by PayID"));
    var t = el("table", "inv-bank");
    var tb = el("tbody");
    if (has(biz.bankAccountName)) tb.appendChild(row2("Account name", txt(biz.bankAccountName)));
    if (has(biz.bsb)) tb.appendChild(row2("BSB", fmtBsb(biz.bsb)));
    if (has(biz.accountNumber)) tb.appendChild(row2("Account number", txt(biz.accountNumber)));
    if (has(biz.payId)) tb.appendChild(row2("PayID", txt(biz.payId)));
    tb.appendChild(row2("Reference", has(inv.number) && !unissued(inv) ? txt(inv.number) : "The invoice number"));
    t.appendChild(tb);
    col.appendChild(t);
    return col;
  }

  function buildBand(inv, biz) {
    var band = el("section", "inv-band");
    var total = inv.totalCents;
    var gst = "Includes GST of " + money(inv.gstCents);
    var b1 = el("div", "inv-b1");
    var b2 = el("div", "inv-b2");
    var pay = buildPayColumn(inv, biz);

    if (inv.status === "paid") {
      add(b1, el("p", "inv-lbl", "Paid in full"), amountNode(total), el("p", "inv-small", gst));
      add(b2, el("p", "inv-lbl", "Paid on"), el("p", "inv-when", has(inv.paidDate) ? fmtDate(inv.paidDate) : "Not known"),
        has(inv.issueDate) ? el("p", "inv-small", "Issued " + fmtDate(inv.issueDate)) : null);
      var thanks = el("div", "inv-b3");
      add(thanks, el("p", "inv-lbl", "Payment received"), el("p", "inv-thanks", "Thank you. Nothing further is owing on this invoice."));
      add(band, b1, b2, thanks);
      return band;
    }
    if (inv.status === "void") {
      add(b1, el("p", "inv-lbl", "Void invoice"), amountNode(total), el("p", "inv-small", gst));
      add(b2, el("p", "inv-lbl", "Issued"), el("p", "inv-when", has(inv.issueDate) ? fmtDate(inv.issueDate) : "-"));
      var v3 = el("div", "inv-b3");
      add(v3, el("p", "inv-lbl", "Do not pay"), el("p", "inv-thanks", "This invoice has been cancelled. Nothing is owing on it."));
      add(band, b1, b2, v3);
      return band;
    }

    // Draft, waived or issued: the amount owing. A part paid invoice shows the balance as the amount due.
    var owing = unissued(inv) ? total : inv.balanceCents;
    add(b1, el("p", "inv-lbl", "Amount due"), amountNode(owing));
    if (!unissued(inv) && inv.paidCents > 0 && inv.balanceCents > 0) {
      b1.appendChild(el("p", "inv-small", "Invoice total " + money(total)));
      b1.appendChild(el("p", "inv-small", "Paid so far " + money(inv.paidCents)));
    } else {
      b1.appendChild(el("p", "inv-small", gst));
    }
    b2.appendChild(el("p", "inv-lbl", "Due by"));
    if (unissued(inv)) {
      add(b2, el("p", "inv-when", "On issue"), el("p", "inv-small", "Not issued yet"));
    } else {
      add(b2, el("p", "inv-when", has(inv.dueDate) ? fmtDate(inv.dueDate) : "On receipt"),
        has(inv.issueDate) ? el("p", "inv-small", "Issued " + fmtDate(inv.issueDate)) : null);
    }
    add(band, b1, b2, pay);
    return band;
  }

  // ---- where this invoice sits in the job ------------------------------------

  function pctText(p) {
    return String(Math.round(Number(p) * 100) / 100) + "%";
  }

  function stepStatus(p, inv) {
    var lines = [];
    var paidPart = p.paidCents > 0 && p.state === "issued" ? "Part paid " + money(p.paidCents) : "";
    if (p.current) {
      lines.push("This invoice");
      if (inv.status === "paid") lines.push(has(inv.paidDate) ? "Paid " + fmtDate(inv.paidDate) : "Paid"); // 0.2.64: date not known
      else if (inv.status === "void") lines.push("Void");
      else if (unissued(inv)) lines.push("Not issued yet");
      else {
        if (inv.paidCents > 0 && inv.balanceCents > 0) lines.push("Part paid " + money(inv.paidCents));
        if (has(inv.dueDate)) lines.push("Due " + fmtDate(inv.dueDate));
      }
      return lines;
    }
    if (p.state === "paid") {
      lines.push(has(p.paidDate) ? "Paid " + fmtDate(p.paidDate) : "Paid");
    } else if (p.state === "issued") {
      lines.push(has(p.issueDate) ? "Invoiced " + fmtDate(p.issueDate) : "Invoiced");
      if (paidPart) lines.push(paidPart);
      if (has(p.dueDate)) lines.push("Due " + fmtDate(p.dueDate));
    } else if (p.state === "waived") {
      lines.push("No invoice needed");
    } else {
      lines.push("Not yet invoiced");
    }
    if (has(p.number) && (p.state === "paid" || p.state === "issued")) lines.push(txt(p.number));
    return lines;
  }

  function buildSteps(inv, schedule) {
    var wrap = document.createDocumentFragment();
    var sec = el("div", "inv-sec");
    add(sec, el("h2", "", "Where this invoice sits in your job"), el("p", "inv-small", "Amounts include GST"));
    wrap.appendChild(sec);
    var n = schedule.length;
    var steps = el("div", "inv-steps");
    steps.style.setProperty("--cols", String(n <= 4 ? n : Math.ceil(n / 2)));
    schedule.forEach(function (p) {
      var cls = p.current ? "is-this" : p.state === "paid" ? "is-paid" : "is-later";
      var step = el("div", "inv-step " + cls);
      var label = el("p", "inv-step-l");
      add(label, el("span", "inv-step-n", String(p.partNo)), document.createTextNode(txt(p.label)));
      if (p.pct !== null && p.pct !== undefined && p.pct !== "") {
        label.appendChild(document.createTextNode(" "));
        label.appendChild(el("span", "inv-step-p", pctText(p.pct)));
      }
      step.appendChild(label);
      if (p.cents !== null && p.cents !== undefined) step.appendChild(el("p", "inv-step-a", money(p.cents)));
      var st = el("p", "inv-step-s");
      stepStatus(p, inv).forEach(function (line, i) {
        if (i) st.appendChild(document.createElement("br"));
        st.appendChild(document.createTextNode(line));
      });
      step.appendChild(st);
      steps.appendChild(step);
    });
    wrap.appendChild(steps);
    return wrap;
  }

  // The contract summary strip. A part invoice: price, invoiced before, this invoice, balance remaining. An extra
  // adds the variations to the job total. Nothing at all when the job has no value yet.
  function buildContract(inv, contract) {
    if (!contract || contract.valueCents === null || contract.valueCents === undefined) return null;
    var value = contract.valueCents;
    var before = contract.invoicedToDateCents || 0;
    var items;
    if (inv.kind === "extra") {
      items = [
        ["Contract price", value],
        ["Variations on this invoice", inv.totalCents],
        ["Revised job total", value + inv.totalCents],
        ["Previously invoiced", before],
        ["This invoice", inv.totalCents],
        ["Balance remaining", value - before, true],
      ];
    } else {
      items = [
        ["Contract price", value],
        ["Previously invoiced", before],
        ["This invoice", inv.totalCents],
        ["Balance remaining", value - before - inv.totalCents, true],
      ];
    }
    var sum = el("section", "inv-sum");
    items.forEach(function (it) {
      var d = el("div", it[2] ? "is-strong" : "");
      add(d, el("p", "inv-lbl", it[0]), el("p", "inv-sum-v", money(it[1])));
      sum.appendChild(d);
    });
    return sum;
  }

  // ---- bill to, job, references --------------------------------------------

  function billToName(inv) {
    return has(inv.billToName) ? inv.billToName : liveJob(inv).clientName;
  }

  function buildParties(inv) {
    var job = liveJob(inv);
    var wrap = el("section", "inv-parties");

    var bill = el("div");
    bill.appendChild(el("p", "inv-lbl", "Bill to"));
    var name = txt(billToName(inv));
    if (name) bill.appendChild(el("p", "inv-party-name", name));
    if (has(inv.billToAddress)) bill.appendChild(el("p", "inv-small inv-pre", txt(inv.billToAddress)));
    var abn = has(inv.billToAbn) ? inv.billToAbn : job.clientAbn;
    if (has(abn)) bill.appendChild(el("p", "inv-small", "ABN " + fmtAbn(abn)));
    wrap.appendChild(bill);

    var jobCol = el("div");
    jobCol.appendChild(el("p", "inv-lbl", "Job and site"));
    var ref = has(inv.reference) ? inv.reference : job.name;
    if (has(ref)) jobCol.appendChild(el("p", "inv-party-name", txt(ref)));
    if (has(inv.quoteDescription)) jobCol.appendChild(el("p", "inv-small inv-pre", txt(inv.quoteDescription)));
    var site = has(inv.siteAddress) ? inv.siteAddress : job.siteAddress;
    if (has(site) && txt(site).trim().toLowerCase() !== txt(ref).trim().toLowerCase()) jobCol.appendChild(el("p", "inv-small inv-pre", txt(site)));
    wrap.appendChild(jobCol);

    var refs = el("div", "inv-refs");
    refs.appendChild(el("p", "inv-lbl", "References"));
    var t = el("table");
    t.style.marginTop = "2pt";
    var tb = el("tbody");
    tb.appendChild(row2("Invoice number", has(inv.number) ? txt(inv.number) + (isDraft(inv) ? " (draft)" : "") : "Assigned on issue"));
    tb.appendChild(row2("Issue date", has(inv.issueDate) ? fmtDate(inv.issueDate) : unissued(inv) ? "On issue" : "Not known"));
    if (has(inv.clientPo)) tb.appendChild(row2("Your PO", txt(inv.clientPo)));
    t.appendChild(tb);
    refs.appendChild(t);
    wrap.appendChild(refs);
    return wrap;
  }

  // ---- lines and totals ------------------------------------------------------

  // "Progress payment (50%) of quote X: Job" -> the part and its percentage in bold, the rest plain.
  function descriptionNode(text) {
    var td = el("td", "inv-pre");
    var m = /^(.*?\(\d+(?:\.\d+)?%\))([\s\S]*)$/.exec(text);
    if (m && m[1].length < 80) {
      td.appendChild(el("b", "", m[1]));
      td.appendChild(document.createTextNode(m[2]));
    } else {
      td.textContent = text;
    }
    return td;
  }

  function paymentRows(inv, payments) {
    var rows = [];
    if (unissued(inv) || inv.status === "void") return rows;
    if (payments && payments.length) {
      payments.forEach(function (p) {
        rows.push(["Payment received " + fmtDate(p.paidDate), -p.cents]);
      });
    } else if (inv.status === "paid") {
      rows.push([has(inv.paidDate) ? "Paid " + fmtDate(inv.paidDate) : "Paid", -inv.totalCents]);
    }
    return rows;
  }

  function buildLines(inv, payments) {
    var table = el("table", "inv-lines");
    var thead = el("thead");
    var hr = el("tr");
    add(hr, el("th", "", "Description"), el("th", "inv-num", "Inc. GST"));
    thead.appendChild(hr);
    table.appendChild(thead);

    var tbody = el("tbody");
    var lines = inv.lines || [];
    lines.forEach(function (l, i) {
      var tr = el("tr", i === lines.length - 1 ? "inv-last" : "");
      var d = descriptionNode(txt(l.description));
      add(tr, d, el("td", "inv-num", money(l.amountCents)));
      tbody.appendChild(tr);
    });

    // The totals sit in the table's last row, so the last line is never left alone on a page.
    var tr2 = el("tr");
    var cell = el("td", "inv-tot-cell");
    cell.colSpan = 2;
    var totals = el("table", "inv-totals");
    var tb = el("tbody");
    var ex = inv.totalCents - inv.gstCents;
    tb.appendChild(row2("Subtotal ex GST", money(ex), "inv-num"));
    tb.appendChild(row2("GST (10%)", money(inv.gstCents), "inv-num"));
    var grand = row2("Total inc. GST", money(inv.totalCents), "inv-num");
    grand.className = "is-grand";
    tb.appendChild(grand);
    var pr = paymentRows(inv, payments);
    pr.forEach(function (p) {
      var r = row2(p[0], money(p[1]), "inv-num");
      r.className = "is-paidrow";
      tb.appendChild(r);
    });
    if (pr.length) {
      var due = row2("Amount due", money(inv.status === "paid" ? 0 : inv.balanceCents), "inv-num");
      due.className = "is-due";
      tb.appendChild(due);
    }
    totals.appendChild(tb);
    cell.appendChild(totals);
    tr2.appendChild(cell);
    tbody.appendChild(tr2);
    table.appendChild(tbody);
    return table;
  }

  // ---- terms -----------------------------------------------------------------

  function buildTerms(inv, biz) {
    var sec = el("section", "inv-terms");
    var lead = "";
    var days = unissued(inv) ? null : daysBetween(inv.issueDate, inv.dueDate);
    if (days !== null && days >= 0) {
      lead = days === 0 ? "Payment is due on the invoice date." : "Payment is due within " + days + (days === 1 ? " day" : " days") + " of the invoice date.";
    }
    var p1 = el("p");
    var bits = [];
    if (lead) bits.push(lead);
    if (has(biz.termsText)) bits.push(txt(biz.termsText));
    if (bits.length) {
      p1.appendChild(el("b", "", "Terms. "));
      p1.appendChild(el("span", "inv-pre", bits.join(" ")));
      sec.appendChild(p1);
    }
    if (has(biz.termsRef)) {
      var pr = el("p");
      add(pr, el("b", "", "Terms and conditions. "), document.createTextNode(txt(biz.termsRef)));
      sec.appendChild(pr);
    }
    if (has(biz.lateWording)) sec.appendChild(el("p", "inv-pre", txt(biz.lateWording)));
    sec.appendChild(el("p", "", "All amounts are in Australian dollars and include GST. Every item on this invoice is a taxable sale."));
    return sec;
  }

  // ---- notices and page text ---------------------------------------------------

  // The statuses that need a banner and a word behind the text.
  function statusParts(inv) {
    if (isDraft(inv)) {
      return { mark: "DRAFT - NOT A TAX INVOICE", banner: banner("DRAFT - NOT A TAX INVOICE", el("p", "inv-banner-text", has(inv.number) ? "This is a preview. It is issued again as " + txt(inv.number) + ", and its dates are set then." : "This is a preview. The invoice number and dates are set when it is issued.")) };
    }
    if (inv.status === "void") {
      var reason = has(inv.voidReason) ? el("p", "inv-banner-text inv-pre", "Reason: " + txt(inv.voidReason)) : null;
      var bn = banner("VOID", reason);
      if (inv.replacedById) {
        var p = el("p", "inv-banner-text");
        var a = el("a", "inv-link", "Replaced by a new invoice (view)");
        a.href = "/invoice.html?id=" + encodeURIComponent(inv.replacedById);
        p.appendChild(a);
        bn.appendChild(p);
      }
      return { mark: "VOID", banner: bn };
    }
    if (inv.status === "waived") {
      var w = has(inv.waiveReason) ? el("p", "inv-banner-text inv-pre", "Reason: " + txt(inv.waiveReason)) : null;
      return { mark: "WAIVED", banner: banner("WAIVED - NOT A TAX INVOICE", w) };
    }
    return { mark: null, banner: null };
  }

  // For the office, on screen only: what a draft is missing before it can be issued or paid.
  function missingForOffice(inv, biz) {
    var needed = [];
    if (!has(biz.tradingName) && !has(biz.legalName)) needed.push("Trading name (or legal name)");
    if (!has(biz.abn)) needed.push("ABN");
    if (!has(biz.address)) needed.push("Address");
    var bank = [];
    if (!has(biz.bankAccountName)) bank.push("Account name");
    if (!has(biz.bsb)) bank.push("BSB");
    if (!has(biz.accountNumber)) bank.push("Account number");
    var buyer = null;
    if (inv.totalCents >= 100000 && !has(billToName(inv)) && !has(has(inv.billToAbn) ? inv.billToAbn : liveJob(inv).clientAbn)) {
      buyer = "The client's name or ABN (the tax office wants one of them on invoices of $1,000 or more). Add it on the job.";
    }
    return { needed: needed, bank: bank, buyer: buyer };
  }

  function showNotice(inv, biz) {
    noticeEl.textContent = "";
    noticeEl.hidden = true;
    if (!isDraft(inv)) return;
    var m = missingForOffice(inv, biz);
    if (!m.needed.length && !m.bank.length && !m.buyer) return;
    if (m.needed.length) {
      noticeEl.appendChild(el("p", "", "This invoice cannot be issued until these business details are filled in:"));
      var ul = el("ul");
      m.needed.forEach(function (n) { ul.appendChild(el("li", "", n)); });
      noticeEl.appendChild(ul);
    }
    if (m.bank.length) {
      noticeEl.appendChild(el("p", "", "The bank details are not complete (" + m.bank.join(", ") + "), so the invoice would not tell the client where to pay. This notice is not printed on the invoice."));
    }
    if (m.buyer) noticeEl.appendChild(el("p", "", m.buyer));
    var p = el("p");
    var a = el("a", "", "Open Business details");
    a.href = "/settings.html#business";
    add(p, document.createTextNode("Fill them in on the Settings page, under Business and invoices. "), a);
    noticeEl.appendChild(p);
    noticeEl.hidden = false;
  }

  // CSS string for a margin box: quotes and backslashes escaped, line breaks flattened.
  function cssString(s) {
    return '"' + String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/[\r\n\f]+/g, " ") + '"';
  }

  // The words in the page footer of every printed page: the business on the left, the invoice and page on the right.
  function setPageFooter(inv, biz) {
    var old = document.getElementById("inv-page-css");
    if (old) old.remove();
    var number = unissued(inv) ? "Draft invoice" : "Invoice " + txt(inv.number);
    var css =
      "@page { @bottom-left { content: " + cssString(footLine(biz)) + "; }" +
      " @bottom-right { content: " + cssString(number + "  \u00b7  Page ") + " counter(page) " + cssString(" of ") + " counter(pages); } }";
    var s = document.createElement("style");
    s.id = "inv-page-css";
    s.textContent = css;
    document.head.appendChild(s);
  }

  // ---- the document ------------------------------------------------------------

  function render(data) {
    var inv = data.invoice;
    var biz = data.business || {};
    var s = statusParts(inv);
    var schedule = data.schedule && data.schedule.length ? data.schedule : null;

    sheet.textContent = "";
    sheet.className = "inv-sheet inv-status-" + inv.status;
    if (s.mark) sheet.appendChild(mark(s.mark));

    sheet.appendChild(el("div", "inv-bar"));
    var body = el("div", "inv-body");
    if (s.banner) body.appendChild(s.banner);
    body.appendChild(buildHead(inv, biz));
    body.appendChild(buildBand(inv, biz));
    if (schedule) body.appendChild(buildSteps(inv, schedule));
    var contract = buildContract(inv, data.contract);
    if (contract) {
      if (!schedule) {
        var sec = el("div", "inv-sec");
        add(sec, el("h2", "", "Your job so far"), el("p", "inv-small", "Amounts include GST"));
        body.appendChild(sec);
      }
      body.appendChild(contract);
    }
    body.appendChild(buildParties(inv));
    body.appendChild(buildLines(inv, data.payments || []));
    body.appendChild(buildTerms(inv, biz));
    sheet.appendChild(body);

    var foot = el("div", "inv-foot");
    add(foot, el("span", "", footLine(biz)), el("span", "", unissued(inv) ? "Draft invoice" : "Invoice " + txt(inv.number)));
    sheet.appendChild(foot);
    sheet.appendChild(el("div", "inv-bar inv-bar-end"));

    setPageFooter(inv, biz);
    if (!window.__INVOICE_DATA__) showNotice(inv, biz);

    // The page title is the default PDF filename, so Ctrl+P is right too.
    document.title = fileTitle(inv);
    btnPdf.disabled = false;
    btnPdf.onclick = function () {
      document.title = fileTitle(inv);
      window.print();
    };

    var labels = { pending: "Draft", due: "Draft", issued: "Issued", paid: "Paid", waived: "Waived", void: "Void" };
    var part = inv.status === "issued" && inv.paidCents > 0 && inv.balanceCents > 0;
    stateEl.className = "hs-badge " + (
      inv.status === "paid" ? "hs-badge-teal" :
      inv.status === "void" ? "hs-badge-na" :
      inv.overdue ? "hs-badge-stop" :
      isDraft(inv) ? "hs-badge-check" :
      inv.status === "issued" ? "hs-badge-teal" : "hs-badge-na"
    );
    stateEl.textContent = inv.overdue ? "Overdue" : part ? "Part paid" : labels[inv.status] || inv.status;

    // 0.2.13: Send invoice, and the email history. Not in the headless render that makes the PDF.
    if (!window.__INVOICE_DATA__ && window.ccInvoiceSend && !fromJob) {
      window.ccInvoiceSend.mount(inv, { button: btnSend, panel: emailPanel, reminderButton: btnRemind, clientName: (inv.job && inv.job.clientName) || inv.clientName || "" });
    }
  }

  function fail(message) {
    sheet.textContent = "";
    sheet.className = "inv-sheet inv-sheet-error";
    sheet.appendChild(el("p", "inv-error", message));
    btnPdf.disabled = true;
    document.title = "Invoice - Crosscuts";
  }

  var id = new URLSearchParams(location.search).get("id");
  if (window.__INVOICE_DATA__) {
    // The server printing the PDF embeds the invoice in the page: no API call, no login.
    render(window.__INVOICE_DATA__);
  } else if (!id || !/^\d+$/.test(id)) {
    fail("Invoice not found");
  } else {
    // Invoices are sent from Accounts > Invoices only. Opened from a job's Invoices tab, this page is view-only
    // and Back returns to that job.
    btnBack.href = fromJob ? "/job.html?id=" + fromJobId + "#invoices" : "/invoices.html?invoice=" + encodeURIComponent(id);
    api("/api/invoices/" + encodeURIComponent(id))
      .then(render)
      .catch(function (e) {
        var msg = e && e.message ? e.message : "";
        fail(/not found/i.test(msg) || /\(404\)/.test(msg) ? "Invoice not found" : msg || "The invoice could not be loaded");
      });
  }
})();
