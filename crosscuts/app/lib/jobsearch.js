// Job and Joinr-quote search, shared by GET /api/job-records/search (the board picker, the merge
// dialog, the link dialog) and the Possible duplicates finder (docs/plans/job-merge-plan.md).
//
// Matching: every word typed (lower case, punctuation stripped) must appear as a substring somewhere
// in the job's name, job number, quote number, client or site address, in any order. Best first:
// the name starts with what was typed, then every word is a whole word, then the rest; ties by the
// most recently touched.

const DEALT_WITH = ["accepted", "linked", "ignored", "withdrawn"];

// "THC 10 Echuca St." -> ["thc", "10", "echuca", "st"]
function words(text) {
  return String(text == null ? "" : text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter(Boolean);
}

const norm = (text) => words(text).join(" ");

function haystackOf(fields) {
  return " " + fields.map((f) => norm(f)).filter(Boolean).join(" ") + " ";
}

// True when every typed word is somewhere in the haystack text.
function matchesAll(typed, hay) {
  return typed.every((w) => hay.includes(w));
}

// Lower is better.
function tier(typed, nameNorm, hay) {
  if (nameNorm.startsWith(typed.join(" "))) return 0;
  if (typed.every((w) => hay.includes(" " + w + " "))) return 1;
  return 2;
}

const JOB_FIELDS = (j) => [j.name, j.job_number, j.quote_number, j.client_name, j.site_address];
const QUOTE_FIELDS = (q) => [q.label, q.quote_number, q.client_name, q.site_address];

function jobOut(j) {
  return {
    kind: "job",
    id: j.id,
    name: j.name,
    jobNumber: j.job_number || null,
    quoteNumber: j.quote_number || null,
    clientName: j.client_name || null,
    siteAddress: j.site_address || null,
    stage: j.stage || null,
    cancelled: !!j.cancelled_at,
    linked: !!j.external_ref,
    source: j.source,
  };
}

function quoteOut(q) {
  return {
    kind: "quote",
    id: q.quote_id,
    rootQuoteId: q.root_quote_id,
    quoteNumber: q.quote_number || null,
    clientName: q.client_name || null,
    siteAddress: q.site_address || null,
    label: q.label || null,
    joinrStatus: q.status,
    url: q.url,
  };
}

const LIVE = "archived = 0 AND (stage IS NULL OR stage <> 'archived')";

function liveJobs(db) {
  return db.prepare(`SELECT * FROM jobs WHERE ${LIVE}`).all();
}

function searchJobs(db, q, { limit = 8, excludeId = null } = {}) {
  const typed = words(q);
  if (!typed.length) return [];
  const want = typed.join(" ");
  const hits = [];
  for (const j of liveJobs(db)) {
    if (excludeId != null && j.id === excludeId) continue;
    const hay = haystackOf(JOB_FIELDS(j));
    if (!matchesAll(typed, hay)) continue;
    hits.push({ j, t: tier(typed, norm(j.name), hay), at: String(j.updated_at || j.created_at || "") });
  }
  hits.sort((a, b) => a.t - b.t || (a.at < b.at ? 1 : a.at > b.at ? -1 : b.j.id - a.j.id));
  return hits.slice(0, limit).map((h) => jobOut(h.j));
}

// Joinr quotes in the cached open-quotes list that Crosscuts has not dealt with and that no live job
// already holds (by Joinr link or by quote number). statuses: ['sent'] for the board, ['sent', 'won']
// for Link to Joinr quote.
function openQuotesWithoutJob(db, statuses = ["sent"]) {
  const marks = DEALT_WITH.map(() => "?").join(",");
  const smarks = statuses.map(() => "?").join(",");
  const rows = db
    .prepare(
      `SELECT c.* FROM joinr_open_quotes c
        WHERE c.status IN (${smarks})
          AND NOT EXISTS (
                SELECT 1 FROM joinr_intake i
                 WHERE (i.root_quote_id = c.root_quote_id OR i.quote_id = c.quote_id)
                   AND i.state IN (${marks}))`
    )
    .all(...statuses, ...DEALT_WITH);
  if (!rows.length) return rows;
  const refs = new Set();
  const nums = new Set();
  for (const j of liveJobs(db)) {
    if (j.external_ref) refs.add(String(j.external_ref));
    const n = String(j.quote_number || "").trim().toLowerCase();
    if (n) nums.add(n);
  }
  return rows.filter((c) => {
    if (refs.has(c.root_quote_id)) return false;
    const n = String(c.quote_number || "").trim().toLowerCase();
    return !(n && nums.has(n));
  });
}

function searchQuotes(db, q, { limit = 8, statuses = ["sent"] } = {}) {
  const typed = words(q);
  if (!typed.length) return [];
  const hits = [];
  for (const c of openQuotesWithoutJob(db, statuses)) {
    const hay = haystackOf(QUOTE_FIELDS(c));
    if (!matchesAll(typed, hay)) continue;
    hits.push({ c, t: tier(typed, norm(c.label || c.site_address || ""), hay), at: String(c.updated_at || "") });
  }
  hits.sort((a, b) => a.t - b.t || (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  return hits.slice(0, limit).map((h) => quoteOut(h.c));
}

// ---- Possible duplicates -----------------------------------------------------------------------

// Words that say nothing about which job it is.
const STOP = new Set([
  "st", "street", "rd", "road", "ave", "avenue", "av", "dr", "drive", "ct", "court", "pl", "place", "cres",
  "crescent", "ln", "lane", "hwy", "the", "and", "of", "at", "in", "on", "job", "thc", "th", "cabinets",
  "mr", "mrs", "ms", "dr", "kitchen", "vanity", "laundry", "bathroom", "robe", "wardrobe", "new", "extra",
  "install", "installs", "return", "visit", "unit", "lot", "no",
]);

// The distinctive words of a typed job name: not a stop word, not a single letter. Null when there is
// nothing distinctive enough to match on (a bare number, or nothing left).
function significantWords(name) {
  const w = words(name).filter((x) => x.length > 1 && !STOP.has(x));
  if (!w.some((x) => /[a-z]/.test(x) && x.length >= 3)) return null;
  return w;
}

// Numbers match as whole words (so 10 never matches 2105); other words as substrings.
function matchesSignificant(sig, hay) {
  return sig.every((w) => (/^\d+$/.test(w) ? hay.includes(" " + w + " ") : hay.includes(w)));
}

function dismissedSet(db) {
  const s = new Set();
  for (const d of db.prepare("SELECT job_id, other_kind, other_id FROM job_not_duplicate").all()) {
    s.add(`${d.job_id}|${d.other_kind}|${d.other_id}`);
  }
  return s;
}

// Board-typed jobs (source board_quick_add, no Joinr link, no quote number) whose distinctive words are
// all found in another live job or an open sent Joinr quote that has no job. Each entry:
// {job, matches: [job or quote entries]}. Dismissed pairs are left out.
function findDuplicates(db) {
  const jobs = liveJobs(db);
  const dismissed = dismissedSet(db);
  const quotes = openQuotesWithoutJob(db, ["sent"]).map((c) => ({ c, hay: haystackOf(QUOTE_FIELDS(c)) }));
  const others = jobs.map((j) => ({ j, hay: haystackOf(JOB_FIELDS(j)) }));
  const out = [];
  for (const j of jobs) {
    if (j.source !== "board_quick_add" || j.external_ref || String(j.quote_number || "").trim()) continue;
    const sig = significantWords(j.name);
    if (!sig) continue;
    const matches = [];
    for (const o of others) {
      if (o.j.id === j.id) continue;
      if (dismissed.has(`${j.id}|job|${o.j.id}`) || dismissed.has(`${o.j.id}|job|${j.id}`)) continue;
      if (matchesSignificant(sig, o.hay)) matches.push(jobOut(o.j));
    }
    for (const q of quotes) {
      if (dismissed.has(`${j.id}|quote|${q.c.root_quote_id}`)) continue;
      if (matchesSignificant(sig, q.hay)) matches.push(quoteOut(q.c));
    }
    if (matches.length) out.push({ job: jobOut(j), createdAt: j.created_at, matches });
  }
  out.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : b.job.id - a.job.id));
  return out;
}

module.exports = {
  DEALT_WITH, words, norm, searchJobs, searchQuotes, openQuotesWithoutJob, findDuplicates, significantWords, jobOut, quoteOut,
};
