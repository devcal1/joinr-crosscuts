# How to invoice in Crosscuts

For Todd and the accounts team (Chloe, Tracy, Jill). Crosscuts issues the tax invoices. MYOB still keeps the books, so every issued invoice is also typed into MYOB.

## Before the first invoice (Todd, once)

1. Open **Admin > Settings**. Under **Business and invoices**, open each line and fill in:
   - trading name, legal name, ABN and address (Crosscuts won't issue without these);
   - phone, email, bank account name, BSB and account number, and the payment terms wording;
   - under **Contact and payment on invoices** (all optional): the accounts contact name, email and phone (they print on every invoice; a blank email or phone uses the business one above), a PayID, the website, a terms reference and the late payment wording. Anything left blank is simply left off the invoice;
   - the **invoice prefix** and **next number**. They are `CC-` and `1` unless you change them.
2. Check the numbering carefully. **The prefix and number lock as soon as the first invoice is issued.**
3. Have Tracy check a printed draft against what the ATO and MYOB need before the first real one is sent.

## What the invoice looks like (from 0.2.49)

The invoice puts payment first. Across the top is the business, the words **Tax invoice** and the invoice number. Under that, a grey band shows the **amount due**, the **due date** and **how to pay** (bank details, and the PayID if there is one). Below it, **Where this invoice sits in your job** shows every payment step of the job: what has been paid, this invoice highlighted, and what is still to come. Then come the contract summary, who it is billed to, the job and site, references (invoice number, issue date and the client's PO if the job has one), the lines with the GST, and the terms.

- A **draft** is marked "DRAFT – not a tax invoice" and has no number yet. On screen only, an orange note above it lists any business or bank details still missing; the note is never printed.
- A **part paid** invoice lists each payment received with its date and shows the **balance** as the amount due. A **paid** invoice shows the date it was paid and nothing due. A **void** invoice is stamped VOID.
- An **extra** (a variation) has no payment steps, so it shows the job summary instead.
- A long invoice runs onto more pages. The lines heading repeats, no line or total is cut in half, and every page is marked "Invoice CC-0007, page 1 of 2".
- The picture at the top left is the TH Cabinets logo (shield with CABINETS), the file `public/assets/invoice-logo.svg`. To change it, replace that file in a new release.
- The **Client PO** is typed on the job page, under **Details**. It is copied onto an invoice when the invoice is issued, so a later change does not alter invoices already issued.

## The Invoices page (four lanes from 0.2.49)

**Accounts > Invoices is the only place to make, issue, send and re-send invoices** (from 0.2.59). **Open** on a card shows the whole invoice, to edit, void, waive or tick into MYOB.

The page has three views, in a row of tabs under the heading (from 0.2.61):
- **Lanes**: what needs doing, below.
- **All invoices**: a table of every job, with filters such as Not in MYOB.
- **Payments and overdue**: type in the money that arrives, and chase late payers. It was its own page, Overdue Invoices; old links to it still work. The tab shows how many invoices are overdue and how many payments are still to match.

The lanes show one card per job, in the lane of its most urgent invoice:

| Lane | What is in it | What to do |
|---|---|---|
| **Not raised** | the job reached the stage for a payment, but no invoice was made, or the job has no value yet | **Raise**, or **Already sent** if MYOB did it; **Set value** or **No invoice needed** |
| **To send** | ready to go to the client | **Preview**, then **Send** |
| **Sent, waiting** | sent and not due yet | **Match payment** when the money arrives; **Resend** |
| **Overdue** | sent and past its due date | **Match payment**, **Remind** or **Resend** |

A job that only waits on its value is one line in Not raised: **Set value**, or **More** for the rest of its card. **Waiting on a job value** at the top of the lane counts them.

**Default split** (top right) is the split new jobs start with.

The bar on each card is the job's payment split: solid teal is paid, pale teal is sent, orange is ready, an orange outline is not raised and red is overdue. Click it to see or change the split. Jobs with nothing due, and jobs fully paid, are in the folded lists at the bottom.

**Send** works in two steps. The first gives the invoice its number and locks it. The second shows the email, and nothing goes to the client until you press **Send invoice** there. Sending moves the job to its next stage.

## On the job: how it is invoiced (from 0.2.59)

A job's **Invoices** tab lists the invoices already issued, then the ones still to come in grey. Nothing is issued or sent from there. **Open in Accounts > Invoices** goes to that job on the Invoices page. Voided invoices are left out.

The bar at the top is the job's split. Click a part to change its name, its **%**, or its amount in **dollars**:
- A part typed in dollars **keeps that amount** if the job value changes. The other parts share the rest.
- Type a % to let it move with the job value again.
- A part already issued is locked.
- If the job value changes after an invoice has gone out, the **last % part** (normally the final) makes up the difference, so the job always bills in full. For example, a $40,000 job with a $4,000 deposit issued goes up to $44,000: progress is $22,000 and the final is $18,000.
- If the job value drops so far that the dollar amounts no longer fit, the split is flagged in orange, and nothing more is issued from it until you change the split or the value.

Only people who can edit invoices can change the split.

## Invoices MYOB already dealt with (once)

Press **MYOB catch-up** on the Invoices page. For each payment listed, say whether MYOB has it as **Already paid**, **Sent and unpaid**, or **Not sent yet**, fill in the boxes shown and press **Save**. This only records what happened: nobody is emailed and no job moves. **Undo** takes a wrong entry back. Do this before sending anything from Crosscuts, so no client is invoiced twice.

Two quick buttons (0.2.64):

- **Paid**, on the right of each payment: records it as already paid in one click, with the suggested amount, no number, and the issued and paid dates **not known**. It is greyed out, with the reason, when the job has no value yet: use **Already paid** and type the amount. Elsewhere such an invoice shows "Not known (MYOB catch-up)" for its dates (or "Not known" where space is short), is never overdue or owed, and is left out of anything that goes by date (This month, last paid). To take one back later, open it and press **Take back** (it goes back on the catch-up list); Mark unpaid isn't offered for it.
- **Archive job**, on the right of each job's heading: the same archive as on Projects, with its confirmation and warnings, and an **Undo** straight afterwards. Anyone who can edit invoices can use it here, as well as anyone who can edit jobs. A job with days on the board still needs an administrator. The job's payments leave the list unless it is still owed money.

## When an invoice becomes due

Crosscuts makes an invoice **due** by itself, and everyone in accounts gets an alert in **Alerts** in the menu bar:

| Invoice | Becomes due when |
|---|---|
| Deposit (10%) | the job is first put on the board |
| Progress (50%) | Todd presses **Materials ordered** on the job page |
| Final (40%) and any extras | the project manager presses **Confirm complete** on a job marked **Installed** in Finish week (from 0.2.5; an admin setting the stage to Complete by hand also does it) |

Jobs that were already on the board before invoicing started don't get automatic invoices. Use **New invoice** for those.

**An invoice always has a value.** If the job has no value yet, the deposit, progress or final waits as **Needs value**, and whoever can set job values is told. It becomes due, with its amount, as soon as the value is set on the job. The Friday round-up lists how many are waiting.

## Issuing an invoice

1. In **Accounts > Invoices**, press **Open** on the card (or click the orange **Due** cell under All invoices).
2. Check the line. It is pre-filled from the job value, for example "Deposit (10%): Smith kitchen, 12 Rose St". Change the wording or amount if needed, or add lines. Amounts include GST.
3. Check the **Bill to** name and address. Crosscuts won't issue without a name.
4. Leave the due date blank for the standard terms (10 days), or set one.
5. **Preview** shows the draft, marked "DRAFT – not a tax invoice".
6. Press **Issue**. The invoice gets its number and is locked: it can't be changed after this. If its due date has already passed, Crosscuts says so and asks before issuing it.
7. Press **Send invoice** to email it to the client (see below). Or press **View / Save as PDF** and choose "Save as PDF" in the print window to send it yourself.
8. Enter the invoice in MYOB, then tick **Entered in MYOB**. The table and the Friday round-up show anything not yet entered.

## Sending the invoice by email (from 0.2.13)

Once Todd has set up email (`how-to-send-invoices-by-email.md`), an issued invoice has a **Send invoice** button, on the invoice page and in the window that Open shows.

1. Press **Send invoice**. **To** is filled in from the job's client email when there is one; otherwise type it. Add anyone else under **CC** (commas between addresses).
2. Read the subject and message. They are filled in for you and you can change them. **Preview PDF** shows exactly what is attached.
3. Press **Send invoice**. Crosscuts sends it, marks the invoice sent today (so the follow-up reminders carry on), and lists the email under **Email history** on the invoice.
4. If it fails, you see why and nothing is marked sent. Fix it and press Send again.

Each email shows **Sent, checking**, then **Delivered**. Crosscuts asks the email service every few minutes (or press **Check now**). If an email **bounces** (a wrong or dead address), the invoice shows an orange note and accounts get an alert: fix the address and press **Re-send**. A paid invoice can also be re-sent. Drafts and void invoices can't be sent. This is the only email Crosscuts ever sends, and only when someone presses Send.

## When the money arrives

Type the payment into **Accounts > Invoices > Payments and overdue** and match it to the invoice (`how-to-match-payments.md`). This is also how to record a part payment. To mark one paid without a bank payment, open it on the Invoices page and press **Mark paid**. The date defaults to today and can be changed. If you mark the wrong one, **Mark unpaid** undoes it.

## Mistakes

- **Wrong details on an issued invoice, nothing paid yet: Un-issue (0.2.66).** Open it and press **Un-issue...** (next to Void), say what was wrong if you like, and confirm. It goes back to a draft you can edit (lines, amounts, bill-to, due date) and **keeps its number**: **Issue** gives it the same number again, so nothing is skipped and it still matches the client's copy and MYOB. Then:
  - If it was **sent**, the client has the old copy: send the corrected one (**Send** on its card). The job's stage stays where it is, and sending again never moves it a second time.
  - If it was ticked **Entered in MYOB**, the tick is cleared: fix it in MYOB too.
  - While it is a draft it is never overdue, reminded, offered for a bank payment, waived or caught up from MYOB. Its card and window say "Un-issued 21 Dec (was sent 20 Dec)" until it is issued again.
  - The due date is kept if someone typed it, otherwise it is worked out again on issue. The contract figures, client PO and quote description are taken again on issue too.
  - Not for a paid or part-paid invoice (undo the payment first), a void or waived one, or one recorded from MYOB catch-up (use **Take back**).
- **Wrong details on an issued invoice, the other way: Void.** Use Void when the invoice should stay on record as cancelled:
  1. Press **Void** and give a reason. That invoice keeps its number, is marked VOID, and a new draft copy opens for you to correct and issue under a new number. The copy keeps the lines and any **Bill to** details you typed (name, ABN, address, site address). The due date is worked out again when you issue it.
  2. Void the old one in MYOB too.
  3. If it was the final invoice, the job stays at "Invoiced" while the replacement is a draft. Issue the replacement promptly.
- **Paid invoices can't be voided.** Talk to Todd; credit notes aren't built yet.
- **An invoice that isn't needed** (a warranty visit, or a deposit taken some other way): press **Waive** and give a reason. **Un-waive** puts it back to due.

## Overdue invoices (Jill)

An issued invoice that is unpaid after its due date shows in **red**. **Accounts > Invoices > Payments and overdue** is the report: totals by how late they are, and each invoice with the client's phone, the days overdue, when they were last contacted, and your follow-up notes. Press **Contacted today** after each call.

The line across the top says whether **reminder emails to clients** are Off, Ready for approval or Automatic. It only shows the setting. To change it, press **Reminder settings**, choose, and press **Save** there.

## Extras

**Add extra** (on the Invoices page) records a variation on a job (description and amount, including GST). It waits as "pending" and becomes due with the final invoice, or straight away if the job is already complete.

## The Friday round-up

Every Friday at 12:00 (Sydney time) everyone in accounts gets one alert listing:
- what is due but not issued;
- what is overdue;
- what isn't in MYOB yet.

It repeats every Friday until the list is clear. Todd can also send it at any time with **Run round-up now** on **Admin > Settings**, under Automatic messages, where he can also switch the Friday one off.

## Sent and follow-up (0.2.7)

Crosscuts doesn't send invoices; you send them as before, then record it.

- Open the invoice and click **Mark sent** (today, or change the date first). If the invoice has no follow-up interval yet, it takes the client's payment terms, or the default (7 days).
- **Follow up every (days)** changes the interval for this invoice. **Use for this client** saves it as that client's terms, so their next invoices start with it. Client names match loosely: "Smith Pty Ltd" and "smith pty. ltd" are the same client.
- When you chase a payment, type what was said in **Contact note** and click **Contacted today** (on Payments and overdue it is one click). Each contact goes in the **Contact log**.
- An overdue invoice with no contact within its interval is marked **Needs follow-up** on Payments and overdue. On weekdays at 7:00 Accounts gets one alert with the count, and the Dashboard's **Waiting on you** lists invoices to issue, issued but not sent, and needing follow-up.
- **Follow-up intervals** (below the overdue table) holds the default and the client terms.
