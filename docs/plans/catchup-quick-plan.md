# MYOB catch-up: one-click Paid and Archive job (0.2.64)

Todd, 2026-12-21: "In Accounts > Invoices > MYOB catch-up, give me one button on the right to click 'Paid' without having to fill in the details. Give me another button to archive the job."

## Decisions (Todd, 2026-12-21)

1. **Paid** (one click, on the right of each part's row): records the part as already paid in MYOB with the part's **suggested amount**, no number, and **issue and paid dates not known**. Shown as "Not known (MYOB catch-up)"; left out of anything that sorts or totals by those dates. A part with no suggested amount (no job value) can't use it: the button is off and says why. Undo works as for any catch-up save. The existing Already paid / Sent and unpaid / Not sent yet choices stay for when Todd wants to type details.
2. **Archive job** (on the right of each job's heading): the existing Projects archive (`lib/jobclose.js`), with its confirmation and warnings. On this page it is open to **`invoices.edit`** holders as well as `jobs.edit`; a job with board days still needs an admin. Nowhere else changes. An archived job leaves the list unless it is still owed money (as now).

No migration if the invoices table already allows empty dates on a paid row; if it doesn't, stop and report. No new permission key.
