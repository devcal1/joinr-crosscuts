// The Ordering helper's Projects actions (Release 1.1, Todd 2026-12-07; docs/plans/agents-contracts.md
// "Release 1.1: Projects"). The same machinery as the Ordering kinds in actions.js (6.1 to 6.4): the
// model proposes, the person confirms the card (or it goes to Todd as a suggestion), and confirm runs
// the SAME lib/ function the project page, job page or Pipeline uses, as that person, audited
// "via Ordering helper".
//
// Rights are the page's own:
// - steps and check measures: users.admin, or jobs.edit with design.view (projectsteps.canWork);
// - materials and hardware lines: jobs.edit (routes/materials.js);
// - the project owner: users.admin, or jobs.edit with design.view (routes/projectjobs.js);
// - a stage move: jobs.edit (POST /api/job-records/:id/stage), the Pipeline's rules, never the admin
//   override.
// Every kind is offered only to people who can see jobs (jobs.view, `view`).
//
// Exported as a function of actions.js's small helpers so the two files share them without a cycle.
const projectjobs = require("../projectjobs");
const projectsteps = require("../projectsteps");
const jobstage = require("../jobstage");
const materials = require("../materials");
const invoices = require("../invoices");
const split = require("../invoicesplit");
const { can } = require("../httperror");

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const VIEW = ["jobs.view"];
const STEP_LABEL = projectsteps.STEP_LABEL;
const MOVE_TARGETS = ["quoted", "won", "projects", "ordering", "ready_to_cut", "lost", "archived"];
const DETAIL_FIELDS = ["colour", "finish", "supplier", "brand", "code"];
const stageLabel = (s) => split.STAGE_LABEL[s] || s || "(no stage)";

const canWork = (req) => projectsteps.canWork(req);
const canSetOwner = (req) => can(req, "users.admin") || (can(req, "jobs.edit") && can(req, "design.view"));

