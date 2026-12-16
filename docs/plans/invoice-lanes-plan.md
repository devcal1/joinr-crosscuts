# Invoice lanes, bank feeds and the new invoice PDF: plan

Status: **design chosen by Todd 2026-12-16; build not started, waiting for his OK.** Next version 0.2.49, next migration 086.
Mockups (local, untracked: they carry real client names, so never commit them): `review/invoice-cards/`, `review/invoice-pdf/`.

## 1. Decisions (Todd, 2026-12-16)

1. **Invoices page: layout B, lanes.** Not raised / To send / Sent, waiting / Overdue. Replaces the priority groups of 2026-12-06. Sending still moves the stage; split bar and settings stay.
2. **Jobs with no value stay in the lanes**, as "Needs value" cards (not a separate list).
3. **Invoice PDF: design C, payment first**, in the look of the Joinr quote (teal bars, Inter, grey money card).
4. **Contact on invoices: the accounts@ address.**
5. **Crosscuts makes and sends invoices**; they are typed into MYOB for the books (as before).
6. **One catch-up screen** for invoices MYOB already dealt with: Already paid / Sent and unpaid (MYOB number, date) / Not sent yet.
7. **Bank feeds** is open to anyone with `invoices.edit`. No new key.
8. **Each part payment is kept on its own date.** Correction: BAS sales have been typed by hand since 2026-10-16 and do not read invoices, so BAS is untouched by this build. A "client payments received" figure beside the hand-typed one is possible later, only if Todd asks.
9. **Remove `m2-sample-invoice.png`** (it shows real bank details) from the repo and its history. See section 5.

## 2. Build

**Step 1, fixes and data (migration 086, additive).**
- Bug: `lib/joblink.js linkToQuote` saves `value_cents` and then calls `intake.linkTx`, which no longer sees the value as changed, so `onValueSet` never runs and waiting invoices stay `pending`. Call it on both paths. Found by reading the code; write a failing smoke check first.
- Existing stuck rows: `pending` deposit, progress and final invoices on jobs that have a value become `due`. This changes live rows, so it needs Todd's OK before release.
- New `bank_payments` (date, amount, reference, note, state, soft delete) and `bank_allocations` (payment, invoice, cents). An invoice is `paid` when its allocations reach its total; its paid date is the last payment's date. Undo reverses it. Mark paid by hand stays.
- New invoice fields: origin (Crosscuts or MYOB), client PO. Frozen quote description at issue.

**Step 2, lanes page.** A card sits in the lane of its most urgent invoice. "Not raised" means the job passed the part's ready stage with no invoice (the current queue hides these). Needs value cards go in Not raised, with Set value and No invoice needed (waive, can be undone).

**Step 3, catch-up screen.** Lists every ready, never raised and stuck part. A MYOB number is stored as typed and does not use up the CC- series. Recording here never emails a client or moves a job's stage.

**Step 4, bank feeds page.** Accounts > Bank feeds: type a payment, ranked suggestions with the reason, one payment across several invoices, part payments, Not a client payment, Undo. Default for money left over: the payment stays in To match until all of it is applied.

**Step 5, invoice PDF.** Design C in `invoice.*`, through the existing PDF path. An invoice already issued keeps its figures. Long invoices get a proper second page.

**Step 6, settings.** New: client PO (per job), document logo, accounts contact. Optional: PayID, website, terms reference, late payment wording, client note.

Other places that read paid or unpaid must follow part payments: `followup.js`, `invoicereminders.js`, `dashboarddone.js`, `jobclose.js`, `invoicequeue.js`, `jobmerge.js`.

## 3. Needed from Todd before the first real invoice

Business details (all blank live, and Issue refuses without trading name, ABN and address), bank account name, BSB and number, terms wording, and the logo file used on quotes. Bank details are typed into live Settings, never into this repo.

## 4. Not in this build

A live bank connection or bank file import, and any MYOB connection.

## 5. Clearing the sample picture

Only this one file holds the details; no text in the repo or its history does. It was added in `7311691` and is on public `main`.

1. Done locally 2026-12-16: the file is deleted. On its own this does not clear the history.
2. With Todd's OK: full backup clone, then `git filter-repo --invert-paths --path docs/plans/m2-sample-invoice.png` in a fresh clone.
3. With Todd's separate OK: force-push `main`. Every commit id from `7311691` on changes, so ids in the docs and the `sha-` image tags stop matching. Published images keep working. Old worktree branches must be removed or rebuilt, or they bring the file back.
4. Ask GitHub Support to purge cached copies; until then the old commit can still open by its id. Anyone who already copied it keeps it. There were no forks on 2026-12-16.
