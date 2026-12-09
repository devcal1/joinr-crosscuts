# Orders & materials tab and the catalogue filter (plan)

**Status: built as 0.2.43, locally, 2026-12-09 (not pushed).** Migration **080** (`080_catalogue_filter.js`):
table `joinr_catalogue_items` (Joinr section + normalised name, `orderable`), `job_materials.catalogue_item_id`
and `job_materials.skip_reason` ('catalogue' | 'person'). Owner-only key `catalogue.admin`; page
`/catalogue.html` under Admin; routes `GET /api/catalogue-items`, `PATCH /api/catalogue-items/:id`,
`POST /api/catalogue-items/bulk`. How-to: `docs/how-to-orders-materials.md`. Tests:
`ci/smoke-jobpage-lanes.sh`; `smoke-m11-drawers.sh` rewritten for the retired drawer routes.

Todd's follow-up answers before the build (2026-12-09): switching an item back on returns its lines as
unsent lines (removed To order lines are not restored); old drawer grid order lines are orderable like any
plain line (code only, data untouched); the tab's Add a line always makes a material line.

Built differently from the notes below: by-hand order lines are found in the browser (orders no material
line points at), so no new API; unsent lines that are ready sit in a "Ready to send" group at the top of the
To order lane; a job that already has a drawer grid line, or Joinr drawers lines left out before 0.2.43,
keeps new Joinr drawers lines left out (so nothing is ordered twice); additional (custom) quote items are
not catalogue items. When the filter removes a sent line's To order line it clears the line's `order_id`, and a sent revision counts as changed while a live line has no order line, so a returned line can be sent again without editing it (lines deleted or cancelled on Orders keep their `order_id` and are unaffected). Drawer write routes are retired (404); the read routes and stock-received stay; no
table is dropped.

The planning notes as approved follow.

Draft, 2026-12-09, revised after Todd's decisions the same day (`docs/plans/decisions.md`): layout B
(status lanes); catalogue filter owner only, in the Admin menu; switching an item off drops its
not-yet-ordered lines on every job; drawers ordinary lines for new quotes only; Mark ordered and Receive
from the lanes; typed order lines in an "Added by hand" group; a quiet foot line names filtered items. Mockups: `review/orders-materials/index.html`. Next migration **080**, next version **0.2.43**.
Everything below is additive. No Joinr change is needed (Crosscuts already receives what it needs).

## What the tab was (0.2.42)

The tab stacks four separate things, and the same item shows up to three times:

1. **Materials** (`jobmaterials.js`, table `job_materials`): one row per item, grouped by section, with
   inline inputs (qty, unit, supplier, a "details" button for brand/code/colour/finish), a state badge
   and Leave out. Summary card with Send to orders (makes revision A, B... in `project_order_lists` and
   one `orders` line per material line).
2. **Revision progress** above it: the same lines again, by supplier, with status and expected date.
3. **Orders** (`job.js`, table `orders`): the same lines a third time, with supplier, description, qty,
   status, expected / ordered / received, and a row of up to five buttons under every line, plus its own
   Add a line form.
4. **Drawers**: Joinr drawer lines sit under "Not in this order" (`skip_order = 1`, set by `prefill`),
   while a separate drawer **grid** order line (`order_drawers`, brand EDGE/DTC, height x length counts)
   lives in the Orders table and in a Drawers block below it. Since 0.2.32 no screen places drawer
   orders, and `lib/orders.js` refuses a plain Mark ordered on a drawer line, so those lines can't move.

## Data each line already carries (mockups use only these)

- `job_materials`: section, name, notes (room), qty, unit, supplier, brand, code, colour, finish,
  suggested[] (teal), source joinr/manual, overridden (Edited), gone_from_joinr, skip_order, joinr_key,
  order_id.
- `orders` (via order_id): status to_order / ordered / received / cancelled, ordered_date, expected_date,
  received_date + received_by, overdue (derived), delivery_note, quantity, PO number (supplier_orders),
  stock reservation (reservedQty, reservedFromStock).
- Job: requested_install_date, revisions (sent, changed since).

## Part 1: Catalogue filter (Admin > Catalogue filter, owner only)

