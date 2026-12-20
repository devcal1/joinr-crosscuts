# Simplify Crosscuts: plan

Staff feedback (Todd, 2026-12-20): too confusing, too much information, too many menus. Seven section reviews are in `review/simplify/` (untracked; open `index.html`). Todd approved **stage 1** on 2026-12-20: build, test, commit locally, don't push. Stages 2 to 4 each need his decisions first.

| Stage | What |
|---|---|
| 1. Quick relief (0.2.60) | This page, below |
| 2. Right screen for each person | View-only board (new board exception); short Orders page for people who only add items; Leave opened to Scheduling; Automatic messages list |
| 3. One place per thing | Job and project page; Orders by supplier; one Stock page; Invoices with Payments and overdue; one Photos page; People |
| 4. Menu and dashboard | The new bar and MENU; dashboard tidy; alerts only for news |

## Stage 1 rules

- No control, fact or permission is lost. What moves is listed in the review's "Where everything went" tables; where this plan and a review differ, this plan wins.
- Nothing overdue, failed or about money owed is ever folded away.
- No migration, no new setting, no new permission key. No page merges, no page addresses changed, except the new `/settings.html`.
- Element ids stay (smoke tests and scripts find them), and so do the API routes.
- A fold is a native `<details>` with its key fact in the `<summary>`, shut on load. It opens itself when the address names something inside it, or when it holds an error.
- House style as CLAUDE.md; `node ci/style-check.js` passes; Dark, Light and Teal all read properly.

## Stage 1 pieces

**A. Photo admin: change many photos at once** (`admin.html/js/css`, `routes/photos.js`, `ci/smoke-m3-photos.sh`)
- A tick box on each row, "Select all shown", and a bar fixed to the foot of the window while anything is ticked: "N selected", Mark Finished, Mark WIP, Add a tag, Link to a job, Clear. Ticks are dropped when the filters change, so nothing unseen is ever changed.
- One new route, `POST /api/photos/bulk`, `photos.admin`: `{ids: [1 to 500], set: {wip?, addTag?, jobId?}}` with exactly one thing to set, the same checks as `PATCH /api/photos/:id`, all in one transaction, one audit row per changed photo written the way PATCH writes it. An unknown id refuses the whole request. The page sends more than 500 in batches and reports how many were done if one fails.
- No bulk delete (not asked for, and it can't be undone).

**B. Settings gets its own page** (`users.html/js/css`, new `settings.html/js/css`, `lib/pages.js`, the links to `users.html#...`, `ci/smoke-*.sh` that read those cards)
- `/settings.html` (`users.admin`) holds every card under the user list: business details and invoicing, job % complete, default suppliers, Joinr, invoice email, department helpers (with its own key, as now), backups. One section shows at a time from a list on the left, named in the address (`#backups`). Board lead and Shift report reminder leave the invoice card for their own section, "Jobs and the board"; each section saves only its own fields.
- "Needs attention" on top lists what is failed or not set, from what the page already loads; hidden when there is nothing.
- `/users.html` keeps the list, Add user and the user's details, with a link to Settings. Old `/users.html#backups` style addresses go to the same section on Settings.
- The menu entry, Admin > Settings, is added by the coordinator in `shell.js`.

**C. Accounts folds** (`payruns.*`, `invoices.*`, `ci/smoke-m8-payruns.sh`, `ci/smoke-invoice-lanes.sh`)
- Pay runs: Who's on the pay run, Public holidays and Pay rules fold, with the count, the next holiday and the rule figures in their summaries. A pay run whose review is overdue says so in red on its row (the dashboard's own rule, not a new one).
- Invoices: in Not raised, a job waiting on a value is one line (name, number, stage, Set value, More); More opens the rest of today's card. Every other card, lane and total is unchanged. "Settings" reads "Default split". The intro paragraph stays (its removal is for Todd to decide).

**D. Workshop pages** (`maintenance.*`, `shift.*`, `ci/smoke-m27-workshop-manager.sh`, `ci/smoke-m25-shift.sh`)
- Maintenance: Due now first (overdue in red), then Coming up by date, then Paused folded. A row opens its dialog, which holds Edit, Pause or Resume, and Delete. The explanation folds under "How this works".
- End of shift: Send report and Add note in a bar fixed to the foot; a status line at the top (Not sent yet, or Sent and the time, with jobs, photos and issues); tap targets at least 48 px. Another job sits behind a button. The unlinked-login message tells the person to ask the office.

**E. Pipeline cards** (`pipeline.*`, `ci/smoke-m3-pipeline.sh`)
- The card is the link (a real link, so it works with the keyboard and opens in a new tab), with one Move button. Dragging is unchanged. Open, Project and + Me leave the card: the job page has both the project page link and Add me.
- Complete, Invoiced, Lost and Archived are a narrow stack on the right: each still takes a dropped card, shows its count, and opens to its list on a click.

**F. Coordinator** (`boards.css`, `orders.css`, `shell.js`, `index.js`, `reserve.*`, version, docs)
- Layout faults: the Board stocktake List tab's name column, and the All order lines actions running off at 1440.
- Words: Admin > Tasks reads "Recurring tasks"; the dashboard says "Alerts", not "Notifications".
- Version 0.2.60, how-to docs, history, STATUS, one full local smoke run.
