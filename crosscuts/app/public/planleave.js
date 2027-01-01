// Plan leave (planleave.html, 0.2.73; Todd, 2027-01-01): apply for your own leave, at least two weeks ahead,
// and see what became of it. lib/leaverequests.js checks everything again.
(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const STATUS = {
    pending: ["Waiting for Todd", "hs-badge-check"], approved: ["Approved", "hs-badge-teal"],
    declined: ["Declined", "hs-badge-na"], removed: ["No longer booked", "hs-badge-na"],
  };
  let data = null;

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  const day = (s, year) => new Date(s + "T00:00:00Z").toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short", ...(year ? { year: "numeric" } : {}), timeZone: "UTC" });
  const range = (a, b) => (a === b ? day(a, true) : day(a) + " to " + day(b, true));

  function item(r) {
    const li = el("li");
    const top = el("div", "pv-top");
    const [label, badge] = STATUS[r.status];
    top.append(el("b", "", range(r.from, r.to)), el("span", "hs-badge " + badge, label));
    li.append(top);
    if (r.note) li.append(el("p", "", r.note));
    if (r.reply) li.append(el("p", "", "Reply: " + r.reply));
    if (r.status === "pending") {
      const b = el("button", "hs-btn", "Withdraw");
      b.type = "button";
      b.setAttribute("aria-label", "Withdraw the request for " + range(r.from, r.to));
      b.addEventListener("click", async () => {
        b.disabled = true;
        try {
          await api("/api/leave-requests/" + r.id, { method: "DELETE" });
          say("");
        } catch (e) {
          say(e.message);
        }
        load();
      });
      li.append(b);
    }
    return li;
  }

  function say(text, ok) {
    $("pvMsg").textContent = text;
    $("pvMsg").classList.toggle("is-ok", !!ok);
  }

  // Under two weeks away: say so as soon as the day is picked, and there is nothing to send.
  function check() {
    const soon = !!$("pvFrom").value && $("pvFrom").value < data.earliest;
    $("pvSoon").hidden = !soon;
    $("pvSend").disabled = soon;
  }

  async function load() {
    try {
      data = await api("/api/leave-requests/mine");
    } catch (e) {
      $("pvStatus").textContent = e.message;
      $("pvStatus").hidden = false;
      return;
    }
    $("pvStatus").textContent = data.worker ? "" : "Your login isn't linked to your name on the board yet. Please ask the office to link it.";
    $("pvStatus").hidden = !!data.worker;
    $("pvForm").hidden = !data.worker;
    $("pvList").replaceChildren(...data.requests.map(item));
    $("pvMine").hidden = !data.requests.length;
    check();
  }

  // The last day follows the first until it is later.
  $("pvFrom").addEventListener("change", () => {
    if ($("pvFrom").value && $("pvTo").value < $("pvFrom").value) $("pvTo").value = $("pvFrom").value;
    say("");
    check();
  });
  $("pvForm").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    $("pvSend").disabled = true;
    say("");
    try {
      await api("/api/leave-requests", { method: "POST", body: JSON.stringify({ from: $("pvFrom").value, to: $("pvTo").value, note: $("pvNote").value }) });
      $("pvForm").reset();
      say("Sent to Todd. You'll see the answer below.", true);
      await load();
    } catch (e) {
      say(e instanceof TypeError ? "Not sent. Check your connection and try again." : e.message);
    }
    check();
  });
  load();
})();
