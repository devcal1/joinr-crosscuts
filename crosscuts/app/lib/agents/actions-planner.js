// The helper's Planner actions (Release 1.2, Todd 2026-12-08; docs/plans/agents-contracts.md section
// 14). The same machinery as the Ordering and Projects kinds in actions.js: the model proposes, the
// person confirms the card, and confirm runs the SAME lib/planner/events.js function the Planner page
// uses, as that person, audited "via Ordering helper".
//
// Specific to the person: a booking goes on their Personal layer unless they name a layer they may post
// to, and a change or cancel only reaches an event they could change on the Planner page
// (layers.canSee / canEdit). Planner cards are never suggestions to Todd (`suggest: false`): without
// planner.edit the helper is not offered them at all.
//
// A "doomed card is never shown": propose checks everything by running the real events function inside
// a transaction that is always rolled back (dryRun), so the 400s, the 403s and the occurrence checks
// are the planner's own. Nothing is kept: not the row, not its audit entry.
//
// Exported as a function of actions.js's small helpers so the two files share them without a cycle.
const crypto = require("crypto");
const events = require("../planner/events");
const layers = require("../planner/layers");
const { parseDateUTC } = require("../time");

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const VIEW = ["planner.view", "planner.edit"];
const KEYS = ["planner.edit"];
const SCOPES = ["one", "later", "all"];
const REPEATS = ["none", "weekly", "fortnightly", "monthly", "annually", "custom"];
const REMINDER_VALUES = [...events.REMINDERS_TIMED, ...events.REMINDERS_ALL_DAY];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

class Rollback extends Error {}

