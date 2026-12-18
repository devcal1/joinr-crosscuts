# Crosscuts status

Read this right after `CLAUDE.md`. The stages, numbered steps (e.g. M2 · 3.1) and clear points are defined in `docs/plans/roadmap.md`. This file is the current state only: rewrite it in place, keep it under 4 KB, and put what happened (releases, checks, approvals) in `docs/plans/history/YYYY-MM.md`.

## Start here (2026-12-18)

- **Released: 0.2.53**: app `b63f0b6`, store `52dcf1f`, installed 2026-12-18.
- **0.2.54 committed locally (`609b8c9`), NOT pushed:** Todd said "Not yet" (2026-12-18). The board never makes a job, money to the cent, Monthly suppliers (migration 087), supplier account fixes. On his yes: push app, CI green, then store. Details: `history/2026-12.md`. Next migration **088**.
- **0.2.55 committed on local branch `efficiency-0.2.55` (on top of 0.2.54), NOT pushed:** efficiency work, no migration. `efficiency-2026-12-18.md`. Push both together (only 0.2.55 publishes) or 0.2.54 alone first.
- **Next action:** Todd sets up Resend (`how-to-send-invoices-by-email.md`; DNS at GoDaddy, mail on Google), then the MYOB catch-up and the checks in `invoice-lanes-plan.md` section 3. Then a test invoice, a manual test reminder, and reminders to Ready for approval. Also: switch off unwanted Catalogue filter items. Leftovers: `review-2026-12-18.md`. Never push a pre-rewrite branch.
- **Check:** the NAS copy due Sat 2026-12-19 01:30.
- **Known:** the shared menu bar at 1366 px wide slightly overlaps the Admin badge and Planner button. % complete's Ordering share can drop when order lines are added. Supplier POs show no units since 0.2.44 (Todd's choice; check the first with edging or boards). The project page has no colour box for handles, so fill those in from Orders & materials.
- **Todd to know:** no screen creates paint orders since 0.2.32; Edge stocktake starts empty; the workshop role has no tasks or messages.
- **Open, Todd to say:** Bring back paint ordering? Dashboard open defaults: `dashboard-plan.md`. Stage history only for audit.view?

## Todd's live to-dos (as of 2026-12-02, "if not done")

- Fill in Employees from the signed paper forms; set the qualifications list (0.2.28).
- Set the default suppliers per section on the Users page (0.2.26).
- Resend setup, then a test invoice, then a manual test reminder, then turn reminders to Ready for approval.
- Type pay surnames.
- Alarm codes and times; add vehicles.
- Monthly stock: Send to monthly order for any fortnight counted but not ordered (0.2.27).
- Deferred by Todd: the phone End of shift test and other phone features.

## Open items

- **Not tested:** printing on paper (0.2.26 to 0.2.29); the phone order list scrolls sideways (0.2.26).
- **Joinr:** quote PDF is live (2026-11-23). Any Joinr change needs "THIS WILL TOUCH JOINR" and two new yeses. Still open, each needing his yes: stale Joinr docs; Joinr's weekly Dependency audit fails; dev's stored Crosscuts secret hash mismatch; worktree `tenon-quotr-j5` and branch `j5-quote-pdf` remain.
- **Defaults left as built:** print pages use a Print button; the order print letterhead is the banner only; New job card needs jobs.view.
- **Review sheets (untracked):** one folder per feature under `review/`. Demo data: `.dev/theme-demo` (3260), `.dev/inv-demo` (3262), `.dev/agents-demo` (3272, stand-in Claude), `.dev/digest-demo` (3274), `.dev/guard-demo` (3276, stand-in Joinr 4993), `.dev/om-build` (3282), `.dev/oc-build` (3284), `.dev/docs-demo` (3290).
- **Light/Teal follow-ups:** in Teal a purple-hued worker's pale chip is close to the lavender ground (left as is; Todd to say).
- **Loose folder:** `.claude/worktrees/agent-ac9491aae1dcf7179`; its `node_modules` links to the main copy, so unlink that first.
- **GitHub Support:** Todd to send `review/github-support/request.txt` (plan section 5).

## Where else to look

- `docs/plans/decisions.md`: standing decisions (don't re-ask).
- `docs/plans/history/`: one file per month, every release, check and approval.
