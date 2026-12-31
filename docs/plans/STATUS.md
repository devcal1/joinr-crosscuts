# Crosscuts status

Read this right after `CLAUDE.md`. Stages and clear points: `docs/plans/roadmap.md`. Current state only: rewrite in place, under 4 KB; what happened goes in `docs/plans/history/YYYY-MM.md`.

## Start here (2026-12-31)

- **Published: 0.2.72**; store push needs Todd's yes (Todd's five rules of 2026-12-31, `decisions.md`). Migration 093, additive.
- **Released: 0.2.71** (faster pages, bug fixes, quicker tests; history 2026-12-31) with 0.2.70. No migration. After it, Todd: reload open pay run pages; check open pay runs for clocked days left blank.
- **Also released: 0.2.69** (access away from the workshop, phone pages; `phone-access-plan.md` section 7) with 0.2.68 (pay run arrows). No migration.
- **Next action:** Todd: Update. Then the Cloudflare set-up with him (`docs/cloudflare-access-setup.md`), one phone first. Then the plan for clocking on from a phone.

- 0.2.59 still to check, signed in: the new invoice pages, the photo slider, migrations 087 to 090, the first nightly backup with any employee merge copies. Next migration **094**.
- **Released: 0.2.61**. Todd to check the new pages. Todd to say: CLAUDE.md rule 7 to name board exception 11; the permission names; Maintenance coming due On or Off; TV mode's row icons.
- **Released: 0.2.62, the workshop clock** (migrations 091, 092). Todd: Update, clock login, PINs, one tablet, paper alongside.
- **Automated sends:** off until Todd turns them on.
- **Discord photos:** done. Todd can remove its bot.
- **Resend works.** Next for Todd: the checks in `invoice-lanes-plan.md` section 3, a manual test reminder, then reminders when he's ready. Leftovers: `review-2026-12-18.md`.
- **Check:** the NAS copy (+1.6 GB of photos) and backups since umbrelOS 2.1.1.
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

## Open items

- **Small things to build:** end of `roadmap.md`.
- **Not tested:** printing on paper (0.2.26 to 0.2.29); the phone order list scrolls sideways (0.2.26).
- **Joinr:** quote PDF is live (2026-11-23). Any Joinr change needs "THIS WILL TOUCH JOINR" and two new yeses. Still open, each needing his yes: stale Joinr docs; Joinr's weekly Dependency audit fails; dev's stored Crosscuts secret hash mismatch; worktree `tenon-quotr-j5` and branch `j5-quote-pdf` remain.
- **Defaults left as built:** print pages use a Print button; the order print letterhead is the banner only; New job card needs jobs.view.
- **Review sheets (untracked):** one folder per feature under `review/`. Demo data: `.dev/jobdel-demo` (3294), `.dev/clock-demo` (3292), `.dev/inv-demo` (3262), `.dev/unissue-demo` (3302), `.dev/movesec-demo` (3305).
- **Light/Teal follow-ups:** in Teal a purple-hued worker's pale chip is close to the lavender ground (Todd to say).
- **Loose folder:** `.claude/worktrees/agent-ac9491aae1dcf7179` (unlink its `node_modules` first).
- **GitHub Support:** Todd to send `review/github-support/request.txt` (plan section 5).

## Where else to look

- `docs/plans/decisions.md`: standing decisions (don't re-ask).
- `docs/plans/history/`: one file per month, every release, check and approval.
