# One place for invoices (not planned yet; notes for the next session)

Todd, 2026-12-20: "We now need to clean up how invoices are displayed in Projects etc so we have only one source of truth for creating invoices." Nothing is decided or built. Start by agreeing what he wants, one question at a time, then mockups, then a plan, then build.

## Where invoices are today (read from the code 2026-12-20, not yet checked on screen)

The data already has one source: the `invoices` table and `lib/invoices.js`. The doubling up is in the pages.

**Rows are made in five ways**
1. Automatically, as a job's split parts fall due (`lib/invoices.js`).
2. **Raise** on a card in Accounts > Invoices (`invoices.js`, `POST /api/invoices/raise`).
3. The new invoice dialog on Overdue client invoices (`accounts.js` about line 1071, `POST /api/invoices`; also extras).
4. MYOB catch-up (`lib/invoicelanes.js`, `POST /api/invoices/catch-up`).
5. The replacement made when an invoice is voided (`lib/invoices.js`).

**Pages that show or change them**

| Page | What it does |
|---|---|
| Accounts > Invoices (`invoices.html`) | The four lanes: raise, issue, send, mark sent, paid, split, no invoice needed |
| Overdue client invoices (`accounts.html`) | Table, new invoice, and the full invoice dialog: edit, issue, sent, paid, void, waive, MYOB |
| Job page, Invoices tab (`job.html`, `job.js` 604 to 690) | The split bar (editable) and a table; each row opens the dialog on `accounts.html?invoice=` |
| The invoice (`invoice.html`) | The client's copy, with Send |
| Bank feeds (`bankfeeds.html`) | Matches payments |
| Dashboard (`index.js`) | Paid and its undo |
| Pipeline and job page stage moves | "The invoice hasn't been sent. Move anyway?" |

**Seen on the way**
- The split can be changed in two places: the job page and the Invoices page.
- The job page's stage warnings still say "Accounts > Invoices, Held up" (`job.js` about 733 and 851). The lanes that replaced it in 0.2.49 are Not raised, To send, Sent and waiting, Overdue.
- A job row opens the dialog on Overdue client invoices, not the Invoices page.

## Questions for Todd (one at a time)

1. Which pages or wording confuse him or the team? Which page should be the only place to make an invoice? (Suggested: Accounts > Invoices.)
2. On a job, should Invoices be read only with a link to that job on the Invoices page, or keep some buttons?
3. Where do extras (variations) get made, and can a project manager ask for one?
4. Should Overdue client invoices stay as its own page, or become part of the Overdue lane?
5. Where is the split changed?

## Keep

Decisions of 2026-12-06 and 2026-12-16 (`invoices-tab-plan.md`, `invoice-lanes-plan.md`): sending moves the job on; lanes of job cards; sending takes two steps; jobs without a value stay in the lanes. `accounts.view` sees, `invoices.edit` changes. Demo data: `.dev/inv-demo` (3262); check it boots on migration 090 first.
