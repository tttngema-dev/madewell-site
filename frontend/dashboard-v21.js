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

  // ------------------------------------------------------------------ notification bell
  // The bell is a link to the notifications page. Here we only keep its red unread number up to date.
  const btn = $('#notif-btn');
  function setCount(n) { const el = $('#notif-n'); if (!el || !btn) return; el.hidden = !n; el.textContent = n > 99 ? '99+' : String(n); btn.setAttribute('aria-label', n ? 'Notifications, ' + n + ' unread' : 'Notifications'); }
  const refresh = () => api('/api/account/notifications?limit=1').then((r) => setCount(r.unread || 0)).catch(() => {});

  // The notifications open as a layer ON TOP of the dashboard (the dashboard underneath is never reloaded), like leaving and re-entering a screen in an app.
  // The layer is the notifications page in a frame that is loaded quietly in the background, so it opens instantly.
  let ov = null, frame = null, pushed = false;
  const ORIGIN = location.origin;
  function build() {
    if (ov) return;
    ov = document.createElement('div'); ov.className = 'nc-overlay'; ov.hidden = true; ov.setAttribute('role', 'dialog'); ov.setAttribute('aria-modal', 'true'); ov.setAttribute('aria-label', 'Notifications');
    ov.innerHTML = '<div class="nc-sheet"><iframe class="nc-frame" title="Notifications" src="notifications.html?embed=1"></iframe></div>';
    document.body.appendChild(ov); frame = ov.querySelector('iframe');
    ov.addEventListener('mousedown', (e) => { if (e.target === ov) closeNotifs(); }); // tap outside (computer)
  }
  const tell = (m) => { try { frame && frame.contentWindow && frame.contentWindow.postMessage(Object.assign({ mwnc: 1 }, m), ORIGIN); } catch (_) {} };
  function showOverlay(open, quick) {
    build();
    if (open) {
      ov.classList.toggle('quick', !!quick); ov.hidden = false;
      document.documentElement.classList.add('nc-open');
      requestAnimationFrame(() => ov.classList.add('on'));
      tell({ t: 'show' }); try { frame.focus(); } catch (_) {}
    } else {
      ov.classList.remove('on'); document.documentElement.classList.remove('nc-open');
      setTimeout(() => { if (!ov.classList.contains('on')) ov.hidden = true; }, quick ? 0 : 200);
    }
  }
  function openNotifs(o) {
    o = o || {};
    if (o.restore) { pushed = true; showOverlay(true, true); return; }
    if (ov && !ov.hidden) return;
    try { history.pushState(Object.assign({}, history.state, { mwnotif: 1 }), '', location.href); pushed = true; } catch (_) {}
    showOverlay(true, false); track('notifications_opened');
  }
  function closeNotifs() { if (!ov || ov.hidden) return; if (pushed) { pushed = false; try { history.back(); return; } catch (_) {} } showOverlay(false); btn && btn.focus && btn.focus({ preventScroll: true }); }
  if (btn) btn.addEventListener('click', (e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1) return; e.preventDefault(); openNotifs(); });
  window.addEventListener('popstate', () => {
    const on = !!(history.state && history.state.mwnotif);
    if (on && (!ov || ov.hidden)) { pushed = true; showOverlay(true, false); }
    else if (!on && ov && !ov.hidden) { pushed = false; showOverlay(false); if (btn && btn.focus) btn.focus({ preventScroll: true }); }
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && ov && !ov.hidden) { e.stopPropagation(); closeNotifs(); } }, true);
  window.addEventListener('message', (e) => {
    if (e.origin !== ORIGIN || !e.data || e.data.mwnc !== 1) return;
    if (e.data.t === 'close') closeNotifs();
    else if (e.data.t === 'unread') setCount(+e.data.n || 0);
    else if (e.data.t === 'go' && typeof e.data.href === 'string') {
      const h = e.data.href;
      if (/^dashboard\.html#/.test(h)) { pushed = false; showOverlay(false, true); location.hash = h.split('#')[1]; } // a tab on this same page
      else if (/^[a-z0-9_\-./?=&%#]+$/i.test(h) && !/^\w+:|^\/\//.test(h)) location.href = h; // leaves the page; coming Back reopens the notifications layer
    }
  });

  async function start() {
    let user = null; try { user = await window.MWAuth.getUser(); } catch (_) {}
    if (!user) return;
    refresh();
    setInterval(() => { if (!document.hidden) refresh(); }, 120000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) { refresh(); if (ov && !ov.hidden) tell({ t: 'show' }); } });
    window.addEventListener('pageshow', (e) => { if (e.persisted) { refresh(); if (ov && !ov.hidden) tell({ t: 'show' }); } }); // restored with Back
    if (!ov) (window.requestIdleCallback || ((f) => setTimeout(f, 1200)))(build); // load the layer quietly so it opens instantly
  }
  // Came back with Back from a tender you opened from the notifications: put the layer straight back, no waiting.
  if (history.state && history.state.mwnotif) openNotifs({ restore: true });
  start();
})();
