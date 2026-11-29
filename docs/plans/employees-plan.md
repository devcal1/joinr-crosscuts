# Employees page plan (0.2.28, migration 069)

**Built 2026-11-30 (Todd approved the plan the same day); not pushed.** Small calls made in the build: a future finish date stays Current; next of kin and emergency addresses take 2,000 characters; archived board workers with a pay row stay on the list.

Raised by Todd on 2026-11-30. **This is a plan only. Nothing is built yet, and building waits for Todd's approval of this plan, `employees-contracts.md` and the mockup.** Mockup: `docs/plans/mockups/employees-A.html` (Todd chose A, List and file; B and C were the other two styles and are kept for reference).

## Todd's words (2026-11-30, in substance)

In the Admin section, add an Employees page. It collects the personal information about each employee, including their qualifications, along with any administrative actions that need to be logged. Use the existing payroll employee list. Every detail on the Employee Details form (`J:\Admin\Staff\Employee Details.pdf`) should be on the page.

## Todd's decisions (2026-11-30, one question at a time)

1. **Layout A, List and file.** The same pattern as the Jobs page: everyone listed on the left, and the chosen person's file on the right with four tabs: **Details**, **Qualifications**, **Admin log** and **Documents**.
2. **Admins edit, Accounts reads.** Writing needs `users.admin`. Reading needs `accounts.view`, which only the admin and accounts presets hold. Accounts sees everything and changes nothing.
3. **Employees never see their own file.** The page is for the office only. There is no "My details" view.
4. **Expiry alerts at 30 and 7 days.** Admins get a bell 30 days and again 7 days before a qualification expires, and a line in admin's Waiting on you, the same as vehicle expiries.
5. **Two kinds of qualification.** A list set in settings appears for everyone, held or not (for example White card, First aid, Forklift), and extra qualifications can be added for one person.
6. **The admin log can only be added to.** An entry can't be edited or deleted. A correction is a new entry.
7. **Documents go where the backup copies them.** They are stored in the uploads folder's private file store, so the nightly NAS backup copies them.
8. **Every field on the Employee Details form is on the page**, in the form's order: Employee, Employment, Next of kin, Emergency contact, Superannuation, Bank details (the main account plus up to two other accounts, each with an amount and description), Health, WorkCover, and Comments or other information.
9. **Sensitive numbers are hidden until Show is pressed, and each Show is audited.** This covers the tax file number, super membership number, BSB and account number. They show as `•••• 781`. Pressing Show reveals one number and writes who looked, at whose number and when to the audit log.

## What exists (do not rebuild)

- **The payroll list** (M8, migration 019; pay names in 0.2.11, migration 056). `pay_people` has one row per person who can have a timesheet. Board workers get a row the first time something needs one (`payroll.ensureWorkerRow`). Pay-only people (office staff) always have a row. `PERSON_SQL` and `payName()` in `lib/payroll.js` give the display name, "SURNAME, Firstname" where a pay surname is set, else the board name. **The Employees list is this list.**
- **Private files** (`lib/files.js`). Files live in `<UPLOADS_DIR>/files`, which is never served directly; they are read only through a route that checks access first. Job note files already use this store. The backup copies `uploads/`.
- **Expiry bells** (`lib/vehicles.js` `bellExpiries`, with a `vehicle_bells` table so each bell is sent once). This runs in the 7:00 weekday accounts sweep (`lib/accountsweep.js`). The Waiting on you lines come from `lib/mywork.js`.
- **The audit log** (`lib/audit.js`). `PRIVATE_ENTITY_TYPES` hides an area's audit rows from people without its key.
- **Pages and menu.** Page access is in `lib/pages.js`, which accepts arrays. The Admin menu items are in `public/shell/shell.js` (Users, Availability, Tasks, Benchtop lists).
- **Settings** (`lib/settings.js`), the key-value store.

## How it works

### The list (left)

- Shows everyone in `pay_people`, plus board workers who don't have a row yet, using the same listing the pay run uses. Each person appears under their pay name, with their role underneath.
- **Find a person** filters by name.
- Three filters:
  - **Current**: no finish date set.
  - **Needs attention**: a qualification is expired or due within 60 days, or the tax file number or main bank account is missing.
  - **Past**: the finish date has arrived (a future finish date stays Current until that day; built 2026-11-30).
- Tags on each row: **Expired** (red), **Due soon** (orange), **Paperwork missing** (orange).
- **Add employee** (admins only) has two ways in. Pick a board worker who has no `pay_people` row yet (this creates one through `ensureWorkerRow`), or type a name for a new pay-only person. Either way they appear on the pay run list too, which is where they already belong.
- On a phone, as on the Jobs page, the list fills the screen and a person's file opens full screen.

