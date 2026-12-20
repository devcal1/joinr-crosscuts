# How to use the Orders page in Crosscuts

For Todd, Ordering, Projects and anyone who adds an item. Since 0.2.61 the page opens on what to order today, and people who don't place orders get a short page.

| Tab | What it answers | Who sees it |
|---|---|---|
| **To order** | What is late, then what is waiting from each supplier | People who place orders |
| **Asked for** | The workshop stock asked for this month | Everyone else (they open on it) |
| **On order** | What has been ordered and hasn't arrived, late first | Everyone |
| **By job** | Each job's card, with Workshop stock as the first card | Everyone |
| **All lines** | Every line, to search and fix | Everyone; the buttons on a line depend on what you may do |

The number beside a tab is how many there are, and **late** in orange is how many of those are late.

A **job card** is a job's order lines, the same lines as the job's **Orders & materials** tab, with a **quantity** on each. The job's own lines reach the card from the **Send to order card** button on that tab, and lines still to order can be changed or taken off there. Lines sent before 0.2.44 may have their number in the Hardware text instead of the **Qty** column (see [how-to-orders-materials.md](how-to-orders-materials.md)).

Who does what:
- **Seeing** cards and lines, and **printing**, needs `orders.view` (Ordering, and anyone else with Orders on their menu).
- **Adding a stock item** needs only `orders.view`, so every role can.
- **Adding items to a job and editing its lines** needs `orders.edit` (Ordering, Projects, admin).
- **Marking lines ordered** needs `orders.mark_ordered` (Ordering, admin).
- **Receiving** still happens on **Deliveries**, as before (see `how-to-receive-deliveries.md`).

## Adding an item

