// App settings: key/value rows in app_settings (business details, invoice
// numbering, round-up bookkeeping). See docs/plans/m2-contracts.md section 2.
// Synchronous; safe inside a caller's db.transaction.
const audit = require("./audit");

const DEFAULTS = {
  "business.trading_name": null,
  "business.legal_name": null,
  "business.abn": null,
  "business.address": null,
  "business.phone": null,
  "business.email": null,
  "bank.account_name": null,
  "bank.bsb": null,
  "bank.account_number": null,
  "invoice.terms_text": null,
  // 0.2.49 (docs/plans/invoice-lanes-plan.md): the accounts contact printed on invoices (blank: the business
  // email and phone), PayID, website, the terms reference and the late payment wording. PUT /api/settings {business}.
  "accounts.contact_name": null,
  "accounts.contact_email": null,
  "accounts.contact_phone": null,
  "invoice.payid": null,
  "invoice.website": null,
  "invoice.terms_ref": null,
  "invoice.late_wording": null,
  "invoice.prefix": "CC-",
  "invoice.next_number": "1",
  "invoice.pad": "4",
  "invoice.default_days": "10",
  "roundup.last_run": null,
  // Away from the workshop (lib/remote.js): changed by the owner through PUT /api/remote/settings only.
  "remote.hostname": null,
  "remote.team_domain": null,
  "remote.aud": null,
  "tasks.reminder_last_run": null,
  // Backups (docs/plans/backup-contracts.md section 2): written with {audit: false}, never
  // exposed by /api/settings.
  "backup.seeded_at": null,
  "backup.snapshot_seed_slot": null,
  "backup.copy_seed_slot": null,
  "backup.overdue_alerted_snapshot": null,
  "backup.overdue_alerted_copy": null,
  // The planner reminder sweep's mark (docs/plans/m7-contracts.md section 10), written with
  // {audit: false}.
  "planner.reminder_swept_to": null,
  // Pay runs (docs/plans/m8-contracts.md section 4): read by lib/payroll.js, changed through
  // PUT /api/payruns/settings only (never /api/settings).
  "pay.anchor": "2026-10-05",
  "pay.ordinary_mon_thu_min": "480",
  "pay.ordinary_fri_min": "360",
  "pay.ot_band_min": "120",
  // M11 (docs/plans/m11-contracts.md section 3.3): changed through PUT /api/drawers/settings and
  // PUT /api/paint/settings only (never /api/settings).
  "drawers.supplier.edge": "Finista EDGE",
  "drawers.supplier.dtc": "DTC DragonPro",
  "paint.litres_per_kg": "0.85",
  // M24 (docs/plans/m24-contracts.md section 1): weeks from this Monday to the manufacturing row a
  // job gets at Send to Ordering; 0 = don't place automatically. PUT /api/settings {board}.
  "board.lead_weeks": "2",
  // 0.2.4 (docs/plans/m25-contracts.md section 5): the weekday end-of-shift reminder, Sydney HH:MM
  // (empty is off; Todd 2026-10-27: 16:00). PUT /api/settings {shift}. The last run is {audit: false}.
  "shift.reminder_time": "16:00",
  "shift.reminder_last_run": null,
  // 0.2.5 (docs/plans/m26-contracts.md section 2): the Morning check's Done for today, as JSON
  // {date (the day checked), doneOn (Sydney today), at, by}. Not exposed by /api/settings.
  "board.morning_last_done": null,
  // 0.2.6 (docs/plans/m27-contracts.md section 2): the stock order's count cycle and the Monday the
  // fortnights are counted from (Todd 2026-10-27: Mon 26 Oct 2026). PUT /api/stock/settings only.
  "stock.cycle": "fortnightly",
  "stock.cycle_start": "2026-10-26",
  // 0.2.7 (docs/plans/m28-contracts.md section 3): days between follow-ups of an overdue invoice when
  // neither the invoice nor its client has its own; PUT /api/followup/default only. The 7:00 weekday
  // accounts sweep's last run is {audit: false}.
  "invoices.followup_days_default": "7",
  "accounts.sweep_last_run": null,
  // 0.2.11: the pay-run review ping's last day ({audit: false}).
  "payrun.review_ping_last": null,
  // 0.2.13: the From of invoice emails (Resend; the domain must be verified there). PUT /api/invoice-email/settings only.
  "invoices.email_from": "TH Cabinets Accounts <accounts@thcabinets.com.au>",
  // 0.2.19 (docs/plans/invoice-reminders-plan.md): overdue invoice reminder emails. Changed through
  // PUT /api/invoice-reminders/settings only. mode: off | approval | auto. reminders_on_since is written
  // by the server when the mode leaves Off (the Sydney date that decides which invoices are included);
  // reminders_last_run is {audit: false}. reminder_bcc blank means no BCC; reminder_templates null
  // means the built-in wording.
  "invoices.reminders_mode": "off",
  "invoices.reminder_days": "7,14,30",
  "invoices.reminder_hour": "10",
  "invoices.reminder_bcc": "chloe@thcabinets.com.au",
  "invoices.reminder_templates": null,
  "invoices.reminders_last_run": null,
  "invoices.reminders_on_since": null,
  // 0.2.37 (docs/plans/invoices-tab-plan.md): the company default invoice split (JSON parts, see
  // lib/invoicesplit.js; null = the built-in 10 / 50 / 40), copied onto each NEW job by a trigger
  // (migration 075). PUT /api/invoices/split-default only. split_since is the release date written
  // by migration 075: only parts that became ready on or after it count as held up.
  "invoices.split_default": null,
  "invoices.split_since": null,
  // Job % complete (Todd 2026-12-06; lib/jobprogress.js): the stage table as JSON
  // {stage: {from, to}}; null means the built-in table. GET/PUT /api/settings/progress only.
  "jobs.progress_table": null,
  // 0.2.38 (docs/plans/agents-contracts.md section 3): the department helpers. Changed through
  // PUT /api/agents/settings only. enabled is off until Todd turns it on; the cap is US$ a month
  // (Todd 2026-12-07: 50). cap80_month is the month the 80% bell was sent ({audit: false}).
  "agents.enabled": "0",
  "agents.ordering_enabled": "1",
  "agents.monthly_cap_usd": "50",
  "agents.cap80_month": null,
  // 0.2.41 (docs/plans/agents-digest-plan.md): the Monday the Ordering digest last ran for (the timer
  // only, {audit: false}; seeded on first start so an upgrade never sends a stale digest).
  "agents.digest_last_run": null,
  // 0.2.61 (lib/automessages.js): the switch of each automatic message, "1" or "0", changed by the owner on
  // Settings > Automatic messages only. These are what a message does with nothing stored: as before 0.2.61,
  // except that task reminders and recurring tasks coming due start Off (Todd 2026-12-21).
  "messages.task_reminder": "0",
  "messages.recurring_due": "0",
  "messages.orders_eta": "1",
  "messages.invoice_followup": "1",
  "messages.expiries": "1",
  "messages.shift_reminder": "1",
  "messages.roundup": "1",
  "messages.payrun_review": "1",
  "messages.digest": "1",
  "messages.maintenance_due": "1",
  "messages.maintenance_overdue": "1",
  "messages.job_no_pm": "1",
  "messages.joinr_new": "1",
  "messages.joinr_changed": "1",
  "messages.joinr_invoice": "1",
  "messages.reminders_ready": "1",
  "messages.email_problem": "1",
  "messages.helpers_cap": "1",
  // 0.2.62 (docs/plans/clock-plan.md): Not clocked out ships Off, as every new automatic message does.
  "messages.clock_missed": "0",
  // The Melbourne date the Not clocked out alert last ran for (the timer only, {audit: false}; seeded on
  // first start so an upgrade never sends on its first day).
  "clock.missed_last": null,
  // The Won jobs with no project manager passed over while their message was Off, as JSON ids, so
  // switching it On doesn't send them all ({audit: false}; lib/projectsteps.js ownerSweep).
  "messages.job_no_pm_passed": null,
  // 0.2.57 (docs/plans/photo-approval-plan.md): the local LLM that tags photos. No address is off.
  // PUT /api/photo-approval/settings only.
  "photos.llm_url": null,
  "photos.llm_model": "qwen3.5:9b",
};
const KEYS = Object.keys(DEFAULTS);

