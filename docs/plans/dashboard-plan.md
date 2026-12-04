# Dashboard: Yesterday / Today / Tomorrow (0.2.35)

Todd, 2026-12-04: "Each user's dashboard should be more information dense, requiring less (preferably no) scrolling", and "Where something is a repeatable task/job, its location should be always consistent. Where possible, tasks should be orientated around their timeframe." He chose mockup E (`docs/plans/mockups/dashboard-E.html`, `dashboard-E-workshop.html`). Decisions:
- **Layout E:** a routine rail on the left, then Yesterday, Today (largest, teal outline) and Tomorrow, then Waiting on you, Notifications and Messages on the right. No page scroll for the owner at 1440 x 900.
- **Routines keep a fixed slot.** Each routine a user can see always has the same place in the same order. Only its state changes: done (teal), due (orange), overdue (red), not due yet (grey, with its next date).
- **Dated work goes by when it happens.** Routines never appear again in the day columns.

Release 0.2.35, pushed together with 0.2.34 (employee merge, built and not yet pushed). **No migration:** every state below can be worked out from tables that already exist. Changed files: `public/index.html`, `index.css`, `index.js` (rewritten), plus `routes/dashboard.js` and a new `lib/routines.js`. Not a board file.

## 1. Routine rail

New `GET /api/dashboard/routines`, declared through `defineRoutes` with access `'login'`. It returns only the slots the user's keys allow, worked out in `lib/routines.js` (db first, no `../db`):

`{date, workerId, routines: [{key, label, cadence, state: "done"|"due"|"overdue"|"later", text, nextDate, href}], more}`

`workerId` is the user's linked board worker (`users.worker_id`), or null. Part 2 uses it.

The system routines come first, in this order. A slot shows whenever the user holds its key, on every day.

