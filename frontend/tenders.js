/**
 * Tenders page (v21).
 *  - the search and every filter live in the address bar: refresh, share, back and forward all work
 *  - only the newest request may update the screen; older ones are cancelled
 *  - a link to one tender (alert email, WhatsApp, saved tender) opens THAT tender, and waits patiently if the server is waking up
 */
(function () {
  'use strict';
  const cfg = window.MADEWELL || {};
  const API_BASE = cfg.apiBase || 'http://localhost:4000';
  const S = window.MWSearch;
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const track = (n, p) => { try { if (window.MWTrack) window.MWTrack.event(n, p); } catch (_) {} };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (_) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (_) { return false; } },
  };
  const PAGE_SIZE = 20;

  let st = S.fromParams(location.search);       // the search, as one object
  let items = [], total = 0, openCount = 0;
  let reqSeq = 0, reqCtl = null;                 // newest request wins
  let currentOcid = null, currentItem = null, detailToken = 0, detailPushed = false, lastFocus = null, tab = 'details';
  let savedMap = new Map();                      // ocid -> saved row, for the signed-in person
  let signedIn = false;

  // ------------------------------------------------------------------ small helpers
  function daysUntil(iso) { return iso ? Math.ceil((new Date(iso) - new Date()) / 86400000) : null; }
  function formatDate(iso) {
    if (!iso) return '—';
    try { return new Date(iso).toLocaleString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch { return iso; }
  }
  function formatDay(iso) {
    if (!iso) return '—';
    try { return new Date(iso).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' }); } catch { return iso; }
  }
  function briefingText(b) {
    if (!b || b.required == null) return { label: 'Not stated in the notice', cls: 'unknown' };
    if (b.required === false) return { label: 'No', cls: 'no' };
    if (b.compulsory === true) return { label: 'Yes — compulsory', cls: 'yes' };
    if (b.compulsory === false) return { label: 'Yes — not compulsory', cls: 'yes' };
    return { label: 'Yes', cls: 'yes' };
  }
  function newAgo(iso) {
    const h = Math.max(0, Math.round((Date.now() - new Date(iso)) / 3600000));
    if (h < 1) return 'just in';
    if (h < 24) return h + 'h ago';
    return Math.floor(h / 24) + 'd ago';
  }
  function formatValue(n, currency) {
    if (n == null || n === 0) return null;
    try { return new Intl.NumberFormat('en-ZA', { style: 'currency', currency: currency || 'ZAR', maximumFractionDigits: 0 }).format(n); } catch { return 'R' + n.toLocaleString('en-ZA'); }
  }
  function closingClass(iso, status) {
    const d = daysUntil(iso);
    if (status === 'closed' || d == null || d < 0) return '';
    return d <= 3 ? 'urgent' : d <= 10 ? 'soon' : '';
  }
  function closingLabel(iso, status) {
    const d = daysUntil(iso);
    if (d == null) return 'No closing date';
    if (status === 'closed' || d < 0) return 'Closed';
    if (d === 0) return 'Closes today';
    if (d === 1) return 'Closes tomorrow';
    return 'Closes in ' + d + ' days';
  }
  function truncate(s, n) {
    s = String(s || '').trim();
    if (!s || s.length <= n) return s;
    return s.slice(0, n).replace(/\s+\S*$/, '') + '…';
  }
  const tenderHref = (ocid) => 'tenders.html?ocid=' + encodeURIComponent(ocid);

  // ------------------------------------------------------------------ the address bar
  function urlFor(state, ocid) {
    const p = S.toParams(state);
    if (ocid) p.set('ocid', ocid);
    const qs = p.toString();
    return location.pathname + (qs ? '?' + qs : '');
  }
  function pushOrReplace(push) {
    const url = urlFor(st, currentOcid);
    if (url === location.pathname + location.search) return;
    try { history[push ? 'pushState' : 'replaceState']({ mw: 1 }, '', url); } catch (_) {}
  }

  // ------------------------------------------------------------------ controls <-> state
  const ids = { status: '#status', category: '#category', province: '#province', sort: '#sort' };
  function syncControls() {
    Object.keys(ids).forEach((k) => { $(ids[k]).value = st[k]; });
    if (document.activeElement !== $('#q')) $('#q').value = st.q;
    $('#f-closing').value = st.closing; $('#f-closefrom').value = st.closeFrom; $('#f-closeto').value = st.closeTo;
    document.querySelectorAll('.when-custom').forEach((el) => { el.hidden = st.closing !== 'custom'; });
    $('#f-published').value = st.published; $('#f-briefing').value = st.briefing;
    if (document.activeElement !== $('#f-buyer')) $('#f-buyer').value = st.buyer;
    if (document.activeElement !== $('#f-method')) $('#f-method').value = st.method;
    if (document.activeElement !== $('#f-min')) $('#f-min').value = st.minValue;
    if (document.activeElement !== $('#f-max')) $('#f-max').value = st.maxValue;
    $('#f-cidb').value = st.cidb; $('#f-docs').checked = !!st.hasDocs; $('#f-exact').checked = !!st.exact;
    const advActive = ['closing', 'published', 'briefing', 'buyer', 'method', 'minValue', 'maxValue', 'cidb', 'hasDocs', 'exact'].some((k) => st[k]);
    if (advActive) setAdv(true);
    $('#alert-link').href = 'dashboard.html?' + new URLSearchParams(Object.fromEntries(['q', 'province', 'category'].filter((k) => st[k]).map((k) => [k === 'q' ? 'alertq' : 'alert' + k, st[k]]))).toString() + '#alerts';
  }
  function setAdv(open) {
    $('#adv').hidden = !open;
    $('#more-toggle').setAttribute('aria-expanded', String(open));
    if (open && window.innerWidth <= 640) $('#filters-row').classList.add('open');
  }
  // after a chip is removed its button disappears, so keyboard focus goes to the search box (without popping the suggestion list open)
  let quietFocus = false;
  function focusSearchQuietly() { quietFocus = true; try { $('#q').focus({ preventScroll: true }); } finally { setTimeout(() => { quietFocus = false; }, 0); } }
  function renderChips() {
    const box = $('#chips'), list = S.chips(st).filter((c) => c.key !== 'sort');
    if (!list.length) { box.innerHTML = ''; return; }
    box.innerHTML = list.map((c, i) => '<span class="fchip">' + esc(c.label) + '<button type="button" data-chip="' + i + '" aria-label="Remove filter: ' + esc(c.label) + '">&times;</button></span>').join('') +
      '<button type="button" class="linkish" id="clear-all">Clear all</button>';
    box.querySelectorAll('[data-chip]').forEach((b) => b.addEventListener('click', () => { apply(list[+b.dataset.chip].clear, { push: true }); focusSearchQuietly(); }));
    $('#clear-all').addEventListener('click', () => { apply({ q: '', status: 'all', category: '', province: '', buyer: '', method: '', briefing: '', closing: '', closeFrom: '', closeTo: '', published: '', hasDocs: '', minValue: '', maxValue: '', cidb: '', exact: '' }, { push: true }); focusSearchQuietly(); });
  }

  /** change the search. push = make a new history entry (so Back returns to the previous search) */
  function apply(patch, opts) {
    opts = opts || {};
    st = S.clone(Object.assign({}, st, { page: 1 }, patch));
    pushOrReplace(!!opts.push);
    syncControls(); renderChips(); load();
  }

  // ------------------------------------------------------------------ loading results
  function skeleton() {
    return Array.from({ length: 4 }, () => '<div class="tender-card skel" aria-hidden="true"><div class="buyer-head"><span class="sk w40"></span></div><div class="card-body"><span class="sk w90"></span><span class="sk w60"></span><span class="sk w75"></span></div></div>').join('');
  }
  async function load() {
    const seq = ++reqSeq;
    if (reqCtl) reqCtl.abort();
    const ctl = reqCtl = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ctl.abort(); }, 40000);
    const results = $('#results'), meta = $('#meta');
    results.setAttribute('aria-busy', 'true');
    if (!items.length) results.innerHTML = skeleton();
    else results.classList.add('is-loading');
    meta.textContent = 'Searching…';
    const params = S.toApi(st); params.set('pageSize', String(PAGE_SIZE));
    try {
      const res = await fetch(API_BASE + '/api/tenders?' + params, { signal: ctl.signal });
      const data = await res.json().catch(() => ({}));
      if (seq !== reqSeq) return;                       // a newer search has started: ignore this answer
      if (!res.ok || !data.ok) throw new Error(data.error || 'Request failed');
      items = data.items || []; total = data.total || 0; openCount = data.openCount || 0;
      results.classList.remove('is-loading');
      renderList(); renderMeta(data); renderNotice(data); renderPager();
      track('search_performed', { terms_len: st.q.length, results: total, filters: S.chips(st).length - (st.q ? 1 : 0) });
    } catch (err) {
      if (seq !== reqSeq) return;
      if (err.name === 'AbortError' && !timedOut) return;
      results.classList.remove('is-loading');
      const offline = navigator.onLine === false;
      const msg = timedOut ? 'The tender list is warming up. This can take up to a minute the first time. Please try again.'
        : offline ? 'You appear to be offline. Check your connection and try again.' : (err.message && err.message !== 'Failed to fetch' ? err.message : 'We could not reach the server. Check your connection and try again.');
      results.innerHTML = '<div class="state error" role="alert"><h3>We could not load tenders</h3><p>' + esc(msg) + '</p><p><button type="button" class="btn small" id="retry-tenders">Try again</button></p></div>';
      meta.textContent = ''; $('#pager').hidden = true; $('#notice').hidden = true;
      $('#retry-tenders').addEventListener('click', () => load());
    } finally {
      clearTimeout(timer);
      if (seq === reqSeq) results.setAttribute('aria-busy', 'false');
    }
  }

  function renderMeta(data) {
    const meta = $('#meta');
    if (!total) { meta.textContent = 'No tenders found.'; return; }
    const from = (st.page - 1) * PAGE_SIZE + 1, to = from + items.length - 1;
    let t = total.toLocaleString('en-ZA') + ' tender' + (total === 1 ? '' : 's') + ' found · ' + openCount.toLocaleString('en-ZA') + ' open · showing ' + from + '–' + to;
    if (data.partial) t += ' · the list is still filling, so try again shortly for more';
    meta.textContent = t;
  }
  function renderNotice(data) {
    const box = $('#notice'), parts = [];
    if (data.corrected && data.corrected.to) {
      parts.push('Showing results for <b>' + esc(data.corrected.to) + '</b>. <button type="button" class="linkish" data-exact>Search for “' + esc(data.corrected.from) + '” instead</button>');
    } else if (data.expanded && data.expanded.length && st.q) {
      parts.push('Also including similar words: ' + data.expanded.map(esc).join(', ') + '. <button type="button" class="linkish" data-exact>Exact words only</button>');
    }
    if (window.__nlNote) { parts.push(window.__nlNote); window.__nlNote = ''; }
    box.hidden = !parts.length;
    box.innerHTML = parts.map((p) => '<p>' + p + '</p>').join('');
    box.querySelectorAll('[data-exact]').forEach((b) => b.addEventListener('click', () => apply({ exact: '1' }, { push: true })));
  }
  function renderPager() {
    const pager = $('#pager'), pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    if (pages <= 1) { pager.hidden = true; return; }
    pager.hidden = false;
    $('#page-label').textContent = 'Page ' + st.page + ' of ' + pages;
    $('#prev').disabled = st.page <= 1; $('#next').disabled = st.page >= pages;
  }

  function renderList() {
    const results = $('#results');
    if (!items.length) {
      const chips = S.chips(st).filter((c) => c.key !== 'sort');
      results.innerHTML = '<div class="state empty"><h3>No tenders match this search</h3>' +
        '<p>' + (chips.length ? 'Try removing a filter or using fewer words.' : 'Try a different keyword.') + '</p>' +
        (chips.length ? '<p><button type="button" class="btn small" id="empty-clear">Clear all filters</button></p>' : '') +
        '<p class="fine">Tip: search for a type of work (“cleaning”, “roads”, “IT”) or a buyer’s name.</p></div>';
      const c = $('#empty-clear'); if (c) c.addEventListener('click', () => $('#clear-all').click());
      return;
    }
    results.innerHTML = '';
    items.forEach((t) => results.appendChild(cardFor(t)));
  }

  function cardFor(t) {
    const el = document.createElement('article');
    el.className = 'tender-card' + (t.isNew ? ' is-new' : '') + (t.status === 'closed' ? ' is-closed' : '');
    const statusBadge = t.status === 'closed' ? '<span class="badge closed">Closed</span>' : '<span class="badge open">Open</span>';
    const stamp = t.isNew ? '<span class="stamp-new" aria-label="New tender"><b>NEW</b><i>' + esc(newAgo(t.published)) + '</i></span>' : '';
    const chips = [];
    if (t.province) chips.push('<span class="badge prov">' + esc(t.province) + '</span>');
    if (t.briefing && t.briefing.required === true) chips.push('<span class="badge brief">' + (t.briefing.compulsory ? 'Compulsory briefing' : 'Briefing session') + '</span>');
    if (t.category) chips.push('<span class="badge cat">' + esc(t.category) + '</span>');
    chips.push(t.documentCount ? '<span class="badge docs">' + t.documentCount + ' document' + (t.documentCount === 1 ? '' : 's') + '</span>' : '<span class="badge nodocs">No documents listed</span>');
    const val = formatValue(t.valueZar, t.currency), cls = closingClass(t.closingDate, t.status), desc = truncate(t.description, 170);
    const saved = savedMap.has(t.ocid);
    el.innerHTML = stamp +
      '<div class="buyer-head"><span class="buyer-name">' + esc(t.buyer || 'Buyer not listed') + '</span>' + statusBadge + '</div>' +
      '<div class="card-body">' +
      '<h3><a class="card-link" href="' + esc(tenderHref(t.ocid)) + '">' + esc(t.title) + '</a></h3>' +
      (desc ? '<p class="card-desc">' + esc(desc) + '</p>' : '') +
      '<div class="chips">' + chips.join('') + '</div>' +
      '<div class="meta-line"><span class="closing ' + cls + '"><strong>' + esc(closingLabel(t.closingDate, t.status)) + '</strong>' + (t.closingDate ? ' · ' + esc(formatDate(t.closingDate)) : '') + '</span>' +
      '<span class="ref">Ref: ' + esc(t.id || t.ocid) + '</span>' + (val ? '<span>Est. ' + esc(val) + '</span>' : '') + '</div>' +
      '<div class="card-actions"><button type="button" class="linkish card-save" data-save="' + esc(t.ocid) + '" aria-pressed="' + saved + '">' + (saved ? 'Saved ✓' : 'Save') + '</button></div>' +
      '</div>';
    el.querySelector('.card-link').addEventListener('click', (e) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; // let "open in new tab" work
      e.preventDefault(); openDetail(t, { push: true, source: 'search' });
    });
    el.querySelector('.card-save').addEventListener('click', (e) => cardSave(t, e.currentTarget));
    return el;
  }
  async function cardSave(t, btn) {
    if (!signedIn) { goSignIn('save', t); return; }
    if (savedMap.has(t.ocid)) return;
    btn.disabled = true; btn.textContent = 'Saving…';
    try { await saveTender(t); btn.textContent = 'Saved ✓'; btn.setAttribute('aria-pressed', 'true'); toast('Saved to your dashboard'); }
    catch (err) { btn.textContent = 'Save'; toast(err.message || 'Could not save that tender. Please try again.', true); }
    finally { btn.disabled = false; }
  }
  function toast(msg, bad) {
    document.querySelectorAll('.toast-soon').forEach((x) => x.remove());
    const n = document.createElement('div'); n.className = 'toast-soon'; n.setAttribute('role', bad ? 'alert' : 'status'); n.textContent = msg;
    if (bad) n.style.borderColor = '#ff8a7a';
    document.body.appendChild(n); setTimeout(() => n.remove(), 3500);
  }

  // ------------------------------------------------------------------ saving a tender
  const savePayload = (t) => ({
    ocid: t.ocid, title: t.title, buyer: t.buyer, closing_date: t.closingDate, status: 'watching', province: t.province || undefined, ref_no: t.id && t.id !== t.ocid ? t.id : undefined,
    checklist: store.get('mw:check:' + t.ocid, undefined),
    documents: (t.documents || []).map((d) => ({ id: d.id, title: d.title, url: d.url, format: d.format, datePublished: d.datePublished })),
  });
  async function saveTender(t) {
    const r = await MWAuth.api('/api/account/saved', { method: 'POST', body: JSON.stringify(savePayload(t)) });
    if (r.item) savedMap.set(t.ocid, r.item);
    track('tender_saved', { source: 'search' });
    return r;
  }
  // Not signed in yet: remember what they wanted, so after sign-in / registering they land on the dashboard with it done.
  const goSignIn = (action, t, doc) => { MWAuth.setPending({ type: action, tender: savePayload(t), doc: doc }); if (window.MWLoader) MWLoader.show('Taking you to sign in…'); location.href = 'login.html?next=dashboard.html'; };
  async function loadSaved() {
    try {
      const user = window.MWAuth ? await MWAuth.getUser() : null;
      signedIn = !!user;
      if (!user) return;
      const r = await MWAuth.api('/api/account/saved');
      savedMap = new Map((r.items || []).map((i) => [i.ocid, i]));
      document.querySelectorAll('.card-save').forEach((b) => { if (savedMap.has(b.dataset.save)) { b.textContent = 'Saved ✓'; b.setAttribute('aria-pressed', 'true'); } });
    } catch (_) { /* browsing still works */ }
  }

  // ------------------------------------------------------------------ recently viewed (this device)
  function rememberViewed(t) {
    const list = store.get('mw:recent', []).filter((x) => x.ocid !== t.ocid);
    list.unshift({ ocid: t.ocid, title: t.title, buyer: t.buyer, closingDate: t.closingDate, at: Date.now() });
    store.set('mw:recent', list.slice(0, 20));
  }

  // ------------------------------------------------------------------ one tender (the side panel)
  const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
  function setInert(on) {
    ['.tenders-main', 'header.top', '.site-footer', '.skip-link'].forEach((s) => { const el = document.querySelector(s); if (el) { if (on) el.setAttribute('inert', ''); else el.removeAttribute('inert'); } });
  }
  function showPanel() {
    const panel = $('#detail');
    if (panel.hidden) { lastFocus = document.activeElement; }
    panel.hidden = false; $('#detail-backdrop').hidden = false;
    document.body.style.overflow = 'hidden'; setInert(true);
  }
  function panelBody(html) { $('#detail-body').innerHTML = html; }
  function focusPanel() { const h = $('#detail-title') || $('#detail'); if (h) { h.setAttribute('tabindex', '-1'); h.focus({ preventScroll: true }); } }

  /** open a tender we already have (from a card) or a bare ocid (from a link) */
  async function openDetail(t, o) {
    o = o || {};
    const token = ++detailToken;
    currentOcid = t.ocid; currentItem = t; tab = 'details';
    if (o.push) { detailPushed = true; pushOrReplace(true); } else { detailPushed = false; }
    showPanel(); renderDetail(t); focusPanel();
    rememberViewed(t); track('tender_opened', { source: o.source || 'search' });
    // a card's copy of the tender is complete, so nothing more to fetch
    return token;
  }
  async function openByOcid(ocid, o) {
    o = o || {};
    const token = ++detailToken;
    currentOcid = ocid; currentItem = null; tab = 'details';
    if (o.push) { detailPushed = true; pushOrReplace(true); } else detailPushed = false;
    showPanel();
    const ctl = new AbortController();
    const retryBtn = () => { const b = $('#detail-retry'); if (b) b.addEventListener('click', () => openByOcid(ocid, { push: false, source: o.source })); };
    panelBody('<h2 id="detail-title">Opening your tender…</h2><p class="d-buyer" role="status" id="detail-status">One moment.</p><div class="skel-block" aria-hidden="true"><span class="sk w90"></span><span class="sk w60"></span><span class="sk w75"></span></div>');
    focusPanel();
    const say = (t) => { const el = $('#detail-status'); if (el) el.textContent = t; };
    let result = null;
    for (let i = 0; i < 7 && token === detailToken; i++) {
      try {
        const r = await fetch(API_BASE + '/api/tenders/' + encodeURIComponent(ocid), { signal: ctl.signal });
        const j = await r.json().catch(() => ({}));
        if (r.ok && j.item) { result = { item: j.item }; break; }
        if (r.status === 404 || r.status === 400) { result = { gone: true }; break; }
      } catch (_) { /* offline or the server is starting: wait and try again */ }
      if (token !== detailToken) return;
      say(i === 0 ? 'The server is starting up. This can take up to a minute. Please keep this page open.' : 'Still waiting for the server… (attempt ' + (i + 1) + ' of 7)');
      await sleep(Math.min(2500 + i * 2000, 9000));
    }
    if (token !== detailToken) return;
    if (result && result.item) { currentItem = result.item; renderDetail(result.item); focusPanel(); rememberViewed(result.item); track('tender_opened', { source: o.source || 'link' }); return; }
    if (result && result.gone) {
      panelBody('<h2 id="detail-title">This tender is no longer available</h2><p class="d-buyer">It may have been withdrawn or removed. You can still search for similar tenders.</p><div class="actions"><button type="button" class="btn" id="detail-browse">Browse open tenders</button></div>');
      $('#detail-browse').addEventListener('click', () => closeDetail()); focusPanel(); return;
    }
    panelBody('<h2 id="detail-title">We could not open this tender</h2><p class="d-buyer" role="alert">The server did not answer. Your link is fine; please try again in a moment.</p><div class="actions"><button type="button" class="btn" id="detail-retry">Try again</button><button type="button" class="btn ghost" id="detail-browse">Browse tenders</button></div>');
    retryBtn(); $('#detail-browse').addEventListener('click', () => closeDetail()); focusPanel();
  }

  function field(label, valueHtml) { return '<div><span class="lab">' + label + '</span><span>' + valueHtml + '</span></div>'; }

  function renderDetailsTab(t) {
    const val = formatValue(t.valueZar, t.currency), b = briefingText(t.briefing), bd = t.briefing || {}, open = t.status !== 'closed';
    let briefExtra = '';
    if (bd.date) briefExtra += '<div class="brief-extra"><span class="lab">Briefing date</span><span>' + esc(formatDate(bd.date)) + '</span></div>';
    if (bd.venue) briefExtra += '<div class="brief-extra"><span class="lab">Venue</span><span>' + esc(bd.venue) + '</span></div>';
    if (bd.notes) briefExtra += '<div class="brief-extra"><span class="lab">Notes</span><span>' + esc(bd.notes) + '</span></div>';
    const c = t.contact;
    const contact = c && (c.name || c.email || c.phone)
      ? '<h3 class="d-h">Contact</h3><div class="d-grid">' + (c.name ? field('Name', esc(c.name)) : '') +
        (c.email ? field('Email', '<a href="mailto:' + esc(c.email) + '">' + esc(c.email) + '</a>') : '') + (c.phone ? field('Phone', esc(c.phone)) : '') + '</div>' : '';
    const nDocs = (t.documents || []).length;
    const urgency = open && closingClass(t.closingDate, t.status);
    return (
      '<h3 class="d-h first">Key dates</h3><div class="d-grid">' +
      field('Status', '<span class="badge ' + (open ? 'open' : 'closed') + '">' + (open ? 'Open' : 'Closed') + '</span>') +
      field('Closes', '<span class="closing ' + (urgency || '') + '"><strong>' + esc(closingLabel(t.closingDate, t.status)) + '</strong></span><br>' + esc(formatDate(t.closingDate))) +
      field('Published', esc(formatDate(t.openingDate || t.published))) +
      (t.openingDate && t.published && t.openingDate !== t.published ? field('Last updated', esc(formatDate(t.published))) : '') +
      '</div>' +
      '<h3 class="d-h">Requirements</h3><div class="d-grid">' +
      field('Briefing session', '<span class="brief-val ' + b.cls + '">' + esc(b.label) + '</span>') + briefExtra +
      field('Documents', nDocs ? nDocs + ' available · <a href="#documents" data-goto="documents">view documents</a>' : 'None listed in the notice') +
      '</div>' +
      '<h3 class="d-h">About this tender</h3><div class="d-grid">' +
      field('Province', t.province ? '<span class="badge prov">' + esc(t.province) + '</span>' : '—') +
      field('Category', esc(t.category || '—')) + field('Tender type', esc(t.method || '—')) + (val ? field('Est. value', esc(val)) : '') +
      '</div>' +
      '<h3 class="d-h">Description</h3><div class="desc">' + esc(t.description || 'No description provided.') + '</div>' + contact +
      '<p class="fine official-note">This information is from the published tender notice and may change. Always confirm the closing time and the official bid documents before you submit.</p>'
    );
  }

  // Word / Excel / zip files can't be shown in the browser, so those keep a plain download link.
  function canPreview(d) {
    const s = ((d.format || '') + ' ' + (d.url || '') + ' ' + (d.title || '')).toLowerCase();
    if (/\.(docx?|xlsx?|pptx?|zip|rar|7z|csv|txt|rtf)(\b|$|\?)/.test(s)) return false;
    if (/(msword|wordprocessing|spreadsheet|ms-excel|powerpoint|zip|rar)/.test(s)) return false;
    return !!d.url;
  }
  function renderDocsTab(t) {
    const docs = t.documents || [];
    if (!docs.length) return '<p class="fine">No documents are attached to this tender notice. Check with the buyer; the bid pack may be published elsewhere.</p>';
    return '<p class="fine docs-hint"><span class="tag-free" style="margin:0 .3rem 0 0">Free</span> Preview any document here. Your first download is free. <span class="tag-pro" style="margin:0 .3rem 0 .2rem">Pro</span> After that, <a href="pricing.html">Pro</a> unlocks unlimited downloads, fill-in, stamp, signature and email.</p>' +
      '<ul class="docs">' + docs.map((d, i) => {
        const meta = [d.format, d.datePublished ? formatDay(d.datePublished) : ''].filter(Boolean).map(esc).join(' · ');
        const inner = '<strong>' + esc(d.title) + '</strong><span class="doc-meta">' + meta + '</span>';
        return canPreview(d)
          ? '<li class="doc-row"><button type="button" class="doc-open" data-doc="' + i + '">' + inner + '<span class="doc-cta">Preview</span></button></li>'
          : '<li class="doc-row"><a class="doc-open" data-dl="' + i + '" href="#download" role="button">' + inner + '<span class="doc-cta">Download</span></a></li>';
      }).join('') + '</ul>';
  }

  // ---- preparation checklist: a personal planning aid, saved to the account when the tender is saved
  const CHECKS = [
    ['read', 'Read the full tender notice and scope of work'],
    ['briefing', 'Briefing session: attend it, or confirm there is none'],
    ['docs', 'Download the official bid documents'],
    ['compliance', 'Check my compliance documents are valid (tax, B-BBEE, CSD)'],
    ['supporting', 'Gather the supporting documents the bid asks for'],
    ['forms', 'Complete and sign every bid form'],
    ['final', 'Do a final check against the official requirements'],
    ['submit', 'Submit before the closing time'],
  ];
  let checks = {}, checkMsg = '', checkTimer = null;
  function loadChecks(t) {
    const local = store.get('mw:check:' + t.ocid, {});
    const row = savedMap.get(t.ocid);
    checks = Object.assign({}, local, row && row.checklist && typeof row.checklist === 'object' ? row.checklist : {});
    checkMsg = savedMap.has(t.ocid) ? 'Saved to your account' : 'Saved on this device. Save the tender to keep it in your account.';
  }
  function renderChecklistTab(t) {
    const done = CHECKS.filter(([k]) => checks[k]).length;
    return '<p class="fine">A simple list to help you prepare. Ticking items does not mean your bid meets the buyer’s requirements. Only the official tender documents decide that.</p>' +
      '<p class="check-progress" id="check-progress">' + done + ' of ' + CHECKS.length + ' done</p>' +
      '<ul class="checklist">' + CHECKS.map(([k, label]) => '<li><label><input type="checkbox" data-check="' + k + '" ' + (checks[k] ? 'checked' : '') + ' /> <span>' + esc(label) + '</span></label></li>').join('') + '</ul>' +
      '<p class="fine" id="check-msg" role="status">' + esc(checkMsg) + '</p>';
  }
  function bindChecklist(t) {
    $('#tab-panel').querySelectorAll('[data-check]').forEach((cb) => cb.addEventListener('change', () => {
      checks[cb.dataset.check] = cb.checked;
      store.set('mw:check:' + t.ocid, checks);
      const done = CHECKS.filter(([k]) => checks[k]).length; $('#check-progress').textContent = done + ' of ' + CHECKS.length + ' done';
      const row = savedMap.get(t.ocid);
      if (!signedIn || !row) { setCheckMsg('Saved on this device. ' + (signedIn ? 'Save the tender to keep it in your account.' : 'Sign in and save the tender to keep it in your account.')); return; }
      setCheckMsg('Saving…');
      clearTimeout(checkTimer);
      checkTimer = setTimeout(async () => {
        try { const r = await MWAuth.api('/api/account/saved/' + row.id, { method: 'PATCH', body: JSON.stringify({ checklist: checks }) }); if (r.item) savedMap.set(t.ocid, r.item); setCheckMsg('Saved to your account'); }
        catch (err) { setCheckMsg('Not saved to your account (' + (err.message || 'try again') + '). It is kept on this device.'); }
      }, 600);
    }));
  }
  function setCheckMsg(m) { checkMsg = m; const el = $('#check-msg'); if (el) el.textContent = m; }

  async function openPreview(t, idx) {
    const d = (t.documents || [])[idx];
    if (!d || !window.MWDocViewer) return;
    track('tender_previewed', { source: 'tender' });
    MWDocViewer.open({
      url: d.url, title: d.title, tenderTitle: t.title, ocid: t.ocid, editable: false, fillLabel: 'Fill in document',
      guestHint: signedIn ? null : { loginUrl: 'login.html?next=dashboard.html', signupUrl: 'signup.html?next=dashboard.html', onGo: () => MWAuth.setPending({ type: 'fill', tender: savePayload(t), doc: idx }) },
      onFill: async (btn) => {
        const user = window.MWAuth ? await MWAuth.getUser() : null;
        if (!user) { goSignIn('fill', t, idx); return; }
        btn.disabled = true; btn.textContent = 'Opening…';
        if (window.MWLoader) MWLoader.show('Opening your document…');
        try { await saveTender(t); location.href = 'dashboard.html?open=' + encodeURIComponent(t.ocid) + '&doc=' + idx; }
        catch (err) { if (window.MWLoader) MWLoader.hide(); btn.disabled = false; btn.innerHTML = '<span class="dv-l">Fill in document</span><span class="dv-s">Fill in</span>'; toast(err.message || 'Could not save this tender.', true); }
      },
    });
  }

  function renderTab(t, name) {
    tab = name;
    document.querySelectorAll('#detail .tab').forEach((el) => {
      const on = el.dataset.tab === name;
      el.classList.toggle('on', on); el.setAttribute('aria-selected', on ? 'true' : 'false'); el.tabIndex = on ? 0 : -1;
    });
    const panel = $('#tab-panel');
    panel.setAttribute('aria-labelledby', 'tab-' + name);
    panel.innerHTML = name === 'documents' ? renderDocsTab(t) : name === 'prepare' ? renderChecklistTab(t) : renderDetailsTab(t);
    if (name === 'details') panel.querySelectorAll('[data-goto]').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); renderTab(t, a.dataset.goto); }));
    if (name === 'prepare') bindChecklist(t);
    if (name === 'documents') {
      panel.querySelectorAll('button.doc-open').forEach((b) => b.addEventListener('click', () => openPreview(t, +b.dataset.doc)));
      panel.querySelectorAll('a.doc-open[data-dl]').forEach((a) => a.addEventListener('click', async (e) => {
        e.preventDefault();
        const d = (t.documents || [])[+a.dataset.dl]; if (!d) return;
        if (window.MWBilling && !(await MWBilling.allowDownload(t.ocid, d.url, d.title))) return; // free plan: one download
        const go = document.createElement('a'); go.href = d.url; go.target = '_blank'; go.rel = 'noopener'; document.body.appendChild(go); go.click(); go.remove();
      }));
    }
  }

  function renderDetail(t) {
    loadChecks(t);
    const nDocs = (t.documents || []).length, open = t.status !== 'closed';
    panelBody(
      '<p class="eyebrow ref-line">' + esc(t.id && t.id !== t.ocid ? t.id : '') + '</p>' +
      '<h2 id="detail-title">' + esc(t.title) + '</h2>' +
      '<p class="d-buyer">' + esc(t.buyer || '') + '</p>' +
      '<p class="d-status"><span class="badge ' + (open ? 'open' : 'closed') + '">' + (open ? 'Open' : 'Closed') + '</span> <span class="closing ' + (closingClass(t.closingDate, t.status)) + '"><strong>' + esc(closingLabel(t.closingDate, t.status)) + '</strong></span></p>' +
      '<div class="tabs" role="tablist" aria-label="Tender sections">' +
      '<button type="button" class="tab on" role="tab" id="tab-details" data-tab="details" aria-selected="true" aria-controls="tab-panel">Details</button>' +
      '<button type="button" class="tab" role="tab" id="tab-documents" data-tab="documents" aria-selected="false" tabindex="-1" aria-controls="tab-panel">Documents' + (nDocs ? ' <span class="count">' + nDocs + '</span>' : '') + '</button>' +
      '<button type="button" class="tab" role="tab" id="tab-prepare" data-tab="prepare" aria-selected="false" tabindex="-1" aria-controls="tab-panel">Prepare</button>' +
      '</div>' +
      '<div id="tab-panel" class="tab-panel" role="tabpanel" tabindex="0"></div>' +
      '<div class="actions save-row"><button type="button" class="btn ghost" id="btn-save">Save to dashboard</button></div>');
    const tabs = [...document.querySelectorAll('#detail .tab')];
    tabs.forEach((el, i) => {
      el.addEventListener('click', () => renderTab(t, el.dataset.tab));
      el.addEventListener('keydown', (e) => { // arrow keys move between tabs
        const n = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : null;
        if (n == null) return; e.preventDefault(); const target = tabs[(n + tabs.length) % tabs.length]; renderTab(t, target.dataset.tab); target.focus();
      });
    });
    renderTab(t, 'details');
    const shareBtn = $('#detail-share');
    if (shareBtn) shareBtn.onclick = () => window.MWShare && MWShare.tender(t, shareBtn);
    wireSaveButton(t);
  }

  async function wireSaveButton(t) {
    const saveBtn = $('#btn-save'); if (!saveBtn) return;
    const user = window.MWAuth ? await MWAuth.getUser().catch(() => null) : null;
    signedIn = !!user;
    if (!user) { saveBtn.textContent = 'Sign in to save'; saveBtn.addEventListener('click', () => goSignIn('save', t)); return; }
    if (savedMap.has(t.ocid)) { saveBtn.textContent = 'Saved ✓'; saveBtn.disabled = true; return; }
    try {
      const check = await MWAuth.api('/api/account/saved/ocid/' + encodeURIComponent(t.ocid));
      if (check.saved) { saveBtn.textContent = 'Saved ✓'; saveBtn.disabled = true; if (check.item && check.item.id) savedMap.set(t.ocid, check.item); return; }
    } catch (_) {}
    saveBtn.addEventListener('click', async () => {
      saveBtn.disabled = true; saveBtn.textContent = 'Saving…';
      try {
        await saveTender(t); saveBtn.textContent = 'Saved ✓'; toast('Saved to your dashboard');
        document.querySelectorAll('.card-save[data-save="' + CSS.escape(t.ocid) + '"]').forEach((b) => { b.textContent = 'Saved ✓'; b.setAttribute('aria-pressed', 'true'); });
        if (tab === 'prepare') { loadChecks(t); renderTab(t, 'prepare'); }
      } catch (err) { saveBtn.disabled = false; saveBtn.textContent = 'Save to dashboard'; toast(err.message || 'Could not save. Please try again.', true); }
    });
  }

  function closeDetail(o) {
    o = o || {};
    detailToken++;
    $('#detail').hidden = true; $('#detail-backdrop').hidden = true;
    document.body.style.overflow = ''; setInert(false);
    const had = currentOcid; currentOcid = null; currentItem = null;
    if (!o.fromPop && had) {
      if (detailPushed) { detailPushed = false; try { history.back(); } catch (_) {} } // Back and the close button do the same thing
      else pushOrReplace(false);
    }
    if (lastFocus && lastFocus.isConnected) { try { lastFocus.focus({ preventScroll: true }); } catch (_) {} } else { focusSearchQuietly(); }
  }

  // keep Tab inside the open panel
  document.addEventListener('keydown', (e) => {
    const panel = $('#detail');
    if (panel.hidden || document.querySelector('.dv, .mw-share, .mw-paywall')) return;
    if (e.key === 'Escape') { e.preventDefault(); closeDetail(); return; }
    if (e.key !== 'Tab') return;
    const f = [...panel.querySelectorAll(FOCUSABLE)].filter((el) => el.offsetParent !== null);
    if (!f.length) { e.preventDefault(); return; }
    const first = f[0], last = f[f.length - 1], a = document.activeElement;
    if (!panel.contains(a)) { e.preventDefault(); first.focus(); }
    else if (e.shiftKey && (a === first || a === panel)) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && a === last) { e.preventDefault(); first.focus(); }
  });

  // ------------------------------------------------------------------ search box: suggestions, recent searches, natural language
  const IDEAS = ['cleaning', 'security', 'construction', 'catering', 'IT', 'transport'];
  let suggItems = [], suggIdx = -1, suggCtl = null, typeTimer = null, suggTimer = null;
  const recentSearches = () => store.get('mw:searches', []);
  function rememberSearch(q) {
    q = q.trim(); if (q.length < 2) return;
    store.set('mw:searches', [q].concat(recentSearches().filter((x) => x.toLowerCase() !== q.toLowerCase())).slice(0, 8));
  }
  function showSugg(list) {
    suggItems = list; suggIdx = -1;
    const ul = $('#sugg'), q = $('#q');
    if (!list.length) { ul.hidden = true; q.setAttribute('aria-expanded', 'false'); q.removeAttribute('aria-activedescendant'); return; }
    let html = '', last = '';
    list.forEach((it, i) => {
      if (it.group !== last) { html += '<li class="sg-h" role="presentation">' + esc(it.group) + '</li>'; last = it.group; }
      html += '<li role="option" id="sg-' + i + '" data-i="' + i + '" aria-selected="false">' + esc(it.label) + '</li>';
    });
    ul.innerHTML = html + (list.some((x) => x.type === 'recent') ? '<li class="sg-clear" role="presentation"><button type="button" class="linkish" id="clear-recent">Clear recent searches</button></li>' : '');
    ul.hidden = false; q.setAttribute('aria-expanded', 'true');
    const cr = $('#clear-recent'); if (cr) cr.addEventListener('mousedown', (e) => { e.preventDefault(); store.set('mw:searches', []); hideSugg(); });
  }
  function hideSugg() { showSugg([]); }
  function moveSugg(d) {
    if (!suggItems.length) return;
    suggIdx = (suggIdx + d + suggItems.length) % suggItems.length;
    document.querySelectorAll('#sugg [role=option]').forEach((li) => li.setAttribute('aria-selected', String(+li.dataset.i === suggIdx)));
    $('#q').setAttribute('aria-activedescendant', 'sg-' + suggIdx);
    const el = $('#sg-' + suggIdx); if (el) el.scrollIntoView({ block: 'nearest' });
  }
  function chooseSugg(it) {
    hideSugg();
    if (it.type === 'buyer') { $('#q').value = ''; apply({ q: '', buyer: it.value }, { push: true }); rememberSearch(it.value); }
    else { $('#q').value = it.value; submitSearch(it.value); }
  }
  async function updateSugg() {
    if (document.activeElement !== $('#q')) return;   // never pop the list open when nobody is typing
    const v = $('#q').value.trim();
    const recents = recentSearches().filter((x) => !v || x.toLowerCase().includes(v.toLowerCase())).slice(0, 5).map((x) => ({ group: 'Recent searches', type: 'recent', label: x, value: x }));
    if (v.length < 2) { showSugg(recents.concat(v ? [] : IDEAS.map((x) => ({ group: 'Ideas to try', type: 'idea', label: x, value: x })))); return; }
    showSugg(recents);
    if (suggCtl) suggCtl.abort();
    const ctl = suggCtl = new AbortController();
    try {
      const r = await fetch(API_BASE + '/api/tenders/suggest?q=' + encodeURIComponent(v), { signal: ctl.signal });
      const j = await r.json();
      if (ctl !== suggCtl || $('#q').value.trim() !== v) return;
      showSugg(recents.concat((j.terms || []).map((x) => ({ group: 'Words in tenders', type: 'term', label: x, value: x })), (j.buyers || []).map((x) => ({ group: 'Buyers', type: 'buyer', label: x, value: x }))));
    } catch (_) { /* suggestions are a bonus */ }
  }

  /** Enter / Search button: recognise natural phrases, turn them into filters, keep the rest as keywords */
  function submitSearch(text) {
    clearTimeout(typeTimer); clearTimeout(suggTimer); if (suggCtl) { suggCtl.abort(); suggCtl = null; }
    const nl = S.parseNatural(text);
    if (nl.recognised.length) {
      window.__nlNote = 'We understood: <b>' + nl.recognised.map(esc).join(', ') + '</b>. Remove any filter below to undo.';
      $('#q').value = nl.q;
      apply(Object.assign({ q: nl.q }, nl.filters), { push: true });
    } else apply({ q: String(text || '').trim() }, { push: true });
    rememberSearch(text);
    hideSugg();
  }

  $('#search-form').addEventListener('submit', (e) => { e.preventDefault(); submitSearch($('#q').value); $('#q').blur && window.innerWidth <= 640 && $('#q').blur(); });
  $('#q').addEventListener('input', () => {
    clearTimeout(typeTimer); clearTimeout(suggTimer);
    typeTimer = setTimeout(() => { const v = $('#q').value.trim(); if (v !== st.q) apply({ q: v }, { push: false }); }, 400);  // live results; no new history entry per keystroke
    suggTimer = setTimeout(updateSugg, 150);
  });
  $('#q').addEventListener('focus', () => { if (!quietFocus) updateSugg(); });
  $('#q').addEventListener('blur', () => setTimeout(hideSugg, 120));
  $('#q').addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); if ($('#sugg').hidden) updateSugg(); else moveSugg(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); moveSugg(-1); }
    else if (e.key === 'Enter' && suggIdx >= 0 && suggItems[suggIdx]) { e.preventDefault(); chooseSugg(suggItems[suggIdx]); }
    else if (e.key === 'Escape' && !$('#sugg').hidden) { e.stopPropagation(); hideSugg(); }
  });
  $('#sugg').addEventListener('mousedown', (e) => { const li = e.target.closest('[role=option]'); if (li) { e.preventDefault(); chooseSugg(suggItems[+li.dataset.i]); } });

  // ------------------------------------------------------------------ filters
  Object.keys(ids).forEach((k) => $(ids[k]).addEventListener('change', () => apply({ [k]: $(ids[k]).value }, { push: true })));
  $('#f-closing').addEventListener('change', (e) => apply({ closing: e.target.value, closeFrom: '', closeTo: '' }, { push: true }));
  const closeRange = () => apply({ closing: 'custom', closeFrom: $('#f-closefrom').value, closeTo: $('#f-closeto').value }, { push: true });
  $('#f-closefrom').addEventListener('change', closeRange); $('#f-closeto').addEventListener('change', closeRange);
  $('#f-published').addEventListener('change', (e) => apply({ published: e.target.value }, { push: true }));
  $('#f-briefing').addEventListener('change', (e) => apply({ briefing: e.target.value }, { push: true }));
  $('#f-cidb').addEventListener('change', (e) => apply({ cidb: e.target.value }, { push: true }));
  $('#f-docs').addEventListener('change', (e) => apply({ hasDocs: e.target.checked ? '1' : '' }, { push: true }));
  $('#f-exact').addEventListener('change', (e) => apply({ exact: e.target.checked ? '1' : '' }, { push: true }));
  [['#f-buyer', 'buyer'], ['#f-method', 'method'], ['#f-min', 'minValue'], ['#f-max', 'maxValue']].forEach(([sel, key]) => {
    $(sel).addEventListener('change', () => { let v = $(sel).value.trim(); if (key === 'minValue' || key === 'maxValue') v = v.replace(/[^\d]/g, ''); apply({ [key]: v }, { push: true }); });
  });
  $('#more-toggle').addEventListener('click', () => setAdv($('#adv').hidden));
  const fToggle = $('#filters-toggle'), fRow = $('#filters-row');
  fToggle.addEventListener('click', () => { const on = fRow.classList.toggle('open'); fToggle.setAttribute('aria-expanded', String(on)); });

  $('#prev').addEventListener('click', () => { if (st.page > 1) { st = S.clone(Object.assign({}, st, { page: st.page - 1 })); pushOrReplace(true); load(); window.scrollTo({ top: 0, behavior: 'smooth' }); } });
  $('#next').addEventListener('click', () => { if (st.page < Math.ceil(total / PAGE_SIZE)) { st = S.clone(Object.assign({}, st, { page: st.page + 1 })); pushOrReplace(true); load(); window.scrollTo({ top: 0, behavior: 'smooth' }); } });

  // ------------------------------------------------------------------ saved searches (kept on this device)
  const savedSearches = () => store.get('mw:saved-searches', []);
  function renderSaved() {
    const list = savedSearches(), box = $('#saved-searches'), tog = $('#saved-toggle');
    tog.hidden = !list.length; $('#saved-count').textContent = list.length ? '(' + list.length + ')' : '';
    if (!list.length) { box.hidden = true; return; }
    box.innerHTML = '<p class="fine">Saved on this device only.</p><ul>' + list.map((s) => '<li><a href="tenders.html?' + esc(s.params) + '" data-open-saved="' + esc(s.id) + '">' + esc(s.name) + '</a><button type="button" class="linkish" data-del-saved="' + esc(s.id) + '" aria-label="Delete saved search ' + esc(s.name) + '">Delete</button></li>').join('') + '</ul>';
    box.querySelectorAll('[data-open-saved]').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); const s = list.find((x) => x.id === a.dataset.openSaved); if (s) { st = S.fromParams('?' + s.params); pushOrReplace(true); syncControls(); renderChips(); load(); } }));
    box.querySelectorAll('[data-del-saved]').forEach((b) => b.addEventListener('click', () => { store.set('mw:saved-searches', savedSearches().filter((x) => x.id !== b.dataset.delSaved)); renderSaved(); toast('Saved search deleted'); }));
  }
  $('#saved-toggle').addEventListener('click', () => { const box = $('#saved-searches'); box.hidden = !box.hidden; $('#saved-toggle').setAttribute('aria-expanded', String(!box.hidden)); });
  $('#save-search').addEventListener('click', () => {
    const params = S.toParams(Object.assign({}, st, { page: 1 })).toString();
    if (!params) { toast('Type a search or choose a filter first.', true); return; }
    const list = savedSearches();
    if (list.some((s) => s.params === params)) { toast('You already saved this search.'); return; }
    if (list.length >= 10) { toast('You can keep 10 saved searches. Delete one first.', true); return; }
    const name = S.chips(st).filter((c) => c.key !== 'sort').map((c) => c.label.replace(/^Search: /, '')).join(', ').slice(0, 60) || 'My search';
    list.unshift({ id: Math.random().toString(36).slice(2, 9), name, params, at: Date.now() });
    store.set('mw:saved-searches', list); renderSaved(); toast('Search saved on this device');
  });

  // ------------------------------------------------------------------ back / forward
  window.addEventListener('popstate', () => {
    st = S.fromParams(location.search);
    syncControls(); renderChips(); load();
    const o = new URLSearchParams(location.search).get('ocid');
    if (o && o !== currentOcid) openByOcid(o, { push: false, source: 'history' });
    else if (!o && currentOcid) closeDetail({ fromPop: true });
  });
  $('#detail-close').addEventListener('click', () => closeDetail());
  $('#detail-backdrop').addEventListener('click', () => closeDetail());

  // ------------------------------------------------------------------ start
  const first = new URLSearchParams(location.search);
  // old links from the province / category / home pages use the same names, so they keep working
  const deepOcid = (first.get('ocid') || '').trim();
  const fromAlert = first.get('from') === 'alert';
  if (first.get('from')) { if (fromAlert) track('alert_email_click'); first.delete('from'); try { history.replaceState({ mw: 1 }, '', location.pathname + (first.toString() ? '?' + first : '')); } catch (_) {} }
  if (window.MWAuth) MWAuth.hydrateNav();
  syncControls(); renderChips(); renderSaved();
  load();
  loadSaved();
  if (deepOcid && /^[A-Za-z0-9._:-]{3,120}$/.test(deepOcid)) openByOcid(deepOcid, { push: false, source: fromAlert ? 'email' : 'link' });
})();
