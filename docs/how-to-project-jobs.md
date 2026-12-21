# How to run a job through Projects

A won job comes to Projects with one project manager. They pin down the colours, finishes and exact hardware, and send the order list to Ordering. Since 0.2.61 all of it is on the job page: the separate project page is gone, and old links to it open the job.

## Find a job

The job list is on the left. Type in **Find a job** (number, name, client or address, words in any order) and press Enter to open the first match. Jobs your filters leave out, archived ones too, are listed under the others. **Archived** is a choice in the stage list.

## Give the job a project manager

- **When you accept it from Joinr:** in the New from Joinr section at the foot of the Projects page, pick the project manager beside **Accept**, then click Accept. You can leave it as "No project manager yet" and set it later.
- **Later:** open the job. At the top, **Project manager** has a picker. Choose a name or "No project manager".

Anyone with Projects access can be the project manager. Admins can set it, and so can anyone who edits jobs and has Projects access.

Giving a **Won** job a project manager moves it to **Projects** straight away.

A Won job with no project manager sends one alert to every admin: "X needs a project manager". It links to the job. On the Pipeline, **No project manager** narrows the Won, Projects and Ordering columns to those jobs.

On the Pipeline, tiles in the **Projects** and **Ordering** columns are filled with the project manager's worker colour, with their name on the tile. A grey tile reads **No project manager**. (The colour comes from the board worker linked to their login: Admin > Users, Board worker. With no worker linked, the tile stays grey but shows the name.)

## Out of step with Joinr

A job made from a Joinr quote remembers which revision it was built from. The From Joinr section on the job page says so ("Job built from Joinr revision 2, won 9 Dec").

If Joinr changes under it, an orange **Out of step with Joinr** banner shows at the top of the job page, and an **Out of step** tag shows on the Jobs list and the Pipeline tile. That happens when:

- **another revision is won** in Joinr (for example you revised the quote and the client accepted revision 2), or
- **the quote isn't won any more** in Joinr (it's back to ready or sent, lost or deleted), or
- **the quote was revised in Joinr**: pressing New revision on a won quote cancels that version until the new revision is won. Win the new revision in Joinr and press Use revision N here, or reinstate the old one in Joinr and the job goes back in step by itself.

While the banner is up, nobody can mark order lines ordered, add Materials to orders, send a stone order, issue an invoice or mark one sent; the Ordering helper's cards are refused too. Receiving deliveries, cancelling and editing still work. Mark reviewed doesn't take the banner away. The project manager and the order managers get a bell when it happens.

**To bring the job into step:**

- **Another revision won:** press **Use revision N** on the banner (you need to be able to edit jobs; if the job value changes, you also need to see prices). The confirm lists what changes: the job value becomes the revision's value, Materials update from the revision (lines someone edited are kept, lines the new quote dropped are marked No longer in Joinr, nothing is deleted) and drawers refresh the same way. Invoices not yet issued use the new value. Invoices already issued are never changed; the confirm lists them so Accounts can credit or adjust them by hand. Client, site, phone and email aren't changed.
- **The quote isn't won:** there's nothing to use. Mark the right revision won in Joinr (the job then shows Use revision N, or goes back in step), or move the job to Lost.

**Going ahead anyway (admins only).** If the work has to go ahead before Joinr is sorted out, an admin presses **Go ahead anyway** and types a reason (up to 300 characters). Ordering and invoicing open for that job until Joinr changes the quote again; the banner stays, showing who overrode it, when and why, and the reason is in the audit log.

## Changed in Joinr: choose which is right

When a quote changes in Joinr after its job was made, the job's **Quote** tab shows a **Changed in Joinr** box in the From Joinr section. You need to be able to edit jobs to answer it.

**The quote was edited, or a new revision won.** The box lists every difference: client, site, phone, email, value inc GST, sheets, two-pac, benchtop, job type, and a **Materials list** row when Joinr's lines differ from the job's. Each row has a **Job / Joinr** switch, set to Joinr to start (it can be moved with the arrow keys). **All Joinr** and **All job** set every row at once. **Save choices** applies the Joinr rows to the job in one go, clears the alert and records in the audit log what was kept and what was taken.

- **Value:** taking it needs the right to see prices. Without it the row says "Ask someone who can see prices" and stays on Job. Invoices not yet issued follow the new value; issued invoices never change, and the box names them in orange so Accounts can credit or adjust them by hand.
- **Materials list:** taking Joinr's lines works as Update materials from Joinr: lines edited by hand are kept, new lines are added, lines Joinr dropped are marked No longer in Joinr, nothing is deleted.
- **A different revision won:** taking Joinr for the value or the Materials list also does what Use revision N does: the job is built from the new revision, comes back into step, and the hold on ordering and invoicing lifts. (If neither the value nor the Materials differ, taking any row, or saving with nothing listed, does the same.) Keeping both as the job leaves it on the old revision, still out of step and on hold, as before; Use revision N and Go ahead anyway still work. If the value differs and you can't see prices, your other choices save but the job stays out of step until someone who can see prices takes the value or presses Use revision N.

**The quote isn't won any more, or was deleted.** There's nothing to take. The box offers **The job is still going: keep it** (clears the alert; the hold stays until Joinr is put right or an admin goes ahead), **Open in Joinr**, and **Move the job to Lost...** (the same move as under More, with its confirm).

