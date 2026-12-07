// The helper's Planner read tool (Release 1.2, Todd 2026-12-08; docs/plans/agents-contracts.md
// section 14). my_planner lists the person's own planner for a range the way GET /api/planner/events
// does: lib/planner/events.listOccurrences for the hand-made events and lib/planner/auto.listAuto for
// the automatic items, both on the layers this person may see (lib/planner/layers.js). Someone else's
// Personal events are never in the result: listOccurrences filters them in SQL, and nothing here
// widens that. Results pass through the same strip() fence as every other tool (200-row cap).
const events = require("../planner/events");
const auto = require("../planner/auto");
const layers = require("../planner/layers");
const { sydneyToday, addDays, parseDateUTC } = require("../time");
const { HttpError } = require("../httperror");
const { strip, has } = require("./tools-ordering");

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DEFAULT_DAYS = 14; // today to today + 14
const MAX_DAYS = 62;
const DAY_MS = 86400000;

const obj = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });

function day(v, name) {
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v !== "string" || !DATE.test(v) || Number.isNaN(parseDateUTC(v).getTime())) {
    throw new HttpError(400, `${name} must be a date (YYYY-MM-DD)`);
  }
  return v;
}

const LAYER_ORDER = new Map(layers.LAYERS.map((id, i) => [id, i]));
function compare(a, b) {
  if (a.start !== b.start) return a.start < b.start ? -1 : 1;
  if (!!a.allDay !== !!b.allDay) return a.allDay ? -1 : 1;
  const at = a.startTime || "";
  const bt = b.startTime || "";
  if (at !== bt) return at < bt ? -1 : 1;
  const al = LAYER_ORDER.get(a.layer) ?? 99;
  const bl = LAYER_ORDER.get(b.layer) ?? 99;
  if (al !== bl) return al - bl;
  return String(a.title || "").localeCompare(String(b.title || ""));
}

function handMade(i) {
  return {
    eventId: i.eventId,
    occurrence: i.occurrence,
    layer: i.layer,
    layerName: layers.LABELS[i.layer] || i.layer,
    title: i.title,
    notes: i.notes || null,
    allDay: !!i.allDay,
    start: i.start,
    end: i.end,
    startTime: i.startTime || null,
    endTime: i.endTime || null,
    repeat: i.repeat,
    repeatEvery: i.repeatEvery || null,
    repeatUnit: i.repeatUnit || null,
    repeatUntil: i.repeatUntil || null,
    changedForThisDate: !!i.changed,
    reminder: i.reminder || null,
    reminderLabel: i.reminder ? events.REMINDER_LABELS[i.reminder] || i.reminder : null,
    remindsLayer: !!i.remindLayer,
    job: i.job ? { id: i.job.id, name: i.job.name } : null,
    createdBy: i.createdBy ? i.createdBy.name : null,
    updatedAt: i.updatedAt,
    canChange: !!i.canEdit,
  };
}

function automatic(i) {
  return {
    source: i.sourceLabel || i.source,
    layer: i.layer,
    layerName: layers.LABELS[i.layer] || i.layer,
    title: i.title,
    allDay: !!i.allDay,
    start: i.start,
    end: i.end,
    startTime: i.startTime || null,
    overdue: !!i.overdue,
  };
}

const TOOLS = [
  {
    name: "my_planner",
    description:
      "The person's own Planner for a date range (default today to 14 days on, at most 62 days): the events people made by hand (eventId, occurrence date, layer, title, dates and times, reminder, repeat, updatedAt, and canChange: whether this person may change or cancel it) and the automatic items (installs, check measures, leave, tasks due and so on) which are information only and can't be changed here. Only what this person can see: never anyone else's Personal events. Use it to answer 'what's on', and to find the eventId and occurrence date before proposing a change or cancel.",
    keys: ["planner.view"],
    input_schema: obj({
      from: { type: "string", description: "YYYY-MM-DD, default today (Sydney)" },
      to: { type: "string", description: "YYYY-MM-DD, default 14 days after from; at most 62 days in all" },
    }),
    run: ({ db, req }, i) => {
      const today = sydneyToday();
      const from = day(i.from, "from") || today;
      const to = day(i.to, "to") || addDays(from, DEFAULT_DAYS);
      if (to < from) throw new HttpError(400, "to must be on or after from");
      const days = Math.round((parseDateUTC(to) - parseDateUTC(from)) / DAY_MS) + 1;
      if (days > MAX_DAYS) throw new HttpError(400, `Ask for ${MAX_DAYS} days at most`);
      const wanted = layers.visibleLayers(req.user);
      if (wanted.length === 0) return { from, to, today, events: [], automatic: [] };
      const made = events.listOccurrences(db, req.user, { from, to, layers: wanted }) || [];
      const auto2 = auto.listAuto(db, req.user, { from, to, today, layers: wanted });
      made.sort(compare);
      const autos = ((auto2 && auto2.events) || []).slice().sort(compare);
      return { from, to, today, events: made.map(handMade), automatic: autos.map(automatic) };
    },
  },
];

function toolsFor(req) {
  return TOOLS.filter((t) => has(req, t.keys));
}

async function run(tool, ctx, input) {
  const out = await tool.run(ctx, input || {});
  return strip(out, false);
}

module.exports = { TOOLS, toolsFor, run };
