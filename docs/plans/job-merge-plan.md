# Job merge plan (0.2.33)

Todd, 2026-12-04: jobs typed freehand on the board ("echuca st") often duplicate a real job ("THC 10 Echuca St") or a Joinr quote. Goal: one source of truth per job. Decisions (all Todd, 2026-12-04): build all three parts in one release; a merged duplicate is **deleted** after everything has moved; anyone who can edit jobs may merge and link; the board picker is board exception 9.

## Why duplicates happen today

- Board week panels reuse a job only on an exact, case-insensitive name match (`public/schedule.js` ~830); otherwise `POST /api/rows` makes a new `board_quick_add` job.
- The To start list (`POST /api/jobs/backlog`) always makes a new job.
- Joinr won quotes auto-link only to a job with the same `quote_number` (`lib/intake.js` autoDecide), which board jobs never have.

## 1. Smart job picker on the board (board exception 9)

> **Changed by Todd, 2026-12-18:** the board never makes a job. The board's picker lists only jobs already in Crosscuts (no Joinr quotes, no "Create new job" line). `lib/boardpick.js` takes a job id, a Joinr quote only when a job already holds it (else 400 "That Joinr quote has no job in Crosscuts yet. Make the job on Projects > Jobs first, then pick it here."), or the exact name of one live job (else 400 "Pick a job from the list. To add a new job, use New job on Projects > Jobs first."). The bullets below about "Create new job", picking a quote making the job, and Enter creating a job describe 0.2.33 and no longer apply. Jobs the board made before then keep `source = board_quick_add` and still show under Possible duplicates.

- The Add job inputs in the week panels and To start keep their size and place. The native `<datalist>` is replaced by a suggestion list under the input.
- Matching: every word typed must appear somewhere in the job's name, job number, quote number, client or site address (case-insensitive, any order). Best matches first (name starts-with, then whole-word matches, then most recent).
- Lists live (non-archived) jobs, then open Joinr quotes from `joinr_open_quotes` (status sent) that have no job yet, shown as "JRQ… · client · address · QUOTE". Last line always: "Create new job '<typed text>'".
- Picking a job reuses it (week panels and To start alike; To start moves the existing job into the backlog if it is not already there; adding a job to this week or a later one takes it out of To start, 0.2.53).
- Picking a Joinr quote creates the job from it: name = the quote's label/address, `quote_number`, `joinr_quote_url`, client and site filled, source `board_quick_add`, `external_ref` left empty, so when the quote is won the existing auto-link (same quote number) attaches it instead of creating a second job.
- Enter with nothing highlighted keeps today's behaviour (exact match or create). Keyboard: up/down/Enter/Escape.
- Screen only: `exportJpg()` and print never show inputs, so nothing to mirror. Rows, columns and sizes unchanged.
- One shared server endpoint does the search (`GET /api/job-records/search?q=`), used by the board, the merge dialog and the link dialog.

## 2. Merge into another job

- On the job page Overview: "Merge into another job" (needs the jobs edit permission). Also offered from the Possible duplicates list.
- Pick the job to keep (same search). A confirm dialog shows both jobs and counts of what will move (board weeks, notes, photos, tasks, orders, invoices, planner events, files), and says the duplicate is deleted and this cannot be undone. When the duplicate has its own invoice split, which is dropped, it says so with both splits (0.2.53).
- One transaction, repointing every reference from the duplicate to the kept job (all tables listed in the investigation: week_rows, backlog, photos, invoices, orders, inspections, tasks, production_stages, joinr_intake, planner_events, paint_order_lines/jobs, stone_orders, bonuses, team_tasks, job_people, job_materials, dept_tasks, benchtop_plans, project_order_lists, job_steps, check_measures, job_issues, production_days, stock_reservations, job_cuts, job_notes, comments/follows (entity_type job), notifications entity and `/job.html?id=` links, shift_reports.job_ids JSON).
- Empty fields on the kept job are filled from the duplicate (client, address, dates, quote number, value, notes appended). The kept job's name and stage win.
- Clashes:
  - Same week on the board: the duplicate's people and day flags move into the kept job's row for that week; the duplicate's row is removed.
  - One-per-job rows where both have one (backlog, job_steps, production days/stages, job_people, follows, job_materials same key, paint_order_jobs): the kept job's row stays, the duplicate's is dropped.
  - Valuable one-per-job records where both have one (benchtop plan, job cuts, bonus, a live invoice of the same kind, project order list of the same revision): **the merge is refused** with a message naming the clash, so nothing of value is thrown away.
  - Both jobs linked to different Joinr quotes (`external_ref` or different quote numbers): refused. If only the duplicate is linked, its link moves to the kept job.
- Then the duplicate job row is deleted. The audit log records "merged job #A 'echuca st' into #B 'THC 10 Echuca St'" with the counts (the audit log is append-only; old entries keep the old id).
- `pay_days.job` text, stone order text copies and supplier order snapshots are left as they are (free text / frozen records).

## 3. Link to a Joinr quote, and Possible duplicates

- Job page Overview, on a job with no Joinr link: "Link to Joinr quote". Search open Joinr quotes (sent or won) by number, client or address. Linking sets `quote_number` and `joinr_quote_url` and fills empty client/site/value. If the quote is already won and waiting in the intake inbox, it uses the existing intake link (`intake.linkTx`), so full quote and materials arrive at once.
- Projects > Jobs: a "Possible duplicates" section (shown only when there are any) listing board-typed jobs (`source = board_quick_add`, not linked to Joinr) whose words match another live job or an open Joinr quote, each with "Merge into…" or "Link to quote" and "Not a duplicate" (remembered, so it stops showing).

## Data

- Migration 073 (additive): `job_not_duplicate(job_id, other_kind, other_id)` for "Not a duplicate". No other schema change.
- Version 0.2.33.

## Checks

- Unit/smoke: merge moves every referenced table (a test that fails if a new table with `job_id` is added and not handled), clash refusals, Joinr quote pick and later auto-link on win, To start reuse.
- Screenshots of the picker, merge dialog, link dialog and duplicates list in Dark, Light and Teal for Todd before any push.
