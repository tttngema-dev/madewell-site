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
  async function start() {
    let user = null; try { user = await window.MWAuth.getUser(); } catch (_) {}
    if (!user) return;
    refresh();
    setInterval(() => { if (!document.hidden) refresh(); }, 120000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
    window.addEventListener('pageshow', (e) => { if (e.persisted) refresh(); }); // back from the notifications page
  }
  start();
})();
