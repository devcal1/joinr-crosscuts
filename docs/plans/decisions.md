# Crosscuts decisions on record (don't re-ask)

Moved word for word from `docs/plans/STATUS.md` on 2026-12-02. Standing decisions by Todd; add new ones here, dated.

- 2026-12-31 (Todd): **five rules after the 0.2.71 review** (0.2.72). (1) Boards cut after they were counted come off the count at Finish. (2) A stock delivery received after Have was typed is added to Have at Finish. (3) A part-reserved line still orders the full quantity, with a note. (4) A material line may be changed after it is ordered; the job and the order show in orange that they differ. (5) A new start date on a recurring task cancels its open task for the old date, unless someone has changed it or commented on it.
- 2026-12-23 (Todd): **office phones use Crosscuts in the browser, reached through a Cloudflare Tunnel with Cloudflare Access** (`phone-access-plan.md`): no new phone app; no Tailscale on the phones; home-screen install; the one tunnel hostname is the only thing exposed (LAN and Tailscale unchanged).
- 2026-12-22 (Todd): **supplier lines and individual invoices move both ways** (0.2.67): Move to individual invoices takes the supplier off Monthly suppliers from then on (no repeat made); Make a supplier account on a payee that is already a supplier goes back to that supplier, and a repeating invoice stops repeating.
- 2026-12-21 (Todd): **MYOB catch-up removed**: page, button, routes; recorded MYOB invoices stay (Take back stays for them).
- 2026-12-21 (Todd): **after un-issue and re-issue, overdue reminders start again from the first.**
- 2026-12-21 (Todd): **un-issue an invoice** (`invoice-unissue-plan.md`, 0.2.66): an issued invoice, sent or not, with nothing paid can go back to an editable draft; it keeps its number and is issued again with the same one; the job's stage is left as it is (re-sending doesn't move it again); a ticked Entered in MYOB is cleared with a reminder to fix it in MYOB.
- 2026-12-20 (Todd): **one source of truth for invoices** (`invoice-one-source-plan.md`): Accounts > Invoices is the only place invoices are made, issued, sent and resent. A job's Invoices tab lists what is issued, with future ones greyed, and can change how the job is invoiced; access unchanged (project managers still don't see it). Overdue client invoices is renamed **Overdue Invoices**, a report with Bank feeds merged in (layout B: report left, payments right); chasing stays there. A typed amount suggests matching invoices, picked with a confirmation. A split part typed in dollars keeps that amount when the job value changes. The final covers any difference when the value changes after a part is issued (job value less what is issued).
- 2026-12-16 (Todd): **invoice lanes, bank feeds, new invoice PDF** (`invoice-lanes-plan.md`): Invoices page becomes lanes (B); jobs with no value stay in the lanes; invoice PDF design C, payment first; accounts@ as the contact; Crosscuts sends, MYOB gets a copy; one catch-up screen for invoices MYOB already dealt with; bank feeds for anyone with `invoices.edit`; part payments kept on their own dates; the old sample invoice picture is to be cleared from the repo and its history.
- 2026-12-11 (Todd): **dashboard one-click buttons and the board half: option A** (`review/dashboard-actions/`, `dashboard-actions-plan.md`): each day column is split, things to do on top and that day's board underneath; Received, Done, Paid and link buttons on the lines; every pressed button leaves a greyed-out Undo.
- 2026-12-11 (Todd): **projects close-out buttons** (`projects-closeout-plan.md`): Cancel job, Complete and Archive on every Projects row, with confirmations; they take today's and later board days off (admins only for such jobs); a cancelled won job shows as Cancelled, not Lost.
- 2026-12-11 (Todd): **Reconciled on individual invoices: option B** (`review/invoice-reconciled/`): the statements' REC tick replaces the M (MYOB) column; Entered in MYOB stays in the invoice popup only.
- 2026-12-07 (Todd): **the helper covers Projects too.** The Ordering helper is widened to Projects work (one helper, not a separate Projects helper): status per job across active jobs, past-job lookups, and Projects admin. It may prepare, for the person to confirm: tick/untick steps and book/mark done/cancel check measures; add material and hardware lines and set colour, finish, supplier, brand, code; set the project owner; and **move a job's stage** (typed CONFIRM). A separate Projects handbook sits beside Todd's Ordering handbook.
- 2026-12-07 (Todd): **the helper is everywhere, from a tab.** A slim "HELPER" tab on the right edge of every page except Board and Workers (and never in TV mode, login or setup) opens and closes the chat; the chat carries on as the person moves through Crosscuts. The header "ASK ORDERING" buttons go. The chat is widened by dragging its left edge.