### Details tab

- Every field on the form, in the form's order, one box per form section, each with its own **Edit** (admins only).
- Fields shown as "Not given" when empty.
- Employment status is one of Full time, Part time, Casual, Temporary, with an "Other (specify)" text box.
- Ordinary hours is a number of hours a week. Payment method and payment period are fields that default to EFT and Fortnightly, as printed on the form.
- **Fields not on the form**, needed for the page to work:
  - Role (for example "Installer").
  - Finish date, which drives the Past filter.
  - Whether the person is on the board, shown read-only (from `worker_id`).
- **The name** is the pay name (first name and surname), the same fields the pay run edits, so there is only one place for it.
- **Bank details**: the main account, plus up to two other accounts with an amount and description, exactly as on the form. **Add other account** shows while fewer than two other accounts exist.
- **Health, WorkCover and Comments** are free text up to 2,000 characters each, shown under the form's question.
- **Sensitive numbers** (tax file number, super membership number, BSB, account numbers):
  - The server only ever sends `•••• ` plus the last three characters.
  - **Show** asks the server for one value. The server writes an `employee.reveal` audit row (who looked, at whose number, which field) and returns the value. **Hide** masks it again.
  - In the Edit dialog, a sensitive box starts empty with the masked value as its hint. Leaving it empty keeps the stored value. Typing replaces it. **Clear** removes it.
- **Print as Employee Details form** prints this person's details laid out like the paper form, black on white. Printing shows the full numbers, so it writes an `employee.print` audit row first.
- **Blank form for a new starter** prints the empty form (no data, no audit).

### Qualifications tab

- The rows are the settings list first (each shown as "Not held" when the person has none), then that person's extra qualifications.
- Each row has a number or level, an optional issue date, an expiry date or **No expiry**, a note and an optional file (a certificate photo).
- States:
  - **Current**: green.
  - **Due in N days**: orange, within 60 days.
  - **Expired**: red. This counts as overdue, the one use of red the house style allows here.
  - **Not held**: grey.
- The tab title carries a count of expired plus due-soon qualifications.
- **Edit** and **Add** on each row, plus **Add another qualification** for an extra. The name box suggests names already used.
- Removing a qualification is a soft remove. It is kept in the audit log, and its file stays in the store.
- **Settings list.** A small **Qualifications list** box at the bottom of the Qualifications tab, admins only, where admins add, rename, reorder and retire names. Retiring a name hides it from people who don't hold it, and keeps it showing for people who do.

### Admin log tab

- An add line at the top:
  - A kind: Note, Review, Pay rise, Warning, Leave, Incident, Training, Equipment issued, Hours change, Paperwork.
  - The date, which defaults to today and can be backdated, but not set in the future.
  - The text, up to 2,000 characters.
  - **Add to log**.
- Entries are listed newest first, with the date, kind, text and "Written by".
- **Only added to.** The database refuses any UPDATE or DELETE of a log row (two triggers), so not even a bug or a direct API call can change history. The page says: "Entries can only be added, never edited or deleted. To correct one, add a new entry."
- Warning and Incident entries carry an orange kind tag.

### Documents tab

- Upload files (PDF, JPEG, PNG, the types `lib/files.js` already accepts) with a short label. Typical files: signed Employee Details form, contract, certificates, licence front and back.
- The list shows the label, file name, who added it and when.
- Opening a file goes through `GET /api/employees/:id/documents/:docId`, which checks `accounts.view`.
- Removing a document (admins) is soft. The file stays in the store and the audit log keeps the row.
- Files are stored in `<UPLOADS_DIR>/files`, which the nightly NAS backup copies.

### Alerts and Waiting on you

- **Bells.** In the 7:00 weekday accounts sweep, alongside the vehicle bells:
  - Every `users.admin` holder gets a bell when a current employee's held qualification is 30 days or fewer, and again 7 days or fewer, from expiry.
  - Each bell is sent once per qualification, threshold and expiry date. A new `employee_qual_bells` table, shaped like `vehicle_bells`, tracks this. A qualification that has already expired sends no new bell.
  - Bell kind `employee.qual_expiry`, linking to `/employees.html?id=N#quals`.
- **Waiting on you.** Admin's Waiting on you gets one line, "N qualifications due within 30 days or expired", linking to the page with Needs attention on. The 30 days match the bells; the page's orange starts at 60 days so people can book renewals early.

### Who sees what

| | Admin (`users.admin`) | Accounts (`accounts.view`) | Everyone else |
|---|---|---|---|
| Open the page, read everything | yes | yes | no (403, no menu item) |
| Show a hidden number | yes, audited | yes, audited | no |
| Edit details, qualifications, list | yes | no | no |
| Add to the admin log, add documents | yes | no | no |
| Print the filled form | yes, audited | yes, audited | no |
| Expiry bells, Waiting on you line | yes | no | no |

