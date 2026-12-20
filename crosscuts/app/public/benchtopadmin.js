// Settings > Benchtop lists (/settings.html#benchtop; docs/plans/m21-benchtop-designer.md): the materials
// and edge finishes for the benchtop designer. A row reads as text; Edit opens its boxes, with Save (PATCH)
// and Cancel, and Add opens an empty row at the foot (POST). Nothing is deleted: Shown off hides it from new
// choices. Admins only (users.admin). Text goes in through textContent and input values.
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  let lists = { materials: [], finishes: [], marks: [] };
  const BODY = { materials: "baMat", finishes: "baFin" };
  const MARK = { X: "unfinished", "//": "finished", "[]": "square" };
  const open = new Set(); // the rows being edited: "materials3", "finishesnew"

  function el(tag, props, ...kids) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === "class") node.className = v;
      else if (k === "text") node.textContent = v;
      else if (k === "checked") node.checked = !!v;
      else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
      else if (v === true) node.setAttribute(k, "");
      else if (v !== false && v != null) node.setAttribute(k, v);
    }
    for (const kid of kids) if (kid != null) node.append(kid);
    return node;
  }

  function status(msg, err) {
    $("baStatus").textContent = msg || "";
    $("baStatus").className = "ba-status" + (err ? " err" : "");
  }

  const input = (value, attrs) => el("input", Object.assign({ class: "hs-input", value: value == null ? "" : String(value) }, attrs || {}));
  const rowOf = (key) => document.querySelector(`tr[data-row="${key}"]`);
  const controls = (tr) => [...tr.querySelectorAll("input, select")];

  async function send(kind, item, body, btn) {
    const key = kind + (item ? item.id : "new");
    btn.disabled = true;
    try {
      if (item) await api(`/api/benchtop-lists/${kind}/${item.id}`, { method: "PATCH", body: JSON.stringify(body) });
      else await api(`/api/benchtop-lists/${kind}`, { method: "POST", body: JSON.stringify(body) });
      open.delete(key);
      lists = await api("/api/benchtop-lists");
      draw();
      status(item ? "Saved." : "Added.");
    } catch (e) {
      btn.disabled = false;
      status(e instanceof TypeError ? "Couldn't reach the server. Try again." : e.message, true);
    }
  }

  // Opens one row's boxes, or shuts them again, leaving the other open rows as they are.
  function edit(key, on) {
    if (on) open.add(key);
    else open.delete(key);
    status("");
    draw();
    const tr = rowOf(key);
    const at = tr && (on ? controls(tr)[0] : tr.querySelector("button"));
    if (at) at.focus();
  }

  const shown = (x) => (x.active ? "Yes" : "Hidden");
  const editCell = (key, what) => el("td", { class: "ba-act" }, el("button", { type: "button", class: "hs-btn hs-btn-sm", text: "Edit", "aria-label": "Edit " + what, onclick: () => edit(key, true) }));
  const saveCell = (kind, item, body) => {
    const key = kind + (item ? item.id : "new");
    return el("td", { class: "ba-act" },
      el("button", { type: "button", class: "hs-btn hs-btn-sm hs-btn-primary", text: item ? "Save" : "Add", onclick: (e) => send(kind, item, body(), e.currentTarget) }),
      " ", el("button", { type: "button", class: "hs-btn hs-btn-sm", text: "Cancel", onclick: () => edit(key, false) }));
  };

  function matText(m) {
    return el("tr", { "data-row": "materials" + m.id, class: m.active ? "" : "ba-hidden" },
      el("td", { text: m.supplier }), el("td", { text: m.range }), el("td", { text: m.colour }), el("td", { text: String(m.thickness) }), el("td", { text: shown(m) }),
      editCell("materials" + m.id, [m.supplier, m.range, m.colour].filter(Boolean).join(" ")));
  }

  function matEdit(m) {
    const sup = input(m && m.supplier, { maxlength: 120, "aria-label": "Supplier" });
    const rng = input(m && m.range, { maxlength: 120, "aria-label": "Range" });
    const col = input(m && m.colour, { maxlength: 120, "aria-label": "Colour" });
    const th = input(m ? m.thickness : 20, { type: "number", min: 5, max: 200, "aria-label": "Thickness" });
    const act = el("input", { type: "checkbox", checked: m ? m.active : true, "aria-label": "Shown" });
    const body = () => ({ supplier: sup.value, range: rng.value, colour: col.value, thickness: Math.round(Number(th.value)), active: act.checked });
    return el("tr", { "data-row": "materials" + (m ? m.id : "new"), "data-edit": "" },
      el("td", {}, sup), el("td", {}, rng), el("td", {}, col), el("td", {}, th), el("td", {}, act), saveCell("materials", m, body));
  }

  function finText(f) {
    return el("tr", { "data-row": "finishes" + f.id, class: f.active ? "" : "ba-hidden" },
      el("td", {}, el("b", { text: f.code })), el("td", { text: f.name }), el("td", { text: `${f.mark} ${MARK[f.mark] || ""}` }),
      el("td", { text: f.waterfall ? "Asks for the drop" : "" }), el("td", { text: String(f.sort) }), el("td", { text: shown(f) }), editCell("finishes" + f.id, f.name));
  }

  function finEdit(f) {
    const code = input(f && f.code, { maxlength: 12, "aria-label": "Code" });
    const name = input(f && f.name, { maxlength: 80, "aria-label": "Name" });
    const mark = el("select", { class: "hs-input", "aria-label": "Mark" }, ...lists.marks.map((s) => el("option", { value: s, text: `${s} ${MARK[s] || ""}` })));
    mark.value = f ? f.mark : "//";
    const wf = el("input", { type: "checkbox", checked: f ? f.waterfall : false, "aria-label": "Waterfall" });
    const sort = input(f ? f.sort : 0, { type: "number", min: 0, max: 999, "aria-label": "Order" });
    const act = el("input", { type: "checkbox", checked: f ? f.active : true, "aria-label": "Shown" });
    const body = () => ({ code: code.value, name: name.value, mark: mark.value, waterfall: wf.checked, sort: Math.round(Number(sort.value)) || 0, active: act.checked });
    return el("tr", { "data-row": "finishes" + (f ? f.id : "new"), "data-edit": "" },
      el("td", {}, code), el("td", {}, name), el("td", {}, mark), el("td", {}, wf), el("td", {}, sort), el("td", {}, act), saveCell("finishes", f, body));
  }

  // A row already open is put back as it stands, so saving or opening another never loses what is typed in it.
  function draw() {
    for (const [kind, text, boxes, cols] of [["materials", matText, matEdit, 6], ["finishes", finText, finEdit, 7]]) {
      const keep = new Map([...$(BODY[kind]).querySelectorAll("tr[data-edit]")].map((tr) => [tr.dataset.row, tr]));
      const row = (item) => {
        const key = kind + (item ? item.id : "new");
        return open.has(key) ? keep.get(key) || boxes(item) : item && text(item);
      };
      const out = [...lists[kind].map(row), row(null)].filter(Boolean);
      $(BODY[kind]).replaceChildren(...(out.length ? out : [el("tr", {}, el("td", { colspan: cols, class: "text-muted", text: "None yet." }))]));
    }
    $("baMatAdd").disabled = open.has("materialsnew");
    $("baFinAdd").disabled = open.has("finishesnew");
  }

  $("baMatAdd").addEventListener("click", () => edit("materialsnew", true));
  $("baFinAdd").addEventListener("click", () => edit("finishesnew", true));

  (async () => {
    await (window.cc && window.cc.ready);
    try {
      lists = await api("/api/benchtop-lists");
      draw();
      status("");
    } catch (e) {
      status(e instanceof TypeError ? "Couldn't reach the server. Reload to try again." : e.message, true);
    }
  })();
})();
