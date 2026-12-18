# Invoice lanes and bank feeds: server contracts (0.2.49)

For the people building the pages. The server side is built and tested; the plan is `invoice-lanes-plan.md`. All money is whole **cents**, all dates `YYYY-MM-DD` (Sydney). Errors are `{"error": "plain sentence"}` with 400 (bad input), 403, 404 or 409 (a rule refuses it). Names below are made up.

Access: **read = `accounts.view`, write = `invoices.edit`** for everything here. No new key.

## 1. Invoice figures (everywhere an invoice is shown)

Every invoice object (`GET /api/invoices/:id`, `/job/:jobId`, `/overdue`, POST/PATCH results) and the table cells now carry:

- `paidCents`, `balanceCents`: for `issued` the allocated bank payments and what is left; for `paid` the whole total and 0; for `pending`/`due` 0 and the amount; `void`/`waived` 0 and 0. **Show and total the balance, not the total, for what is owing.**
- `origin`: `"crosscuts"` or `"myob"` (a MYOB invoice has no PDF here, cannot be emailed, and gets no reminders).
- `clientPo`, `quoteDescription`: frozen at issue (a draft shows what it would print now).

`GET /api/invoices/:id` also returns `schedule` (the whole payment schedule) and `payments`:

```json
{
  "invoice": { "id": 41, "number": "CC-0007", "status": "issued", "totalCents": 100000, "paidCents": 40000, "balanceCents": 60000, "origin": "crosscuts", "clientPo": "PO-1234", "quoteDescription": "Kitchen and pantry fit-out", "...": "..." },
  "business": { "tradingName": "Example Joinery", "accountsName": "Accounts Team", "accountsEmail": "accounts@example.test", "accountsPhone": "0200 000 111", "payId": "pay@example.test", "website": "example.test", "termsRef": "Terms v2", "lateWording": "Late payments may be charged interest.", "...": "..." },
  "contract": { "valueCents": 1000000, "invoicedToDateCents": 0 },
  "schedule": [
    { "partNo": 1, "label": "Deposit", "pct": 10, "cents": 100000, "state": "issued", "number": "CC-0007", "issueDate": "2026-12-01", "dueDate": "2026-12-11", "paidDate": null, "paidCents": 40000, "invoiceId": 41, "current": true },
    { "partNo": 2, "label": "Progress payment", "pct": 50, "cents": 500000, "state": "later", "number": null, "issueDate": null, "dueDate": null, "paidDate": null, "paidCents": 0, "invoiceId": null, "current": false }
  ],
  "payments": [ { "paymentId": 5, "paidDate": "2026-11-26", "reference": "Smith deposit", "cents": 40000 } ]
}
```

- `schedule` is `null` for an extra. `state` is the part's invoice status (`pending`, `due`, `issued`, `paid`, `waived`) or `later` (no invoice yet). `cents` is the part's own invoice total once it has one; otherwise it comes from the job value **frozen on this invoice at issue**, so a printed invoice's schedule does not move when the job value changes. Only paid state and the other parts' states/numbers can change later.
- `business`: `contactName/Email/Phone` are as typed (for the settings form); `accountsName/Email/Phone` are what to print (the email and phone fall back to the business email and phone). `payId`, `website`, `termsRef`, `lateWording` may be null: leave the line out.
- The PDF page gets the same `schedule` embedded (`window.__INVOICE_DATA__.schedule`).

## 2. Lanes: `GET /api/invoices/lanes`

