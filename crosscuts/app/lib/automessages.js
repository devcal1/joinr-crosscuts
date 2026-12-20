// Settings > Automatic messages (0.2.61, docs/plans/simplify-plan.md piece 8; Todd 2026-12-20: "I want to
// control every 'automated' message that comes from Crosscuts"). Every message Crosscuts sends by itself is
// listed here, with who gets it, when, and the On/Off switch each sender checks at the moment it would send:
//   - Off sends nothing and queues nothing. The sender still keeps its own record (the day, the week or the
//     item) as if it had sent, so switching On again carries on from there and never sends a backlog.
//   - A person pressing something (Run round-up now, Send digest now, a run route) is not automatic, so
//     the senders skip this check then.
//   - Only the owner may change a switch (routes/settings.js); each change is audited.
//   - Reminders to clients are NOT switched here: they keep their own mode (lib/invoicereminders.js), which
//     this file only reads. Backup failures have no switch.
// A new sender that runs without a person needs a line here and a check of allowed().
const settings = require("./settings");
const audit = require("./audit");
const { HttpError, bad, notFound } = require("./httperror");

// Where a switch is stored, "1" or "0". The value with nothing stored is in lib/settings.js DEFAULTS.
const keyOf = (id) => `messages.${id}`;

const SWITCHES = [
  { id: "task_reminder", name: "Task reminder", who: "Anyone with a task due today or overdue", when: "Weekdays 7:00 am", note: "Tasks and the dashboard show the same tasks." },
  { id: "recurring_due", name: "Recurring task comes due", who: "The person or department named", when: "When the task appears", note: "The task itself is still made when this is Off." },
  { id: "orders_eta", name: "Orders with no date, or late", who: "Order managers", when: "Weekdays 7:00 am" },
  { id: "invoice_followup", name: "Invoices needing follow-up", who: "Invoice editors", when: "Weekdays 7:00 am" },
  { id: "expiries", name: "Expiring: vehicles, qualifications, documents", who: "Invoice editors (vehicles), admins, the person who uploaded the document", when: "From 7:00 am, 30 days before; vehicles and qualifications again at 7 days" },
  { id: "shift_reminder", name: "End-of-shift report reminder", who: "Workshop people on an install who haven't sent their report", when: "Weekdays, at the time set here" },
  { id: "roundup", name: "Invoice round-up", who: "Invoice editors", when: "Friday noon" },
  { id: "payrun_review", name: "Review the pay run", who: "Admins", when: "2:00 pm, last Friday of the fortnight" },
  { id: "digest", name: "Monday Ordering digest", who: "Order managers, and the Ordering channel", when: "Monday 7:00 am" },
  { id: "maintenance_due", name: "Maintenance comes due", who: "The Workshop team", when: "When the item's task appears", note: "The item still shows on Workshop > Maintenance when this is Off." },
  { id: "maintenance_overdue", name: "Maintenance overdue", who: "Admins", when: "7 days after the due date, then once a week" },
  { id: "job_no_pm", name: "New job has no project manager", who: "Project staff and admins", when: "When a won job has nobody, from Joinr or moved to Won here" },
  { id: "joinr_new", name: "New from Joinr", who: "The Projects team", when: "When the Joinr pull makes or links a job, or needs a person to choose one", note: "The job and the team's task are still made when this is Off." },
  { id: "joinr_changed", name: "Joinr: quote changed, job out of step, drawers not read", who: "Project staff, the job's project manager, order managers, admins", when: "When the Joinr pull finds one", note: "Ordering and invoicing still stop on an out-of-step job when this is Off." },
  { id: "joinr_invoice", name: "Invoice ready on a job from Joinr", who: "Invoice editors, and people who set job values", when: "When the Joinr pull makes or links a job whose deposit is ready", note: "The invoice still shows on Accounts > Invoices when this is Off." },
  { id: "reminders_ready", name: "Client reminders ready to approve", who: "Invoice editors", when: "Weekdays, only while overdue reminders are Ready for approval" },
  { id: "email_problem", name: "Invoice or reminder email bounced or failed", who: "Invoice editors", when: "When the delivery check or an automatic reminder finds one", note: "The invoice still says so when this is Off." },
  { id: "helpers_cap", name: "Department helpers near the monthly cap", who: "Admins", when: "Once a month, at 80% of the cap" },
  { id: "clock_missed", name: "Not clocked out", who: "Anyone who sees pay runs (Accounts)", when: "Weekdays 9:00 am, for the last weekday", note: "The day still says Check on the pay run when this is Off." },
];
const BY_ID = new Map(SWITCHES.map((s) => [s.id, s]));

// May this message go now? Read from the database each time, so a change counts straight away.
function allowed(db, id) {
  if (!BY_ID.has(id)) throw new Error(`Unknown automatic message: ${id}`);
  return settings.get(db, keyOf(id)) === "1";
}

// For a sender that a person or the system can set off: a person's own action always tells people.
function allowedFor(db, id, req) {
  return !!(req && req.user) || allowed(db, id);
}

// What Settings > Automatic messages shows. `canSwitch`: the reader is the owner.
function list(db, user) {
  const time = settings.get(db, "shift.reminder_time") || "";
  const helpersOn = settings.get(db, "agents.enabled") === "1" && settings.get(db, "agents.ordering_enabled") === "1";
  const mode = settings.get(db, "invoices.reminders_mode");
  return {
    canSwitch: !!(user && user.isOwner),
    messages: SWITCHES.map((s) => {
      const on = allowed(db, s.id);
      const out = { id: s.id, name: s.name, who: s.who, when: s.when, note: s.note || "", on, held: "" };
      // On, but something else stops it: said beside the switch.
      if (s.id === "shift_reminder") {
        out.time = time;
        if (!time) out.held = "No time is set, so nothing is sent";
      }
      if (s.id === "digest" && !helpersOn) out.held = "The helpers are off, so nothing is sent";
      return out;
    }),
    // Read only: changed on Accounts > Invoices > Payments and overdue by the people who may change it there.
    clientReminders: { mode: ["approval", "auto"].includes(mode) ? mode : "off" },
    recurringActive: Number(db.prepare("SELECT COUNT(*) AS n FROM recurring_tasks WHERE deleted_at IS NULL AND active = 1 AND COALESCE(kind, '') <> 'maintenance'").get().n),
  };
}

// The owner's switch. {on: true | false}.
function setSwitch(db, req, id, body) {
  if (!(req.user && req.user.isOwner)) throw new HttpError(403, "Only the owner can switch an automatic message on or off");
  const s = BY_ID.get(id);
  if (!s) throw notFound();
  if (!body || typeof body !== "object" || Array.isArray(body) || typeof body.on !== "boolean") throw bad("on must be true or false");
  if (body.on && id === "shift_reminder" && !settings.get(db, "shift.reminder_time")) throw new HttpError(409, "Set a time for the reminder first");
  db.transaction(() => {
    const before = allowed(db, id);
    if (before === body.on) return;
    settings.set(db, keyOf(id), body.on ? "1" : "0", req, { audit: false });
    audit.log(req, { action: body.on ? "auto_message.on" : "auto_message.off", entityType: "settings", entityId: keyOf(id), before: { name: s.name, on: before }, after: { name: s.name, on: body.on } });
  })();
}

module.exports = { SWITCHES, allowed, allowedFor, list, setSwitch };
