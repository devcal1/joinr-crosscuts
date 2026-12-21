# Crosscuts status

Read this right after `CLAUDE.md`. The stages, numbered steps (e.g. M2 · 3.1) and clear points are defined in `docs/plans/roadmap.md`. This file is the current state only: rewrite it in place, keep it under 4 KB, and put what happened (releases, checks, approvals) in `docs/plans/history/YYYY-MM.md`.

## Start here (2026-12-21)

- 0.2.59 still to check, signed in: the new invoice pages, the photo slider, migrations 087 to 090, the first nightly backup with any employee merge copies. Next migration **093**.
- **Released: 0.2.61** (with 0.2.60; no migration). Todd to check the new pages. Todd to say: CLAUDE.md rule 7 to name board exception 11; the permission names; Maintenance coming due On or Off; TV mode's row icons.
- **Released: 0.2.62, the workshop clock** (migrations 091, 092). Todd: Update, clock login, PINs, one tablet, paper alongside.
- **Released: 0.2.63, delete a job** (no migration). **Built, not pushed: 0.2.64** (catch-up Paid, Archive job), **0.2.65** (Changed in Joinr: choose per difference). No migrations.
- **Automated sends:** all off until Todd turns them on himself.
- **Discord photos:** done 2026-12-20 (2,774 as WIP). Todd can remove its Discord bot. Check the next NAS copy (+1.6 GB).
- **One source of truth for invoices** is done (`invoice-one-source-plan.md`). Todd's MYOB catch-up comes before any real invoice is sent.
- **Resend works.** Next for Todd: the MYOB catch-up, the checks in `invoice-lanes-plan.md` section 3, a manual test reminder, then reminders when he's ready. Leftovers: `review-2026-12-18.md`.
- **Check:** the NAS copy of 2026-12-19, and backups since umbrelOS 2.1.1.
- **Known:** the shared menu bar at 1366 px wide slightly overlaps the Admin badge and Planner button. % complete's Ordering share can drop when order lines are added. Supplier POs show no units since 0.2.44 (Todd's choice; check the first with edging or boards). The project page has no colour box for handles, so fill those in from Orders & materials.
- **Todd to know:** no screen creates paint orders since 0.2.32; Edge stocktake starts empty; the workshop role has no tasks or messages.
- **Open, Todd to say:** Bring back paint ordering? Dashboard open defaults: `dashboard-plan.md`. Stage history only for audit.view?

## Todd's live to-dos (as of 2026-12-02, "if not done")

- Fill in Employees from the signed paper forms; set the qualifications list (0.2.28).
- Set the default suppliers per section on the Settings page (0.2.26).
- Switch off unwanted Catalogue filter items.
- Type pay surnames.
- Alarm codes and times; add vehicles.
- Monthly stock: Send to monthly order for any fortnight counted but not ordered (0.2.27).
- Deferred by Todd: the phone End of shift test and other phone features.

## Open items

- **Not tested:** printing on paper (0.2.26 to 0.2.29); the phone order list scrolls sideways (0.2.26).
- **Joinr:** quote PDF is live (2026-11-23). Any Joinr change needs "THIS WILL TOUCH JOINR" and two new yeses. Still open, each needing his yes: stale Joinr docs; Joinr's weekly Dependency audit fails; dev's stored Crosscuts secret hash mismatch; worktree `tenon-quotr-j5` and branch `j5-quote-pdf` remain.
- **Defaults left as built:** print pages use a Print button; the order print letterhead is the banner only; New job card needs jobs.view.
- **Review sheets (untracked):** one folder per feature under `review/`. Demo data: `.dev/joinrchoose-demo` (3298, stand-in Joinr 4993), `.dev/catchup-demo` (3296), `.dev/jobdel-demo` (3294), `.dev/clock-demo` (3292), `.dev/inv-demo` (3262), `.dev/agents-demo` (3272, stand-in Claude).
- **Light/Teal follow-ups:** in Teal a purple-hued worker's pale chip is close to the lavender ground (Todd to say).
- **Loose folder:** `.claude/worktrees/agent-ac9491aae1dcf7179` (unlink its `node_modules` first).
- **GitHub Support:** Todd to send `review/github-support/request.txt` (plan section 5).

## Where else to look

- `docs/plans/decisions.md`: standing decisions (don't re-ask).
- `docs/plans/history/`: one file per month, every release, check and approval.
