# How to approve photos

For anyone with Photo admin (admins and project managers). Since 0.2.57.

Photos from **End of shift**, from a job's page and added while sending an invoice show on their job straight away, marked "Waiting for approval". They join photo search, which the showroom can see, only when someone approves them. Photos uploaded in Photo admin skip this.

1. Open **Photos > To approve**. The number beside it is how many are waiting.
2. Photos are grouped by job and day. Fix the tags if you need to, and choose **Finished** or **WIP** (they start as WIP, or Finished when added to an invoice).
3. Press **Approve**, or **Approve all** for the group.
   - **Keep off search:** the photo stays on its job but never shows in photo search. Find these under **Kept off search**, where you can still approve them.
   - **Delete:** removes it from Crosscuts for good, including from its job.

## Changing many photos at once

On **Photos > Photo admin** (since 0.2.60), tick the photos, or use the filters and **Select all shown**. A bar at the foot then offers **Mark Finished**, **Mark WIP**, **Add a tag** and **Link to a job**. Changing a filter clears the ticks, so only photos you can see in the list are ever changed. Deleting is still one photo at a time.

## Automatic tagging

The tagging machine suggests tags for each waiting photo. It only needs to be on now and then: while it is off, photos wait, and it catches up within about 6 minutes of coming on; you can approve without tags. Tags you type are never replaced.

An admin sets it up at the foot of the page, under **Automatic tagging**: type its Tailscale address (`http://100.64.0.7:11434`; the Umbrel is on another site's network, so the machine's `192.168` address doesn't work) and press **Save and test**. It says whether Crosscuts can reach the machine. Clear the address to turn it off. Only addresses on your own network or Tailscale are accepted.
