# How to use a job's Orders & materials tab

For Projects, Ordering and Todd. Since 0.2.43 (plan: `docs/plans/orders-materials-plan.md`), the job page's **Orders & materials** tab is one list of the job's lines, sorted into four lanes by where each line is up to. Admin > **Catalogue filter** (the owner only) decides which Joinr catalogue items become lines at all.

## The summary strip

At the top: how many lines there are, how many need a person, how many are to order, ordered, in and overdue, the **requested install** date, **Update from Joinr**, and **Send revision X**. When Send is turned off, the reason is written next to it (for example "Add materials before sending" or "Enter a requested install date").

## The four lanes

- **Needs a person** (orange): lines with no supplier or no quantity. Open a card and fill it in.
- **To order** (teal): one group per supplier, and one supplier makes one PO. Lines that are ready but not sent yet sit at the top under **Ready to send**. Once sent, **Mark N ordered** opens a small form: the ordered date (today), the expected date and the supplier's reference. **Mark ordered** puts the lines on one PO.
- **Ordered**: one group per PO, overdue first. **Receive N** receives the whole group.
- **In**: lines that are received, or covered from stock.

Click a card to open it. Each field (name, quantity, unit, supplier, brand, code, colour, finish, section, notes) saves as you leave it. **Leave out** and **Remove** work on lines that haven't been sent. The order buttons (Mark ordered, Receive, Undo, Cancel, Delete, a delivery note) show for anyone holding the matching order key. They are the same actions as on Ordering > Orders.

**Add a line** always makes a material line (Todd, 2026-12-09). It joins the lanes and goes out with the next revision.

## Added by hand

Order lines typed straight into Ordering > Orders, with no material line behind them, appear under the lanes in **Added by hand**. Each has its main action (such as Mark ordered) plus **More**. An old **drawer grid** line (made before 0.2.43) appears here too, tagged "Drawer grid". It is marked ordered, received, edited and deleted like any plain line.

## Left out, and the catalogue line

The foot of the tab has **Left out of the order (N)**, which opens a list. Each left-out line has **Include**. Below that, one quiet line names the quote items the catalogue filter keeps off, for example "2 quote items not ordered (catalogue filter): Finger pull profile, …". The owner also sees a link to the filter.

## Drawers

On a quote that arrives from 0.2.43 on, Joinr's drawers and inner drawers are ordinary **Drawers** lines. They get a supplier, are sent and are ordered like any other line. There is no drawer grid any more. A job that already had a drawer grid line, or Joinr drawers lines left out before 0.2.43, keeps its new Joinr drawers lines left out, so nothing is ordered twice. The old grid screens (Drawer order page, name list, settings, filling a grid) are retired. `docs/how-to-order-drawers.md` is kept for history.

## Admin > Catalogue filter (owner only)

This page lists every Joinr catalogue item Crosscuts has seen on a won quote, grouped by Joinr section. Each row shows how many jobs the item is on, the quote it was last seen on, and its not-yet-ordered lines. Joinr has no item numbers, so an item is its Joinr section plus its name. If an item is renamed in Joinr, a new row appears (switched on). Labour, travel, overheads and a quote's additional items are never listed. New items start switched on and show **New** for 14 days. Use the filters (All, Off, New), the search box and the section list to find an item.

- **Switch off** (one item, or **All off** for a section). A panel says first how many open jobs and lines will drop. Not-yet-ordered lines then drop off every job: an unsent line is left out, and a line sent but not yet ordered loses its To order line on Ordering > Orders. Ordered and received lines stay, and so do lines covered from stock. While the item is off, a quote filled later brings its line in already left out.
- **Switch on** (or **All on**). The lines the filter left out come back as unsent lines, ready for the next revision. A To order line that was removed is not brought back.

After each switch, a status line offers **Undo**. Every switch is written to the audit log (`catalogue.item`). Only the owner holds `catalogue.admin`. Other admins, Ordering and everyone else are refused (403).