// Runs fn inside a transaction that is always rolled back; returns what fn returned. A throw from fn
// (the planner's own refusal) rolls back and passes through.
function dryRun(db, fn) {
  let out;
  try {
    db.transaction(() => {
      out = fn();
      throw new Rollback();
    })();
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  return out;
}

const layerName = (id) => layers.LABELS[id] || id;
const reminderName = (r) => (r ? events.REMINDER_LABELS[r] || r : "none");
const dayName = (d) => {
  const t = parseDateUTC(d);
  return Number.isNaN(t.getTime()) ? d : `${DAYS[t.getUTCDay()]} ${d}`;
};

module.exports = function plannerKinds(h) {
  const { int, text, date, hash, bad, obj } = h;

  function realDate(v, name, required) {
    const d = date(v, name);
    if (!d) {
      if (required) throw bad(`${name} is required (YYYY-MM-DD)`);
      return undefined;
    }
    if (Number.isNaN(parseDateUTC(d).getTime()) || parseDateUTC(d).toISOString().slice(0, 10) !== d) throw bad(`${name} must be a real date`);
    return d;
  }

  function timeOf(v, name) {
    if (v === undefined || v === null || v === "") return undefined;
    if (typeof v !== "string" || !TIME.test(v)) throw bad(`${name} must be HH:MM (24 hour)`);
    return v;
  }

  function reminderOf(v, { allowClear = false } = {}) {
    if (v === undefined || v === null) return undefined;
    if (v === "" && allowClear) return "";
    if (typeof v !== "string" || !REMINDER_VALUES.includes(v)) {
      throw bad(`reminder must be one of ${REMINDER_VALUES.join(", ")}${allowClear ? ' (or "" to clear it)' : ""}`);
    }
    return v;
  }

  // The series the person can see and change, as the Planner page would show it.
  function mySeries(db, req, id) {
    let s;
    try {
      s = events.getSeries(db, req.user, id);
    } catch (e) {
      if (e && e.status === 404) throw bad(`There is no planner event ${id} that you can see`);
      throw e;
    }
    if (!s.canEdit) throw bad("You can't change that event on the Planner either");
    return s;
  }

  // The occurrence as the person sees it (its own title, time and so on), or null.
  function occurrenceOf(db, req, s, occ) {
    if (!occ) return null;
    const list = events.listOccurrences(db, req.user, { from: occ, to: occ, layers: [s.layer] }) || [];
    return list.find((i) => i.eventId === s.id && i.occurrence === occ) || null;
  }

  // The state a card depends on: the series' updated_at (every write to it or to its exceptions
  // moves it) and the occurrence's exception row. Read by SQL so confirm can recompute it with no
  // request: confirm re-checks the rights itself, inside events.update / remove.
  function seriesFp(db, id, occurrence) {
    const r = db.prepare("SELECT updated_at FROM planner_events WHERE id = ? AND removed_at IS NULL").get(id);
    if (!r) throw bad("That event is gone");
    const ex = occurrence
      ? db.prepare("SELECT cancelled, updated_at FROM planner_exceptions WHERE event_id = ? AND occurrence_date = ?").get(id, occurrence) || null
      : null;
    return hash(["planner", id, r.updated_at, occurrence || null, ex ? [ex.cancelled, ex.updated_at] : null]);
  }

  const whenText = (i) => {
    const span = i.end && i.end !== i.start ? ` to ${dayName(i.end)}` : "";
    const times = i.allDay ? ", all day" : `, ${i.startTime} to ${i.endTime}`;
    return `${dayName(i.start)}${span}${times}`;
  };

  function repeatText(c) {
    if (!c.repeat || c.repeat === "none") return null;
    const rule =
      c.repeat === "custom"
        ? `every ${c.repeatEvery} ${c.repeatUnit}${c.repeatEvery === 1 ? "" : "s"}`
        : { weekly: "weekly", fortnightly: "fortnightly", monthly: "monthly", annually: "every year" }[c.repeat] || c.repeat;
    return `Repeats ${rule}${c.repeatUntil ? `, until ${c.repeatUntil}` : ""}`;
  }

  // The cancel / change input shape shared by the two: scope and occurrence.
  function scopeOf(s, i) {
    const repeating = s.repeat !== "none";
    if (!repeating) return { repeating, scope: undefined, occurrence: undefined, whole: true };
    if (!SCOPES.includes(i.scope)) throw bad("This event repeats: scope must be one, later or all (and an occurrence date for one or later)");
    let occurrence;
    if (i.scope !== "all") occurrence = realDate(i.occurrence, "occurrence", true);
    // "This and all later" from the first occurrence is the whole series (events.guard does the same).
    const whole = i.scope === "all" || (i.scope === "later" && occurrence === s.startDate);
    return { repeating, scope: i.scope, occurrence: i.scope === "all" ? undefined : occurrence, whole };
  }

  function scopeLine(sc, occ) {
    if (!sc.repeating) return null;
    if (sc.scope === "one") return `Only the ${dayName(sc.occurrence)} occurrence`;
    if (sc.whole) return "Every occurrence of the repeating event";
    return `The ${dayName(sc.occurrence)} occurrence and all later ones`;
  }

  return {
    book_planner_event: {
      title: "Planner booking",
      keys: KEYS,
      view: VIEW,
      typed: false,
      suggest: false,
      description:
        "Propose booking one event (or reminder) on the person's own Planner. It goes on their Personal layer (only they can see it) unless they name another layer they can post to. Give title, startDate (YYYY-MM-DD), and either startTime and endTime (HH:MM, 24 hour, same day) or allDay true (endDate for a multi-day all-day event). reminder (timed: start, min15, hour1, day1; all-day: morning, day_before) rings the person's own bell; remindLayer true also reminds everyone on a shared layer. Repeats: repeat weekly, fortnightly, monthly, annually or custom (repeatEvery and repeatUnit day, week, month or year), with repeatUntil. 'Remind me at X to do Y' with no event: make a short Personal timed event at X (15 minutes, so endTime is startTime plus 15) titled Y, with reminder start. Never book for someone else: the helper can only book on the person's own Planner.",
      input_schema: obj(
        {
          title: { type: "string" },
          startDate: { type: "string", description: "YYYY-MM-DD" },
          endDate: { type: "string", description: "YYYY-MM-DD, all-day events only" },
          allDay: { type: "boolean" },
          startTime: { type: "string", description: "HH:MM, 24 hour" },
          endTime: { type: "string", description: "HH:MM, 24 hour, after startTime; default one hour" },
          notes: { type: "string" },
          jobId: { type: "integer" },
          reminder: { type: "string", enum: REMINDER_VALUES },
          remindLayer: { type: "boolean" },
          layer: { type: "string", enum: layers.LAYERS, description: "Default personal" },
          repeat: { type: "string", enum: REPEATS },
          repeatEvery: { type: "integer" },
          repeatUnit: { type: "string", enum: ["day", "week", "month", "year"] },
          repeatUntil: { type: "string", description: "YYYY-MM-DD" },
        },
        ["title", "startDate"]
      ),
      prepare(db, i, req) {
        const layer = i.layer === undefined || i.layer === null || i.layer === "" ? "personal" : i.layer;
        const postable = layers.postableLayers(req.user);
        if (!layers.LAYERS.includes(layer)) throw bad(`layer must be one of ${layers.LAYERS.join(", ")}`);
        if (!postable.includes(layer)) {
          throw bad(`This person can't post to the ${layerName(layer)} layer. They can post to: ${postable.map(layerName).join(", ") || "none"}`);
        }
        const startTime = timeOf(i.startTime, "startTime");
        const endTime = timeOf(i.endTime, "endTime");
        let allDay;
        if (i.allDay === true) allDay = true;
        else if (i.allDay === false || startTime) allDay = false;
        else throw bad("Give startTime (and endTime), or allDay true");
        const body = {
          title: text(i.title, "title", { max: events.TITLE_MAX, required: true }),
          layer,
          allDay,
          startDate: realDate(i.startDate, "startDate", true),
        };
        const endDate = realDate(i.endDate, "endDate");
        if (endDate) body.endDate = endDate;
        if (allDay) {
          if (startTime || endTime) throw bad("An all-day event has no times");
        } else {
          if (!startTime) throw bad("startTime is required for a timed event");
          body.startTime = startTime;
          if (endTime) body.endTime = endTime;
        }
        const notes = text(i.notes, "notes", { max: events.NOTES_MAX });
        if (notes) body.notes = notes;
        if (i.jobId !== undefined && i.jobId !== null) body.jobId = int(i.jobId, "jobId");
        const reminder = reminderOf(i.reminder);
        if (reminder) body.reminder = reminder;
        if (i.remindLayer !== undefined && i.remindLayer !== null) {
          if (typeof i.remindLayer !== "boolean") throw bad("remindLayer must be true or false");
          body.remindLayer = i.remindLayer;
        }
        if (i.repeat !== undefined && i.repeat !== null && i.repeat !== "none") {
          if (!REPEATS.includes(i.repeat)) throw bad(`repeat must be one of ${REPEATS.join(", ")}`);
          body.repeat = i.repeat;
          if (i.repeatEvery !== undefined && i.repeatEvery !== null) body.repeatEvery = int(i.repeatEvery, "repeatEvery");
          if (i.repeatUnit) body.repeatUnit = i.repeatUnit;
          const until = realDate(i.repeatUntil, "repeatUntil");
          if (until) body.repeatUntil = until;
        }
        // The planner's own checks, on the real function, kept for nothing.
        const s = dryRun(db, () => events.create(db, req, body));
        const lines = [s.title, whenText({ start: s.startDate, end: s.endDate, allDay: s.allDay, startTime: s.startTime, endTime: s.endTime })];
        const changes = [
          `On the ${layerName(s.layer)} layer${s.layer === "personal" ? " (only you can see it)" : ""}`,
          s.reminder ? `Reminder: ${reminderName(s.reminder)}${s.remindLayer ? ", also for everyone on the layer" : ", to you"}` : "No reminder",
        ];
        const rep = repeatText(s);
        if (rep) changes.push(rep);
        if (s.notes) changes.push(`Notes: ${s.notes}`);
        const preview = { lines, changes };
        if (s.job) {
          preview.job = s.job.name;
          preview.jobId = s.job.id;
        }
        return { payload: body, fingerprint: null, preview };
      },
      run(db, req, p) {
        const s = events.create(db, req, p);
        return { planner: { id: s.id, date: s.startDate } };
      },
    },

    cancel_planner_event: {
      title: "Cancel planner event",
      keys: KEYS,
      view: VIEW,
      typed: false,
      suggest: false,
      description:
        "Propose cancelling an event on the person's Planner (eventId and dates from my_planner). Only events they can change themselves. For a repeating event give scope: one (just that date), later (that date and all after) or all, and the occurrence date (YYYY-MM-DD) for one or later. Cancelling a whole repeating event (all, or later from its first date) needs the person to type CONFIRM; a single event or one occurrence does not. Automatic items (installs, leave, tasks) can't be cancelled here.",
      input_schema: obj(
        {
          eventId: { type: "integer" },
          scope: { type: "string", enum: SCOPES },
          occurrence: { type: "string", description: "YYYY-MM-DD, for scope one or later" },
        },
        ["eventId"]
      ),
      prepare(db, i, req) {
        const s = mySeries(db, req, int(i.eventId, "eventId"));
        const sc = scopeOf(s, i);
        const updatedAt = s.updatedAt;
        dryRun(db, () => events.remove(db, req, s.id, { scope: sc.scope, occurrence: sc.occurrence, updatedAt }));
        const occ = sc.repeating && sc.scope !== "all" ? occurrenceOf(db, req, s, sc.occurrence) : null;
        const shown = occ || { title: s.title, start: s.startDate, end: s.endDate, allDay: s.allDay, startTime: s.startTime, endTime: s.endTime };
        const typed = sc.repeating && sc.whole;
        const changes = [`On the ${layerName(s.layer)} layer`];
        const sl = scopeLine(sc);
        if (sl) changes.unshift(sl);
        if (s.reminder) changes.push("Its reminder goes with it.");
        const preview = {
          lines: [shown.title, whenText(shown)],
          changes,
        };
        if (typed) preview.warning = "This cancels the whole repeating event and can't be undone from here.";
        return {
          payload: { eventId: s.id, scope: sc.scope, occurrence: sc.occurrence, updatedAt },
          fingerprint: seriesFp(db, s.id, sc.occurrence),
          typed,
          preview,
        };
      },
      refingerprint(db, p) {
        return seriesFp(db, p.eventId, p.occurrence);
      },
      run(db, req, p) {
        events.remove(db, req, p.eventId, { scope: p.scope, occurrence: p.occurrence, updatedAt: p.updatedAt });
        return { planner: { id: p.eventId, date: p.occurrence } };
      },
    },

    change_planner_event: {
      title: "Change planner event",
      keys: KEYS,
      view: VIEW,
      typed: false,
      suggest: false,
      description:
        "Propose changing an event on the person's Planner (eventId and dates from my_planner): any of title, startDate, endDate, startTime, endTime (HH:MM), notes, reminder (or \"\" to clear it), remindLayer. Only events they can change themselves. For a repeating event give scope: one (just that date: title, notes, dates and times only), later (that date and all after) or all, and the occurrence date for one or later; a reminder change needs later or all. Automatic items can't be changed here.",
      input_schema: obj(
        {
          eventId: { type: "integer" },
          scope: { type: "string", enum: SCOPES },
          occurrence: { type: "string", description: "YYYY-MM-DD, for scope one or later" },
          title: { type: "string" },
          startDate: { type: "string", description: "YYYY-MM-DD" },
          endDate: { type: "string", description: "YYYY-MM-DD" },
          startTime: { type: "string", description: "HH:MM, 24 hour" },
          endTime: { type: "string", description: "HH:MM, 24 hour" },
          notes: { type: "string" },
          reminder: { type: "string", description: `One of ${REMINDER_VALUES.join(", ")}, or "" to clear` },
          remindLayer: { type: "boolean" },
        },
        ["eventId"]
      ),
      prepare(db, i, req) {
        const s = mySeries(db, req, int(i.eventId, "eventId"));
        const sc = scopeOf(s, i);
        const b = { updatedAt: s.updatedAt };
        if (sc.scope) b.scope = sc.scope;
        if (sc.occurrence) b.occurrence = sc.occurrence;
        const asked = {};
        if (i.title !== undefined) asked.title = text(i.title, "title", { max: events.TITLE_MAX, required: true });
        if (i.notes !== undefined) asked.notes = text(i.notes, "notes", { max: events.NOTES_MAX }) || "";
        const sd = realDate(i.startDate, "startDate");
        if (sd) asked.startDate = sd;
        const ed = realDate(i.endDate, "endDate");
        if (ed) asked.endDate = ed;
        const st = timeOf(i.startTime, "startTime");
        if (st) asked.startTime = st;
        const et = timeOf(i.endTime, "endTime");
        if (et) asked.endTime = et;
        const rem = reminderOf(i.reminder, { allowClear: true });
        if (rem !== undefined) asked.reminder = rem;
        if (i.remindLayer !== undefined && i.remindLayer !== null) {
          if (typeof i.remindLayer !== "boolean") throw bad("remindLayer must be true or false");
          asked.remindLayer = i.remindLayer;
        }
        if (Object.keys(asked).length === 0) throw bad("Say what to change: title, dates, times, notes or reminder");
        Object.assign(b, asked);

        // What it is now (the occurrence's own values for one or later), to show before -> after and to
        // refuse a change that changes nothing.
        const occ = sc.repeating && sc.scope !== "all" ? occurrenceOf(db, req, s, sc.occurrence) : null;
        const now = occ
          ? { title: occ.title, notes: occ.notes || "", startDate: occ.start, endDate: occ.end, startTime: occ.startTime, endTime: occ.endTime, reminder: s.reminder || "", remindLayer: !!s.remindLayer }
          : { title: s.title, notes: s.notes || "", startDate: s.startDate, endDate: s.endDate, startTime: s.startTime, endTime: s.endTime, reminder: s.reminder || "", remindLayer: !!s.remindLayer };
        const label = { title: "Title", notes: "Notes", startDate: "Start date", endDate: "End date", startTime: "Start time", endTime: "End time", reminder: "Reminder", remindLayer: "Remind everyone on the layer" };
        const show = (k, v) => (k === "reminder" ? reminderName(v) : k === "remindLayer" ? (v ? "yes" : "no") : v === null || v === "" || v === undefined ? "(none)" : String(v));
        const changes = [];
        const sl = scopeLine(sc);
        if (sl) changes.push(sl);
        let differs = false;
        for (const [k, v] of Object.entries(asked)) {
          if (v === now[k]) continue;
          differs = true;
          changes.push(`${label[k]}: ${show(k, now[k])} -> ${show(k, v)}`);
        }
        if (!differs) throw bad("The event is already like that, so there is nothing to change");

        // The planner's own checks, on the real function (409 included), kept for nothing.
        dryRun(db, () => events.update(db, req, s.id, b));
        changes.push(`On the ${layerName(s.layer)} layer`);
        return {
          payload: { eventId: s.id, body: b },
          fingerprint: seriesFp(db, s.id, sc.occurrence),
          preview: { lines: [now.title, whenText(occ || { start: s.startDate, end: s.endDate, allDay: s.allDay, startTime: s.startTime, endTime: s.endTime })], changes },
        };
      },
      refingerprint(db, p) {
        return seriesFp(db, p.eventId, p.body.occurrence);
      },
      run(db, req, p) {
        const s = events.update(db, req, p.eventId, p.body);
        return { planner: { id: s.id, date: s.startDate } };
      },
    },
  };
};
