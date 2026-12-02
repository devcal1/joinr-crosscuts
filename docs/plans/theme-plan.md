# Light / dark mode per user: plan (draft, 2026-12-02)

Status: **plan done, all five decisions made (2026-12-02); waiting for Todd's go to build.** Target release 0.2.30, migration 070.

## What it does

Each person can switch Crosscuts between **Dark** (today's look, the default for everyone) and **Light**. The choice belongs to the login, so it follows them to any device. The workshop TV account stays dark unless someone changes that login.

- **Where:** the account menu (your name, top right) gets one item, "Light mode" (or "Dark mode" when light is on). One click switches the page straight away, with no reload.
- **Login, setup and photo search** (pages without the menu bar) show the last choice made on that browser. There is no toggle on them.
- **Print never changes.** Every print page and print style stays black on white.
- **The board follows the theme** (Todd, 2026-12-02): colours only; layout, print and the TV login (dark) are unchanged. Board exception 8.
- **Board JPG export follows the theme** (Todd, 2026-12-02): a light-mode user gets a light JPG. `exportJpg()` keeps reading the live tokens, so it needs no pinning; the worker chips in it use the light variant too.

## Why it is cheap here

Every screen colour already comes from one file, `public/tokens.css` (`ci/style-check.js` blocks colour literals anywhere else). Light mode is mostly a second set of values for the same tokens: `--ink`, `--surface`, `--raised`, `--hairline`, `--na`, `--weekend`, the text greys, the `*-tint` colours (too pale on white) and `--backdrop`. That set sits inside `@media screen { :root[data-theme="light"] { ... } }`, so print never sees it.

## The tricky parts (found in the code survey)

1. **`--white` and `--ink` mean two things.** Mostly `--white` means "strongest text" and `--ink` means "page ground", and those should flip. But some uses are fixed colours that must not flip: white text on the red new badge, on teal buttons and on worker chips; ink text on the cream Notes paper; ink lines in print styles (print is safe because of the screen-only scope). Fix: add fixed tokens (`--on-accent`, `--on-stop`, `--paper-ink`) and move those uses to them. About 320 `var(--white)` and 190 `var(--ink)` uses; most are the flipping kind. Each page needs a short check.
2. **Worker colours** (`hueColors()` in `lib/schedule.js`, copied by hand in `public/shared.js`) are tuned for dark: a dark chip with light text. On a light page they still read, but they look heavy. Decided (Todd, 2026-12-02): a light variant, pale chip with dark text in the same hue, picked by theme. Both copies change together.
3. **Board JPG export** (`exportJpg()` in `schedule.js`) reads the live tokens, so it follows the theme already. What it must also pick up is the light worker chip colours (point 2): the server sends `chip.bg`/`chip.fg`, so it will send a light pair too (`chip.lbg`/`chip.lfg`) and the board and JPG choose by theme.
4. **No flash on load.** Pages are static HTML. A tiny `public/shell/theme.js` loaded first in `<head>` sets `data-theme` from `localStorage` before the page paints. `shell.js` then checks `/api/auth/me` and corrects it if the login's choice differs (a new device).
5. **House style.** CLAUDE.md allows nine named exceptions "and no others". A light theme departs from the ink ground, so it needs Todd's yes as a tenth, recorded in `decisions.md`. If the board follows the theme, `board-exceptions.md` gets exception 8 (colours only, layout, print and JPG unchanged).

## Data and API

- Migration `070_user_theme.sql` (additive): `ALTER TABLE users ADD COLUMN theme TEXT NOT NULL DEFAULT 'dark' CHECK (theme IN ('dark','light'))`.
- `GET /api/auth/me` adds `theme`.
- `PUT /api/auth/me/theme` `{ theme: 'dark' | 'light' }`, declared through `defineRoutes` with access `'login'`. It changes only your own login. Not written to the audit log (a display preference; say if you want it logged).
- Smoke test: set light, read it back from `/me`, reject a bad value, and check that a fresh user is dark.

## Build waves (Sonnet 5.5 implementers)

**Wave 0, me: light palette mockups.** Done: Todd picked B.

**Wave 1, one Sonnet agent: the foundation** (it has to land first). Migration 070, the route and `/me`, `theme.js` in the `<head>` of all 55 pages plus login, setup and search, the account-menu item in `shell.js`, the light token set and fixed tokens in `tokens.css`, the style-check update for the new tokens, and the smoke steps. Version bumped to 0.2.30.

**Wave 2, four Sonnet agents in parallel**, each in its own worktree with no shared files:
- (a) shell and shared: `shell/shell.css`, `components.css`, badges, dialogs, login, setup and search.
- (b) board: `schedule.css`, `schedule.js`, `workers.html`. Colours only under board rule 7; `exportJpg()` checked in both themes, light chips included; print checked.
- (c) exception pages: planner, notes, benchtop (layer markers, paper and diagrams must still read on light).
- (d) all other pages, in two halves (a to l, m to z) if the list is long.

Each agent moves the fixed-colour uses to the new tokens, opens each of its pages in light and dark on its own local dev port, and sends screenshots. Only one full local smoke runs at a time (fixed fake-Joinr ports).

**Wave 3, me: join and check.** Merge the worktrees here, worker colour light variant if chosen, then one full local smoke run, the style check, and a page-by-page look in both themes as a contact sheet in Chrome. Docs: CLAUDE.md (tenth exception, about 400 B; the file is 13.4 KB of 17 KB), `decisions.md`, `board-exceptions.md`, STATUS and history. Commit locally. **Push only on Todd's yes.** CI is the real check; then the store update.

## Decisions for Todd (asked one at a time)

1. Tenth house-style exception: **yes** (Todd, 2026-12-02).
2. Board follows the theme: **yes** (Todd, 2026-12-02).
3. JPG export: **follows the theme** (Todd, 2026-12-02).
4. Worker chips: **light variant** (Todd, 2026-12-02).
5. Palette: **Light B, cool grey** (Todd, 2026-12-02; `mockups/theme-palettes.html`).

## Light B values (from the mockup)

Ground `--ink #EEF0F4`; `--surface #FFFFFF`; `--raised #E3E6EC`; `--hairline #D8DCE3`; `--na #C4C9D2`; `--weekend #E6E9EF`. Text: `--white #101019`, `--body #2B2D38`, `--label #5A5E6C`, `--muted #858A98`. Tints for small text: teal `#0B8A6D`, orange `#C2560C`, stop `#C42B2B`, go `#15803D`. `--backdrop rgba(16,16,25,0.45)`. Teal, orange, red, violet, fuchsia and the spectrum are unchanged. Light worker chip: `oklch(92% 0.05 hue)` with text `oklch(36% 0.10 hue)`.
