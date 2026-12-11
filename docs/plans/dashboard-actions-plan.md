# Dashboard: one-click buttons and the board half (0.2.46)

Approved by Todd 2026-12-11: option A of `review/dashboard-actions/`, plus "the buttons, once pressed, will need a greyed out undo in case someone makes a mistake". Builds on `dashboard-plan.md`.

## Buttons
Shown only where the login can already do the job. Teal does it on the spot; grey opens the page.

| Line | Button | Asks first | Undo |
|---|---|---|---|
| Delivery (order line, stock item) | Received | Deliveries popup (date, note) | back to ordered; the note stays |
| Task; recurring task or maintenance routine | Done | no | reopen |
| Invoice due | Paid (dated today) | yes | unpaid |
| Inspection, vehicle booking | Done | yes | back to booked |
| Planner item | Done | no | untick |
| Due routines, Waiting on you, overdue invoices, rego, check measures | Open, Count, Review, Confirm, Order | opens the page | none |

- A pressed line stays in place, struck through, with a grey Undo, until the end of the day (it survives a reload).
- A planner tick is yours only: it changes nothing on the planner or on anyone else's dashboard.

## Data
Migration 082 (additive): `dashboard_done` (user, day, item key, the line as shown). `GET/PUT/DELETE /api/dashboard/done`, access login, own rows only. GET drops a row whose task, delivery, invoice, inspection or booking has since been put back elsewhere.

## Board half
- The bottom of each day column lists that day's board rows: Installing, then Manufacturing, each with the job, % complete, Starts / Day n of m / Last day, and the crew in their worker colours. Board rows leave the top list.
- A job's days are counted across the week before, this week and the next ones fetched, so a run over a weekend is one run.
- Workshop logins see only their own rows. No board.view: no board half.