```json
{
  "today": "2026-12-16",
  "lanes": ["not_raised", "to_send", "sent", "overdue", "none", "paid"],
  "totals": { "not_raised": {"count": 3, "cents": 1600003}, "to_send": {"count": 2, "cents": 140000}, "sent": {"count": 1, "cents": 50000}, "overdue": {"count": 1, "cents": 25000}, "none": {"count": 4, "cents": 0}, "paid": {"count": 2, "cents": 300000} },
  "jobs": [
    {
      "job": { "id": 23, "name": "Smith kitchen", "clientName": "A. Smith", "jobNumber": "JRQ1234", "quoteNumber": "JRQ1234", "stage": "won", "valueCents": 1000000, "clientPo": null, "noInvoice": false, "noInvoiceAt": null },
      "lane": "to_send",
      "laneCents": 100000,
      "parts": [
        { "partNo": 1, "label": "Deposit", "pct": 10, "kind": "deposit", "readyStage": "won", "next": "projects",
          "state": "ready", "cents": 100000, "paidCents": 0, "balanceCents": 100000,
          "invoiceId": 41, "origin": "crosscuts", "number": null, "issueDate": null, "sentDate": null, "dueDate": null, "paidDate": null },
        { "partNo": 2, "state": "later", "cents": 500000, "invoiceId": null, "...": "..." }
      ],
      "extras": [ { "invoiceId": 50, "state": "later", "description": "Extra shelf", "cents": 5000, "...": "..." } ]
    }
  ]
}
```

Part `state`:

| state | meaning |
|---|---|
| `later` | the job has not reached the part's ready stage and nothing is raised |
| `not_raised` | the job is at or past the ready stage, has a value, and no live invoice exists |
| `needs_value` | the same but the job has no value (a pending invoice, or none yet); `cents` is `null` |
| `ready` | an invoice is due, or issued but not yet sent: the next step is Issue or Send |
| `sent` | issued and sent, not past its due date |
| `overdue` | issued, sent, past its due date |
| `paid` | paid in full |
| `waived` | set aside (No invoice needed, or waived by hand) |

