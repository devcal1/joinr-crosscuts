# Supplier accounts: Monthly suppliers (built 2026-12-18, unreleased)

Todd chose option A of `review/supplier-defaults/` and answered its questions one at a time (`decisions.md`, "2026-12-18: board jobs, money to the cent, Default suppliers"). Built screens: `review/supplier-defaults/built-month.png` and `built-monthly.png`. One additive migration, **087** (`supplier_statements.one_off`). All paths under `crosscuts/app/`.

## The three words

- **On the monthly list:** a supplier that isn't archived (`suppliers.archived_from` null). It is listed in every month from its `from_period` on. Monthly suppliers (top right) shows and changes this list, A to Z.
- **Not on the list:** an archived supplier (the old Archive) or a one-off supplier. It stays listed only in the months it was listed before, or that hold a line for it.
- **One-off:** a line added to one month with **Add to <month>** for a supplier not on the list that month. It is a saved Waiting line with `one_off = 1`; the page tags it ONE-OFF while its supplier isn't on the list for that month. A new name typed there makes a supplier archived from its own month (`from_period = archived_from`), so that line is all that lists it.

Nothing else changed in who is listed in a month (`m9-contracts.md` section 7.1): every supplier with a line for it, plus every supplier on the list in that month, less any taken off it (`supplier_month_removed`, migration 052).

## Rules

- **A list change applies from the current month on.** Add (or Add to list for one not on it) sets `from_period` to the current month, Remove sets `archived_from` to it: the old create, archive and restore, so earlier months keep exactly what they listed. A month that already has a saved line for a removed supplier keeps it. Rename changes the name everywhere, past months included. The dialog keeps changes until **Save**, which sends them together (`POST /api/suppliers/monthly`, one transaction; each change audited as `supplier.create` or `supplier.update`).
- **Add to <month>** (`POST /api/suppliers/months/:period`, `{supplierId}` or `{name}`): a supplier taken off that month comes back as it was (this is also the Undo); one not listed gets a one-off Waiting line; one already listed is a 409. Audit `supplier_statement.add`.
- **Remove from <month>** (`DELETE /api/suppliers/months/:period/:supplierId`, was "Delete from this month"): any line. A line ticked Paid is admins only (`users.admin`, else 403; Todd 2026-12-18) and is refused (409 `{paid: true}`) without `?confirm=paid`; the page warns first that its payment leaves that month's total too. The status line then offers **Undo**.
- **Months not started** (after the current month): the list shows the monthly list as it is now; Left to pay says **Not started**, nothing counts as missing and unsaved lines are quiet. The month's `started` is false.
- **Make a supplier account** on an individual invoice: the new supplier goes on the monthly list from the invoice's month or the current month, whichever is later; the invoice moves into its own month's line, a one-off when that month is before the current one.
- **Upgrade:** migration 087 only adds the column (0 for every row), so every month looks as it did.

## Not built

Up and Down and numbered order (months stay A to Z). The old Suppliers list at the foot of the page (Add supplier, Rename, Archive, Show archived, Restore) is replaced by Monthly suppliers; a short pointer stays there. `POST /api/suppliers` and `PATCH /api/suppliers/:id` are kept as they were.
