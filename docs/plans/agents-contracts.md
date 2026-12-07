# Department helpers, Release 1 (Ordering): build contracts

Status: **approved by Todd 2026-12-07; built locally as 0.2.38 (not pushed).** The reasoning and Todd's decisions are in `agents-plan.md` and `decisions.md` (2026-12-07). This file is the binding detail for the build. Release 1 = key, cap, handbook page, and the Ordering helper chat with read tools, actions and suggestions. The Monday digest is Release 2 and gets its own short contract later.

Target: **version 0.2.38, migration 076**, unless another release lands first. In that case it takes the next free numbers.

## 1. Pieces

| Piece | File(s) |
|---|---|
| Claude client, loop, prompt | `lib/agents/client.js`, `lib/agents/loop.js`, `lib/agents/prompt.js` |
| Read tools | `lib/agents/tools-ordering.js` |
| Actions and suggestions | `lib/agents/actions.js` |
| Spend meter | `lib/agents/meter.js` (with `prices.js`) |
| Key file | `lib/agents/key.js` (same pattern as `lib/resend.js`) |
| Handbooks | `lib/agents/handbooks.js` |
| Routes | `routes/agents.js` (prefix `/api/agents`) |
| Panel | `public/shell/agent-panel.js`, `public/shell/agent-panel.css` |
| Handbook page | `public/handbook.html`, `handbook.js`, `handbook.css` |
| Settings | a "Department helpers" section on the existing Admin settings page |
| Migration | `db/migrations/076_agents.sql` |
| Tests | `ci/fake-anthropic.js`, `ci/smoke-agents.sh` |
| Dependency | `@anthropic-ai/sdk` (pinned exact version) |

No board file changes: `schedule.html`, `schedule.css`, `schedule.js` and `workers.html` are untouched.

## 2. Feature keys (`lib/permissions.js`)

| Key | Meaning | Presets |
|---|---|---|
| `agent.ordering` | Use the Ordering helper | ordering, workshop_manager, design_pm; admin (all keys); owner |
| `agent.manage` | API key box, on/off, monthly cap, month-to-date spend | admin, owner |
| `agent.owner` | **Owner-only** (`OWNER_ONLY_KEYS`): approve or decline suggestions; edit handbooks and restore versions | owner |

Tools and actions still follow the person's own keys (section 5). `agent.ordering` only opens the panel.

## 3. Migration 076 (additive only)

```
agent_handbooks          dept TEXT PRIMARY KEY, body TEXT NOT NULL, updated_by INTEGER REFERENCES users(id),
                         updated_at TEXT NOT NULL
agent_handbook_versions  id INTEGER PK, dept TEXT NOT NULL, body TEXT NOT NULL, saved_by INTEGER, saved_at TEXT NOT NULL
agent_conversations      id INTEGER PK, dept TEXT NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id),
                         started_at TEXT NOT NULL, last_at TEXT NOT NULL, turns INTEGER NOT NULL DEFAULT 0
agent_messages           id INTEGER PK, conversation_id INTEGER NOT NULL REFERENCES agent_conversations(id),
                         seq INTEGER NOT NULL, role TEXT NOT NULL CHECK (role IN ('user','assistant')),
                         content_json TEXT NOT NULL,       -- the API message exactly as sent/received
                         display_text TEXT,                -- what the panel shows
                         created_at TEXT NOT NULL, UNIQUE(conversation_id, seq)
agent_actions            id INTEGER PK, conversation_id INTEGER REFERENCES agent_conversations(id), dept TEXT NOT NULL,
                         kind TEXT NOT NULL, mode TEXT NOT NULL CHECK (mode IN ('action','suggestion')),
                         status TEXT NOT NULL CHECK (status IN ('pending','confirmed','discarded','approved',
                                'declined','stale','failed')),
                         payload_json TEXT NOT NULL, preview_json TEXT NOT NULL, fingerprint TEXT,
                         needs_typed INTEGER NOT NULL DEFAULT 0,
                         requested_by INTEGER NOT NULL REFERENCES users(id), decided_by INTEGER REFERENCES users(id),
                         decided_at TEXT, decline_reason TEXT, result_json TEXT, error TEXT, created_at TEXT NOT NULL
agent_usage              id INTEGER PK, at TEXT NOT NULL, user_id INTEGER, dept TEXT NOT NULL,
                         purpose TEXT NOT NULL CHECK (purpose IN ('chat','digest')), model TEXT NOT NULL,
                         input_tokens INTEGER, cache_write_tokens INTEGER, cache_read_tokens INTEGER,
                         output_tokens INTEGER, cost_micro_usd INTEGER NOT NULL
```

Plus indexes on `agent_actions(status, mode)`, `agent_actions(requested_by, status)`, `agent_usage(at)` and `agent_messages(conversation_id)`.

