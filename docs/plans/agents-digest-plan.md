# Monday Ordering digest (helper Release 2): plan

Status: **approved by Todd, 2026-12-08 (answers in section 8); built locally as 0.2.41 (not pushed).** Built as planned, plus: `messages.link`; the summary's dates are checked as dates (so a wrong count can't pass by matching a day of the month); the CI container runs with `AGENT_DIGEST_DISABLED=1` and the suite runs the timer's own function itself. Builds as **0.2.41** with migration **078**. The direction was settled on 2026-12-07 (`agents-plan.md` sections 6 and 10, `decisions.md`). This plan adds the build detail and the few points still open, which are at the end.

## 1. What it does

Every Monday at 07:00 Sydney, Crosscuts works out where Ordering stands, Claude writes a short plain-English summary over those figures, and the result goes out as:

- **a bell** to everyone holding `orders.mark_ordered` (the order managers), linking to the digest page;
- **a post in the Ordering message channel**, seen by `notes.ordering` holders and shown as from "Ordering helper";
- **a digest page** with the summary and the figures behind it. Every line links to the real job, order or page.

If every figure is zero, nothing is sent, the same as the Friday round-up. **If the helpers are switched off in settings (`agents.enabled` or `agents.ordering_enabled`), no digest is sent at all** (Todd, 2026-12-08); the Monday is still marked as done.

## 2. The figures (the code works them out; Claude only words them)

All of them come from existing `lib/` functions, so they match what the pages show:

| # | Figure | From |
|---|---|---|
| 1 | Job lines still **to order**, grouped by supplier (lines and jobs per supplier; "no supplier yet" as its own group) | `orders.list({status: 'to_order'})` |
| 2 | Monthly **stock lines to order** | `stocklines.toOrderMonths` |
| 3 | **Overdue deliveries** (job and stock lines past their expected date, not received) | `orders.deliveries` overdue counts and lines |
| 4 | **Deliveries due this week** (Monday to Sunday) | `orders.deliveries` today and next 7 days |
| 5 | Ordered lines with **no expected date** | `orders.deliveries` "No date yet" (the same rule as the daily ETA nudge) |
| 6 | **Stock count** due or overdue | `stock.stockCountDue` |
| 7 | Counts **counted but not sent** to the monthly order | the dashboard's `stockToSend` query, moved into a shared function |
| 8 | Jobs **all ordered with no install date** | `handoffs.needsInstall` |

For figures 1, 3, 5 and 8, the page lists the oldest five items by name. The bell and the channel post carry the totals only.

## 3. Claude's part

- One call to `claude-sonnet-5-5`: no tools, effort `low`, at most 1,500 output tokens, a 60-second timeout. The prompt is the figures as JSON plus a short instruction: write 3 to 6 plain sentences for the order managers, say what most needs doing this week first, use only the numbers given, and invent nothing.
- **What goes to Anthropic:** the counts, job names and numbers, and supplier names. No prices, no notes text, no people's names, and nothing on the keep-out list. Because no typed text is sent, nobody can steer the summary by writing in a note.
- The cost goes into the meter with purpose `digest` (already allowed by migration 076). Roughly 2K tokens in and 300 out, so well under one US cent a week.
- **Falls back to the figures alone** if there's no key, the cap is reached, or the call fails or times out. The page then says "Summary not available this week; figures below." The digest still goes out.
- A check stops a summary from going out with a number that isn't in the figures. Every number Claude writes must appear in the figures; if one doesn't, the figures-only text is used instead.

## 4. Timing and safety

- A new module, `lib/agents/digest.js`, follows the round-up pattern: a one-minute check, the setting `agents.digest_last_run` holding the Monday it last ran, seeded on first start so an upgrade never sends a stale digest, and `AGENT_DIGEST_DISABLED=1` to turn it off.
- It runs for a Monday once the time is 07:00 or later that Monday (and up to the next Monday if the server was off at 07:00).
- **No double send:** the run claims the Monday (writes `digest_last_run`) before the Claude call. The bell, the channel post and the stored digest are then written in one transaction. If the server restarts mid-run, that week is skipped rather than sent twice.
- A fault can never stop the server or the board: everything is wrapped and logged like the backup and planner timers.
- **Send now** on the Helpers settings card (`agent.manage`) builds and sends a digest straight away for testing. It doesn't move the Monday marker. A **Preview** button builds one without sending.

## 5. Storage (migration 078, additive)

- `agent_digests`: id, dept (`ordering`), week (the Monday's date), figures as JSON, summary text, source (`claude` or `figures`), sent bell count, channel message id, created_at, and forced (whether it came from Send now).
- `messages.via TEXT` and `messages.link TEXT` (both nullable; `link` is the digest page, shown as an **Open digest** button, as the Messages page only links full web addresses). When it is `ordering-helper`, the Messages page shows the author as **Ordering helper** instead of the stored author. The message is stored under the owner's user id, because `author_id` can't be empty and changing that would rebuild the table, which isn't additive.

## 6. Page and access

- `/digest.html?id=N`, plus a list of the last 12 weeks (`/digest.html`). Access: `orders.view`.
- House style: summary text first, then each figure as a heading with its count and the linked oldest items. Text only, no icons. Under 768 px it's one column with no sideways scroll. Prints black on white.
- The bell links to the digest's page. The channel post ends with "Figures: /digest.html?id=N".
- New routes go through `defineRoutes`: `GET /api/agents/digests` (orders.view), `GET /api/agents/digests/:id` (orders.view), `POST /api/agents/digests/preview` and `/send-now` (agent.manage). No new feature key.

## 7. Tests and docs

- `ci/smoke-agents-digest.sh` with the existing `ci/fake-anthropic.js`. It covers:
  - the figures against seeded data;
  - skip when all figures are zero;
  - the bell goes to `orders.mark_ordered` holders only;
  - the channel post shows "Ordering helper";
  - the figures-only fallback (no key, cap reached, fake returns an error, fake invents a number);
  - no double send across two timer ticks;
  - Send now leaves the marker alone;
  - nothing from the keep-out list in the request body;
  - the route guard.
- `ci/smoke.sh` key count unchanged. `docs/how-to-ordering-helper.md` gains a Digest section. CLAUDE.md doesn't change.
- Full local smoke run (one at a time), screenshots of the digest page and the channel post in `review/agents-digest/` on made-up data, then Todd's look before any push.

## 8. Answers (Todd, 2026-12-08, one question at a time)

1. **Channel post:** shown as "Ordering helper" through the new `messages.via` column (migration 078).
2. **Helpers switched off:** no digest at all. (No key, the cap reached or a failed call still send the figures alone.)
3. **Digest page:** anyone with `orders.view`.
