# Accounts > Invoices tab and job % complete: plan

Status: **decisions taken by Todd 2026-12-06 (below); built locally as 0.2.37 with migration 075 (not pushed). Todd signed off the index change (one live invoice per part) the same day.**

Mockups: `review/invoices/job-split.html` (job page split, chose C), `review/invoices/invoices-page.html` (Invoices page, chose A), `review/job-percent/index.html` (% complete, chose look C).

## 1. Invoices tab: decisions (Todd, 2026-12-06)

1. **Sending moves the stage.** Today a stage change makes an invoice due; from now on each invoice part has a stage where it becomes **ready** and a stage the job **moves to** once it is sent. A job sitting at a part's "ready" stage with that part unsent is **held up** and is priority (orange) on the Invoices page.
2. **Default split and stages:** Deposit 10%: ready at Won, sending moves to Projects. Progress 50%: ready at Ordering, sending moves to Ready to cut. Final 40% + extras: ready at Complete, sending moves to Invoiced.
3. **Sent means either** emailed through Resend or Mark sent by hand.
4. **Job page:** split bar (mockup C). One bar across the job value; drag teal dividers or click a part to type an exact %; Add part; Reset to default; sent parts are locked.
5. **Invoices page:** priority groups (mockup A): Held up, send now (oldest wait first) / Coming up next / Sent, waiting for payment. Totals strip on top. Click a row to open the same split bar beneath it. Email and Mark sent on each held-up row.
6. **Hand moves still allowed, with a warning** ("The 50% invoice hasn't been sent. Move anyway?"); the invoice stays in Held up until sent.
7. **Company default** (Invoices > Settings) applies to **new jobs only**; existing jobs keep their split unless changed by hand.
8. **Menu:** new "Invoices" first under Accounts; "Overdue client invoices" stays as it is.

## 2. % complete: decisions (Todd, 2026-12-06)

1. **Model: stage plus steps.** Quoted 5; Won 10; Projects 15 to 35 (+5 per project step ticked: drawn, check measured, nested, order list ready); Ordering 40 to 60 (share of order lines ordered); Ready to cut 65; On board 70 to 90 (latest production stage, spread over the steps that apply); Complete 95; **Invoiced 100** (Todd chose 100 at Invoiced, not at payment). Never goes back within a stage.
2. **Look C: the stage line fills.** On the job page the stage steps become one rail filling teal up to the %; elsewhere a short row of pips and the number.
3. **Shown everywhere except the board:** job page, Pipeline and Projects cards, Jobs list, project page, Projects dashboard, main dashboard rows, Invoices page, Accounts tables, search. Not the schedule board or Workers (would need a board exception).
4. **Stage %s editable** by Todd on an Admin settings page, starting from the table above.
5. Left as default (Todd may change): Lost shows the word, no bar; Archived shows 100 if it was complete or invoiced first, otherwise no bar.

## 3. Build notes (to settle in the contracts)

- The invoice code allows one live deposit, progress and final per job (`KINDS`, the one-live-per-kind index) and a fixed 10/50/40 (`lib/invoices.js suggestedCents`). Custom splits with extra parts need a per-job parts table (migration 075, additive) plus a part kind; existing deposit/progress/final rows map to parts 1 to 3.
- Today's triggers (deposit due on Send to Ordering or first schedule, progress on materials ordered, final on completed; issuing the final sets Invoiced) change to "ready at stage"; issuing alone no longer moves the stage, sending does.
- A new `lib/jobprogress.js` works out the % on the server. Merge the stage lists duplicated in `job.js` and `pipeline.js` at the same time.
- Live data (Todd, 2026-12-06): **no back-catalogue.** Only jobs that reach a "ready" stage after the release count as held up; older unsent parts show in Coming up next. Record the release date (a setting, like `invoices.reminders_on_since`) to decide it.
