/* Made Well v21 dashboard add-ons: notification bell and panel.
   Works next to dashboard.js. Every call is best-effort: if a v21 table is missing the rest of the dashboard still works. */
(function () {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const api = (p, o) => window.MWAuth.api(p, o);
  const day = (iso) => { try { return new Date(iso).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' }); } catch (_) { return ''; } };
  const store = { get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (_) { return d; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} } };
  const link = (l) => {
    if (/^https?:|^\/\//i.test(l || '')) return 'dashboard.html'; // only paths on this site
    l = l || 'dashboard.html';
    if (/^tenders\.html\?/.test(l) && !/[?&]from=/.test(l)) l += '&from=dashboard'; // so closing the tender takes you back here
    return l;
  };
  const track = (n, p) => { try { window.MWTrack && window.MWTrack.event(n, p); } catch (_) {} };

  // ------------------------------------------------------------------ notification centre
  let notifs = [], notifPrefs = null;
  const panel = $('#notif-panel'), btn = $('#notif-btn');
  function setCount(n) { const el = $('#notif-n'); if (!el) return; el.hidden = !n; el.textContent = n > 99 ? '99+' : String(n); btn.setAttribute('aria-label', n ? 'Notifications, ' + n + ' unread' : 'Notifications'); }
  async function loadNotifs() {
    try { const r = await api('/api/account/notifications?limit=30'); notifs = r.items || []; setCount(r.unread || 0); renderNotifs(); return r; }
    catch (e) { notifs = []; renderNotifs(e.message); return null; }
  }
  function renderNotifs(err) {
    const ul = $('#np-list'); if (!ul) return;
    ul.innerHTML = err ? '<li class="muted">Notifications could not be loaded right now.</li>' : notifs.length ? notifs.map((n) => '<li class="' + (n.read_at ? '' : 'unread') + '"><a href="' + esc(link(n.link)) + '" data-nid="' + n.id + '"><strong>' + esc(n.title) + '</strong>' + (n.body ? '<span>' + esc(n.body) + '</span>' : '') + '<small>' + esc(day(n.created_at)) + (n.read_at ? '' : ' · new') + '</small></a></li>').join('') : '<li class="muted">Nothing yet. We will tell you here when a saved tender is about to close, a certificate is about to run out, or something happens with your subscription.</li>';
  }
  // The open panel is a real history entry, so Back closes it (or returns to it after you open a tender from it) instead of leaving the dashboard.
  let panelPushed = false;
  function showPanel(open) {
    panel.hidden = !open; btn.setAttribute('aria-expanded', String(open));
    if (open) { loadNotifs(); const f = panel.querySelector('button, a'); if (f) f.focus({ preventScroll: true }); }
  }
  function openPanel(open, o) {
    o = o || {};
    if (open) {
      if (!panelPushed && !o.restore) { try { history.pushState(Object.assign({}, history.state, { mwnotif: 1 }), '', location.href); panelPushed = true; } catch (_) {} }
      if (o.restore) panelPushed = true;
      showPanel(true);
    } else {
      if (panelPushed && !o.silent) { panelPushed = false; try { history.back(); } catch (_) {} } // popstate hides it
      showPanel(false);
      if (!o.silent && !o.noFocus) btn.focus({ preventScroll: true });
    }
  }
  window.addEventListener('popstate', () => {
    const on = !!(history.state && history.state.mwnotif);
    if (on && panel.hidden) { panelPushed = true; showPanel(true); }
    else if (!on && !panel.hidden) { panelPushed = false; showPanel(false); }
    else if (!on) panelPushed = false;
  });
  window.addEventListener('pageshow', (e) => { if (e.persisted && window.MWAuth) loadNotifs(); }); // coming back with Back: show what is read now
  btn.addEventListener('click', () => openPanel(panel.hidden));
  $('#np-close').addEventListener('click', () => openPanel(false));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !panel.hidden) { e.stopPropagation(); openPanel(false); } });
  document.addEventListener('mousedown', (e) => { if (!panel.hidden && !panel.contains(e.target) && !btn.contains(e.target)) openPanel(false, { noFocus: true }); });
  $('#np-readall').addEventListener('click', async () => { try { await api('/api/account/notifications/read', { method: 'POST', body: JSON.stringify({ all: true }) }); await loadNotifs(); } catch (_) {} });
  $('#np-list').addEventListener('click', async (e) => {
    const a = e.target.closest('[data-nid]'); if (!a) return;
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1) return; // new tab: let the browser do it
    const id = parseInt(a.dataset.nid, 10);
    track('notification_opened');
    const href = a.getAttribute('href') || '';
    // mark it read on screen straight away, so it is no longer green when you come back
    const li = a.closest('li'); const wasNew = li && li.classList.contains('unread');
    if (li) li.classList.remove('unread');
    const sm = a.querySelector('small'); if (sm) sm.textContent = sm.textContent.replace(' · new', '');
    const n = notifs.find((x) => x.id === id); if (n && !n.read_at) n.read_at = new Date().toISOString();
    if (wasNew) { const c = $('#notif-n'); const cur = parseInt((c && c.textContent) || '0', 10) || 0; setCount(Math.max(0, cur - 1)); }
    const save = api('/api/account/notifications/read', { method: 'POST', body: JSON.stringify({ ids: [id] }) }).catch(() => {});
    if (/^dashboard\.html#/.test(href)) { e.preventDefault(); openPanel(false, { silent: true }); panelPushed = false; location.hash = href.split('#')[1]; return; }
    e.preventDefault();
    await Promise.race([save, new Promise((r) => setTimeout(r, 1500))]); // let the "read" reach the server before the page changes
    location.href = href;
  });
  const PREF_LABELS = [['closing_soon', 'Closing dates, briefings and expiring certificates'], ['new_matches', 'New tenders that match my alerts'], ['payments', 'Payments and subscription'], ['documents', 'Documents I am working on']];
  $('#np-prefs-toggle').addEventListener('click', async () => {
    const box = $('#np-prefs'), on = box.hidden; box.hidden = !on; $('#np-prefs-toggle').setAttribute('aria-expanded', String(on));
    if (!on) return;
    box.innerHTML = '<p class="muted">Loading…</p>';
    try { notifPrefs = (await api('/api/account/notification-prefs')).prefs; } catch (_) { box.innerHTML = '<p class="muted">Settings could not be loaded.</p>'; return; }
    box.innerHTML = '<p class="fine">Tell me about:</p>' + PREF_LABELS.map(([k, l]) => '<label><input type="checkbox" data-pref="' + k + '" ' + (notifPrefs[k] ? 'checked' : '') + '> ' + esc(l) + '</label>').join('') + '<p class="fine" id="np-pref-msg" role="status"></p>';
    box.querySelectorAll('[data-pref]').forEach((c) => c.addEventListener('change', async () => {
      const m = $('#np-pref-msg');
      try { notifPrefs = (await api('/api/account/notification-prefs', { method: 'PUT', body: JSON.stringify({ [c.dataset.pref]: c.checked }) })).prefs; m.textContent = 'Saved'; } catch (e) { c.checked = !c.checked; m.textContent = 'Not saved. Try again.'; }
    }));
  });

  // ------------------------------------------------------------------ start (after the page has checked the person is signed in)
  async function start() {
    let user = null; try { user = await window.MWAuth.getUser(); } catch (_) {}
    if (!user) return;
    loadNotifs();
    if (history.state && history.state.mwnotif) openPanel(true, { restore: true });
    setInterval(() => { if (!document.hidden && panel.hidden) api('/api/account/notifications?limit=1').then((r) => setCount(r.unread || 0)).catch(() => {}); }, 120000);
  }
  start();
})();
