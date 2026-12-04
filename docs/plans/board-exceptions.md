# Board exceptions

CLAUDE.md non-negotiable 7: the board layout is not redesigned. In `schedule.html`, `schedule.css`, `schedule.js` and `workers.html`, structure, sizes, behaviour and layout stay as they are, except exactly the exceptions below. There are no others. Who approved each and when: `docs/plans/decisions.md`. Nothing in `ci/style-check.js` checks these; this file is the only source.

## Standing rules

- Any visual change on the board must be mirrored in `exportJpg()`, and the print styles stay black on white.
- `alignPanels()` is shared by `renderWeeks` and `exportJpg`, and stays shared.
- `.nav` and `--nav-h` are untouched, except as the menu-bar exception below allows.

## The exceptions

1. **House-style re-theme:** only colours, type, buttons and shadows may change.
2. **Menu bar:** the board and `workers.html` carry the shared menu bar (`#cc-shell`) like every other page. On the board it replaces the old brand and Schedule/Workers links; `.nav` stays as the strip of week buttons, PDF and JPG, sticky just under the menu bar (`--shell-h`), and `--nav-h` now measures both. The menu bar, foot rule and dialogs are hidden in print; `exportJpg()` never drew the bar, so nothing to mirror. The pages without the menu bar are login, setup and photo search (`search.html`), by Todd's choice.
3. **M5, exactly these and no others:** a materials mark and a short production-stage label on each row's existing icon line; a grey "away" chip style for people on leave (and an over-days outline); a "Stage reached" select in the Finish week dialog; a leave/over-days warning in the "+" picker; and a 5-minute data reload when nothing is open. Each is mirrored in `exportJpg()` and print; rows, columns and sizes stay as they are (`docs/plans/m5-plan.md`).
4. **M26, PM confirmation of completion:** in the Finish week dialog the "Complete" choice reads "Installed" and the summary toast says "installed (PM to confirm)": that outcome now records the job as installed, and the project manager confirms complete on the job or project page (`docs/plans/m26-contracts.md`). Label text only; the dialog's layout, the board, print and `exportJpg()` are unchanged.
5. **TV mode:** a TV mode button in `.nav` that goes fullscreen, hides the menu bar and nav, and uniformly scales the current week to fit the screen, with wake lock, auto reload and week rollover; screen only, the board layout, print and `exportJpg()` are unchanged.
6. **Weekend column:** a sixth 'Weekend' day column after Friday, on a slightly different surface tone, mirrored in `exportJpg()` and print (print uses a light grey tint, still black on white).
7. **Weekend leave:** a Weekend chip takes the M5 grey "away" style when the person's leave, sick or other record covers that Saturday or Sunday; regular days off stay Monday to Friday. No new style, size or layout; `exportJpg()` and print already mirror it through `chip.away`.
8. **Light mode (and Teal mode, which behaves the same):** for a login set to Light or Teal mode, the board and `workers.html` take the light tokens and worker chips the pale pair (`hueChip()` in `shared.js`, `lbg`/`lfg` from `lib/schedule.js`), repainted at once when the theme changes. `exportJpg()` follows the theme (Todd's choice). Print keeps today's dark chip pair whatever the theme. Colours only: structure, sizes, layout and behaviour unchanged (`docs/plans/theme-plan.md`).
9. **Smart job picker:** the Add job inputs in the week panels and To start keep their size and place; their suggestion list (replacing the native datalist) matches any words typed against job name, job number, quote number, client and address, also lists open Joinr quotes, and offers "Create new job" last. Picking a job reuses it, including in To start (which no longer always makes a new job); picking a Joinr quote makes the job from it. Screen only: inputs never appear in `exportJpg()` or print, so nothing to mirror; rows, columns and sizes unchanged (`docs/plans/job-merge-plan.md`).
