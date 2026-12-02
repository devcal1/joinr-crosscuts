# Crosscuts status

Read this right after `CLAUDE.md`. The stages, numbered steps (e.g. M2 · 3.1) and clear points are defined in `docs/plans/roadmap.md`. This file is the current state only: rewrite it in place, keep it under 4 KB, and put what happened (releases, checks, approvals) in `docs/plans/history/YYYY-MM.md`.

## Start here (2026-12-02)

- **Current:** 0.2.29 released 2026-12-02 and installed by Todd (app `7f31b11`, store `c4e5033`, no migration). Details in `history/2026-12.md`.
- **Next version 0.2.30, next migration 070.**
- **In flight:** nothing. No servers running.
- **Unpushed (crosscuts):** `00ba4fd` (STATUS), `791f1f0` (STATUS split), `1778f80` (docs pointers), `d0dae64` (docs size check, `ci/` and CI step), `b15396a` (board exceptions), `e2cd260` (rule 9), and this STATUS update. Push with the next release (0.2.30), on Todd's yes: a push that changes `ci/` alone starts CI, which fails at the end because tag 0.2.29 exists. Store repo clean.
- **Context trim (2026-12-02):** all six batches done (plan and results in the commit messages `791f1f0` to this one). Each needs Todd's yes.
- **Next action:** none queued. Ask Todd what is next.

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
