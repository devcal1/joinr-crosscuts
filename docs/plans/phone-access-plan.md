# Phone access for the office: plan

Status: section 3C built 2026-12-23 as 0.2.69 (not pushed); as built, section 7. Next: push, then the Cloudflare set-up (`docs/cloudflare-access-setup.md`). Clocking stays on the tablets only (Todd, 2027-01-01).

## 1. What Todd decided

- Staff (office admin first: 1 iPhone, 3 Android) use **Crosscuts in the phone's browser**, not a new phone app. It is added to the home screen so it opens like an app.
- Phones reach it **without Tailscale**, through a **Cloudflare Tunnel with Cloudflare Access in front**. The brief's "nothing on the Umbrel is exposed to the internet" changes for this one web address only. The LAN and Tailscale keep working as now.

## 1a. What goes online, by role (Todd, 2026-12-23)

Remote access now covers laptops as well as phones: anyone off the workshop network comes in through the tunnel, never Tailscale.

| Role | Device | Pages through the tunnel |
|---|---|---|
| Accounts | Laptop | Everything the role allows |
| Design / PM | Phone | Planner (the main use), a short job view (quotes, location and map, notes), board, photos |
| Scheduling | Phone | Board (adds jobs and staff, 2027-01-01), Planner, photos, end of shift |
| Workshop manager | Phone | Board, Planner, photos, end of shift (sign in and out) |
| Workshop | Phone | Board, end of shift, photos (2027-01-01) |

Not named, so no tunnel access unless Todd adds them: Admin (other than Todd), Ordering, Showroom, Clock. A person with two roles gets both lists. Crosscuts enforces the list; Cloudflare only decides who may reach the login page at all.

Everyone in the table but Accounts also has **Plan leave**, in the menu under their name (2027-01-01).

New page needed: the **short job view** for Design / PM on a phone (mockup first).

## 2. How a phone gets in

1. Staff open an ordinary web address (to be chosen, e.g. `crosscuts.<domain>`).
2. Cloudflare Access asks for their email and sends a one-time code. Only listed addresses get one. Anyone else never reaches Crosscuts.
3. Crosscuts' own login follows, with the same accounts, roles and lockouts as today.

No router ports are opened. The connector on the Umbrel makes an outgoing link to Cloudflare, so the home IP stays hidden.

## 3. The parts

