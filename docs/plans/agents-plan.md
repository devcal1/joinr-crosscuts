# Department helpers (Claude agents): plan

Status: **plan agreed with Todd, 2026-12-07; nothing built.** The direction and the section 10 answers are Todd's decisions of 2026-12-07 (`decisions.md`). Next: Todd corrects the handbook draft. The Ordering handbook draft is `docs/agents/ordering-handbook.md`.

## 1. What we're building

Each department gets a **helper**: a chat panel inside Crosscuts that answers questions about the department's work and live data, and can prepare drafts for a person to confirm. There's also a **weekly digest** in the bell. Ordering goes first; the other departments reuse the same machinery later with their own handbook and tool list.

The helper runs on **Claude Sonnet 5.5** (`claude-sonnet-5-5`), called from the Crosscuts server with Anthropic's Node SDK (`@anthropic-ai/sdk`). This is approach A plus D from the 2026-12-07 discussion: no Managed Agents and no extra container.

Examples of what it should handle:

- "What's still to order for the Nguyen kitchen?"
- "Which Polytec lines are waiting to go on a supplier order?"
- "What's overdue for delivery this week?"
- "Has the fortnightly count been done?"
- "How do we order stock edge tape again?"
- "Add 2 more soft-close hinges to job 1042's order." The helper prepares a draft order line, and the person clicks Confirm.

## 2. Settled (Todd, 2026-12-07)

- A (built in) plus D (digests). Ordering first.
- First release: **read, plus confirm-to-save drafts.** Nothing saves without the person's click.
- **Never sent to Anthropic:** payroll, pay runs, bonuses, employees, alarm codes, loans.
- Handbook: Claude drafts it, Todd corrects it, then it lives as an editable page in Crosscuts.
- Spend cap **US$50 a month.**

## 3. How it works

1. The person types a question in the panel.
2. The server sends Claude the department handbook, the tool list, the conversation so far and the question.
3. Claude replies, or asks to use a tool (for example "list open order lines for supplier Polytec").
4. The server runs that tool **as the person asking**: the same `lib/` function the page uses, filtered by that person's feature keys. It sends back the result, and the loop continues until Claude answers. The SDK's tool runner handles the loop.
5. The answer streams into the panel. Jobs, orders and POs it mentions are links to the real pages.

**Rules the server enforces, not the model:**

- **Tools per person.** The tool list is built per request from the person's keys. Someone without `orders.receive` gets no deliveries tool. Someone without `stock.order` never sees stock prices.
- **Keep-out list.** No tool reads payroll, pay runs, bonuses, employees, alarms, loans or AMEX. Supplier accounts (statements) are Accounts data and stay out of the Ordering helper.
- **Numbers come from tools.** The system prompt says to answer from tool results, link the record, and say "I don't know" instead of guessing.
- **People's text is data.** Notes, delivery notes, job notes and Joinr text reach the model marked as quoted data. That's why every change needs a human click.
- **No direct database access.** Tools call existing `lib/` functions only. The helper never writes SQL and never touches the board or `photos.db` tables by any other route.
- **Fail quietly.** With no key set, the internet down, the cap reached or an API error, the panel shows one plain line ("The Ordering helper isn't available right now"). Every other page carries on, and a fault in the helper can never stop the server or the board, the same wrapping as the backup and planner timers.

## 4. Ordering tools (first release)

### Read tools

Each one wraps an existing function, and the access in brackets is checked per person:

| Tool | Wraps | Access |
|---|---|---|
| Jobs at Ordering | `GET /api/job-records?stage=ordering` logic | jobs.view |
| A job's order lines | `orders.listForJob` | orders.view |
| A job's materials list and send preview | `materials.list`, `projectjobs.sendPreview` | jobs.view |
| Search order lines (status, supplier, job) | `orders.list` | orders.view |
| Job cards summary | `orders.cards` | orders.view |
| Supplier names | `orders.suppliers` | orders.view |
| Supplier orders (POs) list and detail | `purchaseorders.list` / `detail` | orders.view |
| Deliveries (overdue, today, next 7 days, recent) | `orders.deliveries` | orders.receive |
| Monthly stock order lines | `stocklines.months` / `list` | orders.view |
| Stock count state (due, counted, sent) | `stock.stockCountDue`, `stock.months`, `stock.summary` | stock.count or stock.order |
| Board and edge stock on hand, reserved, free | `boards.list`, `edges.list` (prices only with stock.order) | stock.count or stock.order |
| Reservations | `reservations.forJob` / `page` | as the existing routes |
| All ordered, no install date | `handoffs.needsInstall` | orders.view |
| Ordering notes, five weeks | `notes.list(…, "ordering")` | notes.ordering |
| My tasks | `tasks.list` | tasks.use |
| Default supplier per section | `materials.listSectionSuppliers` | jobs.view |

### Drafts

Claude calls a **propose** tool. The server checks the fields and stores the draft, and the panel shows it as a card with Confirm and Discard. **Confirm** runs the same code as the normal page, as the person, re-checking their keys at that moment. The normal audit entry is written, with "via Ordering helper" added.

| Draft | Saves through | Access at confirm |
|---|---|---|
| Order line(s) on a job | `orders.createLines` (the hardware batch path) | orders.edit |
| Monthly stock line | `stocklines` create | orders.view |
| Ordering note | `notes` create, dept ordering | notes.ordering |
| Job note | `jobnotes.add` | jobs.view |
| Personal task | `tasks.create` | tasks.use |

### Not in the first release (on purpose)

The helper can't do any of these: mark ordered, make supplier orders, receive, cancel, delete, reserve stock, move a job's stage, or change settings. Those stay as clicks on the real pages. It also can't email anything; POs have no email path anyway.

## 5. Handbook page

