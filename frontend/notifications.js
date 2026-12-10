/* Notifications page. Opens from the bell on the dashboard. Each notification opens its tender or page,
   and Back brings you straight back to this list (it paints from a saved copy first, so it never flashes empty). */
(function () {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const api = (p, o) => window.MWAuth.api(p, o);
  const CACHE = 'mw_nc';
  // Inside the dashboard the page runs as a layer in a frame: closing, opening a tender and the unread number are passed up to the dashboard.
  const EMBED = (() => { try { return window.parent !== window && /[?&]embed=1/.test(location.search); } catch (_) { return false; } })();
  if (EMBED) document.documentElement.classList.add('embed');
  const up = (m) => { try { window.parent.postMessage(Object.assign({ mwnc: 1 }, m), location.origin); } catch (_) {} };

  // ---------------------------------------------------------------- what each kind looks like
  const P = {
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    calendar: '<rect x="3.5" y="5" width="17" height="15" rx="2.5"/><path d="M8 3v4M16 3v4M3.5 10h17"/>',
    shield: '<path d="M12 3l7 3v5.5c0 4.4-2.9 7.9-7 9.5-4.1-1.6-7-5.1-7-9.5V6z"/><path d="M8.8 12.2l2.2 2.2 4.2-4.4"/>',
    card: '<rect x="3" y="5.5" width="18" height="13" rx="2.5"/><path d="M3 10h18M7 15h3"/>',
    crown: '<path d="M3.5 8l4.3 3.6L12 5l4.2 6.6L20.5 8l-1.7 10.5H5.2z"/>',
    coins: '<ellipse cx="12" cy="7" rx="7" ry="3"/><path d="M5 7v5c0 1.7 3.1 3 7 3s7-1.3 7-3V7M5 12v5c0 1.7 3.1 3 7 3s7-1.3 7-3v-5"/>',
    doc: '<path d="M7 3h7l5 5v12a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"/><path d="M14 3v5h5M9 13h6M9 17h6"/>',
    bell: '<path d="M6 9a6 6 0 1 1 12 0c0 6 2.5 7.5 2.5 7.5h-17S6 15 6 9z"/><path d="M10 20a2 2 0 0 0 4 0"/>',
    alert: '<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17.2v.1"/>',
  };
  function meta(kind) {
    const k = String(kind || '');
    if (k === 'closing') return { i: 'clock', h: 28 };
    if (k === 'briefing') return { i: 'calendar', h: 215 };
    if (k === 'compliance') return { i: 'shield', h: 160 };
    if (k === 'payment_failed' || k === 'payment_overdue') return { i: 'alert', h: 5 };
    if (k.startsWith('payment')) return { i: 'card', h: 150 };
    if (k.startsWith('subscription')) return { i: 'crown', h: 45 };
    if (k.startsWith('affiliate')) return { i: 'coins', h: 270 };
    if (/match|tender|alert/.test(k)) return { i: 'doc', h: 200 };
    return { i: 'bell', h: 215 };
  }
  const icon = (n) => { const m = meta(n.kind); return '<span class="av" style="--h:' + m.h + '"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + P[m.i] + '</svg></span>'; };

  // ---------------------------------------------------------------- time
  function ago(iso) {
    const t = new Date(iso).getTime(); if (!t) return '';
    const s = Math.max(0, (Date.now() - t) / 1000);
    if (s < 60) return 'Just now';
    if (s < 3600) return Math.floor(s / 60) + ' min ago';
    if (s < 86400) return Math.floor(s / 3600) + ' h ago';
    if (s < 172800) return 'Yesterday';
    if (s < 7 * 86400) return Math.floor(s / 86400) + ' days ago';
    return new Date(iso).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: new Date(iso).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
  }
  function groupOf(iso) {
    const d = new Date(iso), n = new Date();
    const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const diff = Math.round((day(n) - day(d)) / 864e5);
    return diff <= 0 ? 'Today' : diff === 1 ? 'Yesterday' : diff < 7 ? 'This week' : diff < 31 ? 'This month' : 'Earlier';
  }

  // ---------------------------------------------------------------- links
  function linkOf(l) {
    if (/^https?:|^\/\//i.test(l || '')) return 'dashboard.html'; // only paths on this site
    l = l || 'dashboard.html';
    if (/^tenders\.html\?/.test(l) && !/[?&]from=/.test(l)) l += '&from=dashboard'; // closing the tender goes Back to this list
    return l;
  }

  // ---------------------------------------------------------------- state
  let items = [], unread = 0, filter = 'all', limit = 40, canMore = false, user = null, lastSig = '';
  const track = (n) => { try { window.MWTrack && window.MWTrack.event(n); } catch (_) {} };
  const saveCache = () => { try { sessionStorage.setItem(CACHE, JSON.stringify({ items: items.slice(0, 60), unread, at: Date.now() })); } catch (_) {} };
  function toast(t) { const el = $('#toast'); el.textContent = t; el.hidden = false; clearTimeout(toast._t); toast._t = setTimeout(() => { el.hidden = true; }, 2200); }

  // ---------------------------------------------------------------- drawing
  function row(n) {
    return '<li class="it' + (n.read_at ? '' : ' unread') + '" data-id="' + n.id + '"><a href="' + esc(linkOf(n.link)) + '" data-id="' + n.id + '">' + icon(n) +
      '<span class="tx"><b>' + esc(n.title) + '</b>' + (n.body ? '<span>' + esc(n.body) + '</span>' : '') + '<small>' + esc(ago(n.created_at)) + '</small></span><i class="dot" aria-hidden="true"></i></a></li>';
  }
  function draw() {
    const list = $('#list'), shown = filter === 'unread' ? items.filter((n) => !n.read_at) : items;
    $('#list').setAttribute('aria-busy', 'false');
    const c = $('#cnt'); c.hidden = !unread; c.textContent = unread > 99 ? '99+' : unread; $('#t-unread').setAttribute('aria-label', unread ? 'Unread, ' + unread : 'Unread');
    $('#readall').disabled = !unread;
    document.title = (unread ? '(' + unread + ') ' : '') + 'Notifications · Made Well';
    if (EMBED) up({ t: 'unread', n: unread });
    if (!shown.length) {
      const none = filter === 'unread';
      list.innerHTML = '<div class="empty"><div class="big"><svg viewBox="0 0 24 24" width="40" height="40" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (none ? P.shield : P.bell) + '</svg></div>' +
        '<h2>' + (none ? 'You are all caught up' : 'Nothing here yet') + '</h2><p>' + (none ? 'No unread notifications.' : 'Closing dates, new tenders that match your alerts and payment updates will show up here.') + '</p>' +
        (none ? '' : '<a class="btn" href="tenders.html">Find tenders</a>') + '</div>';
    } else {
      let html = '', g = '';
      shown.forEach((n) => { const gg = groupOf(n.created_at); if (gg !== g) { if (g) html += '</ul>'; g = gg; html += '<h2 class="grp">' + gg + '</h2><ul class="ul">'; } html += row(n); });
      list.innerHTML = html + '</ul>';
    }
    $('#more').hidden = !(canMore && filter === 'all');
  }

  // ---------------------------------------------------------------- loading
  async function load(more) {
    try {
      if (more) limit = 100;
      const r = await api('/api/account/notifications?limit=' + limit);
      const next = r.items || [];
      canMore = next.length >= limit && limit < 100;
      const sig = JSON.stringify([next.map((n) => [n.id, n.read_at]), r.unread, canMore]);
      items = next; unread = r.unread || 0;
      $('#offline').hidden = true;
      if (sig !== lastSig || more) { lastSig = sig; draw(); }
      saveCache();
    } catch (e) {
      $('#offline').hidden = !items.length; // we have a saved copy on screen
      if (!items.length) { $('#list').setAttribute('aria-busy', 'false'); $('#list').innerHTML = '<div class="empty"><h2>Could not load notifications</h2><p>Check your connection and try again.</p><a class="btn" href="notifications.html">Try again</a></div>'; }
    }
  }
  function paintCache() {
    try { const c = JSON.parse(sessionStorage.getItem(CACHE) || 'null'); if (c && Array.isArray(c.items)) { items = c.items; unread = c.unread || 0; draw(); return true; } } catch (_) {}
    return false;
  }

  // ---------------------------------------------------------------- actions
  function markLocal(ids) {
    let changed = 0;
    items.forEach((n) => { if (ids === 'all' ? !n.read_at : ids.includes(n.id) && !n.read_at) { n.read_at = new Date().toISOString(); changed++; } });
    unread = ids === 'all' ? 0 : Math.max(0, unread - changed);
    lastSig = ''; saveCache();
    document.querySelectorAll('.it.unread').forEach((li) => { if (ids === 'all' || ids.includes(+li.dataset.id)) li.classList.remove('unread'); });
    const c = $('#cnt'); c.hidden = !unread; c.textContent = unread > 99 ? '99+' : unread; $('#readall').disabled = !unread;
    document.title = (unread ? '(' + unread + ') ' : '') + 'Notifications · Made Well';
    if (EMBED) up({ t: 'unread', n: unread });
    if (filter === 'unread') setTimeout(draw, 250);
  }
  $('#list').addEventListener('click', async (e) => {
    const a = e.target.closest('a[data-id]'); if (!a) return;
    const id = +a.dataset.id, href = a.getAttribute('href');
    track('notification_opened');
    const wasNew = items.some((n) => n.id === id && !n.read_at);
    if (wasNew) markLocal([id]);
    const save = wasNew ? api('/api/account/notifications/read', { method: 'POST', body: JSON.stringify({ ids: [id] }) }).catch(() => {}) : Promise.resolve();
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1) return; // new tab: the browser handles it
    e.preventDefault();
    await Promise.race([save, new Promise((r) => setTimeout(r, 1200))]); // let "read" reach the server before the page changes
    if (EMBED) up({ t: 'go', href }); else location.href = href;
  });
  $('#readall').addEventListener('click', async () => {
    if (!unread) return;
    markLocal('all'); toast('All marked as read');
    try { await api('/api/account/notifications/read', { method: 'POST', body: JSON.stringify({ all: true }) }); } catch (_) { toast('Could not save that. Try again.'); load(); }
  });
  document.querySelectorAll('.ntabs [data-f]').forEach((b) => b.addEventListener('click', () => {
    filter = b.dataset.f; document.querySelectorAll('.ntabs [data-f]').forEach((x) => x.setAttribute('aria-selected', String(x === b))); draw(); window.scrollTo({ top: 0 });
  }));
  $('#more').addEventListener('click', () => { $('#more').textContent = 'Loading…'; load(true).then(() => { $('#more').textContent = 'Show older notifications'; }); });
  $('#back').addEventListener('click', () => {
    if (EMBED) { up({ t: 'close' }); return; }
    let same = false; try { same = !!document.referrer && new URL(document.referrer).origin === location.origin; } catch (_) {}
    if (same && history.length > 1) history.back(); else location.href = 'dashboard.html';
  });

  // ---------------------------------------------------------------- settings
  const PREFS = [['closing_soon', 'Closing dates, briefings and expiring certificates'], ['new_matches', 'New tenders that match my alerts'], ['payments', 'Payments and subscription'], ['documents', 'Documents I am working on']];
  $('#prefs-btn').addEventListener('click', async () => {
    const box = $('#prefs'), open = box.hidden; box.hidden = !open; $('#prefs-btn').setAttribute('aria-expanded', String(open));
    if (!open) return;
    box.innerHTML = '<p class="fine">Loading…</p>';
    let prefs; try { prefs = (await api('/api/account/notification-prefs')).prefs; } catch (_) { box.innerHTML = '<p class="fine">Settings could not be loaded.</p>'; return; }
    box.innerHTML = '<h2>What should we tell you about?</h2><p class="fine">Switch off anything you do not want.</p>' + PREFS.map(([k, l]) => '<label><span>' + esc(l) + '</span><input type="checkbox" role="switch" data-k="' + k + '"' + (prefs[k] ? ' checked' : '') + '></label>').join('') + '<p class="saved" id="saved" role="status"></p>';
    box.querySelectorAll('[data-k]').forEach((c) => c.addEventListener('change', async () => {
      const m = $('#saved');
      try { await api('/api/account/notification-prefs', { method: 'PUT', body: JSON.stringify({ [c.dataset.k]: c.checked }) }); m.textContent = 'Saved'; } catch (_) { c.checked = !c.checked; m.textContent = 'Not saved. Try again.'; }
    }));
  });

  // ---------------------------------------------------------------- keep it fresh
  window.addEventListener('pageshow', (e) => { if (e.persisted && user) load(); }); // arriving with Back: show what is read now
  document.addEventListener('visibilitychange', () => { if (!document.hidden && user) load(); });
  setInterval(() => { if (!document.hidden && user) { load(); document.querySelectorAll('.it').forEach((li) => { const n = items.find((x) => x.id === +li.dataset.id); const s = li.querySelector('small'); if (n && s) s.textContent = ago(n.created_at); }); } }, 60000);
  window.addEventListener('online', () => user && load());
  window.addEventListener('message', (e) => { if (e.origin === location.origin && e.data && e.data.mwnc === 1 && e.data.t === 'show' && user) load(); });

  // ---------------------------------------------------------------- start
  (async function start() {
    paintCache(); // instant: the last copy we saved
    try { user = await window.MWAuth.requireUser('login.html'); } catch (_) {}
    if (!user) return;
    await load();
  })();
})();
