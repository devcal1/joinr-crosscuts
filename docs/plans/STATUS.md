# Crosscuts status

Read this right after `CLAUDE.md`. The stages, numbered steps (e.g. M2 · 3.1) and clear points are defined in `docs/plans/roadmap.md`. This file is the current state only: rewrite it in place, keep it under 4 KB, and put what happened (releases, checks, approvals) in `docs/plans/history/YYYY-MM.md`.

## Start here (2026-12-09)

- **Released: 0.2.42** Joinr revision guard (`joinr-revision-guard-plan.md`), migration **079**: app `139221e`, CI run 48215254120 green, image `0.2.42@sha256:06a6ac00a69455e3621b6a914b43f19d124bdc902f85dea806f600db38eb4513`, store `038769b` pushed 2026-12-09. Next migration **080**, next version **0.2.43**.
- **Next action:** Todd presses Use revision 2 on job 20 (115 Osbourne), the only job out of step. 0.2.42 is installed (079 applied). Joinr S26 is live (2026-12-09): New revision on a won quote now sends an `unwon` item with status `cancelled`; contract v6 is identical in both repos (`b760a707…`).
- **Unpushed:** docs commits after `4ad1077` (STATUS, history, contract v6 `528a1e1`).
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
- **Review sheets (untracked):** `review/theme/`, `review/supplier-notes/`, `review/job-merge/`, `review/employee-merge/`, `review/dashboard/`, `review/dashboard-build/`, `review/invoices/`, `review/job-percent/`, `review/invoices-build/`, `review/agents/`, `review/agents-digest/`, `review/joinr-guard/`. Demo data: `.dev/theme-demo` (3260), `.dev/inv-demo` (3262), `.dev/agents-demo` (3272, stand-in Claude), `.dev/digest-demo` (3274), `.dev/guard-demo` (3276, stand-in Joinr 4993).
- **Light/Teal follow-ups:** in Teal a purple-hued worker's pale chip is close to the lavender ground (left as is; Todd to say).
- **Agent worktrees:** five from 2026-12-03 and one from 2026-12-06 (% complete, merged) under `.claude/worktrees/`; remove with Todd's OK.

## Where else to look

- `docs/plans/decisions.md`: standing decisions (don't re-ask).
- `docs/plans/history/`: one file per month, every release, check and approval.
