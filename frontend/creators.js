(function () {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const rand = (c) => 'R' + (c / 100).toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const day = (iso) => { try { return new Date(iso).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Africa/Johannesburg' }); } catch (_) { return ''; } };
  const state = $('#state');
  const LABEL = { pending: 'Holding (14 days)', approved: 'Ready to pay', paid: 'Paid', reversed: 'Reversed' };

  function applyForm(email) {
    state.innerHTML = '<div class="cr-box"><h2>Apply to join</h2><form id="apply" class="cr-form" novalidate>' +
      '<label>The name you go by<input name="display_name" maxlength="60" required autocomplete="name" placeholder="e.g. Sam from Tender Tips" /></label>' +
      '<label>Your code<input name="code" maxlength="20" required autocapitalize="characters" placeholder="e.g. TENDERWITHSAM" /><small>4 to 20 letters or numbers, no spaces. This is what people type, and it is part of your link.</small></label>' +
      '<label>Where should we pay you? <small>(optional now, needed before your first payout)</small><textarea name="payout_details" rows="3" maxlength="400" placeholder="Bank, account holder name, account number, branch code"></textarea></label>' +
      '<label class="chk"><input type="checkbox" name="agree" /> <span>I have read the <a href="#terms">creator terms</a>, and I will make it clear when I am promoting Made Well Tenders for commission.</span></label>' +
      '<p id="apply-msg" class="cr-msg" role="status"></p><button class="btn" type="submit">Apply</button></form>' +
      '<p class="fine">Signed in as ' + esc(email) + '. We review applications by hand.</p></div>';
    $('#apply').addEventListener('submit', async (e) => {
      e.preventDefault(); const f = e.target, msg = $('#apply-msg'); msg.className = 'cr-msg'; msg.textContent = '';
      const code = (MWRef.normalize(f.code.value) || '');
      if (!f.display_name.value.trim()) { msg.className = 'cr-msg err'; msg.textContent = 'Please enter the name you go by.'; return; }
      if (!code) { msg.className = 'cr-msg err'; msg.textContent = 'Your code must be 4 to 20 letters or numbers, with no spaces.'; return; }
      if (!f.agree.checked) { msg.className = 'cr-msg err'; msg.textContent = 'Please tick the box to accept the creator terms.'; return; }
      f.querySelector('button').disabled = true; msg.textContent = 'Sending…';
      try { await MWAuth.api('/api/affiliate/apply', { method: 'POST', body: JSON.stringify({ display_name: f.display_name.value, code, payout_details: f.payout_details.value, agree: true }) }); load(); }
      catch (err) { msg.className = 'cr-msg err'; msg.textContent = err.message || 'Could not send your application.'; f.querySelector('button').disabled = false; }
    });
  }

  function dashboard(a, s) {
    const link = location.origin + '/?ref=' + a.code, t = s.totals;
    state.innerHTML =
      '<div class="cr-box"><h2>Your link and code</h2><div class="cr-code"><input id="cr-link" readonly value="' + esc(link) + '" aria-label="Your referral link" /><button class="btn small" type="button" id="cr-copy">Copy link</button></div>' +
      '<p>Your code: <b>' + esc(a.code) + '</b>. People can type it when they create their account.</p></div>' +
      '<div class="cr-grid"><div class="cr-stat"><b>' + s.clicks + '</b><span>Link clicks</span></div><div class="cr-stat"><b>' + s.registrations + '</b><span>Sign-ups</span></div><div class="cr-stat"><b>' + s.paid_subscribers + '</b><span>Paid subscribers</span></div>' +
      '<div class="cr-stat"><b>' + rand(t.earned) + '</b><span>Total earned</span></div><div class="cr-stat"><b>' + rand(t.pending) + '</b><span>Pending (14-day hold)</span></div><div class="cr-stat"><b>' + rand(t.approved) + '</b><span>Ready to pay</span></div><div class="cr-stat"><b>' + rand(t.paid) + '</b><span>Already paid</span></div></div>' +
      (t.approved > 0 && t.approved < s.payout.min_cents ? '<p class="fine">Payouts start once R' + (s.payout.min_cents / 100) + ' is ready to pay. Yours rolls over until then.</p>' : '') +
      '<div class="cr-box"><h2>Commissions</h2>' + (s.commissions.length ? '<div class="cr-tbl-wrap"><table class="cr-tbl"><thead><tr><th>Date</th><th>Payment</th><th>You earn</th><th>Status</th></tr></thead><tbody>' +
        s.commissions.map((c) => '<tr><td>' + esc(day(c.date)) + '</td><td>' + rand(c.gross_cents) + '</td><td>' + rand(c.commission_cents) + '</td><td><span class="cr-pill ' + c.status + '">' + LABEL[c.status] + '</span>' + (c.status === 'pending' ? ' <small>from ' + esc(day(c.payable_from)) + '</small>' : '') + (c.note ? ' <small>' + esc(c.note) + '</small>' : '') + '</td></tr>').join('') + '</tbody></table></div>' : '<p class="fine">Nothing yet. When someone you referred goes Pro, it shows up here.</p>') + '</div>' +
      (s.payouts.length ? '<div class="cr-box"><h2>Payouts</h2><ul>' + s.payouts.map((p) => '<li>' + esc(day(p.created_at)) + ': ' + rand(p.amount_cents) + ' <small>ref ' + esc(p.reference) + '</small></li>').join('') + '</ul></div>' : '') +
      '<div class="cr-box"><h2>Payout details</h2><form id="pd" class="cr-form"><label>Where we pay you<textarea name="p" rows="3" maxlength="400">' + esc(a.payout_details || '') + '</textarea></label><p id="pd-msg" class="cr-msg" role="status"></p><button class="btn small" type="submit">Save</button></form></div>';
    $('#cr-copy').addEventListener('click', async () => { try { await navigator.clipboard.writeText(link); } catch (_) { $('#cr-link').select(); document.execCommand('copy'); } $('#cr-copy').textContent = 'Copied ✓'; setTimeout(() => ($('#cr-copy').textContent = 'Copy link'), 2000); });
    $('#pd').addEventListener('submit', async (e) => { e.preventDefault(); const m = $('#pd-msg'); try { await MWAuth.api('/api/affiliate/me', { method: 'PATCH', body: JSON.stringify({ payout_details: e.target.p.value }) }); m.className = 'cr-msg'; m.textContent = 'Saved ✓'; } catch (err) { m.className = 'cr-msg err'; m.textContent = err.message; } });
  }

  async function load() {
    let user = null; try { user = await MWAuth.getUser(); } catch (_) {}
    if (!user) { state.innerHTML = '<div class="cr-box"><h2>Join the programme</h2><p>Create a free account (or sign in) and then apply here.</p><p><a class="btn" href="signup.html?next=creators.html">Create account</a> <a class="btn secondary" href="login.html?next=creators.html">Sign in</a></p></div>'; return; }
    try {
      const r = await MWAuth.api('/api/affiliate/me');
      if (!r.affiliate) return applyForm(user.email);
      const a = r.affiliate;
      if (a.status === 'pending') state.innerHTML = '<div class="cr-box"><h2>Application received</h2><p>Thanks, ' + esc(a.display_name) + '. We review applications by hand and will notify you in your dashboard bell once your code <b>' + esc(a.code) + '</b> is live.</p></div>';
      else if (a.status === 'suspended') state.innerHTML = '<div class="cr-box"><h2>Your creator account is paused</h2><p>Please <a href="contact.html">contact us</a>.</p></div>';
      else dashboard(a, r.stats);
    } catch (err) { state.innerHTML = '<div class="cr-box"><p class="cr-msg err">' + esc(err.message || 'Could not load the programme.') + '</p></div>'; }
  }
  load();
})();
