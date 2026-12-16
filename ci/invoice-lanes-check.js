// Invoice lanes check (0.2.49, docs/plans/invoice-lanes-plan.md). Run by ci/smoke-invoice-lanes.sh inside the
// image (cwd /app), or by hand from crosscuts/app:
//   node -r ../../tools/dev-sqlite-shim.js ../../ci/invoice-lanes-check.js
//
// It works on throwaway databases in a temp folder, never the live one:
//  1. Migration 086 on a database that is at 085: the stuck-invoice data fix changes only the rows Todd
//     approved (pending deposit, progress, final on a job with a value), and nothing else.
//  2. The Joinr link bug: a waiting invoice falls due when Link fills the job's value, with or without a
//     quote waiting in the inbox, and its due event fires exactly once.
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "invoice-lanes-check-"));
process.env.DB_DIR = path.join(tmp, "db");
process.env.UPLOADS_DIR = path.join(tmp, "uploads");
process.env.CONFIG_DIR = path.join(tmp, "config");
const APP = process.cwd();
// The script runs from /tmp in the image, so the module is looked up from the app, not from here.
const Database = require("module").createRequire(path.join(APP, "package.json"))("better-sqlite3");
const { migrate } = require(path.join(APP, "db", "migrate"));

let asserted = 0;
function fail(msg) {
  console.error("invoice-lanes-check FAIL: " + msg);
  process.exit(1);
}
function ok(cond, msg) {
  if (!cond) fail(msg);
  asserted++;
}
const REQ = { user: null, actorLabel: "Check", ip: null };
const sydneyToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

// ---- 1. migration 086 on a pre-086 database ----
{
  // A copy of the migrations below 086, at the same depth as the real folder (some require app code by a relative path).
  const dir = path.join(APP, "db", "premigs-check-" + process.pid);
  fs.mkdirSync(dir);
  process.on("exit", () => fs.rmSync(dir, { recursive: true, force: true }));
  const real = path.join(APP, "db", "migrations");
  for (const f of fs.readdirSync(real)) if (parseInt(f, 10) < 86) fs.copyFileSync(path.join(real, f), path.join(dir, f));
  const dbDir = path.join(tmp, "pre");
  fs.mkdirSync(dbDir, { recursive: true });
  const pre = new Database(path.join(dbDir, "photos.db"));
  migrate(pre, { dbDir, migrationsDir: dir });
  ok(!pre.prepare("PRAGMA table_info(invoices)").all().some((c) => c.name === "origin"), "the pre-086 database has no origin column yet");
  const job = (name, value) =>
    Number(pre.prepare("INSERT INTO jobs (name, source, stage, value_cents) VALUES (?, 'board_quick_add', 'won', ?)").run(name, value).lastInsertRowid);
  const inv = (jobId, kind, status, extra) => {
    const cols = { job_id: jobId, kind, status, ...(extra || {}) };
    const keys = Object.keys(cols);
    return Number(pre.prepare(`INSERT INTO invoices (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`).run(...keys.map((k) => cols[k])).lastInsertRowid);
  };
  const withValue = job("m86 with value", 1000000);
  const noValue = job("m86 no value", null);
  const a = inv(withValue, "deposit", "pending"); // becomes due, date today
  const b = inv(withValue, "progress", "pending", { became_due_date: "2026-11-01", due_reason: "scheduled" }); // keeps its date
  const c = inv(withValue, "final", "due", { became_due_date: "2026-11-02", due_reason: "completed" }); // untouched
  const d = inv(withValue, "extra", "pending"); // extras are not touched
  const e = inv(noValue, "deposit", "pending"); // no value: stays
  const f = inv(job("m86 issued", 700000), "final", "issued", { number: "CC-0001", total_cents: 100, issue_date: "2026-11-03" }); // untouched
  const g = inv(job("m86 waived", 500000), "deposit", "waived"); // untouched
  const before = pre.prepare("SELECT * FROM invoices ORDER BY id").all();
  migrate(pre, { dbDir, migrationsDir: real });
  const after = Object.fromEntries(pre.prepare("SELECT * FROM invoices").all().map((r) => [r.id, r]));
  const was = Object.fromEntries(before.map((r) => [r.id, r]));
  ok(after[a].status === "due" && after[a].became_due_date === sydneyToday(), "a pending deposit on a job with a value becomes due today");
  ok(after[b].status === "due" && after[b].became_due_date === "2026-11-01" && after[b].due_reason === "scheduled", "a pending progress keeps its became_due_date and due_reason");
  ok(after[c].status === "due" && after[c].updated_at === was[c].updated_at && after[c].became_due_date === "2026-11-02", "a due invoice is not touched");
  ok(after[d].status === "pending", "a pending extra is not touched");
  ok(after[e].status === "pending" && after[e].updated_at === was[e].updated_at, "a pending invoice on a job without a value stays pending");
  ok(after[f].status === "issued" && after[f].updated_at === was[f].updated_at, "an issued invoice is not touched");
  ok(after[g].status === "waived", "a waived invoice is not touched");
  for (const r of Object.values(after)) ok(r.origin === "crosscuts", "every old invoice is origin crosscuts");
  const audits = pre.prepare("SELECT entity_id FROM audit_log WHERE actor_label = 'migration 086' ORDER BY entity_id").all().map((r) => r.entity_id);
  ok(JSON.stringify(audits) === JSON.stringify([String(a), String(b)]), "one audit row for each fixed invoice and no other");
  ok(pre.prepare("SELECT COUNT(*) AS n FROM bank_payments").get().n === 0, "bank_payments exists and is empty");
  const jc = pre.prepare("PRAGMA table_info(jobs)").all().map((x) => x.name);
  ok(["client_po", "no_invoice_at", "no_invoice_by"].every((x) => jc.includes(x)), "the new job columns exist");
  pre.close();
}

