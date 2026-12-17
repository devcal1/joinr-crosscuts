# How to: Bank feeds

Bank feeds is where you record the money that has come into the bank and match it to the invoices it paid. It is under **Accounts > Bank feeds**. You need permission to edit invoices to use it.

Crosscuts is **not connected to the bank**. You type each payment in by hand, from the bank statement or the bank's website.

## Add a payment

1. At the top, check the **Date received** (the day the money arrived).
2. Type the **Amount**. Typing `1,234.50`, `$1234.5` or `1234` all work. If Crosscuts cannot tell what you meant (for example `1.234`), it refuses and asks again. It never guesses.
3. Type the **Bank reference** exactly as the bank shows it. Crosscuts reads it to suggest the invoice.
4. Press **Enter** (or Add). The cursor goes back to the Amount box and the date stays, so you can type the next one straight away.

The payment appears under **To match**.

If a payment with the same date, amount and reference is already there, Crosscuts asks before adding it again. Press Cancel if you typed it twice, or OK if the client really did pay twice.

## Match a payment to its invoices

1. Under **To match**, click a payment.
2. The right side shows suggested invoices, best first, each with the reason in words (for example "Invoice number CC-0007 is in the reference" or "Matches the amount exactly").
3. If the payment paid several invoices that are named in the reference, a **Several invoices at once** box appears. Click **Use these** to tick them all.
4. Otherwise tick the invoice (or invoices) it paid. Use the search box to find any other invoice that is still owing, by number, job or client.
5. Each ticked invoice has an amount box. It starts at the smaller of what the invoice owes and what is left of the payment. Change it to part pay an invoice.
6. Watch **Payment**, **Applied** and **Left over**. **Reconcile** switches on only when Left over is exactly $0.00. If it is off, the line under the totals says why.
7. Under the totals Crosscuts lists which invoices will be **paid in full** and which will be **part paid** and how much will still be owing. Press **Reconcile**.

An invoice cannot be given more than it owes. A payment may be dated before the invoice was issued.

## Part payments

If a payment is less than the invoice, lower the amount on that invoice and reconcile. The invoice stays unpaid, and shows what has been paid and what is still owing. When the rest arrives, match it the same way. The invoice becomes paid when the money matched to it reaches its total.

## Not a client payment

Money that is not from a client (a refund, a transfer between your own accounts) is set aside with **Not a client payment**. It moves to the **Not client payments** list. If that was a mistake, open it there and press **Put back**.

## Fix or remove a payment

- **Edit** changes the date, amount, reference or note. **Remove** deletes a payment typed by mistake (it asks first).
- Both work only while a payment is not matched. To change a matched payment, undo it first.

## Undo a match

Open the payment under **Matched** and press **Undo**. It asks first and tells you what will go back. The payment returns to To match, and each invoice goes back to what it was before (unpaid, or part paid if other payments are still matched to it). An invoice with money matched to it cannot be marked unpaid, voided or marked paid by hand until you undo the payment here.

## If someone else changes something at the same time

If another person matches or changes the same payment while you have it open, Crosscuts shows its own message and reloads the page so you see what is there now. Nothing is lost: pick the payment again and carry on.

## From the Invoices page

An invoice's link to Bank feeds opens this page with that invoice shown at the top. Pick a payment and that invoice is first in the list.
