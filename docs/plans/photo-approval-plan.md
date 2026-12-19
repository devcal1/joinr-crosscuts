# Photo approval and local tagging (plan, 2026-12-19, not built)

Todd asked for it on 2026-12-19: photos from End of shift and from final invoices are tagged by his local LLM, then approved or deleted by him on an admin page before they reach photo search. Target: 0.2.57 (stages 1 and 2) and 0.2.58 (stage 3). Needs 0.2.56 (`photos.wip`) live first.

## What Todd sees

**Photos > To approve** (`/photoapprove.html`, key `photos.admin`), with a count in the menu ("To approve 12"). No alert per photo.

- Photos grouped by job and day, newest first, with who added them and where from (End of shift, Invoice).
- Each photo: picture, tags (editable), Finished or WIP, and **Approve**, **Keep off search**, **Delete**.
- Each group: **Approve all**. It acts only on the photos shown in the group when pressed.
- A photo waiting for the LLM says "Waiting for tags". It can be approved anyway; tags still arrive later if it has none of its own.
- A second view lists photos kept off search, so one can be approved later.

**Keep off search** leaves the photo on its job and issue. **Delete** removes it everywhere, asks first, and says if a job issue uses it.

## Rules

- **Pending photos still show on the job page, the shift page and their issue at once.** Only photo search waits.
- The server leaves pending and kept-off photos out of `GET /api/photos` and `GET /api/photos/tags` for everyone, unless the call is for one job (`?jobId=`, jobs.view) or from the approval page. Hiding them in the page alone would still send them to the showroom login.
- Start as pending: End of shift photos, photos added on a job's page (both WIP) and invoice photos (Finished). Straight to search, as now: Photo admin uploads and the Discord import (Todd picks those by hand).
- Every photo already in Crosscuts stays approved.

## Data (migration 089, additive)

- `photos.review TEXT NOT NULL DEFAULT 'approved'` CHECK in (`pending`, `approved`, `off_search`)
- `photos.source TEXT` (`shift`, `job`, `invoice`, null for the rest), `photos.uploaded_by`, `photos.reviewed_by`, `photos.reviewed_at`
- `photos.tag_state TEXT` (null, `waiting`, `done`, `failed`), `photos.tag_tries`, `photos.tag_next_at`

Audit: `photo.review` (before and after) for each photo, also in a group approval.

## Tagging (`lib/phototagger.js`)

- A timer in the server takes one waiting photo at a time, sends a 1280 px copy to Ollama (`/api/chat`, `qwen3.5:9b`), and saves the tags. Two steps as in the J: import (describe, then tags), with the same tidy rules.
- **The LLM machine may be off** (it was on 2026-12-19). A failed connection is not a failed photo: the queue waits and tries again every few minutes. A photo that fails three times while the LLM is up is marked `failed` and shows **Try again**.
- Tags Todd has typed are never overwritten. `install` and `shift` stay as they are.
- The address and model are in Settings (admin). Only a private network address is accepted, and redirects are not followed, so photos can't be sent outside. Model output is treated as plain text: at most 25 tags of 40 characters, shown with `textContent`.
- The photo's job, client and address are not sent to the LLM.
- Photo admin's **Suggest tags** keeps using Gemini until Todd says otherwise.

**Check before building:** can the Umbrel reach `192.168.1.125:11434`? Unknown. If it can't, a small script on Todd's PC does the tagging through the API instead.

## Stage 3: photos on a final invoice

- The Send invoice dialog gets **Attach photos**: pick from the job's photos, or add new ones. New ones are saved on the job as Finished and pending.
- The client gets copies of at most 1600 px with location data removed. Limit: 10 photos and 15 MB in total, shown as you pick. Reminders don't attach photos.
- `invoice_emails` records which photos were sent (one additive column). Deleting a photo later doesn't change that record.
- Offered on every invoice, ticked on none, so a progress claim never sends photos by accident.

## Stages

1. Migration, pending rules, approval page, menu count. Tests: the showroom never receives a pending photo, in the list or in the tag counts.
2. Tagger, its settings and a stand-in Ollama in the smoke tests (off, slow, bad answer, off then back).
3. Invoice photos.

## Answered

- Photos added on a job's page also wait for approval, starting as WIP (Todd, 2026-12-19).

## Open question for Todd

- Who approves: anyone with Photo admin (today admin and project managers), or only Todd? Recommended: anyone with Photo admin.