1. Press **Add an item**, at the top of the page.
2. **It is for**: **Workshop stock** (this month's), or **A job**: type its number, name or client and pick it. "Has a card" means the job is already on By job, and the items join that card. People without `orders.edit` can add stock only, so they aren't asked.
3. Fill a row for each item: **Supplier**, **Item**, **Qty**. A fresh row appears as you fill the last one, and the red **x** takes a row out. Names already used are suggested; a new one is fine. For stock, picking an item from the stock list links the line to it. Quantity is a number, whole or with up to 2 decimals (2.4 for metres).
4. Press **Add item**. Everything goes on as **To order**.

Every row needs a supplier, an item and a quantity; a message names the row that is wrong ("Row 3: ..."). A job's items are saved all together or not at all. Stock items are saved one by one, so if one is refused the message says how many went in, and only the rest stay in the box. A job that is archived can't take new items.

**Add items** on an open job card, or on the Workshop stock card, is the same box with the job or the month already chosen.

## Workshop stock

Workshop stock is **one stock order per calendar month**, with no job attached: the hardware counted each fortnight on the Stock page, plus anything people add by hand. It never affects a job's materials or progress invoices.

- On **To order**, stock sits in its supplier's row with the job items, marked **STOCK** and its month.
- On **By job**, the first card is **Workshop stock**. It shows this month's counts and says if another month still has something to order. Press it to open the month, with one block per supplier: each item has its quantity, ordered date, status, who added it and when, and its PO. Items from a count carry a small **COUNT** mark.
- **Previous month**, **This month**, **Next month** and **Print month** (black on white) are on the open card. The month is kept in the address (`/orders.html?stock=2026-11`), so a link opens it. Only this month and next month take new items; to add to next month, open it and press **Add items**.
- **Asked for** lists this month's items, and anything from other months still to order, so nobody asks for a thing twice.
- **Finishing a count** adds its items. The quantity is target less have less what is already ordered and not received (rule A in how-to-do-the-stocktake.md), so two counts in a month never order the same thing twice. A count can change an item that is still To order, and moves it to the current month. Items you add by hand are never changed by a count.
- **Press an item** to change or delete it while it is To order: your own (items you added by hand), or any item for Ordering and admin. Only Ordering and admin can order items or **Undo** ordered (`orders.mark_ordered`). A received item must be undone on Deliveries first.
- On a shared login (the showroom device) an item shows the shared login's name.
- **Order** on a supplier block opens that supplier on To order with this month's stock items ticked.

## Opening and printing a card

On **By job**, find a job by number, name or client, or pick a supplier. A card says **Late** when a line on it is past its expected date and not in. Cards with everything received are shown by the tick box.

Open a card to see its lines: supplier, hardware, quantity, status (To order, Ordered, Received) and the ordered, expected and received dates. **Print card** opens a one-page A4 sheet in a new tab (black on white, with the letterhead) and the print dialog; cancelled lines are left out. Printing changes nothing.

## What is late

**To order** starts with **Late** whenever something is:

- items past their expected date that are **not ordered yet**, each with **Order**, which opens that supplier with the item ticked;
- orders past their date that **have not arrived**, each with how many days late and **Open order**. Something marked ordered on its own has no PO, so it has **Open card** instead.

The whole section goes when nothing is late. Archived jobs are left out.

## Ordering from a supplier

1. On **To order**, each supplier has one row: how many items are waiting, for how many jobs, whether workshop stock is in it, and how long the oldest has waited. Suppliers with something late come first, then the longest waiting. Press the row to open it; press it again to close it.
2. **Tick** the items that are part of this order (the box at the top ticks or unticks them all). Nothing is ticked to start with, and **Print list** and **Mark N ordered** stay off until something is. Unticked lines stay To order.
3. Set the **order date** (today unless you placed the order earlier; not in the future). Optionally add an **expected date** and the supplier's **ref** (their order or quote number). The expected date is put on every line. The PO number (see Supplier orders below) is added to each line's notes, with the ref after it when you gave one, e.g. `PO-0007 · Ref: BH-55120`.
4. **Print list** prints the ticked items for the supplier, grouped by job, with the order date and ref. **Printing does not mark anything ordered.**
5. After placing the order, press **Mark N ordered** (N is how many are ticked). Each line becomes **Ordered** with that order date, and the order is saved as a purchase order (see Supplier orders below).

If someone else changed one of the lines in the meantime (marked it ordered, cancelled it, reserved it from stock), the whole order is refused with a sentence naming the line, nothing is changed, and the list reloads. Check it and try again.

Mark N ordered marks stock items and job items in one step, under one PO number. If any ticked item has changed, nothing is marked and the list reloads. Stock items never touch a job's materials or invoices.

An item with no supplier is in the last row, **No supplier yet**. Press **Set supplier** and it joins that supplier's row. Lines wholly covered from stock aren't listed, as there is nothing to order. Paint lines are changed only from their paint order, and no screen creates those now.

## Supplier orders

Pressing **Mark N ordered** on a supplier order now saves the order as a **purchase order** with its own number: PO-0001, PO-0002 and so on. Numbers are never reused. A message at the top of the page says, for example, "PO-0007 saved. 5 items marked ordered for 3 jobs from Blum Hardware", with **View PDF** and **Download PDF** buttons. If the PDF could not be made at that moment, the order is still saved and the message says the PDF will be made when you open it.

The PO number is added to the notes of every item in the order: `PO-0007`, or `PO-0007 · Ref: BH-55120` when you entered the supplier's ref. (This replaces the old `Ref: ...` line.)

**Finding an order.** **On order** lists the saved orders still waiting for something, late ones first, then by expected date: PO number, supplier, order date, expected date and how late it is, supplier ref, how many items are in ("1 of 3"), the job numbers and who placed it. Orders with nothing left to arrive are folded underneath. **Find** searches the PO number, the supplier ref and the job number or name, in both lists. The **Supplier** filter narrows it to one supplier. **Receive a delivery** goes to Deliveries. A line under the list says how many more items are on order with no order number.

**Opening an order** shows its stock items first under a **STOCK** heading (the Jobs column shows STOCK), then its items grouped by job, each with where it is now: **Ordered**, **Received** (with the date), or **Undone since** (with the date and who) if the item has been put back to To order or cancelled since. That is information only; it never changes the order.

**View PDF, Print and Download PDF** are on the open order. View PDF opens the PDF in a new tab. Print opens the same page ready to print, with only the items in that order. Download PDF saves it as a file named like `PO-0007 Blum Hardware.pdf`. All three need `orders.view`.

**The PDF never changes after it is made.** It shows the order as it was when you pressed Mark ordered: the items, quantities, dates, ref, who placed it and the company details at that moment. Editing, receiving or undoing an item later does not alter it. If an item is undone and ordered again, it appears on a new PO and the old PO stays as it was.

**On job cards,** each ordered item shows its PO number as a link that opens that order. The link shows only while the item is ordered (or received) on that order: if you undo it, the link goes; if you then order it again on another supplier order, the link goes to that one; if you mark it ordered on its own, it has no link. A supplier order is always for one supplier.

**Items with no PO.** Items marked ordered one at a time (from the job's Orders & materials tab or a card line), and anything ordered before this change, have no PO number, so there is no link and no PDF for them. A saved order cannot be edited or deleted.

## Deleting items and cards

Needs `orders.edit`.

- **Delete an item.** On an open job card, or the job page's Orders & materials tab, a line that is still **To order** has a **Delete** button. Confirm and it disappears from the cards, counts, supplier lists and Deliveries. An item that is Ordered or Received can't be deleted: **Undo** it first (back to To order), then delete it.
- **Delete card.** The card has a **Delete card** button, which works only when everything on the card is still To order. After you confirm (it names the job and how many items), all the items are deleted and the card goes. If some items are already Ordered or Received, nothing is deleted and the message says so; it then offers **Delete the N To order items instead**, which removes just those.
- **Nothing is erased.** A deleted item is only hidden, with who deleted it and when. An admin can choose **Deleted** in the status filter on **All lines** to see them and press **Restore**, which puts the item back as To order. If it came from the job's Orders & materials list, that line shows as on the card again; if that line has already been sent again, Restore is refused. Restoring does not undo anything that already happened because of the delete: if deleting the last outstanding item made the job's materials count as ordered (the 50% invoice falling due, Accounts told), that stays done.

## When the last line is marked ordered

Marking is the same as marking one line on its own. When the **last** line of a job is marked ordered, the job's materials count as ordered and its 50% progress invoice falls due, so Accounts are told, with the order date you set. If a supplier order covers the last lines of several jobs, each of those jobs follows. Only mark lines you have really ordered.

## Undo

**Undo** works on one line at a time, as before (a stock item has its own Undo on the Workshop stock card): open the line (on the card or the job's Orders & materials tab) and press **Undo** to put it back to To order. Undoing one line of a supplier order leaves the others Ordered.

## Receiving

Receiving does not happen on cards. When the delivery arrives the Workshop Manager marks each line, and each stock item, **Received** on **Deliveries** (stock items are in the **Stock and paint** group, one row per item, with the date and a delivery note).

## Reminders

The 7:00 alert about late lines opens To order, with Late on top. The alert that a job's order list was sent opens that job's card. The dashboard shows "Stock order <Month>: N to order" for each month with stock items still waiting to be ordered. Finishing a count also sends Ordering a "Stock counted" alert that opens the month. A delivery note on a stock item alerts Ordering like one on a job line.
