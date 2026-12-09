import test from 'node:test'; import assert from 'node:assert/strict';
import { siteFor, iconCandidates } from '../src/lib/buyerLogos.js';
test('buyers map to their own website', () => {
  assert.equal(siteFor('Department of Health'), 'health.gov.za');
  assert.equal(siteFor('SANRAL'), 'sanral.co.za');
  assert.equal(siteFor('City of Tshwane Metropolitan Municipality'), 'tshwane.gov.za');
  assert.equal(siteFor('Gauteng Department of Health'), 'gauteng.gov.za'); // provincial buyers get their province's site
  assert.equal(siteFor('Some Random Trading Co'), '');
  assert.equal(siteFor(''), '');
});
test('icon candidates: touch icon first, bigger first, SVG skipped, favicon last', () => {
  const html = '<link rel="icon" href="/a.ico"><link rel="apple-touch-icon" sizes="180x180" href="/t.png"><link rel="icon" href="/x.svg"><link rel="mask-icon" href="/m.svg">';
  const c = iconCandidates(html, 'https://x.gov.za/');
  assert.equal(c[0], 'https://x.gov.za/t.png'); assert.ok(!c.some((u) => u.endsWith('.svg'))); assert.equal(c[c.length - 1], 'https://x.gov.za/favicon.ico');
});
import { wikiUrl, wikiThumb, BUYER_SITES, WIKI_NAMES } from '../src/lib/buyerLogos.js';
test('every known site has a Wikipedia search, and the thumbnail is read from the reply', () => {
  for (const [, host] of BUYER_SITES) assert.ok(WIKI_NAMES[host], 'no wiki name for ' + host);
  assert.match(wikiUrl('eskom.co.za'), /gsrsearch=Eskom/);
  assert.equal(wikiThumb({ query: { pages: { 1: { thumbnail: { source: 'https://upload.wikimedia.org/x/256px-Eskom.png' } } } } }), 'https://upload.wikimedia.org/x/256px-Eskom.png');
  assert.equal(wikiThumb({ query: { pages: { 1: { thumbnail: { source: 'https://evil.example/x.png' } } } } }), '');
});
import { distinctive, nameKey } from '../src/lib/buyerLogos.js';
test('by-name lookup only accepts a page about the same body', () => {
  assert.deepEqual(distinctive('Msukaligwa Local Municipality'), ['msukaligwa']);
  const j = { query: { pages: { 1: { index: 1, title: 'Johannesburg', thumbnail: { source: 'https://upload.wikimedia.org/a.png' } }, 2: { index: 2, title: 'Msukaligwa Local Municipality', thumbnail: { source: 'https://upload.wikimedia.org/b.png' } } } } };
  assert.equal(wikiThumb(j, 'Msukaligwa Local Municipality'), 'https://upload.wikimedia.org/b.png');
  assert.equal(wikiThumb(j, 'Unrelated Thing'), '');
  assert.equal(nameKey('City of  Tshwane!'), 'name:city of tshwane');
});
import { guessHosts } from '../src/lib/buyerLogos.js';
test('guesses municipal website addresses from the name', () => {
  assert.deepEqual(guessHosts('Msunduzi Local Municipality').slice(0, 3), ['msunduzi.gov.za', 'msunduzi.org.za', 'msunduzi.co.za']);
  assert.ok(guessHosts('Mogale City Local Municipality').includes('mogalecity.gov.za'));
  assert.deepEqual(guessHosts('The Presidency'), ['presidency.gov.za', 'presidency.co.za', 'presidency.org.za']);
});

import { looksLikeMailLogin, isMailIconUrl } from '../src/lib/buyerLogos.js';
test('webmail sign-in pages and Microsoft icons are not used as a buyer logo', () => {
  assert.equal(looksLikeMailLogin('<html><head><title>Outlook</title></head>'), true);
  assert.equal(looksLikeMailLogin('<html><head><title>Department of Health</title></head><body>Welcome</body>'), false);
  assert.equal(isMailIconUrl('https://mail.example.gov.za/owa/auth/favicon.ico'), true);
  assert.equal(isMailIconUrl('https://www.dcs.gov.za/favicon.ico'), false);
});