- 2026-12-07 (Todd): **the helpers stay on topic.** After the rehearsal (it wrote a poem when asked): a helper only helps with its own department's work and declines anything else in one sentence, offering a department lookup instead. A fixed rule in `lib/agents/prompt.js`, not the handbook.
- 2026-12-07 (Todd): **the Ordering helper does the work, not just answers** (`agents-plan.md` section 4, replaces the narrower draft list). It can prepare, for the person to confirm: add, change, remove (To order) and cancel (ordered) order lines; mark ordered (makes the PO); receive; monthly stock lines; Stock list items and targets; stock reservations; notes and tasks. **One card per line**, except mark ordered, which is one card per supplier order (one PO). **Hard-to-undo changes (remove, cancel, mark ordered) need CONFIRM typed.** A request from someone without the key becomes a **suggestion to Todd**: approving saves it as Todd, declining tells the asker.
- 2026-12-07 (Todd): **department reference agents (Sonnet 5.5), direction only, nothing built yet.** Approach A (built into Crosscuts: the server calls the Claude API with the Anthropic Node SDK, its tools wrap existing `lib/` functions, and it acts as the logged-in user within their feature keys, with tool calls audited) plus D (scheduled digests into Alerts/Messages/Notes, on the same tools). Not Managed Agents and not a sidecar container. **Ordering goes first.** The first release can **read and prepare confirm-to-save drafts** (order line, note, task), and nothing saves without the user's click through the normal code paths. Owner-only areas never go to Anthropic: payroll, pay runs, bonuses, employees, alarm codes, loans. Claude drafts the Ordering handbook from the plans, docs and code; Todd corrects it; it then lives as an editable page in Crosscuts. Spend cap **US$50 a month** on the API account: the agents pause with a note when it's reached. Plan details (`agents-plan.md` section 10): the panel opens from "ASK ORDERING" in the Orders, Deliveries and Stock order headers; `agent.ordering` goes in the ordering, workshop_manager and design_pm presets plus admin and owner; conversations kept 90 days; **only the owner edits the handbook**; the digest goes Monday 07:00 as a bell to order managers plus a post in the Ordering channel; the rehearsal may spend up to US$15, asked again before running.
- 2026-12-06 (Todd): **Accounts > Invoices tab and job % complete** (`invoices-tab-plan.md`): sending an invoice (email or Mark sent) moves the job to its next stage; default 10% Won→Projects, 50% Ordering→Ready to cut, 40% + extras Complete→Invoiced; job page split bar (C); Invoices page priority groups (A); hand moves allowed with a warning; company default applies to new jobs only; Invoices sits first in the Accounts menu beside Overdue; no back-catalogue of held-up jobs. % complete: stage plus steps, stage line fills (C), 100% at Invoiced, everywhere except the board, stage %s editable in Admin. Migration 075 replaces the one-live-per-kind invoice index with one live invoice per part (non-additive; Todd signed off the same day).
- 2026-12-04 (Todd): **employee merge, archive, one way in (0.2.34)** (`employee-merge-plan.md`): Admin > Employees "Add employee" is the only place a new person is made (with "Also put on the board"); the Workers page add box becomes "Put an employee on the board" (board exception 10); a merged duplicate is archived and marked merged, never deleted, and merges can't be undone; archiving an employee who is a board worker archives the worker too, and Restore brings both back.
- 2026-12-04 (Todd): **job merge (0.2.33)** (`job-merge-plan.md`): smart job picker on the board, Merge into another job, Link to Joinr quote and a Possible duplicates list, all in one release. A merged duplicate is **deleted** once everything has moved (audit log records it). Anyone who can edit jobs may merge and link.
- 2026-12-04 (Todd): **slimmer menus (0.2.32).** Ordering and Projects message boards hidden (Notes pages stay, by URL); clicking Projects opens `/projects.html` (Projects dashboard and Intake inbox, no notes wall). Pipeline in Projects only. Benchtops is a tile on Projects > Tools, not a menu item. Drawer order and Paint order pages removed (APIs and data kept). Edge stocktake added as a copy of Board stocktake with its **own separate list, starting empty**; edge tape already on the board list stays there and job edging reservations keep using it (no data moved).
- 2026-12-04 (Todd): **Supplier accounts notes and files: option C** (`supplier-notes-plan.md`, `review/supplier-notes/`): orange left edge on a line with a note, a note card on hover/focus of the name, a teal FILE tag (also on individual invoices), MISSING inside the empty Total box, "N notes, N files" in the month summary.
- 2026-12-02 (Todd): **per-user light mode** approved as the tenth house-style exception: Light B (cool grey) palette, toggle in the account menu, dark the default; the board follows the theme (board exception 8), the board JPG follows the theme, worker chips use a pale light pair; print never changes. See `theme-plan.md`.
- 2026-10-13 (Todd): **one top header on every page.** The board and Workers carry the shared menu bar (board: merged, week buttons/PDF/JPG in a strip under it); photo search, login and setup stay without it. Department menus open on hover with a mouse. Ask Todd about any other outlier page.
- 2026-10-11 (Todd): **an invoice always has a value.** A deposit, progress or final for a job with no value waits as `pending` ("Needs value"; the job's value holders and accounts are told) and falls due the moment the job gets a value (job PATCH or Joinr Link). Un-waive returns it to pending while there is still no value. The Friday round-up counts those waiting.
- 2026-10-11 (Todd): **passwords last 6 months** (182 days, `users.password_changed_at`, migration 015 stamps every existing password at release). Checked at sign-in only, so a running session (the TV) is never cut off by the clock. **The server now enforces must-change-password**: until it is changed, the API serves only `/api/auth/me`, `/password` and `/lock` (403 `mustChangePassword`). Changing a password still signs that user out everywhere else. No account is exempt (Todd: no exemption for the TV account).

- M6 (2026-10-11): won quotes land in a "New from Joinr" inbox (Accept / Link / Ignore); Claude builds both sides, the Joinr side on a `tenon-quotr` branch under that repo's rules with nothing merged, deployed or migrated in production without Todd's go; Link offered when the quote number matches an existing job; value = Joinr job total inc GST without options; first sync starts from now with a one-off import button. See `m6-plan.md` §10.
- 2026-10-11 (after M5): over-days outlines only the extra day(s) beyond a worker's pattern; 0.1.6 not released yet (keep developing); next is M6 Joinr intake.
- M5 (2026-10-11): board exception approved (four marks/controls + idle 5-minute reload, mirrored in JPG/print; CLAUDE.md rule 7); part-time = days a week + optional regular day off; stage at Finish week optional with a smart default and only applicable stages; whole-day leave; TV reloads every 5 minutes when idle. See `m5-plan.md` §11.
- M4 (2026-10-11): every office user sees every task (Mine is the default view); channels All + Accounts + Design/PM + Scheduling, fixed; report library for Todd and all accounts staff, soft remove by the uploader or Todd; a weekday 7:00 Sydney task reminder; comments and messages not editable (remove own, Todd removes any). See `m4-plan.md` §13.
- Cutover (2026-10-11): users and settings re-created by hand after the load; freeze on the Friday after Finish week; two-week fallback; Todd runs the Umbrel terminal with Claude guiding. See `docs/cutover.md`.
- Invoices: Crosscuts issues them (numbered CC-, GST-inclusive, PDF via print), re-keyed into MYOB; split 10/50/40 (kept 2026-10-11 despite the sample's 30%); quote number on the job and on the line. See `m2-plan.md` §10 and `m2-contracts.md` §10–§11.
- The `/api/tags` WIP was left behind; a new version comes in M3.
- Crosscuts started empty; live data is copied only at cutover.
- The job-stage backfill rule was approved as written. The orphan `day_flags` sweep (migration 005) was approved.
- Moved into the Tenon store (not a separate store). App id `tenon-joinr-crosscuts`, display name "Joinr Crosscuts".
- Stage hooks:
  - Finish-week "not started" sends the job back to `ready_to_cut`.
  - A completed job placed back on the board becomes `on_board`.
  - Deleting a row doesn't change the stage.
- Follow-ups agreed in principle, each as its own release with Todd's OK: Node 24 (chosen over 22 on 2026-10-10, with better-sqlite3 12.9.0 released first), sharp 0.35, and Actions versions. That is M1.1 (steps in the roadmap).


## Named exception approvals (moved from CLAUDE.md on 2026-12-02)

The rules themselves live in CLAUDE.md "Look and feel" (style) and `docs/plans/board-exceptions.md` (board layout). These are who approved them and when.

- Board layout (non-negotiable 7), all approved by Todd: house-style re-theme 2026-10-10; menu bar 2026-10-13; M5 marks 2026-10-11; M26 "Installed" label 2026-10-26 (PM confirmation of completion); TV mode 2026-11-11; Weekend column 2026-11-11; Weekend leave 2026-11-13; Smart job picker 2026-12-04; Workers add from Employees 2026-12-04 (exception 10: the Workers add box becomes a pick list of current employees, "Put on board").
- Style exceptions, all approved by Todd: worker colours and board icons 2026-10-10; planner layer markers 2026-10-11; menu department rules 2026-10-12 (orange for Ordering added by Todd the same day); Notes paper 2026-10-16, five-week layout and the optional day tag 2026-11-11 (it was a column per weekday); Notes reacts thumbs-up 2026-10-16, thumbs down, laughing and sad 2026-11-11; loading cursor 2026-10-18; Benchtop designer shape diagrams 2026-10-24; red new badges 2026-11-20; Order card note icon 2026-12-10 (`ci/style-check.js` allows that one drawing, `oc-noteicon`, once, in `ordercard.js` only).
- Detail moved here from CLAUDE.md on 2026-12-10 (Todd: shorten those two entries to make room for the note icon, rules unchanged):
  - **Notes reacts:** the four marks are inline SVG line drawings in ink, no fill, one stroke weight. People give each mark once. `ci/style-check.js` allows inline SVG in `notes.js` only (besides the other named exceptions).
  - **Loading cursor:** it shows while a page is loading, when a link has been clicked and the next page is on its way, and while a save, move or upload you started takes over 0.3 s. The Joinr dot is the mark from Joinr's `docs/brand/logos/joinr-mark.svg` (the spectrum circle on the ink tile), unaltered, pulsing by swapping a few sizes. The shared shell sets it on every page that loads the shell and on login, setup and photo search.
- Teal mode (Todd, 2026-12-04): a third look beside Dark and Light, palette A, lavender ground with teal still the working accent; behaves like Light (board chips, JPG, print, TV login). Plan: `docs/plans/theme-teal-plan.md`.
- Browser clock and calendar glyphs on time and date inputs are allowed (not icons): Todd, 2026-10-16.
- 2026-12-08 (Todd): **Monday Ordering digest** (`agents-digest-plan.md`, 0.2.41, migration 078): the channel copy shows as "Ordering helper" (new `messages.via` column); helpers switched off means no digest at all (no key, cap reached or a failed call still send figures only); the digest page is open to `orders.view`.

## 2026-12-09: Joinr revision guard (`joinr-revision-guard-plan.md`)

After 115 Osbourne St kept revision 1's value and Materials when revision 2 was won, Todd chose: a job out of step with Joinr (a different revision won, or the quote not won) is blocked from ordering and invoicing; a value difference alone is not blocked; an admin may go ahead anyway with a typed reason (audited); the bell also goes to the job's project manager and the order managers; and a "Use revision N" button brings the job into step.

## 2026-12-09: Orders & materials revamp and catalogue filter (mockups `review/orders-materials/`)

Todd chose: the job's Orders & materials tab becomes **layout B, status lanes** (Needs a person, To order by supplier, Ordered with overdue first, In); Mark ordered and Receive work from the lanes for anyone with the order keys; order lines typed straight into Orders show in their own "Added by hand" group under the lanes; a quiet one-line count at the foot names the quote items the filter left out. Drawers are ordinary material lines from now on, **for new quotes only** (existing jobs and their drawer grid lines are left as they are). A **Catalogue filter** page (owner only, in the Admin menu) switches each Joinr catalogue item (section + name) on or off as an order line; switching one off drops its not-yet-ordered lines on every job, while ordered or received lines stay.
Follow-ups the same day: switching an item back on returns its lines to each job as unsent (removed To order lines are not restored); old jobs' drawer grid order lines become orderable like any plain line (code only, data untouched); the job tab's "Add a line" always makes a material line in the lanes (no direct order line from the job tab).

## 2026-12-10: Send to order card (mockup `review/order-card/`)

Todd asked for a big bold "Send to order card" button on a job's Orders & materials tab that opens a popup listing every line, editable, with Save & send: the final check list before ordering (colours etc.). Todd chose: a line in a coloured section with no colour **blocks sending** (fill it in or untick the line); once sent, lines still To order **stay editable in the popup and Save & send updates the card on Orders**, while ordered and received lines show locked.
Changes the same day: the popup has no Unit or Brand column, and **new order lines leave both out of their text** (just the number; since moved to the Qty column, see below); Notes is a small line-drawn icon that opens the note under the line (Todd asked for the icon: a style exception for this popup only, to be added to CLAUDE.md with the build).

After the build, the same day, Todd decided:

- **The quantity goes in the Qty column, not the text** (`orders.quantity`): "White HMR 16mm carcass, White, Matt", Qty 22. This holds for every way a material line becomes an order line. Lines already on Orders are not rewritten; an old one whose text or quantity is changed in the popup gets the new text and its Qty together.
- **The note icon goes in CLAUDE.md** by shortening the Loading cursor and Notes reacts entries (detail above), with the 14,000 byte cap unchanged.

## 2026-12-14 and 15: Admin > Documents and job numbers (0.2.48)

- **Documents:** anyone with `accounts.view` sees and changes everything there; folders are made by the users; the expiry bell goes to the uploader and admins, 30 days before (`documents-plan.md`).
- **Job numbers:** a job takes its Joinr quote number (JRQ2701) as its job number wherever it has one; without a quote it keeps a generic J- number (`job-number-plan.md`).

## 2026-12-17: the client invoice's logo

Todd chose the landscape logo (shield with CABINETS, the version for light paper) over the shield alone and the dark square tile on the quotes. `public/assets/invoice-logo.svg`, cropped to the artwork.

## 2026-12-16: the client invoice's font (`invoice-lanes-plan.md`, 0.2.49)

Todd chose **Inter, on the client invoice only**, so it matches the Joinr quotes. It is the twelfth named style exception: `ci/style-check.js` allows Inter in `invoice.css` and nowhere else. The files are in `public/fonts/` with their licence.

## 2026-12-18: after the full code review (`review-2026-12-18.md`)

Todd answered each of these one at a time:

- **Backups:** a kind of backup that has ever worked and is now "off" (its config files are gone) counts as overdue and rings the bell.
- **Old drawer grid lines stay hidden** from New supplier order and its print. This replaces the 2026-12-09 "orderable like any plain line" there; they are ordered from the Orders list.
- **Cut 100% takes all the job's reserved stock off on hand, labelled or not** (replaces m27 contract section 5's "confirmed only").
- **The 76-hour fortnight minimum applies to everyone**, part-timers included.
- **Sick during booked leave:** the pay run keeps suggesting annual leave (the earlier entry), though the board shows Sick.
- **Audit log:** timesheet, pay person and pay run entries show only to people with `accounts.view`.
- **Return visits:** a completed job put back on the board has its installed date cleared (the old one stays in the audit log).
- **Replacement invoices** keep a typed Bill to name, ABN and address; the due date is worked out afresh.
- **To start:** adding a waiting job through a week's Add job box takes it out of To start, as dragging does.
- **The board reloads itself** when the server has a new version, but never while someone is typing or has something open.
- **Maintenance:** deleting an item cancels its open Workshop tasks.
- **Vehicles and bookings:** a save over someone else's newer change is refused with a message.
- **Job merge** says when the duplicate's custom invoice split will be dropped.
- **Dashboard open issues** count live jobs only.
- **Employee merge:** the person stays on the pay run if either file was on it, noted in the log.
- **Bank feeds:** a payment with the same date, amount and reference as one already there asks first.
- **A draft whose due date is before its issue date** can be issued, after a warning.

## 2026-12-18: board jobs, money to the cent, Default suppliers

- **The board never makes a job.** Its Add job boxes and To start add take only a job already in Crosscuts (a Joinr quote only if a job already holds it; a typed name only if exactly one live job has it). New jobs come from New job on Projects > Jobs or from Joinr.
- **Money is shown to the cent** wherever practical ($8,551.90, never $8,552). Chart axis ticks may stay rounded.
- **Supplier accounts: option A** (`review/supplier-defaults/`): a Default suppliers list that every month starts from, in Todd's order, with Add to <month> for one-offs. A change to the list applies from the current month on; earlier months stay as they were. Called **Monthly suppliers** (not "default", which the Users page uses for ordering). Months stay **A to Z**. A line marked Paid **can** be removed from a month by an admin only, after a warning that its payment leaves that month's total (undoable).
- **Make a supplier account** on an individual invoice moves the invoice into that month's supplier line: amount, ticks and the same file; description, due and paid dates go into the line's note.
- **After a save, a supplier line's status note** clears after 4 seconds and never squeezes the name.

## 2026-12-18: efficiency review (`efficiency-2026-12-18.md`)

- **Employee merge copies:** archive, then tidy up. The nightly backup puts each in an encrypted archive, then removes the loose copy.
- **Old drawers:** only the uncalled code goes. The read routes, the how-to and all data stay.
- **CLAUDE.md:** the full wording of the twelve style exceptions lives in `style-exceptions.md`; CLAUDE.md keeps one line each.
- **Docs commits:** STATUS and history updates go in the same commit as the work, with one docs-only commit after each release.

## 2026-12-19: Finished and WIP photos

- The Discord #site-photos pictures go in as **WIP**; everything already in Crosscuts is **Finished**.
- Photo search gets a three-way slider, Finished / All / WIP (mockup A, `review/photos-wip/`). It always starts on Finished.
- End of shift photos go in as WIP. Photos added on a job's page will too, and both wait for approval before photo search (`photo-approval-plan.md`).
- Anyone with Photo admin can approve. Two ways to say no: Keep off search (stays on the job) and Delete.

## 2026-12-20: simpler pages

- Staff find Crosscuts too confusing: too much information, too many menus. Every page gets simpler **without losing a function** (`simplify-plan.md`).
- Build **stage 1 (quick relief)** first. Page merges, menu changes and defaults wait for Todd's answers, one at a time.
- **All automated sends stay off** until Todd turns them on himself. New automatic messages ship switched off.

## 2026-12-21: simpler pages, the rest (0.2.61)

- **Menu: trimmed department menus, with the merges** (option B, `review/simplify/shared/after-menu.html`). A department's name only opens its list; its Notes page is the last line (reverses 2026-10-23); a department with one page for you is a plain link (reverses 2026-10-12). Entries as `simplify-plan.md` piece M: Availability is **Scheduling > Leave**, opened by `leave.edit` (reverses 2026-10-16); Morning check is its own line; Overdue Invoices is a view of Invoices, **Payments and overdue** (reverses 2026-12-20); Edge stocktake, Board stocktake, Stock order and To reserve are one **Stock** page (reverses 2026-12-04); Loans and AMEX share an entry, and Reports and BAS sales; Vehicles under Workshop only; Bonuses under Accounts; Users and Employees are **People**; Benchtop lists and Catalogue filter are Settings sections; Recurring tasks a tab of Tasks; Photos one page.
- **Every before/after on `review/simplify/index.html` is approved**: view-only board (board exception 11), the job page with the project page folded in (reverses 2026-10-25 and the Overview of 2026-11-23), Orders opening on To order by supplier (reverses 2026-11-18 and the stock month cards of 2026-11-25), Deliveries by supplier order, the dashboard (one Alerts line, empty halves folded), Tasks with stacked repeats, Settings with Automatic messages.
- **Automatic messages:** only the owner switches one. Task reminders and recurring tasks coming due start Off; every other staff message keeps working as before until he switches it. Client reminders keep their own setting.
- Job summary and Project notes stay two texts; one edge tape list, office logins linked to a file and the other proposal-only ideas wait (`simplify-plan.md`, "Not in this release").

## Workshop clock (Todd, 2026-12-21; `clock-plan.md`, mockups `review/clock/`)

- Staff clock in and out on the two workshop tablets: **name tiles (mockup A), then their own 4-digit PIN**. Everyone on the pay run shows. Lunch is chosen at clock-out (None, 30, 45, 60 min).
- Times are **rounded to the nearest 15 minutes**, and the exact press is kept too. Clock times **pre-fill** Start, Finish and Lunch on the pay run; Accounts checks and corrects. A forgotten clock-out is flagged (Check) and the person is asked next morning; a pay run can't be finalised while a day says Check. On-site days stay typed by Accounts.
- The tablets use their own "Workshop clock" login, under the six-month password rule (no exemption, as the TV).
- 0.2.62 build (Todd, 2026-12-21): **migration 092 OK** (rebuilds `user_roles` for the `clock` role, as 017 and 021; no row changed). **Admins keep `clock.use`** (they can open the clock page; clocking still needs the person's PIN). **A day still open or not clocked out says Check and blocks finalise** until Accounts types the finish and presses Looks right.

## Delete a job (Todd, 2026-12-21; `job-delete-plan.md`, mockups `review/job-delete/`)

- **Delete job…** in the job's More menu, below Link to a Joinr quote. **Admins only**, and only a job with **nothing attached**; otherwise it says what the job has and offers Archive or Merge. Can't be undone; the audit log keeps the job's details. No Select on the Jobs list.
- 0.2.63 build (Todd, 2026-12-21): **untouched invoices Crosscuts made by itself** (never issued, sent, paid or edited) **go with a deleted job**; any other invoice still blocks. **No job number is ever reused**, typed quote numbers included: a number that belonged to a deleted job is refused, and an automatic path (Joinr) gets a J- number instead.

## MYOB catch-up quick buttons (Todd, 2026-12-21; `catchup-quick-plan.md`)

- One-click **Paid** per part: suggested amount, no number, issue and paid dates **not known** (kept out of date-based reports); parts with no suggested amount can't use it.
- **Archive job** per job on MYOB catch-up, open to `invoices.edit` holders on that page only (board-day jobs still need an admin).

## Changed in Joinr: choose the right version (Todd, 2026-12-21; `joinr-choose-plan.md`, mockup `review/joinr-choose/`)

- Acknowledge is replaced by a Job / Joinr choice per difference (starting on Joinr), with All Joinr, All job and Save choices. Not won or deleted: keep it, open in Joinr, or move to Lost. A "Choose which is right…" line stays while the job and Joinr differ. Issued invoices never change.
- MYOB catch-up: Accounts may undo only archives made on the catch-up page (0.2.64).
- 0.2.65 rule (Todd, 2026-12-21): when a newer revision is won, taking Joinr's **value or materials** moves the job onto it and lifts the hold; keeping both as the job leaves it on the old revision, still on hold.

## Un-issue an invoice (Todd, 2026-12-21; `invoice-unissue-plan.md`)

- An issued invoice, sent or not, with nothing paid, can be put back to draft and corrected. It keeps its number; the job's stage is left alone; a MYOB tick is cleared with a reminder to fix MYOB.

## Phone access mockups (Todd, 2026-12-23; `phone-access-plan.md`, `review/phone-access/`)

- Approved: the phone board (whole weeks, view only, future weeks below; board exception 12), short job view, photos, End of shift and the not available page. Planner: option E, diary tiles, opening on the week, with 2 weeks and Month.
- Map: a Maps button only (the recommended option, taken as part of "all approved").

## Access away from the workshop (Todd, 2026-12-23; `phone-access-plan.md`)

- Through a Cloudflare Tunnel with Cloudflare Access (emailed code), then the Crosscuts login. Never Tailscale for staff. Address on thcabinets.com.au; allowed: any @thcabinets.com.au address plus named extras.
- What each role gets is section 1a of the plan. Admin (other than Todd), Ordering, Showroom and Clock get nothing.
- Sign-in length: 4 months wanted; Cloudflare's longest is one month, so one month.
- **Clocking in and out stays on the workshop tablets only** (Todd, 2027-01-01; reverses the 2026-12-23 wish to clock from a phone).

## Staff views on the phone (Todd, 2027-01-01, going through Sam's, Aaron's and Brady's phones)

- **Phone board:** one week at a time, this week first; swiping shows the weeks either side.
- **Scheduling (Sam, Aaron) adds jobs and staff on the phone board**, only jobs already in Crosscuts. Everyone else only looks (reverses "view only for everyone").
- **Workshop (Brady) gets Photos.**
- **End of shift, per job:** Manufacturing: cutting, assembling, painting, installing hardware, ready to install. Installing: delivered, need to return to install, finished with issues, finished. Finished needs photos.
- **Where the office sees it:** the job page and the Morning check, plus alerts to the project manager and Scheduling for need to return, finished with issues and finished.
- **Plan leave** in everyone's own menu, two weeks' notice at least; sooner, talk to Todd in person. **Only Todd approves**; Scheduling sees what is waiting.
