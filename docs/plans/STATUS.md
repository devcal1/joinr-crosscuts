# Crosscuts status

Read this right after `CLAUDE.md`. The stages, numbered steps (e.g. M2 · 3.1) and clear points are defined in `docs/plans/roadmap.md`. This file is the current state only: rewrite it in place, keep it under 4 KB, and put what happened (releases, checks, approvals) in `docs/plans/history/YYYY-MM.md`.

## Start here (2026-12-16)

- **Released: 0.2.48** Admin > Documents (migration 084, `documents-plan.md`) and job numbers that follow the Joinr quote number (migration 085 with a backfill, `job-number-plan.md`): app `df65c25`, image `0.2.48@sha256:48a02a5d9d4e137bd97d2919ac81da352263bb6d321e228b242a30d6a178f196`, store `68f0fa9` installed. **Built, not pushed: 0.2.49** (migration 086). After it: migration 087, version 0.2.50.
- **Next action:** Todd's OK to push 0.2.49 (`invoice-lanes-plan.md`: lanes, MYOB catch-up, Bank feeds, invoice PDF). Then he: Business details, next number, catch-up, quote logo file. Separate OK: clear the old sample picture from GitHub (plan section 5). Also: Todd switches off unwanted items on Admin > Catalogue filter, and presses Use revision 2 on job 20 (115 Osbourne).
- **Check:** the NAS copy due Sat 2026-12-19 01:30.
- CLAUDE.md is near its 14,000 byte cap: a new rule needs something shortened first.
- **Known:** the shared menu bar at 1366 px wide slightly overlaps the Admin badge and Planner button. % complete's Ordering share can drop when order lines are added. Supplier POs show no units since 0.2.44 (Todd's choice; check the first with edging or boards). The project page has no colour box for handles, so fill those in from Orders & materials.
- **Todd to know:** no screen creates paint orders since 0.2.32; Edge stocktake starts empty; the workshop role has no tasks or messages.
- **Open, Todd to say:** keep future months quiet on Supplier accounts? Bring back paint ordering? Remove the remaining drawer read routes and the old drawers how-to? Dashboard open defaults: `dashboard-plan.md`. Stage history only for audit.view?

## Todd's live to-dos (as of 2026-12-02, "if not done")

- Fill in Employees from the signed paper forms; set the qualifications list (0.2.28).
- Set the default suppliers per section on the Users page (0.2.26).
- Resend setup, then a test invoice, then a manual test reminder, then turn reminders to Ready for approval.
- Type pay surnames (also editable from the Employees Edit dialog).
- Alarm codes and times; add vehicles.
- Monthly stock: Send to monthly order for any fortnight counted but not ordered (0.2.27).
- Deferred by Todd: the phone End of shift test and other phone features.

## Open items

- **Not tested:** printing on paper (0.2.26 to 0.2.29); the phone order list scrolls sideways (0.2.26).
- **Joinr:** quote PDF is live (2026-11-23). Any Joinr change needs "THIS WILL TOUCH JOINR" and two new yeses. Still open, each needing his yes: stale Joinr docs; Joinr's weekly Dependency audit fails; dev's stored Crosscuts secret hash mismatch; worktree `tenon-quotr-j5` and branch `j5-quote-pdf` remain.
- **Defaults left as built:** print pages use a Print button; the order print letterhead is the banner only; New job card needs jobs.view; deleting an order line keeps its stock reservation. Known gap: the job Overview has no heading to badge.
- **Review sheets (untracked):** one folder per feature under `review/`. Demo data: `.dev/theme-demo` (3260), `.dev/inv-demo` (3262), `.dev/agents-demo` (3272, stand-in Claude), `.dev/digest-demo` (3274), `.dev/guard-demo` (3276, stand-in Joinr 4993), `.dev/om-build` (3282), `.dev/oc-build` (3284), `.dev/docs-demo` (3290).
- **Light/Teal follow-ups:** in Teal a purple-hued worker's pale chip is close to the lavender ground (left as is; Todd to say).
- **Agent worktrees:** five from 2026-12-03, one from 2026-12-06 (% complete, merged) and `closeout` from 2026-12-11 (merged, released) under `.claude/worktrees/`; remove with Todd's OK.

## Where else to look

- `docs/plans/decisions.md`: standing decisions (don't re-ask).
- `docs/plans/history/`: one file per month, every release, check and approval.
