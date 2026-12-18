# Employee merge, archive and one way in (0.2.34)

Todd, 2026-12-04: employee names sometimes appear twice because people come in from too many places. Goal: one file per person. Decisions (all Todd, 2026-12-04, one question at a time):
- **One source:** Admin > Employees "Add employee" is the only place a new person is made.
- **Workers page:** its add box becomes "Put an employee on the board" (board exception 10).
- **Merge:** the emptied duplicate is **archived and marked merged**, not deleted. Merges can't be undone.
- **Archive:** archiving an employee who is a board worker archives the worker too; Restore brings both back.

Who can do it: the Employees edit permission (`users.admin`), the same as editing a file today. Next migration 074, version 0.2.34.

## Why duplicates happen today

- Board > Workers "Add worker" (`POST /api/workers`) makes a worker, and every active worker appears on Employees and the pay run automatically (`payroll.listPeople`).
- Pay runs "Add person" (`POST /api/payruns/people`, `payroll.addPayOnly`) makes a pay-only person from a typed name.
- Employees "Add employee" with a typed name (`employees.create`) makes another pay-only person.
- None of them checks the others, so "Michael" on the board and "Michael Smith" on Employees become two files with split timesheets, details and qualifications.

## 1. One way in

- **Employees > Add employee:** first name and surname (both required), plus a tick box "Also put on the board". Ticked, it makes the board worker (name = first name, next colour, end of the order, as Workers does today) and the linked file in one step. The existing "Board worker" pick list stays for board workers who have no file yet.
- Before saving, it warns if the name looks like someone already there (same surname and first initial, or the first name matches a board worker who has no surname yet): "Michael Smith may already be here as Michael (board). Open that file instead?" with "Add anyway".
- **Board > Workers (board exception 10):** the Add worker input and button keep their place and size; typing a name is replaced by a pick list of current employees not on the board, "Put on board". Renaming, colours, order and archiving are unchanged. `POST /api/workers` takes `{personId}` instead of `{name}`; a name alone is refused.
- **Pay runs > Add person:** brings back current employees who were taken off the pay run (as today), and no longer makes new names. Its dialog says "New people are added on Admin > Employees" with a link. `POST /api/payruns/people` with a name is refused.
- Untouched: alarm code holders that are typed names (temps, cleaners, outsiders) stay typed. They are not employees.

## 2. Merge into another file

- On an employee file: "Merge into another file". Pick the file to keep (searchable list of current and archived files). A confirm dialog shows both names and the counts of what moves, and says the merge can't be undone.
- One transaction, after a `VACUUM INTO` backup in `data/db/backups/`. The next nightly backup archives that copy (encrypted), then removes the loose one. These move from the duplicate to the kept person:
  - Pay people: `pay_timesheets`, `pay_day_notes`, `bonus_holders`, `bonus_shares`, `bonuses.ran_by` and `checked_by`, `alarm_slots`, `employee_details`, `employee_bank_accounts`, `employee_quals`, `employee_log`, `employee_documents` (qualification alert records follow their qualification).
  - Board, when both are on the board: `assignments` and `leave` move to the kept worker, and a login linked to the duplicate worker moves to the kept worker. The kept worker keeps its name and colour; the duplicate worker is archived.
  - When only the duplicate is on the board, its worker link moves to the kept file.
- Details: the kept file's values win, and its blank fields are filled from the duplicate. Any value of the duplicate's that differed is written into one admin log entry on the kept file ("Merged from Michael (board): phone 0400…, start date …"), so nothing is lost silently. Sensitive numbers in that entry are masked like everywhere else.
- Bank account slots, qualifications, alarm slots and bonus holders: if both people hold the same one, the kept person's stays and the duplicate's is dropped (the entry above lists it).
- **Refused, with a message naming the clash:** both people have a timesheet in the same pay run; both are on the board **and** both have their own login.
- The duplicate's `pay_people` row is archived with a new `merged_into` column (migration 074, additive) and taken off the pay run. If either file was on the pay run, the kept file is on it afterwards (0.2.53): when that changes the kept file, the confirm dialog and the log entry say so. An archived kept file is not put on, and an archived duplicate doesn't count as on. Under the Archived filter it reads "Merged into Michael Smith", with no Restore. The audit log records the merge with the counts.

## 3. Archive and Restore

- On a file: "Archive" (with a confirm) and, under a new "Archived" filter on the list, "Restore".
- Archive sets `pay_people.archived` and, for a board worker, `workers.archived` (off the board's worker list; past board weeks keep their name, as worker archive does today). Restore clears both.
- Archived people leave the Employees list, the pay run list, Add person and the bonus and alarm pick lists, and their expiry alerts stop. Past pay runs, bonuses and the admin log still show their name.
- "Past" (has a finish date) stays as it is: past people are still listed under Past until archived.

## 4. Possible duplicates

- On the Employees list, a "Possible duplicates" section (only when there are any): pairs whose names look alike by the rule in part 1, each with "Merge…" and "Not the same person" (remembered in a small table, migration 074, so the pair stops showing).

## Migration 074 (additive)

- `pay_people.merged_into INTEGER REFERENCES pay_people(id)`.
- `employee_not_duplicate (a INTEGER, b INTEGER, PRIMARY KEY (a, b))`, with a < b.
- To keep the pay-people link one-to-one, a board worker created by part 1 always gets its `pay_people` row straight away.

## Checks

- Smoke additions: add with "Also put on the board" (worker and file linked); `POST /api/workers` and `POST /api/payruns/people` with a bare name refused; merge moves timesheets, details, quals, documents and board weeks; same-pay-run clash refused; merged file archived with `merged_into`; archive and restore toggle the worker; the possible-duplicates list and "Not the same person".
- Board exception 10 added to `board-exceptions.md` and `decisions.md`; screenshots of Employees (add, merge dialog, archived filter, duplicates) and Workers for Todd before pushing.
