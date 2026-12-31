// First script of every page, put there by the server (lib/statics.js) with the page's own data in #cc-page:
//
//   ccPage.answer(url)   the answer to GET url that came with the page, or null. Good for the opening of the page
//                        only: gone after 10 seconds, or as soon as the page changes anything (any request but a GET).
//   ccPage.asset(path)   the versioned address of a script or stylesheet a script adds later
//   ccPage.style(path)   adds that stylesheet unless the page already has it, whatever version its link names
(function () {
  "use strict";
  var data = {};
  try { data = JSON.parse(document.getElementById("cc-page").textContent) || {}; } catch (e) { /* ask for everything */ }
  var versions = data.v || {};
  var answers = data.answers || {};
  var KEEP_MS = 10000;

  // A page the browser brought back from its own copy (Back, a reopened tab) may be from before a sign-out or
  // an hour old: its answers are not used. One fetched just before the click (prefetch) is fresh.
  var nav = window.performance && performance.getEntriesByType ? performance.getEntriesByType("navigation")[0] : null;
  var prefetched = !!nav && nav.deliveryType === "navigational-prefetch";
  if (nav && (nav.type === "back_forward" || (nav.transferSize === 0 && !prefetched))) answers = {};

  function drop() { answers = {}; }
  var inner = window.fetch;
  if (typeof inner === "function") {
    window.fetch = function (input, init) {
      if (!/^(GET|HEAD)$/i.test((init && init.method) || (input && input.method) || "GET")) drop();
      return inner.apply(this, arguments);
    };
  }

  function asset(path) { return versions[path] ? path + "?v=" + versions[path] : path; }
  window.ccPage = {
    prefetched: prefetched,
    answer: function (url) {
      if (performance.now() - (nav && nav.activationStart || 0) > KEEP_MS) drop();
      // A copy each time, so one caller's changes are never seen by another.
      return Object.prototype.hasOwnProperty.call(answers, url) ? JSON.parse(JSON.stringify(answers[url])) : null;
    },
    asset: asset,
    style: function (path) {
      var there = Array.prototype.some.call(document.querySelectorAll('link[rel="stylesheet"]'), function (l) {
        return new URL(l.href, location.href).pathname === path;
      });
      if (there) return;
      var link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = asset(path);
      (document.head || document.documentElement).appendChild(link);
    },
  };
})();
