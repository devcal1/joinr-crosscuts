# CLAUDE.md: Crosscuts engineering rules

Read this before changing anything in this repo. The binding interface details are in `docs/plans/m1-contracts.md`, the reasoning is in `docs/plans/m1-plan.md`, and the product brief is `docs/crosscuts-brief.md`. Where this file and the brief disagree, the brief wins. If a contract looks wrong, report it instead of working around it.

**Start every session by reading `docs/plans/STATUS.md`** (where things stand and the next action), and work in the stages and clear points of `docs/plans/roadmap.md`.

**Where facts live.** CLAUDE.md: lasting rules and commands only, no history. `docs/plans/STATUS.md`: the current state only, under 4 KB, rewritten in place, never appended to. `docs/plans/history/YYYY-MM.md`: what happened and when (releases, checks, approvals). `docs/plans/decisions.md`: Todd's standing decisions. Memory: Todd's preferences and lessons, never a copy of CLAUDE.md or a changelog. STATUS and history updates go in the same commit as the work they describe, with one docs-only commit after each release (Todd, 2026-12-18).

## What Crosscuts is

Crosscuts (called Joinr Crosscuts in Umbrel) is the successor to the TH Cabinets Umbrel app. It runs on Todd's Umbrel home server, on the workshop LAN and over Tailscale. It serves the schedule board that runs on the workshop TV, the photo library, and (in later milestones) jobs, accounts, design and scheduling pages.

M1 added logins, roles, user admin, jobs and an audit log. The board stays unchanged behind login.

Crosscuts runs alongside the old app until cutover. The old app is the schedule of record until then. Crosscuts starts empty for M1 testing; live data is copied in only at cutover.

## Layout

- This repo holds the code and the image build only. The Umbrel packaging lives in a second repo, `devcal1/tenon-umbrel-store` (store id `tenon`), in the folder `tenon-joinr-crosscuts/`: the manifest (`umbrel-app.yml`, app id `tenon-joinr-crosscuts`, port 4933), the compose file, the icon and the `data/` skeleton. The compose file pins the image by tag and digest. That app id is permanent.
- `crosscuts/app/`: the Docker build context. The `version` in `crosscuts/app/package.json` is the single source of truth for the release version and the image tag.
  - `db/`: `index.js`, `migrate.js` and `migrations/`.
  - `lib/`: shared modules (auth, permissions, pages, routes, audit, config, password, time).
  - `routes/`: one router per API area.
  - `public/`: HTML, CSS and JS. `public/shell/` holds the shared shell.
  - `server.js`.
- `tools/`: local dev only, outside the Docker context. `dev-env.js` (local runs), `dev-sqlite-shim.js` (its fallback), `smoke-local/` (the local smoke runner).
- `ci/smoke.sh`: the smoke test script. `.github/workflows/publish.yml` runs it against the built image.
- `docs/`: the brief, plans, and the how-to and reference docs.

## Non-negotiables

