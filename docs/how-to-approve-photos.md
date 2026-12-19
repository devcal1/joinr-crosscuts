# How to approve photos

For anyone with Photo admin (admins and project managers). Since 0.2.57.

Photos from **End of shift** and from a job's page show on their job straight away, marked "Waiting for approval". They join photo search, which the showroom can see, only when someone approves them. Photos uploaded in Photo admin skip this.

1. Open **Photos > To approve**. The number beside it is how many are waiting.
2. Photos are grouped by job and day. Fix the tags if you need to, and choose **Finished** or **WIP** (they start as WIP).
3. Press **Approve**, or **Approve all** for the group.
   - **Keep off search:** the photo stays on its job but never shows in photo search. Find these under **Kept off search**, where you can still approve them.
   - **Delete:** removes it from Crosscuts for good, including from its job.

## Automatic tagging

The tagging machine on the office network suggests tags for each waiting photo. If it is off, photos wait and it catches up later; you can approve without tags. Tags you type are never replaced.

An admin sets it up at the foot of the page, under **Automatic tagging**: type the address (`http://192.168.1.125:11434`) and press **Save and test**. It says whether Crosscuts can reach the machine. Clear the address to turn it off. Only addresses on your own network are accepted.
