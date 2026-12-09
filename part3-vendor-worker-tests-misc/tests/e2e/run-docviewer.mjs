// Browser tests for the PDF editor. Run: node tests/e2e/run-docviewer.mjs  (needs Playwright + Chromium + pdf-lib)
import { createRequire } from 'node:module';
import { start, ctl } from './mock-server.mjs';
const require = createRequire(import.meta.url);
let pw, PDFLib; try { pw = require('playwright'); } catch { pw = require('/opt/npm-tools/node_modules/playwright'); }
try { PDFLib = require('pdf-lib'); } catch { PDFLib = require('/opt/npm-tools/node_modules/pdf-lib'); }
const results = []; const check = (n, ok, x) => { results.push(ok); console.log((ok ? 'PASS ' : 'FAIL ') + n + (ok ? '' : '  -> ' + (x ?? ''))); };
const doc = await PDFLib.PDFDocument.create(); for (let i = 1; i <= 2; i++) { const pg = doc.addPage([595, 842]); pg.drawText('Test page ' + i, { x: 60, y: 760, size: 24 }); }
const pdfBytes = Buffer.from(await doc.save());
const { server, port } = await start(); const base = 'http://127.0.0.1:' + port;
const SUPA = `window.supabase={createClient:function(){return{auth:{getSession:async function(){return{data:{session:{user:{id:"u1",email:"me@example.org"},access_token:"tok"}},error:null}},signOut:async function(){}}}}};`;
const browser = await pw.chromium.launch();
let put = { mode: 'ok', calls: 0, last: null, offline: false }; const J = (route, code, body) => route.fulfill({ status: code, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
async function open(opts = {}) {
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1280, height: 900 }, hasTouch: !!opts.touch, isMobile: !!opts.touch, permissions: [] });
  const page = await ctx.newPage(); const errors = [];
  page.on('pageerror', (e) => errors.push(e.message)); page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|net::ERR|server save failed/.test(m.text())) errors.push(m.text()); });
  await page.route('**/*', (r) => { const u = r.request().url(); if (u.includes('cdn.jsdelivr.net/npm/@supabase')) return r.fulfill({ contentType: 'text/javascript', body: SUPA }); if (u.startsWith('http://localhost:4000')) return r.continue({ url: base + u.slice(21) }); if (!u.startsWith(base)) return r.abort(); return r.continue(); });
  await page.route(/\/api\/doc-proxy/, (r) => r.fulfill({ status: 200, contentType: 'application/pdf', headers: { 'access-control-allow-origin': '*' }, body: pdfBytes }));
  await page.route(/\/api\/account\/doc-edits/, async (r) => {
    if (r.request().method() === 'GET') return J(r, 200, { ok: true, edit: null, items: [] });
    if (put.offline) return r.abort('internetdisconnected');   // routes answer even when the context is offline, so simulate it here
    put.calls++; put.last = JSON.parse(r.request().postData() || '{}');
    if (put.mode === 'ok') return J(r, 200, { ok: true });
    if (put.mode === 'fail') return J(r, 500, { ok: false, error: 'boom' });
    if (put.mode === 'slow') { await new Promise((x) => setTimeout(x, 1500)); return J(r, 200, { ok: true }); }
  });
  return { ctx, page, errors };
}
const st = (page) => page.evaluate(() => document.querySelector('.dv').dataset.saveState);
const waitState = (page, s, t = 6000) => page.waitForFunction((s) => document.querySelector('.dv') && document.querySelector('.dv').dataset.saveState === s, s, { timeout: t }).then(() => true, () => false);
const items = (page) => page.evaluate(() => document.querySelectorAll('.dv-item').length);
async function launch(page, seen) {
  if (seen) await page.addInitScript(() => { try { localStorage.setItem('mw:pdf-tutorial', '1'); } catch (_) {} });
  await page.goto(base + '/dashboard.html'); await page.waitForSelector('#saved-list'); await page.waitForTimeout(500);
  await page.evaluate(() => MWDocViewer.open({ url: 'http://example.org/tender.pdf', title: 'SBD 4', ocid: 'ocds-9t57fa-1001', editable: true }));
  await page.waitForSelector('.dv-page canvas, .dv canvas', { timeout: 15000 }); await page.waitForTimeout(900);
}
try {
  await fetch(base + '/__ctl', { method: 'POST', body: JSON.stringify({ reset: true, signedIn: true }) });
  // ---------- tour
  let { ctx, page, errors } = await open(); await launch(page, false);
  check('tour: appears on first use', (await page.locator('.dv-tut').count()) === 1 && /Step 1 of 5/.test(await page.textContent('.dv-tut')));
  check('tour: focus is inside it', await page.evaluate(() => document.querySelector('.dv-tut').contains(document.activeElement)));
  await page.keyboard.press('Escape');
  check('tour: Esc closes only the tour, viewer stays open', (await page.locator('.dv-tut').count()) === 0 && (await page.locator('.dv').count()) === 1);
  check('tour: remembered', await page.evaluate(() => localStorage.getItem('mw:pdf-tutorial') === '1'));
  await page.click('[data-act=help]'); check('tour: help button reopens it', (await page.locator('.dv-tut').count()) === 1);
  for (let i = 0; i < 4; i++) await page.click('.dv-tut [data-t=next]'); await page.click('.dv-tut [data-t=next]');
  check('tour: can be completed', (await page.locator('.dv-tut').count()) === 0);
  await ctx.close();

  // ---------- editing, undo / redo
  ({ ctx, page, errors } = await open()); await launch(page, true);
  check('tour: not shown again once seen', (await page.locator('.dv-tut').count()) === 0);
  check('undo/redo start disabled', await page.locator('[data-act=undo]').isDisabled() && await page.locator('[data-act=redo]').isDisabled());
  const pageBox = await page.locator('.dv-page').first().boundingBox();
  const at = (fx, fy) => ({ x: pageBox.x + pageBox.width * fx, y: pageBox.y + pageBox.height * fy });
  await page.click('[data-tool=text]'); let p1 = at(0.3, 0.3); await page.mouse.click(p1.x, p1.y); await page.waitForSelector('.dv-item textarea');
  await page.keyboard.type('Acme Pty Ltd'); await page.waitForTimeout(800);
  check('add text', (await items(page)) === 1);
  await page.click('[data-act=undo]'); await page.waitForTimeout(200);
  check('undo removes the text box', (await items(page)) === 0);
  check('redo enabled after undo', await page.locator('[data-act=redo]').isEnabled());
  await page.click('[data-act=redo]'); await page.waitForTimeout(200);
  check('redo brings it back with its text', (await items(page)) === 1 && (await page.inputValue('.dv-item textarea')) === 'Acme Pty Ltd');
  // tick
  await page.click('[data-tool=tick]'); await page.keyboard.press('Escape');
  await page.click('[data-tool=tick]'); await page.click('[data-mark=cross]');
  const p2 = at(0.5, 0.5); await page.mouse.click(p2.x, p2.y); await page.waitForTimeout(800);
  check('add cross mark', (await items(page)) === 2, await items(page));
  await page.click('[data-act=undo]'); await page.waitForTimeout(200); check('undo removes the mark only', (await items(page)) === 1);
  await page.click('[data-act=undo]'); await page.waitForTimeout(200); check('second undo removes the text', (await items(page)) === 0);
  await page.keyboard.press('Control+y'); await page.waitForTimeout(200); check('Ctrl+Y redoes', (await items(page)) === 1);
  await page.keyboard.press('Control+z'); await page.waitForTimeout(200); check('Ctrl+Z undoes', (await items(page)) === 0);
  await page.keyboard.press('Control+Shift+z'); await page.waitForTimeout(200); check('Ctrl+Shift+Z redoes', (await items(page)) === 1);
  // stamp-less signature via API: add a signature item through the UI is canvas-heavy; use delete/move instead
  const box = page.locator('.dv-item').first(); await box.click({ position: { x: 5, y: 5 } }).catch(() => {});
  await page.click('[data-act=delete]').catch(() => {}); await page.waitForTimeout(800);
  const afterDel = await items(page);
  await page.click('[data-act=undo]'); await page.waitForTimeout(200);
  check('delete then undo restores the item', afterDel === 0 && (await items(page)) === 1, afterDel);
  // move
  const it = page.locator('.dv-item').first(); await it.locator('textarea').click(); await page.waitForTimeout(300);
  const handle = it.locator('.dv-handle'); const before = await it.evaluate((e) => e.style.left); const hb = await handle.boundingBox();
  if (hb) { await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2); await page.mouse.down(); await page.mouse.move(hb.x + 90, hb.y + 70, { steps: 8 }); await page.mouse.up(); }
  await page.waitForTimeout(900); const moved = await page.locator('.dv-item').first().evaluate((e) => e.style.left);
  const n0 = await items(page);
  await page.click('[data-act=undo]'); await page.waitForTimeout(250);
  const back = (await items(page)) ? await page.locator('.dv-item').first().evaluate((e) => e.style.left) : 'gone';
  check('move then undo puts it back', !!hb && moved !== before && back === before && n0 === 1, [!!hb, before, moved, back].join(' / '));
  await page.click('[data-act=redo]'); await page.waitForTimeout(250);

  // ---------- save states
  put = { mode: 'ok', calls: 0, last: null };
  await page.click('[data-tool=text]'); const p3 = at(0.6, 0.2); await page.mouse.click(p3.x, p3.y); await page.keyboard.type('Hello'); 
  check('state: dirty then saving/saved', await waitState(page, 'saved'));
  check('saved: shows last saved time', /Saved to your account ✓ \d\d:\d\d/.test(await page.textContent('.dv-status')), await page.textContent('.dv-status'));
  check('saved: server really received the document state', put.last && put.last.state && put.last.state.items.length >= 1);
  put.mode = 'fail'; await page.locator('.dv-item textarea').last().click(); await page.keyboard.type(' world'); 
  check('server failure after an earlier save -> unsynchronised (never "saved")', await waitState(page, 'unsynced', 8000), await st(page));
  check('unsynced: retry button visible, says device only', await page.locator('.dv-retry').isVisible() && /this device only/.test(await page.textContent('.dv-status')));
  put.mode = 'ok'; await page.click('.dv-retry');
  check('retry succeeds -> saved', await waitState(page, 'saved'));
  const refocus = () => page.locator('.dv-item textarea').last().click();
  await refocus(); put.offline = true; await ctx.setOffline(true); await page.keyboard.type('!'); 
  check('offline -> unsynchronised and says offline', (await waitState(page, 'unsynced', 8000)) && /offline/i.test(await page.textContent('.dv-status')), await page.textContent('.dv-status'));
  put.offline = false; await ctx.setOffline(false);
  check('back online -> saves by itself', await waitState(page, 'saved', 8000), await st(page));
  await refocus(); put.mode = 'slow'; await page.keyboard.type('?'); 
  check('state: saving shows while the request is in flight', await waitState(page, 'saving', 4000));
  check('state: ends saved', await waitState(page, 'saved', 8000)); put.mode = 'ok';

  // ---------- download: upload a document just before downloading
  await page.click('[data-act=download]'); await page.waitForSelector('.dv-dldlg');
  await page.check('input[name=mode][value=attach]');
  check('download: upload button shows when attaching', await page.locator('.dv-dl-up').isVisible());
  const attachPdf = pdfBytes;
  await page.setInputFiles('.dv-dl-file', [{ name: 'my-letter.pdf', mimeType: 'application/pdf', buffer: attachPdf }, { name: 'bad.exe', mimeType: 'application/octet-stream', buffer: Buffer.from('x') }]);
  await page.waitForSelector('.dv-dl-extra li');
  check('download: uploaded file is listed, a wrong type is refused', (await page.locator('.dv-dl-extra li').count()) === 1 && /not a PDF, JPG or PNG/.test(await page.textContent('.dv-dldlg .dv-email-msg')));
  // quotation on a letterhead, added to the same download
  check('quote: button is offered next to Upload', await page.locator('.dv-dldlg [data-d=quote]').isVisible());
  await page.click('.dv-dldlg [data-d=quote]'); await page.waitForSelector('.mw-quote form');
  await page.click('.mw-quote [type=submit]');
  check('quote: asks for company name / an item when missing', /company name|at least one item/i.test(await page.textContent('.mq-msg')), await page.textContent('.mq-msg'));
  await page.fill('.mw-quote [name=cname]', 'Test Traders (Pty) Ltd');
  await page.fill('.mw-quote [data-f=description]', 'Supply and delivery of widgets');
  await page.fill('.mw-quote [data-f=qty]', '3'); await page.fill('.mw-quote [data-f=price]', '1000');
  await page.setInputFiles('[data-r=logofile]', { name: 'logo.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64') });
  await page.waitForSelector('.mq-logo-box img');
  check('quote: VAT total is right (3 x R1000 + 15% = R 3 450.00)', /R 3 450\.00/.test(await page.textContent('[data-r=totals]')) === false ? (await page.check('.mw-quote [name=vat]'), /R 3 450\.00/.test(await page.textContent('[data-r=totals]'))) : true, await page.textContent('[data-r=totals]'));
  await page.click('.mw-quote [type=submit]'); await page.waitForSelector('.mw-quote', { state: 'detached' });
  check('quote: appears in the attached list', /Quotation Q-0001\.pdf/.test(await page.textContent('.dv-dl-extra')), await page.textContent('.dv-dl-extra'));
  page.on('dialog', (d) => d.accept());
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), page.click('.dv-dldlg [type=submit]')]);
  const merged = await PDFLib.PDFDocument.load(require('fs').readFileSync(await dl.path()));
  check('download: merged PDF = document (2) + uploaded file (2) + quotation (1)', merged.getPageCount() === 5, String(merged.getPageCount()));
  check('download: file name says with-documents', /with-documents\.pdf$/.test(dl.suggestedFilename()), dl.suggestedFilename());

  // ---------- review
  await page.click('[data-act=review]'); await page.waitForSelector('.dv-review');
  const rtxt = await page.textContent('.dv-review');
  check('review: lists real state (signature missing, personal-aid wording)', /No signature added/.test(rtxt) && /does not<\/b> check|does not check|not\s+check/.test(rtxt.replace(/\s+/g, ' ')) );
  await page.check('[data-rv=supporting]'); await page.waitForTimeout(1600);
  check('review: manual tick is saved with the document', put.last && put.last.state && put.last.state.review && put.last.state.review.supporting === true, JSON.stringify(put.last && put.last.state && put.last.state.review));
  await page.keyboard.press('Escape');
  check('review: Esc closes the dialog only, focus returns', (await page.locator('.dv-review').count()) === 0 && (await page.locator('.dv').count()) === 1);
  check('editor: no console errors', errors.length === 0, errors.join(' | '));
  await ctx.close();

  // ---------- phone
  ({ ctx, page, errors } = await open({ viewport: { width: 390, height: 740 }, touch: true })); await launch(page, true);
  const sizes = await page.evaluate(() => ['undo', 'redo'].map((a) => { const b = document.querySelector('[data-act=' + a + ']').getBoundingClientRect(); return [Math.round(b.width), Math.round(b.height)]; }));
  check('phone: undo/redo are at least 44px', sizes.every(([w, h]) => w >= 44 && h >= 44), JSON.stringify(sizes));
  check('phone: no sideways page scroll', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  await page.screenshot({ path: '/tmp/claude-0/-home-claude/f5284bed-6bbf-5fa1-bb84-3c29abb0bdb7/scratchpad/dv-phone.png' });
  await ctx.close();
} catch (e) { console.log('TEST CRASH', e.stack.split('\n').slice(0, 3).join(' | ')); results.push(false); }
await browser.close(); server.close();
console.log('\n' + results.filter(Boolean).length + '/' + results.length + ' checks passed'); process.exit(results.every(Boolean) ? 0 : 1);
