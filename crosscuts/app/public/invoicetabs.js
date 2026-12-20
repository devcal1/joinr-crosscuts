// The counts on the Payments and overdue tab (0.2.61), on both pages that carry the row of views: invoices.html and
// accounts.html. "3 overdue" is the report's own list; "2 to match" shows only to people who can match payments.
//   ccInvoiceTabs.refresh(canMatch)          fetch both (the Invoices page)
//   ccInvoiceTabs.set({ overdue, toMatch })  from a page that already has them; leave one out to keep what shows
(function () {
  "use strict";
  const counts = { overdue: 0, toMatch: 0 };

  function part(n, words, cls) {
    const s = document.createElement("span");
    s.className = "iv-tab-n " + cls;
    s.textContent = n + " " + words;
    return s;
  }
  function set(next) {
    Object.assign(counts, next);
    const box = document.getElementById("tabPayCounts");
    if (!box) return;
    box.replaceChildren();
    if (counts.overdue) box.append(part(counts.overdue, "overdue", "iv-tab-late"));
    if (counts.toMatch) box.append(part(counts.toMatch, "to match", "iv-tab-match"));
  }
  function refresh(canMatch) {
    api("/api/invoices/overdue").then((list) => set({ overdue: list.length })).catch(() => {});
    if (canMatch) api("/api/bank-payments?state=open").then((d) => set({ toMatch: d.counts.open })).catch(() => {});
  }
  window.ccInvoiceTabs = { set, refresh };
})();