- `lane` is the most urgent part (extras count too): **overdue, then to_send (any `ready`), then not_raised (any `not_raised` or `needs_value`), then sent**; a job whose parts are all `paid` or `waived` (at least one paid) is `paid`; anything else `none`. `laneCents` adds up the parts that put it there (the balance for sent and overdue). `totals[lane].cents` adds the `laneCents`.
- An extra that is still waiting for the job to complete has state `later`.
- `canRemind` (0.2.55): each `overdue` part and extra carries `canRemind`, true when a person may send its reminder by hand now. It is the same rule as `manualAllowed` on `GET /api/invoices/:id/reminders` (issued here, not in MYOB, sent, overdue, last email not bounced; a pause, the mode and whether email is set up don't change it). **Only for callers with `invoices.edit`**; for anyone else, and on parts that aren't overdue, the key is absent. The page shows Remind from it and loads the invoice only on the click; the server checks again on send.
- `GET /api/invoices/:id/reminders` also returns `manualReason` (0.2.55): why it can't be sent by hand, as a sentence, or null.
- One entry per job. Lost and archived jobs appear only while a part is `sent` or `overdue`. Jobs are sorted lane by lane in the order above, overdue oldest due date first, then by name. Show `paidCents`/`balanceCents` on part-paid cards.
- `GET /api/invoices/queue` still works (other pages use it); its `awaiting` items now also carry `paidCents`, `balanceCents`, `origin`, and `totals.awaiting.cents` is what is owing.

## 3. Raise a part: `POST /api/invoices/raise`

Body `{"jobId": 23, "partNo": 2}`. Creates the part's invoice as a normal due invoice (or pending when the job has no value). Works for any part with no live invoice, ready or not. **Idempotent**: if it already has one, returns it untouched.

`201 {"raised": true, "invoice": {...}}` or `200 {"raised": false, "invoice": {...}}`. 400 for a part number the job's split does not have; 404 no such job; 409 if the job is No invoice needed, lost or archived.

## 4. No invoice needed

- `POST /api/invoices/job/:jobId/no-invoice` (no body): waives the job's pending and due invoices (parts and extras), marks the job, and stops anything more being raised. 409 if anything is issued or paid. Marking twice is fine. Returns `{"jobId": 23, "noInvoice": true}`.
- `POST /api/invoices/job/:jobId/no-invoice/undo`: each invoice it waived goes back to exactly what it was (pending or due), the mark clears, and parts the stage calls for are raised. Returns `{"jobId": 23, "noInvoice": false}`.
- While marked: raise, catch-up, `POST /api/invoices` and job merge-in (when the other job has invoices) are refused with 409. A part with no invoice shows `waived` in the lanes.

## 5. Catch-up (invoices MYOB already dealt with)

`GET /api/invoices/catch-up` lists every part MYOB may already have dealt with: never raised (`not_raised`), waiting for a value (`needs_value`), or raised here and due but not issued (`ready`, with its `invoiceId`). Once issued in Crosscuts a part is not listed. No-invoice, lost and archived jobs are left out.

```json
{ "parts": [ { "job": { "id": 31, "name": "Jones vanity", "clientName": "B. Jones", "jobNumber": "J-0031", "stage": "complete", "valueCents": 1000003 },
               "partNo": 2, "label": "Progress payment", "pct": 50, "readyStage": "ordering", "state": "not_raised", "suggestedCents": 500002, "invoiceId": null } ] }
```

`POST /api/invoices/catch-up` records one part. `jobId`, `partNo` and `as` are always needed:

| `as` | also send | result |
|---|---|---|
| `paid` | `issueDate`, `paidDate`, `amountCents`, optional `number` | status `paid` |
| `sent` | `number`, `issueDate`, `dueDate`, `amountCents` | status `issued`, sent on the issue date (so it can go overdue) |
| `not_sent` | nothing | raises the part as a normal due invoice (if it has none) |

Returns `201 {"raised": bool, "invoice": {...}}`. A MYOB row has `origin: "myob"`, keeps the number as typed, **does not use the CC- series**, needs no business details, **emails no one, never moves the job's stage**, has no PDF (`GET /:id/pdf` is 409), cannot be emailed or sent reminders (409) and is left out of the automatic reminders. A part whose invoice is already due or pending is converted in place (same id); a part with an issued, paid or waived invoice is 409. Dates may not be in the future; `dueDate` not before `issueDate`; `amountCents` more than 0. A number already used (any letter case) is **409** "The number X is already used (invoice #12)".

Undo a wrong entry: `POST /api/invoices/:id/undo-catch-up` (MYOB invoices only). Deletes it, so the part is not raised again and the number can be typed again. 409 once bank payments are against it or it has follow-up history.

## 6. Bank feeds: `/api/bank-payments`

A payment object:

```json
{ "id": 5, "paidDate": "2026-11-26", "amountCents": 160000, "reference": "CC-0007 and CC-0008 Smith", "note": "", "state": "matched",
  "allocatedCents": 160000, "unallocatedCents": 0,
  "allocations": [ { "id": 9, "invoiceId": 41, "number": "CC-0007", "origin": "crosscuts", "cents": 100000, "jobId": 23, "jobName": "Smith kitchen", "clientName": "A. Smith" } ],
  "createdBy": 3, "createdAt": "2026-11-27T01:00:00.000Z", "updatedAt": "2026-11-27T01:00:00.000Z" }
```

`state`: `open` (To match), `matched`, `not_client` (not a client payment).

| call | rule |
|---|---|
| `GET /api/bank-payments?state=open\|matched\|not_client\|all` | `{"payments": [...], "counts": {"open": 2, "matched": 5, "notClient": 1}}`, newest payment date first; removed payments never appear |
| `POST /api/bank-payments` `{paidDate, amountCents, reference, note}` | 201 the payment. `paidDate` may not be in the future (400); `amountCents` a whole number above 0. The same date, amount and reference (case and spaces aside) as a payment already there is 409 `{error, needsConfirm: "duplicate", payment}` until sent with `confirmDuplicate: true` |
| `PATCH /api/bank-payments/:id` any of the four fields | only while unallocated; matched is 409 "Undo it first" |
| `DELETE /api/bank-payments/:id` | soft remove, only while unallocated |
| `POST /api/bank-payments/:id/not-client` `{"notClient": true\|false}` | sets aside / puts back to open; 409 when matched |
| `POST /api/bank-payments/:id/reconcile` `{"allocations": [{"invoiceId": 41, "cents": 100000}, ...]}` | see below |
| `POST /api/bank-payments/:id/undo` | matched only; takes every allocation away |
| `GET /api/bank-payments/:id/suggestions` | open payments only (409 otherwise) |

**Reconcile rules** (all in one transaction, all or nothing): the allocations add up to the payment **exactly** (400 "…must match exactly"); each invoice appears once; each `cents` is above 0 and **no more than that invoice's balance** (409 "Invoice CC-0007 only owes $600.00…"); only **issued** invoices (409 for due, paid, void); the payment must be `open`. A payment dated **before the invoice's issue date is fine** (MYOB catch-up, deposits). So a payment is never left partly applied, and part payments come from allocating less than an invoice's balance.

When allocations reach an invoice's total it becomes `paid` with `paidDate` = **the latest allocated payment's date**. Otherwise it stays `issued`, with `paidCents` and `balanceCents` showing the part payment. **Undo** recomputes from what is left, so the invoice goes back exactly (status, paid date, balance), whatever order payments were matched or undone in.

While any allocation exists on an invoice: Mark unpaid, Void and Mark paid by hand are refused with 409 "…Undo the payment in Bank feeds first" (Mark paid says to match the rest in Bank feeds). Mark paid and unpaid by hand work as before when there are no allocations.

**Suggestions** (matching lives on the server):

```json
{ "paymentId": 5,
  "suggestions": [ { "invoiceId": 41, "number": "CC-0007", "origin": "crosscuts", "jobId": 23, "jobName": "Smith kitchen", "clientName": "A. Smith",
                     "totalCents": 100000, "paidCents": 0, "balanceCents": 100000, "dueDate": "2026-12-11",
                     "score": 165, "reasons": ["Invoice number CC-0007 is in the reference", "Matches the amount exactly"], "suggestedCents": 100000 } ],
  "combinations": [ { "invoiceIds": [41, 42], "numbers": ["CC-0007", "CC-0008"], "totalCents": 160000,
                      "reason": "CC-0007, CC-0008 are all in the reference and their balances add up to the payment" } ] }
```

Only issued invoices with something owing are candidates. Reasons, best first: invoice number in the reference (the whole number, or its digits as a whole number of 3+ digits), exact balance ("Matches the balance exactly" for a part-paid invoice, else "Matches the amount exactly"), invoice total, job name in the reference, client name in the reference, part of a combination. `suggestedCents` is the smaller of the balance and the payment. `combinations` lists sets of 2 or more invoices **named in the reference** whose balances add up to the payment (up to 5). Sorted by score, then oldest due date; at most 20.

Audit actions: `bank.payment_create`, `bank.payment_update`, `bank.payment_remove`, `bank.payment_not_client`, `bank.reconcile`, `bank.undo`, plus `invoice.paid` (with `viaPaymentId`) when an invoice changes state, `invoice.raise`, `invoice.catchup`, `invoice.catchup_undo`, `job.no_invoice`.

## 7. Jobs and settings

- `PATCH /api/job-records/:id {"clientPo": "PO-1234"}` (`jobs.edit`): the job's client PO; null or empty clears it. Jobs now also return `clientPo`, `noInvoiceAt`, `noInvoiceBy`. Issuing freezes the PO and the quote description (the Joinr snapshot's label, else its reference) on the invoice.
- `PUT /api/settings {"business": {...}}` (`users.admin`): new fields `contactName`, `contactEmail` (must look like an email), `contactPhone`, `payId`, `website`, `termsRef`, `lateWording`; null or empty clears them. They are returned by `GET /api/settings` under `business` as typed. The logo is not here (a file, later).

## 8. Where part payments are already followed (nothing to do in pages)

Table totals (`outstandingCents`, `overdueCents`) and cells (`paidCents`, `balanceCents`), the overdue list, the queue's awaiting totals, the Friday round-up's overdue amount, the reminder's `{amount}` (amount owing; `totalCents` and `balanceCents` on reminder rows), the job close preview ("part paid"), job merge (payments move with their invoice and are never dropped). Counts that were already by status (overdue, follow-up, to send) are unchanged: a part-paid invoice is still `issued`. BAS is untouched.
