# Crosscuts decisions on record (don't re-ask)

Moved word for word from `docs/plans/STATUS.md` on 2026-12-02. Standing decisions by Todd; add new ones here, dated.

- 2026-12-04 (Todd): **employee merge, archive, one way in (0.2.34)** (`employee-merge-plan.md`): Admin > Employees "Add employee" is the only place a new person is made (with "Also put on the board"); the Workers page add box becomes "Put an employee on the board" (board exception 10); a merged duplicate is archived and marked merged, never deleted, and merges can't be undone; archiving an employee who is a board worker archives the worker too, and Restore brings both back.
- 2026-12-04 (Todd): **job merge (0.2.33)** (`job-merge-plan.md`): smart job picker on the board, Merge into another job, Link to Joinr quote and a Possible duplicates list, all in one release. A merged duplicate is **deleted** once everything has moved (audit log records it). Anyone who can edit jobs may merge and link.
- 2026-12-04 (Todd): **slimmer menus (0.2.32).** Ordering and Projects message boards hidden (Notes pages stay, by URL); clicking Projects opens `/projects.html` (Projects dashboard and Intake inbox, no notes wall). Pipeline in Projects only. Benchtops is a tile on Projects > Tools, not a menu item. Drawer order and Paint order pages removed (APIs and data kept). Edge stocktake added as a copy of Board stocktake with its **own separate list, starting empty**; edge tape already on the board list stays there and job edging reservations keep using it (no data moved).
- 2026-12-04 (Todd): **Supplier accounts notes and files: option C** (`supplier-notes-plan.md`, `review/supplier-notes/`): orange left edge on a line with a note, a note card on hover/focus of the name, a teal FILE tag (also on individual invoices), MISSING inside the empty Total box, "N notes, N files" in the month summary.
- 2026-12-02 (Todd): **per-user light mode** approved as the tenth house-style exception: Light B (cool grey) palette, toggle in the account menu, dark the default; the board follows the theme (board exception 8), the board JPG follows the theme, worker chips use a pale light pair; print never changes. See `theme-plan.md`.
- 2026-10-13 (Todd): **one top header on every page.** The board and Workers carry the shared menu bar (board: merged, week buttons/PDF/JPG in a strip under it); photo search, login and setup stay without it. Department menus open on hover with a mouse. Ask Todd about any other outlier page.
- 2026-10-11 (Todd): **an invoice always has a value.** A deposit, progress or final for a job with no value waits as `pending` ("Needs value"; the job's value holders and accounts are told) and falls due the moment the job gets a value (job PATCH or Joinr Link). Un-waive returns it to pending while there is still no value. The Friday round-up counts those waiting.
- 2026-10-11 (Todd): **passwords last 6 months** (182 days, `users.password_changed_at`, migration 015 stamps every existing password at release). Checked at sign-in only, so a running session (the TV) is never cut off by the clock. **The server now enforces must-change-password**: until it is changed, the API serves only `/api/auth/me`, `/password` and `/lock` (403 `mustChangePassword`). Changing a password still signs that user out everywhere else. No account is exempt (Todd: no exemption for the TV account).

- M6 (2026-10-11): won quotes land in a "New from Joinr" inbox (Accept / Link / Ignore); Claude builds both sides, the Joinr side on a `tenon-quotr` branch under that repo's rules with nothing merged, deployed or migrated in production without Todd's go; Link offered when the quote number matches an existing job; value = Joinr job total inc GST without options; first sync starts from now with a one-off import button. See `m6-plan.md` §10.
- 2026-10-11 (after M5): over-days outlines only the extra day(s) beyond a worker's pattern; 0.1.6 not released yet (keep developing); next is M6 Joinr intake.
- M5 (2026-10-11): board exception approved (four marks/controls + idle 5-minute reload, mirrored in JPG/print; CLAUDE.md rule 7); part-time = days a week + optional regular day off; stage at Finish week optional with a smart default and only applicable stages; whole-day leave; TV reloads every 5 minutes when idle. See `m5-plan.md` §11.
- M4 (2026-10-11): every office user sees every task (Mine is the default view); channels All + Accounts + Design/PM + Scheduling, fixed; report library for Todd and all accounts staff, soft remove by the uploader or Todd; a weekday 7:00 Sydney task reminder; comments and messages not editable (remove own, Todd removes any). See `m4-plan.md` §13.
- Cutover (2026-10-11): users and settings re-created by hand after the load; freeze on the Friday after Finish week; two-week fallback; Todd runs the Umbrel terminal with Claude guiding. See `docs/cutover.md`.
- Invoices: Crosscuts issues them (numbered CC-, GST-inclusive, PDF via print), re-keyed into MYOB; split 10/50/40 (kept 2026-10-11 despite the sample's 30%); quote number on the job and on the line. See `m2-plan.md` §10 and `m2-contracts.md` §10–§11.
- The `/api/tags` WIP was left behind; a new version comes in M3.
- Crosscuts started empty; live data is copied only at cutover.
- The job-stage backfill rule was approved as written. The orphan `day_flags` sweep (migration 005) was approved.
- Moved into the Tenon store (not a separate store). App id `tenon-joinr-crosscuts`, display name "Joinr Crosscuts".
- Stage hooks:
  - Finish-week "not started" sends the job back to `ready_to_cut`.
  - A completed job placed back on the board becomes `on_board`.
  - Deleting a row doesn't change the stage.
- Follow-ups agreed in principle, each as its own release with Todd's OK: Node 24 (chosen over 22 on 2026-10-10, with better-sqlite3 12.9.0 released first), sharp 0.35, and Actions versions. That is M1.1 (steps in the roadmap).


## Named exception approvals (moved from CLAUDE.md on 2026-12-02)

The rules themselves live in CLAUDE.md "Look and feel" (style) and `docs/plans/board-exceptions.md` (board layout). These are who approved them and when.

- Board layout (non-negotiable 7), all approved by Todd: house-style re-theme 2026-10-10; menu bar 2026-10-13; M5 marks 2026-10-11; M26 "Installed" label 2026-10-26 (PM confirmation of completion); TV mode 2026-11-11; Weekend column 2026-11-11; Weekend leave 2026-11-13; Smart job picker 2026-12-04; Workers add from Employees 2026-12-04 (exception 10: the Workers add box becomes a pick list of current employees, "Put on board").
- Style exceptions, all approved by Todd: worker colours and board icons 2026-10-10; planner layer markers 2026-10-11; menu department rules 2026-10-12 (orange for Ordering added by Todd the same day); Notes paper 2026-10-16, five-week layout and the optional day tag 2026-11-11 (it was a column per weekday); Notes reacts thumbs-up 2026-10-16, thumbs down, laughing and sad 2026-11-11; loading cursor 2026-10-18; Benchtop designer shape diagrams 2026-10-24; red new badges 2026-11-20.
- Teal mode (Todd, 2026-12-04): a third look beside Dark and Light, palette A, lavender ground with teal still the working accent; behaves like Light (board chips, JPG, print, TV login). Plan: `docs/plans/theme-teal-plan.md`.
- Browser clock and calendar glyphs on time and date inputs are allowed (not icons): Todd, 2026-10-16.
