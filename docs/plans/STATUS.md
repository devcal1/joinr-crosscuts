# Crosscuts status

Read this right after `CLAUDE.md`. The stages, numbered steps (e.g. M2 · 3.1) and clear points are defined in `docs/plans/roadmap.md`. This file is the current state only: rewrite it in place, keep it under 4 KB, and put what happened (releases, checks, approvals) in `docs/plans/history/YYYY-MM.md`.

## Start here (2026-12-20)

- **Released: 0.2.58** (migration 090): app `93a9ae9`, store `d51bed5`, 2026-12-20. Installed. Still to check, signed in: the slider, migrations 087 to 090, compressed pages, the first nightly backup with any employee merge copies. Next migration **091**.
- **Discord photos:** done 2026-12-20, 2,774 uploaded as WIP. Todd can remove the Discord bot "Tenon-Crosscuts". Check the next NAS copy (+1.6 GB).
- **Photos:** done. The tagging LLM works at `http://100.64.0.7:11434`; it is on only when Todd starts it.
- **Built, not pushed: 0.2.59**, one source of truth for invoices (`invoice-one-source-plan.md`), no migration. Screens: `review/invoice-one-source/built/`. **Next action:** Todd looks, then says push. The real image is not smoke-tested yet.
- **Open, Todd to say:** when a job's value changes after a part is issued, the last part doesn't take up the difference ($40,000 to $44,000 bills $43,600).
- **Resend works** (Todd, 2026-12-20): invoices issue and email. Next for Todd: the MYOB catch-up, the checks in `invoice-lanes-plan.md` section 3, a manual test reminder, then reminders to Ready for approval. Leftovers: `review-2026-12-18.md`.
- **Check:** the NAS copy of 2026-12-19, and backups since umbrelOS 2.1.1.
- **Known:** the shared menu bar at 1366 px wide slightly overlaps the Admin badge and Planner button. % complete's Ordering share can drop when order lines are added. Supplier POs show no units since 0.2.44 (Todd's choice; check the first with edging or boards). The project page has no colour box for handles, so fill those in from Orders & materials.
- **Todd to know:** no screen creates paint orders since 0.2.32; Edge stocktake starts empty; the workshop role has no tasks or messages.
- **Open, Todd to say:** Bring back paint ordering? Dashboard open defaults: `dashboard-plan.md`. Stage history only for audit.view?

## Todd's live to-dos (as of 2026-12-02, "if not done")

- Fill in Employees from the signed paper forms; set the qualifications list (0.2.28).
- Set the default suppliers per section on the Users page (0.2.26).
- Switch off unwanted Catalogue filter items.
- Type pay surnames.
- Alarm codes and times; add vehicles.
- Monthly stock: Send to monthly order for any fortnight counted but not ordered (0.2.27).
- Deferred by Todd: the phone End of shift test and other phone features.

## Open items

- **Not tested:** printing on paper (0.2.26 to 0.2.29); the phone order list scrolls sideways (0.2.26).
- **Joinr:** quote PDF is live (2026-11-23). Any Joinr change needs "THIS WILL TOUCH JOINR" and two new yeses. Still open, each needing his yes: stale Joinr docs; Joinr's weekly Dependency audit fails; dev's stored Crosscuts secret hash mismatch; worktree `tenon-quotr-j5` and branch `j5-quote-pdf` remain.
- **Defaults left as built:** print pages use a Print button; the order print letterhead is the banner only; New job card needs jobs.view.
- **Review sheets (untracked):** one folder per feature under `review/`. Demo data: `.dev/theme-demo` (3260), `.dev/inv-demo` (3262), `.dev/agents-demo` (3272, stand-in Claude), `.dev/digest-demo` (3274), `.dev/guard-demo` (3276, stand-in Joinr 4993), `.dev/om-build` (3282), `.dev/oc-build` (3284), `.dev/docs-demo` (3290).
- **Light/Teal follow-ups:** in Teal a purple-hued worker's pale chip is close to the lavender ground (Todd to say).
- **Loose folder:** `.claude/worktrees/agent-ac9491aae1dcf7179`; its `node_modules` links to the main copy, so unlink that first.
- **GitHub Support:** Todd to send `review/github-support/request.txt` (plan section 5).

## Where else to look

- `docs/plans/decisions.md`: standing decisions (don't re-ask).
- `docs/plans/history/`: one file per month, every release, check and approval.
