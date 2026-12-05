import test from 'node:test';
import assert from 'node:assert/strict';
import { search, tokenize, levenshtein, suggest, buildVocab, correctTokens } from '../src/lib/search.js';

const day = 864e5, now = Date.parse('2026-12-05T10:00:00+02:00');
const T = (o) => ({ ocid: 'ocds-' + o.n, id: 'T' + o.n, title: '', description: '', buyer: '', province: '', category: 'services', method: 'open', status: 'open', documentCount: 0, ...o });
const list = [
  T({ n: 1, title: 'Cleaning services for municipal buildings', buyer: 'City of Johannesburg', province: 'Gauteng', closingDate: new Date(now + 3 * day).toISOString(), published: '2026-12-01', documentCount: 2, briefing: { required: true, compulsory: true } }),
  T({ n: 2, title: 'Janitorial supplies', buyer: 'Department of Health', province: 'Western Cape', closingDate: new Date(now + 20 * day).toISOString(), published: '2026-11-20', briefing: { required: false } }),
  T({ n: 3, title: 'Security guarding services', buyer: 'SANRAL', province: 'Gauteng', closingDate: new Date(now - 2 * day).toISOString(), status: 'closed', published: '2026-10-01' }),
  T({ n: 4, title: 'Construction of road, CIDB 5CE', description: 'Contractor must be CIDB grade 5 CE', buyer: 'SANRAL', province: 'Limpopo', category: 'works', valueZar: 5000000, closingDate: new Date(now + 9 * day).toISOString(), published: '2026-12-02' }),
  T({ n: 5, title: 'Supply of district stationery', buyer: 'ICT Department', province: 'Gauteng', closingDate: new Date(now + 1 * day).toISOString(), published: '2026-12-03' }),
];

test('tokenize drops filler words', () => assert.deepEqual(tokenize('Cleaning tenders for the city'), ['cleaning', 'city']));
test('all words must match (AND)', () => { const r = search(list, { q: 'security johannesburg' }, now); assert.equal(r.items.length, 0); });
test('synonyms widen: cleaning finds janitorial', () => { const r = search(list, { q: 'cleaning' }, now); assert.deepEqual(r.items.map((t) => t.id).sort(), ['T1', 'T2']); assert.ok(r.expanded.includes('janitorial')); });
test('exact turns synonyms off', () => { const r = search(list, { q: 'cleaning', exact: true }, now); assert.deepEqual(r.items.map((t) => t.id), ['T1']); });
test('short word ICT does not match "district"', () => { const r = search(list, { q: 'ict', exact: true }, now); assert.deepEqual(r.items.map((t) => t.id), ['T5']); /* only via buyer "ICT Department" */ });
test('typo is corrected only to words that exist', () => { const r = search(list, { q: 'cleanning' }, now); assert.equal(r.corrected.to, 'cleaning'); assert.ok(r.items.length >= 1); const none = search(list, { q: 'zzzzqqqq' }, now); assert.equal(none.items.length, 0); assert.equal(none.corrected, null); });
test('exact skips typo correction', () => assert.equal(search(list, { q: 'cleanning', exact: true }, now).items.length, 0));
test('province + status filters', () => { const r = search(list, { province: 'gauteng', statusFilter: 'open' }, now); assert.deepEqual(r.items.map((t) => t.id).sort(), ['T1', 'T5']); });
test('compulsory briefing filter only returns tenders that say so', () => { assert.deepEqual(search(list, { briefing: 'compulsory' }, now).items.map((t) => t.id), ['T1']); assert.deepEqual(search(list, { briefing: 'required' }, now).items.map((t) => t.id), ['T1']); });
test('closing window', () => { const r = search(list, { closeFrom: '2026-12-05', closeTo: '2026-12-12', statusFilter: 'open' }, now); assert.deepEqual(r.items.map((t) => t.id).sort(), ['T1', 'T5']); });
test('published from', () => assert.deepEqual(search(list, { pubFrom: '2026-12-02' }, now).items.map((t) => t.id).sort(), ['T4', 'T5']));
test('value range never matches tenders with no listed value', () => { assert.deepEqual(search(list, { minValue: '1000000' }, now).items.map((t) => t.id), ['T4']); assert.equal(search(list, { maxValue: '1000000' }, now).items.length, 0); });
test('CIDB grade is matched in tender text only', () => { assert.deepEqual(search(list, { cidb: '5' }, now).items.map((t) => t.id), ['T4']); assert.equal(search(list, { cidb: '7' }, now).items.length, 0); });
test('buyer + hasDocs', () => { assert.deepEqual(search(list, { buyer: 'sanral' }, now).items.map((t) => t.id).sort(), ['T3', 'T4']); assert.deepEqual(search(list, { hasDocs: true }, now).items.map((t) => t.id), ['T1']); });
test('reference number search', () => assert.deepEqual(search(list, { q: 'T4' }, now).items.map((t) => t.id), ['T4']));
test('sort closing: open soonest first, closed last', () => assert.deepEqual(search(list, { sort: 'closing' }, now).items.map((t) => t.id), ['T5', 'T1', 'T4', 'T2', 'T3']));
test('levenshtein', () => { assert.equal(levenshtein('kitten', 'sitting', 3), 3); assert.equal(levenshtein('abc', 'abc'), 0); });
test('suggest returns real buyers and words', () => { const s = suggest(list, 'san'); assert.deepEqual(s.buyers, ['SANRAL']); const w = suggest(list, 'clean'); assert.deepEqual(w.terms, ['cleaning']); });
test('correctTokens leaves known and short words', () => assert.equal(correctTokens(['cleaning', 'it'], buildVocab(list)), null));
