# Admin > Documents (0.2.48, migration 084)

Approved by Todd 2026-12-14. A page for admin files (insurance, licences and the like) kept in folders, with an optional expiry date and a bell before it runs out.

## What was built

- Page `documents.html` / `documents.css` / `documents.js`, in the Admin menu after Employees. Folders are sections (heading, Rename, Remove); each document is a row (title and notes, file name and size, expiry, uploaded by and date, Edit / Replace file / Remove). Buttons: New folder, Upload document (dialog: title, folder, file, notes, expiry). A search box filters by title or notes.
- Tables `doc_folders` and `admin_documents` (additive). Removal of both is soft; removing or replacing a document also removes its file, so `GET /api/files/:id` answers 404.
- Folders: one level, trimmed, up to 100 characters, unique case-insensitively among live folders. Removing a folder with live documents is refused with a 400.
- Documents: title (200), folder, one file, notes (2000), optional expiry `YYYY-MM-DD`. Files use the private store (`lib/files.js`) and its allowlist (pdf, png, jpg, xlsx, docx, xls, csv, 25 MB), unchanged.

## Access

Every page and `/api/documents` route is `accounts.view` (the owner holds every key). `GET /api/files/:id` serves a document's file only to `accounts.view` holders; anyone else gets 404. Any holder may edit or remove any document (no uploader-only rule).

## Expiry

Page: no expiry shows nothing; within 30 days (today included) shows orange "Expires in N days"; past shows red "Expired". Sydney today.

Alert (`documents.bellExpiries`, `lib/documents.js`): every live document whose expiry is within 30 days or already past, and whose `alerted_for_expiry` differs from its `expiry`, sends one bell (`document.expiry`, link `/documents.html`) to its uploader plus every enabled admin (role admin or owner, deduped, disabled users skipped), then stores `alerted_for_expiry`. Changing the expiry re-arms it. It runs at boot, every day from 7:00 Sydney (weekends too, checked each minute, `ACCOUNTS_SWEEP_DISABLED=1` turns it off), and inside the accounts sweep (`POST /api/followup/sweep` reports `documentBells`).

## Audit

`doc_folder.create / rename / remove` and `doc.create / update / replace_file / remove`.

## Checks

`ci/smoke-documents.sh` (sourced by `ci/smoke.sh` after Employees): access, folders, upload, download, edit, replace, remove (file 404), expiry states, the bell once per expiry date, re-arm on change, audit rows.
