# Closing out a job from the Projects list

On **Projects** the list (My projects, or All projects when an administrator turns on Show all owners) has a **Close out** column with three buttons.

- **Cancel job**: the customer pulled out. The job moves to Lost and shows as **Cancelled**, with the reason you type (optional), on the Pipeline, the job page, the jobs list and the project page.
- **Complete**: the work is finished. For an installed job the project owner (or an administrator) confirms it, as on the job page; an administrator can also complete a job that is not marked installed yet. The final payment falls due in Accounts > Invoices.
- **Archive**: put it away. It is hidden from lists, the board job picker and Orders. Nothing is cancelled or deleted.

Each button asks first. The popup names the job and lists what is left behind: unpaid or unsent invoices (they stay in Accounts), orders already placed (nothing is cancelled with the supplier; Archive hides them from Orders), open tasks and issues, stock reservations, and the To start entry. If the job has days on the board from today on, the popup lists each day and who is on it. Cancel and Archive take those days off the board (earlier days stay). Only an administrator can do that, so other people see those buttons greyed.

## Undo

Once you confirm, the row stays in place, greyed and struck through, with a grey **Undo**. Undo puts everything back: the stage, the archived flag, the board days with their crew and flags, and the To start entry. It stays there until you leave or reload the page. If anything changed in the meantime (someone moved the job, or put it back on the board), Undo says so and does nothing; move the job from the Pipeline instead.

Later, a Cancelled or Archived job can still be moved back from the Pipeline (open **Lost** or **Archived** on the right) or the job page. Moving a job out of Lost clears Cancelled. A completed job can only be moved back by an administrator.

## Who sees what

Cancel and Archive need permission to edit jobs. Complete needs the project owner or an administrator. Jobs with board days need an administrator. Buttons you cannot press are greyed with the reason on hover, and the server checks every press again. Every close and undo is in the audit trail (Stage history on the job page).
