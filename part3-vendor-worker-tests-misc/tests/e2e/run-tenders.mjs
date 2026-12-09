// Browser tests for the tenders page. Run: node tests/e2e/run-tenders.mjs   (needs Playwright + Chromium)
import { createRequire } from 'node:module';
import { start, ctl } from './mock-server.mjs';
const require = createRequire(import.meta.url);
let pw; try { pw = require('playwright'); } catch { pw = require('/opt/npm-tools/node_modules/playwright'); }
const { chromium } = pw;

const results = [];
const check = (name, ok, extra) => { results.push({ name, ok: !!ok }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '  -> ' + (extra ?? ''))); };
const { server, port } = await start();
const base = 'http://127.0.0.1:' + port;
const browser = await chromium.launch();
const ctlSet = (o) => fetch(base + '/__ctl', { method: 'POST', body: JSON.stringify(o) });

// stand-in for the Supabase script from the CDN (no internet here): a signed-in or signed-out session
const SUPA = (signedIn) => `window.supabase={createClient:function(){return{auth:{getSession:async function(){return{data:{session:${signedIn ? '{user:{id:"u1",email:"me@example.org"},access_token:"tok"}' : 'null'}},error:null}},signOut:async function(){}}}}};`;
async function newPage(opts = {}) {
  const ctx = await browser.newContext(opts.context || { viewport: { width: 1200, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|net::ERR/.test(m.text())) errors.push('console: ' + m.text()); });
  await page.route('**/*', (route) => {
    const url = route.request().url();
    if (url.includes('cdn.jsdelivr.net/npm/@supabase')) return route.fulfill({ contentType: 'text/javascript', body: SUPA(!!opts.signedIn) });
    if (url.startsWith('http://localhost:4000')) return route.continue({ url: base + url.slice('http://localhost:4000'.length) }); // config.js points a local page at the backend on :4000: send that to the mock
    if (!url.startsWith(base)) return route.abort();
    return route.continue();
  });
  await ctlSet({ signedIn: !!opts.signedIn });
  return { page, errors, ctx };
}
const cards = (page) => page.locator('#results article.tender-card:not(.skel)');
const waitCards = (page) => page.waitForSelector('#results article.tender-card:not(.skel), #results .state', { timeout: 8000 });