- A new page, **Ordering > Helper handbook**, holds the department's reference text: plain text with headings, up to about 30 KB. It's seeded from `docs/agents/ordering-handbook.md` once Todd has corrected it.
- **Who can edit: the owner only** (Todd, 2026-12-07). The team suggests changes to Todd. Every save is audited, and the previous versions are kept so one can be restored.
- The handbook goes first in every request and is cached by the API (prompt caching), so a long handbook costs little per question.

## 6. Weekly digest (second release)

- **When:** Monday 07:00 Sydney, the same once-a-run timer pattern as the 07:00 task reminder (`tasks.reminder_last_run`), with `AGENT_DIGEST_DISABLED=1` to turn it off.
- **Who and where** (Todd, 2026-12-07): a bell to `orders.mark_ordered` holders, linking to a digest page showing the text and the figures behind it, **plus a copy posted in the Ordering message channel** (seen by `notes.ordering` holders; it's posted as "Ordering helper").
- **How:** **the code works out the figures** (to order by supplier, overdue deliveries, ordered with no expected date, count due or not sent, all ordered with no install date). Claude then writes a short plain-English summary over those figures, so it can't invent a number. If Claude isn't reachable, the digest goes out with the figures alone. It's skipped when every count is zero, like the Friday round-up.

## 7. Data, storage and spend

- **Migration 076 (additive):** `agent_handbooks` and `agent_handbook_versions`, `agent_conversations` and `agent_messages` (the question, the answer, the tool names called; kept 90 days, then deleted by the nightly sweep), `agent_drafts` (pending, confirmed or discarded), and `agent_usage` (tokens per request, per day).
- **Key:** Admin > Settings gets a write-only "Claude API key" box. It's stored in `/data/config/anthropic-api-key` with file mode 0600, the same pattern as the Resend key. `ANTHROPIC_API_KEY` in the environment wins (tests), and `ANTHROPIC_BASE_URL` points tests at the fake. Todd types the key himself.
- **Spend cap, two layers:**
  1. Todd sets the US$50 monthly limit in the Claude Console. That's the hard stop.
  2. Crosscuts keeps its own month-to-date meter from each response's token counts and pauses the helpers at US$50 (the setting `agents.monthly_cap_usd`). It shows the month to date on the settings page and warns at 80%.
- **Model settings:**
  - `claude-sonnet-5-5`, effort `medium` (to be tuned on real questions).
  - Answers stream into the panel.
  - The handbook and tools sit in the cached prefix.
  - Server-side refusal fallback is on (`fallbacks: "default"`).
  - A per-question cap of 10 tool calls; past that it answers with what it has.
- **Rough cost** (an estimate, to check against the meter): a question that reads a few lists is about 15–30K input tokens, mostly cached after the first, and 1K output, so about 2–6 US cents. 20 questions a day plus the digest comes to roughly US$10–25 a month.
- **Keep-out check in CI:** the smoke test asserts that no tool's output contains fields from the keep-out tables.

## 8. Access and look

- **New feature keys:** `agent.ordering` to use the helper, plus `agent.manage` for the key, the cap and the on/off switch (owner and admin). Every new route is declared with `defineRoutes` and an access value.
- **Presets** (Todd, 2026-12-07): `agent.ordering` in the ordering, workshop_manager and design_pm presets, plus admin and the owner. Tools still follow each person's own keys: for example, a workshop manager without `jobs.view` gets no job-page tools.
- **Panel** (Todd, 2026-12-07): the trigger is a text button, "ASK ORDERING", in the Orders, Deliveries and Stock order page headers. It opens a right-hand panel on that page; the pages themselves don't change. It follows the house style: ink ground, teal accent, outlined uppercase text buttons, no icons. Draft cards use an orange left edge ("attend to this") until confirmed. Shell classes are `cc-` prefixed. The loading cursor rule already covers waiting answers.
- **Phone:** the panel goes full screen under 768 px.

## 9. Build, test and release

- **Code:**
  - `lib/agents/` holds the loop, the tools, drafts, the meter and the digest.
  - `routes/agents.js` holds the routes.
  - `public/shell/agent-panel.js` and `.css` hold the panel.
  - `public/handbook.html` is the handbook page.
  - The dependency added is `@anthropic-ai/sdk`.
- **CI:**
  - `ci/fake-anthropic.js` is a scripted stand-in for the Messages API, like `fake-resend.js`. It returns set tool calls and answers and never reaches the internet.
  - `ci/smoke-agents.sh` covers:
    1. no key gives the plain message;
    2. tools are filtered by keys;
    3. the keep-out check;
    4. a draft is confirmed through the normal route with its audit entry;
    5. a draft can't be confirmed without the key;
    6. the cap pause;
    7. the digest figures and its skip-when-zero;
    8. the route guard.
- **Releases** (version numbers set at build time):
  1. **Release 1:** key, cap, handbook page, Ordering chat with read tools and drafts.
  2. **Release 2:** Monday digest.
- **Rehearsal before Release 1 ships:** I run about 60 real Ordering questions against a demo database (`.dev/agents-demo`) with the real API. I score the answers and show them to Todd, and tune the handbook and effort from that. Todd approved up to **US$15** for this (2026-12-07); I ask again right before running it.

## 10. Answers (Todd, 2026-12-07)

1. **Panel:** an "ASK ORDERING" button in the Orders, Deliveries and Stock order headers.
2. **Who:** the ordering, workshop_manager and design_pm presets, plus admin and the owner.
3. **Conversations:** kept 90 days.
4. **Handbook editors:** the owner only.
5. **Digest:** Monday 07:00, a bell to order managers plus a post in the Ordering channel.
6. **Rehearsal:** up to US$15 (about 60 questions), asked again before running.
