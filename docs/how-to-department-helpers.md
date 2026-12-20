# How to use the department helpers (Ordering)

For Todd first, then everyone with ordering access. The Ordering helper is a Claude assistant built into Crosscuts. It answers questions about orders, deliveries and stock, and it can prepare changes for you to confirm. It never saves anything on its own (decisions 2026-12-07, `docs/plans/agents-plan.md`).

## 1. Turn it on (Todd, once)

1. In the Claude Console (console.anthropic.com), the **crosscuts** workspace has a monthly spend limit of **US$50** (set 2026-12-07). The API key must be made in that workspace so the limit applies. This is the hard stop; Crosscuts' own cap is a second one.
2. In Crosscuts open **Admin > Settings** (as an administrator or the owner), then **Connections**, and find **Department helpers**.
3. Paste the API key into **Claude API key** and press **Save**. The hint under the box then shows only that a key is set. The key is stored in `data/config/anthropic-api-key` on the Umbrel, never in the database, and is never shown again. **Remove key** deletes it.
4. Check **Monthly cap (US$)** says 50. **This month so far** shows what Crosscuts has used since the 1st (Sydney time).
5. Tick **Helpers on** and **Ordering helper on**, and press **Save**.

At 80% of the cap, everyone who can manage helpers gets a bell. At 100% the helper stops for the rest of the month and says so; raise the cap here if you need more.

## 2. Who can use it

People with the `agent.ordering` key: the Ordering, Workshop manager and Projects presets, plus admins and the owner. Change it per person in Users like any other key.

Owner-only areas (payroll, pay runs, bonuses, employees, alarm codes, loans) are never sent to Claude, whoever asks.

## 3. Asking a question

1. On **Orders**, **Deliveries** or **Stock**, press **ASK ORDERING** in the page header. The button only shows once the helper is set up (step 1: key saved, both ticks on, Save) and while the month is under the cap; reload the page after setting it up.
2. Type a question, for example "What's still to order for the Nguyen kitchen?" or "Which Polytec orders are late?".
3. The answer appears as it is written. The helper looks things up in Crosscuts as it goes; it only sees what you yourself could see (prices only if you can see prices).
4. **Past chats** lists your earlier conversations. They are kept for 90 days, then deleted.

## 4. Changes: the cards

When you ask for a change ("add 4 more hinges to 1042", "mark the Smoke Hardware lines ordered"), the helper puts a card under its answer. Nothing has changed yet.

- Read the card. **Confirm** saves it; **Discard** throws it away.
- One card per line. Marking ordered is one card per supplier order.
- **Remove**, **cancel** and **mark ordered** are hard to undo, so the card has an orange edge and asks you to type **CONFIRM** first.
- If someone else changed the same line after the card was made, Confirm says the card is out of date. Ask again for a fresh one.
- A saved change shows in the audit log as you, "via Ordering helper".

What it can prepare: add, change, remove and cancel order lines; mark ordered and receive; stock lines; Stock list items; reserving stock; ordering notes, job notes and tasks.

## 4a. Projects work (Release 1.1)

The same helper (still **ASK ORDERING**, still the `agent.ordering` key) also helps with Projects work: jobs from Won through Projects and Ordering, their project pages, and past jobs. Ask "Which jobs have no owner?", "Where is the Nguyen kitchen at?", "What check measures are booked this week?" or "Find the Smith laundry we did last year". It can prepare cards to tick or untick Drawn, Check measured and Nested; book a check measure, mark it done or cancel it; add a materials or hardware line or set its colour, finish, brand, code or supplier; set a job's project owner (a Won job then moves to Projects); and move a job's stage. A stage move needs **CONFIRM** typed, and its card says the stage it moves from and to and what the move sets off, with any invoice that falls due in orange. The rights are the project page's own: ticking, booking and the owner need an admin, or someone who edits jobs and has Projects access; lines and stage moves need job editing. Job values only show to people who see them on the job page. The helper doesn't finalise order lists or send to Ordering; use the project page. It reads a second handbook, the **Projects handbook**, linked from the top of the Ordering handbook page.

## 5. Suggestions to Todd

If you ask for a change you don't have the key for, the card becomes a **suggestion** and Todd gets a bell. Todd opens it from the bell and presses **Approve** (it is saved as Todd, "suggested by" you) or **Decline**. You get a bell either way.

## 6. The handbook

The helper works from the Ordering handbook: how TH Cabinets orders, suppliers, rules of thumb. Open it from **Handbook** in the helper panel or **Ordering handbook** in Settings. Everyone with the key can read it; only the owner can **Edit**. Every save keeps the previous version, and **Versions** can put an old one back. If the helper gets something wrong about how you work, fix the handbook rather than arguing with it.

## 7. If it goes wrong

- "Helpers are off", "no key" or "monthly cap reached": see section 1.
- The helper said something wrong or refused: check the handbook, and tell Todd. Answers can be wrong; the cards are what you check before anything is saved.
- Nothing is sent to Anthropic until a person presses Send in the panel, except the Monday digest's figures (section 8), which carry no prices, notes or people's names.

## 8. The Monday Ordering digest (0.2.41)

Every **Monday at 7:00** (Sydney), Crosscuts works out where Ordering stands and sends a short digest:

- **A bell** to everyone who marks lines ordered (the order managers), linking to the digest page.
- **A post in the Ordering channel** on Messages, shown as **Ordering helper**, with an **Open digest** button.
- **The digest page** (`/digest.html`), open to anyone who can see Orders: Claude's summary first, then the figures behind it, each linked to the job or page: lines to order by supplier, the oldest still to order, overdue deliveries, deliveries due this week, ordered lines with no expected date, jobs with everything ordered and no install date, stock lines to order, and the stock count (due, or counted but not sent). The last 12 digests are listed underneath. **Print** prints it black on white.

How the summary is made: the code counts everything, and Claude only words it. Claude gets the counts, job names and numbers, supplier names and dates, never prices, order line descriptions, notes or people's names. If the summary uses a number that isn't in the figures, or Claude can't be reached, there's no key, or the monthly cap is used up, the digest goes out with the figures in plain sentences instead ("Summary not available this week"). It costs well under a cent a week, counted in the helpers' monthly total.

When nothing goes out:

- Every figure is zero.
- The helpers (or the Ordering helper) are switched off on the Settings page: then there's no digest at all (Todd, 2026-12-08).
- The digest's own switch is Off (**Admin > Settings**, Automatic messages; owner only). A week missed while it is Off is not sent later. **Send digest now** still works.
- If the server was off at 7:00 on Monday, the digest goes when it starts, any time up to the next Monday. It never goes twice for the same week.

**Testing it (owner and admins, Settings > Automatic messages > Monday Ordering digest):** **Preview digest** builds one and shows it without storing or sending it. **Send digest now** sends one straight away (bells, channel post and page); Monday's still goes out as usual. **Past digests** opens the list.

