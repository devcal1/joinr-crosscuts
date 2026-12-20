# How to set up invoice email (Resend)

For Todd, once. Crosscuts emails invoices through a service called Resend. You make a free account, prove you own `thcabinets.com.au`, make a key, and paste the key into Crosscuts. After that, **Send invoice** works for everyone who can edit invoices.

Crosscuts sends only two kinds of email: invoices, when a person presses **Send invoice**, and overdue reminders, described at the end (brief decision D9, changed 2026-11-07 and 2026-11-13).

## 1. Make a Resend account

1. Go to resend.com and sign up with your own email.
2. The free plan is plenty for invoices.

## 2. Prove you own thcabinets.com.au

Email from `accounts@thcabinets.com.au` will only be accepted by other people's mail servers if Resend is allowed to send for that domain.

1. In Resend open **Domains**, then **Add Domain**, and type `thcabinets.com.au`.
2. Resend shows a short list of DNS records (names, types and values). **Use exactly what Resend shows you.** They are different for every account, so they are not written here.
3. Open wherever the DNS for `thcabinets.com.au` is managed (the domain registrar or DNS host) and add each record Resend lists.
4. Back in Resend press **Verify**. It can take a few minutes, sometimes a few hours. When every record shows **Verified**, the domain is ready.
5. Resend's records are added alongside the ones for your normal company email. Don't delete or replace the existing ones.

## 3. Make an API key

1. In Resend open **API Keys**, then **Create API Key**.
2. Name it `Crosscuts`. Give it **Sending access** only, and restrict it to the `thcabinets.com.au` domain.
3. Copy the key now. Resend shows it once. It starts with `re_`.

## 4. Put the key in Crosscuts

1. In Crosscuts open **Admin > Settings** (as an administrator), then **Connections**, and open **Invoice email**.
2. Paste the key into **Resend API key** and press **Save**. The key is kept on the server and is never shown again (you will only see its last four characters).
3. Check **From**. It starts as `TH Cabinets Accounts <accounts@thcabinets.com.au>`. Replies from clients go to the same address. If you use another address, it must be on the verified domain.

To change the key later, paste a new one over it. **Remove key** turns invoice email off again.

## 5. Try it

1. Open an issued invoice for a job whose client email is your own and press **Send invoice**.
2. Press **Send invoice** in the window. Within a few minutes the email history on the invoice should say **Delivered**.
3. Check the email arrived and the PDF looks right.

## Sending photos with an invoice

In the **Send invoice** window press **Attach photos**. It shows the job's photos, none chosen. Press the ones to send (10 at most), or **Add new photos** to add some from your computer or phone. New ones are saved on the job as Finished and wait on **Photos > To approve** before they join photo search. The client gets smaller copies with no location data. The email history says how many photos went. Reminders never carry photos.

## If something goes wrong

- **"Email isn't set up yet"**: no key is saved. Do step 4.
- **"Resend refused the email ... domain is not verified"**: step 2 isn't finished. Look at the domain in Resend.
- **"Resend didn't accept the API key"**: the key was wrong, deleted or limited to a different domain. Make a new one (step 3) and save it (step 4).
- **"The invoice PDF couldn't be made"**: nothing was sent and the invoice was not marked sent. Tell Todd.
- **An email shows Bounced**: the address is wrong or the mailbox is gone. Correct it and press **Re-send**.

## Where the key lives

In the `data/config` folder on the Umbrel (a file called `resend-api-key`), next to the other keys. It is never in the database, the database backups, the audit log or on screen.

## Overdue reminders (0.2.19)

Crosscuts can email a reminder, with the invoice PDF attached again, when an invoice is 7, 14 and 30 days overdue. Reminders are off until someone turns them on. Admin > Settings, Automatic messages, shows whether they are on, but they are changed only as below.

1. Open **Accounts > Invoices > Payments and overdue**, and press **Reminder settings** on the line across the top. That line always says whether reminders are Off, Ready for approval or Automatic.
2. Check the **BCC** address (it starts as chloe@thcabinets.com.au; empty means no copy), the days, the time (10:00 on weekdays) and the wording of each reminder. The preview shows it filled in.
3. Choose **Ready for approval** and press **Save**. From today, invoices that fall overdue get reminders. Invoices already overdue never get them automatically. Turning reminders Off and on again moves that date to the new day.
4. Each weekday at 10:00 the reminders that are due appear on Payments and overdue with an orange "ready" mark and a strip at the top. Press **Send** on one, **Send N reminders** for all of them, or **Skip**.
5. **Automatic** sends them at 10:00 without waiting for anyone. Use it once you trust the wording.

Only invoices that were sent, are overdue, have a client email and haven't bounced get reminders. If Crosscuts was off for a few days, only the latest reminder due goes, never two at once.

- **Send reminder** on an invoice sends the next reminder by hand at any time, even for invoices that were overdue before reminders were turned on.
- **Pause reminders** on an invoice stops them, optionally until a date and with a reason. Paused clients are listed in the Reminder emails box.
- **"This reminder may already have gone to the client"** means Resend didn't answer clearly. Where the message says sending it again unchanged is safe, do that: the client can't get it twice. Where it says to check with the client, do that first, because the next one is a new email.
- Each reminder appears in the invoice's **Email history** with its delivery status, and counts as contacting the client for follow-up.

Try it first: put your own address as a job's client email and press **Send reminder** on one of its overdue invoices, before choosing Ready for approval.
