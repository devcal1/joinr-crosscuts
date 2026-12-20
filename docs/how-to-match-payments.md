# How to: match payments to invoices

**Accounts > Invoices > Payments and overdue** has the report of late invoices on the left, and the payments on the right. This is where you record the money that has come into the bank and match it to the invoices it paid. (It was the Overdue Invoices page until 0.2.61, and Bank feeds before 0.2.59.) The tab shows how many payments are still **to match**. You need permission to edit invoices to see the payments side.

Crosscuts is **not connected to the bank**. You type each payment in by hand, from the bank statement or the bank's website.

## Type a payment and match it

1. Check the **Date received** (the day the money arrived).
2. Type the **Amount**. `1,234.50`, `$1234.5` and `1234` all work. If Crosscuts cannot tell what you meant (for example `1.234`), it asks again. It never guesses.
3. Invoices that owe exactly that amount show straight away, overdue or not. Typing the **Bank reference** as the bank shows it helps when two invoices owe the same.
4. Press **Select** on the right one. Crosscuts shows the payment, the invoice, and whether it will be paid in full or part paid.
5. Press **Confirm match**. Nothing is saved before that.

If no invoice owes exactly that amount, Crosscuts says so and lists invoices it could be a part payment of.

- **Split over several invoices** saves the payment and opens it so you can tick each invoice it paid (see below).
- **Save, match later** saves it under **To match**.

If a payment with the same date, amount and reference is already there, Crosscuts asks before adding it again.

## Match one payment to several invoices

1. Under **To match**, open a payment.
2. Crosscuts shows suggested invoices, best first, each with the reason in words (for example "Invoice number CC-0007 is in the reference" or "Matches the amount exactly").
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

**Match payment** on an invoice opens this view with that invoice named at the top and its amount filled in. Change the amount if the client paid something different.
