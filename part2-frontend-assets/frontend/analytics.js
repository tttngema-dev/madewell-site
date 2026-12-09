/**
 * Privacy-conscious product events. window.MWTrack.event('tender_opened', { source: 'search' })
 *  - only event names the server allows; only numbers and short labels as properties; never search text, names or emails
 *  - a random id kept in this browser (not linked to a person); a signed-in person's events are linked to their account only by the server
 *  - off for Do-Not-Track browsers, internal visits (?me=1) and anyone who runs localStorage.setItem('mw:noanalytics','1')
 *  - batched, sent in the background, never blocks the page, never throws
 */
(function (g) {
  function off() {
    try { if (navigator.doNotTrack === '1' || g.doNotTrack === '1') return true; } catch (_) {}
    try { if (localStorage.getItem('mw:noanalytics') || localStorage.getItem('mw_internal')) return true; } catch (_) {}
    return false;
  }
  var cfg = g.MADEWELL || {};
  var API = cfg.apiBase || (['localhost', '127.0.0.1'].indexOf(location.hostname) > -1 ? 'http://localhost:4000' : 'https://madewell-backend.onrender.com');
  var anon = null;
  function anonId() {
    if (anon) return anon;
    try { anon = localStorage.getItem('mw:anon'); } catch (_) {}
    if (!anon || !/^[a-z0-9]{8,40}$/.test(anon)) {
      anon = (Math.random().toString(36).slice(2, 12) + Date.now().toString(36)).replace(/[^a-z0-9]/g, '').slice(0, 24);
      try { localStorage.setItem('mw:anon', anon); } catch (_) {}
    }
    return anon;
  }
  var queue = [], timer = null;
  function flush() {
    timer = null;
    if (!queue.length) return;
    var batch = queue.splice(0, 20);
    var send = function (token) {
      try {
        var headers = { 'Content-Type': 'application/json' };
        if (token) headers.Authorization = 'Bearer ' + token;
        fetch(API + '/api/events', { method: 'POST', headers: headers, keepalive: true, body: JSON.stringify({ anon: anonId(), events: batch }) }).catch(function () {});
      } catch (_) {}
    };
    try {
      if (g.MWAuth && g.MWAuth.getAccessToken) g.MWAuth.getAccessToken().then(send, function () { send(null); });
      else send(null);
    } catch (_) { send(null); }
    if (queue.length) timer = setTimeout(flush, 1500);
  }
  function event(name, props) {
    try {
      if (off() || !name) return;
      var clean = {};
      if (props && typeof props === 'object') Object.keys(props).forEach(function (k) {
        var v = props[k];
        if (typeof v === 'number' || typeof v === 'boolean') clean[k] = v;
        else if (typeof v === 'string') clean[k] = v.slice(0, 40);
      });
      queue.push({ name: String(name).slice(0, 40), props: clean });
      if (!timer) timer = setTimeout(flush, 2000);
    } catch (_) {}
  }
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden' && queue.length) { if (timer) clearTimeout(timer); flush(); } });
  g.MWTrack = { event: event };
})(window);
