/**
 * Search helpers shared by the tenders page and the tests (works in the browser and in Node).
 *  - the search state <-> URL parameters
 *  - "natural" searches: "cleaning tenders in gauteng closing this week" becomes a keyword + real filters.
 *    Only phrases we recognise are turned into filters; the rest stays a keyword search. Nothing is invented.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MWSearch = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  var PROVINCES = ['Eastern Cape', 'Free State', 'Gauteng', 'KwaZulu-Natal', 'Limpopo', 'Mpumalanga', 'Northern Cape', 'North West', 'Western Cape'];
  var DEFAULTS = { q: '', status: 'all', category: '', province: '', sort: 'recommended', buyer: '', method: '', briefing: '', closing: '', closeFrom: '', closeTo: '', published: '', hasDocs: '', minValue: '', maxValue: '', cidb: '', exact: '', page: 1 };
  var KEYS = Object.keys(DEFAULTS);
  var ENUMS = {
    status: ['all', 'open', 'closed'], category: ['', 'goods', 'services', 'works'], sort: ['recommended', 'newest', 'closing'],
    briefing: ['', 'required', 'compulsory'], closing: ['', 'today', 'week', 'month', 'custom'], published: ['', '7d', '30d'],
  };

  function clone(o) { var r = {}; KEYS.forEach(function (k) { r[k] = o && o[k] != null ? o[k] : DEFAULTS[k]; }); return r; }
  var dateOk = function (s) { return /^\d{4}-\d{2}-\d{2}$/.test(s || '') && !isNaN(Date.parse(s)); };
  var money = function (s) { var n = parseFloat(String(s).replace(/[^\d.]/g, '')); return isFinite(n) && n >= 0 ? String(Math.round(n)) : ''; };

  /** a messy URL -> a clean state (unknown values fall back to the default; nothing from the URL is trusted) */
  function fromParams(search) {
    var p = new URLSearchParams(search || ''), st = clone(), v;
    st.q = (p.get('q') || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    Object.keys(ENUMS).forEach(function (k) { v = (p.get(k) || '').toLowerCase(); if (ENUMS[k].indexOf(v) > -1) st[k] = v; });
    v = p.get('province') || ''; st.province = PROVINCES.filter(function (x) { return x.toLowerCase() === v.toLowerCase(); })[0] || '';
    st.buyer = (p.get('buyer') || '').trim().slice(0, 80);
    st.method = (p.get('method') || '').trim().slice(0, 40);
    if (dateOk(p.get('closeFrom'))) st.closeFrom = p.get('closeFrom');
    if (dateOk(p.get('closeTo'))) st.closeTo = p.get('closeTo');
    if (st.closeFrom || st.closeTo) st.closing = 'custom';
    if (st.closing === 'custom' && !st.closeFrom && !st.closeTo) st.closing = '';
    st.hasDocs = p.get('hasDocs') === '1' ? '1' : '';
    st.exact = p.get('exact') === '1' ? '1' : '';
    st.minValue = money(p.get('minValue') || ''); st.maxValue = money(p.get('maxValue') || '');
    v = (p.get('cidb') || '').replace(/\D/g, ''); st.cidb = /^[1-9]$/.test(v) ? v : '';
    st.page = Math.min(500, Math.max(1, parseInt(p.get('page'), 10) || 1));
    return st;
  }

  /** state -> URL parameters (defaults are left out, so a plain search gives a short, shareable link) */
  function toParams(state) {
    var st = clone(state), p = new URLSearchParams();
    KEYS.forEach(function (k) {
      var v = st[k];
      if (k === 'closeFrom' || k === 'closeTo') { if (st.closing !== 'custom') return; }
      if (v === DEFAULTS[k] || v === '' || v == null) return;
      p.set(k, String(v));
    });
    return p;
  }

  var sast = function (ms) { return new Date(ms + 2 * 3600e3).toISOString().slice(0, 10); }; // South Africa = UTC+2
  /** the filters the server understands, worked out for today's date */
  function toApi(state, now) {
    now = now || Date.now();
    var st = clone(state), p = new URLSearchParams();
    ['q', 'status', 'category', 'province', 'sort', 'buyer', 'method', 'briefing', 'cidb', 'minValue', 'maxValue', 'exact'].forEach(function (k) { if (st[k]) p.set(k, st[k]); });
    if (st.hasDocs) p.set('hasDocs', '1');
    var d = 864e5;
    if (st.closing === 'today') { p.set('closeFrom', sast(now)); p.set('closeTo', sast(now)); }
    else if (st.closing === 'week') { p.set('closeFrom', sast(now)); p.set('closeTo', sast(now + 7 * d)); }
    else if (st.closing === 'month') { p.set('closeFrom', sast(now)); p.set('closeTo', sast(now + 30 * d)); }
    else if (st.closing === 'custom') { if (st.closeFrom) p.set('closeFrom', st.closeFrom); if (st.closeTo) p.set('closeTo', st.closeTo); }
    if (st.published === '7d') p.set('pubFrom', sast(now - 7 * d));
    else if (st.published === '30d') p.set('pubFrom', sast(now - 30 * d));
    p.set('page', String(st.page));
    return p;
  }

  var LABELS = { status: { open: 'Open', closed: 'Closed' }, category: { goods: 'Goods', services: 'Services', works: 'Works' }, sort: { newest: 'Newest first', closing: 'Closing soonest' }, briefing: { required: 'Has a briefing', compulsory: 'Compulsory briefing' }, closing: { today: 'Closes today', week: 'Closes within 7 days', month: 'Closes within 30 days' }, published: { '7d': 'Published in the last 7 days', '30d': 'Published in the last 30 days' } };
  var fmtMoney = function (n) { return 'R' + Number(n).toLocaleString('en-ZA'); };
  /** the removable chips: [{key, label, clear:{...fields to reset}}] */
  function chips(state) {
    var st = clone(state), out = [];
    if (st.q) out.push({ key: 'q', label: 'Search: “' + st.q + '”', clear: { q: '' } });
    if (st.status !== 'all') out.push({ key: 'status', label: LABELS.status[st.status], clear: { status: 'all' } });
    if (st.category) out.push({ key: 'category', label: LABELS.category[st.category], clear: { category: '' } });
    if (st.province) out.push({ key: 'province', label: st.province, clear: { province: '' } });
    if (st.sort !== 'recommended') out.push({ key: 'sort', label: 'Sorted: ' + LABELS.sort[st.sort], clear: { sort: 'recommended' } });
    if (st.buyer) out.push({ key: 'buyer', label: 'Buyer: ' + st.buyer, clear: { buyer: '' } });
    if (st.method) out.push({ key: 'method', label: 'Type: ' + st.method, clear: { method: '' } });
    if (st.briefing) out.push({ key: 'briefing', label: LABELS.briefing[st.briefing], clear: { briefing: '' } });
    if (st.closing && st.closing !== 'custom') out.push({ key: 'closing', label: LABELS.closing[st.closing], clear: { closing: '' } });
    if (st.closing === 'custom') out.push({ key: 'closing', label: 'Closes ' + (st.closeFrom || '…') + ' to ' + (st.closeTo || '…'), clear: { closing: '', closeFrom: '', closeTo: '' } });
    if (st.published) out.push({ key: 'published', label: LABELS.published[st.published], clear: { published: '' } });
    if (st.hasDocs) out.push({ key: 'hasDocs', label: 'Has documents', clear: { hasDocs: '' } });
    if (st.minValue || st.maxValue) out.push({ key: 'value', label: 'Value ' + (st.minValue ? 'from ' + fmtMoney(st.minValue) : '') + (st.minValue && st.maxValue ? ' ' : '') + (st.maxValue ? 'up to ' + fmtMoney(st.maxValue) : ''), clear: { minValue: '', maxValue: '' } });
    if (st.cidb) out.push({ key: 'cidb', label: 'CIDB grade ' + st.cidb + ' (in tender text)', clear: { cidb: '' } });
    if (st.exact) out.push({ key: 'exact', label: 'Exact words only', clear: { exact: '' } });
    return out;
  }

  // ------------------------------------------------------------------ natural-language search
  var PROV_ALIASES = { 'kzn': 'KwaZulu-Natal', 'kwazulu natal': 'KwaZulu-Natal', 'kwazulu-natal': 'KwaZulu-Natal', 'kwa-zulu natal': 'KwaZulu-Natal', 'gp': null, 'wc': null };
  PROVINCES.forEach(function (p) { PROV_ALIASES[p.toLowerCase()] = p; });
  PROV_ALIASES['north-west'] = 'North West';

  /**
   * parseNatural("cleaning tenders in gauteng closing this week over R1m") ->
   *   { q: 'cleaning', filters: { province:'Gauteng', closing:'week', minValue:'1000000' }, recognised: ['Gauteng', ...] }
   * Only strips phrases it understood. Returns filters = {} when nothing was recognised.
   */
  function parseNatural(text) {
    var s = ' ' + String(text || '').toLowerCase().replace(/[“”"]/g, '').replace(/\s+/g, ' ').trim() + ' ';
    var f = {}, said = [];
    var take = function (re, fn) { var m = s.match(re); if (!m) return false; var r = fn(m); if (r === false) return false; s = s.replace(re, ' '); return true; };

    // province: "in gauteng", "gauteng", "kzn" (longest names first so "north west" is not "west")
    Object.keys(PROV_ALIASES).filter(function (k) { return PROV_ALIASES[k]; }).sort(function (a, b) { return b.length - a.length; }).some(function (k) {
      var re = new RegExp('\\b(?:in |for |from )?' + k.replace(/[-\s]/g, '[-\\s]') + '\\b', 'i');
      return take(re, function () { f.province = PROV_ALIASES[k]; said.push(PROV_ALIASES[k]); });
    });
    // closing
    take(/\b(?:closing|closes|close|due)\s+(?:today)\b/, function () { f.closing = 'today'; said.push('Closes today'); });
    take(/\b(?:closing|closes|close|due)\s+(?:this week|soon|within (?:a|1) week|in the next 7 days|next 7 days)\b/, function () { f.closing = 'week'; said.push('Closes within 7 days'); });
    take(/\b(?:closing|closes|close|due)\s+(?:this month|within (?:a|1) month|in the next 30 days|next 30 days)\b/, function () { f.closing = 'month'; said.push('Closes within 30 days'); });
    // published
    take(/\b(?:new|published|posted)\s+(?:this week|in the last 7 days|last 7 days|last week)\b/, function () { f.published = '7d'; said.push('Published in the last 7 days'); });
    take(/\b(?:published|posted)\s+(?:this month|in the last 30 days|last 30 days|last month)\b/, function () { f.published = '30d'; said.push('Published in the last 30 days'); });
    // briefing
    if (!take(/\bcompulsory (?:site )?(?:briefing|meeting)s?\b/, function () { f.briefing = 'compulsory'; said.push('Compulsory briefing'); })) {
      take(/\bwith (?:a )?(?:site )?briefing\b/, function () { f.briefing = 'required'; said.push('Has a briefing'); });
    }
    take(/\bwith (?:documents|docs|attachments)\b/, function () { f.hasDocs = '1'; said.push('Has documents'); });
    // status
    take(/\b(?:only )?(open|closed) tenders?\b/, function (m) { f.status = m[1]; said.push(m[1] === 'open' ? 'Open' : 'Closed'); });
    // CIDB
    take(/\bcidb\s*(?:grade\s*)?([1-9])\b|\bgrade\s*([1-9])\s*cidb\b/, function (m) { f.cidb = m[1] || m[2]; said.push('CIDB grade ' + f.cidb); });
    // value: "over R1m", "above 500k", "under R2 million"
    var amt = function (n, u) { n = parseFloat(String(n).replace(/[, ]/g, '')); u = (u || '').toLowerCase(); if (/^m/.test(u)) n *= 1e6; else if (/^k/.test(u)) n *= 1e3; else if (/^b/.test(u)) n *= 1e9; return Math.round(n); };
    take(/\b(?:over|above|more than|at least|min(?:imum)?)\s*r?\s*([\d][\d, .]*)\s*(m|million|k|thousand|bn|billion)?\b/, function (m) { var v = amt(m[1], m[2]); if (!(v >= 1000)) return false; f.minValue = String(v); said.push('Value from ' + fmtMoney(v)); });
    take(/\b(?:under|below|less than|up to|max(?:imum)?)\s*r?\s*([\d][\d, .]*)\s*(m|million|k|thousand|bn|billion)?\b/, function (m) { var v = amt(m[1], m[2]); if (!(v >= 1000)) return false; f.maxValue = String(v); said.push('Value up to ' + fmtMoney(v)); });
    // category words only when they stand next to "tenders"/"supply" style wording, otherwise they are just keywords
    take(/\b(goods|services|works)\s+tenders?\b/, function (m) { f.category = m[1]; said.push(m[1][0].toUpperCase() + m[1].slice(1)); });

    if (!said.length) return { q: String(text || '').replace(/\s+/g, ' ').trim(), filters: {}, recognised: [] };
    var rest = s.replace(/\b(?:tenders?|bids?|rfqs?|show me|find me|find|search for|looking for|please|that are|which are)\b/g, ' ').replace(/\b(?:in|for|from|with|and|the|of|a|an|on|at)\b(?=\s*$)/g, ' ').replace(/\s+/g, ' ').trim();
    rest = rest.replace(/^(?:in|for|from|with|and|the|of)\s+/, '').trim();
    return { q: rest, filters: f, recognised: said };
  }

  return { PROVINCES: PROVINCES, DEFAULTS: DEFAULTS, fromParams: fromParams, toParams: toParams, toApi: toApi, chips: chips, parseNatural: parseNatural, clone: clone };
});
