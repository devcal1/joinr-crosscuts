# Supplier accounts: notes and files that stand out (plan; Todd picked C on 2026-12-04, built in 0.2.32)

Todd, 2026-12-04: "On Accounts > Supplier accounts, make it more prominent (and uniform) if there is a note or file attached to an account. Particularly I'll want to know if there is a note." Mockups: `review/supplier-notes/index.html` (untracked).

## Where notes and files live now

- One note (up to 500 characters) and one statement file per supplier line per month (`supplier_statements.note`, `file_id`; `lib/suppliers.js`). Both are edited in the detail line under the row, opened from the name (`public/suppliers.js`, `makeRow`, `renderFile`).
- On the row they show only as `.su-mark` words NOTE / FILE after the name (`renderInfo`): 9 px, `--muted`, identical to each other, floating after names of different lengths, dimmed to 40% on paid and N/A lines. The note text is only in the `title` tooltip. With three months side by side the name cell is about 64 px, so marks and MISSING squeeze names.
- Individual invoices (`public/payablesui.js`) have a description, not a note; a file shows as a grey "File" link line (`.su-pi-sub`). The month print already has a Note column (unchanged by every option).

## Options (all house style: existing tokens, text tags, no icons)

Shared by all three: NOTE = the house "attend to this" badge (orange edge, `--orange-16` fill, `--orange-tint` text, as `hs-badge-check`); FILE = teal outline, no fill, a link that opens the statement in a new tab. Tags keep full strength on paid and N/A lines (the dimming moves from the name cell to the name and MISSING inside it). Light and Teal need nothing extra: the tags use tokens that already switch.

- **A. Tag line under the name.** NOTE, FILE, MISSING on a slim second line under the name, fixed order. Note text by `title` tooltip.
- **B. The note on the row.** A line under the row with the note text (one line, cut with an ellipsis, whole note in `title`) and the FILE tag. Undoes one-line-per-account for those lines.
- **C. Orange edge and note card (recommended).** One line kept. 3 px `--orange` left edge on a line with a note; hover or focus of the name opens a card (surface, orange 1 px border, note text, file link). FILE tag at the right of the name. MISSING moves into the empty Total box (orange outline, "MISSING" placeholder; read-only view shows the word in the cell). Month summary gains "N notes, N files".

## Files each option touches

| File | A | B | C |
|---|---|---|---|
| `crosscuts/app/public/suppliers.js` (`renderInfo`, `makeRow`; C also the card and the summary count in the column's Left to pay) | yes | yes (adds a sub-row per line) | yes |
| `crosscuts/app/public/suppliers.css` (tag classes, paid dimming, A tag line / B sub-row / C edge, card, MISSING in Total; light/teal overrides only if a contrast check needs one) | yes | yes | yes |
| `crosscuts/app/public/payablesui.js` (FILE tag on individual invoices) | yes | yes | yes |
| `crosscuts/app/package.json`, `package-lock.json`, `crosscuts/app/package-lock.json` (version bump) | yes | yes | yes |
| `ci/smoke-*.sh` (checked 2026-12-04: none assert on `.su-mark` or the MISSING text) | no | no | no |
| `ci/style-check.js` | no change expected | no | no |
| Print (`suppliers.js` print builders), `lib/`, `routes/` | no | no | no |

No board files are touched (non-negotiable 7 does not apply).

## Migration

None. The note and the file are already on each line in the API response (`line.note`, `line.file`); the counts for C are worked out in the page from the lines it already loads.

## After Todd picks

Build and commit locally, bump the version, run the full local smoke (one run at a time), screenshot in Dark, Light and Teal, then release on Todd's push yes.