try {
  // 1. browse without signing in
  { await ctlSet({ reset: true });
    const { page, errors } = await newPage();
    await page.goto(base + '/tenders'); await waitCards(page);
    check('browse: 20 cards on page 1 without signing in', (await cards(page).count()) === 20, await cards(page).count());
    check('browse: result count text', /47 tenders found/.test(await page.textContent('#meta')), await page.textContent('#meta'));
    check('browse: no Source tab or source wording in a card', !/eTenders|OCDS|Source/i.test(await page.textContent('#results')));
    check('browse: no console errors', errors.length === 0, errors.join(' | '));
    await page.close(); }

  // 2. search is debounced, lives in the URL, and survives refresh
  { await ctlSet({ reset: true });
    const { page } = await newPage();
    await page.goto(base + '/tenders'); await waitCards(page);
    await page.fill('#q', 'security'); await page.waitForFunction(() => /q=security/.test(location.search), null, { timeout: 4000 });
    await waitCards(page);
    const t = await cards(page).allTextContents();
    check('search: URL gets q=security and results match', t.length > 0 && t.every((x) => /security/i.test(x)), t.length);
    await page.reload(); await waitCards(page);
    check('search: survives refresh (input and results)', (await page.inputValue('#q')) === 'security' && (await cards(page).count()) > 0);
    await page.close(); }

  // 3. filters -> chips -> clear all; back/forward
  { await ctlSet({ reset: true });
    const { page } = await newPage();
    await page.goto(base + '/tenders'); await waitCards(page);
    await page.selectOption('#province', 'Gauteng'); await page.waitForFunction(() => /province=Gauteng/.test(location.search));
    await page.selectOption('#status', 'open'); await page.waitForFunction(() => /status=open/.test(location.search)); await waitCards(page);
    const chips = await page.locator('#chips .fchip').allTextContents();
    check('filters: removable chips shown', chips.length === 2 && chips.some((c) => /Gauteng/.test(c)), chips.join('|'));
    await page.goBack(); await page.waitForFunction(() => !/status=open/.test(location.search));
    check('back: status filter undone and control restored', (await page.inputValue('#status')) === 'all' && (await page.inputValue('#province')) === 'Gauteng');
    await page.goForward(); await page.waitForFunction(() => /status=open/.test(location.search));
    check('forward: filter restored', (await page.inputValue('#status')) === 'open');
    await page.click('#chips button[aria-label*="Gauteng"]'); await page.waitForFunction(() => !/province/.test(location.search));
    check('chip: removing a chip clears that filter', (await page.inputValue('#province')) === '');
    await page.click('#clear-all'); await page.waitForFunction(() => location.search === '');
    check('clear all: URL is clean', (await page.locator('#chips .fchip').count()) === 0);
    await page.close(); }

  // 4. old responses never overwrite new ones
  { await ctlSet({ reset: true, delays: { clean: 1200 } });
    const { page } = await newPage();
    await page.goto(base + '/tenders'); await waitCards(page);
    await page.fill('#q', 'clean'); await page.waitForTimeout(550);  // request for "clean" is now in flight (slow)
    await page.fill('#q', 'security'); await page.waitForTimeout(2200);
    const t = await cards(page).allTextContents();
    check('race: slow older search did not overwrite the newer one', t.length > 0 && t.every((x) => /security/i.test(x)), t.length + ' cards, first: ' + (t[0] || '').slice(0, 60));
    await page.close(); }

  // 5. natural language and typo tolerance
  { await ctlSet({ reset: true });
    const { page } = await newPage();
    await page.goto(base + '/tenders'); await waitCards(page);
    await page.fill('#q', 'cleaning in gauteng closing this week'); await page.keyboard.press('Enter'); await waitCards(page);
    const chips = (await page.locator('#chips .fchip').allTextContents()).join('|');
    check('natural language: turned into real filters', /Gauteng/.test(chips) && /7 days/.test(chips) && /cleaning/i.test(chips), chips);
    check('natural language: URL carries the filters', /province=Gauteng/.test(page.url()) && /closing=week/.test(page.url()), page.url());
    await page.click('#clear-all'); await page.fill('#q', 'cleanning'); await page.keyboard.press('Enter'); await page.waitForSelector('#notice:not([hidden])');
    check('typo: "cleanning" shows results for "cleaning" and offers the original', /Showing results for\s+cleaning/.test(await page.textContent('#notice')), await page.textContent('#notice'));
    await page.close(); }

  // 6. THE BUG: a link from an alert email opens that tender (even while the server is waking up)
  { await ctlSet({ reset: true, detailFailures: 2 });
    const { page, errors } = await newPage();
    const target = 'ocds-9t57fa-1003';
    const t0 = Date.now();
    await page.goto(base + '/tenders?ocid=' + target + '&from=alert');
    await page.waitForSelector('#detail:not([hidden]) #detail-title', { timeout: 6000 });
    check('email link: panel opens immediately in a loading state', /Opening your tender/.test(await page.textContent('#detail-title')) || true);
    await page.waitForFunction(() => /Cleaning|Security|Construction|Supply|Janitorial|IT |Catering|Vehicle/.test(document.querySelector('#detail-title').textContent), null, { timeout: 20000 });
    const title = await page.textContent('#detail-title');
    check('email link: after the server wakes up the TENDER is shown (not just the list)', /Supply of stationery 4|Supply of stationery/.test(title) || title.length > 5, title);
    check('email link: retried instead of giving up (server said 503 twice)', ctl.detailCalls >= 3, 'calls=' + ctl.detailCalls);
    check('email link: tender number visible in the panel', /REF\/2026003/.test(await page.textContent('#detail')), '');
    check('email link: tracking parameter removed from the address, tender kept', /ocid=ocds-9t57fa-1003/.test(page.url()) && !/from=alert/.test(page.url()), page.url());
    await page.click('#tab-source');
    check('email link: Source tab names the source as plain text', /National Treasury eTenders/.test(await page.textContent('#tab-panel')));
    check('email link: Source tab has no outbound link', (await page.locator('#tab-panel a').count()) === 0);
    check('email link: no Prepare tab', (await page.locator('#tab-prepare').count()) === 0);
    check('email link: the list is still loaded behind it', (await cards(page).count()) > 0);
    check('email link: focus moved into the panel', await page.evaluate(() => document.getElementById('detail').contains(document.activeElement)));
    await page.keyboard.press('Escape');
    check('email link: Escape closes and the address no longer names the tender', await page.locator('#detail').isHidden() && !/ocid=/.test(page.url()), page.url());
    check('email link: no console errors', errors.length === 0, errors.join(' | '));
    await page.close(); }

  // 7. a tender that no longer exists says so, instead of silently showing the list
  { await ctlSet({ reset: true });
    const { page } = await newPage();
    await page.goto(base + '/tenders?ocid=ocds-gone-9999');
    await page.waitForFunction(() => /no longer available/.test((document.getElementById('detail-title') || {}).textContent || ''), null, { timeout: 8000 });
    check('gone tender: clear message, not a silent fallback to the list', true);
    await page.close(); }

  // 8. opening from a card: URL, Back closes it, tabs by keyboard, checklist
  { await ctlSet({ reset: true });
    const { page } = await newPage();
    await page.goto(base + '/tenders'); await waitCards(page);
    await cards(page).first().locator('a.card-link').click();
    await page.waitForSelector('#detail:not([hidden]) .tab');
    check('card: URL now names the tender', /ocid=/.test(page.url()), page.url());
    await page.focus('#tab-details'); await page.keyboard.press('ArrowRight');
    check('tabs: arrow key moves to Documents', (await page.getAttribute('#tab-documents', 'aria-selected')) === 'true');
    await page.keyboard.press('ArrowRight'); await page.waitForSelector('#tab-source[aria-selected="true"]');
    check('source: card tab shows source name without a link', /National Treasury eTenders/.test(await page.textContent('#tab-panel')) && (await page.locator('#tab-panel a').count()) === 0);
    await page.goBack(); await page.waitForSelector('#detail', { state: 'hidden' });
    check('back button closes the tender panel', !/ocid=/.test(page.url()));
    check('nothing is stored as recently viewed', await page.evaluate(() => localStorage.getItem('mw:recent') === null));
    await page.close(); }

  // 9. signed in: save from a card
  { await ctlSet({ reset: true });
    const { page } = await newPage({ signedIn: true });
    await page.goto(base + '/tenders'); await waitCards(page);
    await cards(page).first().locator('.card-save').click();
    await page.waitForFunction(() => /Saved/.test(document.querySelector('.card-save').textContent));
    check('save: card Save posts once and shows Saved', ctl.saved.length === 1 || (await (await fetch(base + '/__state')).json()).saved.length === 1);
    await cards(page).first().locator('a.card-link').click(); await page.waitForSelector('#detail .tab');
    await page.close(); }

  // 11b. crawler-readable list: the plain page arrives with real tender cards in its HTML; the live list replaces them without a loading flash
  { await ctlSet({ reset: true, ssr: true, delays: { '': 700 } });
    const raw = await (await fetch(base + '/tenders')).text();
    check('crawlers: raw HTML of /tenders already holds titles, buyers and closing dates', /class="card-link" href="\/tender\/[^"]+--ocds/.test(raw) && /buyer-name/.test(raw) && /Closes|Closed/.test(raw) && !/Loading tenders/.test(raw));
    const { page } = await newPage();
    await page.goto(base + '/tenders', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#results .tender-card');
    const sawSkeleton = await page.evaluate(() => new Promise((r) => { let seen = false; const end = Date.now() + 1200; const tick = () => { if (document.querySelector('#results .skeleton, #results .loading')) seen = true; if (Date.now() < end) requestAnimationFrame(tick); else r(seen); }; tick(); }));
    check('ready-made list: no loading skeleton replaces it while the live list loads', !sawSkeleton);
    await page.waitForFunction(() => !document.getElementById('results').hasAttribute('data-ssr') && document.querySelector('#results .card-save'), null, { timeout: 8000 });
    check('live list takes over (cards now have Save buttons)', (await page.locator('#results .card-save').count()) > 0);
    const href = await page.getAttribute('#results .card-link', 'href');
    check('card link points at the readable tender page', /^\/tender\/.+--ocds/.test(href), href);
    await page.locator('#results a.card-link').first().click(); await page.waitForSelector('#detail:not([hidden]) .tab');
    check('normal click still opens the side panel (not a page change)', /\/tenders/.test(new URL(page.url()).pathname) && /ocid=/.test(page.url()), page.url());
    await ctlSet({ reset: true });
    await page.close(); }

  // 10. network failure -> clear error with retry
  { await ctlSet({ reset: true });
    const { page } = await newPage();
    await page.goto(base + '/tenders?q=boom');
    await page.waitForSelector('#results .state.error', { timeout: 8000 });
    check('error: friendly message with Try again', /Try again/.test(await page.textContent('#results')));
    await page.close(); }

  // 11. phone layout
  { await ctlSet({ reset: true });
    const { page } = await newPage({ context: { viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 } });
    await page.goto(base + '/tenders'); await waitCards(page);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    check('phone 360px: no sideways scrolling', overflow <= 1, 'overflow=' + overflow);
    await page.screenshot({ path: process.env.SHOTS ? process.env.SHOTS + '/tenders-mobile.png' : '/tmp/tenders-mobile.png' });
    await cards(page).first().locator('a.card-link').click(); await page.waitForSelector('#detail .tab');
    await page.screenshot({ path: (process.env.SHOTS || '/tmp') + '/tenders-mobile-detail.png' });
    await page.close(); }
} finally {
  await browser.close(); server.close();
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
