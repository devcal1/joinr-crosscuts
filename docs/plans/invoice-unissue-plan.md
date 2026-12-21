# Un-issue an invoice (0.2.66)

Todd, 2026-12-21: "When an invoice has been issued, you cannot edit it. I should be able to 'un-issue' an invoice in case it was incorrect."

## Decisions (Todd, 2026-12-21)

1. **Which:** an issued invoice, **sent or not**, with **nothing paid** (no paid date, no bank payments, not part paid, not void or waived, not a MYOB catch-up row).
2. **Number:** it **keeps its number**. Issuing it again reuses that number, so there is no gap and it matches what the client and MYOB have.
3. **Job stage:** left as it is. Sending the corrected one again doesn't move the job a second time.
4. **MYOB:** a ticked "Entered in MYOB" is cleared, with "Fix CC-0042 in MYOB too."

## What gets built

- **Un-issue…** in the invoice window (Accounts > Invoices, Open), `invoices.edit`, with a confirm saying what happens (and, if it was sent, "The client has the old copy: re-send the corrected one"). Server: `POST /api/invoices/:id/unissue`, re-checking everything in one transaction.
- The invoice goes back to **due** (draft), editable like any draft: lines, amounts, bill-to, dates. Its frozen snapshot (contract value, invoiced before, quote description) is worked out again when it is issued.
- **Issue** on an un-issued invoice keeps its number instead of taking the next one. The due date: kept if it was typed, else worked out afresh.
- Sent history, emails, contacts and reminders stay with the invoice. No reminder or overdue alert goes out while it is a draft. After re-issuing, **Re-send** sends the corrected one.
- Lanes and lists show it as a draft with its number and a small "Un-issued, was sent 21 Dec" note until it is issued again.
- Audited (`invoice.unissue`, with everything that was cleared). No migration if existing columns cover it; otherwise stop and report.
