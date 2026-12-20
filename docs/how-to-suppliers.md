# How to do supplier accounts in Crosscuts

For Todd and the accounts team. **Supplier accounts** is the monthly checklist of supplier statements (the old paper "Suppliers" form): for each supplier, whether this month's statement is in, its total, whether it's reconciled and paid, and the statement itself.

Anyone with Accounts access can see it. Changing lines, attaching statements and managing suppliers need the Accounts edit access (the same as invoicing).

Open **Accounts**, then **Supplier accounts**. It shows three months side by side: last month, **this month** in the middle (outlined) and next month. **Previous** and **Next** move all three by a month, from June 2023 to three years ahead; **This month** comes back.

## Monthly suppliers: the list every month starts with

**Monthly suppliers** (top right, beside Print) is the list of suppliers every month starts with, A to Z.
- Type a name and press **Add** to put a new supplier on the list.
- **Rename** changes a name everywhere, past months included.
- **Remove** takes a supplier off the list. **Undo** (before you save) changes your mind.
- **Not on the list** shows suppliers used before and one-offs, with the last month they were in. **Add to list** puts one back.
- Nothing changes until you press **Save**. **Cancel** leaves without saving.

A change to the list applies from **this month on**. Last month and earlier stay exactly as they were, so a supplier added today doesn't appear in last month, and one removed today stays on the months it was in. If its line this month already has something saved (a statement, a total, a note), that line stays this month too.

Suppliers are never deleted, so their history stays.

## One month only

- **Add to <month>** (under each month's list) adds a supplier to that month only: pick one used before, or type a new name. A supplier added this way is marked **ONE-OFF**. It doesn't go on the monthly list; to have it every month, add it in Monthly suppliers.
- **Remove from <month>**: open the supplier's name and choose **Remove from <month>** to take its line off that month only. The line is kept, hidden, and **Undo** (in the month's status line, straight after) puts it back as it was. Only admins can remove a line ticked **Paid**, and they're warned first: its payment comes out of that month's total too.

## Months that haven't started

Next month and later say **Not started** under Left to pay. They show the monthly list as it is now, and nothing counts as missing until the month starts. They open **minimised**, with Left to pay and any repeating invoice still to pay on show. Press **Expand** to fill in a statement that arrives early. Once something is entered in the month it opens in full. If you press Minimise or Expand yourself, that month stays the way you left it on that computer.

## Each month

Each supplier has one line. Changes save by themselves, line by line, as you go (a choice saves at once, typing saves when you leave the box); the line says when it's saved.

1. **Statement:** choose **Have statement**, **Waiting** or **N/A**. Every line starts as Waiting.
2. **Total:** type the statement's total in dollars (`1234.50` or `1,234.50`; a credit can be negative).
3. **Reconciled** (headed REC) and **Paid:** tick each as it's done. (There is no MYOB tick here any more; ticks already saved are kept but not shown.)
4. **Note:** anything worth remembering.
5. **Statement file:** **Attach** the statement (a PDF, or a JPEG or PNG photo). The file's name then links to it; **Replace** swaps it and **Remove** takes it off. One file per supplier per month.

**Left to pay** at the top of each month counts it: what's left to pay, how many lines are missing a total ("4 missing — total not final"), how many have a statement, are waiting or are N/A, the sum of the totals (N/A lines are not counted in it, and are greyed out like Paid ones), and how many are paid.

- A box outlined in orange wasn't saved; the reason shows beside the line. Fix it and it saves.
- If someone else changed the same line meanwhile, the line says so: press **Reload** to see what they saved, then make your change again.

## Prints

- **Print** prints the month's list (state, total, ticks and notes) with its counts and the sum.
- **Print blank form** prints the paper form to fill in by hand: the suppliers listed this month, then five blank rows.

Choose Save as PDF in the print dialog to keep a copy.

## The Friday round-up

If any statements for last month are still **Waiting**, the Friday round-up says so ("3 supplier statements still waiting for September"). When that's the only thing in it, its link opens this page on that month. Set the line to Have statement or N/A and it drops out of the next round-up.

## BAS, Workcover and insurance

There is no separate Admin accounts page any more: those accounts were moved into Supplier accounts (October 2026) and are listed with the suppliers. Keep them on the monthly list like any supplier.

## Individual invoices and Paid (0.2.7)

One-off bills (not supplier accounts) are listed under the supplier accounts in each month as **Individual invoices**, and only admins tick **Paid** on Supplier accounts. **Make a supplier account** on an individual invoice puts that payee on the monthly list (from this month, or the invoice's month if that's later) and moves the invoice, with its file, into the supplier's line for the invoice's month. See [how-to-to-pay.md](how-to-to-pay.md).
