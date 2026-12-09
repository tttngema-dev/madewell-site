/**
 * Quotation maker. Many tenders ask for a quotation on the supplier's letterhead; this builds one as a PDF in the browser
 * (company details from the profile, your logo, your items, VAT if you charge it) and hands it to the download step so it
 * is attached to the document. Nothing is sent anywhere. Only your logo and letterhead choices are remembered, on this device.
 *
 *   MWQuote.open({ userId, profile, email, buyer, tenderTitle, ref }) -> Promise<{ bytes: Uint8Array, name: string } | null>
 */
(function (global) {
  const BASE = (document.currentScript && document.currentScript.src ? document.currentScript.src : '').replace(/[^/]*$/, '');
  const VAT_RATE = 0.15;
  const ACCENTS = [['Navy', '#1b3a6b'], ['Green', '#1f7a4d'], ['Red', '#b3261e'], ['Charcoal', '#333a45'], ['Gold', '#a87608']];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // ---------------------------------------------------------------- pure helpers (also used by the tests)
  /** money in cents -> "R 1 234.50" (plain spaces, so the PDF font can draw it) */
  function rand(cents) {
    const neg = cents < 0, c = Math.abs(Math.round(cents)), whole = String(Math.floor(c / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
    return (neg ? '-' : '') + 'R ' + whole + '.' + String(c % 100).padStart(2, '0');
  }
  const toCents = (v) => { const n = Number(String(v ?? '').replace(/\s/g, '').replace(',', '.')); return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : 0; };
  const toQty = (v) => { const n = Number(String(v ?? '').replace(',', '.')); return Number.isFinite(n) && n > 0 ? Math.round(n * 1000) / 1000 : 0; };
  /** items: [{ description, qty, price }] (price excl. VAT, in rand as typed) -> lines + totals in cents */
  function totals(items, withVat) {
    const lines = (items || []).filter((i) => String(i.description || '').trim() || toCents(i.price)).map((i) => {
      const qty = toQty(i.qty) || 1, unit = toCents(i.price);
      return { description: String(i.description || '').trim(), qty, unit, amount: Math.round(qty * unit) };
    });
    const sub = lines.reduce((n, l) => n + l.amount, 0), vat = withVat ? Math.round(sub * VAT_RATE) : 0;
    return { lines, sub, vat, total: sub + vat };
  }
  /** Standard PDF fonts can only draw Western letters: keep what they can, swap the rest for "?" so nothing breaks. */
  function safeText(font, text) {
    let out = '';
    for (const ch of String(text ?? '').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/ /g, ' ').replace(/[\r\t]/g, ' ')) {
      if (ch === '\n') { out += ch; continue; }
      try { font.encodeText(ch); out += ch; } catch (_) { out += '?'; }
    }
    return out;
  }
  function wrap(font, text, size, width) {
    const lines = [];
    for (const para of String(text).split('\n')) {
      let line = '';
      for (const word of para.split(' ')) {
        const tryLine = line ? line + ' ' + word : word;
        if (font.widthOfTextAtSize(tryLine, size) <= width) { line = tryLine; continue; }
        if (line) lines.push(line);
        let w = word; // a single very long word: cut it
        while (font.widthOfTextAtSize(w, size) > width && w.length > 1) { let n = w.length; while (n > 1 && font.widthOfTextAtSize(w.slice(0, n), size) > width) n--; lines.push(w.slice(0, n)); w = w.slice(n); }
        line = w;
      }
      lines.push(line);
    }
    return lines;
  }
  const hexToRgb = (h, L) => { const n = parseInt(String(h).slice(1), 16); return L.rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255); };
  const dmy = (d) => { const x = new Date(d); return isNaN(x) ? '' : x.toLocaleDateString('en-ZA', { day: 'numeric', month: 'long', year: 'numeric' }); };

  /** Build the PDF. q = { company:{name,lines[],regs[]}, logo:{bytes,mime}|null, accent, number, date, validUntil, to:{name,ref}, items, withVat, notes, bank:[lines] } */
  async function buildPdf(q, L) {
    const doc = await L.PDFDocument.create();
    const font = await doc.embedFont(L.StandardFonts.Helvetica), bold = await doc.embedFont(L.StandardFonts.HelveticaBold);
    const accent = hexToRgb(q.accent || '#1b3a6b', L), ink = L.rgb(0.13, 0.15, 0.2), soft = L.rgb(0.4, 0.43, 0.5), line = L.rgb(0.83, 0.85, 0.89);
    const PW = 595.28, PH = 841.89, M = 44, CW = PW - 2 * M;
    let logo = null;
    if (q.logo) { try { logo = q.logo.mime === 'image/png' ? await doc.embedPng(q.logo.bytes) : await doc.embedJpg(q.logo.bytes); } catch (_) { logo = null; } }
    const T = (s) => safeText(font, s), TB = (s) => safeText(bold, s);
    let page, y, pageNo = 0; const pages = [];
    const draw = (txt, x, size, f, color, opts = {}) => { const t = f === bold ? TB(txt) : T(txt); page.drawText(t, { x: opts.right ? x - f.widthOfTextAtSize(t, size) : x, y, size, font: f, color: color || ink }); };

    function newPage(first) {
      page = doc.addPage([PW, PH]); pages.push(page); pageNo++; y = PH - M;
      if (first) {
        // letterhead: logo on the left, company on the right
        let h = 0;
        if (logo) { const k = Math.min(150 / logo.width, 64 / logo.height, 1); const w = logo.width * k, hh = logo.height * k; page.drawImage(logo, { x: M, y: y - hh, width: w, height: hh }); h = hh; }
        let ry = y - 12; const rx = PW - M;
        const name = T(q.company.name || 'Your company');
        page.drawText(name, { x: rx - bold.widthOfTextAtSize(name, 15), y: ry, size: 15, font: bold, color: accent }); ry -= 15;
        for (const l of (q.company.lines || []).concat(q.company.regs || [])) { const t = T(l); page.drawText(t, { x: rx - font.widthOfTextAtSize(t, 8.5), y: ry, size: 8.5, font, color: soft }); ry -= 11.5; }
        y = Math.min(y - Math.max(h, 18), ry) - 8;
        page.drawRectangle({ x: M, y: y, width: CW, height: 2.2, color: accent }); y -= 30;
      } else {
        const t = T((q.company.name || '') + '  -  Quotation ' + (q.number || '')); page.drawText(t, { x: M, y, size: 9, font, color: soft }); y -= 8;
        page.drawRectangle({ x: M, y, width: CW, height: 0.8, color: line }); y -= 24;
      }
    }
    const need = (h) => { if (y - h < M + 28) newPage(false); };

    newPage(true);
    // title + meta
    page.drawText('QUOTATION', { x: M, y: y - 4, size: 22, font: bold, color: accent });
    const meta = [['Quotation no.', q.number], ['Date', dmy(q.date)], ['Valid until', q.validUntil ? dmy(q.validUntil) : '']].filter((m) => m[1]);
    let my = y + 2; for (const [k, v] of meta) { const a = T(k + ':'), b = T(v); page.drawText(b, { x: PW - M - font.widthOfTextAtSize(b, 9.5), y: my, size: 9.5, font: bold, color: ink }); page.drawText(a, { x: PW - M - 150, y: my, size: 9.5, font, color: soft }); my -= 13; }
    y = Math.min(y - 34, my - 8);
    // quotation for
    page.drawText('QUOTATION FOR', { x: M, y, size: 8, font: bold, color: soft }); y -= 14;
    for (const l of wrap(bold, TB(q.to.name || ''), 11.5, CW * 0.7).slice(0, 3)) { page.drawText(TB(l), { x: M, y, size: 11.5, font: bold, color: ink }); y -= 15; }
    if (q.to.ref) for (const l of wrap(font, T(q.to.ref), 9.5, CW * 0.8).slice(0, 4)) { page.drawText(T(l), { x: M, y, size: 9.5, font, color: soft }); y -= 13; }
    y -= 14;

    // items table
    const colQ = M + CW * 0.56, colP = M + CW * 0.74, colA = PW - M;
    const head = () => { page.drawRectangle({ x: M, y: y - 6, width: CW, height: 22, color: accent }); const wh = L.rgb(1, 1, 1);
      page.drawText('Description', { x: M + 8, y: y, size: 9, font: bold, color: wh }); page.drawText('Qty', { x: colQ - bold.widthOfTextAtSize('Qty', 9), y, size: 9, font: bold, color: wh });
      page.drawText('Unit price', { x: colP - bold.widthOfTextAtSize('Unit price', 9), y, size: 9, font: bold, color: wh }); const am = q.withVat ? 'Amount (excl. VAT)' : 'Amount'; page.drawText(am, { x: colA - 8 - bold.widthOfTextAtSize(am, 9), y, size: 9, font: bold, color: wh }); y -= 26; };
    head();
    const tot = totals(q.items, q.withVat);
    const fmtQty = (n) => (Number.isInteger(n) ? String(n) : String(n).replace(/\.?0+$/, ''));
    for (const l of tot.lines) {
      const desc = wrap(font, T(l.description || '-'), 9.5, colQ - M - 70).slice(0, 12), h = desc.length * 12.5 + 8;
      if (y - h < M + 40) { newPage(false); head(); }
      desc.forEach((d, i) => page.drawText(T(d), { x: M + 8, y: y - i * 12.5, size: 9.5, font, color: ink }));
      const q1 = fmtQty(l.qty), u = rand(l.unit), a = rand(l.amount);
      page.drawText(q1, { x: colQ - font.widthOfTextAtSize(q1, 9.5), y, size: 9.5, font, color: ink }); page.drawText(u, { x: colP - font.widthOfTextAtSize(u, 9.5), y, size: 9.5, font, color: ink }); page.drawText(a, { x: colA - 8 - font.widthOfTextAtSize(a, 9.5), y, size: 9.5, font, color: ink });
      y -= h - 2; page.drawRectangle({ x: M, y: y + 4, width: CW, height: 0.6, color: line }); y -= 8;
    }
    if (!tot.lines.length) { page.drawText('No items added', { x: M + 8, y, size: 9.5, font, color: soft }); y -= 22; }
    // totals
    need(80); y -= 6;
    const row = (label, val, strong) => { const f = strong ? bold : font, sz = strong ? 11.5 : 9.5; const v = T(val); page.drawText(T(label), { x: colP - 70, y, size: sz, font: f, color: strong ? accent : ink }); page.drawText(v, { x: colA - 8 - f.widthOfTextAtSize(v, sz), y, size: sz, font: f, color: strong ? accent : ink }); y -= strong ? 20 : 16; };
    if (q.withVat) { row('Subtotal', rand(tot.sub)); row('VAT (15%)', rand(tot.vat)); y -= 4; page.drawRectangle({ x: colP - 76, y: y + 14, width: colA - colP + 76, height: 0.8, color: accent }); y -= 4; row('Total', rand(tot.total), true); }
    else { y -= 4; page.drawRectangle({ x: colP - 76, y: y + 14, width: colA - colP + 76, height: 0.8, color: accent }); y -= 4; row('Total', rand(tot.total), true); }
    y -= 10;
    // notes + bank
    const block = (title, text) => { const ls = wrap(font, T(text), 9.5, CW).slice(0, 40); need(30 + ls.length * 12.5); page.drawText(T(title), { x: M, y, size: 9, font: bold, color: accent }); y -= 14; for (const l of ls) { page.drawText(T(l), { x: M, y, size: 9.5, font, color: ink }); y -= 12.5; } y -= 10; };
    if ((q.notes || '').trim()) block('Terms and notes', q.notes.trim());
    if ((q.bank || []).length) block('Banking details', q.bank.join('\n'));
    // page numbers
    pages.forEach((p, i) => { const t = T('Page ' + (i + 1) + ' of ' + pages.length); p.drawText(t, { x: PW - M - font.widthOfTextAtSize(t, 8), y: 22, size: 8, font, color: soft }); });
    return doc.save();
  }

  // ---------------------------------------------------------------- the dialog
  const memKey = (uid) => 'mw:quote:v1:' + (uid || 'anon');
  const readMem = (uid) => { try { return JSON.parse(localStorage.getItem(memKey(uid)) || '{}') || {}; } catch (_) { return {}; } };
  const writeMem = (uid, m) => { try { localStorage.setItem(memKey(uid), JSON.stringify(m)); } catch (_) { /* private mode or full: just not remembered */ } };
  const b64ToBytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const bytesToB64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };

  async function ensureLib() {
    if (global.PDFLib) return global.PDFLib;
    await new Promise((res, rej) => { const s = document.createElement('script'); s.src = BASE + 'vendor/pdf-lib.min.js'; s.onload = res; s.onerror = () => rej(new Error('Could not load the PDF tools')); document.head.appendChild(s); });
    return global.PDFLib;
  }

  function open(o) {
    o = o || {};
    return new Promise((resolve) => {
      const p = o.profile || {}, mem = readMem(o.userId), bank = p.banking || {};
      const addr = [p.address_line1, p.address_line2, p.city, p.province, p.postal_code].filter(Boolean);
      const seq = (mem.seq || 0) + 1;
      const today = new Date(), plus30 = new Date(Date.now() + 30 * 864e5), ymd = (d) => d.toISOString().slice(0, 10);
      const state = {
        logo: mem.logo || null, accent: mem.accent || ACCENTS[0][1],
        items: [{ description: '', qty: '1', price: '' }],
      };
      const vatDefault = mem.withVat != null ? mem.withVat : !!p.vat_number;
      const bankDefault = mem.bankText != null ? mem.bankText : [bank.bank && 'Bank: ' + bank.bank, bank.account && 'Account number: ' + bank.account, bank.branch && 'Branch code: ' + bank.branch].filter(Boolean).join('\n');
      const d = document.createElement('div'); d.className = 'dv-email mw-quote dv-modal-fixed';
      d.innerHTML = `<form class="dv-email-card mq-card" novalidate role="dialog" aria-modal="true" aria-label="Create a quotation">
        <h3>Create a quotation</h3>
        <p class="mq-lead">Fill in the boxes and we will make a neat quotation on your letterhead. It gets added to your download.</p>

        <fieldset class="mq-set"><legend>Your letterhead</legend>
          <div class="mq-logo"><div class="mq-logo-box" data-r="logobox"></div><div><button type="button" class="dv-btn" data-a="logo">Add your logo</button> <button type="button" class="dv-linkbtn" data-a="nologo" hidden>Remove logo</button><input type="file" accept="image/png,image/jpeg,.png,.jpg,.jpeg" hidden data-r="logofile"><small>PNG or JPG. We remember it on this device.</small></div></div>
          <div class="mq-grid">
            <label>Company name<input name="cname" maxlength="80" value="${esc(p.trading_name || p.registered_name || '')}"></label>
            <label>Phone<input name="cphone" maxlength="30" value="${esc(p.contact_phone || '')}"></label>
            <label>Email<input name="cemail" maxlength="80" value="${esc(p.contact_email || o.email || '')}"></label>
            <label>Address<input name="caddr" maxlength="160" value="${esc(addr.join(', '))}"></label>
            <label>VAT number<input name="cvat" maxlength="20" value="${esc(p.vat_number || '')}"></label>
            <label>Registration number<input name="creg" maxlength="30" value="${esc(p.cipc_number || '')}"></label>
          </div>
          <div class="mq-swatches" role="radiogroup" aria-label="Letterhead colour"><span>Colour</span>${ACCENTS.map((a) => `<button type="button" class="mq-sw" role="radio" aria-label="${a[0]}" aria-checked="${a[1] === state.accent}" data-c="${a[1]}" style="background:${a[1]}"></button>`).join('')}</div>
        </fieldset>

        <fieldset class="mq-set"><legend>The quotation</legend>
          <div class="mq-grid">
            <label>Quotation number<input name="qno" maxlength="24" value="${esc('Q-' + String(seq).padStart(4, '0'))}"></label>
            <label>Date<input name="qdate" type="date" value="${ymd(today)}"></label>
            <label>Valid until<input name="qvalid" type="date" value="${ymd(plus30)}"></label>
            <label>For (the buyer)<input name="qto" maxlength="120" value="${esc(o.buyer || '')}"></label>
          </div>
          <label class="mq-wide">Tender / reference<input name="qref" maxlength="200" value="${esc([o.tenderTitle, o.ref && 'Ref: ' + o.ref].filter(Boolean).join(' - '))}"></label>
        </fieldset>

        <fieldset class="mq-set"><legend>What you are quoting for</legend>
          <div class="mq-items" data-r="items"></div>
          <button type="button" class="dv-btn" data-a="add">+ Add another item</button>
          <label class="mq-vat"><input type="checkbox" name="vat" ${vatDefault ? 'checked' : ''}> <span>I charge VAT (15%). Enter prices <b>without</b> VAT and we add it.</span></label>
          <div class="mq-totals" data-r="totals" aria-live="polite"></div>
        </fieldset>

        <fieldset class="mq-set"><legend>Terms and payment</legend>
          <label class="mq-wide">Terms and notes <small>(optional)</small><textarea name="notes" rows="3" maxlength="900" placeholder="e.g. Delivery within 7 days of order. Payment within 30 days.">${esc(mem.notes != null ? mem.notes : 'Prices are valid for the period shown above.')}</textarea></label>
          <label class="mq-wide">Banking details <small>(optional)</small><textarea name="bank" rows="3" maxlength="300">${esc(bankDefault)}</textarea></label>
        </fieldset>

        <p class="dv-email-msg mq-msg" role="status" hidden></p>
        <div class="dv-email-actions"><button type="button" class="dv-btn" data-a="cancel">Cancel</button><button type="button" class="dv-btn" data-a="preview">Preview</button><button type="submit" class="dv-btn dv-primary">${o.addLabel || 'Add to my download'}</button></div>
      </form>`;
      (o.mount || document.body).appendChild(d);
      const form = d.querySelector('form'), msg = d.querySelector('.mq-msg'), $ = (s) => d.querySelector(s);
      const say = (t) => { msg.hidden = !t; msg.textContent = t || ''; msg.className = 'dv-email-msg mq-msg ' + (t ? 'err' : ''); };
      const opener = document.activeElement;
      const close = (val) => { document.removeEventListener('keydown', onKey, true); d.remove(); if (opener && opener.isConnected && opener.focus) { try { opener.focus(); } catch (_) {} } resolve(val); };
      const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); close(null); } };
      document.addEventListener('keydown', onKey, true);

      function logoBox() {
        const box = $('[data-r=logobox]'); box.innerHTML = state.logo ? `<img alt="Your logo" src="data:${state.logo.mime};base64,${state.logo.b64}">` : '<span>Your logo</span>';
        $('[data-a=nologo]').hidden = !state.logo; $('[data-a=logo]').textContent = state.logo ? 'Change logo' : 'Add your logo';
      }
      function itemsHtml() {
        $('[data-r=items]').innerHTML = state.items.map((it, i) => `<div class="mq-item" data-i="${i}">
          <label class="mq-d">Description<input data-f="description" maxlength="300" placeholder="What you are supplying" value="${esc(it.description)}"></label>
          <label>Qty<input data-f="qty" inputmode="decimal" value="${esc(it.qty)}"></label>
          <label>Price each (R)<input data-f="price" inputmode="decimal" placeholder="0.00" value="${esc(it.price)}"></label>
          <button type="button" class="dv-linkbtn" data-a="del" data-i="${i}" aria-label="Remove item ${i + 1}" ${state.items.length < 2 ? 'hidden' : ''}>Remove</button></div>`).join('');
      }
      function totalsHtml() {
        const t = totals(state.items, form.vat.checked);
        $('[data-r=totals]').innerHTML = form.vat.checked ? `<div><span>Subtotal</span><b>${rand(t.sub)}</b></div><div><span>VAT (15%)</span><b>${rand(t.vat)}</b></div><div class="mq-grand"><span>Total</span><b>${rand(t.total)}</b></div>` : `<div class="mq-grand"><span>Total</span><b>${rand(t.total)}</b></div>`;
      }
      logoBox(); itemsHtml(); totalsHtml();

      d.addEventListener('input', (e) => { const row = e.target.closest('.mq-item'); if (row) { state.items[+row.dataset.i][e.target.dataset.f] = e.target.value; totalsHtml(); } });
      form.vat.addEventListener('change', totalsHtml);
      $('[data-r=logofile]').addEventListener('change', async (e) => {
        const f = e.target.files[0]; e.target.value = ''; if (!f) return;
        const mime = f.type === 'image/png' ? 'image/png' : (f.type === 'image/jpeg' ? 'image/jpeg' : '');
        if (!mime) return say('Please choose a PNG or JPG picture for your logo.');
        if (f.size > 2 * 1048576) return say('That picture is over 2 MB. Please pick a smaller one.');
        say(''); state.logo = { mime, b64: bytesToB64(new Uint8Array(await f.arrayBuffer())) }; logoBox();
      });
      d.addEventListener('click', (e) => {
        const b = e.target.closest('[data-a],[data-c]'); if (!b) return;
        if (b.dataset.c) { state.accent = b.dataset.c; d.querySelectorAll('.mq-sw').forEach((s) => s.setAttribute('aria-checked', s === b ? 'true' : 'false')); return; }
        const a = b.dataset.a;
        if (a === 'logo') $('[data-r=logofile]').click();
        else if (a === 'nologo') { state.logo = null; logoBox(); }
        else if (a === 'add') { state.items.push({ description: '', qty: '1', price: '' }); itemsHtml(); totalsHtml(); const ins = d.querySelectorAll('.mq-item [data-f=description]'); ins[ins.length - 1].focus(); }
        else if (a === 'del') { state.items.splice(+b.dataset.i, 1); itemsHtml(); totalsHtml(); }
        else if (a === 'cancel') close(null);
        else if (a === 'preview') make(true);
      });

      async function make(preview) {
        say('');
        const t = totals(state.items, form.vat.checked);
        if (!form.cname.value.trim()) { say('Please enter your company name for the letterhead.'); form.cname.focus(); return null; }
        if (!t.lines.length || !t.lines.some((l) => l.amount > 0)) { say('Add at least one item with a price.'); return null; }
        try {
          const L = await ensureLib();
          const bytes = await buildPdf({
            company: { name: form.cname.value.trim(), lines: [form.caddr.value.trim(), [form.cphone.value.trim(), form.cemail.value.trim()].filter(Boolean).join('  |  ')].filter(Boolean), regs: [form.cvat.value.trim() && 'VAT no. ' + form.cvat.value.trim(), form.creg.value.trim() && 'Reg. no. ' + form.creg.value.trim()].filter(Boolean) },
            logo: state.logo ? { bytes: b64ToBytes(state.logo.b64), mime: state.logo.mime } : null, accent: state.accent,
            number: form.qno.value.trim(), date: form.qdate.value, validUntil: form.qvalid.value, to: { name: form.qto.value.trim(), ref: form.qref.value.trim() },
            items: state.items, withVat: form.vat.checked, notes: form.notes.value, bank: form.bank.value.split('\n').map((s) => s.trim()).filter(Boolean),
          }, L);
          if (preview) { const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' })); const w = global.open(url, '_blank'); if (!w) say('Your browser blocked the preview window. Allow pop-ups, or use Add to my download.'); setTimeout(() => URL.revokeObjectURL(url), 60000); return null; }
          writeMem(o.userId, { logo: state.logo, accent: state.accent, notes: form.notes.value, bankText: form.bank.value, withVat: form.vat.checked, seq });
          return { bytes, name: 'Quotation ' + (form.qno.value.trim() || 'Q') .replace(/[^A-Za-z0-9._ -]/g, '') + '.pdf', number: form.qno.value.trim() };
        } catch (err) { say(err && err.message ? err.message : 'Could not make the quotation. Please try again.'); return null; }
      }
      form.addEventListener('submit', async (e) => { e.preventDefault(); const btn = form.querySelector('[type=submit]'); btn.disabled = true; const r = await make(false); btn.disabled = false; if (r) close(r); });
      setTimeout(() => { const f = form.querySelector('[data-f=description]'); if (f) f.focus(); }, 30);
    });
  }

  global.MWQuote = { open, buildPdf, totals, rand, toCents, toQty, safeText, wrap };
})(typeof window !== 'undefined' ? window : globalThis);
