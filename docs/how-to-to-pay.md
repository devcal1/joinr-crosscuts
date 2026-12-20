# How to keep the bills to pay

For Accounts and the admins. Added in 0.2.7 (`docs/plans/m28-contracts.md` section 2). There is no separate To pay page: everything to pay is on **Accounts > Supplier accounts**, in the same three months side by side.

## Accounts prepares

- **Supplier accounts** are listed first in each month, as before (statement, total, reconciled, MYOB).
- **Individual invoices** are listed below them: one-off bills from someone who isn't a supplier account. Click **Add** under the month, give the payee, what it is for, the amount (leave it empty if it isn't known yet: it shows as Missing), the due date and the month. Click the payee to change it, attach the invoice file, tick Entered in MYOB, or remove it.
- Tick **REC** (Reconciled) on an individual invoice once it is reconciled, the same as on a supplier statement. It asks first. It prints with the month. A repeating invoice starts unticked each time. Entered in MYOB now shows only in the popup (click the payee).
- If a payee turns out to be regular, open it and click **Make a supplier account**: they go on the Monthly suppliers list from this month (or the invoice's month, if later), and the invoice moves up into their line for that month: its amount, Reconciled and Paid ticks and its file, with the description, due date and paid date in the line's note.
- A month that hasn't started opens minimised, but its unpaid repeating invoices are listed on the small tile, with the amount and due date.
- **Left to pay** for each month includes the individual invoices, and so does the count of missing figures. **Print** prints the month with both lists.

## Admin pays

Only admins tick **Paid**, on a supplier line or an individual invoice. Everyone else sees the box but can't change it. The Dashboard shows admins "To pay this month: N, $X" in **Waiting on you**, with any lines that have no figure yet counted separately, for example "(2 without a figure)".

Admin accounts (BAS, Workcover, insurance payments) is unchanged.