**Where items come from.** Joinr's catalogue items have **no id**: an item is a name inside a catalogue
section (`packages/engine/src/types.ts` `CatalogueItem { name, rate... }`; quantities are keyed by name).
The won-quote `quote` object (contract v4, still current in v6) gives every priced line
`{section, sectionTitle, kind, costBucket, unit, name, qty}`. Crosscuts keeps the latest one per intake
record in `joinr_quote_snapshots`; `lib/joinr-quote.js materialLines()` turns materials-bucket lines into
Materials lines keyed `q:<room>:<section>:<lower(name)>`. Additional (custom) items have no catalogue
entry (section `custom` in the key). Older payloads without a quote use the v2 `drawers` list
(`{section, name, qty}`).

**Identity:** `(joinr_section, name_key)` where `name_key = lower(trim(name))` with single spaces, the
same rule `drawer_names.name_key` already uses. A rename in Joinr is a new item.

**How the list fills:** "seen on won quotes" only. There is no Joinr endpoint for the whole catalogue,
and adding one would touch Joinr (rule 12). On boot / in migration-time backfill, walk every stored
snapshot; afterwards, every time `fillFromJoinr` runs, upsert the items it saw (first_seen, last_seen,
last_quote_number, quote_count). Labour, travel and overheads are never listed.

**Migration 080 (`080_catalogue_filter.sql`), additive:**

```sql
CREATE TABLE joinr_catalogue_items (
  id INTEGER PRIMARY KEY,
  section TEXT NOT NULL,            -- Joinr section id: boardEdge, hardware, ... or 'custom'
  section_title TEXT,               -- as last seen
  name TEXT NOT NULL,               -- as last seen (trimmed)
  name_key TEXT NOT NULL,           -- lower(trim(name)), single spaces
  orderable INTEGER NOT NULL DEFAULT 1 CHECK (orderable IN (0,1)),
  first_seen_at TEXT NOT NULL, last_seen_at TEXT NOT NULL,
  last_quote_number TEXT, quote_count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT, updated_by INTEGER REFERENCES users(id),
  UNIQUE (section, name_key)
);
-- job_materials gets the item it came from and why it is left out:
ALTER TABLE job_materials ADD COLUMN catalogue_item_id INTEGER REFERENCES joinr_catalogue_items(id);
ALTER TABLE job_materials ADD COLUMN skip_reason TEXT CHECK (skip_reason IN ('person','catalogue'));
```

**Behaviour (Todd, decision 2):**
- A Joinr line whose item is off is still stored (history kept, and switching back on can restore it)
  but with `skip_order = 1, skip_reason = 'catalogue'`. The existing `skip_order` plumbing already keeps
  such lines out of send, problems and the fingerprint.
