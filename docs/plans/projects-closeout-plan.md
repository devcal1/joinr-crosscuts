# Projects close-out buttons: plan (approved by Todd 2026-12-11)

Todd's ask (2026-12-11): on the Projects list (Show all owners / My projects), shortcut buttons with confirmations to mark a job cancelled, complete or archived. Mockup: `review/projects-closeout/index.html`.

## What exists today
- The list is `projects.html` + `projectsdash.js` (`pjMineAll`), fed by `GET /api/my-projects` (`lib/projectsteps.js` `myProjects`: `design.view`; "all owners" only for `users.admin`). It shows live jobs only: stage won, projects, ordering, ready_to_cut or on_board, not archived. `notes.html` holds a copy of the markup, but `projectsdash.js` exits unless the path is `/projects.html`, so that copy is dead.
- Stored stages (`lib/jobstage.js` STAGES): quoted, won, design_ordering (shown Projects or Ordering), ready_to_cut, on_board, complete, invoiced, lost, archived, plus the `archived` flag, which is tied to the archived stage.
- Hand moves: `POST /api/job-records/:id/stage` (`jobs.edit`) with the pipeline rules; `PATCH /:id` is the admin override. Lost and archived are manual targets. **Complete is derived**: it comes from Finish week, from Confirm complete (`POST /api/job-records/:id/confirm-complete`, owner or admin, only after "Installed"), or an admin's PATCH.
- Nothing means "cancelled" for a won job. **Lost** is the nearest (the Joinr guard also says "move this job to Lost").
- Existing wording: Pipeline asks "Move to X anyway?" only for an unsent invoice; the job page asks "Move {job} from A to B?".

## Proposed buttons (Option A, recommended; Option B is one CLOSE JOB button opening the same choice)
- **Cancel job**: stage Lost, with an optional reason kept in the audit entry. Red (destructive). Popup says the customer pulled out.
- **Complete**: stage Complete (completed date today). Greyed until the job is on the board. For an installed job it uses Confirm complete.
- **Archive**: stage Archived and the archived flag. Plain outlined.
- The buttons show on every row of My projects and All projects. A closed job leaves the list; a toast offers Undo.

## What each does (from the code)
- Cancel and Archive take the job off To start (`jobstage.js` moveStoredStage). Invoices are **not** voided: unpaid ones stay in Accounts. Orders: Lost keeps them; **Archived hides the job's order lines from Orders** (`lib/orders.js` `j.archived = 0`), including ones ordered and not yet received. Stock reservations and open tasks/issues stay as they are; auto planner items and the shift page drop the job.
- Complete makes the final invoice fall due (`invoices.onCompleted`), and is the only action that raises money.
- **Blocker:** a job with current or future board days cannot be moved by hand (`ON_BOARD_MSG`, applies to admins too). Many closes are exactly these jobs, so the button must either refuse ("take it off the board first") or remove the days. Recommended: remove current and future days in the same transaction, warn with the dates, admins only (it needs `board.edit` as well as `jobs.edit`; no role has both except admin).
- The Joinr link is untouched and Joinr is not told.

## Confirmation wording
Title "Cancel {job}?" / "Mark {job} complete?" / "Archive {job}?", one plain line of what it does, then a "Before you confirm" list built from the job: unpaid or unsent invoices, board days, To start, orders in transit, open tasks and issues; or "Nothing is waiting on this job". Buttons: KEEP JOB / CANCEL JOB (red), NOT YET / MARK COMPLETE, KEEP JOB / ARCHIVE JOB. A closing line says how to undo.

## Undo
- Lost and Archived: move back from Pipeline (Show lost and archived) or the job page's stage line, anyone with `jobs.edit`; archived flag clears itself. Moving back to Ready to cut re-adds To start.
- Complete: an admin can move it back from the job page; others can only archive. Final invoice already raised stays.

## Permissions
`jobs.edit` for Cancel and Archive (Projects role, admin, anyone granted it). Complete: the project owner or admin when installed (existing rule), admin only otherwise. Jobs with board days: admin only. Everyone else sees no buttons. Server rechecks; the list only hides.

## Files to change
A new `POST /api/job-records/:id/close` {action, reason} in `routes/jobs.js` plus `GET /:id/close-preview` for the warnings (new `lib/jobclose.js`, calls `jobstage`); `projects.html`, `projectsdash.js`, `notes.css` (or new `closeout.css`); `how-to`; bump version. Migration: none (082 stays free).

## Tests
Smoke: each action on a clean job; on a job with unpaid invoice, ordered lines, To start row, board days (rows removed, past days kept); owner versus non-owner versus admin; Complete not installed; stale `from` gives 409; undo; audit entry holds the reason.

## Decided (Todd, 2026-12-11; these win over the text above)
1. Layout A: Cancel job, Complete and Archive on every row.
2. Jobs with board days: the confirmation lists the dates and crew, then today's and later days come off the board. Past days stay. Admins only for these jobs.
3. Cancelled is its own label: the stage stays `lost`, plus additive columns from migration 083. It shows as Cancelled with its reason wherever a Lost job shows.

Defaults Todd has not been asked about: Archive only warns about ordered lines it hides; Complete on a job not yet installed is admin only; Undo is offered after each close.
