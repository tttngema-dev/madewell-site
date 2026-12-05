import test from 'node:test';
import assert from 'node:assert/strict';
// isPastGrace is pure; load it without a database by stubbing the supabase module through env-free import.
import { isPastGrace } from '../src/lib/closedGrace.js';
test('tenders are removed only after a full day past closing', () => {
  const now = Date.parse('2026-12-10T12:00:00Z');
  assert.equal(isPastGrace('2026-12-10T13:00:00Z', now), false); // still open
  assert.equal(isPastGrace('2026-12-10T00:00:00Z', now), false); // closed 12h ago
  assert.equal(isPastGrace('2026-12-09T11:00:00Z', now), true);  // closed 25h ago
  assert.equal(isPastGrace(null, now), false);                   // no date: never removed
});