**A. Cloudflare (Todd's account, Claude guides step by step).** The domain's DNS is on Cloudflare. Zero Trust is on the free plan (up to 50 users). One Access application covers the hostname, with an allow list of emails, one-time PIN sign-in, and a session length.

**B. The connector on the Umbrel.** Recommended: the Cloudflare Tunnel app from the Umbrel app store, pointed at Crosscuts. That needs no change to the Crosscuts image or the tenon-umbrel-store compose, and the tunnel token stays out of both repos. The alternative is a `cloudflared` service in the Crosscuts compose, which would mean a store release and a secret to handle.

**C. Crosscuts changes (one release, after mockups).**
- **Real phone IP behind the tunnel.** Today `trust proxy 1` takes the address the Umbrel gateway sees. Behind the tunnel that is the connector's address, so every remote phone would look like one device. A failed login on one phone could then lock out the others, and the audit log would lose each phone's own address. Fix: for requests that carry a valid Cloudflare Access token (`Cf-Access-Jwt-Assertion`, checked against the team's signing keys), use `Cf-Connecting-IP`. A header alone is never trusted.
- **Only each role's remote pages** (section 1a): a request through the tunnel (valid Access token) gets only the pages and `/api` routes on the person's role lists; others get a plain "Not available away from the workshop" page or 403. Likely a remote list beside each role preset in `lib/permissions.js`, checked where `defineRoutes` and `lib/pages.js` check access. Accounts keeps everything; the owner keeps everything.
- **Installable:** a web app manifest, home-screen icon and name, opening without browser bars (iPhone and Android).
- **Phone layouts** for the pages staff use on the phone. Mockups for Todd first, as usual.
- Audit: sign-ins through the tunnel are marked as remote.

**Not in this release:** clocking on and off from a phone (dropped by Todd, 2027-01-01: tablets only).

**Build notes (2026-12-23, from reading `lib/auth.js`, `lib/routes.js` and `server.js`; not built).**
- **Fail closed.** "Valid Access token = remote" is not enough: a tunnel request with a missing or bad token would look like the LAN and get everything. Any request for the public host name, or carrying any `Cf-` header, must be refused unless its token checks out (signature, issuer, audience, expiry). With no Cloudflare settings saved, all such requests are refused.
- The remote check belongs in `requirePerm` and `pageGate` (both in `lib/auth.js`), before `login` access is allowed: `login` pages and routes (the dashboard, for one) are otherwise open to every role. `public` routes also need the token when they come through the tunnel. Files served outside those two gates (static assets, uploads) need checking too.
- `clientIp()` and the direct `req.ip` reads in `lib/audit.js` and `lib/alarms.js` must all use the same real-address helper.
- Cookies need `Secure` through the tunnel (https) but not on the LAN (http).
- Remote lists follow roles, but permissions can also be granted one by one. Rule to build: a page needs both its normal permission and a place on one of the person's role lists.
- Home (`/`) through the tunnel goes to the person's first tab: Planner for Design / PM, Board for Scheduling, Workshop manager and Workshop. Accounts and the owner keep the dashboard, but on a phone the app opens on the Planner (0.2.73, Todd 2027-01-01); Dashboard in the menu still opens it.
- The bell, Tasks and Messages are on nobody's phone list, so the phone bar leaves them out.
- New role permissions: `shift.report` for Scheduling, `photos.search` for Workshop manager. These also apply on the LAN.
- The board's phone layout replaces the grid only under the phone width, never in TV mode or print.
- Demo to build against: `.dev/phone-demo/run.js` (port 3333, made-up fortnight from 21 Dec 2026).

**D. Docs.** The brief's network lines, `docs/` how-to for the Cloudflare set-up, and the decision in `decisions.md`.

## 4. What Todd should know

- Cloudflare decrypts the traffic at its edge before passing it down the tunnel, so accounts pages pass through Cloudflare's servers. That is normal for Cloudflare and covered by its terms, but it is the trade for not using Tailscale.
- If the workshop internet is down, phones can't reach Crosscuts. The LAN is unaffected.
- Leaving staff: remove a named extra email in Cloudflare as well as disabling their Crosscuts login.

## 5. Order of work

1. ~~Todd answers section 6~~ (done 2026-12-23).
2. **Done:** all approved by Todd 2026-12-23. Approved: Planner option E, diary tiles (`review/phone-access/planner-opt.html#e-week`: opens on the week, 2 weeks scrolls, Month is the calendar grid), board as whole weeks (board exception 12), Jobs tab and short job view with a Maps button and no map picture, photos, End of shift, not available page, and one line of tabs per role. The build also gives `shift.report` to Scheduling and `photos.search` to Workshop manager. Was: phone mockups (`review/phone-access/`, 390 px wide, house style, opened in Chrome for Todd): Planner, the new short job view (quotes, location and map, notes), board, photos, End of shift, and the "not available away from the workshop" page. Read `board-exceptions.md` before any board mockup; a phone board view may need a new board exception from Todd.
3. Crosscuts release (section 3C): **built as 0.2.69**, waiting for Todd to say push.
4. Cloudflare and Umbrel set-up with Todd (3A, 3B), then a test from one phone on mobile data.
5. The other three phones.

## 6. Questions for Todd (one at a time)

1. ~~Which pages go online~~: answered in section 1a.
2a. ~~"End of shift (sign in and out)"~~: **both** (Todd): the End of shift page and clocking on and off from the phone. **Dropped 2027-01-01: tablets only.** Clocking from a phone is new (the clock runs only on the tablets today) and needs its own plan: own PIN or login, and whether to check the phone is at the workshop.
2. ~~The web address~~: **thcabinets.com.au** (Todd), e.g. `crosscuts.thcabinets.com.au`. Its DNS is already on Cloudflare (name servers cruz and karl.ns.cloudflare.com, checked 2026-12-23).
3. ~~Allow list~~: **any @thcabinets.com.au address, plus named personal emails** for staff without a company address (Todd). Leaving staff: remove their named extra (a company address goes when the mailbox does) and disable their Crosscuts login.
4. ~~Cloudflare sign-in length~~: **4 months** (Todd). Check Cloudflare's longest allowed session at set-up; if it is shorter, use its longest and tell Todd. **Checked 2026-12-23: the longest is one month.**

## 7. As built (0.2.69, 2026-12-23)

- `lib/remote.js` holds the gate, the token check, the role lists and the settings; `docs/auth.md` has the rules.
- **Bar:** one line of tabs per role, in the order of section 1a. The name button gives the theme, password and sign out.
- **Planner** (phone width, everywhere, LAN included): option E replaces the old phone agenda and month picker. The event sheet also has a quiet **Delete** for people who can edit, which the mockup didn't show, because the old sheet had it.
- **Board:** `phoneboard.js/css`, at 720 px and under. A phone turned sideways that is wider than that gets the full board. `schedule.js` and `schedule.css` are unchanged.
- **Jobs and short job view:** `jobview.html`. Away, `/job.html?id=` opens it for people without the full app.
- **Photos away:** photo search with the menu bar, a job filter, and Add photos for `photos.admin`.
- **On the LAN too:** Scheduling gets `shift.report` (End of shift appears in its menu, and it can raise shift issues); Workshop manager gets `photos.search`.
- The full board is view only away, for every role but Accounts and the owner. On the phone board Scheduling adds jobs and staff (0.2.73).
- Not tested here: real phones, real Cloudflare, the published image, and opening the quote PDF from an iPhone's home-screen app.
