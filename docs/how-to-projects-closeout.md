# Closing out a job from the Projects list

On **Projects** the list **Jobs in progress** has a **Close out** column with three buttons. It shows the jobs you are project manager of; an administrator can switch between **Mine** and **Everyone's**.

Each line shows the four steps (Drawn, Measured, Nested, List: teal is done, orange is next), the requested install date, the ordering with the order list's revision, and what the job is waiting on.

- **Cancel job**: the customer pulled out. The job moves to Lost and shows as **Cancelled**, with the reason you type (optional), on the Pipeline, the job page and the jobs list.
- **Complete**: the work is finished. For an installed job the project manager (or an administrator) confirms it, as on the job page; an administrator can also complete a job that is not marked installed yet. The final payment falls due in Accounts > Invoices.
- **Archive**: put it away. It is hidden from lists, the board job picker and Orders. Nothing is cancelled or deleted.

Each button asks first. The popup names the job and lists what is left behind: unpaid or unsent invoices (they stay in Accounts), orders already placed (nothing is cancelled with the supplier; Archive hides them from Orders), open tasks and issues, stock reservations, and the To start entry. If the job has days on the board from today on, the popup lists each day and who is on it. Cancel and Archive take those days off the board (earlier days stay). Only an administrator can do that, so other people see those buttons greyed.

## Undo

Once you confirm, the row stays in place, greyed and struck through, with a grey **Undo**. Undo puts everything back: the stage, the archived flag, the board days with their crew and flags, and the To start entry. It stays there until you leave or reload the page. If anything changed in the meantime (someone moved the job, or put it back on the board), Undo says so and does nothing; move the job from the Pipeline instead.

Later, a Cancelled or Archived job can still be moved back from the Pipeline (open **Lost** or **Archived** on the right) or the job page. Moving a job out of Lost clears Cancelled. A completed job can only be moved back by an administrator.

## Who sees what

Cancel and Archive need permission to edit jobs. Complete needs the project manager or an administrator. Jobs with board days need an administrator. Buttons you cannot press are greyed with the reason on hover, and the server checks every press again. Every close and undo is in the audit trail (Stage history on the job page).

## New from Joinr

Under the list is **New from Joinr** (it was called Intake). Quotes won in Joinr become jobs by themselves; only the exceptions wait here:

- **Needs a project manager**: jobs made from a quote that nobody looks after yet. Choose a person.
- **Waiting for a person**: a quote Crosscuts could not handle by itself. Accept it, link it to a job, or ignore it.
- **Changed in Joinr**: a quote that changed after its job was made. **Acknowledge** marks it as seen. To take Joinr's new details onto the job, open the job instead: its Quote tab lets you choose, row by row, which version is right (see `how-to-project-jobs.md`).

**Already dealt with** opens the three lists nobody needs to act on: Made into jobs, Ignored and Withdrawn. **Sync now** checks Joinr straight away.