function get(db, key) {
  const row = db.prepare("SELECT value FROM app_settings WHERE key = ?").get(key);
  if (row && row.value != null) return row.value;
  return Object.prototype.hasOwnProperty.call(DEFAULTS, key) ? DEFAULTS[key] : null;
}

function getAll(db) {
  const out = { ...DEFAULTS };
  for (const { key, value } of db.prepare("SELECT key, value FROM app_settings").all()) {
    if (value != null) out[key] = value;
  }
  return out;
}

// Upserts one setting. Unknown keys are a programming error, not user input.
// {audit:false} is for bookkeeping writes already covered by another audit row
// (the invoice counter, whose step is recorded by invoice.issue).
function set(db, key, value, req, { audit: auditIt = true } = {}) {
  if (!Object.prototype.hasOwnProperty.call(DEFAULTS, key)) {
    throw new Error(`Unknown setting key: ${key}`);
  }
  const before = get(db, key);
  const v = value == null ? null : String(value);
  db.prepare(
    `INSERT INTO app_settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at,
       updated_by = excluded.updated_by`
  ).run(key, v, new Date().toISOString(), (req && req.user && req.user.id) || null);
  if (auditIt && !key.startsWith("roundup.") && before !== v) {
    audit.log(req, {
      action: "settings.update",
      entityType: "settings",
      entityId: key,
      before: { value: before },
      after: { value: v },
    });
  }
}

function business(db) {
  const s = getAll(db);
  return {
    tradingName: s["business.trading_name"],
    legalName: s["business.legal_name"],
    abn: s["business.abn"],
    address: s["business.address"],
    phone: s["business.phone"],
    email: s["business.email"],
    bankAccountName: s["bank.account_name"],
    bsb: s["bank.bsb"],
    accountNumber: s["bank.account_number"],
    termsText: s["invoice.terms_text"],
    // 0.2.49: as typed (the settings form edits these) ...
    contactName: s["accounts.contact_name"],
    contactEmail: s["accounts.contact_email"],
    contactPhone: s["accounts.contact_phone"],
    payId: s["invoice.payid"],
    website: s["invoice.website"],
    termsRef: s["invoice.terms_ref"],
    lateWording: s["invoice.late_wording"],
    // ... and the accounts contact an invoice prints: the business email and phone when none is set.
    accountsName: s["accounts.contact_name"],
    accountsEmail: s["accounts.contact_email"] || s["business.email"],
    accountsPhone: s["accounts.contact_phone"] || s["business.phone"],
  };
}

function businessReady(db) {
  const b = business(db);
  return !!((b.tradingName || b.legalName) && b.abn && b.address);
}

module.exports = { KEYS, DEFAULTS, get, getAll, set, business, businessReady };