module.exports = function projectKinds(h) {
  const { int, text, date, hash, bad, conflict, jobLabel, obj } = h;

  function jobFull(db, jobId) {
    const j = db.prepare("SELECT * FROM jobs WHERE id = ?").get(jobId);
    if (!j) throw bad(`There is no job ${jobId}`);
    return j;
  }

  function userName(db, id) {
    if (id == null) return null;
    const u = db.prepare("SELECT display_name, username FROM users WHERE id = ?").get(id);
    return u ? u.display_name || u.username : `user ${id}`;
  }

  // ---- steps ----

  function stepRow(db, jobId, step) {
    return db.prepare("SELECT done_at, done_by FROM job_steps WHERE job_id = ? AND step = ?").get(jobId, step) || null;
  }
  const stepFp = (jobId, step, row) => hash(["step", jobId, step, row ? row.done_at : null]);

  // ---- check measures ----

  function cmRow(db, id) {
    const r = db
      .prepare("SELECT c.*, j.name AS job_name, j.job_number FROM check_measures c JOIN jobs j ON j.id = c.job_id WHERE c.id = ?")
      .get(id);
    if (!r) throw bad(`There is no check measure booking ${id}`);
    return r;
  }
  const cmFp = (r) => hash(["cm", r.id, r.status, r.date, r.time, r.host, r.notes]);
  const cmLabel = (r) => `Check measure ${r.date}${r.time ? ` ${r.time}` : ""}${r.host ? `, ${r.host}` : ""} (${r.status})`;

  function realDate(v, name, required) {
    const d = date(v, name);
    if (!d) {
      if (required) throw bad(`${name} is required (YYYY-MM-DD)`);
      return undefined;
    }
    if (!invoices.validDate(d)) throw bad(`${name} must be a real date`);
    return d;
  }

  function timeOf(v) {
    if (v === undefined || v === null || v === "") return undefined;
    if (typeof v !== "string" || !TIME.test(v)) throw bad("time must be HH:MM (24 hour)");
    return v;
  }

  // ---- materials lines ----

  function lineRow(db, id) {
    const r = db.prepare(`${materials.SELECT} WHERE m.id = ? AND m.removed_at IS NULL`).get(id);
    if (!r) throw bad(`There is no materials line ${id}`);
    return r;
  }
  const lineFp = (r) => hash(["material", r.id, r.colour, r.finish, r.brand, r.code, r.supplier, r.name, r.qty, r.removed_at, r.skip_order]);
  const isHardware = (r) => projectjobs.HARDWARE_SECTIONS.has(r.section);

  // ---- stage moves: what a move sets off ----

  // The invoice parts a move to `to` (a shown stage) would make due, mirroring invoices.syncReady.
  function invoicesFallingDue(db, job, to) {
    const at = split.idx(to);
    if (at < 0) return [];
    const any = db.prepare("SELECT 1 AS x FROM invoices WHERE job_id = ? LIMIT 1").get(job.id);
    if (!any) {
      if (at >= split.idx("complete")) return [];
      if (db.prepare("SELECT COUNT(*) AS n FROM week_rows WHERE job_id = ?").get(job.id).n > 1) return [];
    }
    const parts = split.forJob(job);
    const n = parts.length;
    const have = new Set(
      db
        .prepare("SELECT kind, part_no FROM invoices WHERE job_id = ? AND kind <> 'extra' AND status <> 'void'")
        .all(job.id)
        .map((inv) => Math.min(split.partNoOf(inv, n), n))
    );
    const out = [];
    parts.forEach((p, i) => {
      if (have.has(i + 1) || split.idx(p.ready) > at) return;
      out.push(
        `The ${p.label} invoice (${Number(p.pct.toFixed(2))}%) falls due and Accounts is told${job.value_cents == null ? " (it waits for the job value, which isn't set)" : ""}.`
      );
    });
    return out;
  }

  function invoicesFp(db, jobId) {
    return db.prepare("SELECT id, status, sent_date FROM invoices WHERE job_id = ? ORDER BY id").all(jobId).map((r) => [r.id, r.status, r.sent_date]);
  }

  const stageFp = (db, j) => hash(["stage", j.id, j.stage, j.sent_to_ordering_at || null, Number(j.archived), invoicesFp(db, j.id)]);

  // Checks the Pipeline's rules (jobstage.moveStoredStage without the admin override) and lists what
  // the move sets off. Throws the same refusals the page would get.
  function stagePlan(db, job, to) {
    if (typeof to !== "string" || !MOVE_TARGETS.includes(to)) {
      throw bad(`to must be one of ${MOVE_TARGETS.join(", ")} (On board, Complete and Invoiced are set by the board and Accounts)`);
    }
    const from = jobstage.pipelineStage(job);
    const shownFrom = from === "lead" ? "quoted" : from;
    if (shownFrom === to) throw conflict(`The job is already at ${stageLabel(to)}`);
    const storedTo = jobstage.VIRTUAL_STAGES.includes(to) ? "design_ordering" : to;
    const current = job.stage == null ? null : job.stage;
    const finished = current === "complete" || current === "invoiced";
    const rows = jobstage.hasCurrentOrFutureRows(db, job.id);
    if (current === "on_board" || (!finished && rows)) throw conflict("This job is on the board; it moves from the board");
    if (storedTo !== current && !jobstage.allowedTargets(current).includes(storedTo)) throw conflict("Complete and invoiced jobs can only be archived");

    const effects = [];
    const dateCol = jobstage.STAGE_DATE[storedTo];
    if (storedTo !== current && dateCol && !job[dateCol]) effects.push(`Sets the ${stageLabel(storedTo)} date to today.`);
    const inBacklog = !!db.prepare("SELECT 1 AS x FROM backlog WHERE job_id = ?").get(job.id);
    if (storedTo === "ready_to_cut" && !rows && !inBacklog) effects.push("Puts the job at the end of the board's To start list.");
    if ((current === "ready_to_cut" && storedTo !== "ready_to_cut") || to === "archived" || to === "lost") {
      if (inBacklog && !rows) effects.push("Takes the job off the board's To start list.");
    }
    if (to === "archived") effects.push("Archives the job: it leaves the Pipeline and the live job lists.");
    if (current === "archived" && to !== "archived") effects.push("Brings the job back from the archive.");
    if (to === "won" && job.project_owner_id == null) effects.push("The job has no project owner, so the admins get a bell asking for one.");
    if (to === "ordering" && !job.sent_to_ordering_at) {
      effects.push("Marks it sent to Ordering by hand. No order lines are made (Send to Ordering on the project page makes them).");
    }
    if (to === "projects" && job.sent_to_ordering_at) effects.push("Clears the sent-to-Ordering mark. Order lines already made stay as they are.");
    const due = invoicesFallingDue(db, job, to);
    const held = invoices.heldFor(db, job.id, to);
    const heldText = held
      ? `The ${held.label} invoice (${Number(Number(held.pct).toFixed(2))}%) hasn't been sent yet; this move goes past ${stageLabel(held.next)} without it.`
      : null;
    return { from: shownFrom, to, effects, due, heldText };
  }

  return {
    set_project_step: {
      title: "Project step",
      keys: ["users.admin", "jobs.edit"],
      allowed: canWork,
      view: VIEW,
      typed: false,
      suggest: true,
      description:
        "Propose ticking (done true) or unticking (done false) one project step on a job: drawn, check_measured or nested. (Order list ready is not a tick: it follows the finalised order list.) One call per step.",
      input_schema: obj(
        { jobId: { type: "integer" }, step: { type: "string", enum: projectsteps.STEPS }, done: { type: "boolean" } },
        ["jobId", "step", "done"]
      ),
      prepare(db, i) {
        const j = jobFull(db, int(i.jobId, "jobId"));
        if (!projectsteps.STEPS.includes(i.step)) throw bad(`step must be one of ${projectsteps.STEPS.join(", ")}`);
        if (typeof i.done !== "boolean") throw bad("done must be true or false");
        const row = stepRow(db, j.id, i.step);
        if (!!row === i.done) throw conflict(`${STEP_LABEL[i.step]} is already ${i.done ? "ticked" : "not ticked"}`);
        const before = row ? `ticked by ${userName(db, row.done_by) || "someone"} ${String(row.done_at).slice(0, 10)}` : "not ticked";
        return {
          payload: { jobId: j.id, step: i.step, done: i.done },
          fingerprint: stepFp(j.id, i.step, row),
          preview: {
            job: jobLabel(j),
            jobId: j.id,
            lines: [STEP_LABEL[i.step]],
            changes: [`${before} -> ${i.done ? "ticked" : "not ticked"}`, ...(i.done ? [] : ["The untick is kept in the audit log."])],
          },
        };
      },
      refingerprint(db, p) {
        return stepFp(p.jobId, p.step, stepRow(db, p.jobId, p.step));
      },
      run(db, req, p) {
        projectsteps.setStep(db, req, p.jobId, p.step, p.done);
        return { job: { id: p.jobId } };
      },
    },

    book_check_measure: {
      title: "Book check measure",
      keys: ["users.admin", "jobs.edit"],
      allowed: canWork,
      view: VIEW,
      typed: false,
      suggest: true,
      description: "Propose booking a check measure for a job: date, optional time (HH:MM, 24 hour), host (who goes; default the person) and notes.",
      input_schema: obj(
        { jobId: { type: "integer" }, date: { type: "string", description: "YYYY-MM-DD" }, time: { type: "string" }, host: { type: "string" }, notes: { type: "string" } },
        ["jobId", "date"]
      ),
      prepare(db, i, req) {
        const j = jobFull(db, int(i.jobId, "jobId"));
        const p = {
          jobId: j.id,
          date: realDate(i.date, "date", true),
          time: timeOf(i.time),
          host: text(i.host, "host", { max: 200 }) || undefined,
          notes: text(i.notes, "notes", { max: 2000 }) || undefined,
        };
        const host = p.host || (req.user && (req.user.displayName || req.user.username)) || "";
        return {
          payload: p,
          fingerprint: null,
          preview: {
            job: jobLabel(j),
            jobId: j.id,
            lines: [`Check measure ${p.date}${p.time ? ` at ${p.time}` : ""}${host ? `, ${host}` : ""}`, ...(p.notes ? [p.notes] : [])],
            changes: ["Shows on the Planner on the Projects layer."],
          },
        };
      },
      run(db, req, p) {
        const cm = projectsteps.bookCheckMeasure(db, req, p.jobId, { date: p.date, time: p.time, host: p.host, notes: p.notes });
        return { job: { id: p.jobId }, checkMeasureId: cm.id };
      },
    },

    update_check_measure: {
      title: "Check measure",
      keys: ["users.admin", "jobs.edit"],
      allowed: canWork,
      view: VIEW,
      typed: false,
      suggest: true,
      description:
        "Propose changing one check measure booking (checkMeasureId from check_measures or project_status): status done (also ticks Check measured) or cancelled, and/or a new date, time or notes.",
      input_schema: obj(
        {
          checkMeasureId: { type: "integer" },
          status: { type: "string", enum: ["done", "cancelled"] },
          date: { type: "string", description: "YYYY-MM-DD" },
          time: { type: "string", description: "HH:MM, or empty to clear" },
          notes: { type: "string" },
        },
        ["checkMeasureId"]
      ),
      prepare(db, i) {
        const r = cmRow(db, int(i.checkMeasureId, "checkMeasureId"));
        if (r.status === "cancelled") throw conflict("A cancelled check measure can't be changed");
        const patch = {};
        const changes = [];
        if (i.status !== undefined) {
          if (!["done", "cancelled"].includes(i.status)) throw bad("status must be done or cancelled");
          if (i.status !== r.status) {
            patch.status = i.status;
            changes.push(`status: ${r.status} -> ${i.status}`);
          }
        }
        const d = realDate(i.date, "date", false);
        if (d && d !== r.date) {
          patch.date = d;
          changes.push(`date: ${r.date} -> ${d}`);
        }
        if (i.time !== undefined) {
          const t = i.time === "" ? null : timeOf(i.time);
          if ((t || null) !== (r.time || null)) {
            patch.time = t;
            changes.push(`time: ${r.time || "(none)"} -> ${t || "(none)"}`);
          }
        }
        const n = text(i.notes, "notes", { max: 2000 });
        if (n !== undefined && n !== (r.notes || "")) {
          patch.notes = n;
          changes.push(`notes: ${r.notes || "(none)"} -> ${n || "(none)"}`);
        }
        if (!changes.length) throw bad("Nothing would change");
        if (patch.status === "done" && !stepRow(db, r.job_id, "check_measured")) changes.push("Also ticks Check measured.");
        if (patch.status === "cancelled") changes.push("A cancelled booking can't be changed back.");
        return {
          payload: { checkMeasureId: r.id, jobId: r.job_id, patch },
          fingerprint: cmFp(r),
          preview: { job: r.job_number ? `${r.job_name} (${r.job_number})` : r.job_name, jobId: r.job_id, lines: [cmLabel(r)], changes },
        };
      },
      refingerprint(db, p) {
        return cmFp(cmRow(db, p.checkMeasureId));
      },
      run(db, req, p) {
        projectsteps.updateCheckMeasure(db, req, p.checkMeasureId, p.patch);
        return { job: { id: p.jobId } };
      },
    },

    add_material_line: {
      title: "Add project line",
      keys: ["jobs.edit"],
      view: VIEW,
      typed: false,
      suggest: true,
      description:
        "Propose adding one line to a job's project page. Sections: boards, edging, doors, benchtop, handles, hardware, drawers, room_extras, paint, other. Materials lines take colour, finish, supplier; hardware and handles lines take brand, code, supplier. One call per line.",
      input_schema: obj(
        {
          jobId: { type: "integer" },
          section: { type: "string", enum: materials.SECTIONS.map((s) => s.id) },
          name: { type: "string" },
          qty: { type: "number" },
          unit: { type: "string" },
          notes: { type: "string" },
          colour: { type: "string" },
          finish: { type: "string" },
          brand: { type: "string" },
          code: { type: "string" },
          supplier: { type: "string" },
        },
        ["jobId", "section", "name"]
      ),
      prepare(db, i) {
        const j = jobFull(db, int(i.jobId, "jobId"));
        if (Number(j.archived) === 1) throw conflict("That job is archived");
        if (!materials.SECTIONS.some((s) => s.id === i.section)) throw bad(`section must be one of ${materials.SECTIONS.map((s) => s.id).join(", ")}`);
        let qty;
        if (i.qty !== undefined && i.qty !== null) {
          qty = Number(i.qty);
          if (!Number.isFinite(qty) || qty < 0 || qty > 1000000) throw bad("qty must be a number from 0 up");
        }
        const p = {
          jobId: j.id,
          section: i.section,
          name: text(i.name, "name", { max: 300, required: true }),
          qty,
          unit: text(i.unit, "unit", { max: 30 }) || undefined,
          notes: text(i.notes, "notes", { max: 1000 }) || undefined,
        };
        for (const k of DETAIL_FIELDS) {
          const v = text(i[k], k, { max: k === "supplier" ? 200 : 100 });
          if (v) p[k] = v;
        }
        const details = DETAIL_FIELDS.filter((k) => p[k]).map((k) => `${k} ${p[k]}`);
        const list = projectjobs.listState(db, j.id);
        const sectionLabel = (materials.SECTIONS.find((s) => s.id === p.section) || {}).label || p.section;
        return {
          payload: p,
          fingerprint: null,
          preview: {
            job: jobLabel(j),
            jobId: j.id,
            lines: [`${sectionLabel}: ${p.name}${p.qty != null ? ` x ${p.qty}${p.unit ? ` ${p.unit}` : ""}` : ""}${details.length ? `, ${details.join(", ")}` : ""}`],
            changes: list.current ? [`The order list will show Changed since revision ${list.current.revision}.`] : [],
          },
        };
      },
      run(db, req, p) {
        const line = materials.create(db, req, p.jobId, p);
        return { job: { id: p.jobId }, lineId: line.id };
      },
    },

    set_line_details: {
      title: "Project line details",
      keys: ["jobs.edit"],
      view: VIEW,
      typed: false,
      suggest: true,
      description:
        "Propose setting the details on one project line (lineId from project_lines): colour, finish, supplier for materials; brand, code, supplier for hardware and handles. An empty text clears a field.",
      input_schema: obj(
        { lineId: { type: "integer" }, colour: { type: "string" }, finish: { type: "string" }, supplier: { type: "string" }, brand: { type: "string" }, code: { type: "string" } },
        ["lineId"]
      ),
      prepare(db, i) {
        const r = lineRow(db, int(i.lineId, "lineId"));
        const j = jobFull(db, r.job_id);
        const patch = {};
        const changes = [];
        for (const k of DETAIL_FIELDS) {
          if (i[k] === undefined) continue;
          const v = text(i[k], k, { max: k === "supplier" ? 200 : 100 });
          const cur = r[k] || "";
          if (v !== cur) {
            patch[k] = v;
            changes.push(`${k}: ${cur || "(none)"} -> ${v || "(none)"}`);
          }
        }
        if (!changes.length) throw bad("Nothing would change");
        const line = materials.present(r);
        if (line.ordered && !line.orderLock) changes.push("This line is on the order card, still To order: the card changes when someone presses Save & send on the job's Orders & materials tab.");
        else if (line.ordered) changes.push("This line is already ordered: its order line doesn't change. Tell Ordering, who can edit it on Orders.");
        const list = projectjobs.listState(db, j.id);
        if (list.current && !list.changed) changes.push(`The order list will show Changed since revision ${list.current.revision}.`);
        return {
          payload: { jobId: j.id, lineId: r.id, patch },
          fingerprint: lineFp(r),
          preview: {
            job: jobLabel(j),
            jobId: j.id,
            lines: [`${isHardware(r) ? "Hardware" : "Materials"}: ${r.name}${r.qty != null ? ` x ${r.qty}${r.unit ? ` ${r.unit}` : ""}` : ""}`],
            changes,
          },
        };
      },
      refingerprint(db, p) {
        return lineFp(lineRow(db, p.lineId));
      },
      run(db, req, p) {
        materials.update(db, req, p.jobId, p.lineId, p.patch);
        return { job: { id: p.jobId } };
      },
    },

    set_project_owner: {
      title: "Project owner",
      keys: ["users.admin", "jobs.edit"],
      allowed: canSetOwner,
      view: VIEW,
      typed: false,
      suggest: true,
      description:
        "Propose setting or changing a job's project owner (ownerId from project_owners), or null for no owner. A Won job given an owner moves to Projects.",
      input_schema: obj({ jobId: { type: "integer" }, ownerId: { type: ["integer", "null"] } }, ["jobId", "ownerId"]),
      prepare(db, i) {
        const j = jobFull(db, int(i.jobId, "jobId"));
        let owner = null;
        if (i.ownerId !== null && i.ownerId !== undefined) {
          const id = int(i.ownerId, "ownerId");
          owner = projectjobs.owners(db).find((o) => o.id === id);
          if (!owner) throw bad("The owner must be an active user with Projects access (see project_owners)");
        } else if (i.ownerId === undefined) {
          throw bad("ownerId is required (a user id, or null for no owner)");
        }
        const next = owner ? owner.id : null;
        if ((j.project_owner_id == null ? null : j.project_owner_id) === next) throw conflict(`${owner ? owner.name : "Nobody"} is already the owner`);
        const changes = [`Owner: ${userName(db, j.project_owner_id) || "(none)"} -> ${owner ? owner.name : "(none)"}`];
        if (owner) changes.push(`${owner.name} gets a bell (unless they set it themselves).`);
        let warning;
        if (owner && jobstage.pipelineStage(j) === "won") {
          changes.push("Moves the job from Won to Projects.");
          const due = invoicesFallingDue(db, j, "projects");
          if (due.length) warning = due.join(" ");
        }
        return {
          payload: { jobId: j.id, ownerId: next },
          fingerprint: hash(["owner", j.id, j.project_owner_id, j.stage, j.sent_to_ordering_at || null]),
          preview: { job: jobLabel(j), jobId: j.id, changes, ...(warning ? { warning } : {}) },
        };
      },
      refingerprint(db, p) {
        const j = jobFull(db, p.jobId);
        return hash(["owner", j.id, j.project_owner_id, j.stage, j.sent_to_ordering_at || null]);
      },
      run(db, req, p) {
        projectjobs.setOwner(db, req, p.jobId, p.ownerId);
        return { job: { id: p.jobId } };
      },
    },

    move_job_stage: {
      title: "Move stage",
      keys: ["jobs.edit"],
      view: VIEW,
      typed: true,
      warning: "A stage move can't simply be undone.",
      suggest: true,
      description:
        "Propose moving a job to another Pipeline stage, by the Pipeline's rules: quoted, won, projects, ordering, ready_to_cut, lost or archived (On board, Complete and Invoiced come from the board and Accounts). The person types CONFIRM. One call per job.",
      input_schema: obj({ jobId: { type: "integer" }, to: { type: "string", enum: MOVE_TARGETS } }, ["jobId", "to"]),
      prepare(db, i) {
        const j = jobFull(db, int(i.jobId, "jobId"));
        const plan = stagePlan(db, j, i.to);
        const orange = [...plan.due, ...(plan.heldText ? [plan.heldText] : [])];
        return {
          payload: { jobId: j.id, from: jobstage.pipelineStage(j), to: plan.to },
          fingerprint: stageFp(db, j),
          preview: {
            job: jobLabel(j),
            jobId: j.id,
            lines: [`${stageLabel(plan.from)} -> ${stageLabel(plan.to)}`],
            changes: plan.effects.length ? plan.effects : ["Nothing else changes."],
            warning: ["A stage move can't simply be undone.", ...orange].join(" "),
          },
        };
      },
      refingerprint(db, p) {
        return stageFp(db, jobFull(db, p.jobId));
      },
      run(db, req, p) {
        const r = jobstage.moveStage(db, p.jobId, { stage: p.to, from: p.from }, req);
        return { job: { id: p.jobId }, from: r.from, to: r.to };
      },
    },
  };
};
