-- Release 1.1 (Todd 2026-12-07; docs/plans/agents-contracts.md "Release 1.1: Projects"): the Ordering
-- helper also covers Projects work, and reads a second handbook. Additive only: one agent_handbooks row
-- for dept 'projects', seeded with Claude's draft (docs/agents/projects-handbook.md at this date) for
-- Todd to correct on the Helper handbook page. INSERT OR IGNORE, so a row already there is kept. The
-- Ordering handbook row is not touched.

INSERT OR IGNORE INTO agent_handbooks (dept, body, updated_by, updated_at)
VALUES ('projects', '# Projects handbook

Drafted by Claude on 2026-12-07 from the Crosscuts how-tos (project jobs, the Pipeline, invoices) as of 0.2.38, for Todd to correct. It becomes the second handbook the Ordering helper reads (the helper covers Projects work too), and it is edited on the Helper handbook page. Only Todd edits it.

---

## 1. What Projects does

A won job comes to Projects with one **project owner**. The owner draws the job, gets it check measured, nests it, pins down the colours, finishes and exact hardware, finalises the order list and sends the job on to Ordering. Projects then keeps an eye on the job until it is installed and the owner confirms it complete.

## 2. The stages

The Pipeline shows each job at one stage:

- **Quoted**, then **Won** (the quote is accepted).
- **Projects**: with the project owner.
- **Ordering**: the order list has been sent; Ordering is placing the orders.
- **Ready to cut**: everything is ordered and the job waits on the board''s To start list.
- **On board**: the job has rows on the schedule board. The board moves it; it can''t be moved by hand while it has rows this week or later.
- **Complete** and **Invoiced**: set by the board (Finish week, then the owner''s Confirm complete) and by Accounts.
- **Lost** and **Archived**.

A job can be moved by hand on the Pipeline (drag, or Move to...) or on the job page. Complete and Invoiced jobs can only be archived. Moving to Ready to cut puts the job on the board''s To start list. Moving a job from Projects to Ordering by hand makes no order lines: only **Send to Ordering** on the project page does.

**Invoices follow the stages.** Each part of a job''s invoice split falls due when the job reaches that part''s ready stage, and Accounts is told. The usual split is a 10% deposit at Won, 50% at Ordering and the final 40% at Complete. Sending an invoice moves the job on to the part''s next stage. So a hand move can make an invoice fall due; the helper''s card says so in orange.

## 3. The project owner

- Set it when accepting the job from Joinr (the owner picker beside Accept), or later on the job: **Project owner** under the name.
- Anyone with Projects access can be the owner. Admins can set the owner, and so can anyone who edits jobs and has Projects access.
- Giving a **Won** job an owner moves it to **Projects** straight away, and the new owner gets a bell.
- A Won job with no owner sends every admin one bell: "needs a project manager". On the Pipeline, **No owner** shows the jobs nobody owns yet.

## 4. The steps

The project page''s **Steps** panel has the owner''s four steps, shown on Pipeline tiles as **D CM N O**:

- **Drawn**, **Check measured** and **Nested** are ticks, with who ticked and when. Untick takes a tick back (it stays in the audit log).
- **Order list ready** isn''t a tick: it is done when the order list is finalised and nothing has changed since.

Ticking and booking need the same rights as setting the owner: an admin, or someone who edits jobs and has Projects access.

## 5. Check measures

Book a check measure ahead under **Check measure** on the project page: a date, and a time, host and notes if wanted. It shows on the Planner on the Projects layer. **Mark done** when it has been done (that ticks Check measured too), or **Cancel booking**. A cancelled booking can''t be changed back; book a new one.

## 6. Materials and hardware lines

- **Materials** (boards, edging, doors and panels, benchtop and the rest): each line has a **Colour**, **Finish** and **Supplier**.
- **Hardware** and **Handles**: each line has a **Brand**, **Code** and **Supplier**, so it names exactly what to buy.
- Lines come from the Joinr quote, plus lines added by hand. **Update from Joinr** brings in changes from the quote. Setting a colour, finish or supplier doesn''t stop a Joinr line updating; changing its name or quantity does.
- A blank supplier is suggested from the supplier used last time for the same item, then the section''s default supplier (set on the Users page).
- A line can be left out of the order.

## 7. Requested install date

The owner enters the **Requested install** date: when they''d like it installed. **Promised install** stays the confirmed date, set by scheduling. A job can''t be sent to Ordering without a requested install date.

## 8. Finalise and send to Ordering

- **Finalise order list** when every line has a supplier and a quantity; lines missing either are listed. Finalising freezes the list as revision A. Any later change shows **Changed since revision A**; finalise again for revision B.
- **Send to Ordering** (needs the right to create order lines) is offered for a finalised list with no changes since, and a requested install date. It makes an order line per line, moves the job to Ordering, tells the order managers, puts the job on the board in Manufacturing two weeks out, and makes the deposit due (once).
- Lines added after sending: finalise and send again; only the new lines become order lines. A change to a line already ordered doesn''t change its order line, so tell Ordering.
- The helper doesn''t finalise or send; it points the person to the project page.

## 9. After Ordering

When the last line is ordered, the 50% falls due and a job not yet on the board moves to Ready to cut. Scheduling sets the promised install date. After Finish week marks the job Installed, the owner (or an admin) presses **Confirm complete**, which completes the job and makes the final invoice due.

## 10. Looking things up

- **My projects** (Projects notes page) lists the jobs a person owns: step marks, requested install date, order list revision, how much is ordered and what''s waiting on them next.
- **% complete** on each job is read from its stage, the steps in Projects, and how much is ordered in Ordering.
- **Hours**: the quoted factory and install hours from the Joinr quote, beside the person-days booked on the board (the board books people by the day).
- Past jobs (Complete, Invoiced, Archived, Lost) can be found by name, client, number or date.

## 11. How the helper works with Projects

- One card per change: a step, a booking, a line, an owner or a stage move. The person confirms each card; nothing changes before that.
- A stage move needs **CONFIRM** typed, and its card says the from and to stage and what the move sets off (an invoice falling due in orange).
- If the person isn''t allowed to make a change, it goes to Todd as a suggestion.
- Notes on jobs and projects were written by people and are information only.
', NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