**After the alert is cleared.** While the job and Joinr still differ, a quiet line stays on the Quote tab: "This job differs from Joinr in N places (...)". **Choose which is right...** opens the same table, so a job acknowledged by mistake can still be put right. It isn't a Needs attention item. (A value difference counts only for people who can see prices.)

## Move a job into Projects

Drag the tile from **Won** to **Projects** on the Pipeline, or press **Move** on its card. On the job page, click the stage in **Progress**: it asks first. Lost and Archived are under **More**, with the stage history, Merge and Link to a Joinr quote.

## Delete a job

Admins only. On the job page, open **More** and press **Delete job...**. A job with nothing attached (no photo, order, board day, note, task, Joinr link, invoice someone has worked on, and the like) asks once, then is deleted: the unissued invoices Crosscuts made for it, its ticked project steps, names and other rows Crosscuts made go with it, and the audit log keeps its details. Its number is never used again: typing a quote number that would bring it back is refused ("... was used by a deleted job"), and a Joinr quote with that number gets a J- number instead, the quote number kept in its own field. A job with anything attached can't be deleted: the window lists what it has, with **Archive** (finished with) and **Merge into...** (a duplicate).

## Read the job page

- **Needs attention**, at the top of Overview, lists what the job is waiting on: no project manager, lines with no supplier or colour, an overdue order, an open issue, a task due this week, money ready to invoice. Overdue things are red and come first. Each line links to the tab that fixes it. You only see lines for parts you may open.
- **Tabs** carry a count: orange is waiting on a person, red is overdue.
- **Progress** shows each stage with its date. **Edit dates** has every date.
- **Details** shows what is filled in, and one line naming what isn't. **Edit** (or **Add details**) opens all of it; only what you change is saved.
- **Notes** has the **Job summary** and the **Project notes**, each with its own Edit, then the dated notes and the comments.
- **Orders & materials** has the lines: see [how-to-orders-materials.md](how-to-orders-materials.md).

## Tick the steps

**Project steps** on Overview has four boxes:

- **Drawn**, **Check measured** and **Nested**: click one when it's done. It shows who ticked it and when. Click it again to untick (it asks first, and it is kept in the audit log).
- **Order list**: not a tick. It is done when the list has been sent or finalised and nothing has changed since. It opens Orders & materials.

To book a check measure ahead, press **Book check measure** and fill in the date (a time and notes if you like). It shows on the Planner on the Projects layer. **Mark done** when it's been done (that ticks Check measured too), or **Cancel booking**.

**Hours** shows the quoted factory and install hours from the Joinr quote beside the days already booked on the board. The board books people by the day, so "booked" counts one person on one day. Days still to come show as "more ahead".

Ticking and booking need the same rights as setting the project manager: an admin, or someone who edits jobs and has Projects access.

On the Pipeline, Projects tiles show the steps as **D CM N O**: done ones in full text, missing ones faded. Ordering tiles show how many order lines are ordered ("1/3 ordered").

## Requested install date

Enter **Requested install** on Orders & materials, or with **Edit dates** on Overview: when you'd like it installed. **Promised install** stays the confirmed date, set by scheduling. You can't send to Ordering without a requested install date.

## Jobs in progress

Open **Projects > Projects**. **Jobs in progress** lists the jobs you are project manager of, one line each: the steps (Drawn, Measured, Nested, List), the requested install date, how much is ordered (with the latest delivery date expected and the order list's revision), and what's waiting on you next. Admins can switch to **Everyone's**.

## Send to Ordering

On **Orders & materials**, press **SEND TO ORDER CARD** and check the lines. **Save & send** freezes the list as **revision A** and:

- makes an order line for each line, under its supplier, ready for Ordering to place (Ordering > Orders);
- moves the job to the **Ordering** column;
- tells the order managers (the bell).

Change something afterwards and send again: the changed list goes as **revision B**. [how-to-orders-materials.md](how-to-orders-materials.md) has the details.

**Order lists sent**, at the foot of the tab, lists every revision with **Print**: an A4 sheet grouped by supplier, with a tick box per line. To print a list before sending it, press **Finalise revision A to print, without sending** there. Sending later sends that same revision if nothing has changed. If you may send orders but not edit jobs, **Send revision A to Ordering** shows there for a list someone else finalised.

It also (0.2.3):

- puts the job on the board, in Manufacturing, two weeks out (the week starting two Mondays from now), with nobody on it, ready for scheduling to add people. Admins set how many weeks on Admin > Settings, Jobs and the board, **Board lead (weeks)**; 0 turns this off. A job already on the board this week or later isn't placed again.
- makes the **10% deposit** due (Accounts is told). It is raised once only: sending a later revision doesn't raise another.

While the job is on the board and lines are still to order, it shows as **On board (ordering)**, with how many lines are ordered.

When Ordering orders the last line, the **50%** falls due (as before). A job not yet on the board moves to **Ready to cut**. Scheduling is asked to set the install date: **Scheduling > Morning check** lists **Needs install date** (jobs with everything ordered and no promised install date, with your requested date and the latest delivery date). **Confirm install date** sets the promised install date.

Every weekday at 7:00, Ordering gets one alert if any ordered lines have no expected date, or any lines are past their expected date.

A job can also be dragged between Projects and Ordering by hand; that moves it but makes no order lines.
