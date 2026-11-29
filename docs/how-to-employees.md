# How to use the Employees page

For Todd and Tracey. Added in 0.2.28 (`docs/plans/employees-plan.md` and `employees-contracts.md`).

The page keeps each employee's personal details, qualifications, an admin log and their documents, all in one place. It is for the office only: employees never see their own file. It starts empty.

**Who can do what.** An admin (Todd) can read and change everything. Accounts (Tracey) can read everything and show hidden numbers, but can't change anything. Nobody else can open the page. Open it from **Admin > Employees**.

## The list and a person's file

The list on the left is the same list as the pay run. Pick a person to open their file on the right. The filters are:

- **Current**: nobody with a finish date.
- **Needs attention**: a qualification has expired or is due within 60 days, or the tax file number or main bank account is missing.
- **Past**: people with a finish date.

**Add employee** (admins): pick a board worker who isn't on the pay run list yet, or type a first name and surname for someone who is only on the pay run. They show on the pay run list too. The name is the same pay name the pay run uses, so it is changed in one place.

## Details tab

Every field from the Employee Details form is here, in the form's order, in a box each: Employee, Employment, Next of kin, Emergency contact, Superannuation, Bank details, Health, WorkCover, and Comments. Admins click **Edit** on a box. Role and Finish date aren't on the paper form: the Finish date moves someone to Past.

- **Hidden numbers.** The tax file number, super membership number, BSB and account numbers show as `•••• 781`. Click **Show** to see one. Every Show is recorded (who looked, at whose number, when), so only press it when you need it.
- **Editing a hidden number.** The box starts empty. Leave it empty to keep the number, type to replace it, or click **Clear** to remove it.
- **Bank accounts.** The main account, plus up to two other accounts, each with an amount (for example $200 or 10%) and a description.
- **Print as Employee Details form** prints the form with this person's details, including the full numbers, so it is also recorded. **Blank form for a new starter** prints the empty form.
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

## After the update

The page starts empty. Todd or Tracey types the real details in from the signed paper forms. The sensitive numbers sit in the database as plain text, protected by the login, the masking and the audit log, the same as every other figure in Crosscuts.
