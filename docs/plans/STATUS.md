# Crosscuts status

Read this right after `CLAUDE.md`. The stages, numbered steps (e.g. M2 · 3.1) and clear points are defined in `docs/plans/roadmap.md`. This file is the current state only: rewrite it in place, keep it under 4 KB, and put what happened (releases, checks, approvals) in `docs/plans/history/YYYY-MM.md`.

## Start here (2026-12-07)

- **Released: 0.2.38** = the Ordering helper (Claude), migration **076** (`agents-contracts.md`, how-to `how-to-department-helpers.md`). App pushed 2026-12-07 (CI run 47763171381 green, image `0.2.38@sha256:9949595e…`); store `801bdf0` pushed. 
- **Built, not pushed: 0.2.39** (migration 077): HELPER tab everywhere but Board/Workers, drag-to-widen, helper covers Projects (`agents-contracts.md` s.13). Awaiting Todd's look and push yes. Next: migration 078, version 0.2.40. His Ordering handbook still says no stage moves.
- **Next action:** Todd has updated to 0.2.38 and set up Users > Department helpers (2026-12-07); try ASK ORDERING on Orders (it shows only once set up and under the cap). Release 2 (Monday digest) later.
- **0.2.37 changes behaviour:** invoices fall due at the split's ready stages and sending moves the job on (details in `invoices-tab-plan.md`).
- **Known:** the shared menu bar at 1366 px wide slightly overlaps the Admin badge and Planner button (not fixed). % complete's Ordering share can drop when order lines are added.
- **Open, Todd to say:** keep future months quiet on Supplier accounts? Bring back paint or drawer ordering? Optional 0.2.33 tidy-ups (hidden Projects/Intake in `notes.html`, unused drawer/paint routes). Dashboard open defaults: `dashboard-plan.md`. Stage history only for audit.view (job history tab for all?).
- **Todd to know:** no screen creates paint orders or places drawer orders since 0.2.32; Edge stocktake starts empty. The workshop role still has no tasks or messages, so those parts stay hidden for workshop logins.

## Todd's live to-dos (as of 2026-12-02, "if not done")

- Fill in Employees from the signed paper forms; set the qualifications list (0.2.28).
- Set the default suppliers per section on the Users page (0.2.26).
- Fill in Business details (they print on POs).
- Resend setup, then a test invoice, then a manual test reminder, then turn reminders to Ready for approval.
- Type pay surnames (also editable from the Employees Edit dialog).
- Alarm codes and times; add vehicles.
- Monthly stock: Send to monthly order for any fortnight counted but not ordered (0.2.27).
- Deferred by Todd: the phone End of shift test and other phone features.

## Open items

- **Not tested:** printing on paper (0.2.26 to 0.2.29); the phone order list scrolls sideways (0.2.26).
- **Joinr:** quote PDF is live (2026-11-23). The yeses are spent: any Joinr change needs "THIS WILL TOUCH JOINR" and two new yeses. Still open, each needing his yes: stale Joinr docs; Joinr's weekly Dependency audit fails; dev's stored Crosscuts secret hash mismatch; worktree `tenon-quotr-j5` and branch `j5-quote-pdf` remain.
- **Defaults left as built:** print pages use a Print button; the order print letterhead is the banner only; New job card needs jobs.view; deleting an order line keeps its stock reservation. Known gap: the job Overview has no heading to badge.
- **Review sheets (untracked):** `review/theme/`, `review/supplier-notes/`, `review/job-merge/`, `review/employee-merge/`, `review/dashboard/`, `review/dashboard-build/`, `review/invoices/`, `review/job-percent/`, `review/invoices-build/`, `review/agents/`. Demo data: `.dev/theme-demo` (3260), `.dev/inv-demo` (3262), `.dev/agents-demo` (3272, stand-in Claude).
- **Light/Teal follow-ups:** in Teal a purple-hued worker's pale chip is close to the lavender ground (left as is; Todd to say).
- **Agent worktrees:** five from 2026-12-03 and one from 2026-12-06 (% complete, merged) under `.claude/worktrees/`; remove with Todd's OK.

## Where else to look

- `docs/plans/decisions.md`: standing decisions (don't re-ask).
- `docs/plans/history/`: one file per month, every release, check and approval.
