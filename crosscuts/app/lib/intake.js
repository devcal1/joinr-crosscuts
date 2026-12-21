// The "New from Joinr" inbox: list, accept, link, ignore (m6-contracts.md sections 2, 3 and 5).
// Records arrive from lib/joinr-sync.js (applyItem); this module reads them and records the
// decisions. Every write is one transaction and is audited. The wire shape of `payload` is
// docs/integrations/joinr-crosscuts-intake.md.
const audit = require("./audit");
const invoices = require("./invoices");
const jobstage = require("./jobstage");
const materials = require("./materials");
const joinrQuote = require("./joinr-quote");
const joinrguard = require("./joinrguard");
const teamTasks = require("./team-tasks");
const { HttpError, bad, notFound, conflict } = require("./httperror");
const { DATE_RE, sydneyToday } = require("./time");

const BENCHTOPS = new Set(["laminate", "stone", "none"]);
const VIEWS = ["unassigned", "new", "changed", "decided", "ignored", "withdrawn", "all"];
const LIST_LIMIT = 500;

// The actor for a decision Crosscuts makes itself (2026-10-18): a won quote becomes a job with no
// person clicking. No user (decided_by stays NULL); lib/audit.js writes actorLabel as the actor.
const SYSTEM_LABEL = "Joinr (automatic)";
const SYSTEM_REQ = Object.freeze({ user: null, ip: null, actorLabel: SYSTEM_LABEL });

function userCan(user, key) {
  if (!user) return false;
  const perms = user.perms;
  if (perms instanceof Set) return perms.has(key);
  if (Array.isArray(perms)) return perms.includes(key);
  return false;
}

// ---- reading a stored payload safely ---------------------------------------------------

const str = (v, max = 500) => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t ? t.slice(0, max) : null;
};
const cents = (v) => (Number.isInteger(v) && v >= 0 && v <= 99999999999 ? v : null);
const num = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);
const strList = (v) =>
  Array.isArray(v)
    ? v.filter((s) => typeof s === "string" && s.trim()).map((s) => s.trim().slice(0, 200)).slice(0, 30)
    : [];
// A real calendar date only (M6 · 4.3): 2026-02-30 is dropped, not rolled over to March.
const realYmd = (v) => {
  if (typeof v !== "string" || !DATE_RE.test(v)) return false;
  const [y, m, d] = v.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return !Number.isNaN(t.getTime()) && t.getUTCFullYear() === y && t.toISOString().slice(0, 10) === v;
};
const isoDate = (v) => (realYmd(v) ? v : null);
// A date-time whose date part is real (it feeds won_date).
const isoDateTime = (v) => (typeof v === "string" && realYmd(v.slice(0, 10)) && !Number.isNaN(Date.parse(v)) ? v : null);
// Only http(s) links reach the page.
const httpUrl = (v) => (typeof v === "string" && /^https?:\/\/\S+$/i.test(v.trim()) && v.length <= 2000 ? v.trim() : null);

// The part of the Joinr item the inbox and Accept use, defensively normalised.
function quoteOf(payload, showValue) {
  let p;
  try {
    p = JSON.parse(payload);
  } catch (_) {
    p = null;
  }
  if (!p || typeof p !== "object" || Array.isArray(p)) p = {};
  const spec = p.spec && typeof p.spec === "object" ? p.spec : {};
  const raw = p.raw && typeof p.raw === "object" ? p.raw : {};
  const h = p.estimatedHours && typeof p.estimatedHours === "object" ? p.estimatedHours : null;
  const hours = h
    ? { office: num(h.office), factory: num(h.factory), site: num(h.site), travel: num(h.travel) }
    : null;
  const sheets = num(spec.sheetCount);
  return {
    clientName: str(p.clientName, 200),
    clientPhone: str(p.clientPhone, 100),
    clientEmail: str(p.clientEmail, 200),
    siteAddress: str(p.siteAddress, 300),
    label: str(p.label, 200),
    reference: str(p.reference, 200),
    quoteDate: isoDate(p.quoteDate),
    wonAt: isoDateTime(p.wonAt),
    valueIncGstCents: showValue ? cents(p.valueIncGstCents) : null,
    estimatedHours: hours && Object.values(hours).some((x) => x !== null) ? hours : null,
    spec: {
      sheetCount: sheets === null ? null : Math.ceil(sheets),
      twoPac: typeof spec.twoPac === "boolean" ? spec.twoPac : null,
      benchtop: BENCHTOPS.has(spec.benchtop) ? spec.benchtop : null,
      jobType: str(spec.jobType, 200),
    },
    raw: { doorsPanels: strList(raw.doorsPanels), benchtops: strList(raw.benchtops), jobTypes: strList(raw.jobTypes) },
    url: httpUrl(p.url),
  };
}

