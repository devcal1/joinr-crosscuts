# How to use a job's Orders & materials tab

For Projects, Ordering and Todd. Since 0.2.43 (plan: `docs/plans/orders-materials-plan.md`), the job page's **Orders & materials** tab is one list of the job's lines, sorted into four lanes by where each line is up to. Admin > **Catalogue filter** (the owner only) decides which Joinr catalogue items become lines at all.

## The line at the top

How many lines there are and how many are overdue, the **requested install** date, which revision was last sent, **Update from Joinr**, and **Materials ordered** and **Materials in**. Each lane shows its own count, and the tab itself says how many lines need checking or are overdue.

## Send to order card

Since 0.2.44 the big **SEND TO ORDER CARD** button above the lanes is the only way to send from this tab. What is still missing shows on its right, for example "12 lines to check. 3 colours to choose, 1 missing a supplier or quantity". It opens a popup with every line of the job, by section: the last check before ordering.

1. Check the **Requested install** date at the top.
2. Go down the list. Every box can be typed in: **Item, Qty, Supplier, Code, Colour, Finish**. Teal text is a suggestion from the last order. An **orange** box is a gap that holds up sending.
3. **Notes**: press the small note drawing at the end of the row. It is teal when there is a note (hover to read it) and grey when there isn't. Put the room here.
4. Untick **Send** to leave a line out. **Add a line** adds one at the foot, under Other.
5. Press **Save & send** to put every ticked line on the job's card on Ordering > Orders (the **By job** tab, and under its supplier on **To order**), or **Save** to keep what you typed and finish later. Save always works, gaps or not.

**What must be filled in to send.** Every ticked line needs a supplier and a quantity. A line in **Boards, Edging, Doors, Benchtop or Handles** also needs a **colour**. The job needs a requested install date. The server checks this as well, so finalising a list to print refuses the same lines.

**After it is sent**, open the popup again at any time:

- Lines still **To order** can be changed. **Save & send** updates the same lines on the card. **Save** alone keeps the change here but leaves the card as it was; the button then reads "Sent, then changed".
- **Unticking** a To order line takes it off the card, with Save or Save & send. Tick it again later and it goes back as a new line.
- Lines that are **ordered, received or covered from stock** are locked and never hold up sending. To change one, undo it on Orders first.
- A line cancelled on Orders shows **Was cancelled**. If it is still ticked, Save & send puts it back on the card.

The first send moves the job to Ordering, puts it on the board and makes the deposit due, as before. Sending again does none of that twice. The order managers get a bell each time something on the card changes.

**Order text.** A new or changed line reads item, code, colour, finish, for example "Edging 1mm ABS, Natural Oak", and its number goes in the **Qty** column (120). It has no unit and no brand. Qty holds 2 decimals, so 4.2 stays 4.2. Lines sent before 0.2.44 keep their old wording, with the number in the text. If the text or quantity of one is changed here, it gets the new wording and its Qty together. A Qty changed on Orders is kept unless the quantity is also changed here.

**If someone else changes the list while you have it open**, nothing is saved and the message names the line, for example one just marked ordered. Press **Load the latest, keep my typing**, check it, then save again. Closing with unsaved typing asks first.

**Who.** Anyone who can edit jobs can open it and Save. Sending, and taking a sent line off the card, also needs the key to edit orders.

## The four lanes

- **Needs a person** (orange): lines with no supplier or no quantity. Open a card and fill it in.
- **To order** (teal): one group per supplier, and one supplier makes one PO. Lines that are ready but not sent yet sit at the top under **Ready to send**, with how many still need a colour. Once sent, **Mark N ordered** opens a small form: the ordered date (today), the expected date and the supplier's reference. **Mark ordered** puts the lines on one PO.
- **Ordered**: one group per PO, overdue first. **Receive N** receives the whole group.
- **In**: lines that are received, or covered from stock.

Click a card to open it. Each field (name, quantity, unit, supplier, brand, code, colour, finish, section, notes) saves as you leave it. **Leave out** and **Remove** work on lines that haven't been sent. The order buttons (Mark ordered, Receive, Undo, Cancel, Delete, a delivery note) show for anyone holding the matching order key. They are the same actions as on Ordering > Orders.

**Add a line**, at the foot of the first lane, always makes a material line (Todd, 2026-12-09). It joins the lanes and goes out with the next Save & send.

## Added by hand

Order lines added for the job with **Add an item** on Ordering > Orders, with no material line behind them, appear under the lanes in **Added by hand in Orders**. Each has its main action (such as Mark ordered) plus **More**. An old **drawer grid** line (made before 0.2.43) appears here too, tagged "Drawer grid". It is marked ordered, received, edited and deleted like any plain line.

## Left out, and the catalogue line

The foot of the tab has **Left out of the order (N)**, which opens a list. Each left-out line has **Include**. Below that, one quiet line names the quote items the catalogue filter keeps off, for example "2 quote items not ordered (catalogue filter): Finger pull profile, …". The owner also sees a link to the filter.

## Drawers

On a quote that arrives from 0.2.43 on, Joinr's drawers and inner drawers are ordinary **Drawers** lines. They get a supplier, are sent and are ordered like any other line. There is no drawer grid any more. A job that already had a drawer grid line, or Joinr drawers lines left out before 0.2.43, keeps its new Joinr drawers lines left out, so nothing is ordered twice. The old grid screens (Drawer order page, name list, settings, filling a grid) are retired. `docs/how-to-order-drawers.md` is kept for history.

## Admin > Settings > Catalogue filter (owner only)

This section lists every Joinr catalogue item Crosscuts has seen on a won quote, grouped by Joinr section. Each row shows how many jobs the item is on, the quote it was last seen on, and its not-yet-ordered lines. Joinr has no item numbers, so an item is its Joinr section plus its name. If an item is renamed in Joinr, a new row appears (switched on). Labour, travel, overheads and a quote's additional items are never listed. New items start switched on and show **New** for 14 days. Use the filters (All, Off, New), the search box and the section list to find an item.

- **Switch off** (one item, or **All off** for a section). A panel says first how many open jobs and lines will drop. Not-yet-ordered lines then drop off every job: an unsent line is left out, and a line sent but not yet ordered loses its To order line on Ordering > Orders. Ordered and received lines stay, and so do lines covered from stock. While the item is off, a quote filled later brings its line in already left out.
- **Switch on** (or **All on**). The lines the filter left out come back as unsent lines, ready for the next revision. A To order line that was removed is not brought back.

After each switch, a status line offers **Undo**. Every switch is written to the audit log (`catalogue.item`). Only the owner holds `catalogue.admin`. Other admins, Ordering and everyone else are refused (403).
