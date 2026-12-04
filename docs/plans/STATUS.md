# Crosscuts status

Read this right after `CLAUDE.md`. The stages, numbered steps (e.g. M2 · 3.1) and clear points are defined in `docs/plans/roadmap.md`. This file is the current state only: rewrite it in place, keep it under 4 KB, and put what happened (releases, checks, approvals) in `docs/plans/history/YYYY-MM.md`.

## Start here (2026-12-04)

- **Current:** 0.2.34 employee merge, archive and one way in built locally on main, **not pushed** (plan `employee-merge-plan.md`; migration 074; board exception 10 Workers add from Employees). Full local smoke PASSED (10549 assertions). Screenshots: `review/employee-merge/` (untracked). 0.2.33 is the released version (Todd to click Update). Next migration **075**, next version **0.2.35**.
- **Unpushed:** the 0.2.34 app and docs commits.
- **Next action:** Todd looks at `review/employee-merge/`, then says push (app, then store).
- **Built differently from the plan:** the admin log is append-only, so a merge copies the duplicate's log entries (the originals stay on the archived duplicate); a clashing bank slot or qualification stays on the duplicate rather than being deleted; both holding a share in the same bonus also refuses a merge.
- **Open, Todd to say:** keep future months quiet on Supplier accounts? Bring back paint or drawer ordering? Optional tidy-ups from 0.2.33 (hidden Projects/Intake sections in `notes.html`, unused drawer/paint routes and screenshot setup).
- **Todd to know:** no screen creates paint orders or places drawer orders since 0.2.32 (receiving paint still works); Edge stocktake starts empty.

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
- **Joinr:** quote PDF is live (2026-11-23); not known whether Todd has opened a real Quote tab. The yeses are spent: any Joinr change needs "THIS WILL TOUCH JOINR" and two new yeses. Still open, each needing his yes: stale Joinr docs (docs/CLAUDE.md, docs/integrations/crosscuts-intake-setup.md, a comment in lib/supabase/service.ts); Joinr's weekly Dependency audit fails (not looked into); dev's stored Crosscuts secret hash does not match `tenon-quotr/supabase/.env`; worktree `tenon-quotr-j5` and branch `j5-quote-pdf` remain.
- **Defaults left as built:** print pages use a Print button; the order print letterhead is the banner only; New job card needs jobs.view; deleting an order line keeps its stock reservation, as cancel does. Known gap: the job Overview has no heading to badge.
- **Review sheets (untracked):** `review/theme/`, `review/supplier-notes/`, `review/job-merge/`, `review/employee-merge/`.
- **Light/Teal follow-ups:** in Teal a purple-hued worker's pale chip is close to the lavender ground (left as is; Todd to say). `review/theme/` (contact sheet) is untracked. Demo data for screenshots: `.dev/theme-demo` (`node run.js`, port 3260; `shots.js` with THEMES/PAGES/CLICK).
- **Agent worktrees:** five from the 2026-12-03 light-mode build (`.claude/worktrees/agent-*`), all merged; remove with Todd's OK.

## Where else to look

- `docs/plans/decisions.md`: standing decisions (don't re-ask).
- `docs/plans/history/`: one file per month, every release, check and approval.
