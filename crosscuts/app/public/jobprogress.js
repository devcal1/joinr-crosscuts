// Job % complete, the shared front end (Todd 2026-12-06, look C; docs/plans/invoices-tab-plan.md
// section 2). The server works out the number (lib/jobprogress.js) and sends percentComplete (0..100,
// or null for no bar) and percentLabel ("Lost") on the job objects. This file draws it:
//   JobProgress.pips(job)  a short row of 10 pips and the number, for cards, lists and tables
//   JobProgress.rail(job, opts)  the job page's stage line: one rail of stage steps filling teal
// It also holds the one list of pipeline stages the job page and the Pipeline board share.
// Styles: .hs-pct* in components.css (tokens only, so Light and Teal modes work).
// Not loaded by the schedule board, Workers or the board job picker.
(function () {
  "use strict";

  // Pipeline order. design_ordering shows as Projects or Ordering (job.pipelineStage); the retired
  // "lead" reads as Quoted. Lost and Archived sit after a gap.
  var STAGES = [
    ["quoted", "Quoted"],
    ["won", "Won"],
    ["projects", "Projects"],
    ["ordering", "Ordering"],
    ["ready_to_cut", "Ready to cut"],
    ["on_board", "On board"],
    ["complete", "Complete"],
    ["invoiced", "Invoiced"],
    ["lost", "Lost"],
    ["archived", "Archived"],
  ];
  var RAIL = STAGES.slice(0, 8).map(function (s) { return s[0]; });
  var PIPS = 10;

  function node(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function pctOf(job) {
    var p = job ? job.percentComplete : null;
    return typeof p === "number" && isFinite(p) ? Math.max(0, Math.min(100, Math.round(p))) : null;
  }

  // A span with the pips and the number, the word (Lost), or null when there is nothing to show.
  // opts.compact: the number only, no pips (for tight table cells).
  function pips(job, opts) {
    opts = opts || {};
    var p = pctOf(job);
    if (p == null) {
      if (job && job.percentLabel) return node("span", "hs-pct hs-pct-word", job.percentLabel);
      return null;
    }
    var wrap = node("span", "hs-pct");
    wrap.title = p + "% complete";
    if (!opts.compact) {
      var row = node("span", "hs-pct-pips");
      row.setAttribute("aria-hidden", "true");
      var on = p > 0 ? Math.max(1, Math.floor(p / PIPS)) : 0;
      for (var i = 0; i < PIPS; i++) row.append(node("s", i < on ? "is-on" : ""));
      wrap.append(row);
    }
    wrap.append(node("span", "hs-pct-num", p + "%"));
    return wrap;
  }

  // The job page's stage line (look C). opts: {current (shown stage), targets (Set of stages this
  // user may move to), onMove(stage), label (text before Lost/Archived, default "Move to")}.
  // Returns {rail, readout, others}: the rail, the line under it, and the Lost/Archived steps.
  function rail(job, opts) {
    opts = opts || {};
    var cur = opts.current === "lead" ? "quoted" : opts.current;
    var targets = opts.targets || new Set();
    var p = pctOf(job);
    var curIdx = RAIL.indexOf(cur);
    var within = job && typeof job.percentWithin === "number" ? job.percentWithin : 1;
    // An archived job that was finished fills the whole rail; any other off-rail stage fills none.
    var fillTo = curIdx >= 0 ? curIdx : p === 100 ? RAIL.length : -1;
    var r = node("div", "hs-pct-rail");
    STAGES.slice(0, 8).forEach(function (s, i) {
      var seg;
      if (targets.has(s[0]) && s[0] !== cur) {
        seg = node("button", "hs-pct-seg");
        seg.type = "button";
        seg.title = "Move to " + s[1];
        seg.addEventListener("click", function () { if (opts.onMove) opts.onMove(s[0]); });
      } else {
        seg = node("span", "hs-pct-seg");
      }
      var fill = node("i");
      if (i < fillTo) seg.classList.add("is-full");
      else if (i === fillTo && curIdx >= 0) {
        seg.classList.add("is-current");
        seg.setAttribute("aria-current", "step");
        fill.style.width = Math.round(Math.max(0.04, Math.min(1, within)) * 100) + "%";
        if (within >= 1) seg.classList.add("is-full");
      } else seg.classList.add("is-later");
      seg.append(fill, node("em", null, s[1]));
      r.append(seg);
    });
    var readout = node("div", "hs-pct-readout");
    var curLabel = (STAGES.filter(function (s) { return s[0] === cur; })[0] || [cur, cur || ""])[1];
    readout.append(node("span", null, "Stage: " + stageName(job, cur, curLabel)));
    if (p != null) {
      var right = node("span");
      right.append(node("b", null, p + "%"), document.createTextNode(" complete"));
      readout.append(right);
    } else if (job && job.percentLabel) {
      readout.append(node("span", "hs-pct-readout-word", job.percentLabel));
    }
    var others = [];
    STAGES.slice(8).forEach(function (s) {
      var b;
      if (s[0] === cur) {
        b = node("span", "jo-stage-step is-current", stageName(job, s[0], s[1]));
        if (s[0] === "lost" && job && job.cancelledAt) b.title = cancelledNote(job);
        b.setAttribute("aria-current", "step");
      } else if (targets.has(s[0])) {
        b = node("button", "jo-stage-step", s[1]);
        b.type = "button";
        b.title = "Move to " + s[1];
        b.addEventListener("click", function () { if (opts.onMove) opts.onMove(s[0]); });
      } else {
        b = node("span", "jo-stage-step", s[1]);
      }
      others.push(b);
    });
    return { rail: r, readout: readout, others: others };
  }

  // 0.2.47: a cancelled job is stage Lost plus cancelledAt; it reads Cancelled wherever Lost would show.
  function stageName(job, stage, fallback) {
    if (stage === "lost" && job && job.cancelledAt) return "Cancelled";
    var hit = STAGES.filter(function (s) { return s[0] === stage; })[0];
    return hit ? hit[1] : fallback;
  }
  // "Cancelled 11 Dec 2026: reason" (or "Cancelled 11 Dec 2026"), or "" when the job is not cancelled.
  function cancelledNote(job) {
    if (!job || !job.cancelledAt) return "";
    var d = new Date(job.cancelledAt).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric", timeZone: "Australia/Sydney" });
    return "Cancelled " + d + (job.cancelledReason ? ": " + job.cancelledReason : "");
  }

  window.JobProgress = { STAGES: STAGES, pips: pips, rail: rail, stageName: stageName, cancelledNote: cancelledNote };
})();
