# Changed in Joinr: choose the right version (0.2.65)

Todd, 2026-12-21: "When a job has 'changed in Joinr', provide options other than acknowledge, so that I can decide which version is correct. In this circumstance, the new Joinr version was the correct version." Mockup `review/joinr-choose/index.html` (untracked), approved the same day.

## What gets built

1. **Quote edited or re-won in Joinr** (the job page's "Changed in Joinr" box, Quote tab): Acknowledge is replaced by a table of every difference (the existing `differences()` list in `lib/intake.js`: client, site, phone, email, value inc GST, sheets, two-pac, benchtop, job type) plus a **Materials list** row when Joinr's lines differ. Each row has a Job / Joinr switch, **starting on Joinr**. **All Joinr** and **All job** set every row; **Save choices** applies the Joinr rows to the job in one transaction, clears the alert, and audits what was kept and what was taken. When a different revision is won, saving with Joinr chosen also does what Use revision N does (`jobs.joinr_quote_id`, drawers, the guard comes back into step). Materials from Joinr use the existing merge (hand-edited lines kept, new lines added, dropped lines marked "No longer in Joinr", nothing deleted). Invoices not yet issued follow the new value; issued invoices never change and are named in the box.
2. **Quote no longer won, or deleted:** no table. **The job is still going: keep it** (clears the alert, as Acknowledge did), **Open in Joinr**, **Move the job to Lost…** (the existing move).
3. **After the alert is cleared:** while the job and Joinr still differ, a line "This job differs from Joinr in N places (...)" with **Choose which is right…** stays on the Quote tab and reopens the same table.

**Who:** `jobs.edit`; a value row needs `jobs.value` too (shown but locked to Job, with "ask someone who can see prices"). Server-checked. The existing Use revision N banner (`jobguard.js`), override and the ordering/invoicing hold stay as they are. No migration, no new key.
