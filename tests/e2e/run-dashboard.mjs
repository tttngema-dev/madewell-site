// Browser tests for the dashboard add-ons. Run: node tests/e2e/run-dashboard.mjs  (needs Playwright + Chromium)
import { createRequire } from 'node:module';
import { start, ctl } from './mock-server.mjs';
const require = createRequire(import.meta.url);
let pw; try { pw = require('playwright'); } catch { pw = require('/opt/npm-tools/node_modules/playwright'); }
const results = [];
const check = (name, ok, extra) => { results.push(ok); console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '  -> ' + (extra ?? ''))); };
const { server, port } = await start(); const base = 'http://127.0.0.1:' + port;
const browser = await pw.chromium.launch();
const SUPA = `window.supabase={createClient:function(){return{auth:{getSession:async function(){return{data:{session:{user:{id:"u1",email:"me@example.org"},access_token:"tok"}},error:null}},signOut:async function(){}}}}};`;
const set = (o) => fetch(base + '/__ctl', { method: 'POST', body: JSON.stringify(o) });
const D = 864e5, iso = (d) => new Date(Date.now() + d * D).toISOString();
async function open(viewport = { width: 1200, height: 900 }, pre) {
  const ctx = await browser.newContext({ viewport }); const page = await ctx.newPage(); const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|net::ERR/.test(m.text())) errors.push('console: ' + m.text()); });
  await page.route('**/*', (r) => { const u = r.request().url(); if (u.includes('cdn.jsdelivr.net/npm/@supabase')) return r.fulfill({ contentType: 'text/javascript', body: SUPA }); if (u.startsWith('http://localhost:4000')) return r.continue({ url: base + u.slice(21) }); if (!u.startsWith(base)) return r.abort(); return r.continue(); });
  if (pre) await page.addInitScript(pre);
  return { page, errors };
}
try {
  await set({ reset: true, signedIn: true,
    saved: [
      { id: 1, ocid: 'ocds-9t57fa-1001', title: 'Zebra cleaning contract', buyer: 'City of Johannesburg', closing_date: iso(2), status: 'applying', checklist: { read: true, docs: true }, created_at: iso(-5) },
      { id: 2, ocid: 'ocds-9t57fa-1002', title: 'Alpha security guarding', buyer: 'SANRAL', closing_date: iso(20), status: 'watching', created_at: iso(-1) },
      { id: 3, ocid: 'ocds-9t57fa-1003', title: 'Mid catering', buyer: 'Dept of Health', closing_date: iso(9), status: 'submitted', created_at: iso(-3) } ],
    edits: [{ id: 'e1', ocid: 'ocds-9t57fa-1001', doc_url: 'x', doc_title: 'SBD 4 declaration', updated_at: iso(-1) }],
    notifs: [{ id: 7, kind: 'closing', title: 'Closes within a week', body: 'Alpha security guarding', link: 'tenders.html?ocid=ocds-9t57fa-1002', created_at: iso(-1), read_at: null }, { id: 8, kind: 'payment_failed', title: 'Your Pro payment did not go through', body: '', link: 'dashboard.html', created_at: iso(-2), read_at: null }],
    comp: [{ id: '00000000-0000-4000-8000-000000000001', kind: 'tax', label: 'Tax compliance', expires_on: '2099-01-01', status: 'valid', days_left: 9999 }, { id: '00000000-0000-4000-8000-000000000002', kind: 'bbbee', label: 'B-BBEE certificate', expires_on: iso(10).slice(0, 10), status: 'expiring', days_left: 10 }],
    billing: { ok: true, price: 199, pro: true, subscription: { source: 'payfast', status: 'past_due', current_period_end: iso(-1) }, state: 'past_due', grace_ends_at: iso(2), last_payment: { at: iso(-30), status: 'FAILED' }, recovery: { title: 'Your last payment did not go through', steps: ['Update your card on PayFast.'] }, trial: { used: true, doc: null }, download: { used: true }, export: { used: true } } });
  const { page, errors } = await open(undefined, "localStorage.setItem('mw:recent', JSON.stringify([{ocid:'ocds-9t57fa-1010',title:'Viewed tender ten',buyer:'SANRAL',closingDate:null,at:Date.now()}]))");
  await page.goto(base + '/dashboard.html'); await page.waitForSelector('#saved-list .tcard', { timeout: 10000 }); await page.waitForTimeout(800);

  check('saved: 3 cards, soonest-closing first', (await page.locator('#saved-list .tcard').count()) === 3 && /Zebra/.test(await page.locator('#saved-list .tcard').first().textContent()));
  await page.fill('#saved-q', 'alpha');
  check('saved: search narrows the list', (await page.locator('#saved-list .tcard:not([hidden])').count()) === 1);
  await page.fill('#saved-q', 'nothing like this');
  check('saved: empty search says so', /No saved tender matches/.test(await page.textContent('#saved-list')));
  await page.fill('#saved-q', '');
  await page.selectOption('#saved-sort', 'title');
  check('saved: sort by title', /Alpha/.test(await page.locator('#saved-list .tcard').first().textContent()));

  // notes
  await page.locator('#saved-list .tcard').first().locator('summary').click();
  await page.locator('textarea[data-notes]').first().fill('Call Thabo on Monday'); await page.locator('textarea[data-notes]').first().blur();
  await page.waitForTimeout(400);
  check('notes: saved with PATCH', ctl.patches.some((b) => b.notes === 'Call Thabo on Monday'), JSON.stringify(ctl.patches));

  // undo removal
  const first = page.locator('#saved-list .tcard').first();
  await first.locator('[data-remove]').click();
  check('remove: card hides at once and Undo is offered', (await page.locator('.toast:has-text("Undo")').count()) === 1 && (await page.locator('#saved-list .tcard:not([hidden])').count()) === 2);
  check('remove: nothing deleted yet', ctl.deleted.length === 0);
  await page.click('.toast button:has-text("Undo")');
  check('undo: card is back and never deleted', (await page.locator('#saved-list .tcard:not([hidden])').count()) === 3);
  await page.waitForTimeout(8600); check('undo: still not deleted after the timer', ctl.deleted.length === 0);
  await page.locator('#saved-list .tcard').first().locator('[data-remove]').click(); await page.waitForTimeout(8800);
  check('remove: really deleted after 8 s without undo', ctl.deleted.length === 1, JSON.stringify(ctl.deleted));

  // workspace
  const ws = await page.textContent('#workspace');
  check('workspace: continue filling in the edited PDF', /SBD 4 declaration/.test(ws));
  check('workspace: recently viewed from this device', /Viewed tender ten/.test(ws));
  check('workspace: attention shows Past Due payment', /payment did not go through/i.test(await page.textContent('#ws-actions')));
  check('workspace: attention shows expiring certificate', /B-BBEE certificate expires in 10 days/.test(await page.textContent('#ws-actions')));
  check('workspace: attention shows new matches (not previously emailed)', /5 new tenders match/.test(await page.textContent('#ws-actions')));
  check('plan card: Past Due is stated with a Manage button', /Past Due/.test(await page.textContent('#plan-card')) && (await page.locator('#plan-card [data-a=manage]').count()) === 1);

  // notifications
  check('notifications: unread count on the bell', (await page.textContent('#notif-n')).trim() === '2');
  await page.click('#notif-btn');
  check('notifications: panel lists items and has focus inside', (await page.locator('#np-list li').count()) === 2 && (await page.evaluate(() => document.getElementById('notif-panel').contains(document.activeElement))));
  await page.click('#np-readall'); await page.waitForTimeout(400);
  check('notifications: mark all read clears the badge', await page.locator('#notif-n').isHidden());
  await page.click('#np-prefs-toggle'); await page.waitForSelector('[data-pref]');
  await page.uncheck('[data-pref=documents]'); await page.waitForTimeout(300);
  check('notifications: preference saved', ctl.nprefs.documents === false, JSON.stringify(ctl.nprefs));
  await page.keyboard.press('Escape');
  check('notifications: Escape closes and returns focus to the bell', (await page.locator('#notif-panel').isHidden()) && (await page.evaluate(() => document.activeElement.id)) === 'notif-btn');

  // compliance
  await page.click('#tabbtn-compliance'); await page.waitForSelector('#cp-list li');
  check('compliance: items with status labels', /Expiring soon/.test(await page.textContent('#cp-list')) && /Valid/.test(await page.textContent('#cp-list')));
  check('compliance: says the dates are not verified', /does not check them/.test(await page.textContent('#cp-disclaimer')));
  await page.selectOption('#cp-form [name=kind]', 'csd'); await page.fill('#cp-form [name=expires_on]', iso(-3).slice(0, 10)); await page.click('#cp-form button[type=submit]'); await page.waitForTimeout(500);
  check('compliance: adding an out-of-date one shows "Past its date"', /Past its date/.test(await page.textContent('#cp-list')));
  check('dashboard: no console errors', errors.length === 0, errors.join(' | '));
  await page.close();

  // phone width: nothing spills sideways
  const m = await open({ width: 360, height: 740 }); await m.page.goto(base + '/dashboard.html'); await m.page.waitForSelector('#saved-list .tcard, #saved-list .empty'); await m.page.waitForTimeout(600);
  check('phone 360px: no sideways scrolling', await m.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), await m.page.evaluate(() => document.documentElement.scrollWidth));
  await m.page.screenshot({ path: '/tmp/claude-0/-home-claude/f5284bed-6bbf-5fa1-bb84-3c29abb0bdb7/scratchpad/dash-phone.png' });
} catch (e) { console.log('TEST CRASH', e.message.split('\n')[0]); results.push(false); }
await browser.close(); server.close();
console.log('\n' + results.filter(Boolean).length + '/' + results.length + ' checks passed'); process.exit(results.every(Boolean) ? 0 : 1);