- Switching an item **off** drops its **not-yet-ordered** lines on every open job, in one transaction:
  unsent material lines get the catalogue skip; lines already sent but still `to_order` also have their
  order line soft-deleted (`lib/orders.js` soft delete, restorable). **Ordered and received lines stay**,
  and so do lines wholly covered from stock (a reservation counts as ordered, as the all-ordered rule
  already treats it). The confirm says how many jobs and lines (owner sees "Not-yet-ordered lines will
  drop off N open jobs; ordered lines stay"). Audited as `catalogue.item` with the line ids touched.
- A future fill (new quote, Update from Joinr, Use revision) applies the switch to new lines.
- The job tab shows only a quiet foot line naming the filtered items (decision 6); the Catalogue filter
  link in it shows for the owner only.
- Switching **on**: see question 1 in the report (default proposed: lines with a catalogue skip come
  back as unsent lines; dropped order lines are not restored by themselves).

**Access (decisions 4 and 5):** owner only. Routes in `routes/catalogue.js` through `defineRoutes`:
`GET /api/catalogue-items`, `PATCH /api/catalogue-items/:id {orderable}`, `POST /api/catalogue-items/bulk`
(section all on / all off). Access value: a new owner-only key `catalogue.admin`, added to
`OWNER_ONLY` in `lib/permissions.js` (the pattern M13 uses for loans/payroll keys), so the admin preset
never gets it and no new access value type is needed. Page `catalogue.html` with `PAGE_ACCESS`
`catalogue.admin`; menu item in the **Admin** menu in `public/shell/shell.js` (`key: "catalogue.admin"`),
so only the owner sees it. Follow `docs/how-to-add-feature-key.md`.

## Part 2: Drawers become ordinary lines, for new quotes only (decision 3)

- `lib/materials.js prefill`: stop setting `skip_order = 1` for Joinr drawer lines **that prefill has not
  yet looked at** (`prefilled_at IS NULL`), so only lines from fills after the release are affected. They
  get a supplier suggestion like any other section (section default on the Users page, else the last
  order); optionally brand / size as a teal suggestion from `drawer_names`.
- `lib/intake.js` (accept and link) and `lib/joinrguard.js useRevision`: stop calling
  `drawers.fillFromJoinr`, so no new drawer grid lines are made. (Use revision on an existing job will
  therefore not refresh its old grid; the old grid line stays as it is.)
- **Existing data untouched:** no migration step on drawers. Old jobs keep their left-out Joinr drawer
  lines and their `order_drawers` grid lines exactly as they are. On the new tab, old left-out lines sit
  in a quiet collapsed "Left out of the order" line under the lanes (with Include, as today); old grid
  order lines have no material line behind them, so they show in **Added by hand**, labelled "Drawer
  grid". Whether they can now be marked ordered is question 2.
- Remove the Drawers block from the job page.
- **Drawer routes:** keep the read routes (`GET /job-records/:id/drawers`, `/drawers/placed*`,
  `/drawers/names`) so old drawer data stays viewable. The write routes (`POST /job-records/:id/drawers`,
  `/drawers/fill`, `PUT /orders/:id/drawers`, `/check`, `/refill`, `/drawers/place`, `/drawers/stock`,
  `/drawers/settings`) lose their last screen with the Drawers block; leave them for the optional tidy-up
  STATUS already lists, unless Todd wants them gone now. No tables are dropped.

## Part 3: the tab, layout B (status lanes)

- Top strip (counts: needs a person, to order, ordered, in, overdue; requested install; Send revision N
  with its reason) and a thin progress bar.
- Four lanes: **Needs a person** (unsent, no supplier or qty; supplier picker on the card); **To order**
  grouped by supplier, each group with **Mark N ordered** (a small inline form: ordered date, expected,
  supplier ref; calls the existing `POST /api/orders/mark-ordered`, which makes the PO); **Ordered**
  grouped by PO, overdue first, with **Receive** for the PO or one line (existing `PATCH /api/orders/:id`);
  **In** (received, or wholly covered from stock).
- Buttons show by key, as today: Mark ordered for `orders.mark_ordered`, Receive for `orders.receive`,
  editing for `jobs.edit` (decision 7). The Joinr revision guard still refuses ordering on a job out of
  step.
- **Added by hand** (decision 8): order lines on the job with no `job_materials.order_id` pointing at
  them (Ordering > Orders "Add items", the job page's old Add a line, old drawer grid lines). A compact
  table: supplier, item, qty, status, PO, expected, added by, and Mark ordered / Receive.
- Foot: "Left out of the order" (collapsed, only when there are any) and the catalogue filter line.
- Goes: the Orders table, the revision progress table, the Drawers block and the second Add a line form.
- Front end: rewrite `jobmaterials.js` / `.css` (`jm-` classes); drop the `orders` section from the tab
  in `jobtabs.js`; reuse `job.js` / `OrderUI` order actions.
- One API addition: `GET .../materials` already returns orderStatus and orderExpected; add PO number,
  ordered / received dates, received by, overdue and the reservation (from `lib/orders.js present`), and
  a `byHand` list of the job's order lines with no material line.
- Print stays black on white (a plain list by lane); Light / Teal via tokens only. No icons, emoji or
  shadows; the lane top rules use the existing status colours (orange, grey, teal, green).

## Size

Catalogue filter: migration 080, one lib + route + page, a fill hook. Drawers: small lib changes and a
no data step. Tab: the biggest piece, front end. Suggest one release (0.2.43) once a layout is
chosen, or two (filter + drawers first, layout second).
