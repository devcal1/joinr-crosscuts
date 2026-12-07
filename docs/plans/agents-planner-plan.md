# Helper: planner bookings and reminders (plan, for Todd's approval)

Status: **approved by Todd 2026-12-08; built locally as 0.2.40 (`6b9d37b`, not pushed). Binding detail: `agents-contracts.md` section 14.** Todd asked: "Include functionality for the helper agent to book/cancel events in the planner, along with reminders, specific for that user."

## What it does

From the HELPER tab, a person can say things like:

- "Book me a site visit at Smith's on Thursday 10 to 11, remind me an hour before."
- "Remind me Friday at 2 to ring the stone supplier."
- "What's on my planner next week?"
- "Cancel my dentist on the 15th." / "Cancel the Monday catch-up from now on."
- "Change the reminder on Thursday's visit to 15 minutes before."

As now, the helper only **proposes**: a card appears, the person presses Confirm, and the change goes through the same planner code the Planner page uses, audited "via Ordering helper".

## "Specific for that user"

- **Personal layer by default.** New bookings go on the person's own Personal layer, which only they can see (Todd included, as today). Their reminder rings only their bell.
- **Another layer only when asked,** and only one they can already post to (e.g. "put it on Company-wide"). The card names the layer in words.
- **Cancel and change only what they could on the Planner page:** their own events, and shared-layer events their role may edit. The helper never sees anyone else's Personal events.
- **No suggestions to Todd** for planner cards: without planner rights the helper just says it can't (like adding a task today).
- **"Remind me…" with no event** becomes a short Personal event at that time with the reminder "at start", so it shows on the Planner and rings the bell. No new kind of reminder is invented.

## Reminders

The planner's existing choices, nothing new: timed events at start, 15 minutes before, 1 hour before or 1 day before; all-day events on the morning (7:00) or the day before. They arrive as the existing bell. "Remind my team too" (the layer reminder) works only on a shared layer, as on the page.

## The pieces (build detail goes in `agents-contracts.md` section 14 once approved)

| Piece | What |
|---|---|
| Read tool `my_planner` | The person's visible events for a range (default today to 14 days on, at most 62 days), hand-made ones with id, layer, time, reminder, repeat and whether they can change it; automatic items (installs, leave) listed as information only. Key: planner.view |
| Card `book_planner_event` | title, date, start/end time or all day (multi-day allowed), notes, job, reminder, layer (default Personal), repeat (weekly, fortnightly, monthly, until). Calls `planner/events.create`. Key: planner.edit |
| Card `cancel_planner_event` | event and, for a repeating one, "just this one", "this and later" or "all". Calls `planner/events.remove`. Key: planner.edit. Cancelling a whole repeating series asks for typed CONFIRM |
| Card `change_planner_event` | move date/time, rename, change or clear the reminder (this one or the series). Calls `planner/events.update`. Key: planner.edit |
| Stale check | Each card holds the event's last-changed stamp; if the event changed since, Confirm says so and nothing happens (the planner's own check does this) |
| Prompt | Today's date and the person's own name already go in each question; the fixed instructions add: planner bookings are Personal unless the person names a layer |
| Tests | `ci/smoke-agents.sh` check 18: book with a reminder (the bell fires through the reminder run), cancel one of a series, cancel all needs CONFIRM, change a reminder, stale card gives 409, another user's Personal event never reaches the stand-in, a login without planner.edit gets no planner cards, audit says "via Ordering helper" and Personal stays redacted |

No migration (the planner tables already hold everything). No board files touched. Version 0.2.40 at release.

## Who gets it (Todd, 2026-12-08)

Helper users only: the planner cards are added to the existing helper (`agent.ordering`), no new key. Opening a planner-only helper to Accounts and Scheduling can come later.
