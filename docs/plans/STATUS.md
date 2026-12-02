# Crosscuts status

Read this right after `CLAUDE.md`. The stages, numbered steps (e.g. M2 · 3.1) and clear points are defined in `docs/plans/roadmap.md`. This file is the current state only: rewrite it in place, keep it under 4 KB, and put what happened (releases, checks, approvals) in `docs/plans/history/YYYY-MM.md`.

## Start here (2026-12-03)

- **Current:** 0.2.29 released 2026-12-02 and installed by Todd (app `7f31b11`, store `c4e5033`, no migration). Details in `history/2026-12.md`.
- **Next version 0.2.30 (bumped, unreleased), next migration 071.**
- **In flight:** 0.2.30 pushed 2026-12-03, CI run 46996810737 green, image `0.2.30@sha256:32c538fc…`; store pushed (`186a418`), Todd to click Update: per-user light/dark mode (`theme-plan.md`; migration 070; full local smoke passed 2026-12-03; contact sheet `review/theme/index.html`, untracked). Also in 0.2.30: Supplier accounts REC only, N/A lines greyed and left out of Statements $ (`ee4d0c7`, full local smoke passed).
- **Unpushed (crosscuts):** the docs commits from 2026-12-02 (`00ba4fd` to `58d856b`) and the 0.2.30 light-mode commits (`dd1bbb8` to the latest). Push with 0.2.30 on Todd's yes. Store repo clean.
- **Next action:** Todd clicks Update in umbrelOS (migration 070), then tries Light mode and Supplier accounts. With the next app change, put `public/pipeline.css` back to LF (0.2.30 shipped it CRLF by mistake; harmless).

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
- **Agent worktrees:** none (the five merged ones were removed 2026-12-02 with Todd's OK; an empty folder `.claude/worktrees/agent-ac9491aae1dcf7179` was left on disk, no files in it).

## Where else to look

- `docs/plans/decisions.md`: standing decisions (don't re-ask).
- `docs/plans/history/`: one file per month, every release, check and approval.
