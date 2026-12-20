# How to use the People page

For Todd and Tracey. People (**Admin > People**) is the old Employees and Users pages as one (0.2.61). It keeps each person's details, qualifications, admin log and documents, and their login, in one place. It is for the office only: staff never see their own file.

**Who sees what.**

| Who | What they get |
|---|---|
| Admins (Todd) | Everything: read and change files and logins |
| Accounts (Tracey) | Reads every file and shows hidden numbers, but can't change anything, and sees nothing about logins |
| Someone allowed only to manage logins | The logins, and no employee details |
| The owner | Also sees each person's alarm code slot (never the code) |

Logins, roles and exceptions are in [how-to-add-user.md](how-to-add-user.md).

## The list

Each person is one line: their role, whether they are on the board, and their login. A login with no employee file, such as the owner's, shows as **Login only**. A login joins a person's file through their **board worker**, so office staff who aren't on the board have two lines: their file and their login.

The filters:

- **Current**: nobody with a finish date, and every working login.
- **Needs attention**: a qualification has expired or is due within 60 days, or the tax file number or main bank account is missing.
- **Has a login**: everyone who can sign in, or could before they were disabled.
- **Past**: people with a finish date, and disabled logins with no file.
- **Archived**: files put away, and files merged into another.

**Add person** (admins) asks what to add: an employee file, a login, or both. For a file, pick a board worker with no file yet or type a first name and surname; tick **Also put on the board** if they work on it. With both, the file is made first. If the login is then refused, the box says the file was made and stays open so you can fix the login, or cancel and keep just the file.

## The chips and More

Under the name: their board worker and working pattern, login, pay, and (owner only) alarm code slot. **More** holds Merge into another file, Archive, Print as details form and Blank form for a new starter.

## File tab

Every field from the Employee Details form, in the form's order. What is given shows in a card. What isn't is one line, **Not given: ...**, with **Add**; a card with nothing in it is a single line. Admins click **Edit** on a card. Role and Finish date aren't on the paper form: the Finish date (under Employee > Edit) moves someone to Past.

- **Paperwork missing** shows while there is no tax file number or main bank account. **Fill in the details form** opens one box with everything not given yet. Leave what you don't have.
- **Hidden numbers.** The tax file number, super membership number, BSB and account numbers show as `•••• 781`. Click **Show** to see one. Every Show is recorded (who looked, at whose number, when), so only press it when you need it.
- **Editing a hidden number.** The box starts empty. Leave it empty to keep the number, type to replace it, or click **Clear** to remove it.
- **Bank accounts.** The main account, plus up to two other accounts, each with an amount (for example $200 or 10%) and a description.
- **Print as details form** (under **More**) prints the form with this person's details, including the full numbers, so it is also recorded. **Blank form for a new starter** prints the empty form.
- If two people edit the same file, the second save is refused with a message to reload.

## Qualifications tab

The list from settings (White card, First aid, Forklift and so on) shows for everyone, with "Not held" where it doesn't apply. Add the number, issue date, expiry date (or **No expiry**), a note, and a photo or PDF of the certificate. **Add another qualification** is for one-offs that aren't on the list.

Colours: current is green, due within 60 days is orange, expired is red, not held is grey.

At the bottom, admins can add, rename, reorder and retire names in the **Qualifications list**. A retired name drops off for people who don't hold it and stays for people who do.

**Alerts.** Admins get an alert 30 days and again 7 days before a qualification expires (on the 7:00 weekday check), and a line in **Waiting on you** for anything due within 30 days or expired. Past employees and expired qualifications send no alerts.

## Admin log tab

Admins add an entry with a kind (Note, Review, Pay rise, Warning, Leave, Incident, Training, Equipment issued, Hours change, Paperwork), a date and the text. The date can be today or earlier, never in the future.

**Entries can only be added, never edited or deleted.** The database itself refuses it. To correct one, add a new entry.

## Documents tab

Admins upload files (PDF, JPEG, PNG and the other types Crosscuts accepts) with a short label: the signed Employee Details form, a contract, a licence front and back. Files open only through this page, for people who can read it. Removing a document hides it but keeps the file, and the nightly NAS backup copies the files.

## Board and leave tab

Read only. Whether they are on the board and as who, their working pattern, and (for people who enter leave) the leave coming up in the next year. The buttons open **Workers** and **Leave**, where these are changed.

## How it is kept

The sensitive numbers sit in the database as plain text, protected by the login, the masking and the audit log, the same as every other figure in Crosscuts. Nothing was merged when the two pages became one: files and logins are still stored separately. Old links to the Users page open People at the people with a login; links to its settings open **Admin > Settings**.
