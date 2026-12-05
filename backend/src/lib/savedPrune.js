// Saved tenders leave the dashboard one day after they close. Only the saved row is removed.
import { supabase } from '../supabase.js';

import { CLOSED_GRACE_MS } from './closedGrace.js';

export async function pruneClosedSaved(userId, now = Date.now()) {
  const cutoff = new Date(now - CLOSED_GRACE_MS).toISOString();
  let q = supabase.from('saved_tenders').delete().not('closing_date', 'is', null).lt('closing_date', cutoff);
  if (userId) q = q.eq('user_id', userId);
  const { error } = await q;
  if (error) console.warn('[saved prune]', error.message);
}
