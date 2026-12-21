# Delete a job: plan

Todd, 2026-12-21: "Add the ability to delete jobs from Projects > Jobs." Mockups: `review/job-delete/index.html` (untracked). Todd chose the job's **More** menu (option A), below "Link to a Joinr quote…".

## Decisions (Todd, 2026-12-21)

1. Only a job with **nothing attached** can be deleted.
2. **Admins only** (`users.admin`), checked by the server; others don't see the menu line.
3. Option A: **Delete job…** in the job's More menu. No Select or many-at-once on the Jobs list.

## What gets built (0.2.63)

- **What counts as attached:** a row in any table with a job reference that `lib/jobmerge.js` lists under `move`, `weekRows` or `refuse` (invoices, photos, orders, board days, bonuses, cuts, benchtop plans, tasks, notes, issues, check measures, planner events, stock reservations, close-outs, Joinr intake, project order lists, and the rest), plus `job_materials` and `paint_order_jobs` if they hold anything, and a job linked to a Joinr quote. Rows Crosscuts makes by itself for every job (empty project steps, production stages and days, backlog, job people, not-duplicate marks) are deleted with it. One list in one place; a test reads the real schema and fails if a table with a job reference isn't classed, as the merge test does.
- **Server:** `GET /api/job-records/:id/delete-check` (what is attached, with counts) and `DELETE /api/job-records/:id` (`users.admin`). The delete re-checks inside one transaction and refuses with 409 and the list if anything is attached. The audit row keeps the job's details as they were.
- **Page:** the More menu line opens the confirmation as the mockup: "Delete J… ?" with Delete job (red) and Cancel; or "can't be deleted", listing what it has, with Archive, Merge into… and Close. After a delete, back to the Jobs list with a short "Deleted J… " line.
- Job numbers are not reused. Nothing else changes. No migration, no new key.
- Version 0.2.63, a smoke suite, the how-to line in `how-to-project-jobs.md`, history and STATUS, style check, full local smoke.
