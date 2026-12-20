// The 7:00 weekday accounts sweep (0.2.7, docs/plans/m28-contracts.md sections 1 and 3):
// - rego and insurance bells to invoices.edit holders, 30 and 7 days before expiry (lib/vehicles.js);
// - qualification expiry bells to users.admin holders, 30 and 7 days before expiry (lib/employees.js, 0.2.28);
// - Admin > Documents expiry bells to the uploader and the admins, once per expiry date (lib/documents.js, 0.2.48);
// - one "N invoices need follow-up" bell to invoices.edit holders when any overdue invoice has had no
//   contact within its own interval.
// Checked every minute; runs once a weekday from 7:00 Sydney (ACCOUNTS_SWEEP_DISABLED=1 turns it off).
const settings = require("./settings");
const notify = require("./notify");
const vehicles = require("./vehicles");
const employees = require("./employees");
const followup = require("./followup");
const documents = require("./documents");
const automessages = require("./automessages");
const { sydneyParts, sydneyToday } = require("./time");

const HOUR = 7;
const LAST = "accounts.sweep_last_run";
const CHECK_MS = 60 * 1000;

function due(now, lastRun) {
  const p = sydneyParts(now);
  if (p.weekday < 1 || p.weekday > 5 || p.hour < HOUR) return null;
  return p.date === lastRun ? null : p.date;
}

// {force, today, now}. Without force it obeys due() and records the day.
function run(db, { force = false, today, now = new Date() } = {}) {
  const day = today || sydneyToday(now);
  if (!force) {
    if (!due(now, settings.get(db, LAST))) return { date: day, ran: false, vehicleBells: 0, employeeBells: 0, documentBells: 0, followUp: 0, belled: 0 };
    settings.set(db, LAST, day, null, { audit: false });
  }
  // 0.2.61: the switches on Settings > Automatic messages. force is a person asking, so it always sends. An
  // expiry passed while its message is Off is marked as told without a bell, so none of them comes later.
  const expiries = { send: force || automessages.allowed(db, "expiries") };
  const vehicleBells = vehicles.bellExpiries(db, day, expiries);
  const employeeBells = employees.bellExpiries(db, day, expiries);
  const documentBells = documents.bellExpiries(db, day, expiries);
  const n = followup.needingFollowUp(db, day).length;
  let belled = 0;
  if (n > 0 && (force || automessages.allowed(db, "invoice_followup"))) {
    belled = notify.toKey(db, "invoices.edit", {
      kind: "invoice.followup",
      title: `${n} ${n === 1 ? "invoice needs" : "invoices need"} follow-up`,
      body: "Overdue with no contact within the follow-up interval.",
      link: "/accounts.html?view=overdue",
    });
  }
  return { date: day, ran: true, vehicleBells, employeeBells, documentBells, followUp: n, belled };
}

let started = false;
function start(db) {
  if (process.env.ACCOUNTS_SWEEP_DISABLED === "1" || started) return;
  started = true;
  try {
    // A fresh install or an upgrade doesn't sweep on the day it starts (as the task reminder).
    if (settings.get(db, LAST) == null) settings.set(db, LAST, sydneyToday(), null, { audit: false });
  } catch (e) {
    console.error("[accounts] seeding the sweep's last run failed:", e && e.message ? e.message : e);
  }
  // Document expiry bells are idempotent (one per document and expiry date), so they also run at boot
  // and on every day from 7:00 Sydney, weekends included.
  const docBells = (now = new Date(), atBoot = false) => {
    try {
      if (!atBoot && sydneyParts(now).hour < HOUR) return;
      const n = documents.bellExpiries(db, sydneyToday(now), { send: automessages.allowed(db, "expiries") });
      if (n) console.log(`[documents] ${n} expiry bell(s)`);
    } catch (e) {
      console.error("[documents] expiry check failed:", e && e.message ? e.message : e);
    }
  };
  docBells(new Date(), true);
  const timer = setInterval(() => {
    docBells();
    try {
      const out = run(db);
      if (out.ran) console.log(`[accounts] sweep for ${out.date}: ${out.vehicleBells} vehicle bell(s), ${out.employeeBells} qualification bell(s), ${out.followUp} to follow up`);
    } catch (e) {
      console.error("[accounts] sweep failed:", e && e.message ? e.message : e);
    }
  }, CHECK_MS);
  timer.unref();
}

module.exports = { due, run, start };
