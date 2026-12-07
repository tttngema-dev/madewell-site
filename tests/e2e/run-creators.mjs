// Browser tests for the Creator Partner Programme. Run: node tests/e2e/run-creators.mjs  (needs Playwright + Chromium)
import { createRequire } from 'node:module';
import { start, ctl } from './mock-server.mjs';
const require = createRequire(import.meta.url);
let pw; try { pw = require('playwright'); } catch { pw = require('/opt/npm-tools/node_modules/playwright'); }
const results = [];
const check = (name, ok, extra) => { results.push(ok); console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '  -> ' + (extra ?? ''))); };
const { server, port } = await start(); const base = 'http://127.0.0.1:' + port;
const browser = await pw.chromium.launch();
const supa = (signedIn) => `window.supabase={createClient:function(){return{auth:{getSession:async function(){return{data:{session:${signedIn ? '{user:{id:"u1",email:"me@example.org"},access_token:"tok"}' : 'null'}},error:null}},signOut:async function(){}}}}}`;
const set = (o) => fetch(base + '/__ctl', { method: 'POST', body: JSON.stringify(o) });
async function open(signedIn) {
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 900 } }); const page = await ctx.newPage(); const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|net::ERR/.test(m.text())) errors.push('console: ' + m.text()); });
  await page.route('**/*', (r) => { const u = r.request().url(); if (u.includes('cdn.jsdelivr.net/npm/@supabase')) return r.fulfill({ contentType: 'text/javascript', body: supa(signedIn) }); if (u.startsWith('http://localhost:4000')) return r.continue({ url: u.replace('http://localhost:4000', base) }); if (!u.startsWith(base)) return r.abort(); return r.continue(); });
  return { page, errors };
}
const refOf = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('mw:ref') || 'null'));
try {
  await set({ reset: true, signedIn: true });
  ctl.aff.creators.push({ code: 'TENDERWITHSAM', status: 'approved', user_id: 'c1', email: 'sam@example.org' }, { code: 'MYOWNCODE1', status: 'approved', user_id: 'u1', email: 'me@example.org' });

  // 1. a visitor arrives from a creator's link (signed out)
  const a = await open(false);
  await a.page.goto(base + '/?ref=tenderwithsam'); await a.page.waitForTimeout(500);
  let ref = await refOf(a.page);
  check('link: code is remembered (upper-cased)', ref && ref.code === 'TENDERWITHSAM' && ref.source === 'link', JSON.stringify(ref));
  check('link: the click is counted once', ctl.aff.clicks.length === 1, JSON.stringify(ctl.aff.clicks));
  await a.page.goto(base + '/pricing.html'); await a.page.reload(); await a.page.goto(base + '/?ref=TENDERWITHSAM'); await a.page.waitForTimeout(400);
  check('link: visiting again does not count another click', ctl.aff.clicks.length === 1, String(ctl.aff.clicks.length));
  await a.page.goto(base + '/?ref=not%20a%20code!'); await a.page.waitForTimeout(300);
  ref = await refOf(a.page); check('link: junk codes are ignored and never replace a good one', ref && ref.code === 'TENDERWITHSAM');

  // 2. the sign-up page
  await a.page.goto(base + '/signup.html'); await a.page.waitForSelector('#refcode');
  check('signup: creator code box is pre-filled from the link', (await a.page.inputValue('#refcode')) === 'TENDERWITHSAM');
  await a.page.waitForFunction(() => /accepted/.test(document.getElementById('refcode-msg').textContent), null, { timeout: 4000 }).catch(() => {});
  check('signup: a real code says accepted', /accepted/.test(await a.page.textContent('#refcode-msg')), await a.page.textContent('#refcode-msg'));
  await a.page.fill('#refcode', 'NOSUCHCODE'); await a.page.dispatchEvent('#refcode', 'blur'); await a.page.waitForTimeout(500);
  check('signup: an unknown code is flagged but does not block sign-up', /do not recognise/.test(await a.page.textContent('#refcode-msg')) && (await a.page.locator('#form-signup button[type=submit]').isEnabled()));
  check('no console errors (visitor pages)', a.errors.length === 0, a.errors.join(' | '));

  // 3. once signed in, the remembered code is attached to the account, once
  ctl.aff.attributions.length = 0; ctl.aff.referred.length = 0;
  const b = await open(true);
  await b.page.goto(base + '/?ref=TENDERWITHSAM'); await b.page.goto(base + '/dashboard.html'); await b.page.waitForTimeout(1500);
  check('signed in: customer is attached to the creator', ctl.aff.attributions.length === 1 && ctl.aff.attributions[0].ok === true && ctl.aff.attributions[0].code === 'TENDERWITHSAM', JSON.stringify(ctl.aff.attributions));
  check('signed in: remembered code is cleared after it is attached', (await refOf(b.page)) === null);
  await b.page.reload(); await b.page.waitForTimeout(1000);
  check('signed in: it is not sent again on the next page', ctl.aff.attributions.length === 1);
  // a second creator cannot take the customer
  await b.page.goto(base + '/?ref=MYOWNCODE1'); await b.page.goto(base + '/dashboard.html'); await b.page.waitForTimeout(1200);
  check('one customer, one creator (a second code is refused)', ctl.aff.attributions.length === 2 && ctl.aff.attributions[1].ok === false);

  // 4. your own code does nothing
  ctl.aff.attributions.length = 0; ctl.aff.referred.length = 0;
  const c = await open(true);
  await c.page.goto(base + '/?ref=MYOWNCODE1'); await c.page.goto(base + '/dashboard.html'); await c.page.waitForTimeout(1200);
  check('own code: no referral is created', ctl.aff.attributions.length === 1 && ctl.aff.attributions[0].ok === false && ctl.aff.referred.length === 0);

  // 5. creators page, signed out
  const d = await open(false); await d.page.goto(base + '/creators.html'); await d.page.waitForSelector('#state .btn');
  check('creators page: signed-out visitors are asked to create an account', /Create account/.test(await d.page.textContent('#state')) && /R150/.test(await d.page.textContent('main')));

  // 6. apply
  ctl.aff.me = null;
  const e = await open(true); await e.page.goto(base + '/creators.html'); await e.page.waitForSelector('#apply');
  await e.page.fill('[name=display_name]', 'Sam'); await e.page.fill('[name=code]', 'bad code'); await e.page.click('#apply button[type=submit]');
  check('apply: a code with spaces is refused', /4 to 20 letters or numbers/.test(await e.page.textContent('#apply-msg')));
  await e.page.fill('[name=code]', 'tenderwithsam'); await e.page.click('#apply button[type=submit]');
  check('apply: terms must be accepted', /accept the creator terms/.test(await e.page.textContent('#apply-msg')));
  await e.page.check('[name=agree]'); await e.page.click('#apply button[type=submit]'); await e.page.waitForFunction(() => /taken/.test(document.getElementById('apply-msg').textContent), null, { timeout: 4000 }).catch(() => {});
  check('apply: a taken code is refused', /taken/.test(await e.page.textContent('#apply-msg')));
  await e.page.fill('[name=code]', 'Sam Tenders'.replace(' ', ''));
  const banks = await e.page.locator('#apply [name=bank] option').allTextContents();
  check('bank list: most used banks first, "Other bank" last', banks[1] === 'FNB' && banks[2] === 'Capitec' && banks[3] === 'Standard Bank' && banks[4] === 'Absa' && banks[5] === 'Nedbank' && /^Other bank/.test(banks[banks.length - 1]), banks.join(' | '));
  await e.page.fill('[name=holder]', 'S Smith'); await e.page.click('#apply button[type=submit]');
  check('bank details: a half-filled form says what is missing', /choose or type your bank/.test(await e.page.textContent('#apply-msg')));
  await e.page.selectOption('#apply [name=bank]', 'Capitec');
  check('bank details: branch code fills in for the chosen bank', (await e.page.inputValue('#apply [name=branch]')) === '470010');
  check('bank details: the extra bank-name box stays hidden for listed banks', !(await e.page.locator('#apply .cr-other').isVisible()));
  await e.page.fill('[name=account]', 'abc'); await e.page.click('#apply button[type=submit]');
  check('bank details: account number must be digits', /digits only/.test(await e.page.textContent('#apply-msg')));
  await e.page.selectOption('#apply [name=bank]', '__other');
  check('bank details: "Other bank" reveals a box to type the bank name', await e.page.locator('#apply .cr-other').isVisible());
  await e.page.fill('#apply [name=bank_other]', 'Sasfin'); await e.page.fill('[name=account]', '1234 5678 90'); await e.page.selectOption('#apply [name=type]', 'Savings'); await e.page.click('#apply button[type=submit]');
  await e.page.waitForSelector('text=Application received');
  check('apply: a good application is sent and shows as waiting', ctl.aff.applied.length === 1 && ctl.aff.applied[0].code === 'SAMTENDERS' && ctl.aff.applied[0].agree === true && ctl.aff.applied[0].payout.bank === 'Sasfin' && ctl.aff.applied[0].payout.holder === 'S Smith' && ctl.aff.applied[0].payout.type === 'Savings');

  // 7. approved creator dashboard
  ctl.aff.me = { code: 'SAMTENDERS', display_name: 'Sam', status: 'approved', payout: { holder: 'S Smith', bank: 'Capitec', account: '1234567890', type: 'Savings', branch: '470010' } };
  ctl.aff.stats = { clicks: 1250, registrations: 85, paid_subscribers: 3, totals: { pending: 15000, approved: 30000, paid: 45000, reversed: 15000, earned: 90000 }, payout: { min_cents: 20000, due_cents: 30000 },
    commissions: [{ id: 1, date: '2026-12-01T10:00:00Z', gross_cents: 19900, commission_cents: 15000, status: 'pending', payable_from: '2026-12-15T10:00:00Z' }, { id: 2, date: '2026-11-01T10:00:00Z', gross_cents: 19900, commission_cents: 15000, status: 'approved', payable_from: '2026-11-15T10:00:00Z' }, { id: 3, date: '2026-10-01T10:00:00Z', gross_cents: 19900, commission_cents: 15000, status: 'reversed', note: 'Refunded', payable_from: '2026-10-15T10:00:00Z' }], payouts: [{ id: 1, amount_cents: 30000, reference: 'EFT-77', created_at: '2026-11-30T10:00:00Z' }] };
  const f = await open(true); await f.page.goto(base + '/creators.html'); await f.page.waitForSelector('#cr-link');
  const txt = await f.page.textContent('#state');
  check('dashboard: link, code and stats are shown', (await f.page.inputValue('#cr-link')) === base + '/?ref=SAMTENDERS' && /SAMTENDERS/.test(txt) && /1250/.test(txt) && /85/.test(txt));
  check('dashboard: pending, ready, paid and total are in rand', /R150[.,]00/.test(txt) && /R300[.,]00/.test(txt) && /R450[.,]00/.test(txt) && /R900[.,]00/.test(txt), txt.slice(0, 400));
  check('dashboard: each commission shows its status, payouts show their reference', /Holding/.test(txt) && /Ready to pay/.test(txt) && /Reversed/.test(txt) && /Refunded/.test(txt) && /EFT-77/.test(txt));
  check('dashboard: no minimum-payout warning once R200 or more is ready', !/Payouts start once/.test(txt));
  check('dashboard: saved bank details are filled in the boxes', (await f.page.inputValue('#pd [name=bank]')) === 'Capitec' && (await f.page.inputValue('#pd [name=account]')) === '1234567890');
  await f.page.selectOption('#pd [name=bank]', 'FNB'); await f.page.fill('#pd [name=account]', '62001234567'); await f.page.click('#pd button'); await f.page.waitForSelector('text=Saved');
  check('dashboard: payout details can be changed and saved (branch follows the bank)', ctl.aff.me.payout.bank === 'FNB' && ctl.aff.me.payout.account === '62001234567' && ctl.aff.me.payout.branch === '250655', JSON.stringify(ctl.aff.me.payout));
  check('phone-safe: no sideways scrolling', await f.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  check('no console errors (creators page)', f.errors.length === 0 && e.errors.length === 0, f.errors.concat(e.errors).join(' | '));
} catch (err) { console.log('TEST CRASH', err.message.split('\n')[0]); results.push(false); }
await browser.close(); server.close();
console.log('\n' + results.filter(Boolean).length + '/' + results.length + ' checks passed'); process.exit(results.every(Boolean) ? 0 : 1);
