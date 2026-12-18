# Efficiency review, 2026-12-18 (0.2.55)

Todd asked for ways to make Crosscuts more efficient to use and to develop. One agent reviewed, others built; every diff was re-read. The database and server were already quick (API calls 3 to 15 ms on the PC), so no index or query was changed.

## Done in 0.2.55

| Change | Where | Measured |
|---|---|---|
| Text answers are compressed, except `no-store` ones and the helper's stream | `server.js` | all 62 pages opened once: 5,302 KB down to 2,032 KB |
| Scripts, styles and images carry `?v=<content hash>` and are kept for a year | `lib/statics.js` | job page repeat load: 51 "has it changed?" requests, about 10 in the prototype |
| Identical GETs in progress share one request; any write clears the list | `public/shared.js` | 42 API calls on the job page, 32 to 38 in the prototype |
| Remind on the Invoices page comes from a `canRemind` flag | `lib/invoicelanes.js`, `public/invoices.js` | 83 overdue: 249 API calls down to 6 |
| The `npm ci` layer no longer changes with the version number | `Dockerfile` | layer ids identical across two versions (BuildKit); starts saving with the release after 0.2.55 |
| The job page's hidden Orders and Drawers code removed | `public/job.js`, `job.html` | `job.js` 111 KB down to 72 KB |
| Uncalled drawer write code removed (read routes and data stay) | `lib/drawers.js` | 1,108 lines down to 521 |
| One `handler(label)` and one `nowIso()` | `lib/httperror.js`, `lib/time.js` | 34 and 47 copies removed |
| Local smoke runner in the repo | `tools/smoke-local/` | about 40 minutes down to about 6, same assertions |
| One `SUITES` array, `SMOKE_ONLY`, no 62 second sleep | `ci/smoke.sh` | about 1 minute less per CI run |
| Local runs use the real `better-sqlite3` | `tools/dev-env.js` | |

Also fixed: copies made before an employee merge are now archived (encrypted) by the nightly backup, and the loose copy is removed only once the archive has been opened and its database matches (`backup-contracts.md` section 5.5).

## Good to know

- Four stylesheets (`tokens.css`, `shell/shell.css`, `tasks.css`, `orderui.css`) have no `?v=`: page scripts look for them by the end of their address.
- A new `ci/smoke-*.sh` must be listed in `SUITES`, or the run fails.
- Copies made before a migration are archived too, but their loose files are never removed, as the contract says.

## Looked at and left

- New indexes, less polling, parallel CI suites, a bundler, splitting `job.js`: little gain at this size.
- `Phosphor.woff` and `.ttf` (fallback fonts) and `public/assets/th-header-banner.png` (nothing refers to it): harmless, kept.
- `public/accounts.js` asks for % complete for the first 500 jobs only. Years away.
- `tools/screenshots/seed.js` is out of date (it uses retired routes).
- `.dev` holds about 1.8 GB of old demo data. Todd to say what can go.