// ---- 2. Joinr link makes waiting invoices due, once, on both paths ----
{
  const db = require(path.join(APP, "db"));
  const joblink = require(path.join(APP, "lib", "joblink"));
  db.pragma("foreign_keys = ON");
  const q = (id, num, cents) =>
    db
      .prepare(
        `INSERT INTO joinr_open_quotes (quote_id, root_quote_id, quote_number, status, client_name, site_address, label, value_inc_gst_cents, sent_at, won_at, updated_at, url, fetched_at)
         VALUES (?, ?, ?, 'sent', 'Check Client', '1 Made Up Road', 'Check label', ?, '2099-01-01T00:00:00.000Z', NULL, '2099-01-01T00:00:00.000Z', ?, '2099-01-01T00:00:00.000Z')`
      )
      .run(id, "r-" + id, num, cents, "https://joinr.example.test/quotes/" + id);
  for (const [name, withInbox] of [["no inbox row", false], ["quote waiting in the inbox", true]]) {
    const num = withInbox ? "CHK-INBOX" : "CHK-PLAIN";
    const qid = withInbox ? "c4400000-0000-4000-8000-000000000002" : "c4400000-0000-4000-8000-000000000001";
    q(qid, num, 1234500);
    if (withInbox) {
      db.prepare("INSERT INTO joinr_intake (root_quote_id, quote_id, quote_number, joinr_status, last_event, payload, state) VALUES (?, ?, ?, 'won', 'won', ?, 'new')").run(
        "r-" + qid, qid, num, JSON.stringify({ rootQuoteId: "r-" + qid, quoteId: qid, clientName: "Check Client", siteAddress: "1 Made Up Road", valueIncGstCents: 1234500, wonAt: "2026-11-20T01:00:00Z", spec: { sheetCount: 3 } })
      );
    }
    const jobId = Number(db.prepare("INSERT INTO jobs (name, source, stage, quote_number) VALUES (?, 'board_quick_add', 'won', ?)").run("link " + name, num).lastInsertRowid);
    const inv = Number(
      db.prepare("INSERT INTO invoices (job_id, kind, status, part_no, ready_stage, due_reason) VALUES (?, 'deposit', 'pending', 1, 'won', NULL)").run(jobId).lastInsertRowid
    );
    joblink.linkToQuote(db, REQ, jobId, qid);
    const job = db.prepare("SELECT value_cents FROM jobs WHERE id = ?").get(jobId);
    ok(job.value_cents === 1234500, `${name}: Link filled the job's value`);
    const row = db.prepare("SELECT status, became_due_date FROM invoices WHERE id = ?").get(inv);
    ok(row.status === "due" && row.became_due_date === sydneyToday(), `${name}: the waiting deposit fell due (it was ${row.status})`);
    const dueEvents = db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'invoice.due' AND entity_type = 'invoice' AND entity_id = ?").get(String(inv)).n;
    ok(dueEvents === 1, `${name}: the due event fired once (${dueEvents})`);
  }
}

// ---- 3. the Friday round-up counts what is still owing on a part-paid overdue invoice ----
{
  const db = require(path.join(APP, "db"));
  const roundup = require(path.join(APP, "lib", "roundup"));
  const jobId = Number(db.prepare("INSERT INTO jobs (name, source, stage, value_cents) VALUES ('round-up check', 'board_quick_add', 'won', 1000000)").run().lastInsertRowid);
  const inv = Number(
    db
      .prepare("INSERT INTO invoices (job_id, kind, status, number, total_cents, issue_date, due_date, sent_date, part_no) VALUES (?, 'deposit', 'issued', 'RU-1', 100000, '2020-01-01', '2020-01-11', '2020-01-01', 1)")
      .run(jobId).lastInsertRowid
  );
  const pay = Number(db.prepare("INSERT INTO bank_payments (paid_date, amount_cents, state) VALUES ('2020-02-01', 40000, 'matched')").run().lastInsertRowid);
  db.prepare("INSERT INTO bank_allocations (payment_id, invoice_id, cents) VALUES (?, ?, 40000)").run(pay, inv);
  const { summary } = roundup.run(db, { force: true });
  ok(summary.overdueCount >= 1 && summary.overdueCents === 60000, `the round-up's overdue amount is the balance 60000 (it was ${summary.overdueCents})`);
}

console.log(`invoice-lanes-check: ok (${asserted} assertions)`);