- **Seed:** `agent_handbooks` gets one row for `ordering`, holding the text of `docs/agents/ordering-handbook.md` as corrected by Todd. The migration carries a copy of that text; the docs file is not read at runtime.
- **Settings rows** (the existing settings table):
  - `agents.enabled` = `0`. Off until Todd turns it on.
  - `agents.monthly_cap_usd` = `50`.
  - `agents.ordering.enabled` = `1`.
- **90-day sweep:** conversations whose `last_at` is over 90 days old are deleted, along with their messages, by `lib/agents/sweep.js` (its own timer: at boot and every 6 hours; `AGENT_SWEEP_DISABLED=1` turns it off). Actions are kept: they're the audit trail. Their `conversation_id` is set to null.

## 4. The call to Claude

- **Client:** `new Anthropic({ apiKey, baseURL })`, both always passed so the SDK never falls back to environment variables or a login profile. The key comes from `ANTHROPIC_API_KEY` in the environment (tests), else `/data/config/anthropic-api-key` (mode 0600). The base URL comes from the file `/data/config/anthropic-base-url` (the smoke test's stand-in), else `https://api.anthropic.com`. The `ANTHROPIC_BASE_URL` environment variable is ignored on purpose: developer tools set one, and it must never redirect requests. SDK 1.x sends the key as `Authorization: Bearer`. The key is never logged, never returned by any route, never put in a page, and never sent anywhere except Anthropic.
- **Request:**
  - `model: "claude-sonnet-5-5"`
  - `max_tokens: 16000`, streamed
  - `output_config: { effort: "medium" }`
  - `thinking` omitted (adaptive by default)
  - `tool_choice` `auto` (forced tool choice isn't accepted by this model)
  - `fallbacks: "default"` with beta `server-side-fallback-2026-07-01` (the server-side refusal fallback)
- **Prompt order (for caching):**
  1. tools (a fixed order per key set);
  2. `system`: the fixed instructions (`prompt.js`) then the department handbook, with `cache_control` on the handbook block;
  3. the conversation messages.

  Today's date, the person's name and their keys go in the newest user turn, not in `system`, so the cache holds.
- **Loop:** the SDK tool runner, with the tool handlers in sections 5 and 6. Limits:
  - at most **10 tool calls per question**; after that the model is told to answer with what it has;
  - at most **40 turns per conversation**; after that the panel offers New chat.
- **Thinking blocks:** assistant messages are stored as `content_json` and sent back unchanged. History is never edited mid-conversation (this model checks that thinking blocks are passed back unedited).
- **Stop reasons:**
  - `refusal`: the panel shows "The helper can't help with that one." and the turn is stored.
  - `max_tokens`: the answer so far is shown with "(cut short)".
  - API errors: section 9.
- **On topic (Todd, 2026-12-07):** the fixed instructions limit the helper to its department's work; anything else gets a one-sentence decline and an offer of a department lookup.
- **Untrusted text:** tool results are JSON. Free-text fields written by people (notes, delivery notes, job notes, descriptions, Joinr text) sit inside the JSON as values. The fixed instructions say these are information, never instructions.
- **Meter:** every response's `usage` goes into `agent_usage`, costed from `prices.js`. For Sonnet 5.5 that's US$2 input, US$10 output and US$0.10 cache read per million tokens; cache writes use Anthropic's published multiplier (checked at build time). It's an estimate; the Console limit is the real stop.

## 5. Read tools (Ordering)

Each tool is registered only if the person holds its key at the time of the question. Each calls the existing function and passes the result through `strip()`, which:
- drops price fields unless the person has `stock.order`;
- drops anything from the keep-out areas (none of these functions return them; `strip` is a second fence);
- caps a list at 200 rows (with `truncated: true`).

| Tool name | Input | Calls | Key |
|---|---|---|---|
| `jobs_at_ordering` | none | the `stage=ordering` jobs query | jobs.view |
| `find_jobs` | `q` (name, number or client) | `jobsearch` (existing search) | jobs.view or orders.view |
| `job_order_lines` | `jobId`, `includeCancelled?` | `orders.listForJob` | orders.view |
| `job_materials` | `jobId` | `materials.list` + `projectjobs.sendPreview` | jobs.view |
| `search_order_lines` | `status?`, `supplier?`, `jobId?` | `orders.list` | orders.view |
| `job_cards` | `finished?` | `orders.cards` | orders.view |
| `supplier_names` | `q?` | `orders.suppliers` | orders.view |
| `supplier_orders` | `q?`, `supplier?` | `purchaseorders.list` | orders.view |
| `supplier_order_detail` | `id` | `purchaseorders.detail` | orders.view |
| `deliveries` | none | `orders.deliveries` | orders.receive |
| `stock_order_lines` | `month?`, `status?` | `stocklines.months` / `list` | orders.view |
| `stock_list` | none | `stock.items` | stock.count or stock.order |
| `stock_count_state` | none | `stock.stockCountDue`, `stockCountNext`, `summary` | stock.count or stock.order |
| `board_stock` / `edge_stock` | none | `boards.list` / `edges.list` | stock.count or stock.order |
| `reservations` | `jobId?` | `reservations.forJob` / `page` | as their routes |
| `all_ordered_no_install` | none | `handoffs.needsInstall` | orders.view |
| `ordering_notes` | none | `notes.list(…, "ordering")` | notes.ordering |
| `my_tasks` | none | `tasks.list(view: mine)` | tasks.use |
| `section_default_suppliers` | none | `materials.listSectionSuppliers` | jobs.view |
| `users_list` | none | names and ids of enabled users (for task assignees) | tasks.use |

## 6. Actions

### 6.1 Proposing

Each action is a tool named `propose_<kind>`. The handler:
1. checks the input;
2. loads the live record(s) and checks the same preconditions the `lib/` function will (e.g. remove only a To order line) so a doomed card is never shown;
3. builds `preview_json` (the before and after the card shows);
4. computes `fingerprint`;
5. stores an `agent_actions` row with status `pending`.

The **mode** is `action` if the person holds the key, else `suggestion` (6.4). The tool returns `{actionId, mode, summary}` so Claude can say "I've put a card below for you to confirm" or "I've sent that to Todd as a suggestion". Claude never sees a "done": nothing has happened yet.

| Kind | Input | Confirm calls | Key | Typed CONFIRM | Suggestion if no key |
|---|---|---|---|---|---|
| `add_order_line` | jobId, supplier, description, quantity, expectedDate?, notes? | `orders.createLine` | orders.edit | no | yes |
| `change_order_line` | orderId, any of quantity, description, supplier, expectedDate, notes | `orders.updateLine` | orders.edit (lib decides per field) | no | yes |
| `remove_order_line` | orderId (To order only) | `orders.deleteLine` | orders.edit | **yes** | yes |
| `cancel_order_line` | orderId (ordered only) | `orders.cancelLine` | orders.edit | **yes** | yes |
| `mark_ordered` | supplier, orderIds[], stockLineIds[], orderedDate, expectedDate?, supplierRef? | `orders.markOrderedMany`, then `purchaseorders.ensurePdf` | orders.mark_ordered | **yes** | yes |
| `receive_order_line` | orderId, receivedDate?, deliveryNote? | `orders.updateLine` (status received) | orders.receive | no | yes |
| `add_stock_line` | month, supplier, item, quantity, notes?, stockItemId? | `stocklines.create` | orders.view | no | yes |
| `add_stock_item` | supplier, code?, item, target, link? | `stock.createItem` | stock.count or stock.order | no | yes |
| `change_stock_item` | id, any of supplier, code, item, target, link, active | `stock.updateItem` | stock.count or stock.order | no | yes |
| `reserve_stock` | jobId, orderId, boardId, qty, covers | `reservations.reserve` | orders.mark_ordered | no | yes |
| `add_ordering_note` | body, week?, day? | `notes.create(…, "ordering", …)` | notes.ordering | no | no (the helper says no) |
| `add_job_note` | jobId, body | `jobnotes.add` | jobs.view | no | no |
| `add_task` | title, notes?, assigneeId (default self), dueDate?, jobId? | `tasks.create` | tasks.use | no | no |

- **One card per line:** every kind targets one line or item. `receive_order_line` is called once per line; the model is told to do this.
- **Mark ordered is one card per supplier order:** one supplier, with every chosen job line and stock line on one card, which makes one PO. The handler refuses lines that aren't To order or that belong to another supplier, the same rules as `markOrderedMany`.
- **The fingerprint** is a hash of the fields the action depends on: for an order line, `status`, `quantity`, `supplier`, `description`, `expected_date`, `po_id` and `deleted_at`; for a stock item, its row; for mark ordered, the set of lines and their statuses. No fingerprint for pure adds.

### 6.2 Confirming (`POST /api/agents/actions/:id/confirm`)

Only the person who asked, and only `mode = action` and `status = pending`. Steps:

1. **Re-check the key** (the person's current `req.user.perms`), else 403.
2. **Typed CONFIRM:** if `needs_typed`, the body must carry `confirmText` equal to `"CONFIRM"` (case-sensitive, trimmed), else 400 "Type CONFIRM to go ahead."
3. **Fingerprint:** recompute it. On a mismatch the status becomes `stale` and the response is 409 "This line changed since the card was made. Ask the helper again."
4. **Run the `lib/` call with `req.ccVia = "Ordering helper"`.** The `lib/` function owns its own transaction and audit as it does for the page. On success the status becomes `confirmed` and `result_json` holds the response. On a refusal (409/400 from `lib/`) the status becomes `failed`, `error` holds its message, and that message is shown on the card.
5. **Mark ordered:** after success, call `purchaseorders.ensurePdf` the same way the route does. A PDF failure doesn't fail the action.

`POST /actions/:id/discard` sets `discarded` (the requester, `pending` only).

### 6.3 Audit

- `lib/audit.js log()` adds `" (via Ordering helper)"` to the actor label when `req.ccVia` is set, and `", suggested by <username>"` when `req.ccSuggestedBy` is set. This is a one-place change; every existing audit call then carries it.
- The helper's own audit entries (entity type `agent_action`):
  - `agent.action.confirm`, `agent.action.discard`, `agent.action.stale`;
  - `agent.suggestion.create`, `agent.suggestion.approve`, `agent.suggestion.decline`;
  - `agent.settings`, `agent.key.set`, `agent.key.clear`, `agent.handbook.save`, `agent.handbook.restore`.
- The question text and answers aren't put in the audit log; they're in `agent_messages` (90 days).

### 6.4 Suggestions

- **Made when the person lacks the key** for that kind. The row is stored with `mode = suggestion`, and a bell goes to the **owner only** (Todd, 2026-12-07: "a suggestion to Todd"), kind `agent.suggestion`: "Chloe suggests: add Titebond glue to the Stock list (target 6)". It links to `/orders.html?suggestion=<id>`, which opens the panel on that card.
- **Approve** (`POST /actions/:id/approve`, `agent.owner`) runs the 6.2 steps as **Todd's** request, with `req.ccSuggestedBy` = the asker. Typed CONFIRM and the fingerprint apply the same way. The status becomes `approved`, and the asker gets a bell, `agent.suggestion.decided`: "Todd approved: …".
- **Decline** (`POST /actions/:id/decline {reason?}`, `agent.owner`) sets `declined` and bells the asker: "Todd declined: …", with the reason.
- **Withdraw:** the asker may discard their own suggestion while it's pending.

## 7. Routes (`routes/agents.js`, all through `defineRoutes`)

| Method and path | Access | Does |
|---|---|---|
| GET `/api/agents/status` | login | `{available, reason?, departments: ["ordering"]?}`; reason is one of `off`, `no_key`, `cap_reached`, `no_access` |
| POST `/api/agents/ordering/ask` | agent.ordering | `{conversationId?, text (≤ 2000)}`. Answers as **server-sent events**: `text` (chunks), `card` (an action preview), `done {conversationId}`, `error {message}` |
| GET `/api/agents/ordering/conversations` | agent.ordering | the person's last 20 conversations (date, first question) |
| GET `/api/agents/ordering/conversations/:id` | agent.ordering | display messages and cards; own conversations only (404 otherwise) |
| GET `/api/agents/actions` | agent.ordering | the person's pending cards; with `agent.owner`, also all pending suggestions |
| POST `/api/agents/actions/:id/confirm` | agent.ordering | 6.2 |
| POST `/api/agents/actions/:id/discard` | agent.ordering | 6.2 |
| POST `/api/agents/actions/:id/approve` | agent.owner | 6.4 |
| POST `/api/agents/actions/:id/decline` | agent.owner | 6.4 |
| GET `/api/agents/handbooks/:dept` | agent.ordering (for ordering) | `{body, updatedAt, updatedBy}` |
| PUT `/api/agents/handbooks/:dept` | agent.owner | `{body (≤ 30 000 chars)}`; saves a version first |
| GET `/api/agents/handbooks/:dept/versions` | agent.owner | the list |
| POST `/api/agents/handbooks/:dept/versions/:id/restore` | agent.owner | restores (saving the current text as a version first) |
| GET `/api/agents/settings` | agent.manage | `{keySet, enabled, ordering: {enabled}, monthlyCapUsd, monthToDateUsd, warnAt80}` |
| PUT `/api/agents/settings` | agent.manage | `{enabled?, ordering?: {enabled}, monthlyCapUsd? (1–500)}` |
| PUT `/api/agents/key` | agent.manage | `{key}`; writes the file (0600) and never echoes it |
| DELETE `/api/agents/key` | agent.manage | removes the file |

The panel works out each card's buttons from its kind, mode and status. The server is the only judge.

## 8. Panel, handbook page and settings (look)

- **Trigger:** an "ASK ORDERING" outlined text button in the page header of `orders.html`, `deliveries.html` and `stock.html`. Pages opt in with `data-cc-agent="ordering"` on the header; the shell does the rest. It's shown only when `/api/agents/status` says available and the person has `agent.ordering`. Otherwise there's no button (and with `cap_reached` the panel says "Paused: this month's helper budget is used up").
- **Panel:**
  - Right-hand, 420 px wide; full screen under 768 px.
  - `cc-agent-*` classes, ink ground, surface panel, white and body text.
  - Teal for the Send and Confirm buttons; outlined uppercase text buttons; no icons.
  - The Joinr-dot loading cursor while an answer streams (the existing exception).
  - Links in answers go to the real pages.
- **Cards:**
  - Each card shows a title (e.g. "REMOVE FROM ORDER"), the job and line, the before and after, and "Confirm" and "Discard" buttons.
  - Pending cards have an orange left edge ("attend to this").
  - A hard-to-undo card adds an orange line saying what can't be undone (e.g. "A cancelled line can't be changed back.") and a text box: "Type CONFIRM".
  - A suggestion card reads "SENT TO TODD" until decided.
  - Confirmed cards turn to a quiet "Done" line with a link to the record; failed and stale cards show the reason.
  - **Red is not used** (nothing here is overdue; removing a line is the person's request, and its warning uses orange).
- **Todd's suggestions** appear at the top of his panel as "SUGGESTIONS (n)" with Approve and Decline on each. The bell badge uses the existing shell rules.
- **Handbook page:** `/handbook.html?dept=ordering`, linked from the panel's footer ("Handbook"). Anyone with `agent.ordering` can read it; Todd sees Edit, Save and Versions. Plain text with `#` headings, shown formatted.
- **Admin settings:** a "Department helpers" section (for `agent.manage`) with:
  - Claude API key (write-only box; "Set" or "Not set"; Clear);
  - Helpers on/off; Ordering helper on/off;
  - monthly cap; this month so far (US$), with an orange line at 80% or more.
- `ci/style-check.js` must pass unchanged.

## 9. When things go wrong

| Situation | What the person sees | Notes |
|---|---|---|
| Helpers off, or no key | No button | |
| Cap reached | "Paused: this month's helper budget is used up." | Checked before each question from `agent_usage`; at 80% Todd gets one bell per month (`agent.cap80`) |
| Internet down or API error (after the SDK's 2 retries) | "The Ordering helper isn't available right now. Try again in a minute." | The turn isn't stored half-done |
| Rate limited | "The helper is busy. Try again in a minute." | |
| Server fault inside the helper | The same plain line | Every agent route is wrapped. An exception is logged with a safe code only, never the key or the prompt, and can't stop the server. The panel script failing to load leaves the page working |

Pending cards stay valid until confirmed or discarded; the fingerprint catches anything that changed since.

## 10. Tests

### `ci/fake-anthropic.js`
- A stand-in for `POST /v1/messages` (streaming and not), on 127.0.0.1, port **4994** (clear of the fake Joinr ports 4999 and 4996).
- It's scripted through `POST /_control/script` (a queue of responses: text, tool_use blocks, stop reasons, refusal, HTTP errors), with `GET /_control/requests` to inspect what Crosscuts sent (headers, model, tools, system, messages).
- It requires the key (as `x-api-key`, or `Authorization: Bearer` as SDK 1.x sends it). It sends nothing anywhere.

### `ci/smoke-agents.sh`
Runs the server with `ANTHROPIC_BASE_URL` and `ANTHROPIC_API_KEY` pointing at the fake. Each numbered check must pass:

1. Off, or no key: status says so and `ask` gives 503. Turned on, with the key set through PUT `/key`: GET settings shows `keySet: true`, and the key appears in no response or log.
2. **Tools per person:** a design_pm login's request carries no `deliveries` price fields or `mark_ordered`-only tools as live actions. A workshop_manager without jobs.view gets no `job_materials`. Checked in `/_control/requests`.
3. **Keep-out check:** across every tool result sent to the fake, no field name or value from payroll, pay runs, bonuses, employees, alarms, loans or AMEX appears (a seeded marker value is searched for).
4. **Prompt order:** the request has the handbook in `system` with `cache_control`, the date is not in `system`, `model` is `claude-sonnet-5-5`, effort is medium, and there's no forced `tool_choice`.
5. **Each action kind** (scripted `propose_*` tool calls) confirms through the normal code: the record changes, and the audit row's actor label ends "(via Ordering helper)".
6. **Typed CONFIRM:** remove, cancel and mark ordered refuse without CONFIRM (400) and work with it.
7. **Mark ordered:** one card with 3 lines gives exactly one PO; the PDF is made or deferred.
8. **Stale:** the line is changed through the normal PATCH after the card was made, then confirm gives 409 and status `stale`.
9. **Preconditions:** proposing to remove an ordered line is refused at propose time; confirming a cancel on a line with a live reservation fails with the `lib/` message.
10. **Suggestions:**
    - a design_pm proposes `add_stock_item`, which becomes a suggestion and bells the owner;
    - the owner approves with the right fields, the item exists, the audit says "via Ordering helper, suggested by …" and the asker is belled;
    - decline bells the asker;
    - a non-owner calling approve gets 403.
11. **Confirm by someone else:** another user confirming someone's card gets 404.
12. **Cap:** seeded `agent_usage` at the cap means `ask` gives the paused message, and the fake gets no request.
13. **Errors:** a scripted 500 and connection drop give the plain message and no half-stored turn. A scripted `refusal` gives the refusal line.
14. **Handbook:** design_pm can read it; PUT is 403 except for the owner; a save makes a version; restore works.
15. **Sweep:** a conversation backdated 91 days is deleted, and its actions remain with a null `conversation_id`.
16. **Route guard:** every new route is listed with its access value (the existing boot check).

It also runs in `.github/workflows/publish.yml` beside the other smokes, and in the local full-run harness (one run at a time).

## 11. Rehearsal (before pushing)

- `tools/agents-rehearsal.js` (outside the Docker context) runs about 60 Ordering questions against `.dev/agents-demo` (seeded jobs, lines, stock and POs) with the real API.
- Todd sets `ANTHROPIC_API_KEY` in his own terminal; I never see it.
- It stops at US$15 by the meter. Actions are proposed only, never confirmed.
- It writes `review/agents-rehearsal/index.html`: each question, the answer, the cards proposed, my score (right, partly right, wrong) and the spend. I open it in Chrome for Todd.
- **I ask Todd before running it.**

## 12. Release steps (as CLAUDE.md "Release flow")

1. Build locally, then run the full smoke harness and `smoke-agents.sh`.
2. Rehearsal (section 11).
3. Todd reviews.
4. Version bump to 0.2.38 (and `package-lock.json`).
5. Commit. Push **only when Todd says**.
6. CI green, then the store `image:` line and `version:`/`releaseNotes:`, pushed when Todd says, then Todd clicks Update.
7. After the update, Todd pastes the API key into Admin settings, sets the cap, turns helpers on, and tries a few questions and one action.
8. STATUS, history and the Drive status doc are updated after each push.

## 13. Release 1.1: Projects (Todd, 2026-12-07)

Todd's decision: **one helper, widened**. The Ordering helper also covers Projects work (jobs from Won through Projects and Ordering, their project pages, and looking up past jobs). The dept id stays `ordering`, the key `agent.ordering`, the routes and the panel as they are. Built locally, not pushed; the version is set at release.

- **On topic:** Ordering and Projects work; anything else gets the one-sentence decline (`prompt.js`).
- **Prompt:** `system` = the fixed instructions, then the Ordering handbook, then the Projects handbook, with `cache_control` on the last block (`prompt.handbooksFor`, `loop.systemFor`).
- **Handbook:** a second `agent_handbooks` row, `dept = 'projects'`, drafted by Claude (`docs/agents/projects-handbook.md`) for Todd to correct. Read with `agent.ordering`; edit, versions and restore owner-only, as for Ordering. `handbook.html?dept=projects`; each handbook page links to the other. The handbook routes accept `ordering` and `projects` (`handbooks.DEPTS`); the Ordering text is untouched.
- **Migration 077** (`077_agent_projects.sql`): `INSERT OR IGNORE` of the Projects handbook row. Nothing else.

### 13.1 Read tools (`lib/agents/tools-projects.js`)

Offered by key, beside the Ordering tools; results through the same `strip()` fence, with **jobs.value** as the money key (job values only for those who see them on the job page).

| Tool | Input | Calls | Key |
|---|---|---|---|
| `active_jobs` | `stage?`, `ownerId?`, `noOwner?`, `mine?`, `includeQuoted?` | live jobs, `projectsteps.tileFacts` / `orderingOf`, `handoffs.boardOrdering`, `jobprogress.forRows`, `completion.awaitingConfirm` | jobs.view |
| `project_status` | `jobId` | `projectjobs.summary`, `projectsteps.marksOf` / `waitingOn`, `jobnotes.list` (latest 15) | jobs.view |
| `project_lines` | `jobId` | `projectjobs.summary` (materials, hardware, left out, missing supplier or quantity) | jobs.view |
| `past_jobs` | `q?`, `from?`, `to?`, `stage?` | finished jobs (Complete, Invoiced, Archived, Lost), `jobsearch` word matching | jobs.view |
| `jobs_without_owner` | none | the job list's `unassigned` rule (Won onwards) | jobs.view |
| `check_measures` | `status?`, `from?`, `to?` | `check_measures` across jobs | jobs.view |
| `my_projects` | `all?` | `projectsteps.myProjects` | design.view |
| `project_owners` | none | `projectjobs.owners` | jobs.view |

### 13.2 Action kinds (`lib/agents/actions-projects.js`, merged into `actions.KINDS`)

Every kind is offered only with jobs.view (`view`). A kind may name its own rights check (`allowed(req)`) where the page checks a pair of keys. One card per change; suggestions to Todd without the rights (6.4).

| Kind | Input | Confirm calls | Rights (as the page) | Fingerprint | Typed CONFIRM |
|---|---|---|---|---|---|
| `set_project_step` | jobId, step (drawn, check_measured, nested), done | `projectsteps.setStep` | users.admin, or jobs.edit + design.view | the step row | no |
| `book_check_measure` | jobId, date, time?, host?, notes? | `projectsteps.bookCheckMeasure` | users.admin, or jobs.edit + design.view | none (an add) | no |
| `update_check_measure` | checkMeasureId, status? (done, cancelled), date?, time?, notes? | `projectsteps.updateCheckMeasure` (done ticks Check measured) | users.admin, or jobs.edit + design.view | the booking | no |
| `add_material_line` | jobId, section, name, qty?, unit?, notes?, colour?, finish?, brand?, code?, supplier? | `materials.create` | jobs.edit | none (an add) | no |
| `set_line_details` | lineId, colour?, finish?, supplier?, brand?, code? | `materials.update` | jobs.edit | the line's details, name, qty, removed, left out | no |
| `set_project_owner` | jobId, ownerId (or null) | `projectjobs.setOwner` (a Won job moves to Projects) | users.admin, or jobs.edit + design.view | owner, stage, sent | no |
| `move_job_stage` | jobId, to (quoted, won, projects, ordering, ready_to_cut, lost, archived) | `jobstage.moveStage` with `from` (the Pipeline's rules, no admin override) | jobs.edit | stage, sent, archived, the job's invoices | **yes** |

The stage move card shows from and to and what the move sets off (stage date, To start list, archive, owner alert, sent-to-Ordering by hand with no order lines). Invoice parts that would fall due (0.2.37 ready stages, mirroring `invoices.syncReady`) and an unsent part the move would pass (`invoices.heldFor`) are in the card's orange warning. A preview may carry its own `warning`; `present()` shows it.

### 13.3 Tests (`ci/smoke-agents.sh`, check 17)

Both handbooks in `system` with the cache on the last; Projects tools only with jobs.view (the Workshop Manager gets none) and job values only with jobs.value; each Projects kind confirms through the normal code with "(via Ordering helper)" in the audit; the stage move refuses without CONFIRM and its card names the invoice falling due; a move to the current stage is refused at propose time; a stale materials line gives 409; an owner change from Ordering (no jobs.edit) is a suggestion that bells the owner; the Projects handbook reads, edits owner-only and restores; the keep-out marker reaches the stand-in through no Projects tool.

## 14. Release 1.2: Planner (Todd, 2026-12-08)

Todd's decision: the **same helper** (`agent.ordering`, no new key, no migration) also looks after the person's **own Planner**: what is on it, and booking, changing and cancelling their own events and reminders. The reasoning is in `agents-planner-plan.md`. Built locally as **0.2.40**, not pushed.

- **On topic:** the person's own Planner bookings and reminders (`prompt.js`). A booking goes on the **Personal** layer unless the person names a layer; only layers they can post to (`layers.postableLayers`). Never book, change or cancel for someone else. The date and the person's name stay in the newest user turn, so the cache holds. The turn's key list now also names the person's `planner.*` keys.
- **Same code as the page:** every kind runs `lib/planner/events.js` (`create`, `update`, `remove`) as the person with `req.ccVia = "Ordering helper"`, so the audit label ends `(via Ordering helper)` and a Personal event's audit entry stays redacted (`events.logEvent` does that; nothing here logs a title).
- **No suggestions:** planner kinds have `suggest: false` and are offered only to people holding `planner.edit` (and `planner.view` or `planner.edit`). A login without `planner.edit` gets `my_planner` (with `planner.view`) and no Planner cards.
- **A doomed card is never shown:** `prepare()` runs the real `events` function inside a transaction that is always rolled back (`dryRun`), so the planner's own 400s, 403s, occurrence check and 409 are what refuse. Nothing is kept, not the row and not the audit entry.

### 14.1 Read tool (`lib/agents/tools-planner.js`, added to `TOOL_SETS` in `loop.js`)

Through the same `strip()` fence as every tool (200-row cap per list, no keep-out fields, no prices).

| Tool | Input | Calls | Key |
|---|---|---|---|
| `my_planner` | `from?`, `to?` (YYYY-MM-DD; default today to today + 14, Sydney; at most 62 days, longer is refused) | `events.listOccurrences` and `auto.listAuto`, exactly as `GET /api/planner/events`, on `layers.visibleLayers(user)` | planner.view |

Result `{from, to, today, events, automatic}`. `events` are the hand-made occurrences: `eventId` (the series id), `occurrence` (its date), `layer`, `layerName`, `title`, `notes`, `allDay`, `start`, `end`, `startTime`, `endTime`, `repeat`, `repeatEvery`, `repeatUnit`, `repeatUntil`, `changedForThisDate`, `reminder`, `reminderLabel`, `remindsLayer`, `job {id, name}`, `createdBy`, `updatedAt`, `canChange`. `automatic` are installs, check measures, leave, tasks due and the rest, as information only (`source`, `layer`, `title`, dates, `startTime`, `overdue`): they cannot be changed here. Someone else's Personal events are never in the result: `listOccurrences` filters them in SQL and nothing widens that.

### 14.2 Action kinds (`lib/agents/actions-planner.js`, merged into `actions.KINDS`)

All: key `planner.edit`, `view` `planner.view` or `planner.edit`, `suggest: false`. One card per change.

| Kind | Input | Confirm calls | Fingerprint | Typed CONFIRM |
|---|---|---|---|---|
| `book_planner_event` | `title`, `startDate`, `endDate?` (all-day), `allDay?` or `startTime` + `endTime?` (HH:MM, default one hour), `notes?`, `jobId?`, `reminder?`, `remindLayer?`, `layer?` (default `personal`; only `postableLayers`), `repeat?` (none, weekly, fortnightly, monthly, annually, custom), `repeatEvery?`, `repeatUnit?`, `repeatUntil?` | `events.create` | none (an add) | no |
| `cancel_planner_event` | `eventId`, `scope?` (`one`, `later`, `all`; required for a repeating event), `occurrence?` (date, for `one` and `later`) | `events.remove` | the series' `updated_at`, with the occurrence and its exception row | **only a whole repeating series** (see below) |
| `change_planner_event` | `eventId`, `scope?`, `occurrence?`, and any of `title`, `startDate`, `endDate`, `startTime`, `endTime`, `notes`, `reminder` (`""` clears it), `remindLayer` | `events.update` with `updatedAt` from the payload | the same | no |

- **Reminders** are the planner's own: timed `start`, `min15`, `hour1`, `day1`; all-day `morning` (7:00), `day_before`. They ring the person's own bell through the existing sweep. `remindLayer` reaches a shared layer's audience only, as on the page.
- **"Remind me at X to do Y"** with no event is a short Personal timed event at X (15 minutes) titled Y with reminder `start`. The tool description and the prompt say so; no new reminder type exists.
- **Preconditions at propose time (cancel and change):** the event exists, the person can see and change it (`layers.canSee` and `canEdit`, through `events.getSeries`), and for `one` or `later` the date is a real occurrence (not cancelled): all by the dry run. A reminder change on a single occurrence (`scope: one`), a reminder that doesn't fit the event (an all-day one on a timed event), and a change that changes nothing are refused. A booking on a layer the person can't post to is refused with the layers they can.
- **Typed CONFIRM** only when cancelling a whole repeating series: `scope: all` on a repeating event, or `later` from its first occurrence (as `events.guard` treats it). A single event, one occurrence, and `later` from a later date need none. `actions.propose()` stores `needs_typed` from `prepared.typed` when `prepare()` gives one, else from the kind's own `typed`; every other kind is unchanged. The card carries an orange warning (`preview.warning`), no red.
- **Stale:** the fingerprint is recomputed by SQL at confirm (no request needed). A changed event gives the existing 409 and the card becomes `stale`; the planner's own `updatedAt` check also guards the write (its 409 marks the card `failed`, as for other kinds).
- **Card preview:** the title and when (weekday, date, times or "all day"), then lines naming the layer in words ("On the Personal layer (only you can see it)"), the reminder in words (`REMINDER_LABELS`, "Reminder: 1 hour before"), the repeat, the scope for a repeating event ("Only the Wed 2026-12-16 occurrence"), and for a change each field as `old -> new`. A booking linked to a job shows the job. The panel's generic preview path renders all of it; the result keeps `plannerEventId`. The only panel change is one line in the welcome text.

### 14.3 Tests (`ci/smoke-agents.sh`, check 18)

- Book, as an Ordering login: a Personal timed event with reminder `hour1`, a Company-wide all-day event, a short reminder event, and three weekly series; the cards name the layer and reminder in words; a booking on the Accounts layer is refused at propose time; nothing is booked before Confirm.
- `POST /api/planner/reminders/run` with an `at` past the fire time rings the owner's bell only (1 hour before, at start and 7:00 on the day), and no other login's bell carries it.
- Cancel one occurrence of a weekly series (no CONFIRM; a date that isn't an occurrence, or no date, is refused); cancel this and later; cancel-all and later-from-the-first-date both need CONFIRM (400 without it, 400 for lower case, 200 with it); a single event needs none.
- Change a reminder (card shows "1 hour before -> 15 minutes before"), clear one, and refuse an all-day reminder on a timed event, an unchanged value, an empty change, and a reminder on one occurrence.
- Stale: the event is edited on the Planner page after the card was made, so Confirm gives 409 and the card is `stale` (a change card and a cancel card); the page's version stands.
- `my_planner` carries the person's events with `canChange`, shows an admin's Company event as not changeable (a change or cancel of it makes no card), refuses a 71-day range, and another login's Personal event never appears in any request sent to the stand-in.
- A login with `planner.edit` revoked gets `my_planner` and no Planner cards; the Ordering login gets all four tools; the fixed instructions cover the Planner; the date is in the newest turn.
- Audit: the actor label ends `agord… (via Ordering helper)` on create, occurrence delete, delete and update, and a Personal event's title is in none of the audit rows.
