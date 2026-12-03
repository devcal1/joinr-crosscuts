# Teal mode: a third look, light purple (plan, 2026-12-04)

Status: **plan, waiting for Todd's go.** Builds on Light mode (`theme-plan.md`, released 0.2.30). Target 0.2.31, migration 071.

## What Todd asked
"A second version of light mode called Teal that focuses more on our Joinr colours, primarily light purple." Joinr's colours are the four in its mark (teal, violet, fuchsia, orange).

## Decided
- **Palette: Teal A** (Todd, 2026-12-04; `mockups/theme-teal.html`): a lavender ground with teal still the one working accent (buttons, links, selected). Orange and red keep their meanings.
- Values: `--ink #E9E1FD`, `--surface #FAF8FF`, `--raised #DCCFFB`, `--hairline #D0C2F7`, `--na #B9A6F0`, `--weekend #E1D6FC`; text `--white #1E1438`, `--body #2E2550`, `--label #5F5486`, `--muted #8A80AD`; tints as Light (teal `#0B8A6D`, orange `#C2560C`, stop `#C42B2B`, go `#15803D`, violet `#7C3AED`); `--backdrop rgba(30,20,56,0.45)`.

## Defaults (as Light mode; say if any should differ)
- **Menu:** the account menu lists "Dark mode", "Light mode" and "Teal mode"; the current one is marked "(on)". One click switches at once.
- Everything else behaves exactly like Light: the board follows it with the pale worker chips, the JPG follows it, print never changes, the TV login stays dark, Dark is the default.

## How
- `tokens.css`: Teal reuses the whole Light block and overrides only the ground, surfaces, text and backdrop: `:root[data-theme="teal"]` joins the light selector (`:root[data-theme="light"], :root[data-theme="teal"]`), then a short `:root[data-theme="teal"]` block. Every scoped light override in the pages (about 40 files) changes to cover both, by a mechanical selector edit (`[data-theme="light"]` → `:is([data-theme="light"],[data-theme="teal"])`), and the JS checks that pick the pale chips (`hueChip()` in `shared.js`) treat teal as light.
- **Data (additive):** migration 070's check allows only dark and light, and SQLite cannot change a check in place, so migration 071 adds `users.theme_variant TEXT` (NULL or 'teal'). `PUT /api/auth/me/theme` accepts 'teal' (stores theme 'light' + variant 'teal'); `/me` returns 'dark', 'light' or 'teal'. No table rebuild, no existing data touched.
- `shell/theme.js` and `shell.js`: three values instead of two; the menu shows three items.
- CLAUDE.md "Light mode" exception, `board-exceptions.md` exception 8 and `decisions.md`: add Teal.
- Smoke (`ci/smoke-theme.sh`): PUT teal, `/me` says teal, back to light clears it, bad value 400.

## Build
One Sonnet implementer (the change is mechanical and touches shared files, so not split). Then me: `ci/style-check.js`, the full local smoke once, and the contact sheet re-shot with a Teal column, opened in Chrome. Commit locally; push only on Todd's yes.