- **Menu.** The page is listed as **Employees** under the Admin menu, after Users. The menu shows each item to anyone holding its key, so a plain Accounts login will see an Admin department containing only Employees. If Todd would rather it also sat under Accounts for Tracey, that's a one-line change.
- **Audit rows.** The audit rows for this area (entity type `employee`) become private to `accounts.view` holders through `PRIVATE_ENTITY_TYPES`.
- **What audit rows record for sensitive fields.** For the four sensitive numbers, Health and WorkCover, an audit row says only *which field* changed, never the value. Other fields log before and after as usual.

## Privacy note for Todd (no decision needed unless you want one)

The sensitive numbers, Health and WorkCover are stored as plain text in `photos.db`, like every other figure in Crosscuts. They are protected by the login, the access keys, the masking and the audit log, and the NAS backup copies them with the database.

Encrypting them in the database would mean keeping a key file in `data/config`. The backup and any restore would then need that key too, and losing it would lose the numbers. The plan does **not** do this. Say if you want it, and it becomes a follow-up.

## Data model: migration `069_employees.sql` (additive only)

The exact SQL is in `employees-contracts.md` section 1. In outline, there are six new tables and no existing table changes:

- **`employee_details`**: one row per `pay_people` row, made on first save. It holds every form field that isn't the name, plus role and finish date.
- **`employee_bank_accounts`**: up to three rows per person (`slot` 0 for the main account, 1 and 2 for the other accounts).
- **`employee_qual_types`**: the settings list (name, sort order, retired).
- **`employee_quals`**: one row per qualification held (a type id or a free name, number, issued, expiry, no-expiry, note, file, soft remove).
- **`employee_log`**: append-only, with triggers that refuse UPDATE and DELETE.
- **`employee_documents`**: label, file id, soft remove.
- **`employee_qual_bells`**: bell dedupe, as `vehicle_bells`.

The migration seeds the settings list with six names: White card, First aid, Forklift, Driver licence, Working at heights, Cert III Cabinet Making. These are the mockup's names, and Todd can change them on the page.

No backfill. The runner's `VACUUM INTO` backup runs first on the live database as usual.

## Files

- **New:**
  - `lib/employees.js` (core).
  - `routes/employees.js` (`/api/employees`).
  - `public/employees.html`, `employees.css`, `employees.js`.
  - `public/employeeprint.html`, `employeeprint.css`, `employeeprint.js` (the filled form and the blank form, black on white, laid out like the PDF).
  - `ci/smoke-employees.sh`.
  - `docs/how-to-employees.md`.
- **Changed:**
  - `lib/pages.js` (two pages).
  - `public/shell/shell.js` (the Admin menu item).
  - `lib/audit.js` (a private entity type).
  - `lib/accountsweep.js` (the bell call).
  - `lib/mywork.js` (the Waiting on you line).
  - `ci/smoke.sh`, only where it counts pages or routes.
  - `crosscuts/app/package.json` and `package-lock.json` (0.2.28).
- **No new access key**, so the key counts and presets don't change.

## Checks before release

- `node --check` and the style check.
- The new smoke suite, which covers:
  - Access for admin, Accounts, workshop and no login.
  - Masked values in every answer, with no full number anywhere in a list or file answer.
  - Reveal writes an audit row, and Accounts can reveal but not write.
  - The empty-box-keeps-the-value rule in Edit.
  - At most two other bank accounts.
  - Log UPDATE and DELETE refused at the database (direct SQL in a `VACUUM INTO` copy).
  - A backdated log entry is allowed; a future one is refused.
  - Document upload, read and soft remove, with the file landing under `uploads/files`.
  - The settings list (add, rename, retire, held rows still shown).
  - Bells at 30 and 7 days, sent once, not for an expired qualification, not for a past employee.
  - The Waiting on you count.
  - Audit rows hidden from a login without `accounts.view`.
  - No sensitive value in any audit row's before or after.
- The full local smoke run.
- A browser check on made-up data at 1366 px and 375 px (no sideways scroll), and the print preview of the filled and blank forms against the PDF.

**Not covered by those checks:** printing on paper, and real staff data. Todd or Tracey types the real details in after the update, from the signed paper forms.

## Open small choices (the plan's defaults are used unless Todd says otherwise)

1. **Menu:** under Admin only (the default), or also under Accounts.
2. **Finish date:** a field not on the form, added for the Past filter. Setting it doesn't take anyone off the pay run; that stays the pay run's own On pay run switch.
3. **The orange window:** 60 days on the page, with bells at 30 and 7 days and the Waiting on you line at 30 days.
