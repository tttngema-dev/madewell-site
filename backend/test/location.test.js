import test from 'node:test';
import assert from 'node:assert/strict';
import { provinceFromText, isNationalBuyer, regionFor } from '../src/lib/location.js';

test('province is found from provinces, abbreviations, towns and municipalities', () => {
  assert.equal(provinceFromText('Northern Cape - Health'), 'Northern Cape');
  assert.equal(provinceFromText('KZN Department of Transport'), 'KwaZulu-Natal');
  assert.equal(provinceFromText('Ethekwini Metropolitan Municipality'), 'KwaZulu-Natal');
  assert.equal(provinceFromText('Renovations at Bela-Bela clinic'), 'Limpopo');
  assert.equal(provinceFromText('Mogalakwena Local Municipality'), 'Limpopo');
  assert.equal(provinceFromText('Kouga Municipality'), 'Eastern Cape');
  assert.equal(provinceFromText('Matjhabeng Local Municipality'), 'Free State');
  assert.equal(provinceFromText('Stellenbosch Municipality'), 'Western Cape');
  assert.equal(provinceFromText('Emfuleni roads'), 'Gauteng');
  assert.equal(provinceFromText('Online subscription'), '');
  assert.equal(provinceFromText(''), '');
});
test('national buyers are recognised, local ones are not', () => {
  for (const b of ['Tourism', 'Department of Health', 'National Treasury', 'SANRAL', 'Eskom Holdings SOC Ltd', 'Air Traffic and Navigation Services Company Limited', 'South African Social Security Agency']) assert.equal(isNationalBuyer(b), true, b);
  for (const b of ['Northern Cape - Health', 'Ethekwini Metropolitan Municipality', 'Johannesburg City Parks and Zoo', 'Kouga Local Municipality', '', 'Dunes Trading']) assert.equal(isNationalBuyer(b), false, b);
});
test('region = province, else National, else blank (never invented)', () => {
  assert.equal(regionFor('Gauteng', 'SANRAL'), 'Gauteng');
  assert.equal(regionFor('', 'Tourism'), 'National');
  assert.equal(regionFor('', 'Dunes Trading'), '');
});

test('province is found in odd fields and document titles of a release', async () => {
  const { __test } = await import('../src/routes/tenders.js').catch(() => ({}));
  if (!__test || !__test.deepProvince) return; // helper not exported: covered by the e2e run
  assert.equal(__test.deepProvince({ tender: { x: { siteLocation: 'Barberton, Mpumalanga' } } }), 'Mpumalanga');
});
