(function () {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const rand = (c) => 'R' + (c / 100).toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const day = (iso) => { try { return new Date(iso).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Africa/Johannesburg' }); } catch (_) { return ''; } };
  const state = $('#state');
  const LABEL = { pending: 'Holding (14 days)', approved: 'Ready to pay', paid: 'Paid', reversed: 'Reversed' };

  // ---- bank details: separate boxes, a quick-pick for the common banks (most used first), and "Other bank" for the rest
  const BANKS = [['FNB', '250655'], ['Capitec', '470010'], ['Standard Bank', '051001'], ['Absa', '632005'], ['Nedbank', '198765'], ['TymeBank', '678910'], ['Discovery Bank', '679000'], ['African Bank', '430000'], ['Investec', '580105'], ['Bidvest Bank', '462005'], ['Bank Zero', '888000']];
  const TYPES = ['Cheque / current', 'Savings', 'Transmission'];
  function payoutFields(p) {
    p = p || {}; const known = BANKS.some((b) => b[0] === p.bank), other = !!p.bank && !known;
    return '<fieldset class="cr-pay"><legend>Where should we pay you?</legend>' +
      '<label>Account holder<input name="holder" maxlength="80" autocomplete="name" placeholder="Name on the bank account" value="' + esc(p.holder || '') + '" /></label>' +
      '<label>Bank<select name="bank">' + '<option value="">Choose your bank</option>' + BANKS.map((b) => '<option' + (p.bank === b[0] ? ' selected' : '') + '>' + esc(b[0]) + '</option>').join('') + '<option value="__other"' + (other ? ' selected' : '') + '>Other bank…</option></select></label>' +
      '<label class="cr-other"' + (other ? '' : ' hidden') + '>Bank name<input name="bank_other" maxlength="60" placeholder="Type your bank\'s name" value="' + esc(other ? p.bank : '') + '" /></label>' +
      '<label>Account number<input name="account" inputmode="numeric" autocomplete="off" maxlength="24" placeholder="Digits only" value="' + esc(p.account || '') + '" /></label>' +
      '<label>Account type<select name="type"><option value="">Choose (optional)</option>' + TYPES.map((t) => '<option' + (p.type === t ? ' selected' : '') + '>' + esc(t) + '</option>').join('') + '</select></label>' +
      '<label>Branch code<input name="branch" inputmode="numeric" maxlength="8" placeholder="Fills in for most banks" value="' + esc(p.branch || '') + '" /><small>We fill in the usual branch code for your bank. Please check it is right.</small></label>' +
      '<p class="fine cr-pay-note">Only you and Made Well can see this. We use it only to pay your commission.</p></fieldset>';
  }
  function wirePayout(form) {
    const bank = form.querySelector('[name=bank]'), other = form.querySelector('.cr-other'), branch = form.querySelector('[name=branch]');
    let auto = !branch.value || BANKS.some((b) => b[1] === branch.value); // only overwrite a branch code we filled in ourselves
    branch.addEventListener('input', () => { auto = false; });
    bank.addEventListener('change', () => {
      other.hidden = bank.value !== '__other'; if (!other.hidden) form.querySelector('[name=bank_other]').focus();
      const hit = BANKS.find((b) => b[0] === bank.value); if (hit && auto) branch.value = hit[1]; if (!hit && auto) branch.value = '';
    });
  }
  function readPayoutForm(form) {
    const v = (n) => (form.querySelector('[name=' + n + ']').value || '').trim(), b = v('bank');
    return { holder: v('holder'), bank: b === '__other' ? v('bank_other') : b, account: v('account'), type: v('type'), branch: v('branch') };
  }
  function payoutProblem(p) {
    if (!p.holder && !p.bank && !p.account && !p.branch) return '';
    if (!p.holder) return 'Please enter the account holder name.';
    if (!p.bank) return 'Please choose or type your bank.';
    if (!/^[0-9 -]{5,24}$/.test(p.account)) return 'Account number: digits only, please.';
    return '';
  }

  function applyForm(email) {
    state.innerHTML = '<div class="cr-box"><h2>Apply to join</h2><form id="apply" class="cr-form" novalidate>' +
      '<label>The name you go by<input name="display_name" maxlength="60" required autocomplete="name" placeholder="e.g. Sam from Tender Tips" /></label>' +
      '<label>Your code<input name="code" maxlength="20" required autocapitalize="characters" placeholder="e.g. TENDERWITHSAM" /><small>4 to 20 letters or numbers, no spaces. This is what people type, and it is part of your link.</small></label>' +
      payoutFields() +
      '<label class="chk"><input type="checkbox" name="agree" /> <span>I have read the <a href="#terms">creator terms</a>, and I will make it clear when I am promoting Made Well Tenders for commission.</span></label>' +
      '<p id="apply-msg" class="cr-msg" role="status"></p><button class="btn" type="submit">Apply</button></form>' +
      '<p class="fine">Signed in as ' + esc(email) + '. We review applications by hand.</p></div>';
    wirePayout($('#apply'));
    $('#apply').addEventListener('submit', async (e) => {
      e.preventDefault(); const f = e.target, msg = $('#apply-msg'); msg.className = 'cr-msg'; msg.textContent = '';
      const code = (MWRef.normalize(f.code.value) || '');
      if (!f.display_name.value.trim()) { msg.className = 'cr-msg err'; msg.textContent = 'Please enter the name you go by.'; return; }
      if (!code) { msg.className = 'cr-msg err'; msg.textContent = 'Your code must be 4 to 20 letters or numbers, with no spaces.'; return; }
      if (!f.agree.checked) { msg.className = 'cr-msg err'; msg.textContent = 'Please tick the box to accept the creator terms.'; return; }
      const pay = readPayoutForm(f), pp = payoutProblem(pay); if (pp) { msg.className = 'cr-msg err'; msg.textContent = pp; return; }
      f.querySelector('button').disabled = true; msg.textContent = 'Sending…';
      try { await MWAuth.api('/api/affiliate/apply', { method: 'POST', body: JSON.stringify({ display_name: f.display_name.value, code, payout: pay, agree: true }) }); load(); }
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
      '<div class="cr-box"><h2>Payout details</h2>' + (a.payout && a.payout.legacy ? '<p class="fine">You gave us: ' + esc(a.payout.legacy) + '. Please re-enter it in the boxes below.</p>' : '') + '<form id="pd" class="cr-form">' + payoutFields(a.payout && !a.payout.legacy ? a.payout : null) + '<p id="pd-msg" class="cr-msg" role="status"></p><button class="btn small" type="submit">Save</button></form></div>';
    wirePayout($('#pd'));
    $('#cr-copy').addEventListener('click', async () => { try { await navigator.clipboard.writeText(link); } catch (_) { $('#cr-link').select(); document.execCommand('copy'); } $('#cr-copy').textContent = 'Copied ✓'; setTimeout(() => ($('#cr-copy').textContent = 'Copy link'), 2000); });
    $('#pd').addEventListener('submit', async (e) => { e.preventDefault(); const m = $('#pd-msg'), pay = readPayoutForm(e.target), pp = payoutProblem(pay); if (pp) { m.className = 'cr-msg err'; m.textContent = pp; return; } try { await MWAuth.api('/api/affiliate/me', { method: 'PATCH', body: JSON.stringify({ payout: pay }) }); m.className = 'cr-msg'; m.textContent = 'Saved ✓'; } catch (err) { m.className = 'cr-msg err'; m.textContent = err.message; } });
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
