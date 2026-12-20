# Simplify Crosscuts: plan

Staff feedback (Todd, 2026-12-20): too confusing, too much information, too many menus. Seven section reviews are in `review/simplify/` (untracked; open `index.html`). Todd approved stage 1 on 2026-12-20 and the rest on 2026-12-21: build, test, commit locally, don't push.

| Stage | What | State |
|---|---|---|
| 1. Quick relief (0.2.60) | Pieces A to F, at the foot | Built 2026-12-20, not pushed |
| 2 to 4, as one release (0.2.61) | Pieces M and 1 to 9, next | Approved 2026-12-21, building |

Todd, 2026-12-21: first "I approve of the 'Alternative: trimmed department menus', 'With the suggested merges'", then "I approve of the remaining before/afters in the index demo". So the menu is option B, with the entries of the index page's combined list, and every before/after on the index page is approved.

## 0.2.61: rules for every piece

- **What to build** is the picture pair on `review/simplify/index.html` and its "Try it" mockup. The section's `proposal.md` gives the detail and its "Where everything went" table is the checklist: every control and fact must end up where it says. Where this plan differs, this plan wins.
- **Only what the index page shows or says.** Ideas that are only in a proposal are not approved; "Not in this release" lists them.
- Nothing is lost: no control, fact or permission. Nothing overdue, failed or about money owed is ever folded away or hidden.
- **No migration, no change to stored rows, no new permission key.** New settings only where a piece says so, in the existing settings table.
- A page joined into another forwards: one line in `FORWARDS` in `lib/pages.js`, keeping its `PAGE_ACCESS` line, so the old address, with its query, lands on the same thing. Update the app's own links, alerts and emails to the new address. Already stored alerts must still open the right thing.
- Each part of a joined page is shown only to people who hold the key the old page needed, and the server still checks it. Never load or send data for a part the person may not see.
- Element ids and API routes stay where the thing still exists, so the smoke tests and scripts keep finding them.
- House style (CLAUDE.md, `style-exceptions.md`); Dark, Light and Teal; 1366 and 1440 wide, and 390 wide where staff use a phone. Text wraps, never cut short. Wide tables scroll in their own box.
- The words: Project manager (never Owner or Unassigned: "No project manager"), jobs (not projects), Alerts (not Notifications), New from Joinr (not Intake), Labelled (not Reserved) for the receiver's button.

## 0.2.61: pieces

**M. Menu** (coordinator; `shell/*`, `lib/pages.js` FORWARDS, `server.js`). The department's name only opens its list, with Notes last. One page in a department is a plain link. Phones fold each department.

| Department | Entries |
|---|---|
| Scheduling | Board, Morning check, Leave, Workers, Notes |
| Projects | Projects, Jobs, Pipeline, Tools |
| Ordering | Orders, Deliveries, Stock |
| Accounts | Invoices, Pay runs, Supplier accounts, Loans and AMEX (tabs), Reports (tabs: Reports, BAS sales), Bonuses (owner), Notes |
| Workshop | End of shift, Maintenance, Vehicles (accounts staff too), Notes |
| Photos | Photos |
| Admin | People, Documents, Audit, Settings, Alarms (owner), Notes |

Recurring tasks is an admin-only tab of Tasks. The bell panel folds a run of the same kind of alert into one line.

**1. Scheduling** (`schedule.js/css`, `availability.*`, `routes/availability.js`, `notes.*`, `morningcheck.js`, `board-exceptions.md`)
- View-only board, board exception 11: for a login that can't edit the board, the controls it can't use are not drawn, as TV mode already hides them. `jobs.edit` holders keep renaming a job and saving row notes. For everyone who can edit, and in TV mode, print and the JPG, nothing changes at all.
- Leave: `/availability.html` keeps its address, is titled Leave, opens with `leave.edit` (page and API; the API refuses others), and is laid out as the mockup.
- Morning check and Needs install date sit above the note wall for `board.edit`.

