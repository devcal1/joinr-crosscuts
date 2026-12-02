# Supplier accounts: REC only, grey N/A lines (plan, 2026-12-03)

Status: **plan done, Todd's two answers in (2026-12-03); waiting for his go to build.** Rides in 0.2.30 (already bumped, unreleased; no extra bump). No migration (next stays 070). Planned by a Sonnet agent from the code; all paths under `crosscuts/app/`.

## What Todd asked
1. Remove the MYOB checkbox per account on Supplier accounts; keep REC.
2. When the statement is N/A, grey the line the same way Paid does.

## 1. Grey N/A lines
- N/A is the third statement choice (`state === "na"`, `STATES` in `public/suppliers.js:36-42`).
- Paid greying is one line in `renderInfo(R)`, `public/suppliers.js:481`: `R.tr.classList.toggle("su-row-paid", !!l.paid)`; CSS `suppliers.css:595-596` (opacity 0.4, 0.75 on hover/open).
- Change: `!!l.paid || l.state === "na"`; same class, no new CSS. Opacity is theme-neutral, so it works in dark and light.
- Totals: Left to pay already excludes N/A. **Todd (2026-12-03): N/A lines also leave the "Statements $" total.** Change both the page sum (`public/suppliers.js:1128-1130`) and the server month total (`lib/suppliers.js` `month()`, ~:397) so they agree; check `ci/smoke-m9-suppliers.sh` for any total assertion and add one: an N/A line with an amount is not counted.

## 2. Remove MYOB: screen and page only, data kept
- Keep the `myob` database column, API field, server validation and audit. Existing MYOB ticks stay stored, just hidden. The API keeps a field the client omits, so the page must **omit** `myob` from its save, never send `myob: false` (that would wipe stored values).
- `public/suppliers.js`: drop the myob entry from `TICKS` (:44-48; removes the confirm text, read-only cell and counts loop with it); the row build (:255); colspans 6 → 5 (:261, :275); header (:1025) and key line (:1043) to REC only; remove `myob` from the PUT body (:611), `isDirty` (:979) and `sameAsServer` (:621, or every row looks unsaved); the error-name mapping (:565); "Entered in MYOB" in the month summary (:1504); the MYOB column on the month print (:1476-1498) and the blank paper form (:1562), checking column widths and footer alignment.
- Not touched: the separate individual-invoice/payables "entered in MYOB" feature (`routes/invoices.js`, `accounts.js`, the Individual invoices print column).
- `docs/how-to-suppliers.md` lines 3, 24, 28 (48 if still relevant): update the MYOB wording.

## 3. Tests and checks
- `ci/smoke-m9-suppliers.sh` is API-only; its `myob:false` checks still pass (API unchanged). Add one assertion: set myob true, PUT without it, it stays true.
- `node ci/style-check.js`; local run on a free port; Supplier accounts in dark and light at 1600 px and ~900 px: REC and Paid still confirm; a Paid line and an N/A line are both greyed (hover 0.75); a line with MYOB set keeps it (API read); Minimise, Print preview and blank form have no MYOB column and line up; no console errors.
- `suppliers.css` light-mode overrides (`.su-owe`, `.su-left-missing`, `.su-warn`) and print blocks are left alone.

## 4. Build
One Sonnet implementer, after Todd's answers, in this checkout on top of the light-mode commits. Commit locally; push only on Todd's yes, with 0.2.30.

## Questions for Todd (one at a time)
1. N/A lines leave the "Statements $" total too: **yes** (Todd, 2026-12-03).
2. MYOB removed from the printed month and blank paper form too: **yes** (Todd, 2026-12-03).
