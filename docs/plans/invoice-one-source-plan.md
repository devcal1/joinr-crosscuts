# One place for invoices: plan

Status: **built locally 2026-12-20 as 0.2.59 (no migration), not pushed.**
Mockups (local, made-up data): `review/invoice-one-source/index.html`.

## Decided (Todd, 2026-12-20)

1. **Accounts > Invoices is the only place** invoices are issued, sent and resent.
2. **A job's Invoices tab lists issued invoices only.** Future ones (not created or not issued) show greyed out. How the job is invoiced (deposit, amounts, parts) can be changed there.
3. **Overdue client invoices becomes "Overdue Invoices"**, a report. **Bank feeds merges into it**: payments are reconciled there. Typing an amount suggests invoices that match it; picking one asks for confirmation.
4. **Access stays as it is:** `accounts.view` sees the job tab, `invoices.edit` changes the split. Design / PM still does not see it.
5. **Overdue Invoices uses layout B**: report left, payments right.
6. **Chasing stays on Overdue Invoices**: Contacted today, the reminder queue, follow-up and reminder settings. (Remind also stays on the Overdue lane's cards, as now.)
7. **A part typed in dollars keeps that amount** when the job value changes; the others share the rest. If the value can't cover it, the split is flagged and nothing more is issued from it until fixed.

## Also built, as shown in the mockups Todd approved

- Moving from the old Overdue page to Invoices: the invoice table (as "All invoices"), New invoice, Add extra and the full invoice dialog (edit, void, waive, MYOB, Mark paid by hand).
- Sent and overdue cards gain Resend and Open.
- The split takes dollars as well as %.
- Suggestions cover every issued invoice still owing, overdue or not. Exact amounts first, then possible part payments. Split over several invoices, Save and match later, Not a client payment, Edit, Remove and Undo all stay.

## Build notes

- **Dollar parts:** a % holds 2 decimals, so $5,000 of $48,250 can't be exact as a %. Store optional fixed `cents` on the part in `jobs.invoice_split` (JSON, so no migration) and have `invoicesplit.centsFor` use it; the % parts share what is left in proportion, the last of them taking the rounding. An issued part keeps its issued amount, and the last % part is the job value less what is issued and what the others will be (Todd, 2026-12-20).
- **Suggest before saving:** `bankpayments.suggestions` needs a saved payment today. Add a route taking amount and reference, sharing the same ranking, and one that creates and reconciles in a single transaction, so a refused match leaves no stray payment. Keep the duplicate warning.
- **Links to move:** `/accounts.html?invoice=` and `?filter=` go to `/invoices.html` (`?view=overdue` stays), and that page does not read `?invoice=` today although `lib/invoices.js:309` already links to it. Sources: `mywork`, `routines`, `invoiceemail`, `invoicereminders`, `planner/auto`, `roundup`, `invoices`, `invoice.html/js`, `job.js`, `shell.js`. Old links and `/bankfeeds.html` (with its `?invoice=`) must redirect, because notifications already stored hold them.
- **Access on merge:** `/bankfeeds.html` needs `invoices.edit`, `/accounts.html` only `accounts.view`. View-only users get the report without the payment form.
- **Wording:** `job.js` 733 and 851 say "Held up"; the lane is now Not raised or To send. `lib/invoices.js` 164 and 801 say "Bank feeds".
- **Tests that pin old names:** `smoke-m20-recurring`, `smoke-invoice-lanes`, `smoke-m7-auto`, `smoke-m2-notify`, `smoke-m9-suppliers`.

## Keep

Decisions of 2026-12-06 and 2026-12-16 (`invoices-tab-plan.md`, `invoice-lanes-plan.md`): sending moves the job on; lanes of job cards; sending takes two steps; jobs without a value stay in the lanes. Test sends on made-up data only: the live app emails for real.
