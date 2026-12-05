/* Made Well v21 dashboard add-ons: notification bell and panel, compliance tracker.
   Works next to dashboard.js. Every call is best-effort: if a v21 table is missing the rest of the dashboard still works. */
(function () {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const api = (p, o) => window.MWAuth.api(p, o);
  const day = (iso) => { try { return new Date(iso).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' }); } catch (_) { return ''; } };
  const store = { get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (_) { return d; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} } };
  const link = (l) => (/^https?:|^\/\//i.test(l || '') ? 'dashboard.html' : (l || 'dashboard.html')); // only paths on this site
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
  function openPanel(open) {
    panel.hidden = !open; btn.setAttribute('aria-expanded', String(open));
    if (open) { loadNotifs(); const f = panel.querySelector('button, a'); if (f) f.focus(); } else btn.focus();
  }
  btn.addEventListener('click', () => openPanel(panel.hidden));
  $('#np-close').addEventListener('click', () => openPanel(false));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !panel.hidden) { e.stopPropagation(); openPanel(false); } });
  document.addEventListener('mousedown', (e) => { if (!panel.hidden && !panel.contains(e.target) && !btn.contains(e.target)) { panel.hidden = true; btn.setAttribute('aria-expanded', 'false'); } });
  $('#np-readall').addEventListener('click', async () => { try { await api('/api/account/notifications/read', { method: 'POST', body: JSON.stringify({ all: true }) }); await loadNotifs(); } catch (_) {} });
  $('#np-list').addEventListener('click', (e) => {
    const a = e.target.closest('[data-nid]'); if (!a) return;
    const id = parseInt(a.dataset.nid, 10);
    track('notification_opened');
    api('/api/account/notifications/read', { method: 'POST', body: JSON.stringify({ ids: [id] }) }).catch(() => {});
    const href = a.getAttribute('href') || '';
    if (/^dashboard\.html#/.test(href)) { e.preventDefault(); location.hash = href.split('#')[1]; openPanel(false); }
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

  // ------------------------------------------------------------------ compliance data
  let comp = [];
  async function loadCompliance() {
    try { comp = (await api('/api/account/compliance')).items || []; } catch (_) { comp = []; }
    renderCompliance();
  }

  // ------------------------------------------------------------------ compliance tracker (dates are typed in by the person; nothing is verified)
  const KIND = { tax: 'Tax compliance', bbbee: 'B-BBEE certificate', csd: 'CSD registration', cidb: 'CIDB grading', coida: 'COIDA letter of good standing', other: 'Other' };
  const BADGE = { valid: ['Valid', 'ok'], expiring: ['Expiring soon', 'warn'], expired: ['Past its date', 'bad'], no_expiry: ['No date entered', 'none'] };
  function renderCompliance() {
    const box = $('#cp-list'); if (!box) return;
    if (!comp.length) { box.innerHTML = '<p class="muted">Nothing added yet. Add your tax compliance, B-BBEE certificate, CSD registration and so on, with their dates, and we will remind you before they run out.</p>'; return; }
    box.innerHTML = '<ul class="cp-items">' + comp.map((c) => { const b = BADGE[c.status] || BADGE.no_expiry; return '<li class="cp-' + b[1] + '"><div><strong>' + esc(c.label || KIND[c.kind]) + '</strong><span class="cp-badge">' + b[0] + (c.status === 'expiring' || c.status === 'valid' ? ' · ' + c.days_left + ' days' : '') + '</span><small>' + esc(KIND[c.kind] || '') + (c.reference ? ' · Ref ' + esc(c.reference) : '') + (c.expires_on ? ' · expires ' + esc(day(c.expires_on)) : '') + '</small></div><button type="button" class="linkish" data-cp-del="' + esc(c.id) + '" aria-label="Remove ' + esc(c.label || KIND[c.kind]) + '">Remove</button></li>'; }).join('') + '</ul>';
    box.querySelectorAll('[data-cp-del]').forEach((b) => b.addEventListener('click', async () => {
      if (!confirm('Remove this document from the tracker?')) return;
      try { await api('/api/account/compliance/' + b.dataset.cpDel, { method: 'DELETE' }); comp = comp.filter((c) => c.id !== b.dataset.cpDel); renderCompliance(); } catch (e) { window.MWDash && window.MWDash.toast(e.message || 'Could not remove it', true); }
    }));
  }
  const cpForm = $('#cp-form');
  if (cpForm) cpForm.addEventListener('submit', async (e) => {
    e.preventDefault(); const m = $('#cp-msg'); const f = cpForm;
    const body = { kind: f.kind.value, label: f.label.value, reference: f.reference.value, issued_on: f.issued_on.value, expires_on: f.expires_on.value };
    m.hidden = false; m.textContent = 'Saving…';
    try { const r = await api('/api/account/compliance', { method: 'POST', body: JSON.stringify(body) }); comp.push(r.item); comp.sort((a, b) => String(a.expires_on || '9999').localeCompare(String(b.expires_on || '9999'))); renderCompliance(); f.reset(); m.textContent = 'Added ✓'; }
    catch (err) { m.textContent = err.message || 'Could not save.'; }
  });

  // ------------------------------------------------------------------ start (after the page has checked the person is signed in)
  async function start() {
    let user = null; try { user = await window.MWAuth.getUser(); } catch (_) {}
    if (!user) return;
    loadNotifs(); loadCompliance();
    setInterval(() => { if (!document.hidden && panel.hidden) api('/api/account/notifications?limit=1').then((r) => setCount(r.unread || 0)).catch(() => {}); }, 120000);
  }
  start();
})();
