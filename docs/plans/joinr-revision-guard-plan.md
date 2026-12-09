# Joinr revision guard: plan

Status: **built 2026-12-09 as 0.2.42 with migration 079 (not pushed); points answered by Todd the same day (section 9).** Built differently in small ways: see `history/2026-12.md`, 2026-12-09. It is Crosscuts-only: nothing in Joinr changes.

## 1. Why: 115 Osbourne St (JRQ23184, job 20)

Read from a copy of the live database on 2026-12-09:

| When | What happened |
|---|---|
| 27 Oct | Revision 1 was won in Joinr. Crosscuts made job 20 automatically: value **$11,988.45** and 10 Materials lines, copied once from that quote. |
| 11 Nov | The quote left "won" in Joinr (to "ready") while Todd revised it. Six people got "Changed in Joinr: no longer won. The job has not been changed." |
| 24 Nov | Todd pressed **Mark reviewed**, which cleared the flag. Nothing showed again. |
| 2 to 4 Dec | Project manager set, Materials suppliers prefilled, job on the board, deposit invoice due. All of this used revision 1's figures. |
| 9 Dec 00:50 | Revision 2 was marked won ($16,385.48) and arrived within a minute. Crosscuts stored it and flagged "Revision 2 of the quote was won. The job has not been changed." The job's value, Materials and deposit are still revision 1's. |

Nothing was ordered and the deposit wasn't issued, so no harm was done this time.

**The cause:**
- Joinr only sends quotes that are won, so a revision in progress is invisible to Crosscuts until it is won.
- After that, by design, a Joinr change never edits the job. It only raises an alert, and one click clears it.
- Nothing blocks ordering or invoicing while the job and the won quote disagree.

## 2. What changes (Todd's four points)

1. **The job remembers which Joinr revision it was built from.** The job page shows it next to the quote number, e.g. "Joinr revision 2, won 9 Dec".
2. **A banner that stays up.** An orange banner at the top of the job page (and a matching tag on the Jobs list and Pipeline tile) shows while the job is **out of step** with Joinr (section 3). Mark reviewed no longer hides it; only bringing the job into step does.
3. **A hard stop on ordering and invoicing** while the job is out of step (section 4).
4. **A "Use revision N" button** on the banner and on the Joinr review: one press brings the job into step (section 5).

**Who is told (Todd, point 4).** When a job goes out of step, the bell goes to Design holders as now, plus the job's project manager and every `orders.mark_ordered` holder (once each, deduplicated while unread). The bell links to the job page.

Also, as a bug fix found while investigating (section 6): an event for an older revision can no longer overwrite the newer won revision that Crosscuts holds.

## 3. "Out of step": the one rule

A job linked to a Joinr quote is **out of step** when either of these is true:

- **A. A different revision is won.** The intake record's revision (`joinr_intake.quote_id`) is not the one the job was built from (`jobs.joinr_quote_id`), and that revision is won in Joinr.
- **B. The quote isn't won in Joinr any more.** It is ready, sent, lost or deleted (what happened on 11 Nov).

It is worked out live from those two rows (one function, `lib/joinrguard.js`), so it can't drift. Jobs that never came from Joinr are never out of step.

Not counted: the job value differing from the quote on its own. People edit the value for variations, so a value change alone shows only in the existing differences list (Todd, point 1).

## 4. What is blocked while out of step

All checks sit in the `lib/` functions, so the pages, the Ordering helper's cards and any future caller are all covered:

| Action | Where |
|---|---|
| Mark ordered (one line or many) | `orders.markOrderedMany` |
| Materials → orders ("Add to orders") | `materials.toOrders` |
| Send a stone order | `stone.send` |
| Issue an invoice, Mark sent | `invoices.issue`, the `/sent` route's function |

Each one is refused (409) with a message like: "The quote for 115 Osbourne St changed in Joinr (revision 2 is won). Use revision 2 on the job page first."

Receiving deliveries, cancelling and editing are still allowed, because an order already placed must still be tracked.

**Admin override (Todd, point 2).** A `users.admin` holder can press **Go ahead anyway** on the banner and type a reason (required, up to 300 characters). The block then lifts for that job until Joinr changes it again; the next change puts the block back. The override is audited as `job.joinr_override` with the reason. The banner stays up, saying "Out of step with Joinr; overridden by Todd on 9 Dec: <reason>". Stored as `jobs.joinr_override_quote_id` (the revision overridden), `joinr_override_status`, `joinr_override_by`, `joinr_override_at` and `joinr_override_reason`. The override holds only while the intake record's revision and status are the same as when it was given.

## 5. "Use revision N"

Shown in case A to anyone with `jobs.edit`. One confirm, then in one transaction:

1. The job value becomes the won revision's value. This needs `jobs.value`; without it the button says "ask someone who can see prices".
2. The Materials list is updated from the revision, using the existing **Update materials from Joinr** merge: edited lines are kept, lines the new quote dropped are marked "No longer in Joinr", nothing is deleted.
3. Drawers are refreshed the same way.
4. Invoices not yet issued recalculate from the new value (they already do, since they read the job value).
5. `jobs.joinr_quote_id` is set to the revision, the "Changed in Joinr" flag clears, and the audit log records `job.joinr_revision` (from revision, to revision, old and new value).

Already-issued invoices are never changed. If any exist, the confirm lists them ("Deposit #123 was issued on the old value $11,988.45") so Accounts can credit or adjust them by hand.

Client, site, phone and email aren't changed automatically; differences there stay in the differences list.

**Case B (not won)** has no button: there's nothing new to use. The banner says "The quote isn't won in Joinr (it's ready). Mark the right revision won in Joinr, or move this job to Lost." Ordering and invoicing are blocked in this case too, apart from the admin override (Todd, point 3).

## 6. Bug fix: older revisions can't overwrite the newer one

The intake keeps one record per quote family, and the latest event for any revision overwrites it. If an older revision's "won to sent" event arrived after the newer revision's "won", Crosscuts would hold the old revision as "sent" and flag the job as not won, when revision 2 is actually won. (On 9 Dec it didn't happen.)

The fix: once a record holds a won revision, an event for a *different* revision that isn't won only records that it was seen. A deleted event for the held revision still counts.

## 7. Existing jobs (migration 079, additive)

- `ALTER TABLE jobs ADD COLUMN joinr_quote_id TEXT;`, `joinr_applied_at TEXT`, and the five override columns in section 4.
- Filled in once, inside the migration: for each job linked to an intake record that is **not** flagged changed, set it to that record's `quote_id`. Jobs whose record is flagged changed are left empty, so they show as out of step.
- Accept, Link and the automatic decision set it from then on.

**Likely effect on day one:** job 20 (115 Osbourne) shows the banner with "Use revision 2". I'll list every other job that turns up out of step before it ships, so nothing surprises you.

## 8. Testing

- New `ci/smoke-joinr-guard.sh` using the fake Joinr:
  - won → job → new revision won: banner, each blocked action refused, Use revision brings it into step and the blocks lift;
  - not won → banner with no button;
  - the older-revision event ignored;
  - the migration's fill for flagged and unflagged records;
  - the helper's Mark ordered card is refused while out of step.
- Full local smoke, style check, and screenshots in `review/joinr-guard/` (desktop and phone).

## 9. Todd's answers (2026-12-09, one question at a time)

1. **Value alone:** don't block. A different won revision, or a quote that isn't won, blocks; a value difference alone is only listed.
2. **Override:** an admin may go ahead anyway with a typed reason, recorded in the audit log.
3. **Not won:** block, with the same admin override.
4. **Who is told:** Design as now, plus the job's project manager and the order managers.
