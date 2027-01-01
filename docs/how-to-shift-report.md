# How to send the end-of-shift report

For workshop staff, and for whoever sets up their logins. From 0.2.4. The details are in `docs/plans/m25-contracts.md`.

## Setting up a workshop person

1. On **Admin > People**, add a login for them with the **Workshop** role.
2. Pick their board name in the **Worker** picker on their row. Without it, their jobs for the day can't be listed (they can still search for a job).
3. They sign in on their own phone, at the Crosscuts address over Tailscale, and open **Workshop > End of shift**.

## At the end of the shift

1. Open **End of shift**. Today's jobs from the board are listed, with **Install** or **Manufacturing** on each.
2. On each job, tap **Add photos**. The phone offers the camera or the photo library; pick several at once if you like. Install photos are tagged *install*, others *shift*. They show on the job straight away, and join photo search once approved ([how-to-approve-photos.md](how-to-approve-photos.md)).
3. Under **How was it left?**, tap the answer that fits. Manufacturing: **Cutting**, **Assembling**, **Painting**, **Installing hardware** or **Ready to install**. Installing: **Delivered**, **Need to return to install**, **Finished with issues** or **Finished**. Tap it again to clear it. **Finished** needs at least one photo of the job from today, or the report won't send. Finished with issues opens the issue box.
4. If something is wrong, tap **Raise an issue**, say what it is, tick **Attach today's photos** if they show it, and tap **Send issue**. The job's project manager and scheduling get an alert, and it goes to the Workshop channel.
5. Worked on a job that isn't listed? Press **Add another job** (or **Add a job**) to search for it.
6. **Add note** and **Send report** stay at the foot of the screen. The line at the top says whether today's report has been sent. You can send it again later the same day to update it.

## Where the office sees it

The job page's **Workshop** tab shows how the job was last left, and **Scheduling > Morning check** lists every job's report. **Need to return to install**, **Finished with issues** and **Finished** also alert the project manager and Scheduling.

## At the weekend

If you're booked in the board's Weekend column, your Weekend jobs show in **End of shift** on Saturday and Sunday. There's no reminder at the weekend, so open **End of shift** yourself when you finish.

## The reminder

On weekdays at 4:00 pm, anyone on an install that day who hasn't sent their report gets a reminder in the bell. An admin can change the time under **Admin > Settings**, Automatic messages, **End-of-shift report reminder**. Only the owner can switch it off or on.

## Dealing with issues

Issues show on the job page (the **Workshop** tab, and in **Needs attention** while open), on **My projects**, and on the Scheduling **Needs install date** list. The project manager, scheduling or an admin taps **Resolve**, with a note about what was done.
