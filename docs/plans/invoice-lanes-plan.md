# Invoice lanes, bank feeds and the new invoice PDF: plan

Status: **released 2026-12-16 as 0.2.49 (migration 086).** API: `invoice-lanes-contracts.md`.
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

## 3. Before the first real invoice (told Todd 2026-12-17, his to do)

Business details, bank details and the logo are in. Still to check on the live app:

- The terms wording says 7 days, but Default days to pay is 10 (Users > Business details).
- The first number will be JRI027001; prefix and number lock at the first issue.
- Some clients are short codes (THC, BPM, LP, HH): "Bill to" needs the full name or ABN at $1,000 or more.
- The address has no state. The wording mentions Terms & Conditions, but Terms reference is blank.
- MYOB catch-up, 156 lines (38 ready, 32 never raised, 86 with no value). "No invoice needed" first for Bins, Tip Run and the like. **Send nothing until it is done.**
- Not tested: printing on paper, and the description line from a Joinr snapshot (job 20 had none: `quoteDescription` was null).

## 4. Not in this build

A live bank connection or bank file import, and any MYOB connection.

## 5. Clearing the sample picture

Done 2026-12-17: history rewritten and force-pushed (history file). Left: Todd sends `review/github-support/request.txt` so GitHub clears the old direct links; when they reply, check `raw.githubusercontent.com` for the old commit returns 404. Then ask him whether to keep the backup, which still holds the picture.