| # | Routine | Key | How often | State (existing code) | Click |
|---|---|---|---|---|---|
| 1 | Morning check | `board.edit` | Weekdays | Done when `morning.doneToday` is true. Due on a weekday when not done. Weekends are later, "Next Mon". | `/notes.html?dept=scheduling#morningCheck` |
| 2 | End-of-shift report | `shift.report`, and a linked worker | Weekdays | On today's board: the `mywork.shiftLines` query. Done when there is a `shift_reports` row for today. Later ("Today by 16:00") before `shift.reminder_time`, due after it. Not on the board: later, "Not on today's board". Weekends: "Next Mon". | `/shift.html` |
| 3 | Stock count | `stock.count` | Fortnightly (or monthly, per the stock setting) | `stock.stockCountDue`: overdue → overdue, otherwise due → due. When it returns null, a new helper `stock.stockCountNext` gives done ("9–22 Nov counted") or later (the next due Thursday). | `/stock.html?period=…#count` |
| 4 | Board count | `stock.count` | Monthly, 25th to 7th | `countMonth` window: due inside the window until `board_counts.status` is not open, then done. Outside the window: later, "Next 25 Dec". | `/boards.html?period=…` |
| 5 | Pay run review | `users.admin` | Fortnightly, the fortnight's last Friday from 2pm | Review day = `PayMaths.endOf(payroll.currentStart(today))`, as `payrunping.due`. Due from 14:00 on that day while any `pay_timesheets.admin_reviewed` is 0. Overdue after that day. Done when every sheet is ticked. Otherwise later, with the next review day. | `/payrun.html?id=…` (no run yet: `/payruns.html`) |
| 6 | Invoice round-up | `invoices.edit` | Weekly, Friday 12:00 | Friday from 12:00: due while `followup.counts` has invoices to issue or not sent, done when both are 0. Other days: later, "Next Fri". Never overdue. | `/accounts.html?filter=due` |
| 7 | Reminder emails to send | `invoices.edit`, only when `invoices.reminders_mode` is `approval` | Weekdays from the set hour | `invoicereminders.queuedCount`: above 0 is due ("3 to send"), 0 is done ("Queue clear"). Before the hour: later. | `/accounts.html?view=overdue` |
| 8 | Supplier statements | `invoices.edit` (the round-up's audience) | Monthly, last month's | `suppliers.waitingCount(previous month)`: above 0 is due ("3 of Nov waiting"), 0 is done. Never overdue. | `/suppliers.html?period=…` |
| 9 | Loan statements | `loans.maintain` or `loans.manage` | Monthly | `loans.list` → `uncheckedMonths` per loan. Done when 0 ("Nov checked"). Due when only the last full month is unchecked. Overdue when an older month is unchecked. | `/loans.html` |

After the system routines:
- **Maintenance items** (`maintenance.manage`): one slot per active maintenance rule, in `maintenance.list` order. State comes from `maintenance` `occurrence(row, today)`.
- **Recurring tasks** (`tasks.use`): one slot per active rule given to this person, or to a department they belong to (`team-tasks.teamsOf`), ordered by rule id so the order never changes. A new `recurring.rulesFor(db, user, today)` gives each rule's latest occurrence:
  - open and past due → overdue;
  - due today, or shown early by its lead days → due;
  - done → done ("Done 1 Dec") until the next occurrence shows;
  - otherwise later, with `recurring.nextDue`.
  - Clicking opens that occurrence's task, or `/tasks.html` when there is none yet.
- **Cap:** at most 8 recurring-task slots. `more` is the count left over, shown as one "n more recurring tasks" line linking to `/tasks.html`.

The mockups' "Backup check", "Toolbox meeting", "Saw blade check" and "Forklift pre-start log" were invented. They appear only if someone sets them up as recurring tasks or maintenance items.

## 2. Days

- **Which days:**
  - Yesterday = the previous working day. On Monday it shows Friday, with weekend items folded in.
  - Tomorrow = the next working day. On Friday it shows Monday.
  - Weekend items go in Tomorrow's "Then" list (next working day + 1 up to 7 days ahead). On Saturday or Sunday, Today shows the weekend's items.
- **Today:**
  - **Overdue:** every open item past its date, with its date.
  - **At a time:** timed planner items, in time order.
  - **Today:** deliveries, tasks due, invoices due, then installing and manufacturing rows.
- **Yesterday:**
  - **Left undone:** that day's items still open. They also appear in Today's Overdue.
  - **Carries on today:** board rows running on both days.
  - **Done:** finished tasks, past planner items, rows that ended and deliveries received, muted.
- **Tomorrow:** timed items first, then the rest, then "Then".
- **Sources:** all existing calls, made once each and split by day in `index.js`.
  - `/api/planner/events?from=<yesterday>&to=<today+7>` (planner.view). It already brings invoices due and overdue, inspections, check measures, promised installs, leave and vehicle dates. Items with source `task_due` and `recurring_task` are dropped, because tasks come from the task list and recurring tasks are routines. `materials_*` items are dropped when the deliveries list is loaded. A `promised_install` is dropped when the same job has an installing row that day.
  - `/api/schedule` (board.view): this week and next, rows by panel with each day's assignments. A user with a `workerId` (from part 1) and without `board.edit` sees only their own rows ("Your board rows"). Everyone else with board.view sees every row. Rows show "day 2/3".
  - `/api/orders/deliveries` (orders.receive): its overdue, today and week lines by `expectedDate`. Its received-in-14-days list feeds Yesterday's Done.
  - `/api/tasks?view=mine` (tasks.use): open tasks by due date. Undated tasks go in a "No date" line at the foot of Today, at most 3. `?view=done` gives Yesterday's Done by `doneAt`. Rows with `recurring: true` are skipped.
- **Item kinds:** each item has a small uppercase label: PLANNER, INSTALL, MFG, DELIVERY, TASK, INVOICE, LEAVE, INSPECTION, VEHICLE. Each item is a link to its own page, as the tiles link today.
- **Done buttons:** tasks keep their Done button (`ccTasks.doneButton`) in Today and Overdue.
- **Quick links:** Today's foot keeps the quick links: Planner, My tasks, Board. The Board link carries this week's summary ("Board · 3 mfg, 4 install, 0 waiting").

## 3. Right column

- **Waiting on you:** `/api/my-work`, minus the lines that are now routines (`morning`, `shiftReport`, `stockCount`, `loanMonths`). The stock and alarm lines from part 4 are added. Hidden when empty.
- **Notifications:** the latest 5, one line each, with the body in the title (hover). Unread lines are bold with a teal edge. "See all" opens the bell. Each one marks itself read and follows its link, as now.
- **Messages:** channels with unread messages, one per line ("5 new"). The rest are folded into one line ("All, Projects, Ordering: up to date").
- **Header:** the Add day note button (`users.admin`) stays in the header, beside the date.

## 4. Where today's status lines go

| Line today | Goes to |
|---|---|
| This week (board summary) | Today's Board link text. The rows themselves are day items. |
| Accounts due / overdue | Invoices due as day items (planner `invoice_due`). Overdue as one Overdue item, "N invoices overdue" (planner `invoices_overdue`). To issue, not sent and follow-up stay in Waiting on you (already there). |
| Deliveries | Day items. Overdue in Overdue. |
| Stock count | Routine 3 |
| Board count | Routine 4 |
| Stock order per month, stock counted not sent | Waiting on you, one line each (counted not sent in orange). |
| Drawers | Already removed in 0.2.32. Nothing to move. |
| Alarm leavers | Waiting on you, one orange line ("2 alarm slots held by leavers"), linking to `/alarms.html`. |
| Menu hint (showroom) | Unchanged |

## 5. Every user

- **Owner:** every part as in the mockup.
- **Accounts (Tracey):**
  - Rail: round-up, reminders (approval mode only), supplier statements, loan statements and her recurring tasks.
  - Days: planner (accounts items), board rows (board.view) and tasks.
  - No deliveries (no orders.receive).
- **Workshop:**
  - Rail: end-of-shift report.
  - Days: their own board rows and planner items.
  - The `workshop` role preset has no `tasks.use` or `messages.use`, so those parts stay hidden unless a login is given them. The workshop mockup assumed both.
  - A workshop manager adds stock count, board count, maintenance items and deliveries.
- **Collapsing:**
  - A routine rail with no slots disappears.
  - Empty sections inside a day are left out.
  - An empty day says "Nothing on".
  - Without the right column's parts, the days take the width.
  - With no working keys at all (showroom), only the greeting and menu hint show.
- **Narrow screens:**
  - Below 1100 px the right column moves under the days.
  - Below 760 px (phone) everything stacks in this order: Today, routines, Tomorrow, Yesterday, Waiting, Notifications, Messages.
  - The no-scroll goal applies at 1366 x 768 and up. Each column scrolls inside itself if it overflows.

## 6. Style

- House style from `tokens.css` and `components.css` (`hs-card`, `hs-btn`, section labels).
- New classes are page-local in `index.css`, under the existing `dash-` prefix (not `cc-`, which belongs to the shell).
- Red only for overdue, orange for due ("attend to"), teal for done and for Today's outline.
- No icons. Uppercase labels are letterspaced.
- Light and teal modes come from tokens, with no fixed colours.
- `ci/style-check.js` must pass.

## Checks

- New `ci/smoke-dashboard-routines.sh`:
  - **Keys filtering:** an owner, an accounts login and a workshop login each get exactly their slots, in order.
  - **Morning check:** due, then done after `POST` Done.
  - **Stock count:** overdue and due from seeded periods, done after counting.
  - **Board count:** due in the window, later outside it.
  - **Pay run review:** later, then due on review day, then done when every sheet is ticked.
  - **Loans:** due and overdue from unchecked months.
  - **Recurring tasks:** a person rule and a department rule give slots, overdue, then done after the task is done, then later with the next date. Slots past 8 are counted in `more`.
  - **End-of-shift report:** "Not on today's board" when the worker has no row.
- Route check: the server still boots (every `/api` route has an access value).
- Page check (local harness): the dashboard loads with no console errors for owner, accounts and workshop logins, on a Monday, a mid-week day and a Friday (the days rule).
- Screenshots of the three users for Todd at 1440 x 900 and 1366 x 768 before pushing.
- `package.json` and `package-lock.json` go to 0.2.35.

## Open defaults (Todd may change)

- An item due yesterday and not done shows both in Yesterday (Left undone) and in Today's Overdue.
- Board count has no overdue state: after the 7th an unfinished count goes back to "Next 25th", as the status line does today.
- Supplier statements and the invoice round-up are never red, because nothing sets a deadline for them.
- The pay run review counts as overdue from the Saturday after its review day.
- At most 8 recurring-task slots per person; the rest are "n more".
- Workshop logins see only their own board rows; schedulers and the owner see every row.
- Planner items run up to 7 days ahead in "Then".
- Undated tasks show at most 3, at the foot of Today.
