# How to use job cards and supplier orders in Crosscuts

For Todd, Ordering and Projects. A **job card** is a job's order lines, the same lines as the job's **Orders & materials** tab, now with a **quantity** on each. The job's own lines reach the card from the **Send to order card** button on that tab, and lines still to order can be changed or taken off there. Since 0.2.44 a sent line's number is in the **Qty** column; lines sent before that may still have it in the Hardware text instead (see [how-to-orders-materials.md](how-to-orders-materials.md)). The **Orders** page shows one card per job that still has something to order or waiting to arrive. The **Supplier order** screen turns the lines still to order for one supplier into one order list, so you can place a single order and mark all of it ordered at once.

Who does what:
- **Seeing** cards and lines, and **printing**, needs `orders.view` (Ordering, and anyone else with Orders on their menu).
- **Adding items and editing lines** needs `orders.edit` (Ordering, Projects, admin). The same key adds, edits and deletes stock items.
- **Marking lines ordered** needs `orders.mark_ordered` (Ordering, admin).
- **Receiving** still happens on **Deliveries**, as before (see `how-to-receive-deliveries.md`).

## The Stock section

Above the job cards on **Orders** (Job cards tab) is the **Stock** section: **one stock order per calendar month**, with no job attached. It is for the hardware counted each fortnight on the Stock order page, plus anything people add by hand. Stock items never affect a job's materials or progress invoices.

- **Months.** Three month cards (last, this, next) with **Previous month** and **Next month**. Each card shows how many items are to order, ordered and received. Press one to open it. The month is kept in the address (`/orders.html?stock=2026-11`), so a link opens it.
- **The open month** shows one block per supplier. Each item has its name, quantity, ordered date and status. Items that came from a count carry a small **COUNT** mark; ordered items link to their PO. Items still to order are orange.
- **Finishing a count** adds its items here. The quantity is target less have less what is already ordered and not received (rule A in how-to-do-the-stocktake.md), so two counts in a month never order the same thing twice. A count can change an item that is still To order, and moves it to the current month. Items you add by hand are never changed by a count.
- **Add item** (anyone who can open Orders, which since 0.2.27 is every role): pick or type the supplier and the item (the stock list, past order lines and Supplier accounts names are offered; a new name is fine) and a quantity. Picking an item from the stock list links the line to it. Only this month and next month take new items.
- Each item shows **who added it and when**. On a shared login (the showroom device) that is the shared login's name.
- **Press an item** to change or delete it while it is To order: your own (items you added by hand), or any item for Ordering and admin. Only Ordering and admin can order items or **Undo** ordered (`orders.mark_ordered`). A received item must be undone on Deliveries first.
- **Print month** prints the month's stock order (black on white).
- **Order** on a supplier block opens **New supplier order** for that supplier with this month's stock items ticked.
- Unordered items stay in their month, orange, until ordered, deleted or picked up by the next count.

## Starting a card

1. On **Ordering**, then **Orders**, press **New job card**.
2. Pick the job. Add a row for each item: **Supplier**, **Hardware** (what it is) and **Qty**. Press **Add items rows** for more rows; the red **x** at the end of a row removes it.
3. Press save. Every row becomes an order line on the job, **To order**, and the card appears on the Orders page.

Every row needs a supplier, the hardware and a quantity. If a row is wrong, nothing is saved and the message names the row ("Row 3: ..."). A job that is archived can't take new items.

## Adding items to a card

Open the card and add more items the same way. They are ordinary order lines, so they show on the job's **Orders & materials** tab too. A line's quantity can be changed or cleared when you edit the line (it needs `orders.edit`). Lines made before 0.2.22 have no quantity; the quantity column is simply blank for them.

## Opening and printing a card

Open a card to see its lines: supplier, hardware, quantity, status (To order, Ordered, Received) and the ordered, expected and received dates. **Print card** opens a one-page A4 sheet in a new tab (black on white, with the letterhead) and the print dialog; cancelled lines are left out. Printing changes nothing.

## Ordering from a supplier

1. On **Orders**, press **New supplier order** and pick the **supplier**. Its lines still to order are listed, grouped by job, with how many there are. A **STOCK** group sits above the job groups with the supplier's stock items from every month (each item's month in muted type); a supplier with only stock to order is listed too, and the counts include stock. Every item starts **unticked** and the count reads "0 of N items". Changing the supplier unticks everything again.
2. **Tick** the items that are part of this order (the tick-all box ticks or unticks them all). **Print list** and **Mark N ordered** stay disabled until you tick at least one. Unticked lines stay To order.
3. Set the **order date** (today unless you placed the order earlier; not in the future). Optionally add an **expected date** and the supplier's **ref** (their order or quote number). The expected date is put on every line. The PO number (see Supplier orders below) is added to each line's notes, with the ref after it when you gave one, e.g. `PO-0007 · Ref: BH-55120`.
4. **Print list** prints the ticked items for the supplier, grouped by job, with the order date and ref. **Printing does not mark anything ordered.**
5. After placing the order, press **Mark N ordered** (N is how many are ticked). Each line becomes **Ordered** with that order date, and the order is saved as a purchase order (see Supplier orders below).

