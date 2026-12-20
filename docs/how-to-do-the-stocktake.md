# How to count stock and label reserved stock in Crosscuts

For Todd, Ordering and the Workshop Manager. Since 0.2.61 it is all on one page: **Ordering**, then **Stock**. It has four lists across the top, each showing what is left to do:

- **Hardware and consumables:** counted **every fortnight** against a **target** for each item. Finishing the count puts what is below target on the **monthly stock order** on the **Orders** page, where Ordering orders it (see "The monthly stock order" below).
- **Boards:** counted **every month**, in whole or half sheets. Finishing the count resets each board's **on hand**. Some edge tape is on this list too, in whole rolls: it is the tape that jobs are reserved from.
- **Edge tape:** counted **every month**, in whole rolls. It is its own list. Jobs are not reserved from it.
- **Reserved for jobs:** boards and edge tape Ordering has reserved for a job, to label (this was **Workshop**, **To reserve**). See [how-to-maintenance.md](how-to-maintenance.md#reserving-boards-and-edge-tape).

The old pages (Stock order, Board stocktake, Edge stocktake, To reserve) open the same list on Stock, so bookmarks and old alerts still work. The addresses are `/stock.html#hardware`, `#boards`, `#edges` and `#reserved`.

You see only the lists your login is for. The counts need `stock.count` or `stock.order`; Reserved for jobs needs `stock.count` or `orders.mark_ordered`.

Who does what:
- **The Workshop Manager** (and Ordering and admin) counts: types what is on the shelf for each list. Counting needs the `stock.count` key.
- **The Workshop Manager** keeps the stock list and its targets, and the board and edge tape list (not the prices) and its on hand amounts (0.2.6).
- **Ordering** (and admin) keeps the lists too, sets board prices and can reopen a finished board count. That needs the `stock.order` key. Ordering stock from suppliers is done on the Orders page (`orders.edit` to add or change items, `orders.mark_ordered` to order and undo).
- **The Workshop Manager** (and Ordering, Projects and admin) marks deliveries received on **Deliveries**.

The counts are not order lines on jobs: they have no job and no effect on any invoice. 

## Setting up the lists (the Workshop Manager or Ordering, once)

Press **Edit this list** under a count; **Back to the count** returns. Type the lists in by hand; nothing is imported. Orders and counts start empty.

- **Stock items:** supplier, code (optional), item, **target** (optional: the total you want on the shelf) and link (optional). Items with the same supplier are ordered together as one **supplier group**. **Up** and **Down** move an item within its group; **Group up** and **Group down** move a whole group. **Deactivate** takes an item off the count without losing history.
- **Boards and edge tape:** the kind (**Board**, or **Edge tape** counted in whole rolls), supplier, thickness, name, finish, width and colour (edge tape), **on hand**, and the **price per sheet (ex GST)**. The list's order is the order of the count sheet. Prices are seen and set by Ordering only. The list also shows each item's **reserved** amount (held for jobs, see [how-to-maintenance.md](how-to-maintenance.md#reserving-boards-and-edge-tape)) and **free** (on hand less reserved).
- **Edge tape:** as boards, without the kind; the price is per roll.

A new item or board appears on the month that's still being counted, not on months already finished. Editing a list doesn't change a month that's already counted.

## Counting hardware and consumables

Open **Ordering**, then **Stock**. It opens on the **fortnight** still to be counted: the one before while that isn't finished (its button says so in orange), else this one. The **Count** box shows the other fortnights.

- Fortnights are counted from **Monday 26 October 2026** (Todd, 2026-10-27). The count is **due from the Thursday** of each fortnight (the first was due from Thursday 29 October) and shows on the dashboard until it is finished; a fortnight left uncounted shows as overdue in the next.
- Months counted before 0.2.6 still open from the box, as months. Ordering can change the cycle (monthly or fortnightly) and the Monday it starts from with `PUT /api/stock/settings`; there is no screen for it.

1. Type the **Have** for each item (a whole number). Each saves when you leave the box, and the **Target** shows beside it. Items not counted yet have an orange edge and are named beside **Finish count**.
2. To count on paper first, press **Print blank count sheet**: every active item with an empty Have box and a "Counted by" line.
3. When every item is done, press **Finish count**. The page then says how many items went on which month's stock order, for example "7 items are on the November 2026 stock order (5 added, 2 changed, 0 removed)", with a link that opens that month on the Orders page. Ordering is told "Stock counted" with the same link.

You can change to another list part way through: what you typed stays. If the connection drops, the box keeps what you typed with an orange border, and the line at the foot of the screen says it isn't saved yet, with **Try again**. The count can't be finished, or changed to another fortnight, until it is saved.

Once the count is finished, Have can't be changed. Ordering can press **Reopen count** to take it back to counting; the Workshop Manager then changes a Have and finishes again. Reopening leaves the order as it is, and finishing again works the order out afresh (rule A below). Reopen works only while no old supplier group is marked ordered.

### The month the count goes to

The order for the **month (Sydney time) in which Finish count is pressed**. A count finished just after midnight on 1 November goes to November.

### How the order is worked out (rule A)

Most months have two counts, and something ordered after the first may not have arrived by the second. So the order is not simply target less have. For each item with a target:

**order = target - have - what is already ordered and not yet received** (never below nothing).

"Already ordered and not yet received" includes anything ordered on the Orders page, and any supplier group ordered on the old Order tab and not yet received, so nothing is doubled in the changeover.

- If the item already has a line from an earlier count still **To order**, in any month, that line is set to the new figure and moved to the current month. It is not added twice. If the figure is zero the line is removed (hidden, kept in the audit log).
- Otherwise a new **To order** line is made when the figure is above zero.
- Lines added by hand are never changed by a count. They reduce the need only if they were picked from the stock list and are already ordered.
- Items with **no target** are counted but put nothing on the order. Ordering adds them by hand.
- If a supplier group in this fortnight was already ordered on the old Order tab, its items are skipped.

**Example.** Target 20, have 5: 15 goes on the order, and it is ordered. At the next count there are 3 on the shelf and the 15 hasn't come: the order is 20 - 3 - 15 = 2. Once the 15 has arrived and the shelf holds 20, nothing is ordered.

Ordering can change a counted quantity on the Orders page until the line is ordered. The next count replaces it.

### Send to monthly order (fortnights counted before 0.2.27)

A fortnight that was counted but not ordered when 0.2.27 went in is not converted automatically. Its page shows **Send to monthly order** (Ordering only), and the dashboard shows "Stock count <fortnight>: counted, not sent to the monthly order". Pressing it applies rule A once for that fortnight and says what it did. It refuses if the fortnight was already sent or a newer count has been sent. Groups already ordered on the old Order tab finish on Deliveries as before.

### Old fortnights ordered on the old Order tab

A **past** fortnight that has supplier groups ordered on the old Order tab shows **Ordered on the old Order tab** under the count. It opens a read-only view: each group, its dates, its delivery note and its items. **Undo** is still there for a group not yet received (Ordering), where the server allows it. Nothing else can be changed there.

## The monthly stock order (Ordering)

Workshop stock is ordered on the **Orders** page: one stock order per calendar month, with no job. See [how-to-job-cards.md](how-to-job-cards.md) for adding, editing and ordering items there, and for ordering stock together with job items on a supplier order.

### Received (Workshop Manager)

Receiving is **per item**. Each ordered stock item is its own line under its supplier order in the **Stock and paint** group on **Deliveries**, with the quantity, the item, its code and "Stock order November 2026". Press **Received**, set the date, add a delivery note if something is worth recording, and save. If the whole order came, **All N received** does its lines at once. **Undo** is under **Received in the last 14 days**. Stock groups ordered on the old Order tab still show as one row per supplier.

## Counting boards and edge tape

Open **Ordering**, then **Stock**, then **Boards** or **Edge tape**. Both work by month. In the first seven days of a month the page opens on the month before if it isn't finished.

1. Type the quantity for each line: boards in whole or half sheets (2.5), edge tape in whole rolls. Each saves when you leave the box. No prices are shown to the counter.
2. To count on paper first, press **Print blank count sheet** (two columns per A4 page, in the list's order).
3. Press **Finish count**. The month shows **Counted** and the count is done. There is nothing more to confirm. Each counted item's **on hand** becomes what was counted.

The board stocktake no longer works out or confirms a stock value (removed 2026-10-17, after the Stock value page went on 2026-10-16). Values saved on earlier months stay in the database but are not shown anywhere.

### Changing a count

**Reopen count** (Ordering, beside the finished count) takes a counted month back to counting, so the Workshop Manager can change a quantity and finish the count again. Anyone who can't reopen it asks Ordering.

## Reminders on the dashboard

- **The Workshop Manager and Ordering (counting):** from the **25th of a month to the 7th of the next**, the dashboard shows "Stock count: <Month> not done" and "Board count: <Month> not done" for the month just ending, until each count is finished. The link opens that month.
- **Ordering (placing and confirming):** the dashboard also shows
  - "Drawers: N to order · N waiting for check" when there are any,
  - "Stock order <Month>: N to order" for each month that has stock items still to order, linking to that month on the Orders page. It goes when every item is ordered or deleted. There is no "nothing to order" line any more: an empty month needs no action.
  - "Stock count <fortnight>: counted, not sent to the monthly order", only for a fortnight counted before 0.2.27 (see Send to monthly order).

  These stay until the work is done. A finished board count leaves no line: it is done once it is counted.
- **Alerts:** "Stock counted" tells Ordering how many stock lines the count added or changed and links to the month's order on the Orders page.
- **Deliveries:** ordered stock items, old stock groups, paint orders and drawer stock rows add to the Deliveries line and the **Stock and paint** group.

## On Deliveries

The **Stock and paint** group sits after the date groups, one block for each supplier order. See [how-to-receive-deliveries.md](how-to-receive-deliveries.md).
