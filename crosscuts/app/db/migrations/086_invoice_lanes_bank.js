// 086_invoice_lanes_bank: invoice lanes, bank payments and MYOB catch-up (docs/plans/invoice-lanes-plan.md).
// Additive only. (1) bank_payments and bank_allocations: a typed bank payment and how it is spread over
// invoices. (2) invoices.origin ('crosscuts' | 'myob'), client_po, quote_description (frozen at issue);
// jobs.client_po, no_invoice_at, no_invoice_by. (3) A one-off data fix Todd approved 2026-12-16: deposit,
// progress and final invoices stuck at 'pending' on a job that has a value become 'due' (became_due_date
// set to today in Sydney when empty). Nothing else is touched. One audit row each.
// The runner has written its VACUUM INTO backup and wraps up(db) in a transaction. Never require app code here.

function up(db) {
  db.exec(`
    CREATE TABLE bank_payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      paid_date TEXT NOT NULL,
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      reference TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open','matched','not_client')),
      removed_at TEXT,
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE INDEX idx_bank_payments_state ON bank_payments(state, paid_date);

    CREATE TABLE bank_allocations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      payment_id INTEGER NOT NULL REFERENCES bank_payments(id),
      invoice_id INTEGER NOT NULL REFERENCES invoices(id),
      cents INTEGER NOT NULL CHECK (cents > 0),
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      UNIQUE (payment_id, invoice_id)
    );
    CREATE INDEX idx_bank_allocations_invoice ON bank_allocations(invoice_id);

    ALTER TABLE invoices ADD COLUMN origin TEXT NOT NULL DEFAULT 'crosscuts' CHECK (origin IN ('crosscuts','myob'));
    ALTER TABLE invoices ADD COLUMN client_po TEXT;
    ALTER TABLE invoices ADD COLUMN quote_description TEXT;
    ALTER TABLE jobs ADD COLUMN client_po TEXT;
    ALTER TABLE jobs ADD COLUMN no_invoice_at TEXT;
    ALTER TABLE jobs ADD COLUMN no_invoice_by INTEGER REFERENCES users(id);
  `);

  // Today in Sydney (the migration may not require app code).
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const now = new Date().toISOString();
  const stuck = db
    .prepare(
      `SELECT i.id, i.kind, i.job_id, i.became_due_date FROM invoices i JOIN jobs j ON j.id = i.job_id
        WHERE i.status = 'pending' AND i.kind IN ('deposit','progress','final') AND j.value_cents IS NOT NULL ORDER BY i.id`
    )
    .all();
  const set = db.prepare("UPDATE invoices SET status = 'due', became_due_date = ?, updated_at = ? WHERE id = ? AND status = 'pending'");
  const log = db.prepare(
    `INSERT INTO audit_log (actor_user_id, actor_label, action, entity_type, entity_id, before_json, after_json)
     VALUES (NULL, 'migration 086', 'invoice.due', 'invoice', ?, ?, ?)`
  );
  for (const r of stuck) {
    const became = r.became_due_date || today;
    set.run(became, now, r.id);
    log.run(String(r.id), JSON.stringify({ status: "pending" }), JSON.stringify({ jobId: r.job_id, kind: r.kind, status: "due", becameDueDate: became, reason: "job has a value" }));
  }
  console.log(`[migrate] 086: ${stuck.length} stuck invoice(s) made due`);
}

module.exports = { up };
