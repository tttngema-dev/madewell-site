/* Buyer badge for tender cards: the department's logo when we have one, otherwise a tidy coloured badge with its initials.
 * Logos come from the buyer's own website through /api/buyer-logo (cached on the server). A file listed below wins over that.
 * To add a logo by hand: save the image in frontend/logos/ and add a line to frontend/logos/logos.json, e.g.
 *   { "match": "department of health", "file": "health.png" }
 * "match" is lower-case text found in the buyer's name. No logo is ever fetched from another website. */
(function (global) {
  let list = [];
  const ready = fetch('logos/logos.json').then((r) => (r.ok ? r.json() : [])).then((j) => { list = Array.isArray(j) ? j : []; }).catch(() => {});
  const STOP = /^(the|of|and|for|department|dept|national|south|african|africa|republic|municipality|local|city|metropolitan|district|provincial|government|limited|ltd|soc|pty|sa)$/i;
  function initials(name) {
    const w = String(name || '').replace(/[^A-Za-z0-9 ]/g, ' ').split(/\s+/).filter((x) => x && !STOP.test(x));
    return (w.length > 1 ? w[0][0] + w[1][0] : (w[0] || '?').slice(0, 2)).toUpperCase();
  }
  function hue(name) { let h = 0; for (const c of String(name || '')) h = (h * 31 + c.charCodeAt(0)) % 360; return h; }
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function html(buyer) {
    const b = String(buyer || '').toLowerCase(), hit = list.find((x) => x && x.match && b.includes(String(x.match).toLowerCase()));
    const badge = '<span class="bl-i" style="--h:' + hue(buyer) + '" aria-hidden="true">' + esc(initials(buyer)) + '</span>';
    const api = ((global.MADEWELL || {}).apiBase || '');
    const src = hit && /^[\w.-]+$/.test(hit.file || '') ? 'logos/' + hit.file : (api ? api + '/api/buyer-logo?name=' + encodeURIComponent(buyer) : '');
    if (!src) return '<span class="bl">' + badge + '</span>';
    return '<span class="bl bl-img"><img src="' + esc(src) + '" alt="" loading="lazy" onerror="this.remove()">' + badge + '</span>';
  }
  global.MWBuyerLogo = { html, initials, ready };
})(window);