If someone else changed one of the lines in the meantime (marked it ordered, cancelled it, reserved it from stock), the whole order is refused with a sentence naming the line, nothing is changed, and the list reloads. Check it and try again.

Mark N ordered marks stock items and job items in one step, under one PO number. If any ticked item has changed, nothing is marked and the list reloads. Stock items never touch a job's materials or invoices.

Lines reserved from stock, drawer lines and paint lines are not on the supplier list: old drawer grid lines are marked ordered from the Orders list, and no screen creates paint orders now.

## Supplier orders

Pressing **Mark N ordered** on a supplier order now saves the order as a **purchase order** with its own number: PO-0001, PO-0002 and so on. Numbers are never reused. Back on the Orders page a message says, for example, "PO-0007 saved. 5 items marked ordered for 3 jobs from Blum Hardware", with **View PDF** and **Download PDF** buttons. If the PDF could not be made at that moment, the order is still saved and the message says the PDF will be made when you open it.

The PO number is added to the notes of every item in the order: `PO-0007`, or `PO-0007 · Ref: BH-55120` when you entered the supplier's ref. (This replaces the old `Ref: ...` line.)

**Finding an order.** On Orders, the **Supplier orders** tab (between Job cards and All order lines) lists every saved order, newest first: PO number, supplier, order date, expected date, supplier ref, how many items, the job numbers and who placed it. **Find** searches the PO number, the supplier ref and the job number or name. The **Supplier** filter narrows it to one supplier.

**Opening an order** shows its stock items first under a **STOCK** heading (the Jobs column shows STOCK), then its items grouped by job, each with where it is now: **Ordered**, **Received** (with the date), or **Undone since** (with the date and who) if the item has been put back to To order or cancelled since. That is information only; it never changes the order.

**View PDF, Print and Download PDF** are on the open order. View PDF opens the PDF in a new tab. Print opens the same page ready to print, with only the items in that order. Download PDF saves it as a file named like `PO-0007 Blum Hardware.pdf`. All three need `orders.view`.

**The PDF never changes after it is made.** It shows the order as it was when you pressed Mark ordered: the items, quantities, dates, ref, who placed it and the company details at that moment. Editing, receiving or undoing an item later does not alter it. If an item is undone and ordered again, it appears on a new PO and the old PO stays as it was.

**On job cards,** each ordered item shows its PO number as a link that opens that order. The link shows only while the item is ordered (or received) on that order: if you undo it, the link goes; if you then order it again on another supplier order, the link goes to that one; if you mark it ordered on its own, it has no link. A supplier order is always for one supplier.

**Items with no PO.** Items marked ordered one at a time (from the job's Orders & materials tab or a card line), and anything ordered before this change, have no PO number, so there is no link and no PDF for them. A saved order cannot be edited or deleted.

## Deleting items and cards

Needs `orders.edit`.

- **Delete an item.** On an open job card, or the job page's Orders & materials tab, a line that is still **To order** has a **Delete** button. Confirm and it disappears from the cards, counts, supplier lists and Deliveries. An item that is Ordered or Received can't be deleted: **Undo** it first (back to To order), then delete it.
- **Delete card.** The card has a **Delete card** button, which works only when everything on the card is still To order. After you confirm (it names the job and how many items), all the items are deleted and the card goes. If some items are already Ordered or Received, nothing is deleted and the message says so; it then offers **Delete the N To order items instead**, which removes just those.
- **Nothing is erased.** A deleted item is only hidden, with who deleted it and when. An admin can choose **Deleted** in the status filter on **All order lines** to see them and press **Restore**, which puts the item back as To order. If it came from the job's Orders & materials list, that line shows as on the card again; if that line has already been sent again, Restore is refused. Restoring does not undo anything that already happened because of the delete: if deleting the last outstanding item made the job's materials count as ordered (the 50% invoice falling due, Accounts told), that stays done.

## When the last line is marked ordered

Marking is the same as marking one line on its own. When the **last** line of a job is marked ordered, the job's materials count as ordered and its 50% progress invoice falls due, so Accounts are told, with the order date you set. If a supplier order covers the last lines of several jobs, each of those jobs follows. Only mark lines you have really ordered.

## Undo

**Undo** works on one line at a time, as before (a stock item has its own Undo in the Stock section): open the line (on the card or the job's Orders & materials tab) and press **Undo** to put it back to To order. Undoing one line of a supplier order leaves the others Ordered.

## Receiving

Receiving does not happen on cards or in the Stock section. When the delivery arrives the Workshop Manager marks each line, and each stock item, **Received** on **Deliveries** (stock items are in the **Stock and paint** group, one row per item, with the date and a delivery note).

## Reminders

The dashboard shows "Stock order <Month>: N to order" for each month with stock items still waiting to be ordered. Finishing a count also sends Ordering a "Stock counted" alert that opens the month. A delivery note on a stock item alerts Ordering like one on a job line.