function fmtMoney(c) {
  return "$" + (c / 100).toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// Where the job and the Joinr quote disagree, for a record Joinr changed after a decision.
// Joinr-side fields that are empty are skipped. Value only for users who may see it.
// 0.2.65 (joinr-choose-plan.md): each row also names its field (the job-records body key) and job
// column, and carries Joinr's value as it would be stored (`set`), for the Changed in Joinr choice
// (lib/joinrchoose.js). Pages show only label, job and joinr.
function differences(quote, job, showValue) {
  if (!job) return [];
  const out = [];
  const text = (field, col, label, joinr, mine, set) => {
    if (joinr != null && joinr !== "" && String(joinr).trim().toLowerCase() !== String(mine == null ? "" : mine).trim().toLowerCase()) {
      out.push({ field, col, label, job: mine == null || mine === "" ? "Empty" : String(mine), joinr: String(joinr), set: set === undefined ? joinr : set });
    }
  };
  text("clientName", "client_name", "Client", quote.clientName, job.client_name);
  text("siteAddress", "site_address", "Site", quote.siteAddress, job.site_address);
  text("clientPhone", "client_phone", "Phone", quote.clientPhone, job.client_phone);
  text("clientEmail", "client_email", "Email", quote.clientEmail, job.client_email);
  if (showValue && quote.valueIncGstCents != null && quote.valueIncGstCents !== job.value_cents) {
    out.push({
      field: "valueCents",
      col: "value_cents",
      label: "Value inc GST",
      job: job.value_cents == null ? "Empty" : fmtMoney(job.value_cents),
      joinr: fmtMoney(quote.valueIncGstCents),
      set: quote.valueIncGstCents,
    });
  }
  text("sheetCount", "sheet_count", "Sheets", quote.spec.sheetCount, job.sheet_count);
  if (quote.spec.twoPac !== null) {
    const mine = job.is_two_pac == null ? null : job.is_two_pac ? "Yes" : "No";
    text("isTwoPac", "is_two_pac", "Two-pac", quote.spec.twoPac ? "Yes" : "No", mine, quote.spec.twoPac ? 1 : 0);
  }
  text("benchtop", "benchtop", "Benchtop", quote.spec.benchtop, job.benchtop);
  text("jobType", "job_type", "Job type", quote.spec.jobType, job.job_type);
  return out;
}

// ---- the intake object ------------------------------------------------------------------

const SELECT = `
  SELECT i.*, j.name AS job_name, u.display_name AS decided_by_name,
    (SELECT COUNT(*) FROM jobs m
      WHERE i.state = 'new' AND i.quote_number IS NOT NULL AND TRIM(i.quote_number) <> ''
        AND m.quote_number = TRIM(i.quote_number) COLLATE NOCASE
        AND (m.external_ref IS NULL OR m.external_ref = '')
        AND m.archived = 0 AND m.stage NOT IN ('lost','archived')) AS match_count
  FROM joinr_intake i
  LEFT JOIN jobs j ON j.id = i.job_id
  LEFT JOIN users u ON u.id = i.decided_by`;

function toObject(db, user, row) {
  const showValue = userCan(user, "jobs.value");
  const quote = quoteOf(row.payload, showValue);
  const changed = !!row.changed;
  const obj = {
    id: row.id,
    rootQuoteId: row.root_quote_id,
    quoteId: row.quote_id,
    quoteNumber: row.quote_number,
    joinrStatus: row.joinr_status,
    lastEvent: row.last_event,
    state: row.state,
    changed,
    job: row.job_id != null ? { id: row.job_id, name: row.job_name } : null,
    firstSeenAt: row.first_seen_at,
    lastSeenAt: row.last_seen_at,
    // A decision Crosscuts made itself (decided_by NULL) says so; an undecided record has no decider.
    decidedBy:
      row.decided_by != null
        ? { id: row.decided_by, name: row.decided_by_name }
        : row.decided_at && (row.state === "accepted" || row.state === "linked")
          ? { id: null, name: SYSTEM_LABEL }
          : null,
    decidedAt: row.decided_at,
    matches: Number(row.match_count) || 0,
    quote,
  };
  if (changed && (row.state === "accepted" || row.state === "linked") && row.job_id != null) {
    const job = db.prepare("SELECT * FROM jobs WHERE id = ?").get(row.job_id);
    obj.differences = differences(quote, job, showValue).map((d) => ({ field: d.field, label: d.label, job: d.job, joinr: d.joinr }));
  } else {
    obj.differences = [];
  }
  return obj;
}

function parseId(id) {
  const n = Number(id);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function loadRow(db, id) {
  const n = parseId(id);
  const row = n && db.prepare(SELECT + " WHERE i.id = ?").get(n);
  if (!row) throw notFound();
  return row;
}

// 0.2.26 (docs/plans/jobpage-contracts.md section A): a decided record whose job is live and has no
// project manager. One row per job (its latest record).
const UNASSIGNED_WHERE = `i.state IN ('accepted','linked') AND i.job_id IS NOT NULL
  AND j.project_owner_id IS NULL AND j.archived = 0
  AND j.stage NOT IN ('complete','invoiced','lost','archived')
  AND i.id = (SELECT MAX(i2.id) FROM joinr_intake i2 WHERE i2.job_id = i.job_id)`;

function viewWhere(state) {
  switch (state) {
    case "unassigned": return UNASSIGNED_WHERE;
    case "new": return "i.state = 'new'";
    case "changed": return "i.changed = 1";
    case "decided": return "i.state IN ('accepted','linked')";
    case "ignored": return "i.state = 'ignored'";
    case "withdrawn": return "i.state = 'withdrawn'";
    case "all": return "1 = 1";
    default: throw bad(`state must be one of ${VIEWS.join(", ")}`);
  }
}

function list(db, user, opts) {
  const state = opts && opts.state != null && opts.state !== "" ? String(opts.state) : "new";
  const where = viewWhere(state);
  const order = state === "unassigned" ? "COALESCE(j.won_date, '') DESC, i.id DESC" : "i.last_seen_at DESC, i.id DESC";
  const rows = db
    .prepare(`${SELECT} WHERE ${where} ORDER BY ${order} LIMIT ${LIST_LIMIT}`)
    .all();
  return rows.map((r) => toObject(db, user, r));
}

// How many records each view holds (the page's tab counts).
function counts(db) {
  const r = db
    .prepare(
      `SELECT
         COALESCE(SUM(state = 'new'), 0) AS n_new,
         COALESCE(SUM(changed = 1), 0) AS n_changed,
         COALESCE(SUM(state IN ('accepted','linked')), 0) AS n_decided,
         COALESCE(SUM(state = 'ignored'), 0) AS n_ignored,
         COALESCE(SUM(state = 'withdrawn'), 0) AS n_withdrawn
       FROM joinr_intake`
    )
    .get();
  const un = db
    .prepare(`SELECT COUNT(*) AS n FROM joinr_intake i JOIN jobs j ON j.id = i.job_id WHERE ${UNASSIGNED_WHERE}`)
    .get();
  return {
    unassigned: Number(un.n),
    new: Number(r.n_new),
    changed: Number(r.n_changed),
    decided: Number(r.n_decided),
    ignored: Number(r.n_ignored),
    withdrawn: Number(r.n_withdrawn),
  };
}

function get(db, user, id) {
  return toObject(db, user, loadRow(db, id));
}

// A job Link may tie to (M6 · 4.3): not archived, not lost.
const isLiveJob = (job) => !job.archived && job.stage !== "lost" && job.stage !== "archived";

// Live jobs that carry this record's quote number and have not been tied to a Joinr quote.
function matches(db, id) {
  const row = db.prepare("SELECT quote_number FROM joinr_intake WHERE id = ?").get(parseId(id) || 0);
  if (!row) throw notFound();
  const qn = row.quote_number == null ? "" : String(row.quote_number).trim();
  if (!qn) return [];
  return db
    .prepare(
      `SELECT id, name, client_name, stage FROM jobs
        WHERE quote_number = ? COLLATE NOCASE AND (external_ref IS NULL OR external_ref = '')
          AND archived = 0 AND stage NOT IN ('lost','archived')
        ORDER BY id`
    )
    .all(qn)
    .map((j) => ({ id: j.id, name: j.name, clientName: j.client_name, stage: j.stage }));
}

function forJob(db, user, jobId) {
  const n = parseId(jobId);
  const row = n && db.prepare(SELECT + " WHERE i.job_id = ? ORDER BY i.id DESC LIMIT 1").get(n);
  if (!row) return null;
  const obj = toObject(db, user, row);
  // 0.2.42: the job's Joinr revision guard state (lib/joinrguard.js), for the job page's From Joinr section.
  obj.guard = joinrguard.stateFor(db, n);
  // 0.2.65 (joinr-choose-plan.md section 3): after the alert is cleared, where the job still differs
  // from the won quote ({count, labels} or null), for the Quote tab's "Choose which is right" line.
  obj.differs = obj.changed ? null : require("./joinrchoose").differsFor(db, user, n);
  return obj;
}

// ---- decisions ---------------------------------------------------------------------------

function clip(s, n) {
  return s.length > n ? s.slice(0, n) : s;
}

const hourText = (n) => String(Math.round(n * 100) / 100);

// "From Joinr JRQ1: Doors/panels: a, b; Benchtop: x; Job type: y; Estimated hours: office 1, factory 2."
function notesFor(quoteNumber, q) {
  const parts = [];
  if (q.raw.doorsPanels.length) parts.push("Doors/panels: " + [...new Set(q.raw.doorsPanels)].join(", "));
  if (q.raw.benchtops.length) parts.push("Benchtop: " + [...new Set(q.raw.benchtops)].join(", "));
  if (q.raw.jobTypes.length) parts.push("Job type: " + [...new Set(q.raw.jobTypes)].join(", "));
  const h = q.estimatedHours;
  if (h) {
    const hs = ["office", "factory", "site", "travel"].filter((k) => h[k] !== null).map((k) => `${k} ${hourText(h[k])}`);
    if (hs.length) parts.push("Estimated hours: " + hs.join(", "));
  }
  const head = "From Joinr" + (quoteNumber ? " " + quoteNumber : "");
  return parts.length ? `${head}: ${parts.join("; ")}.` : head + ".";
}

function wonDateOf(q) {
  if (q.wonAt) {
    try {
      return sydneyToday(new Date(q.wonAt));
    } catch (_) {
      /* fall through */
    }
  }
  return sydneyToday();
}

function camelJob(user, row) {
  const showValue = userCan(user, "jobs.value");
  const out = {};
  for (const [col, v] of Object.entries(row)) {
    if (col === "value_cents" && !showValue) continue;
    out[col.replace(/_([a-z])/g, (_, c) => c.toUpperCase())] = v;
  }
  out.archived = !!row.archived;
  out.isTwoPac = row.is_two_pac == null ? null : !!row.is_two_pac;
  return out;
}

const isEmpty = (v) => v == null || v === "";

// The job's Materials list is prefilled from the quote (lib/materials.js; 2026-10-18). A failure here
// is logged and rolled back to its own savepoint: it must never stop the job being made.
function fillMaterials(db, req, jobId, payload, intakeId) {
  try {
    const snap = intakeId != null ? joinrQuote.latest(db, intakeId) : null; // J4: the whole quote, when Joinr sent one
    materials.fillFromJoinr(db, jobId, payload, req, { quote: snap ? snap.quote : null });
  } catch (e) {
    console.error("[joinr] could not fill the materials list for job " + jobId + ": " + String(e && e.message).slice(0, 200));
  }
}

// Accept's work, in the caller's transaction (a savepoint when nested): creates the Won job from
// the record and marks it accepted. `req` is a request or SYSTEM_REQ (no user: decided_by NULL).
// Returns the new job's id.
function acceptTx(db, req, id) {
  const user = req && req.user;
  return db.transaction(() => {
    const row = loadRow(db, id);
    if (row.state !== "new") throw conflict("This quote has already been dealt with");
    // Accept builds the job from the stored values, whoever may see them.
    const q = quoteOf(row.payload, true);
    const dup = db.prepare("SELECT id FROM jobs WHERE external_ref = ?").get(row.root_quote_id);
    if (dup) throw conflict("A job already has this Joinr quote", { jobId: dup.id });

    const name = clip(q.siteAddress || q.label || q.clientName || str(row.quote_number, 200) || "Joinr quote", 200);
    const now = new Date().toISOString();
    const values = {
      name,
      stage: "won",
      won_date: wonDateOf(q),
      quoted_date: q.quoteDate,
      source: "joinr",
      external_ref: row.root_quote_id,
      quote_number: str(row.quote_number, 100),
      client_name: q.clientName,
      client_phone: q.clientPhone,
      client_email: q.clientEmail,
      site_address: q.siteAddress,
      sheet_count: q.spec.sheetCount,
      is_two_pac: q.spec.twoPac === null ? null : q.spec.twoPac ? 1 : 0,
      benchtop: q.spec.benchtop,
      job_type: q.spec.jobType,
      value_cents: q.valueIncGstCents,
      joinr_quote_url: q.url,
      notes: notesFor(row.quote_number, q),
    };
    const cols = Object.keys(values);
    let newId;
    try {
      const info = db
        .prepare(
          `INSERT INTO jobs (${[...cols, "stage_changed_at", "updated_at"].join(", ")})
           VALUES (${[...cols.map(() => "?"), "?", "?"].join(", ")})`
        )
        .run(...cols.map((c) => values[c]), now, now);
      newId = Number(info.lastInsertRowid);
      // 0.2.2 (m23-contracts section 3): a new Won job; the owner alert runs after this request.
      require("./projectsteps").soon(db);
    } catch (e) {
      if (/UNIQUE constraint failed: jobs\.external_ref/.test(String(e && e.message))) {
        throw conflict("A job already has this Joinr quote");
      }
      throw e;
    }
    const upd = db
      .prepare(
        `UPDATE joinr_intake SET state = 'accepted', job_id = ?, decided_by = ?, decided_at = ?
          WHERE id = ? AND state = 'new'`
      )
      .run(newId, user ? user.id : null, now, row.id);
    if (upd.changes !== 1) throw conflict("This quote has already been dealt with");
    // 0.2.42 (joinr-revision-guard-plan section 7): the job is built from this revision.
    joinrguard.markApplied(db, newId, row.id);

    audit.log(req, { action: "job.create", entityType: "job", entityId: newId, after: values });
    // 0.2.63: never a deleted job's number; the job keeps its J- number then (audited as job.renumber).
    require("./jobnumber").guardDeleted(db, req, newId);
    // 0.2.37: a Won job's deposit (or whatever part is ready at Won) falls due (never throws).
    invoices.syncReady(db, newId, req);
    audit.log(req, {
      action: "joinr.accept",
      entityType: "joinr_intake",
      entityId: row.id,
      after: { jobId: newId, rootQuoteId: row.root_quote_id, quoteNumber: row.quote_number },
    });
    // 0.2.43 (Todd 2026-12-09): no drawer grid any more; the quote's drawers are ordinary Materials lines.
    fillMaterials(db, req, newId, row.payload, row.id);
    return newId;
  })();
}

function accept(db, req, id) {
  const user = req && req.user;
  const jobId = acceptTx(db, req, id);
  const job = db.prepare("SELECT * FROM jobs WHERE id = ?").get(jobId);
  return { item: get(db, user, id), job: camelJob(user, job) };
}

// Job columns Link fills when they are empty: [job column, value from the quote].
function linkFills(q, row) {
  return [
    ["joinr_quote_url", q.url],
    ["quote_number", str(row.quote_number, 100)],
    // Integrator (M6 · 4.1): the contract's list left out the client name; an empty one is filled too.
    ["client_name", q.clientName],
    ["client_phone", q.clientPhone],
    ["client_email", q.clientEmail],
    ["site_address", q.siteAddress],
    ["sheet_count", q.spec.sheetCount],
    ["is_two_pac", q.spec.twoPac === null ? null : q.spec.twoPac ? 1 : 0],
    ["benchtop", q.spec.benchtop],
    ["job_type", q.spec.jobType],
    ["value_cents", q.valueIncGstCents],
  ];
}

// Link's work, in the caller's transaction (a savepoint when nested). Returns the job's id.
function linkTx(db, req, id, jid) {
  const user = req && req.user;
  return db.transaction(() => {
    const row = loadRow(db, id);
    if (row.state !== "new") throw conflict("This quote has already been dealt with");
    const job = db.prepare("SELECT * FROM jobs WHERE id = ?").get(jid);
    if (!job) throw new HttpError(404, "Job not found");
    if (!isLiveJob(job)) throw conflict("Link only to a live job");
    if (!isEmpty(job.external_ref)) throw conflict("That job is already tied to a Joinr quote");
    const qn = row.quote_number == null ? "" : String(row.quote_number).trim().toLowerCase();
    if (!qn || String(job.quote_number == null ? "" : job.quote_number).trim().toLowerCase() !== qn) {
      throw conflict("That job does not have this quote number");
    }
    const q = quoteOf(row.payload, true);
    const before = { external_ref: job.external_ref };
    const after = { external_ref: row.root_quote_id };
    for (const [col, v] of linkFills(q, row)) {
      if (v != null && isEmpty(job[col])) {
        before[col] = job[col];
        after[col] = v;
      }
    }
    // 2026-10-18: a won quote makes a job still at Quoted (or the retired Lead) a Won job. A job
    // already further along stays where it is. A move the pipeline rules refuse (the job has week
    // rows) is skipped: the link still stands, and the job gets no won date (it did not become Won).
    // The move comes first, so the won date is written only when the stage really moves; the Joinr
    // won date then replaces the one moveStage stamped (today).
    let moved = false;
    if (job.stage === "quoted" || job.stage === "lead") {
      try {
        moved = jobstage.moveStage(db, jid, { stage: "won", from: job.stage }, req).changed;
      } catch (e) {
        if (!(e instanceof HttpError)) throw e;
      }
    }
    if (moved && isEmpty(job.won_date)) {
      before.won_date = job.won_date;
      after.won_date = wonDateOf(q);
    }
    const now = new Date().toISOString();
    const cols = Object.keys(after);
    try {
      db.prepare(`UPDATE jobs SET ${cols.map((c) => `${c} = ?`).join(", ")}, updated_at = ? WHERE id = ?`).run(
        ...cols.map((c) => after[c]),
        now,
        jid
      );
    } catch (e) {
      if (/UNIQUE constraint failed: jobs\.external_ref/.test(String(e && e.message))) {
        throw conflict("A job already has this Joinr quote");
      }
      throw e;
    }
    const upd = db
      .prepare(
        `UPDATE joinr_intake SET state = 'linked', job_id = ?, decided_by = ?, decided_at = ?
          WHERE id = ? AND state = 'new'`
      )
      .run(jid, user ? user.id : null, now, row.id);
    if (upd.changes !== 1) throw conflict("This quote has already been dealt with");
    // 0.2.42: as Accept, the job now follows this revision.
    joinrguard.markApplied(db, jid, row.id);

    audit.log(req, { action: "job.update", entityType: "job", entityId: jid, before, after });
    audit.log(req, {
      action: "joinr.link",
      entityType: "joinr_intake",
      entityId: row.id,
      after: { jobId: jid, rootQuoteId: row.root_quote_id, filled: cols.filter((c) => c !== "external_ref"), ...(moved ? { stage: "won" } : {}) },
    });
    // Link filled an empty value: an invoice waiting for one falls due.
    if ("value_cents" in after) invoices.onValueSet(db, jid, req);
    // 0.2.43: as Accept, no drawer grid.
    fillMaterials(db, req, jid, row.payload, row.id);
    return jid;
  })();
}

function link(db, req, id, jobId) {
  const user = req && req.user;
  const jid = parseId(jobId);
  if (!jid) throw bad("jobId is required");
  const result = linkTx(db, req, id, jid);
  const job = db.prepare("SELECT * FROM jobs WHERE id = ?").get(result);
  return { item: get(db, user, id), job: camelJob(user, job) };
}

// A won quote that has just arrived (2026-10-18, Todd): no person decides. Exactly one live job
// with the same quote number and no Joinr link is linked (as Link does); none: a Won job is
// made (as Accept does). Two or more: nothing is made, the record stays `new` for a person to
// choose which job to link. Then one task for the design team and an alert to its members.
// Runs as one unit: if anything fails, nothing is kept and the record stays `new` for a person
// (the caller catches). Returns {state: 'accepted' | 'linked', jobId}, {state: 'inbox', matches}
// for the 2+ case, or null if the record is not waiting.
function autoDecide(db, id) {
  const req = SYSTEM_REQ;
  return db.transaction(() => {
    const row = loadRow(db, id);
    if (row.state !== "new") return null;
    const found = matches(db, row.id);
    if (found.length >= 2) return { state: "inbox", matches: found.length };
    let state;
    let jobId;
    if (found.length === 1) {
      jobId = linkTx(db, req, row.id, found[0].id);
      state = "linked";
    } else {
      jobId = acceptTx(db, req, row.id);
      state = "accepted";
    }
    const job = db.prepare("SELECT name, job_number, client_name, project_owner_id FROM jobs WHERE id = ?").get(jobId);
    // jobs-tradify-contracts section 2: a job with no project manager alerts every design.view holder.
    if (job && job.project_owner_id == null && require("./automessages").allowed(db, "job_no_pm")) {
      require("./notify").toKey(db, "design.view", {
        kind: "job.unassigned",
        title: `New job from Joinr: ${job.name}`,
        body: `${job.job_number || ""} · ${job.client_name || ""}. No project manager yet.`,
        link: `/job.html?id=${jobId}`,
        entityType: "job",
        entityId: jobId,
      });
    }
    teamTasks.createFromJoinr(db, req, {
      jobId,
      jobName: job && job.name,
      mode: state === "linked" ? "linked" : "created",
      quoteNumber: str(row.quote_number, 100),
    });
    return { state, jobId };
  })();
}

// ---- undo an assignment (0.2.26) -------------------------------------------------------------

const UNDO_WINDOW_MS = 60 * 1000;
const parseJson = (t) => {
  try {
    return JSON.parse(t);
  } catch (_) {
    return null;
  }
};

// Takes back the assignment this user has just made from the Needs a project manager list: clears the
// owner and, when that assignment is what moved the job from Won to Projects and it is still there,
// moves it back to Won. Only the same user, only within 60 seconds of the assignment, only while it
// is the job's latest owner change; otherwise 409. Audited (job.owner with undo, and the stage move).
function undoOwner(db, req, jobId) {
  const user = req && req.user;
  return db.transaction(() => {
    const job = db.prepare("SELECT * FROM jobs WHERE id = ?").get(jobId);
    if (!job) throw notFound();
    const gone = () => conflict("Undo is no longer available. Set the project manager by hand if you need to.");
    if (job.project_owner_id == null || !user) throw gone();
    const last = db
      .prepare("SELECT * FROM audit_log WHERE action = 'job.owner' AND entity_type = 'job' AND entity_id = ? ORDER BY id DESC LIMIT 1")
      .get(String(jobId));
    if (!last || Number(last.actor_user_id) !== Number(user.id)) throw gone();
    const before = parseJson(last.before_json) || {};
    const after = parseJson(last.after_json) || {};
    if (before.ownerId != null || after.undo || Number(after.ownerId) !== Number(job.project_owner_id)) throw gone();
    const age = Date.now() - Date.parse(last.at);
    if (!(age >= -5000 && age <= UNDO_WINDOW_MS)) throw gone();

    // The stage move this assignment caused, logged right after it by the same user.
    const moveRow = db
      .prepare("SELECT * FROM audit_log WHERE action = 'job.stage' AND entity_type = 'job' AND entity_id = ? ORDER BY id DESC LIMIT 1")
      .get(String(jobId));
    let restore = false;
    if (moveRow && moveRow.id > last.id && Number(moveRow.actor_user_id) === Number(user.id)) {
      const mb = parseJson(moveRow.before_json) || {};
      const ma = parseJson(moveRow.after_json) || {};
      restore = mb.stage === "won" && ma.stage === "design_ordering" && jobstage.pipelineStage(job) === "projects";
    }
    let restored = false;
    if (restore) {
      try {
        restored = jobstage.moveStage(db, jobId, { stage: "won", from: "projects" }, req).changed;
      } catch (e) {
        if (!(e instanceof HttpError)) throw e;
      }
    }
    const prev = db.prepare("SELECT display_name FROM users WHERE id = ?").get(job.project_owner_id);
    db.prepare("UPDATE jobs SET project_owner_id = NULL, updated_at = ? WHERE id = ?").run(new Date().toISOString(), jobId);
    audit.log(req, {
      action: "job.owner",
      entityType: "job",
      entityId: jobId,
      before: { ownerId: job.project_owner_id, name: prev ? prev.display_name : null },
      after: { ownerId: null, name: null, undo: true, stageRestored: restored },
    });
    return { stageRestored: restored };
  })();
}

function ignore(db, req, id) {
  const user = req && req.user;
  db.transaction(() => {
    const row = loadRow(db, id);
    if (row.state !== "new" && row.state !== "withdrawn") throw conflict("This quote has already been dealt with");
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE joinr_intake SET state = 'ignored', decided_by = ?, decided_at = ? WHERE id = ?`
    ).run(user ? user.id : null, now, row.id);
    audit.log(req, {
      action: "joinr.ignore",
      entityType: "joinr_intake",
      entityId: row.id,
      before: { state: row.state },
      after: { state: "ignored", quoteNumber: row.quote_number },
    });
  })();
  return get(db, user, id);
}

function acknowledge(db, req, id) {
  const user = req && req.user;
  db.transaction(() => {
    const row = loadRow(db, id);
    if (!row.changed) return; // nothing to clear
    db.prepare("UPDATE joinr_intake SET changed = 0 WHERE id = ?").run(row.id);
    audit.log(req, {
      action: "joinr.acknowledge",
      entityType: "joinr_intake",
      entityId: row.id,
      after: { quoteNumber: row.quote_number, lastEvent: row.last_event },
    });
  })();
  return get(db, user, id);
}

module.exports = { list, counts, get, matches, accept, link, linkTx, autoDecide, ignore, acknowledge, undoOwner, forJob, quoteOf, differences, userCan, httpUrl, SYSTEM_REQ, VIEWS };