1. **Bump `version`** in `crosscuts/app/package.json` on every change under `crosscuts/app/`. It is the image tag, and version tags are immutable: CI fails a push that changes app code without a bump, and the merge job fails if the tag already exists. Keep the root version in `package-lock.json` in step.
2. **Code ships as the published image** `ghcr.io/devcal1/crosscuts-web`. The compose file in tenon-umbrel-store points at it by tag and digest (`<version>@sha256:...`), never `latest`.
3. **Never rename `photos.db`.** It holds the live schedule.
4. **Data lives at `/data/db`, `/data/uploads` and `/data/config` inside the container.** Never mount anything at `/app/db`, because that is source code. The host layout (`data/db`, `data/uploads`, `data/config`) matches the old app, so cutover is a file copy.
5. **Schema changes are new numbered migrations only** (`NNN_name.sql` or `.js`). Keep them additive unless Todd signs off. Never edit an applied migration: a checksum mismatch stops boot. Before pending migrations run on an existing database, the runner writes a `VACUUM INTO` backup to `data/db/backups/`.
6. **Every `/api` route is declared through `defineRoutes` with an access value** (a feature key, an array of keys, `'login'` or `'public'`). The server refuses to boot if any `/api` route lacks one.
7. **The board layout is not redesigned.** Before changing `schedule.html`, `schedule.css`, `schedule.js` or `workers.html`, read `docs/plans/board-exceptions.md`: structure, sizes, behaviour and layout stay as they are except its ten exceptions (re-theme, menu bar, M5 marks, M26 "Installed" label, TV mode, Weekend column, Weekend leave, Light mode, job picker, Workers add from Employees), every visual change is mirrored in `exportJpg()`, print stays black on white, `alignPanels()` stays shared, and `.nav`/`--nav-h` are untouched beyond the menu-bar exception.
8. **Shell CSS classes are prefixed `cc-`**, so they cannot collide with the board's global styles.
9. **Never push anything (any repo, docs included) without Todd's express permission for that push.** Commit locally. A trigger commit to start CI counts as a push too. A push to joinr-crosscuts starts CI and publishes; a push to tenon-umbrel-store changes what Todd's Umbrel offers.
10. **The old app is frozen** (`thcabinets-umbrel-store` and `thcabinets-splash`) until cutover. Do not change its code, manifest, image or data, and do not uninstall it.
11. **Umbrel proxy login stays off.** `PROXY_AUTH_ADD: "false"` is set in the compose file in tenon-umbrel-store (with no whitelist), and umbrelOS's per-app "Require Umbrel login" toggle must stay off. Crosscuts does its own login.
12. **Hands off Joinr (Todd, 2026-10-13).** Joinr's code base is the GitHub repo https://github.com/devcal1/tenon-quotr (local checkout `C:\Users\todd\Desktop\Claude\code\tenon-quotr`, and its worktrees). It may be **read** and searched. Nothing in it may be **added or edited**: no code or doc changes, branches, commits, pushes, merges, migrations or deploys, and no subagent sent to change it. The only exception: warn Todd first with the exact words **THIS WILL TOUCH JOINR**, say what would be changed, and get his yes **twice**.

Pause and ask Todd before anything that touches stored data (migrations that delete rows, restores, cutover steps).

## Look and feel

New UI follows the company house style: the TH Cabinets Brand & Document Style Guide v1.0, the look of the joinr desktop wallpaper. When in doubt, the reference implementation is the Offcuts app (`C:\Users\todd\Desktop\Claude\code\joinr-offcuts`): its tokens are at the top of `src/styles.css`, and its rules are under "Look and feel — binding" in its `CLAUDE.md`.

- **Ground and text:** ink `#101019` ground; surface `#191A24`; raised `#262735`; hairline `#24252F`. Text is white, body `#D3D4DC`, labels `#9A9BA8`, muted `#6F7080`.
- **Colour roles:**
  - Teal `#17C8A0` is the only working accent (tint `#6EE7C9` for small text).
  - Orange `#F97316` means "attend to this".
  - Red `#EF4444` is only for overdue and destructive actions.
  - Violet `#8B5CF6` to fuchsia `#D946EF` is the gradient for numbered discs.
  - The four-colour spectrum (teal, violet, fuchsia, orange) appears only as thin rules.