**2. Job page** (`job.*`, `jobs.*`, `jobnotes.js`, `jobmaterials.js`, `comments.js`, `jobquote.js`, `project.*`, `projectorder.*`)
- As `after-job.html`: header with More, tabs with counts, Overview of Needs attention, Progress, Project steps and Details; stage bar on Overview only.
- `/project.html?id=N` forwards to `/job.html?id=N`. First prove Send to order card covers all that the project page's finalise and send did (a changed list sent again as a new revision); if not, keep that action on Orders & materials.
- Job summary and Project notes stay **two stored texts**: both show on the Notes tab, each edited in place. Joining them changes stored data and needs Todd.

**3. Orders** (`orders.*`, `jobcards.js`, `stockorders.js`, `supplierorder*.js`, `orderui.js`)
- As `after-orders.html`: To order by supplier with Late on top, then On order, By job, All lines; one Add an item. People who can't mark orders get the short page. The Send to order card dialog does not change.

**4. Stock and Deliveries** (`stock.*`, `boards.*`, `edges.*`, `reserve.*`, `deliveries.*`)
- `/stock.html` holds four lists: Hardware and consumables, Boards, Edge tape, Reserved for jobs; `boards`, `edges` and `reserve` forward to theirs. Edge tape stays two lists (Todd, 2026-12-04); the page says which one reservations draw from. Jobs cut 100% stays on End of shift and here.
- Deliveries by supplier order, as `after-deliveries.html`, with "All N received".

**5. Accounts and Projects home** (`invoices.*`, `accounts.*`, `overdue*.js`, `suppliers.*`, `projects.*`, `intake.*`)
- Invoices has three views: Lanes, All invoices, Payments and overdue. The third stays at `/accounts.html`, its layout unchanged, under the same row of views. Its reminder status line only reads the setting. The Invoices intro goes.
- Supplier accounts: a month that has not started opens minimised; the legend once; the help text in the Monthly suppliers popup.
- Projects home as `after-projects.html`.

**6. Photos** (`search.*`, `admin.*`, `photoapprove.*`, `routes/photos.js`)
- One page, `/search.html`, as `after-photos.html`: for `photos.admin`, the menu bar and the tabs Library, To approve, Kept off search, with Select, Add photos and the photo's details. Everyone else gets exactly today's photo search, and the server never sends them a waiting or kept-off photo. The slider always starts on Finished. `admin` and `photoapprove` forward.
- Deleting many photos at once asks first and says how many and that it can't be undone.

**7. People** (`employees.*`, `users.*`)
- `/employees.html` becomes People, as `after-people.html`: File, Qualifications, Admin log and Documents need `accounts.view`; Login and access needs `users.admin`; the alarm chip needs `alarms.manage`. A login with no employee file shows as "Login only". `users.html` forwards. No stored data is merged or linked.
- Permissions in plain words: "Can do N of M", Add an exception, Show all.

**8. Settings and automatic messages** (`settings.*`, `benchtopadmin.*`, `catalogue.*`, the timers in `lib/` and `server.js`)
- Benchtop lists (rows as text, Edit per row), Catalogue filter (owner only) and the photo tagging machine become sections. Old pages forward.
- Automatic messages: every message Crosscuts sends by itself, who gets it, when, and a switch. Only the owner can change one, checked by the server and audited. Off means nothing is sent, checked in each timer. Stored in the settings table; a message with no stored value keeps doing what it does today, except that **task reminders and recurring tasks coming due start Off**, since the dashboard and Tasks already show them. Backup failures can't be switched off. Overdue reminders to clients show their state here and keep their own settings and who may change them (Todd, 2026-12-20). This work must never turn a client message on.

**9. Dashboard and Tasks** (`index.*`, `tasks.*`, `admintasks.*`, `taskui.js`, `lib/mywork.js`, `lib/routines.js`)
- Dashboard as `after-dashboard.html`: same routines, same three days; empty halves one line; text wraps; one Alerts line.
- Tasks as `after-tasks.html`: counts on the views, overdue first, repeats of one recurring task stacked (Done ticks the oldest), and Recurring as an admin-only tab. New task box: title, who and date, the rest under one link.

## Not in this release (only in a proposal, or needs Todd)

Joining Job summary and Project notes; one edge tape list; linking office logins to an employee file; the board on a phone, Finish week on one line and the row icons; Loans showing three months; Vehicles as one table; Audit in plain words; the Planner's New event box; the small Tools fixes.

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
