# How to use the workshop clock

For staff, the office and whoever sets up the two workshop tablets. Since 0.2.62 staff clock in and out on the tablets, and the times fill the pay run for Accounts to check. The plan is `docs/plans/clock-plan.md`.

## Staff: clocking in and out

1. **Tap your name.** Everyone on the pay run is on the screen, in first-name order. Your tile says **In since** a time, **Not in**, **On leave today**, or, in orange, that you didn't clock out last time.
2. **Enter your 4-digit PIN.** Tapped the wrong name? Press **Not me**.
3. **Clocking in** happens as soon as the PIN is right. The screen shows the time counted (to the nearest 15 minutes: 7:07 counts as 7:00, 7:08 as 7:15) and the time you pressed. Pressed by mistake? Tap **Undo** within 30 seconds. After 5 seconds the names come back; if you still need to undo inside the 30 seconds, tap your name again and use **Undo clock-in**.
4. **Clocking out:** tap your name and enter your PIN, then choose how long your lunch was (**None**, **30 min**, **45 min** or **1 hour**). Your in time, out time and hours less lunch show. **Clock out** stays off until a lunch is chosen. **Cancel** leaves you clocked in.
5. **Forgot to clock out?** The next time you tap your name, the tablet asks what time you finished that day and how long your lunch was, then clocks you in. If you're not sure, press **Skip, office will fix**: you're clocked in and the office sorts out the missed day. Either way Accounts checks that day.

Good to know:

- Five wrong PINs lock your name for 5 minutes. Forgot your PIN? Ask the office to reset it.
- You can clock in and out once a day. If you've already clocked out and need to change something, tell the office.
- Going straight to a job site? Don't clock: Accounts types on-site days as before.
- Every screen goes back to the names after 20 seconds untouched.

## The office: PINs

PINs are set on each person's file: **Admin > People**, choose the person, **Clock** tab. Anyone who edits pay runs can set them (the Accounts edit access); anyone who sees pay runs can read the tab.

- **Set PIN** (or **Reset PIN**) makes a new random 4-digit PIN and shows it once. Give it to the person straight away: it is stored like a password and can't be shown again. A reset stops the old PIN at once.
- **Locked after wrong tries** says whether the name is locked; **Unlock** clears it before the 5 minutes are up.
- **Shows on the tablets** says whether the person is on the pay run. Only people on the pay run appear on the tablets: take someone off the pay run (Accounts > Pay runs) and they leave the tablets too.
- Every PIN change, every punch, and every Looks right is in the audit log, which only people who see pay runs can read.

On the pay run, clock days are marked **Clock**, typed days **Typed**, and days that need a look **Check**. See [how-to-pay-run.md](how-to-pay-run.md). **Settings > Workshop clock** shows the rules and the tablet login. The **Not clocked out** alert (a bell to Accounts at 9:00 on weekdays, listing who didn't clock out) is under **Settings > Automatic messages** and ships **Off**; the pay run shows the Check days either way.

## Setting up a tablet (Android 15)

Do this once per tablet. You need an admin login on a computer and the tablet on the workshop Wi-Fi.

1. **Make the tablet login** (once, for both tablets): **Admin > People**, **Add person**, **A login**. Give it a name such as "Workshop clock", a username such as `workshop-clock`, a first password, and tick the **Workshop clock** role only. Its password lasts six months like every login: when it runs out, the tablets show the sign-in page and someone types a new one on each.
2. **On the tablet, open Chrome** and go to Crosscuts (the same address the office uses, for example `http://umbrel.local:4933` on the LAN).
3. **Sign in** as the tablet login, tick **Remember this device**, and choose a new password if asked. The clock opens by itself.
4. **Add to Home screen:** Chrome's three-dot menu, **Add to Home screen** (or **Install app**), then **Add**. Open the clock from that icon from now on: it opens without the address bar.
5. **Pin the app so staff can't leave it:** Settings, **Security & privacy**, **More security settings**, **App pinning**, turn it on (and turn on **Ask for PIN before unpinning**). Open the clock, open Recents (swipe up and hold), tap the app's icon at the top of its card, **Pin this app**. To unpin later: hold Back and Recents (or swipe up and hold), then enter the tablet's PIN.
6. **Keep the screen on:** Settings, **Display**, **Screen timeout**, set the longest (30 minutes), and keep the tablet on its charger. The clock also asks the browser to keep the screen awake while it's open, which works when the page is served over HTTPS; on plain `http` the screen timeout setting is what keeps it on.
7. **Landscape:** turn off auto-rotate with the tablet held landscape. The page is drawn for 1280 × 800.

After a Crosscuts update the clock reloads itself the next time it's on the names with nobody touching it.

## Before relying on it

Try it on one tablet over the LAN first, and keep the paper timesheets alongside for the first pay run. Todd says when paper stops.
