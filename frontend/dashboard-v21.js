/* Made Well v21 dashboard add-ons: notification centre, workspace (continue / needs attention / recently viewed), compliance tracker.
   Works next to dashboard.js. Every call is best-effort: if a v21 table is missing the rest of the dashboard still works. */
(function () {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const api = (p, o) => window.MWAuth.api(p, o);
  const day = (iso) => { try { return new Date(iso).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' }); } catch (_) { return ''; } };
  const left = (iso) => (iso ? Math.ceil((new Date(iso) - Date.now()) / 864e5) : null);
  const store = { get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (_) { return d; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} } };
  const link = (l) => (/^https?:|^\/\//i.test(l || '') ? 'dashboard.html' : (l || 'dashboard.html')); // only paths on this site
  const CHECK_TOTAL = 8;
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

  // ------------------------------------------------------------------ workspace
  let saved = [], comp = [], bill = null, alertInfo = null, edits = [];
  const viewed = () => store.get('mw:recent', []);
  function renderViewed() {
    const box = $('#ws-viewed'), list = viewed().slice(0, 6);
    box.innerHTML = '<h2>Recently viewed</h2>' + (list.length ? '<ul class="ws-list">' + list.map((t) => '<li><a href="tenders.html?ocid=' + encodeURIComponent(t.ocid) + '"><strong>' + esc(t.title || t.ocid) + '</strong><span>' + esc(t.buyer || '') + (t.closingDate ? ' · closes ' + esc(day(t.closingDate)) : '') + '</span></a></li>').join('') + '</ul><button type="button" class="linkish" id="ws-clear-viewed">Clear this list</button>' : '<p class="muted">Tenders you open will show up here, so you can find them again.</p><a class="btn small" href="tenders.html">Find tenders</a>');
    const c = $('#ws-clear-viewed'); if (c) c.addEventListener('click', () => { store.set('mw:recent', []); renderViewed(); });
  }
  function renderContinue() {
    const box = $('#ws-continue'), rows = [];
    edits.slice(0, 3).forEach((e) => rows.push({ href: 'dashboard.html?open=' + encodeURIComponent(e.ocid), t: 'Continue filling in: ' + (e.doc_title || 'your document'), s: 'Edited ' + day(e.updated_at) }));
    saved.filter((s) => s.status === 'applying').forEach((s) => {
      const done = Object.values(s.checklist || {}).filter(Boolean).length;
      if (done < CHECK_TOTAL) rows.push({ href: 'tenders.html?ocid=' + encodeURIComponent(s.ocid), t: 'Finish preparing: ' + (s.title || s.ocid), s: 'Checklist ' + done + ' of ' + CHECK_TOTAL + (s.closing_date ? ' · closes ' + day(s.closing_date) : '') });
    });
    const sv = new Set(saved.map((s) => s.ocid));
    const lastSeen = viewed().find((t) => !sv.has(t.ocid));
    if (lastSeen) rows.push({ href: 'tenders.html?ocid=' + encodeURIComponent(lastSeen.ocid), t: 'Pick up where you were: ' + (lastSeen.title || lastSeen.ocid), s: 'You looked at this but have not saved it' });
    const watch = saved.filter((s) => s.status === 'watching' && left(s.closing_date) != null && left(s.closing_date) >= 0).sort((a, b) => new Date(a.closing_date) - new Date(b.closing_date))[0];
    if (watch) rows.push({ href: 'tenders.html?ocid=' + encodeURIComponent(watch.ocid), t: 'Decide on: ' + (watch.title || watch.ocid), s: 'Saved · closes ' + day(watch.closing_date) });
    box.innerHTML = '<h2>Continue where you left off</h2>' + (rows.length ? '<ul class="ws-list">' + rows.slice(0, 5).map((r) => '<li><a href="' + esc(r.href) + '"><strong>' + esc(r.t) + '</strong><span>' + esc(r.s) + '</span></a></li>').join('') + '</ul>' : '<p class="muted">Nothing in progress yet. Save a tender or open a document and it will appear here.</p><a class="btn small" href="tenders.html">Find tenders</a>');
  }
  function renderActions() {
    const box = $('#ws-actions'), rows = [];
    if (bill && bill.state === 'past_due') rows.push({ href: '#', go: 'billing', t: 'Your Pro payment did not go through', s: 'Pro stays on until ' + day(bill.grace_ends_at) + '. Update your card on PayFast.' });
    if (bill && bill.state === 'suspended') rows.push({ href: '#', go: 'billing', t: 'Pro is paused', s: 'We have not received your payment. Subscribe again to switch it back on.' });
    saved.filter((s) => ['watching', 'applying'].includes(s.status || 'watching')).forEach((s) => { const d = left(s.closing_date); if (d != null && d >= 0 && d <= 3) rows.push({ href: 'tenders.html?ocid=' + encodeURIComponent(s.ocid), t: (d === 0 ? 'Closes today: ' : d === 1 ? 'Closes tomorrow: ' : 'Closes in ' + d + ' days: ') + (s.title || s.ocid), s: s.status === 'applying' ? 'You are applying: check the checklist' : 'Still only watching' }); });
    comp.filter((c) => c.status === 'expired' || c.status === 'expiring').forEach((c) => rows.push({ href: '#compliance', go: 'compliance', t: (c.label || c.kind) + (c.status === 'expired' ? ' has passed its date' : ' expires in ' + c.days_left + ' day' + (c.days_left === 1 ? '' : 's')), s: 'Based on the date you entered' }));
    if (alertInfo && alertInfo.prefs && alertInfo.prefs.enabled && alertInfo.newMatches > 0) rows.push({ href: 'tenders.html', t: alertInfo.newMatches + ' new tender' + (alertInfo.newMatches === 1 ? '' : 's') + ' match your alerts', s: 'Not emailed to you yet' });
    const nudge = $('#profile-nudge'); if (nudge && !nudge.hidden) rows.push({ href: '#profile', go: 'profile', t: 'Finish your company profile', s: (($('#pn-text') || {}).textContent || '').replace(/^.*Still to add:/, 'Still to add:') });
    box.innerHTML = '<h2>Needs your attention</h2>' + (rows.length ? '<ul class="ws-list">' + rows.slice(0, 6).map((r) => '<li><a href="' + esc(r.href) + '"' + (r.go ? ' data-go="' + r.go + '"' : '') + '><strong>' + esc(r.t) + '</strong><span>' + esc(r.s) + '</span></a></li>').join('') + '</ul>' : '<p class="muted">All clear. Nothing needs you right now.</p>');
    box.querySelectorAll('[data-go]').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); const g = a.dataset.go; if (g === 'billing') { const pc = $('#plan-card'); if (pc) pc.scrollIntoView({ behavior: 'smooth', block: 'center' }); } else { window.MWDash && window.MWDash.showTab(g); const t = $('#tab-' + g); if (t) t.scrollIntoView({ behavior: 'smooth', block: 'start' }); } }));
  }
  async function loadWorkspaceData() {
    const [e, c, b, a] = await Promise.allSettled([api('/api/account/doc-edits'), api('/api/account/compliance'), window.MWBilling ? window.MWBilling.status() : Promise.reject(), api('/api/account/alerts')]);
    edits = e.status === 'fulfilled' ? (e.value.items || []) : []; comp = c.status === 'fulfilled' ? (c.value.items || []) : [];
    bill = b.status === 'fulfilled' ? b.value : null; alertInfo = a.status === 'fulfilled' ? a.value : null;
    renderCompliance(); renderContinue(); renderActions();
  }
  document.addEventListener('mw:saved', (ev) => { saved = ev.detail || []; renderContinue(); renderActions(); });
  window.addEventListener('mw:billing', () => { if (window.MWBilling) window.MWBilling.status().then((b) => { bill = b; renderActions(); }).catch(() => {}); });

  // ------------------------------------------------------------------ compliance tracker (dates are typed in by the person; nothing is verified)
  const KIND = { tax: 'Tax compliance', bbbee: 'B-BBEE certificate', csd: 'CSD registration', cidb: 'CIDB grading', coida: 'COIDA letter of good standing', other: 'Other' };
  const BADGE = { valid: ['Valid', 'ok'], expiring: ['Expiring soon', 'warn'], expired: ['Past its date', 'bad'], no_expiry: ['No date entered', 'none'] };
  function renderCompliance() {
    const box = $('#cp-list'); if (!box) return;
    if (!comp.length) { box.innerHTML = '<p class="muted">Nothing added yet. Add your tax compliance, B-BBEE certificate, CSD registration and so on, with their dates, and we will remind you before they run out.</p>'; return; }
    box.innerHTML = '<ul class="cp-items">' + comp.map((c) => { const b = BADGE[c.status] || BADGE.no_expiry; return '<li class="cp-' + b[1] + '"><div><strong>' + esc(c.label || KIND[c.kind]) + '</strong><span class="cp-badge">' + b[0] + (c.status === 'expiring' || c.status === 'valid' ? ' · ' + c.days_left + ' days' : '') + '</span><small>' + esc(KIND[c.kind] || '') + (c.reference ? ' · Ref ' + esc(c.reference) : '') + (c.expires_on ? ' · expires ' + esc(day(c.expires_on)) : '') + '</small></div><button type="button" class="linkish" data-cp-del="' + esc(c.id) + '" aria-label="Remove ' + esc(c.label || KIND[c.kind]) + '">Remove</button></li>'; }).join('') + '</ul>';
    box.querySelectorAll('[data-cp-del]').forEach((b) => b.addEventListener('click', async () => {
      if (!confirm('Remove this document from the tracker?')) return;
      try { await api('/api/account/compliance/' + b.dataset.cpDel, { method: 'DELETE' }); comp = comp.filter((c) => c.id !== b.dataset.cpDel); renderCompliance(); renderActions(); } catch (e) { window.MWDash && window.MWDash.toast(e.message || 'Could not remove it', true); }
    }));
  }
  const cpForm = $('#cp-form');
  if (cpForm) cpForm.addEventListener('submit', async (e) => {
    e.preventDefault(); const m = $('#cp-msg'); const f = cpForm;
    const body = { kind: f.kind.value, label: f.label.value, reference: f.reference.value, issued_on: f.issued_on.value, expires_on: f.expires_on.value };
    m.hidden = false; m.textContent = 'Saving…';
    try { const r = await api('/api/account/compliance', { method: 'POST', body: JSON.stringify(body) }); comp.push(r.item); comp.sort((a, b) => String(a.expires_on || '9999').localeCompare(String(b.expires_on || '9999'))); renderCompliance(); renderActions(); f.reset(); m.textContent = 'Added ✓'; }
    catch (err) { m.textContent = err.message || 'Could not save.'; }
  });

  // ------------------------------------------------------------------ start (after the page has checked the person is signed in)
  async function start() {
    renderViewed(); renderContinue(); renderActions();
    let user = null; try { user = await window.MWAuth.getUser(); } catch (_) {}
    if (!user) return;
    loadNotifs(); loadWorkspaceData();
    setInterval(() => { if (!document.hidden && panel.hidden) api('/api/account/notifications?limit=1').then((r) => setCount(r.unread || 0)).catch(() => {}); }, 120000);
  }
  start();
})();