- **Type and components:** Arial or Helvetica, bold and regular only, with uppercase always letterspaced. No icons, emoji or shadows. Buttons are outlined uppercase text. (The browser's clock and calendar glyphs on time and date inputs are its controls, not icons; allowed.)
- **Shell CSS:** uses these through `cc-` prefixed custom properties (non-negotiable 8). The re-theme of the whole app is M1.2 (`docs/plans/style-plan.md`).
- **Twelve named exceptions, each approved by Todd. There are no others.** Binding wording: `docs/plans/style-exceptions.md`. **Read it before changing the look of anything named here**, or adding a colour, icon or font anywhere.
  - **Worker colours:** each worker's own `hue`, wherever workers appear.
  - **Board icons:** the board's Phosphor icon buttons only.
  - **Planner layer markers:** small layer-colour markers, Planner page only.
  - **Menu department rules:** thin 2 px rules in the menu bar only.
  - **Notes paper:** cream sticky notes, Notes page only.
  - **Notes reacts:** four drawn marks, Notes page only.
  - **Loading cursor:** the pulsing Joinr dot, set by the shared shell only.
  - **Benchtop designer shape diagrams:** on the Add piece buttons only.
  - **Red new badges:** drawn by the shared shell only; pages never set the colour or class.
  - **Order card note icon:** the Send to order card popup only.
  - **Invoice font:** Inter, `invoice.css` only.
  - **Light mode:** Light and Teal themes through tokens only; Dark must render exactly as before.
- **The style check:** `ci/style-check.js` enforces this in CI. If it fails, fix the page, not the check.

## Local development

Local runs use the real `better-sqlite3`, or `node:sqlite` through a shim where it won't load (`tools/dev-env.js` decides, and stops reminder emails). From the repo root, in Git Bash:

```
cd crosscuts/app && DB_DIR=../../.dev/db UPLOADS_DIR=../../.dev/uploads CONFIG_DIR=../../.dev/config node -r ../../tools/dev-env.js server.js
```

Smoke suites: `node tools/smoke-local/run.js` (about 2.5 minutes, in up to 4 groups side by side; one run at a time). While working, use `--changed` (only the suites the changed files matter to) or `--only "amex theme"`; run everything before a release. A new suite file needs a line in the `SUITES` array of `ci/smoke.sh`, and one in `SUITE_NEEDS` if it uses another suite's data. `.dev/` is git-ignored. **CI smoke tests are the real verification**: a local pass does not prove the image works.

Page check: `node tools/pagecheck/run.js` (about 30 seconds) opens every page in headless Edge and reports script errors and load times; `--only "jobs job"` for some, `--compare FILE` against earlier figures. `node ci/undeclared-check.js` (1 second, also in CI) finds names used but never declared.

**Fast pages:** `lib/statics.js` versions every link in a page and sends the shell's first answers with it (`lib/shellstate.js`, read through `window.ccPage` in `public/shell/page.js`). A script that adds a stylesheet or script later uses `ccPage.style()` or `ccPage.asset()`, never a bare path. Start a page's requests together, not one after another.

## Release flow

Releasing takes two repos: Umbrel only offers an update when `version:` changes in the tenon-umbrel-store manifest.

1. Bump `version` in `crosscuts/app/package.json` (and the root version in `package-lock.json`) and commit. Todd says push, and the commits go to `main`.
2. CI builds each architecture on a native runner and smoke-tests the exact image it will publish.
3. Each image is pushed by digest.
4. A final job reads the version from `package.json` and fails if `ghcr.io/devcal1/crosscuts-web:<version>` already exists. Otherwise it merges the digests into one manifest and sets three tags: `<version>`, `latest` and `sha-<full commit hash>`.
5. The job writes the line to paste into the run summary: `image: ghcr.io/devcal1/crosscuts-web:<version>@sha256:<digest>`.
6. In tenon-umbrel-store, paste that line over the `image:` line in `tenon-joinr-crosscuts/docker-compose.yml`, then bump `version:` (the same number as `package.json`) and `releaseNotes:` in `tenon-joinr-crosscuts/umbrel-app.yml`. Push that repo only when Todd says so.
7. Todd clicks **Update** in umbrelOS.

After every push (to either repo), rewrite `G:\My Drive\context\projects\crosscuts\status.md` in place. It is the plain-English project summary Todd's assistant reads aloud: what it is, status (complete, in progress, blocked), key design decisions, recent changes, next steps, and links. Never put secrets in it.
