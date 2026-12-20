# Workshop clock: plan

Todd, 2026-12-21: staff clock in and out on the two Android 15 tablets in the workshop, and the times feed the pay run. Mockups: `review/clock/index.html` (untracked). Todd chose **A, name tiles**.

## Decisions (Todd, 2026-12-21)

1. **Who you are:** tap your name, then your own 4-digit PIN.
2. **Lunch:** chosen at clock-out: None, 30 min, 45 min or 1 hour.
3. **Pay run:** clock times pre-fill Start, Finish and Lunch; Accounts checks, adds leave, On site and Job, and can correct any day.
4. **Rounding:** to the nearest 15 minutes, both ends. The exact press is kept as well (Show punches).
5. **Who shows:** everyone on the pay run (workshop and office).
6. **Forgot to clock out:** the day is flagged for Accounts; the next time that person taps their name the tablet asks when they finished yesterday, or they skip and leave it to the office.
7. **On-site days:** no clock; Accounts types them as now.
8. **Home screen:** A, name tiles.
9. **Tablet login:** its own "Workshop clock" login, under the same six-month password rule as every account (no exemption, as the TV).

## What gets built (0.2.62)

**Tablet page `/clock.html`** (landscape 1280 × 800, tap targets at least 72 px, house style, Dark only)
- Name tiles as mockup A: everyone on the pay run, in first-name order, each saying In since (rounded time), Not in, On leave today (from Leave), or Yesterday not clocked out (orange).
- Tap a name, PIN pad. In or out is decided by whether that person is in. Clocked in: the rounded time, the exact press, Undo for 30 seconds, back to the names after 5. Clock out: In, Out and hours less lunch; Clock out stays off until a lunch is chosen.
- Forgot screen as the mockup, before that person's next clock-in.
- Five wrong PINs lock that name for 5 minutes. The page goes back to the names after 20 seconds untouched, keeps the screen awake, and reloads itself when idle after an update (as TV mode).

**Who may do what**
- New role `clock` with one new key, `clock.use`: the tablet login opens only `/clock.html` and the clock API. Every route through `defineRoutes`.
- PINs are set and reset on the person's People file (Clock section) by `invoices.edit` holders (whoever edits pay runs): a new PIN is shown once, stored hashed (as passwords), never shown again. Unlock after lockout there too. Every PIN change, punch, correction and confirmation is audited; audit rows show only to `accounts.view` (as timesheets already).

**Data: migration 091, additive only**
- New table `clock_punches`: one row per person per day: person (`pay_people`), date, exact in and out, rounded in and out (minutes after midnight), lunch minutes, which tablet login, whether it was filled in next morning, and Accounts' "looks right" (who, when).
- New columns on `pay_people`: PIN hash, PIN set date, wrong-try count, locked until. A board worker with no `pay_people` row gets one when a PIN is first set (as pay-run writes do now).

**Pay run** (`payruns.*`, `lib/payroll.js`)
- The sheet shows each day's source: Clock, Typed, or Check (orange). A clock day fills Start, Finish and Lunch unless Accounts has typed that day. Typing over a clock time keeps the punch (Show punches) and is audited.
- Check means: not clocked out, or filled in next morning. "Looks right" clears it. **A pay run can't be finalised while any day says Check.**
- OT, DT and the MYOB summary are worked out exactly as now.

**Settings > Clock:** round to (15 min), the lunch choices, and the tablet login named. **Not clocked out** is a new bell alert to Accounts at 9:00 the next weekday, listed under Automatic messages and shipping **Off**, as every new automatic message does. The flag on the pay run shows either way.

**Also:** version 0.2.62, smoke suite `ci/smoke-clock.sh` (added to `SUITES`), `docs/how-to-workshop-clock.md` (setting up a tablet: Chrome, add to Home screen, Android app pinning so staff can't leave the page, screen timeout), style check, full local smoke run. Before relying on it: try it on one real tablet over the LAN, and run paper alongside for the first pay run. Todd says when paper stops.

## Not in this release

Clocking from a phone; a "who's in now" list on the dashboard; clock-in on job sites; breaks other than lunch; any link to MYOB.

## Rules

No change to existing rows. Nothing about pay or a missed clock-out is folded away. The board and its exceptions are untouched. Times in Melbourne time through `lib/time.js`.
