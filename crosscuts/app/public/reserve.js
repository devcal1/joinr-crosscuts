// Stock > Reserved for jobs (/stock.html#reserved; its own page, To reserve, before 0.2.61;
// docs/plans/m27-contracts.md section 5): the reservations to label, those waiting to be cut, the jobs
// cut 100%, and the boards and edge tape with stock reserved. It talks to /api/reservations and
// /api/workshop/cut. The server checks every action; this hides what the user can't do. Text only.
(function () {
  "use strict";

  const { el, can, plural, errText, send, setStatus, guardedRun, dialog, numText } = window.StockCount.ui;
  const num = (q) => (q == null ? "–" : String(Math.round(q * 2) / 2));
  const half = (q) => (q == null ? null : Math.round(q * 2) / 2);

  function stamp(iso) {
    try {
      return new Date(iso).toLocaleDateString("en-AU", { timeZone: "Australia/Sydney", day: "numeric", month: "short" });
    } catch (e) {
      return String(iso).slice(0, 10);
    }
  }

  // page: stale(id), changed(list) (stock.js).
  function create(host, page) {
    let data = null;
    let all = false; // the whole stock table, not only what is reserved
    let seq = 0;
    const ticked = new Set(); // jobs ticked as cut and not yet recorded: kept when the list reloads

    const section = (id, title, cls) => el("section", { class: "st-group" },
      el("div", { class: "hs-sectionbar st-bar" + (cls || "") },
        el("h2", { id: id + "H", tabindex: "-1" }, title + " ", el("span", { id: id + "N", class: "hs-badge hs-badge-na" }))),
      el("div", { id }));
    const root = el("section", { id: "rvSheet", class: "st-sheet", "aria-label": "Reserved for jobs", hidden: true },
      el("details", { class: "st-how" }, el("summary", { text: "How this works" }),
        el("p", { text: "Boards and edge tape Ordering has reserved from stock for a job. Label the stock for the job, then press Labelled. At the end of each shift, tick the jobs that have been cut 100%: all their reserved stock then comes off on hand, labelled or not. Edge tape is reserved from the edge tape on the Boards list, not from the Edge tape list." })),
      section("rvLabel", "To label", " hs-sectionbar-orange"),
      section("rvHeld", "Labelled, waiting to be cut"),
      section("rvCut", "Jobs cut 100%"),
      section("rvStock", "Boards and edge tape with stock reserved"));
    host.append(root);
    const part = (id) => root.querySelector("#" + id);

    // msg: the words, or a function that makes them from the server's answer. Any refusal reloads, so
    // the list shows what changed elsewhere, with its sentence.
    async function act(fn, msg) {
      let said;
      let kind = "ok";
      try {
        const r = await fn();
        said = typeof msg === "function" ? msg(r) : msg;
      } catch (e) {
        said = errText(e);
        kind = "err";
      }
      page.stale("boards"); // reserved, free and on hand on the Boards list
      if (await load(true)) setStatus(said, kind);
    }

    function resRow(r, toLabel) {
      const what = `${num(r.qty)} ${r.unit} of ${r.board}`;
      const by = (w, p) => (p ? `${w} by ${p.by.name}, ${stamp(p.at)}` : "");
      const acts = el("span", { class: "rv-acts" });
      if (data.canRelease) {
        const b = el("button", { type: "button", class: "st-linkbtn", text: "Release", "aria-label": `Release ${what} for ${r.jobName}` });
        b.addEventListener("click", () => guardedRun(b, async () => {
          const ok = await dialog({
            title: `Release ${what}?`,
            note: `It goes back to free stock and is no longer held for ${r.jobName}.`,
            submit: "Release",
            focus: "cancel",
            run: () => send("POST", `/api/reservations/${r.id}/release`, {}),
          });
          if (ok) await act(async () => {}, "Released back to free stock.");
        }));
        acts.append(b);
      }
      if (toLabel && data.canConfirm) {
        const b = el("button", { type: "button", class: "hs-btn hs-btn-primary", text: "Labelled", "aria-label": `Labelled: ${what} for ${r.jobName}` });
        b.addEventListener("click", () => guardedRun(b, () => act(() => send("POST", `/api/reservations/${r.id}/confirm`, {}), `Labelled for ${r.jobName}: ${what}.`)));
        acts.append(b);
      }
      return el("div", { class: "rv-row" },
        can("jobs.view") ? el("a", { class: "rv-job", href: `/job.html?id=${r.jobId}#reservations`, text: r.jobName }) : el("span", { class: "rv-job", text: r.jobName }),
        el("span", { class: "rv-what" }, r.board,
          r.line ? el("small", { text: `For ${r.line}` }) : null,
          el("small", { text: [by("Reserved", r.reserved), toLabel ? "" : by("Labelled", r.confirmed)].filter(Boolean).join(" · ") })),
        el("span", { class: "rv-qty", text: `${num(r.qty)} ${r.unit}` }),
        acts);
    }

    const rows = (list, toLabel) => (list.length ? el("div", { class: "st-wrap" }, ...list.map((r) => resRow(r, toLabel)))
      : el("p", { class: "st-quiet", text: toLabel ? "Nothing to label." : "Nothing waiting." }));

    // "Recorded 2 jobs as cut 100%. 1 job was already recorded as cut." from the server's cut and skipped lists.
    function recorded(r) {
      const s = r.skipped.length;
      const again = s ? `${plural(s, "job was", "jobs were")} already recorded as cut.` : "";
      return r.cut.length ? `Recorded ${plural(r.cut.length, "job", "jobs")} as cut 100%. ${again}`.trim() : again;
    }

    // "6 sheets and 2 rolls come off on hand · 1 item not labelled yet"
    function cutText(j) {
      if (!j.reservations.length) return "Nothing reserved";
      const by = new Map();
      for (const r of j.reservations) by.set(r.kind, (by.get(r.kind) || 0) + r.qty);
      const bits = [...by].map(([kind, q]) => `${num(q)} ${kind === "edge" ? (q === 1 ? "roll" : "rolls") : q === 1 ? "sheet" : "sheets"}`);
      const one = by.size === 1 && [...by.values()][0] === 1;
      const waiting = j.reservations.filter((r) => r.status === "reserved").length;
      return `${bits.join(" and ")} ${one ? "comes" : "come"} off on hand` + (waiting ? ` · ${j.reservations.length === 1 ? "not labelled yet" : `${plural(waiting, "item", "items")} not labelled yet`}` : "");
    }

    function cutList() {
      if (!data.toCut.length) return [el("p", { class: "st-quiet", text: "No jobs to mark cut." })];
      for (const id of [...ticked]) if (!data.toCut.some((j) => j.jobId === id)) ticked.delete(id);
      const picks = data.toCut.map((j) => {
        const body = [el("span", { class: "rv-job", text: j.name }), el("span", { class: "rv-what" }, el("small", { text: cutText(j) }))];
        if (!data.canConfirm) return el("div", { class: "rv-row rv-pick" }, ...body);
        const cb = el("input", { type: "checkbox", value: String(j.jobId) });
        cb.checked = ticked.has(j.jobId);
        cb.addEventListener("change", () => ticked[cb.checked ? "add" : "delete"](j.jobId));
        return el("label", { class: "rv-row rv-pick" }, cb, ...body);
      });
      const out = [el("div", { class: "st-wrap" }, ...picks)];
      if (data.canConfirm) {
        const b = el("button", { type: "button", class: "hs-btn hs-btn-primary", text: "Record cut 100%" });
        b.addEventListener("click", () => guardedRun(b, async () => {
          const ids = [...ticked];
          if (!ids.length) {
            setStatus("Tick the jobs cut 100% first.", "err");
            return;
          }
          let answer = null;
          const ok = await dialog({
            title: `Record ${plural(ids.length, "job", "jobs")} as cut 100%?`,
            note: `${data.toCut.filter((j) => ticked.has(j.jobId)).map((j) => j.name).join(", ")}. All their reserved stock comes off on hand, labelled or not.`,
            submit: "Record cut 100%",
            run: async () => { answer = await send("POST", "/api/workshop/cut", { jobIds: ids }); },
          });
          if (!ok) return;
          ticked.clear();
          await act(async () => answer, recorded);
        }));
        out.push(el("div", { class: "st-finish" }, el("span", { class: "st-left", text: "Tick the jobs cut 100% this shift. End of shift has the same list." }), b));
      }
      return out;
    }

    function stockTable() {
      if (!data.stock.length) return [el("p", { class: "st-quiet", text: "No boards or edge tape on the list yet." })];
      const held = data.stock.filter((s) => s.reserved > 0);
      const list = all ? data.stock : held;
      const links = el("div", { class: "st-links" });
      if (data.stock.length > held.length) {
        const b = el("button", { type: "button", class: "st-linkbtn", id: "rvAll", text: all ? "Show only stock that is reserved" : `Show all ${data.stock.length}` });
        b.addEventListener("click", () => {
          all = !all;
          part("rvStock").replaceChildren(...stockTable());
          part("rvAll").focus({ preventScroll: true });
        });
        links.append(b);
      }
      if (can("stock.count") || can("stock.order")) links.append(el("a", { class: "st-linkbtn", href: "/stock.html#boards/list", text: "Edit the Boards list and on hand" }));
      return [list.length ? el("div", { class: "st-wrap" }, el("table", { class: "st-table rv-table" },
        el("thead", null, el("tr", null, ...["Item", "On hand", "Reserved", "Free"].map((t, i) => el("th", { scope: "col", class: i ? "st-c-num" : "st-c-item", text: t })))),
        el("tbody", null, ...list.map((s) => el("tr", null,
          el("td", { class: "st-c-item" }, el("span", { class: "st-item", text: s.name }), s.kind === "edge" ? el("span", { class: "st-meta", text: "Edge tape (rolls)" }) : null),
          ...[s.onHand, s.reserved, s.free].map((q) => el("td", { class: "st-c-num" }, numText(half(q)))))))))
        : el("p", { class: "st-quiet", text: "No stock is reserved." }), links];
    }

    function badge(id, text, attend) {
      const b = part(id + "N");
      b.textContent = text;
      b.className = "hs-badge " + (attend ? "hs-badge-check" : "hs-badge-na");
    }

    function render() {
      part("rvLabel").replaceChildren(rows(data.toLabel, true));
      part("rvHeld").replaceChildren(rows(data.reservedNotCut, false));
      part("rvCut").replaceChildren(...cutList());
      part("rvStock").replaceChildren(...stockTable());
      badge("rvLabel", String(data.toLabel.length), data.toLabel.length > 0);
      badge("rvHeld", String(data.reservedNotCut.length));
      const holding = data.toCut.filter((j) => j.reservations.length).length;
      badge("rvCut", holding ? plural(holding, "job holds stock", "jobs hold stock") : String(data.toCut.length));
      badge("rvStock", `${data.stock.filter((s) => s.reserved > 0).length} of ${data.stock.length}`);
      page.changed(list);
    }

    async function load() {
      const mine = ++seq;
      try {
        const d = await api("/api/reservations");
        if (mine !== seq) return false;
        data = d;
      } catch (e) {
        if (mine === seq) setStatus(`Reserved for jobs: ${errText(e)}`, "err");
        return false;
      }
      render();
      return true;
    }

    const list = {
      id: "reserved",
      name: "Reserved for jobs",
      root,
      period: null,
      mode: "count",
      view: null,
      load,
      start() {},
      setMode() {},
      goCut() {
        const h = part("rvCutH");
        h.scrollIntoView({ block: "center" });
        h.focus({ preventScroll: true });
      },
      show(on) { root.hidden = !on; },
      flush() {},
      stale() {},
      pending: () => false,
      tile: () => (data ? { toLabel: data.toLabel.length } : null),
    };
    return list;
  }

  window.StockReserved = { create };
})();
