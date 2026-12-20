# How to use Photos: approve, change and add photos

**Photos** in the menu is one page since 0.2.61. Anyone with Photo admin (admins and project managers) sees the menu bar and three tabs: **Library**, **To approve** and **Kept off search**. Everyone else with photo search, such as the showroom login, sees only the plain photo search, which shows approved photos and nothing else.

## Approve photos

Photos from **End of shift**, from a job's page and added while sending an invoice show on their job straight away, marked "Waiting for approval". They join photo search, which the showroom can see, only when someone approves them. Photos you add with **Add photos** skip this.

1. Open **Photos > To approve**. The number on the tab, and beside Photos in the menu, is how many are waiting.
2. Photos are grouped by job and day. Fix the tags if you need to, and choose **Finished** or **WIP** (they start as WIP, or Finished when added to an invoice). Click a photo to see it large with all its details.
3. Press **Approve**, or **Approve all** for the group.
   - **Keep off:** the photo stays on its job but never shows in photo search. Find these under **Kept off search**, where you can still approve them.
   - **Delete:** removes it from Crosscuts for good, including from its job.

## Change one photo

In the **Library**, click the photo. Its tags, **Suggest tags**, Finished or WIP, job, upload date and **Delete** are beside it. Changes save as you make them.

## Change many photos at once

1. In the **Library**, choose the photos you want with the search, the Finished / All / WIP slider, the job list and the tags. The slider starts on Finished.
2. Press **Select**. Click photos to tick them, or press **Select all shown** for every photo that matches, including those further down the page.
3. Use the bar at the foot: **Mark Finished**, **Mark WIP**, **Add a tag**, **Link to a job**, **Keep off search** or **Delete**. Delete asks first, says how many, and can't be undone.

Changing a filter or tab clears the ticks, so only photos that match what you chose are ever changed. More than 500 photos are done in lots of 500; if one lot fails, the rest stay ticked so you can press the button again.

## Add photos

Press **Add photos** in the Library. They go straight to photo search.

- **Photos:** pick one or many, with tags for all of them, Finished or WIP, and a job if you like.
- **A folder of folders:** pick a folder with a subfolder for each kind of photo. Each subfolder's name becomes a tag; check the list, change the tags, untick any you don't want, then **Import selected**.

## Automatic tagging

The tagging machine suggests tags for each waiting photo. It only needs to be on now and then: while it is off, photos wait, and it catches up within about 6 minutes of coming on; you can approve without tags. Tags you type are never replaced. The top of **To approve** says whether it is on and how many photos are waiting for tags; a photo it couldn't do says so, with **Try again**.

An admin sets it up on **Admin > Settings**, under **Connections** (there is a link at the top of To approve): type its Tailscale address (`http://100.64.0.7:11434`; the Umbrel is on another site's network, so the machine's `192.168` address doesn't work) and press **Save and test**. It says whether Crosscuts can reach the machine. Clear the address to turn it off. Only addresses on your own network or Tailscale are accepted.
