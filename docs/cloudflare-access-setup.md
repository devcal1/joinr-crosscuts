# Set up access away from the workshop (Cloudflare)

For Todd, once. Crosscuts 0.2.69 or later must be on the Umbrel first. Why it works this way: `docs/plans/phone-access-plan.md`. Cloudflare's menu names were checked against its documentation on 2026-12-23 and may move.

**Done on 2027-01-01** for `crosscuts.thcabinets.com.au`; only step 5 (the phones) is left. As set up: team `thcabinets`, sign-in by One-time PIN only, policy "TH Cabinets staff" (emails ending `@thcabinets.com.au`; no personal emails yet), one month. It uses the tunnel `umbrel` that was already there for other apps, so step 2 needed no new tunnel or token, only the route.

**How it fits together.** Staff open one web address. Cloudflare emails them a code, and only addresses on the list get in. Then comes the usual Crosscuts login. Until step 4 is done Crosscuts refuses everything that comes through Cloudflare, so the order below is safe.

## 1. The sign-in (do this before the tunnel)

In the Cloudflare dashboard, Zero Trust:

1. **Integrations > Identity providers > Add new identity provider > One-time PIN.**
2. **Access controls > Applications > Create new application > Self-hosted and private.** Name it Crosscuts.
3. **Add public hostname:** `crosscuts` on `thcabinets.com.au`. Leave the path empty, so it covers everything.
4. **Session duration: one month.** That is Cloudflare's longest; the 4 months asked for is not offered.
5. Add one **Allow** policy that includes emails ending in `@thcabinets.com.au`, and the personal email of each person without a company address. Don't add a Bypass or Service Auth policy: Crosscuts refuses anyone Cloudflare hasn't named by email.
6. Create it. Then open it again (**Edit > Additional settings**) and copy the **Application Audience (AUD) Tag**, 64 letters and numbers.
7. Note the **team domain**, `<team>.cloudflareaccess.com`.

## 2. The tunnel

1. **Networking > Tunnels > Create a tunnel.** Name it `umbrel`. Copy the token from the install command it shows. **The token is a secret:** paste it only into the Umbrel app, never into a file, a chat or either repo.
2. On the Umbrel, install the **Cloudflare Tunnel** app from its app store, paste the token and start it.
3. Back in Cloudflare, open the tunnel, **Routes > Add route > Published application**: `crosscuts` on `thcabinets.com.au`, service `http://host.docker.internal:4933` (the Cloudflare Tunnel app's name for the Umbrel itself).

## 3. Check it is shut

Open `https://crosscuts.thcabinets.com.au` on a phone with wifi off. Cloudflare asks for an email and sends a code. After the code, Crosscuts says **Forbidden**. That is right: step 4 hasn't been done.

## 4. Switch it on in Crosscuts

On the workshop network or over Tailscale, signed in as the owner: **Settings > Connections > Away from the workshop**. Type the web address (no `https://`), the team domain and the audience tag, and Save. It says so if Crosscuts can't fetch Cloudflare's keys; the Umbrel needs the internet for that.

To switch it off, empty all three and Save. It stops at once.

## 5. Test with one phone, on mobile data

- Sign in. The tabs match the role (the table in the plan, section 1a).
- Look at Audit: the sign-in shows the phone's own address and is marked remote.
- Add it to the home screen. iPhone: Safari, Share, Add to Home Screen. Android: Chrome, menu, Install and create shortcut, Install (older Chrome: Add to Home screen). If Chrome offers neither on any site, the phone's home screen app doesn't accept shortcuts (Joinr Launcher before 0.11.0): update or switch it, then force stop Chrome once. Do this **after** signing in: the icon and name also sit behind Cloudflare's sign-in.
- An iPhone may ask for the code and the login once more the first time it is opened from the home screen.

Then set up the other phones.

## Who sees what

Accounts and the owner get everything they have at the workshop. Design and PM, Scheduling, Workshop manager and Workshop get their short lists. Admin (other than the owner), Ordering, Showroom and Clock get nothing. The lists are in `crosscuts/app/lib/remote.js`. A permission given to one person by hand doesn't add a page away from the workshop; only roles do.

## When someone leaves

Disable their Crosscuts login. Take their personal email off the Cloudflare policy if it is named there, and use **Revoke** on the application to end a session already open.

## If it stops working

- **Forbidden for everyone:** the three settings are wrong or empty, or the Umbrel can't reach Cloudflare for its keys.
- **Not available away from the workshop:** the page isn't on that person's list.
- **Cloudflare's own error page:** the tunnel app is stopped, or the workshop internet is down. The workshop network is not affected.
