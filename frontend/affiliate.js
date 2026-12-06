/**
 * Creator Partner Programme: remembers which creator sent a visitor (?ref=CODE) for 30 days,
 * and once the person is signed in, attaches them to that creator on their account (so it works on any device after that).
 * Needs config.js. Uses MWAuth (auth.js) when it is on the page.
 */
(function (global) {
  var KEY = 'mw:ref', DONE = 'mw:ref:done', DAYS = 30;
  var cfg = global.MADEWELL || {};
  var norm = function (c) { c = String(c == null ? '' : c).trim().toUpperCase(); return /^[A-Z0-9]{4,20}$/.test(c) ? c : null; };
  function read() { try { var o = JSON.parse(localStorage.getItem(KEY) || 'null'); if (o && o.code && Date.now() - o.t < DAYS * 864e5) return o; localStorage.removeItem(KEY); } catch (_) {} return null; }
  function write(code, source) { try { localStorage.setItem(KEY, JSON.stringify({ code: code, source: source || 'link', t: Date.now() })); } catch (_) {} }
  function clear() { try { localStorage.removeItem(KEY); } catch (_) {} }
  function click(code) { // counted once per browser per code
    try {
      if (!cfg.apiBase || localStorage.getItem('mw:ref:clicked') === code) return;
      localStorage.setItem('mw:ref:clicked', code);
      fetch(cfg.apiBase + '/api/affiliate/click', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: code }), keepalive: true }).catch(function () {});
    } catch (_) {}
  }
  function set(code, source) { var c = norm(code); if (!c) return null; write(c, source); return c; }

  // 1. arriving from a creator's link
  try {
    var c = norm(new URLSearchParams(location.search).get('ref'));
    if (c) { var have = read(); if (!have || have.code !== c) { write(c, 'link'); click(c); } }
  } catch (_) {}

  // 2. signed in + a remembered code -> attach to the account (once)
  async function attribute() {
    var ref = read();
    if (!ref || !global.MWAuth) return null;
    try {
      var user = await global.MWAuth.getUser(); if (!user) return null;
      if (localStorage.getItem(DONE) === user.id + ':' + ref.code) return null;
      var r = await global.MWAuth.api('/api/affiliate/attribute', { method: 'POST', body: JSON.stringify({ code: ref.code, source: ref.source }) });
      localStorage.setItem(DONE, user.id + ':' + ref.code);
      clear(); // settled either way: attached, or refused for a good reason
      return r;
    } catch (_) { return null; } // network trouble: try again on the next page
  }
  global.MWRef = { get: read, set: set, clear: clear, normalize: norm, attribute: attribute };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { setTimeout(attribute, 600); }); else setTimeout(attribute, 600);
})(window);
