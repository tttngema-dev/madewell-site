/**
 * Made Well document viewer.
 *   MWDocViewer.open({ url, title, ocid, tenderTitle, editable, onFill })
 *
 * - Preview mode (editable:false): shows the PDF in the page (pdf.js), with Download.
 * - Edit mode   (editable:true) : adds text boxes, ticks, dates, company-profile quick-fill,
 *   existing PDF form fields, autosave, Download filled PDF, and Email document.
 *
 * Libraries are vendored in /vendor and only loaded the first time a document is opened.
 */
(function (global) {
  const cfg = global.MADEWELL || {};
  const API = cfg.apiBase || 'http://localhost:4000';
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const BASE = (function () {
    const cur = document.currentScript && document.currentScript.src;
    return cur ? cur.replace(/[^/]*$/, '') : new URL('./', document.baseURI).href;
  })();

  // ---------------------------------------------------------------- libraries
  let libsPromise = null;
  function loadLibs(needEditor) {
    if (!libsPromise) {
      // Phones and older browsers get the "legacy" build of the PDF engine: it works on older Safari/Chrome
      // versions where the modern build silently draws blank or broken pages.
      const modern = typeof Promise.withResolvers === 'function' && typeof Array.prototype.at === 'function' && typeof structuredClone === 'function' && !isPhone() && !(global.matchMedia && global.matchMedia('(pointer: coarse)').matches);
      const dir = BASE + 'vendor/pdfjs/' + (modern ? '' : 'legacy/');
      libsPromise = import(dir + 'pdf.min.mjs').then((m) => {
        m.GlobalWorkerOptions.workerSrc = dir + 'pdf.worker.min.mjs';
        return m;
      });
    }
    const pdfjs = libsPromise;
    const pdflib = needEditor ? loadScript(BASE + 'vendor/pdf-lib.min.js', () => global.PDFLib) : Promise.resolve(null);
    return Promise.all([pdfjs, pdflib]).then(([a]) => a);
  }
  function loadScript(src, ready) {
    if (ready()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src; s.onload = resolve; s.onerror = () => reject(new Error('Could not load ' + src));
      document.head.appendChild(s);
    });
  }

  // ---------------------------------------------------------------- helpers
  function proxied(url) { return API + '/api/doc-proxy?url=' + encodeURIComponent(url); }
  function isPdfBytes(buf) {
    const head = new Uint8Array(buf, 0, Math.min(1024, buf.byteLength));
    const s = String.fromCharCode.apply(null, head);
    return s.indexOf('%PDF-') !== -1;
  }
  function slug(s) { return String(s || 'document').replace(/\.pdf$/i, '').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'document'; }
  function bytesToBase64(bytes) {
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    return btoa(bin);
  }
  function download(bytes, filename) {
    const blob = new Blob([bytes], { type: 'application/pdf' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    if ('download' in a) {
      a.href = url; a.download = filename; a.rel = 'noopener'; a.style.display = 'none';
      document.body.appendChild(a); a.click(); setTimeout(() => a.remove(), 0);
    } else { // very old iOS Safari: no a[download]; open the PDF so the person can use Share / Save
      const w = global.open(url, '_blank');
      if (!w) location.href = url;
    }
    setTimeout(() => URL.revokeObjectURL(url), 60000); // slow phones can take a while to start the save
  }
  // Optional analytics: never throws, never sends anything personal (event names only).
  function track(name) {
    try {
      if (global.MWTrack && typeof global.MWTrack.event === 'function') global.MWTrack.event(name);
      else if (typeof global.mwTrack === 'function') global.mwTrack(name);
    } catch (_) { /* analytics must never break the editor */ }
  }
  const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
  function focusables(container) {
    return Array.from(container.querySelectorAll(FOCUSABLE)).filter((el) => !el.closest('[hidden], [inert]') && (el.offsetParent !== null || el === document.activeElement) && getComputedStyle(el).visibility !== 'hidden');
  }
  // Keep Tab inside a dialog
  function trapTab(e, container) {
    if (e.key !== 'Tab') return false;
    const f = focusables(container); if (!f.length) { e.preventDefault(); return true; }
    const first = f[0], last = f[f.length - 1], a = document.activeElement;
    if (!container.contains(a)) { e.preventDefault(); first.focus(); return true; }
    if (e.shiftKey && a === first) { e.preventDefault(); last.focus(); return true; }
    if (!e.shiftKey && a === last) { e.preventDefault(); first.focus(); return true; }
    return false;
  }
  function todayText() {
    return new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }); // e.g. 18 November 2026
  }
  // PDF-space rectangle -> viewport-space [x1, y1, x2, y2] (works for rotated pages too)
  function viewportRect(vp, r) {
    const [ax, ay] = vp.convertToViewportPoint(r[0], r[1]);
    const [bx, by] = vp.convertToViewportPoint(r[2], r[3]);
    return [ax, ay, bx, by];
  }
  const modernBrowser = () => typeof Promise.withResolvers === 'function' && typeof Array.prototype.at === 'function' && typeof structuredClone === 'function';
  const isPhone = () => !!(global.matchMedia && global.matchMedia('(max-width: 760px), (pointer: coarse) and (max-height: 520px)').matches);
  const uid = () => 'i' + Math.random().toString(36).slice(2, 9);
  function debounce(fn, ms) { let t; const d = (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; d.flush = (...a) => { clearTimeout(t); fn(...a); }; return d; }

  // Wrap text to a width using a pdf-lib font (used when baking text into the PDF)
  function wrapLines(text, font, size, maxW) {
    const out = [];
    String(text).split(/\r?\n/).forEach((para) => {
      if (!para) { out.push(''); return; }
      let line = '';
      para.split(/(\s+)/).forEach((tok) => {
        const test = line + tok;
        if (!line || font.widthOfTextAtSize(test.trimEnd(), size) <= maxW) { line = test; return; }
        out.push(line.trimEnd()); line = tok.trimStart();
        // a single very long word: hard-break it
        while (font.widthOfTextAtSize(line, size) > maxW && line.length > 1) {
          let n = line.length - 1;
          while (n > 1 && font.widthOfTextAtSize(line.slice(0, n), size) > maxW) n--;
          out.push(line.slice(0, n)); line = line.slice(n);
        }
      });
      out.push(line.trimEnd());
    });
    return out;
  }
  const SUBS = { '–': '-', '—': '-', '‘': "'", '’': "'", '“': '"', '”': '"', '…': '...', '✓': 'v', ' ': ' ' };
  function safeText(font, text) {
    const set = new Set(font.getCharacterSet());
    return Array.from(String(text)).map((ch) => {
      const c = SUBS[ch] || ch;
      return Array.from(c).every((x) => set.has(x.codePointAt(0)) || x === '\n') ? c : '?';
    }).join('');
  }


  // ---------------------------------------------------------------- signatures
  // Signatures are small transparent PNGs. They are registered here (decoded once) so the stamp
  // renderer, the page overlay and the PDF export can all use them synchronously.
  const sigStore = new Map(); // key -> { url, w, h, img }
  function sigHash(str) { let h = 5381; for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0; return 's' + (h >>> 0).toString(36) + str.length.toString(36); }
  function registerSig(url, w, h, key) {
    key = key || sigHash(url);
    if (sigStore.has(key)) return Promise.resolve(key);
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => { sigStore.set(key, { url, w: w || img.naturalWidth, h: h || img.naturalHeight, img }); resolve(key); };
      img.onerror = () => resolve(null);
      img.src = url;
    });
  }
  function dataUrlBytes(u) { const b = atob(String(u).split(',')[1] || ''); const out = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i); return out; }
  function drawSig(ctx, s, cx, top, boxW, boxH) {
    const k = Math.min(boxW / s.w, boxH / s.h), w = s.w * k, h = s.h * k;
    ctx.drawImage(s.img, cx - w / 2, top + (boxH - h) / 2, w, h);
  }

  /** Signature pad dialog. opt = { host, existing:{url,w,h}, saveToggle, title, useLabel, onDone(sig, savedToProfile) } */
  function openSigDialog(opt) {
    const host = opt.host || document.body, ex = opt.existing;
    const dlg = document.createElement('div');
    dlg.className = 'dv-email dv-sigdlg' + (host === document.body ? ' dv-modal-fixed' : '');
    const opener = document.activeElement;
    dlg.innerHTML = `<div class="dv-email-card dv-sig-card" role="dialog" aria-modal="true" aria-label="Your signature">
      <h3>${esc(opt.title || 'Your signature')}</h3>
      ${ex ? `<div class="dv-sig-saved"><div class="dv-sig-saved-img"><img alt="Your saved signature" src="${esc(ex.url)}"></div><button type="button" class="dv-btn dv-primary" data-g="use-saved">Use this signature</button><p class="dv-email-note">Or draw a new one below.</p></div>` : ''}
      <p class="dv-sig-lab">Sign with your finger or mouse</p>
      <div class="dv-sig-pad"><canvas aria-label="Signature pad"></canvas><span class="dv-sig-base" aria-hidden="true">&#10005;</span></div>
      ${opt.saveToggle ? '<label class="dv-check"><input type="checkbox" name="save" checked> Save it to my profile for next time</label>' : ''}
      <p class="dv-email-msg" role="status" hidden></p>
      <div class="dv-email-actions"><button type="button" class="dv-btn" data-g="cancel">Cancel</button><button type="button" class="dv-btn" data-g="clear">Clear</button><button type="button" class="dv-btn dv-primary" data-g="use">${esc(opt.useLabel || 'Use signature')}</button></div>
    </div>`;
    host.appendChild(dlg);
    const cv = dlg.querySelector('canvas'), ctx = cv.getContext('2d'), msg = dlg.querySelector('.dv-email-msg');
    const INK = '#10205c';
    const dpr = Math.min(global.devicePixelRatio || 1, 3);
    function size() {
      const r = cv.getBoundingClientRect();
      cv.width = Math.max(300, Math.round(r.width * dpr)); cv.height = Math.max(120, Math.round(r.height * dpr));
      ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.lineWidth = 2.8 * dpr; ctx.strokeStyle = INK; ctx.fillStyle = INK;
    }
    size();
    let drawing = false, last = null, mid = null, ink = false;
    const pos = (e) => { const r = cv.getBoundingClientRect(); return { x: (e.clientX - r.left) * cv.width / r.width, y: (e.clientY - r.top) * cv.height / r.height }; };
    cv.addEventListener('pointerdown', (e) => {
      e.preventDefault(); try { cv.setPointerCapture(e.pointerId); } catch (_) {}
      drawing = true; ink = true; last = mid = pos(e);
      ctx.beginPath(); ctx.arc(last.x, last.y, ctx.lineWidth / 2, 0, Math.PI * 2); ctx.fill();
      msg.hidden = true;
    });
    cv.addEventListener('pointermove', (e) => {
      if (!drawing) return;
      const p = pos(e), m = { x: (last.x + p.x) / 2, y: (last.y + p.y) / 2 };
      ctx.beginPath(); ctx.moveTo(mid.x, mid.y); ctx.quadraticCurveTo(last.x, last.y, m.x, m.y); ctx.stroke();
      last = p; mid = m;
    });
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((ev) => cv.addEventListener(ev, () => { drawing = false; }));

    function exportSig() {
      if (!ink) return null;
      const w = cv.width, h = cv.height, d = ctx.getImageData(0, 0, w, h).data;
      let x0 = w, y0 = h, x1 = -1, y1 = -1;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (d[(y * w + x) * 4 + 3] > 8) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      if (x1 < 0 || (x1 - x0 < 12 && y1 - y0 < 12)) return null;
      const pad = Math.round(6 * dpr);
      x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(w - 1, x1 + pad); y1 = Math.min(h - 1, y1 + pad);
      const cw = x1 - x0 + 1, ch = y1 - y0 + 1, k = Math.min(1, 560 / cw, 220 / ch);
      const out = document.createElement('canvas'); out.width = Math.max(1, Math.round(cw * k)); out.height = Math.max(1, Math.round(ch * k));
      const octx = out.getContext('2d'); octx.imageSmoothingQuality = 'high';
      octx.drawImage(cv, x0, y0, cw, ch, 0, 0, out.width, out.height);
      return { url: out.toDataURL('image/png'), w: out.width, h: out.height };
    }
    const say = (t, cls) => { msg.hidden = !t; msg.textContent = t || ''; msg.className = 'dv-email-msg ' + (cls || ''); };
    const onEsc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); finish(); } else trapTab(e, dlg); };
    function finish() { document.removeEventListener('keydown', onEsc, true); dlg.remove(); if (opener && opener.isConnected && opener.focus) { try { opener.focus(); } catch (_) {} } }
    document.addEventListener('keydown', onEsc, true);
    { const f0 = dlg.querySelector('[data-g=use-saved]') || dlg.querySelector('[data-g=use]'); if (f0) f0.focus(); }

    dlg.addEventListener('click', async (e) => {
      if (e.target === dlg) { finish(); return; }
      const b = e.target.closest('[data-g]'); if (!b) return;
      const g = b.dataset.g;
      if (g === 'cancel') finish();
      else if (g === 'clear') { ctx.clearRect(0, 0, cv.width, cv.height); ink = false; say(''); }
      else if (g === 'use-saved') { finish(); opt.onDone(ex, true); }
      else if (g === 'use') {
        const sig = exportSig();
        if (!sig) { say('Please draw your signature first.', 'err'); return; }
        const wantSave = opt.saveToggle ? dlg.querySelector('[name=save]').checked : true;
        let saved = false;
        if (wantSave) {
          b.disabled = true; say('Saving…');
          try { await MWAuth.api('/api/account/signature', { method: 'PUT', body: JSON.stringify({ png: sig.url, width: sig.w, height: sig.h }) }); saved = true; }
          catch (err) {
            b.disabled = false;
            if (!opt.saveToggle) { say(err.message || 'Could not save your signature.', 'err'); return; }
            console.warn('[docviewer] signature save failed:', err.message);
          }
        }
        finish(); opt.onDone(sig, saved);
      }
    });
  }

  // ---------------------------------------------------------------- company stamp
  const STAMP_COLORS = { blue: '#1f3fa8', black: '#1b1b1b', red: '#c0262d' };
  const STAMP_FONT = 'Arial, Helvetica, sans-serif';
  const stampCache = new Map();

  function fitLines(ctx, text, maxW, startPx, minPx, maxLines, weight) {
    for (let px = startPx; px >= minPx; px -= 2) {
      ctx.font = weight + ' ' + px + 'px ' + STAMP_FONT;
      const words = text.split(/\s+/).filter(Boolean), lines = [];
      let line = '';
      words.forEach((w) => {
        const t = line ? line + ' ' + w : w;
        if (ctx.measureText(t).width <= maxW || !line) line = t; else { lines.push(line); line = w; }
      });
      if (line) lines.push(line);
      if (lines.length <= maxLines && lines.every((l) => ctx.measureText(l).width <= maxW)) return { px, lines };
    }
    ctx.font = weight + ' ' + minPx + 'px ' + STAMP_FONT;
    return { px: minPx, lines: [text] };
  }
  function roundRectPath(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }
  function arcText(ctx, text, cx, cy, radius, centerAngle, top) {
    const widths = Array.from(text).map((ch) => ctx.measureText(ch).width);
    const total = widths.reduce((a, b) => a + b, 0) / radius;
    let acc = 0;
    Array.from(text).forEach((ch, i) => {
      const half = widths[i] / 2;
      const ang = top ? centerAngle - total / 2 + (acc + half) / radius : centerAngle + total / 2 - (acc + half) / radius;
      acc += widths[i];
      ctx.save();
      ctx.translate(cx + radius * Math.cos(ang), cy + radius * Math.sin(ang));
      ctx.rotate(top ? ang + Math.PI / 2 : ang - Math.PI / 2);
      ctx.fillText(ch, 0, 0);
      ctx.restore();
    });
  }
  function star(ctx, x, y, r) {
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const a = -Math.PI / 2 + (i * Math.PI) / 5, rr = i % 2 ? r * 0.42 : r;
      ctx.lineTo(x + rr * Math.cos(a), y + rr * Math.sin(a));
    }
    ctx.closePath(); ctx.fill();
  }

  /** Draws the stamp on a canvas. spec = { shape:'rect'|'round', color, name, date, details:[..] } */
  function renderStamp(spec) {
    const color = STAMP_COLORS[spec.color] || STAMP_COLORS.blue;
    const name = String(spec.name || '').trim().toUpperCase() || 'YOUR COMPANY';
    const details = (spec.details || []).filter(Boolean);
    const date = String(spec.date || '').toUpperCase();
    const mk = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };

    if (spec.shape === 'round') {
      const S = 900, c = mk(S, S), ctx = c.getContext('2d'), cx = S / 2, cy = S / 2;
      ctx.fillStyle = ctx.strokeStyle = color; ctx.globalAlpha = 0.93; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
      ctx.lineWidth = 16; ctx.beginPath(); ctx.arc(cx, cy, 430, 0, Math.PI * 2); ctx.stroke();
      ctx.lineWidth = 5; ctx.beginPath(); ctx.arc(cx, cy, 398, 0, Math.PI * 2); ctx.stroke();
      ctx.lineWidth = 4; ctx.beginPath(); ctx.arc(cx, cy, 262, 0, Math.PI * 2); ctx.stroke();
      // company name around the top
      const rTop = 322;
      let px = 76; ctx.font = '700 ' + px + 'px ' + STAMP_FONT;
      while (px > 34 && ctx.measureText(name).width / rTop > 4.1) { px -= 2; ctx.font = '700 ' + px + 'px ' + STAMP_FONT; }
      arcText(ctx, name, cx, cy, rTop, -Math.PI / 2, true);
      // first detail (e.g. registration no.) around the bottom
      const bottom = details[0] || '';
      if (bottom) {
        let bp = 48; ctx.font = '600 ' + bp + 'px ' + STAMP_FONT;
        while (bp > 26 && ctx.measureText(bottom).width / (rTop + 36) > 3.4) { bp -= 2; ctx.font = '600 ' + bp + 'px ' + STAMP_FONT; }
        arcText(ctx, bottom, cx, cy, rTop + bp * 0.72, Math.PI / 2, false);
      }
      // centre: date between two rules, other details above
      const sg = spec.sigKey && sigStore.get(spec.sigKey);
      const mid = sg ? [] : details.slice(1, 3);
      ctx.font = '700 62px ' + STAMP_FONT;
      const dW = Math.min(440, Math.max(260, ctx.measureText(date).width + 40));
      ctx.lineWidth = 5;
      ctx.beginPath(); ctx.moveTo(cx - dW / 2, cy - 44); ctx.lineTo(cx + dW / 2, cy - 44); ctx.moveTo(cx - dW / 2, cy + 44); ctx.lineTo(cx + dW / 2, cy + 44); ctx.stroke();
      if (date) { ctx.font = '700 ' + (ctx.measureText(date).width > 420 ? 46 : 62) + 'px ' + STAMP_FONT; ctx.fillText(date, cx, cy + 22); }
      mid.forEach((t, i) => {
        const fit = fitLines(ctx, t, 400, 34, 22, 1, '600');
        ctx.font = '600 ' + fit.px + 'px ' + STAMP_FONT;
        ctx.fillText(fit.lines[0], cx, mid.length === 1 ? cy - 70 : cy - 70 - (mid.length - 1 - i) * 42);
      });
      if (sg) drawSig(ctx, sg, cx, cy - 200, 330, 140);
      return c;
    }

    // rectangle
    const W = 1000, PAD = 62, maxW = W - PAD * 2 - 20;
    const tmp = mk(10, 10).getContext('2d');
    const nameFit = fitLines(tmp, name, maxW, 88, 44, 2, '800');
    const nameLH = nameFit.px * 1.14;
    const detFit = details.map((d) => fitLines(tmp, d, maxW, 36, 22, 1, '500'));
    const sgR = spec.sigKey && sigStore.get(spec.sigKey);
    let H = PAD + nameFit.lines.length * nameLH + 38 + (details.length ? 18 + details.length * 46 : 0) + (sgR ? 170 : 0) + (date ? 34 + 96 : 0) + PAD - 10;
    H = Math.max(H, 260);
    const c = mk(W, Math.round(H)), ctx = c.getContext('2d');
    ctx.fillStyle = ctx.strokeStyle = color; ctx.globalAlpha = 0.93; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
    ctx.lineWidth = 12; roundRectPath(ctx, 8, 8, W - 16, c.height - 16, 28); ctx.stroke();
    ctx.lineWidth = 4; roundRectPath(ctx, 30, 30, W - 60, c.height - 60, 16); ctx.stroke();
    let y = PAD + 14;
    ctx.font = '800 ' + nameFit.px + 'px ' + STAMP_FONT;
    nameFit.lines.forEach((ln) => { y += nameLH; ctx.fillText(ln, W / 2, y - nameFit.px * 0.18); });
    y += 20;
    if (details.length) {
      ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(PAD + 10, y); ctx.lineTo(W - PAD - 10, y); ctx.stroke();
      y += 14;
      detFit.forEach((f, i) => { ctx.font = '500 ' + f.px + 'px ' + STAMP_FONT; y += 46; ctx.fillText(f.lines[0], W / 2, y - 12); });
    }
    if (sgR) { drawSig(ctx, sgR, W / 2, y + 10, maxW * 0.7, 150); y += 170; }
    if (date) {
      y += 22;
      ctx.lineWidth = 4;
      ctx.beginPath(); ctx.moveTo(PAD + 120, y); ctx.lineTo(W - PAD - 120, y); ctx.stroke();
      ctx.font = '800 58px ' + STAMP_FONT; ctx.fillText(date, W / 2, y + 68);
      ctx.beginPath(); ctx.moveTo(PAD + 120, y + 88); ctx.lineTo(W - PAD - 120, y + 88); ctx.stroke();
    }
    return c;
  }
  function stampAspect(spec) { const c = renderStamp(spec); return c.height / c.width; }
  function stampUrl(spec) {
    const key = JSON.stringify(spec);
    if (!stampCache.has(key)) stampCache.set(key, renderStamp(spec).toDataURL('image/png'));
    return stampCache.get(key);
  }

  // ---------------------------------------------------------------- the viewer
  function open(opts) {
    const o = Object.assign({ editable: false }, opts || {});
    const editable = !!o.editable;
    const state = {
      pdf: null, bytes: null, pages: [], zoom: 1, scale: 1,
      items: [], fields: {}, defaultSize: 11, font: (function () { try { const f = localStorage.getItem('mw:font'); return f === 'hand1' || f === 'normal' ? f : 'hand2'; } catch (_) { return 'hand2'; } })(), mark: (function () { try { const m = localStorage.getItem('mw:mark'); return m === 'cross' || m === 'circle' ? m : 'tick'; } catch (_) { return 'tick'; } })(),
      tool: null, // 'text' | 'tick' | 'date' | {profile: 'value'}
      selected: null, lastFocus: null, dirty: false, user: null, profile: null,
      saveMode: 'server', closed: false,
      sigs: {}, sig: null, lastSig: null,
    };
    const prevOverflow = document.body.style.overflow;

    const root = document.createElement('div');
    root.className = 'dv' + (editable ? ' dv-edit' : '');
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-label', o.title || 'Document');
    root.innerHTML = `
      <header class="dv-bar">
        <button type="button" class="dv-btn dv-close" aria-label="Close document">&larr; <span>Close</span></button>
        <div class="dv-title"><strong>${esc(o.title || 'Document')}</strong>${o.tenderTitle ? `<span>${esc(o.tenderTitle)}</span>` : ''}</div>
        <div class="dv-zoom" role="group" aria-label="Zoom">
          <button type="button" class="dv-btn dv-ico" data-act="zoom-out" aria-label="Zoom out">−</button>
          <button type="button" class="dv-btn dv-ico" data-act="zoom-in" aria-label="Zoom in">+</button>
        </div>
        <div class="dv-actions"></div>
      </header>
      ${editable ? `<div class="dv-tools" role="toolbar" aria-label="Fill in tools">
        <button type="button" class="dv-tool" data-tool="text" title="Click on the page to type text">+ Text</button>
        <span class="dv-markwrap"><button type="button" class="dv-tool" data-tool="tick" aria-haspopup="menu" aria-expanded="false" title="Choose a tick, cross or circle, then click on the page">✓ Tick ▾</button><div class="dv-menu" data-menu="mark" role="menu" hidden><button type="button" role="menuitem" data-mark="tick">✓ Tick</button><button type="button" role="menuitem" data-mark="cross">✗ Cross</button><button type="button" role="menuitem" data-mark="circle">◯ Circle</button></div></span>
        <button type="button" class="dv-tool" data-tool="date" title="Click on the page to place today's date">Date</button>
        <button type="button" class="dv-tool" data-tool="stamp" title="Add your company stamp (name, date and details)">&#9635; Stamp</button>
        <button type="button" class="dv-tool" data-tool="sign" title="Sign with your finger or mouse">&#9998; Sign</button>
        <span class="dv-sep"></span>
        <button type="button" class="dv-btn dv-ico" data-act="size-down" aria-label="Smaller text" title="Smaller text">A−</button>
        <button type="button" class="dv-btn dv-ico" data-act="size-up" aria-label="Larger text" title="Larger text">A+</button>
        <span class="dv-sep"></span>
        <button type="button" class="dv-btn dv-ico" data-act="undo" aria-label="Undo" title="Undo (Ctrl+Z)" disabled>&#8630;</button>
        <button type="button" class="dv-btn dv-ico" data-act="redo" aria-label="Redo" title="Redo (Ctrl+Y)" disabled>&#8631;</button>
        <span class="dv-sep"></span>
        <button type="button" class="dv-btn" data-act="profile-toggle">Company details</button>
        <span class="dv-status" role="status" aria-live="polite"></span>
        <button type="button" class="dv-btn dv-retry" data-act="retry-save" hidden>Retry save</button>
        <button type="button" class="dv-btn dv-ico" data-act="help" aria-label="Show the quick tour" title="Quick tour">?</button>
      </div>` : ''}
      <div class="dv-hint" ${editable ? '' : 'hidden'}></div>
      <div class="dv-main">
        ${editable ? `<aside class="dv-profile" hidden><div class="dv-profile-head"><strong>Quick-fill from your company profile</strong><button type="button" class="dv-btn dv-ico" data-act="profile-toggle" aria-label="Close">×</button></div><p class="dv-profile-help">Tap a field on the page, then tap a value to fill it in. Or tap a value, then tap anywhere on the page to drop it there.</p><div class="dv-chips"></div></aside>` : ''}
        <div class="dv-scroll"><div class="dv-pages"><p class="dv-loading">Loading document…</p></div></div>
      </div>
      <div class="dv-fab" role="group" aria-label="Zoom"><button type="button" data-act="zoom-out" aria-label="Zoom out">&minus;</button><button type="button" data-act="zoom-fit" aria-label="Fit page to screen">Fit</button><button type="button" data-act="zoom-in" aria-label="Zoom in">+</button></div>
      <div class="dv-email" hidden>
        <form class="dv-email-card" novalidate>
          <h3>Email this document</h3>
          <label>Send to <input name="to" type="text" inputmode="email" autocomplete="email" placeholder="name@company.co.za (separate several with commas)" required /></label>
          <label>Subject <input name="subject" type="text" maxlength="200" /></label>
          <label>Message <textarea name="message" rows="4" maxlength="5000" placeholder="Add a short note (optional)"></textarea></label>
          <label class="dv-check"><input name="cc_me" type="checkbox" checked /> Send me a copy</label>
          <p class="dv-email-note">The filled-in PDF is attached. Replies go straight to you.</p>
          <p class="dv-email-msg" role="status" hidden></p>
          <div class="dv-own" hidden>
            <p class="dv-own-h">Open a new message in:</p>
            <div class="dv-own-links">
              <a class="dv-btn" data-own="gmail" target="_blank" rel="noopener">Gmail</a>
              <a class="dv-btn" data-own="outlook" target="_blank" rel="noopener">Outlook</a>
              <a class="dv-btn" data-own="mailto">Mail app</a>
            </div>
            <p class="dv-own-note">Websites can&rsquo;t attach files to Gmail or Outlook for you, so the PDF has to be added by hand. <button type="button" class="dv-linkbtn" data-act="own-download">Download the PDF</button> then drag it into the new message &mdash; or tap <b>Send email</b> above and we attach it for you.</p>
          </div>
          <div class="dv-email-actions">
            <button type="button" class="dv-btn" data-act="email-cancel">Cancel</button>
            <button type="button" class="dv-btn" data-act="email-own" title="Send it from Gmail, Outlook or your own email app">Use my own email</button>
            <button type="submit" class="dv-btn dv-primary">Send email</button>
          </div>
        </form>
      </div>`;
    document.body.appendChild(root);
    document.body.style.overflow = 'hidden';

    // Back closes the document and leaves you on the page you opened it from (same scroll spot, same tab).
    let histPushed = false;
    try { history.pushState(Object.assign({}, history.state, { mwdv: 1 }), '', location.href); histPushed = true; } catch (_) {}
    const onHistPop = () => { if (histPushed) { histPushed = false; close(); } };
    global.addEventListener('popstate', onHistPop);
    global.__mwDvOpen = (global.__mwDvOpen || 0) + 1;

    const $ = (s) => root.querySelector(s);
    const pagesEl = $('.dv-pages');
    const scrollEl = $('.dv-scroll');
    const actionsEl = $('.dv-actions');
    const hintEl = $('.dv-hint');
    const statusEl = $('.dv-status');

    // --- action buttons (top right)
    const btnDownload = document.createElement('button');
    btnDownload.type = 'button'; btnDownload.className = 'dv-btn'; btnDownload.dataset.act = 'download';
    btnDownload.innerHTML = editable ? '<span class="dv-l">Download PDF</span><span class="dv-s">Download</span>' : 'Download';
    btnDownload.disabled = true;
    // Review and Email were removed on purpose: Download is the one action when filling in.
    const btnReview = null, btnEmail = null;
    if (editable) btnDownload.classList.add('dv-primary');
    actionsEl.appendChild(btnDownload);
    if (!editable && o.onFill) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'dv-btn dv-primary'; b.dataset.act = 'fill';
      b.innerHTML = '<span class="dv-l">' + esc(o.fillLabel || 'Fill in document') + '</span><span class="dv-s">Fill in</span>';
      actionsEl.appendChild(b);
      if (o.guestHint) {
        // visitors who aren't signed in: a pulsing button and a speech bubble pointing at it
        b.classList.add('dv-pulse');
        const tip = document.createElement('div');
        tip.className = 'dv-funnel'; tip.setAttribute('role', 'status');
        tip.innerHTML = '<button type="button" class="dv-funnel-x" aria-label="Dismiss">&times;</button>' +
          '<strong>Your first document is free</strong>' +
          '<span>Sign in or register, then fill this one in, add your stamp and signature, attach your company documents and download it. No payment needed.</span>' +
          '<span class="dv-funnel-links"><a class="dv-btn dv-primary" href="' + esc(o.guestHint.loginUrl) + '">Sign in</a><a class="dv-btn" href="' + esc(o.guestHint.signupUrl) + '">Create account</a></span>';
        actionsEl.appendChild(tip);
        tip.querySelector('.dv-funnel-x').addEventListener('click', () => tip.remove());
        if (isPhone()) setTimeout(() => tip.remove(), 9000); // on a phone it steps aside by itself
        tip.querySelectorAll('a').forEach((a) => a.addEventListener('click', () => { try { o.guestHint.onGo && o.guestHint.onGo(); } catch (_) {} }));
        b.addEventListener('click', () => tip.remove());
      }
    }

    // ------------------------------------------------------------ persistence
    const localKey = () => 'mwdoc:' + (state.user ? state.user.id : 'anon') + ':' + o.ocid + ':' + o.url;
    function usedSigs() {
      const out = {};
      state.items.forEach((i) => { const k = i.type === 'signature' ? i.sigKey : (i.type === 'stamp' && i.spec && i.spec.sigKey); if (k && state.sigs[k]) out[k] = state.sigs[k]; });
      return out;
    }
    function snapshot() { return { v: 1, items: state.items, fields: state.fields, defaultSize: state.defaultSize, sigs: usedSigs(), review: state.review || {} }; }
    // Save states, exposed as root.dataset.saveState: saving | saved | local | unsynced | failed | dirty | idle
    //   saved    = the server confirmed it (we say when)
    //   local    = only on this device (the server could not be reached since the document was opened)
    //   unsynced = it was on the account before, but the newest changes have only reached this device so far
    //   failed   = could not be saved anywhere, or the server refused it (we say so; nothing is pretended)
    const hhmm = (t) => new Date(t).toLocaleTimeString('en-ZA', { hour: '2-digit', minute: '2-digit' });
    const retryBtn = () => $('.dv-retry');
    function setStatus(text, cls, st) {
      if (statusEl) { statusEl.textContent = text; statusEl.className = 'dv-status ' + (cls || ''); statusEl.title = state.lastSaved ? 'Last saved to your account at ' + hhmm(state.lastSaved) : (text ? 'Not saved to your account yet' : ''); }
      root.dataset.saveState = st || (text ? 'idle' : 'idle');
      const rb = retryBtn(); if (rb) rb.hidden = !(st === 'failed' || st === 'unsynced' || st === 'local');
    }
    let retryTimer = null, retryN = 0;
    function scheduleRetry() { clearTimeout(retryTimer); if (state.closed) return; const wait = Math.min(120000, 10000 * Math.pow(2, retryN++)); retryTimer = setTimeout(() => { if (state.dirty && !state.closed) saveNow(); }, wait); }
    function localCopy(snap) { try { localStorage.setItem(localKey(), JSON.stringify({ at: Date.now(), state: snap })); return true; } catch (_) { return false; } }

    async function saveNow() {
      if (!editable || !state.dirty) return;
      if (state.saving) { state.again = true; return; }            // never two saves at once; the second one runs right after
      state.saving = true; state.again = false;
      const rev = state.rev || 0, snap = snapshot();
      const localOk = localCopy(snap);
      setStatus('Saving…', '', 'saving');
      try {
        await MWAuth.api('/api/account/doc-edits', {
          method: 'PUT',
          body: JSON.stringify({ ocid: o.ocid, doc_url: o.url, doc_title: o.title, state: snap }),
        });
        state.saveMode = 'server'; state.lastSaved = Date.now(); retryN = 0; clearTimeout(retryTimer);
        if ((state.rev || 0) === rev) { state.dirty = false; setStatus('Saved to your account ✓ ' + hhmm(state.lastSaved), 'ok', 'saved'); }
        else { state.again = true; }                                  // you kept editing while it was saving: the newest changes go next
        if (!state.firstSaveTracked) { state.firstSaveTracked = true; track('pdf_saved'); }
      } catch (err) {
        const offline = !navigator.onLine || !(err && err.status);    // no status = the request never got an answer
        if (err && err.status === 402) {
          state.saveMode = 'local';
          setStatus('Go Pro to save more documents', 'warn', 'failed');
          if (global.MWBilling && !state.paywalled) { state.paywalled = true; MWBilling.openPaywall({ reason: 'doc', onUnlocked: () => { state.paywalled = false; state.dirty = true; saveNow(); }, onClose: () => { state.paywalled = false; } }); }
        } else if (!localOk) {
          setStatus('Could not save. Do not close this page.', 'err', 'failed'); scheduleRetry();
        } else if (state.lastSaved) {
          state.saveMode = 'local';
          setStatus((offline ? 'You are offline. ' : 'The server did not accept it. ') + 'Newest changes are on this device only (last saved to your account ' + hhmm(state.lastSaved) + ').', 'warn', 'unsynced'); scheduleRetry();
        } else {
          state.saveMode = 'local';
          setStatus((offline ? 'You are offline. ' : '') + 'Saved on this device only. Not on your account yet.', 'warn', 'local'); scheduleRetry();
        }
        console.warn('[docviewer] server save failed:', err && err.message);
      } finally {
        state.saving = false;
        if (state.again && state.dirty && !state.closed) saveSoon();
      }
    }
    const saveSoon = debounce(saveNow, 1200);
    function touch(skipHistory) { if (!editable) return; state.rev = (state.rev || 0) + 1; state.dirty = true; setStatus('Unsaved changes…', '', 'dirty'); saveSoon(); if (skipHistory !== true && !hist.restoring) histSoon(); }

    // ---- undo / redo: whole-document snapshots taken at the one place every change goes through (touch)
    //      Rapid typing counts as one step. While you are typing INSIDE a text box, Ctrl+Z is left to the browser (it undoes your typing);
    //      everywhere else Ctrl+Z / Ctrl+Y use this history. History lasts until the document is closed.
    const hist = { stack: [], idx: -1, timer: null, restoring: false };
    const histSnap = () => JSON.stringify({ items: state.items, fields: state.fields });
    function syncUndo() {
      const u = root.querySelector('[data-act=undo]'), r = root.querySelector('[data-act=redo]');
      if (u) u.disabled = !(hist.idx > 0 || hist.timer); if (r) r.disabled = !(hist.idx < hist.stack.length - 1);
    }
    function histReset() { clearTimeout(hist.timer); hist.timer = null; hist.stack = [histSnap()]; hist.idx = 0; syncUndo(); }
    function histCommit() {
      clearTimeout(hist.timer); hist.timer = null;
      if (hist.restoring) return;
      const snap = histSnap(); if (snap === hist.stack[hist.idx]) { syncUndo(); return; }
      hist.stack = hist.stack.slice(0, hist.idx + 1); hist.stack.push(snap);
      if (hist.stack.length > 101) hist.stack.shift();
      hist.idx = hist.stack.length - 1; syncUndo();
    }
    function histSoon() { clearTimeout(hist.timer); hist.timer = setTimeout(histCommit, 600); syncUndo(); }
    function histGo(dir) {
      histCommit();                                                   // make sure the latest change is a step before we move
      const to = hist.idx + dir; if (to < 0 || to >= hist.stack.length) return;
      hist.restoring = true;
      try {
        const snap = JSON.parse(hist.stack[to]);
        hist.idx = to; state.items = snap.items || []; state.fields = snap.fields || {};
        state.selected = null; state.lastFocus = null;
        state.pages.forEach((p) => { if (p.el) buildOverlay(p); });
        if (typeof syncFmt === 'function') syncFmt();
        touch(true); setStatus('Unsaved changes…', '', 'dirty');
        const ann = dir < 0 ? 'Undone' : 'Redone'; hintEl.textContent = ann + '. ' + (hist.idx > 0 ? 'Undo again to go back further.' : 'This is how the document was when you opened it.');
      } finally { hist.restoring = false; syncUndo(); }
    }

    async function loadSaved() {
      let saved = null;
      try {
        const r = await MWAuth.api('/api/account/doc-edits?ocid=' + encodeURIComponent(o.ocid) + '&doc_url=' + encodeURIComponent(o.url));
        if (r.items && r.items[0] && r.items[0].state) saved = r.items[0].state;
      } catch (err) { state.saveMode = 'local'; }
      if (!saved) {
        try { const l = JSON.parse(localStorage.getItem(localKey()) || 'null'); if (l && l.state) saved = l.state; } catch (_) {}
      }
      if (saved) {
        state.items = Array.isArray(saved.items) ? saved.items : [];
        state.fields = saved.fields && typeof saved.fields === 'object' ? saved.fields : {};
        if (saved.defaultSize) state.defaultSize = saved.defaultSize;
        if (saved.review && typeof saved.review === 'object') state.review = { supporting: !!saved.review.supporting, official: !!saved.review.official };
        if (saved.sigs && typeof saved.sigs === 'object') {
          await Promise.all(Object.entries(saved.sigs).map(async ([k, v]) => {
            if (v && typeof v.url === 'string' && v.url.startsWith('data:image/png')) { state.sigs[k] = v; await registerSig(v.url, v.w, v.h, k); }
          }));
        }
      }
    }
    async function loadAccountSig() {
      try {
        const r = await MWAuth.api('/api/account/signature');
        const sg = r.signature;
        if (sg && sg.png) {
          const key = await registerSig(sg.png, sg.width, sg.height);
          if (key) state.sig = { key, url: sg.png, w: sg.width || sigStore.get(key).w, h: sg.height || sigStore.get(key).h };
        }
      } catch (_) { /* no signature saved yet, or the table is missing */ }
    }

    // ------------------------------------------------------------ rendering
    const renderTasks = new Map();
    let observer = null;

    function fitScale() {
      const avail = Math.max(240, scrollEl.clientWidth - (scrollEl.clientWidth < 700 ? 16 : 48));
      const w1 = state.pages[0] ? state.pages[0].w : 595;
      return Math.min(avail, 1000) / w1 * state.zoom;
    }

    function layoutPages() {
      state.scale = fitScale();
      pagesEl.innerHTML = '';
      if (observer) observer.disconnect();
      renderTasks.forEach((t) => { try { t.cancel(); } catch (_) {} }); renderTasks.clear();
      observer = null;
      state.pages.forEach((p) => {
        const wrap = document.createElement('div');
        wrap.className = 'dv-page';
        wrap.dataset.page = p.n;
        wrap.style.width = Math.round(p.w * state.scale) + 'px';
        wrap.style.height = Math.round(p.h * state.scale) + 'px';
        wrap.innerHTML = '<canvas></canvas><div class="dv-ov"></div><span class="dv-pn">' + p.n + ' / ' + state.pages.length + '</span>';
        p.el = wrap; p.rendered = false; p.visible = false; p.renderEl = null; p.failed = false; p.tries = 0;
        pagesEl.appendChild(wrap);
        if (editable) buildOverlay(p);
        if (editable) wrap.addEventListener('pointerdown', (e) => onPagePointer(e, p));
      });
      sweepSoon(0);
    }

    // One page at a time on phones (several big canvases at once is what makes phones draw blank pages).
    const slots = { n: 0, q: [] };
    const maxSlots = () => (isPhone() ? 1 : 3);
    function acquire() { return new Promise((res) => { const go = () => { if (slots.n < maxSlots()) { slots.n++; res(); } else slots.q.push(go); }; go(); }); }
    function release() { slots.n--; const nx = slots.q.shift(); if (nx) nx(); }

    // ---- which pages are on (or near) the screen. Plain geometry, so it works even where IntersectionObserver does not.
    const margin = () => (isPhone() ? 500 : 900);
    function rel(p) {
      const sr = scrollEl.getBoundingClientRect(), r = p.el.getBoundingClientRect();
      return { near: r.bottom > sr.top - margin() && r.top < sr.bottom + margin(), far: r.bottom < sr.top - margin() * 2.2 || r.top > sr.bottom + margin() * 2.2, onScreen: r.bottom > sr.top && r.top < sr.bottom };
    }
    let sweepT = null;
    function sweepSoon(ms) { if (sweepT) return; sweepT = setTimeout(() => { sweepT = null; sweep(); }, ms == null ? 80 : ms); }
    function sweep() {
      if (state.closed || !state.pages || !scrollEl.isConnected) return;
      state.pages.forEach((p) => {
        if (!p.el || !p.el.isConnected) return;
        const r = rel(p);
        p.visible = r.near;
        if (r.near) {
          if (!p.rendered && !p.failed) renderPage(p.n);
          else if (p.rendered && r.onScreen && isPurged(p.el.querySelector('canvas'))) { p.rendered = false; renderPage(p.n); } // the phone threw the picture away to save memory
        } else if (r.far && p.rendered) unrenderPage(p.n);
      });
    }

    // ---- a tiny 24x32 copy of the page tells us if anything was drawn
    function sample(c) {
      try {
        const t = document.createElement('canvas'); t.width = 24; t.height = 32;
        const x = t.getContext('2d', { willReadFrequently: true });
        x.drawImage(c, 0, 0, 24, 32);
        const d = x.getImageData(0, 0, 24, 32).data;
        let ink = 0, clear = 0;
        for (let i = 0; i < d.length; i += 4) { if (d[i + 3] < 8) clear++; else if (d[i] < 252 || d[i + 1] < 252 || d[i + 2] < 252) ink++; }
        return { ink, clear, n: d.length / 4 };
      } catch (_) { return null; }
    }
    function isPurged(c) { if (!c || !c.width) return false; const s = sample(c); return !!s && s.clear > s.n * 0.95; }
    async function expectsContent(page) {
      try { const ol = await page.getOperatorList(); return ol.fnArray.length > 12; } catch (_) { return true; }
    }

    async function renderPage(n, attempt) {
      attempt = attempt || 0;
      const p = state.pages[n - 1];
      if (!p || p.rendered || p.failed) return;
      const el = p.el;
      if (p.renderEl === el) return; // already drawing this exact page element
      p.renderEl = el;
      let task = null, ok = false, failed = false, blank = false;
      await acquire();
      try {
        if (p.el !== el || !p.visible) return; // layout changed or scrolled far away while waiting
        const page = await state.pdf.getPage(n);
        const dpr = Math.min(global.devicePixelRatio || 1, 2);
        let rs = state.scale * dpr * Math.pow(0.7, attempt); // every retry draws a bit smaller
        const maxPx = isPhone() ? (attempt >= 2 ? 1.6e6 : 4e6) : 16e6; // phone browsers refuse (draw nothing for) very large canvases
        const v0 = page.getViewport({ scale: rs });
        if (v0.width * v0.height > maxPx) rs *= Math.sqrt(maxPx / (v0.width * v0.height));
        const vp = page.getViewport({ scale: rs });
        const canvas = el.querySelector('canvas');
        canvas.width = Math.floor(vp.width); canvas.height = Math.floor(vp.height);
        canvas.style.width = el.style.width; canvas.style.height = el.style.height;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('This browser would not give us a drawing surface');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height); // white paper first
        task = page.render({ canvasContext: ctx, viewport: vp, intent: attempt === 2 ? 'print' : 'display' });
        renderTasks.set(n, task);
        await task.promise;
        if (p.el === el) {
          // Did it really draw? A page that is entirely white although the PDF says it has content = a phone that failed silently.
          const sm = sample(canvas);
          if (sm && sm.ink === 0 && (sm.clear > 0 || await expectsContent(page))) blank = true;
          else { p.rendered = true; ok = true; }
        }
      } catch (err) {
        if (!(err && err.name === 'RenderingCancelledException')) { console.warn('[docviewer] render', n, err); failed = true; }
      } finally {
        release();
        if (renderTasks.get(n) === task) renderTasks.delete(n);
        if (p.renderEl === el) p.renderEl = null;
      }
      if (ok || p.el !== el) return;
      if (!p.visible || p.rendered) return; // scrolled away: it is drawn again when it comes back
      if (blank && attempt >= 1 && !state.compat && state.openPdf) { switchToCompat(); return; }
      if (blank || failed) {
        p.tries = (p.tries || 0) + 1;
        if (attempt < 3) { setTimeout(() => renderPage(n, attempt + 1), failed ? 250 : 50); return; }
        if (blank) { p.rendered = true; markTrouble(p); return; } // keep what we have; tell the person how to open it properly
        p.failed = true; markTrouble(p); return;
      }
      if (attempt < 4) setTimeout(() => renderPage(n, attempt + 1), 0); // cancelled by a quick scroll / zoom: draw again
    }
    function unrenderPage(n) {
      const p = state.pages[n - 1];
      if (!p) return;
      const t = renderTasks.get(n); if (t) { try { t.cancel(); } catch (_) {} }
      if (p.rendered) {
        const c = p.el.querySelector('canvas'); c.width = 0; c.height = 0; p.rendered = false;
      }
    }

    async function switchToCompat() {
      if (state.compat) return;
      state.compat = true;
      try {
        renderTasks.forEach((t) => { try { t.cancel(); } catch (_) {} }); renderTasks.clear();
        const old = state.pdf;
        state.pdf = await state.openPdf(true);
        try { old && old.destroy(); } catch (_) {}
        state.pages.forEach((q) => { q.rendered = false; q.failed = false; q.tries = 0; q.renderEl = null; const c = q.el && q.el.querySelector('canvas'); if (c) { c.width = 0; c.height = 0; } });
        sweepSoon(0);
      } catch (err) { console.warn('[docviewer] compatibility mode failed', err); }
    }

    // A page would not show: say so plainly and offer the phone's own PDF viewer (always works)
    function openNative() {
      if (!state.bytes) return;
      const url = URL.createObjectURL(new Blob([state.bytes], { type: 'application/pdf' }));
      const w = window.open(url, '_blank');
      if (!w) location.href = url;
      setTimeout(() => URL.revokeObjectURL(url), 120000);
    }
    function markTrouble(p) {
      if (!p.el || p.el.querySelector('.dv-pagefail')) return;
      const d = document.createElement('div');
      d.className = 'dv-pagefail';
      d.innerHTML = '<span>This page may not be showing properly here.</span><button type="button" class="dv-btn small">Open in viewer</button>';
      d.querySelector('button').addEventListener('click', openNative);
      p.el.appendChild(d);
      if (!scrollEl.querySelector('.dv-banner')) {
        const b = document.createElement('div');
        b.className = 'dv-banner';
        b.innerHTML = '<span>Some pages look blank? Open this document in your phone’s own PDF viewer.</span><button type="button" class="dv-btn dv-primary small">Open in viewer</button>';
        b.querySelector('button').addEventListener('click', openNative);
        scrollEl.insertBefore(b, scrollEl.firstChild);
      }
    }
    // keep the screen honest while scrolling and in the background (some phones drop canvases without telling us)
    scrollEl.addEventListener('scroll', () => { sweepSoon(60); }, { passive: true });
    const watchdog = setInterval(() => sweepSoon(0), 1500);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) sweepSoon(100); });


    // Handwriting: tender forms are traditionally filled in by hand, so text boxes use Finger Paint (a human-looking hand).
    // Three choices. Handwriting 1 = Indie Flower, Handwriting 2 = Finger Paint (the default), Normal = a plain professional font.
    // 'scale' keeps boxes about the same size across fonts (Finger Paint is wide and chunky, Indie Flower is small).
    const FONTS = {
      hand1: { label: 'Handwriting 1', css: "'Indie Flower', 'Segoe Print', 'Bradley Hand', 'Comic Sans MS', cursive", scale: 1.12, lh: 1.25, raster: true },
      hand2: { label: 'Handwriting 2', css: "'Finger Paint', 'Segoe Print', 'Bradley Hand', 'Comic Sans MS', cursive", scale: 0.9, lh: 1.25, raster: true },
      normal: { label: 'Normal', css: 'Helvetica, Arial, sans-serif', scale: 1, lh: 1.2, raster: false },
    };
    const fontOf = (it) => FONTS[(it && it.font) || 'hand2'] || FONTS.hand2;
    const INK_DEFAULT = '#0a0a20';
    const inkOf = (it) => (it && /^#[0-9a-f]{6}$/i.test(it.color || '') ? it.color : INK_DEFAULT);
    function applyTextStyle(it, ta, scale) {
      const F = fontOf(it);
      ta.style.fontFamily = F.css; ta.style.lineHeight = String(F.lh);
      ta.style.fontSize = it.size * F.scale * scale + 'px';
      ta.style.fontWeight = it.bold ? '700' : '400'; ta.style.fontStyle = it.italic ? 'italic' : 'normal';
      ta.style.textDecoration = it.underline ? 'underline' : 'none'; ta.style.color = inkOf(it);
    }
    const INK = '#0a0a20';
    function handFontReady() {
      try {
        if (!document.getElementById('mw-hand-font')) {
          const l = document.createElement('link'); l.id = 'mw-hand-font'; l.rel = 'stylesheet'; l.href = 'https://fonts.googleapis.com/css2?family=Finger+Paint&family=Indie+Flower&display=swap';
          document.head.appendChild(l);
        }
        const wait = document.fonts && document.fonts.load ? Promise.all([document.fonts.load('20px "Finger Paint"', 'ABCabc0123'), document.fonts.load('20px "Indie Flower"', 'ABCabc0123')]) : Promise.resolve();
        return Promise.race([wait, new Promise((r) => setTimeout(r, 4000))]).catch(() => {});
      } catch (_) { return Promise.resolve(); }
    }
    if (editable) handFontReady();

    // The line breaks the person sees in the text box, measured from the browser itself.
    function screenLines(ta, text) {
      try {
        const cs = getComputedStyle(ta), m = document.createElement('div');
        m.style.cssText = 'position:fixed;left:-9999px;top:0;visibility:hidden;white-space:pre-wrap;overflow-wrap:break-word;word-break:normal;box-sizing:content-box;margin:0;padding:0;border:0;';
        m.style.width = (ta.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)) + 'px';
        m.style.font = cs.font; m.style.letterSpacing = cs.letterSpacing;
        m.textContent = text; document.body.appendChild(m);
        const node = m.firstChild, out = []; let cur = '', last = null;
        for (let i = 0; i < text.length; i++) {
          if (text[i] === '\n') { out.push(cur); cur = ''; last = null; continue; }
          const r = document.createRange(); r.setStart(node, i); r.setEnd(node, i + 1);
          const rc = r.getClientRects(), top = rc.length ? Math.round(rc[0].top) : last;
          if (last !== null && top !== null && top > last + 2) { out.push(cur); cur = ''; }
          cur += text[i]; if (top !== null) last = top;
        }
        out.push(cur); m.remove();
        return out;
      } catch (_) { return null; }
    }

    // A transparent picture of the text box's lines, at 4x for sharp printing. Uses the same font stack as the screen, so it always matches.
    async function handTextImage(it, ta, lines) {
      const F = fontOf(it), S = 4, fs = it.size * F.scale, lh = fs * F.lh, padX = 3, padY = 2;
      const heightPt = padY * 2 + lh * lines.length;
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.ceil(it.w * S)); c.height = Math.max(1, Math.ceil(heightPt * S));
      if (c.width * c.height > 40e6) return null;
      const ctx = c.getContext('2d'); if (!ctx) return null;
      ctx.scale(S, S);
      ctx.font = (it.italic ? 'italic ' : '') + (it.bold ? 'bold ' : '') + fs + 'px ' + (getComputedStyle(ta).fontFamily || 'cursive');
      ctx.fillStyle = inkOf(it); ctx.strokeStyle = inkOf(it); ctx.lineWidth = Math.max(0.6, fs * 0.06); ctx.textBaseline = 'alphabetic';
      const m = ctx.measureText('Mg');
      const asc = m.fontBoundingBoxAscent != null ? m.fontBoundingBoxAscent : fs * 0.82, desc = m.fontBoundingBoxDescent != null ? m.fontBoundingBoxDescent : fs * 0.25;
      const base = (lh - (asc + desc)) / 2 + asc; // how a browser centres a line of text in its line box
      lines.forEach((ln, k) => {
        const t = ln.replace(/\s+$/, ''); if (!t) return;
        const y = padY + k * lh + base;
        ctx.fillText(t, padX, y);
        if (it.underline) { const w = ctx.measureText(t).width, uy = y + fs * 0.12; ctx.beginPath(); ctx.moveTo(padX, uy); ctx.lineTo(padX + w, uy); ctx.stroke(); }
      });
      const blob = await new Promise((res) => c.toBlob(res, 'image/png'));
      if (!blob) return null;
      return { bytes: new Uint8Array(await blob.arrayBuffer()), heightPt };
    }

    // ------------------------------------------------------------ marks: tick, cross, hand-drawn circle
    const MARK_LABEL = { tick: '✓ Tick', cross: '✗ Cross', circle: '◯ Circle' };
    function rng(seed) { let a = (seed >>> 0) || 1; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
    // A circle drawn like a person would: one pen stroke, a little wobble, the end overshoots the start, pressure changes the line.
    // Returns line segments in the item's own page units (0..w, 0..h).
    function circleSegments(it) {
      const r = rng(it.seed || 7), w = it.w, h = it.h;
      const th = Math.max(1.2, Math.min(2.8, Math.min(w, h) * 0.06)); // pen thickness
      const padX = th * 1.2 + 1, padY = th * 1.2 + 1;
      const cx = w / 2 + (r() - 0.5) * w * 0.02, cy = h / 2 + (r() - 0.5) * h * 0.03;
      const rx = Math.max(4, w / 2 - padX), ry = Math.max(4, h / 2 - padY);
      const cw = r() < 0.7 ? -1 : 1;                    // most people circle anticlockwise
      const start = -2.1 + (r() - 0.5) * 0.9;           // pen lands near the top left
      const turns = 1.08 + r() * 0.1;                   // overshoot so the ends cross
      const open = (r() < 0.5 ? -1 : 1) * (0.05 + r() * 0.06); // the loop does not close exactly
      const k1 = 2 + Math.floor(r() * 2), k2 = 3 + Math.floor(r() * 3), p1 = r() * 6.28, p2 = r() * 6.28, a1 = 0.025 + r() * 0.03, a2 = 0.012 + r() * 0.02;
      const n = Math.max(40, Math.min(110, Math.round(Math.PI * (rx + ry) * 0.9 / 2.2)));
      const pts = [];
      for (let i = 0; i <= n; i++) {
        const t = i / n, a = start + cw * t * turns * 2 * Math.PI;
        const wob = 1 + a1 * Math.sin(a * k1 + p1) + a2 * Math.sin(a * k2 + p2) + open * t;
        const x = cx + rx * wob * Math.cos(a), y = cy + ry * wob * Math.sin(a);
        const press = (0.62 + 0.38 * Math.sin(Math.PI * Math.min(1, t * 1.05))) * (0.93 + r() * 0.14);
        pts.push({ x: Math.max(th / 2, Math.min(w - th / 2, x)), y: Math.max(th / 2, Math.min(h - th / 2, y)), w: th * press });
      }
      const segs = [];
      for (let i = 1; i < pts.length; i++) segs.push({ x1: pts[i - 1].x, y1: pts[i - 1].y, x2: pts[i].x, y2: pts[i].y, w: (pts[i - 1].w + pts[i].w) / 2 });
      return segs;
    }
    function markSvg(it) {
      const kind = it.mark || 'tick';
      if (kind === 'circle') {
        const lines = circleSegments(it).map((s) => '<line x1="' + s.x1.toFixed(2) + '" y1="' + s.y1.toFixed(2) + '" x2="' + s.x2.toFixed(2) + '" y2="' + s.y2.toFixed(2) + '" stroke-width="' + s.w.toFixed(2) + '"/>').join('');
        return '<svg viewBox="0 0 ' + it.w.toFixed(1) + ' ' + it.h.toFixed(1) + '" preserveAspectRatio="none" stroke="currentColor" stroke-linecap="round" fill="none">' + lines + '</svg>';
      }
      if (kind === 'cross') return '<svg viewBox="0 0 1 1" preserveAspectRatio="none"><path d="M0.2 0.2 L0.8 0.8 M0.8 0.2 L0.2 0.8" fill="none" stroke="currentColor" stroke-width="0.12" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      return '<svg viewBox="0 0 1 1" preserveAspectRatio="none"><path d="M0.15 0.55 L0.4 0.8 L0.85 0.2" fill="none" stroke="currentColor" stroke-width="0.12" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    }
    function drawMark(wrap, it) { const old = wrap.querySelector('svg'); if (old) old.remove(); wrap.insertAdjacentHTML('afterbegin', markSvg(it)); }
    function markDims(kind, size) { return kind === 'circle' ? { w: size * 5.2, h: size * 2.8 } : { w: size * 1.5, h: size * 1.5 }; }

    // ------------------------------------------------------------ overlay (edit mode)
    function buildOverlay(p) {
      const ov = p.el.querySelector('.dv-ov');
      ov.innerHTML = '';
      const s = state.scale;
      // existing PDF form fields
      (p.widgets || []).forEach((wd) => {
        const [x1, y1, x2, y2] = wd.vp;
        const left = Math.min(x1, x2) * s, top = Math.min(y1, y2) * s;
        const w = Math.abs(x2 - x1) * s, h = Math.abs(y2 - y1) * s;
        let el;
        if (wd.kind === 'text') {
          el = wd.multi ? document.createElement('textarea') : document.createElement('input');
          if (!wd.multi) el.type = 'text';
          el.value = state.fields[wd.name] != null ? state.fields[wd.name] : (wd.value || '');
          el.style.fontSize = Math.max(9, Math.min(h * 0.62, 16 * s)) + 'px';
          el.addEventListener('input', () => { state.fields[wd.name] = el.value; touch(); });
        } else if (wd.kind === 'check' || wd.kind === 'radio') {
          el = document.createElement('button');
          el.type = 'button';
          const on = () => (wd.kind === 'radio' ? state.fields[wd.name] === wd.exportValue : !!state.fields[wd.name]);
          const paint = () => { el.classList.toggle('on', on()); el.textContent = on() ? '✓' : ''; };
          paint();
          el.addEventListener('click', () => {
            if (wd.kind === 'radio') { state.fields[wd.name] = wd.exportValue; p.el.querySelectorAll('.dv-w[data-radio="' + CSS.escape(wd.name) + '"]').forEach((b) => b.dispatchEvent(new Event('repaint'))); }
            else state.fields[wd.name] = !on();
            paint(); touch();
          });
          el.addEventListener('repaint', paint);
          if (wd.kind === 'radio') el.dataset.radio = wd.name;
        } else if (wd.kind === 'choice') {
          el = document.createElement('select');
          el.innerHTML = '<option value=""></option>' + (wd.options || []).map((op) => `<option value="${esc(op.value)}">${esc(op.label)}</option>`).join('');
          el.value = state.fields[wd.name] != null ? state.fields[wd.name] : (wd.value || '');
          el.addEventListener('change', () => { state.fields[wd.name] = el.value; touch(); });
        }
        if (!el) return;
        el.className = 'dv-w dv-w-' + wd.kind;
        el.title = wd.label || wd.name || '';
        Object.assign(el.style, { left: left + 'px', top: top + 'px', width: w + 'px', height: h + 'px' });
        el.addEventListener('focus', () => { state.lastFocus = el; });
        ov.appendChild(el);
      });
      // free items
      state.items.filter((it) => it.page === p.n).forEach((it) => ov.appendChild(makeItemEl(it)));
    }

    // Corner handle for stamps and signatures: drag to make them bigger or smaller, proportions stay the same.
    function makeScaleGrip(it, place, label) {
      const grip = document.createElement('span');
      grip.className = 'dv-grip'; grip.title = 'Drag the corner to resize'; grip.setAttribute('aria-label', label);
      grip.addEventListener('pointerdown', (e) => {
        e.preventDefault(); e.stopPropagation(); select(it.id);
        const sx = e.clientX, sy = e.clientY, ow = it.w, oh = it.h, ratio = oh / ow, p = state.pages[it.page - 1];
        const move = (ev) => {
          const dx = (ev.clientX - sx) / state.scale, dy = (ev.clientY - sy) / state.scale;
          let w = ow + (dx + dy / ratio) / 2;
          const maxW = Math.max(30, Math.min(p.w - it.x, (p.h - it.y) / ratio));
          w = Math.max(30, Math.min(maxW, w));
          it.w = w; it.h = w * ratio;
          place();
        };
        const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', up); touch(); };
        addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', up);
      });
      return grip;
    }

    function makeItemEl(it) {
      const s = state.scale;
      const wrap = document.createElement('div');
      wrap.className = 'dv-item dv-item-' + it.type;
      wrap.dataset.id = it.id;
      const place = () => {
        wrap.style.left = it.x * state.scale + 'px'; wrap.style.top = it.y * state.scale + 'px';
        wrap.style.width = it.w * state.scale + 'px'; wrap.style.height = it.h * state.scale + 'px';
      };
      place();
      const handle = document.createElement('span');
      handle.className = 'dv-handle'; handle.title = 'Drag to move'; handle.textContent = '⠿';
      const del = document.createElement('button');
      del.type = 'button'; del.className = 'dv-x'; del.setAttribute('aria-label', 'Delete'); del.textContent = '×';
      del.addEventListener('click', (e) => { e.stopPropagation(); removeItem(it.id); });
      const dup = document.createElement('button');
      dup.type = 'button'; dup.className = 'dv-dup'; dup.title = 'Duplicate (Ctrl+D)'; dup.setAttribute('aria-label', 'Duplicate'); dup.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/></svg>';
      dup.addEventListener('pointerdown', (e) => e.preventDefault());
      dup.addEventListener('click', (e) => { e.stopPropagation(); duplicateItem(it.id); });
      wrap.appendChild(handle); wrap.appendChild(dup); wrap.appendChild(del);

      if (it.type === 'tick') {
        drawMark(wrap, it);
        if (it.mark === 'circle') {
          const grip = document.createElement('span');
          grip.className = 'dv-grip'; grip.title = 'Drag to resize the circle'; grip.setAttribute('aria-label', 'Resize circle');
          grip.addEventListener('pointerdown', (e) => {
            e.preventDefault(); e.stopPropagation(); select(it.id);
            const sx = e.clientX, sy = e.clientY, ow = it.w, oh = it.h, p = state.pages[it.page - 1];
            const move = (ev) => {
              it.w = Math.max(20, Math.min(p.w - it.x, ow + (ev.clientX - sx) / state.scale));
              it.h = Math.max(14, Math.min(p.h - it.y, oh + (ev.clientY - sy) / state.scale));
              place(); drawMark(wrap, it);
            };
            const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', up); touch(); };
            addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', up);
          });
          wrap.appendChild(grip);
        }
        wrap.tabIndex = 0;
      } else if (it.type === 'stamp') {
        const img = document.createElement('img');
        img.src = stampUrl(it.spec); img.alt = 'Company stamp'; img.draggable = false;
        wrap.insertBefore(img, wrap.firstChild);
        wrap.tabIndex = 0;
        wrap.appendChild(makeScaleGrip(it, place, 'Resize stamp'));
      } else if (it.type === 'signature') {
        const sg = sigStore.get(it.sigKey) || state.sigs[it.sigKey];
        const img = document.createElement('img');
        if (sg) img.src = sg.url;
        img.alt = 'Your signature'; img.draggable = false;
        wrap.insertBefore(img, wrap.firstChild);
        wrap.tabIndex = 0;
        wrap.appendChild(makeScaleGrip(it, place, 'Resize signature'));
      } else {
        const ta = document.createElement('textarea');
        ta.value = it.text || '';
        ta.spellcheck = false;
        applyTextStyle(it, ta, s);
        ta.setAttribute('aria-label', 'Text box');
        ta.addEventListener('input', () => {
          it.text = ta.value;
          if (ta.scrollHeight > ta.clientHeight + 1) { it.h = Math.ceil(ta.scrollHeight / state.scale) + 2; wrap.style.height = it.h * state.scale + 'px'; }
          touch();
        });
        ta.addEventListener('focus', () => { state.lastFocus = ta; });
        wrap.insertBefore(ta, wrap.firstChild);
        wrap._ta = ta;
        // corner handle: drag to make the box wider / narrower / taller / shorter. The model (and so the PDF) follows.
        const grip = document.createElement('span');
        grip.className = 'dv-grip'; grip.title = 'Drag to resize the box'; grip.setAttribute('aria-label', 'Resize text box');
        grip.addEventListener('pointerdown', (e) => {
          e.preventDefault(); e.stopPropagation(); select(it.id);
          const sx = e.clientX, sy = e.clientY, ow = it.w, oh = it.h;
          const move = (ev) => {
            it.w = Math.max(24, ow + (ev.clientX - sx) / state.scale);
            it.h = Math.max(it.size * 1.3, oh + (ev.clientY - sy) / state.scale);
            place();
          };
          const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', up); touch(); };
          addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', up);
        });
        wrap.appendChild(grip);
      }
      wrap.addEventListener('focusin', () => { select(it.id); if (isPhone()) setTimeout(() => { try { wrap.scrollIntoView({ block: 'center', inline: 'nearest' }); } catch (_) {} }, 320); });
      wrap.addEventListener('pointerdown', () => select(it.id));
      wrap._it = it; wrap._place = place;

      // drag by handle
      const startDrag = (e) => {
        e.preventDefault(); e.stopPropagation();
        select(it.id);
        let moved = false;
        const sx = e.clientX, sy = e.clientY, ox = it.x, oy = it.y;
        const p = state.pages[it.page - 1];
        const move = (ev) => {
          if (Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) > 3) moved = true;
          const kx = Math.min(28, it.w), ky = Math.min(20, it.h);
          it.x = Math.max(kx - it.w, Math.min(p.w - kx, ox + (ev.clientX - sx) / state.scale));
          it.y = Math.max(ky - it.h, Math.min(p.h - ky, oy + (ev.clientY - sy) / state.scale));
          place();
        };
        const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', up); if (moved) touch(); };
        addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', up);
      };
      handle.addEventListener('pointerdown', startDrag);
      // ticks, stamps and signatures have no text to edit, so the whole thing can be dragged (easier with a finger)
      if (it.type !== 'text') wrap.addEventListener('pointerdown', (e) => { if (!e.target.closest('.dv-x, .dv-handle, .dv-grip')) startDrag(e); });
      return wrap;
    }

    // Only the box you are working on is highlighted. Everything else looks like the finished page.
    function select(id) {
      state.selected = id;
      root.querySelectorAll('.dv-item.sel').forEach((e) => e.classList.remove('sel'));
      const el = root.querySelector('.dv-item[data-id="' + id + '"]');
      if (el) el.classList.add('sel');
      syncFmt();
    }
    function deselect(keepFocus) {
      state.selected = null;
      syncFmt();
      state.lastFocus = null;
      root.querySelectorAll('.dv-item.sel').forEach((e) => e.classList.remove('sel'));
      const a = document.activeElement;
      if (!keepFocus && a && root.contains(a) && a.matches('textarea, input, select')) a.blur();
      // a text box that was never typed into is just clutter: drop it
      const empties = state.items.filter((i) => i.type === 'text' && !String(i.text || '').trim());
      empties.forEach((i) => removeItem(i.id));
    }
    function removeItem(id) {
      state.items = state.items.filter((i) => i.id !== id);
      const el = root.querySelector('.dv-item[data-id="' + id + '"]'); if (el) el.remove();
      if (state.selected === id) state.selected = null;
      touch();
    }

    function addItem(type, p, x, y, text, spec, sigKey) {
      const size = state.defaultSize;
      const it = { id: uid(), type, page: p.n, x, y, size, text: text || '' };
      if (type === 'text') it.font = state.font;
      if (type === 'signature') {
        const sg = state.sigs[sigKey]; it.sigKey = sigKey; it.w = 140; it.h = it.w * (sg ? sg.h / sg.w : 0.4);
      } else if (type === 'stamp') {
        it.spec = spec; it.w = spec.shape === 'round' ? 130 : 190; it.h = it.w * stampAspect(spec);
      } else if (type === 'tick') { it.mark = state.mark; it.seed = Math.floor(Math.random() * 1e9); const dm = markDims(it.mark, size); it.w = dm.w; it.h = dm.h; }
      else {
        const textW = text ? Math.min(p.w - 20, Math.max(80, text.length * size * 0.55 + 12)) : 150;
        it.w = textW; { const F = fontOf(it); it.h = Math.ceil(size * F.scale * F.lh * (text && text.includes('\n') ? text.split('\n').length : 1)) + 4; }
      }
      // keep inside the page
      { const kx = Math.min(28, it.w), ky = Math.min(20, it.h); it.x = Math.max(kx - it.w, Math.min(p.w - kx, x)); it.y = Math.max(ky - it.h, Math.min(p.h - ky, y)); }
      state.items.push(it);
      const el = makeItemEl(it);
      p.el.querySelector('.dv-ov').appendChild(el);
      select(it.id);
      if (el._ta && !text) el._ta.focus(); // only an empty box needs the keyboard; pre-filled ones stay put
      touch();
      return it;
    }

    // A copy right next to the original: same size, font, text and look, nudged down and right and selected, like Canva.
    function duplicateItem(id) {
      const src = state.items.find((x) => x.id === id);
      if (!src) return null;
      const p = state.pages[src.page - 1]; if (!p) return null;
      const c = JSON.parse(JSON.stringify(src));
      c.id = uid(); c.x = src.x + 14; c.y = src.y + 14;
      const kx = Math.min(28, c.w), ky = Math.min(20, c.h);
      c.x = Math.max(kx - c.w, Math.min(p.w - kx, c.x)); c.y = Math.max(ky - c.h, Math.min(p.h - ky, c.y));
      state.items.push(c);
      const el = makeItemEl(c);
      p.el.querySelector('.dv-ov').appendChild(el);
      select(c.id); touch();
      return c;
    }

    function setTool(t) {
      state.tool = t;
      const tn = typeof t === 'string' ? t : t && t.stamp ? 'stamp' : t && t.sign ? 'sign' : null;
      root.querySelectorAll('.dv-tool').forEach((b) => b.classList.toggle('on', !!tn && b.dataset.tool === tn));
      root.classList.toggle('dv-placing', !!t);
      hintEl.textContent = !t ? defaultHint()
        : (typeof t === 'object' && t.stamp) ? 'Tap on the page where the stamp should go.'
        : (typeof t === 'object' && t.sign) ? 'Tap on the page where your signature should go.'
        : typeof t === 'object' ? 'Now tap on the page where “' + truncate(t.value, 40) + '” should go.'
          : t === 'text' ? 'Tap on the page where you want to type.' : t === 'tick' ? (state.mark === 'circle' ? 'Tap on the page where the circle should go. Drag its corner to make it bigger.' : state.mark === 'cross' ? 'Tap on the page where the cross should go.' : 'Tap on the page where the tick should go.') : 'Tap on the page where the date should go.';
    }
    const truncate = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
    function defaultHint() {
      return 'Tap a form field to type in it, or use + Text, ✓ Tick and Date to write anywhere on the page.';
    }

    function onPagePointer(e, p) {
      if (!state.tool) {
        // clicking anywhere that isn't a box: un-highlight the one you were working on
        if (!e.target.closest('.dv-item') && state.selected) deselect(!!e.target.closest('.dv-w'));
        return;
      }
      if (e.target.closest('.dv-item, .dv-w')) return;
      if (typeof pinch !== 'undefined' && pinch) return;
      if (e.pointerType === 'touch') {
        // a finger: place on release, and only if it was a tap (not a scroll or pinch)
        const sx = e.clientX, sy = e.clientY;
        const clean = () => { p.el.removeEventListener('pointerup', up); p.el.removeEventListener('pointercancel', clean); };
        const up = (ev) => { clean(); if (state.tool && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 12) placeAt(p, ev.clientX, ev.clientY); };
        p.el.addEventListener('pointerup', up); p.el.addEventListener('pointercancel', clean);
        return;
      }
      placeAt(p, e.clientX, e.clientY);
      e.preventDefault();
    }
    function placeAt(p, cx, cy) {
      const r = p.el.getBoundingClientRect();
      const x = (cx - r.left) / state.scale, y = (cy - r.top) / state.scale;
      const t = state.tool;
      if (t === 'stamp' || (typeof t === 'object' && t.stamp)) {
        const spec = (typeof t === 'object' && t.stamp) || state.stampSpec;
        const w = spec.shape === 'round' ? 130 : 190;
        addItem('stamp', p, x - w / 2, y - (w * stampAspect(spec)) / 2, '', spec);
      }
      else if (typeof t === 'object' && t.sign) {
        const sg = state.sigs[t.sign], w = 140, h = w * (sg ? sg.h / sg.w : 0.4);
        addItem('signature', p, x - w / 2, y - h / 2, '', null, t.sign);
      }
      else if (t === 'tick') { const dm = markDims(state.mark, state.defaultSize); addItem('tick', p, x - dm.w / 2, y - dm.h / 2); }
      else if (t === 'date') addItem('text', p, x, y - 8, todayText());
      else if (t === 'text') addItem('text', p, x, y - 8);
      else if (typeof t === 'object' && t.value != null) addItem('text', p, x, y - 8, t.value);
      setTool(null);
    }

    // ------------------------------------------------------------ profile chips
    async function loadProfileChips() {
      const box = $('.dv-chips');
      if (!box) return;
      let prof = null, email = '';
      try { const r = await MWAuth.api('/api/account/profile'); prof = r.profile || {}; email = r.email || ''; } catch (_) { prof = {}; }
      const bank = prof.banking || {};
      const addr = [prof.address_line1, prof.address_line2, prof.city, prof.province, prof.postal_code].filter(Boolean).join(', ');
      const chips = [
        ['Registered name', prof.registered_name], ['Trading name', prof.trading_name],
        ['Registration no.', prof.cipc_number], ['CSD no. (MAAA)', prof.csd_number], ['Tax number', prof.tax_number], ['VAT number', prof.vat_number],
        ['Address', addr], ['Phone', prof.contact_phone], ['Email', prof.contact_email || email],
        ['B-BBEE level', prof.bbbee_level ? 'Level ' + prof.bbbee_level : ''],
        ['CIDB grade', prof.cidb_grade], ['CIDB number', prof.cidb_number],
        ['Bank', bank.bank], ['Account no.', bank.account], ['Branch code', bank.branch],
        ['Today’s date', todayText()],
      ].filter(([, v]) => v && String(v).trim());
      const mine = Array.isArray(prof.quick_fills) ? prof.quick_fills : [];
      state.profile = prof;
      if (chips.length <= 1 && !mine.length) {
        box.innerHTML = '<p class="dv-profile-help">No company details saved yet. Add them in <strong>Company profile</strong> on your dashboard and they will appear here.</p>';
      } else box.innerHTML = '';
      chips.forEach(([label, value]) => {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'dv-chip';
        b.innerHTML = `<span>${esc(label)}</span><b>${esc(truncate(String(value), 60))}</b>`;
        // pointerdown + preventDefault keeps focus on the field the user tapped
        b.addEventListener('pointerdown', (e) => e.preventDefault());
        b.addEventListener('click', () => useValue(String(value)));
        box.appendChild(b);
      });
      // the person's own quick-fill items: kept for good, with a small x to remove
      mine.forEach((it) => {
        const wrap = document.createElement('div'); wrap.className = 'dv-chipwrap';
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'dv-chip';
        b.innerHTML = `<span>${esc(it.label)}</span><b>${esc(truncate(String(it.value), 60))}</b>`;
        b.addEventListener('pointerdown', (e) => e.preventDefault());
        b.addEventListener('click', () => useValue(String(it.value)));
        const x = document.createElement('button');
        x.type = 'button'; x.className = 'dv-chip-x'; x.setAttribute('aria-label', 'Remove ' + it.label); x.textContent = '×';
        x.addEventListener('click', async () => { if (await saveQuickFills(mine.filter((m) => m.id !== it.id))) loadProfileChips(); });
        wrap.append(b, x); box.appendChild(wrap);
      });
      // "+ Add your own": label and value, saved to the profile for good
      if (!root.querySelector('.dv-qf-add')) {
        const f = document.createElement('details'); f.className = 'dv-qf-add';
        f.innerHTML = '<summary>+ Add your own quick-fill</summary><div class="dv-qf-form"><input type="text" class="dv-qf-l" maxlength="40" placeholder="Label, e.g. PSIRA number" /><input type="text" class="dv-qf-v" maxlength="400" placeholder="The text to fill in" /><button type="button" class="dv-btn dv-primary small">Save</button><p class="dv-qf-msg" hidden></p></div>';
        box.insertAdjacentElement('afterend', f);
        f.querySelector('button').addEventListener('click', async () => {
          const l = f.querySelector('.dv-qf-l'), v = f.querySelector('.dv-qf-v'), m = f.querySelector('.dv-qf-msg');
          if (!l.value.trim() || !v.value.trim()) { m.hidden = false; m.textContent = 'Type a label and a value.'; return; }
          const cur = (state.profile && Array.isArray(state.profile.quick_fills)) ? state.profile.quick_fills : [];
          if (await saveQuickFills(cur.concat([{ id: Math.random().toString(36).slice(2, 10), label: l.value.trim(), value: v.value.trim() }]), m)) { l.value = ''; v.value = ''; m.hidden = true; f.open = false; loadProfileChips(); }
        });
      }
    }
    async function saveQuickFills(items, msgEl) {
      try { const r = await MWAuth.api('/api/account/quickfills', { method: 'PUT', body: JSON.stringify({ items }) }); if (state.profile) state.profile.quick_fills = r.items || items; return true; }
      catch (err) { if (msgEl) { msgEl.hidden = false; msgEl.textContent = err.message || 'Could not save that.'; } return false; }
    }
    function useValue(value) {
      // Fill the field you are typing in (a PDF form field, or a text box with nothing in it yet).
      // Otherwise the value becomes a new box that you drop wherever you like on the page.
      const f = document.activeElement;
      const fillable = f && root.contains(f) && f.isConnected &&
        (f.matches('.dv-w') || (f.matches('.dv-item textarea') && !f.value.trim()));
      if (fillable) {
        f.value = value;
        f.dispatchEvent(new Event('input', { bubbles: true }));
        f.focus();
        return;
      }
      setTool({ value });
      if (global.matchMedia && matchMedia('(max-width: 760px)').matches) $('.dv-profile').hidden = true;
    }

    // ------------------------------------------------------------ export
    async function buildFilledPdf() {
      const L = global.PDFLib;
      const doc = await L.PDFDocument.load(state.bytes.slice(0), { ignoreEncryption: true, updateMetadata: false });
      // 1. PDF form fields
      try {
        const form = doc.getForm();
        Object.entries(state.fields).forEach(([name, val]) => {
          try {
            const f = form.getField(name);
            if (f instanceof L.PDFTextField) f.setText(val == null ? '' : String(val));
            else if (f instanceof L.PDFCheckBox) { if (val) f.check(); else f.uncheck(); }
            else if (f instanceof L.PDFRadioGroup) { if (val) f.select(String(val)); }
            else if (f instanceof L.PDFDropdown || f instanceof L.PDFOptionList) { if (val) f.select(String(val)); }
          } catch (e) { console.warn('[docviewer] field', name, e.message); }
        });
        try { form.flatten(); } catch (e) { console.warn('[docviewer] flatten', e.message); }
      } catch (e) { /* no form in this PDF */ }
      // 2. free text / ticks / dates
      const font = await doc.embedFont(L.StandardFonts.Helvetica);
      const black = L.rgb(0.04, 0.04, 0.12);
      const rgbOf = (hex) => { const m = /^#([0-9a-f]{6})$/i.exec(hex || ''); if (!m) return black; const n = parseInt(m[1], 16); return L.rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255); };
      const faces = { '': font };
      const faceFor = async (it) => {
        const k = (it.bold ? 'B' : '') + (it.italic ? 'I' : '');
        if (!faces[k]) faces[k] = await doc.embedFont(L.StandardFonts[{ B: 'HelveticaBold', I: 'HelveticaOblique', BI: 'HelveticaBoldOblique' }[k]]);
        return faces[k];
      };
      const sigImgs = new Map();
      const drawItem = async (it) => {
        const p = state.pages[it.page - 1];
        if (!p) return;
        const page = doc.getPage(it.page - 1);
        const vp = p.vp1; // viewport at scale 1 (handles page rotation + crop box)
        const rot = p.rotation || 0;
        const toPdf = (x, y) => vp.convertToPdfPoint(x, y);
        if (it.type === 'signature') {
          const sg = state.sigs[it.sigKey] || sigStore.get(it.sigKey);
          if (!sg) return;
          let img = sigImgs.get(it.sigKey);
          if (!img) { img = await doc.embedPng(dataUrlBytes(sg.url)); sigImgs.set(it.sigKey, img); }
          const [px, py] = toPdf(it.x, it.y + it.h);
          page.drawImage(img, { x: px, y: py, width: it.w, height: it.h, rotate: L.degrees(rot) });
          return;
        }
        if (it.type === 'stamp') {
          const blob = await new Promise((res) => renderStamp(it.spec).toBlob(res, 'image/png'));
          const img = await doc.embedPng(new Uint8Array(await blob.arrayBuffer()));
          const [px, py] = toPdf(it.x, it.y + it.h); // bottom-left of the stamp as displayed
          page.drawImage(img, { x: px, y: py, width: it.w, height: it.h, rotate: L.degrees(rot) });
          return;
        }
        if (it.type === 'tick' && it.mark === 'circle') {
          circleSegments(it).forEach((sg) => {
            const [ax, ay] = toPdf(it.x + sg.x1, it.y + sg.y1), [bx, by] = toPdf(it.x + sg.x2, it.y + sg.y2);
            page.drawLine({ start: { x: ax, y: ay }, end: { x: bx, y: by }, thickness: sg.w, color: black, lineCap: 1 });
          });
          return;
        }
        if (it.type === 'tick' && it.mark === 'cross') {
          const side = it.w;
          const pt = (u, v) => { const [px, py] = toPdf(it.x + u * side, it.y + v * side); return { x: px, y: py }; };
          const thickness = Math.max(1, side * 0.11);
          page.drawLine({ start: pt(0.2, 0.2), end: pt(0.8, 0.8), thickness, color: black, lineCap: 1 });
          page.drawLine({ start: pt(0.8, 0.2), end: pt(0.2, 0.8), thickness, color: black, lineCap: 1 });
          return;
        }
        if (it.type === 'tick') {
          const side = it.w;
          const pt = (u, v) => { const [px, py] = toPdf(it.x + u * side, it.y + v * side); return { x: px, y: py }; };
          const a = pt(0.15, 0.55), b = pt(0.4, 0.8), c = pt(0.85, 0.2);
          const thickness = Math.max(1, side * 0.11);
          page.drawLine({ start: a, end: b, thickness, color: black, lineCap: 1 });
          page.drawLine({ start: b, end: c, thickness, color: black, lineCap: 1 });
          return;
        }
        const face = await faceFor(it);
        const text = safeText(face, it.text || '');
        if (!text.trim()) return;
        const taEl = (root.querySelector('.dv-item[data-id="' + it.id + '"]') || {})._ta;
        const seen = taEl ? screenLines(taEl, it.text || '') : null;
        const lines = seen ? seen.map((ln) => safeText(face, ln.replace(/\s+$/, ''))) : wrapLines(text, face, it.size, Math.max(10, it.w - 6));
        // preferred: draw the person's handwriting exactly as they see it
        if (seen && fontOf(it).raster && seen.some((ln) => ln.trim())) {
          try {
            await handFontReady();
            const img = await handTextImage(it, taEl, seen);
            if (img) {
              const pic = await doc.embedPng(img.bytes);
              const [px, py] = toPdf(it.x, it.y + img.heightPt); // bottom-left corner of the picture
              page.drawImage(pic, { x: px, y: py, width: it.w, height: img.heightPt, rotate: L.degrees(rot) });
              return;
            }
          } catch (err) { console.warn('[docviewer] handwriting picture failed, using plain text', err); }
        }
        lines.forEach((ln, k) => {
          if (!ln) return;
          const [px, py] = toPdf(it.x + 2, it.y + 1 + it.size * 0.93 + k * it.size * 1.2);
          page.drawText(ln, { x: px, y: py, size: it.size, font: face, color: rgbOf(inkOf(it)), rotate: L.degrees(rot) });
          if (it.underline) {
            const wpt = face.widthOfTextAtSize(ln, it.size), uy = it.y + 1 + it.size * 0.93 + k * it.size * 1.2 + it.size * 0.12;
            const [ax, ay] = toPdf(it.x + 2, uy), [bx, by] = toPdf(it.x + 2 + wpt, uy);
            page.drawLine({ start: { x: ax, y: ay }, end: { x: bx, y: by }, thickness: Math.max(0.5, it.size * 0.06), color: rgbOf(inkOf(it)) });
          }
        });
      };
      for (const it of state.items) await drawItem(it);
      return doc.save();
    }

    const exportOk = async () => !global.MWBilling || (await MWBilling.allowExport(o.ocid, o.url, o.title)); // free plan: one finished document

    async function withBusy(btn, label, fn) {
      const old = btn.textContent; btn.disabled = true; btn.textContent = label;
      try { return await fn(); } finally { btn.disabled = false; btn.textContent = old; }
    }

    async function doDownload(btn) {
      if (!state.bytes) return;
      if (!editable) {
        if (global.MWBilling && !(await MWBilling.allowDownload(o.ocid, o.url, o.title))) return; // free plan: one download
        download(new Uint8Array(state.bytes), slug(o.title) + '.pdf');
        return;
      }
      openDownload();
    }

    // ------------------------------------------------------------ attach company documents
    const DOC_ORDER = ['cipc', 'csd', 'tax', 'bbbee', 'cidb', 'vat', 'coida', 'bank', 'directors_id', 'other'];
    const DOC_LABELS = { cipc: 'CIPC registration', csd: 'CSD supplier report', tax: 'Tax compliance / clearance', bbbee: 'B-BBEE certificate', cidb: 'CIDB certificate', vat: 'VAT certificate', coida: 'COIDA letter of good standing', bank: 'Bank confirmation letter', directors_id: 'Directors’ ID copies', other: 'Other document' };
    const docName = (d) => d.label || d.upName || DOC_LABELS[d.doc_type] || 'Document';
    const sortDocs = (list) => list.slice().sort((a, b) => (DOC_ORDER.indexOf(a.doc_type) - DOC_ORDER.indexOf(b.doc_type)) || String(a.uploaded_at).localeCompare(String(b.uploaded_at)));
    const fmtSize = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
    function daysLeft(iso) { return iso ? Math.ceil((new Date(iso + 'T23:59:59') - new Date()) / 86400000) : null; }

    async function fetchCompanyDoc(d) {
      const token = await MWAuth.getAccessToken();
      const r = await fetch(API + '/api/account/company-docs/' + encodeURIComponent(d.id) + '/file', { headers: { Authorization: 'Bearer ' + token } });
      if (!r.ok) throw new Error('download failed');
      return new Uint8Array(await r.arrayBuffer());
    }

    /** The filled-in tender document, followed by the chosen company documents, as ONE pdf. */
    async function buildMergedPdf(docs, progress, extras) {
      extras = extras || [];
      const L = global.PDFLib;
      const out = await L.PDFDocument.load(await buildFilledPdf(), { ignoreEncryption: true });
      const failed = [];
      let n = 0;
      const all = docs.concat(extras);
      for (const d of all) {
        n++; if (progress) progress(n, all.length, docName(d));
        try {
          const bytes = d.bytes || await fetchCompanyDoc(d);
          if (d.mime_type === 'application/pdf') {
            const src = await L.PDFDocument.load(bytes, { ignoreEncryption: true });
            (await out.copyPages(src, src.getPageIndices())).forEach((pg) => out.addPage(pg));
          } else {
            const img = d.mime_type === 'image/png' ? await out.embedPng(bytes) : await out.embedJpg(bytes);
            const PW = 595.28, PH = 841.89, M = 36;
            const k = Math.min((PW - 2 * M) / img.width, (PH - 2 * M) / img.height, 1.5);
            const w = img.width * k, h = img.height * k;
            const pg = out.addPage([PW, PH]);
            pg.drawImage(img, { x: (PW - w) / 2, y: (PH - h) / 2, width: w, height: h });
          }
        } catch (err) { console.warn('[docviewer] attach', docName(d), err); failed.push(docName(d)); }
      }
      if (failed.length) throw new Error('Could not attach: ' + failed.join(', ') + '. Untick ' + (failed.length > 1 ? 'them' : 'it') + ' or upload a fresh copy in your Company profile.');
      return out.save();
    }

    function openDownload() {
      const memKey = 'mwattach:' + (state.user ? state.user.id : 'anon');
      let mem = {}; try { mem = JSON.parse(localStorage.getItem(memKey) || '{}') || {}; } catch (_) {}
      const dlg = document.createElement('div');
      dlg.className = 'dv-email dv-dldlg';
      dlg.innerHTML = `<form class="dv-email-card dv-dl-card" novalidate>
        <h3>Download</h3>
        <label class="dv-opt"><input type="radio" name="mode" value="asis"><span><b>Download as is</b><small>Just this document, with everything you filled in.</small></span></label>
        <label class="dv-opt"><input type="radio" name="mode" value="attach"><span><b>Attach documents</b><small>Pick from your company documents or upload one now. They are merged behind this document into one PDF.</small></span></label>
        <div class="dv-dl-list" hidden></div>
        <div class="dv-dl-up" hidden><div class="dv-dl-btns"><button type="button" class="dv-btn" data-d="upload">Upload a document</button><button type="button" class="dv-btn" data-d="quote">Create a quotation</button></div><input type="file" class="dv-dl-file" accept="application/pdf,image/png,image/jpeg,.pdf,.png,.jpg,.jpeg" multiple hidden><small>PDF, JPG or PNG, up to 10 MB each. Used for this download only; it is not added to your profile. Need a quotation on your letterhead? Create one here and it is added too.</small><ul class="dv-dl-extra"></ul></div>
        <p class="dv-email-msg" role="status" hidden></p>
        <div class="dv-email-actions"><button type="button" class="dv-btn" data-d="cancel">Cancel</button><button type="submit" class="dv-btn dv-primary">Download PDF</button></div>
      </form>`;
      root.appendChild(dlg);
      const form = dlg.querySelector('form'), list = dlg.querySelector('.dv-dl-list'), msg = dlg.querySelector('.dv-email-msg'), go = form.querySelector('[type=submit]');
      const say = (t, cls) => { msg.hidden = !t; msg.textContent = t || ''; msg.className = 'dv-email-msg ' + (cls || ''); };
      let docs = null;
      const extras = []; // files uploaded just for this download (kept in the browser only)
      const up = dlg.querySelector('.dv-dl-up'), fileIn = dlg.querySelector('.dv-dl-file'), extraUl = dlg.querySelector('.dv-dl-extra');
      function renderExtras() {
        extraUl.innerHTML = extras.map((x, i) => `<li><span>${esc(x.upName)} · ${fmtSize(x.bytes.length)}</span><button type="button" class="dv-linkbtn" data-d="rm-extra" data-i="${i}" aria-label="Remove ${esc(x.upName)}">Remove</button></li>`).join('');
      }
      async function addFiles(files) {
        const problems = [];
        for (const f of files) {
          const ext = (f.name.split('.').pop() || '').toLowerCase();
          const mime = f.type && f.type !== 'application/octet-stream' ? f.type : ({ pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg' })[ext] || '';
          if (!['application/pdf', 'image/png', 'image/jpeg'].includes(mime)) { problems.push(f.name + ' is not a PDF, JPG or PNG, so it was not added.'); continue; }
          if (f.size > 10 * 1048576) { problems.push(f.name + ' is bigger than 10 MB, so it was not added.'); continue; }
          if (extras.length >= 10) { problems.push('You can add up to 10 files.'); break; }
          extras.push({ upName: f.name, mime_type: mime, bytes: new Uint8Array(await f.arrayBuffer()) });
        }
        renderExtras(); say(problems.join(' '), 'err');
      }
      async function makeQuote() {
        if (extras.length >= 10) { say('You can add up to 10 files.', 'err'); return; }
        say('');
        try {
          await loadScript(BASE + 'quotation.js', () => global.MWQuote);
          if (!state.profile) { try { const r = await MWAuth.api('/api/account/profile'); state.profile = r.profile || {}; state.email = r.email; } catch (_) { state.profile = {}; } }
          const r = await global.MWQuote.open({ userId: state.user ? state.user.id : 'anon', profile: state.profile, email: state.email || (state.user && state.user.email) || '', buyer: o.buyer || '', tenderTitle: o.tenderTitle || '', ref: o.ocid || '', mount: root });
          if (r) { extras.push({ upName: r.name, mime_type: 'application/pdf', bytes: r.bytes }); renderExtras(); say('Quotation added. It will be at the end of your download.', 'ok'); }
        } catch (err) { say('Could not open the quotation maker. Check your connection and try again.', 'err'); }
      }
      form.mode.value = mem.mode === 'attach' ? 'attach' : 'asis';

      function renderList() {
        if (docs === null) { list.innerHTML = '<p class="dv-email-note">Loading your documents…</p>'; return; }
        if (docs === false) { list.innerHTML = '<p class="dv-email-note">Could not load your documents. Check your connection and try again.</p>'; return; }
        if (!docs.length) { list.innerHTML = '<p class="dv-email-note">You haven’t saved any company documents in your profile yet. You can upload one below, or <a class="dv-linkbtn" href="dashboard.html#profile" target="_blank" rel="noopener">add them to your Company profile</a>.</p>'; return; }
        const keep = new Set(Array.isArray(mem.ids) ? mem.ids : []);
        list.innerHTML = '<button type="button" class="dv-linkbtn dv-dl-all" data-d="all">Select all</button>' + sortDocs(docs).map((d) => {
          const dl = daysLeft(d.expires_on);
          const badge = dl == null ? '' : dl < 0 ? '<em class="dv-bad">Expired</em>' : dl <= 30 ? '<em class="dv-warn">Expires in ' + dl + (dl === 1 ? ' day' : ' days') + '</em>' : '';
          return `<label class="dv-dl-row"><input type="checkbox" value="${esc(d.id)}" ${keep.has(d.id) ? 'checked' : ''}><span class="dv-dl-name"><b>${esc(docName(d))}</b><small>${esc(d.file_name || '')} · ${fmtSize(d.size_bytes || 0)}</small></span>${badge}</label>`;
        }).join('');
      }
      function sync() {
        const attach = form.mode.value === 'attach';
        list.hidden = !attach; up.hidden = !attach; go.textContent = attach ? 'Download merged PDF' : 'Download PDF'; say('');
      }
      form.addEventListener('change', (e) => { if (e.target === fileIn) return; sync(); });
      dlg.addEventListener('click', (e) => {
        if (e.target === dlg || e.target.closest('[data-d=cancel]')) { dlg.remove(); return; }
        if (e.target.closest('[data-d=upload]')) { fileIn.click(); return; }
        if (e.target.closest('[data-d=quote]')) { makeQuote(); return; }
        const rm = e.target.closest('[data-d=rm-extra]'); if (rm) { extras.splice(+rm.dataset.i, 1); renderExtras(); return; }
        if (e.target.closest('[data-d=all]')) {
          const boxes = list.querySelectorAll('input[type=checkbox]'); const all = [...boxes].every((b) => b.checked);
          boxes.forEach((b) => { b.checked = !all; });
        }
      });
      fileIn.addEventListener('change', async () => { const picked = [...fileIn.files]; fileIn.value = ''; if (picked.length) await addFiles(picked); });
      renderList(); sync();
      MWAuth.api('/api/account/company-docs').then((r) => { docs = r.items || []; }).catch(() => { docs = false; }).then(renderList);

      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const attach = form.mode.value === 'attach';
        go.disabled = true;
        try {
          if (!(await exportOk())) return;
          if (!attach) {
            go.textContent = 'Preparing…';
            download(await buildFilledPdf(), slug(o.title) + '-filled.pdf');
            try { localStorage.setItem(memKey, JSON.stringify({ mode: 'asis', ids: mem.ids || [] })); } catch (_) {}
            dlg.remove(); if (global.MWBilling) MWBilling.celebrate(); return;
          }
          if (docs === null) { say('Still loading your documents…', 'err'); return; }
          const ids = [...list.querySelectorAll('input[type=checkbox]:checked')].map((b) => b.value);
          const chosen = sortDocs(docs || []).filter((d) => ids.includes(d.id));
          if (!chosen.length && !extras.length) { say('Tick a document or upload one to attach.', 'err'); return; }
          const expired = chosen.filter((d) => { const n = daysLeft(d.expires_on); return n != null && n < 0; });
          if (expired.length && !confirm(expired.map(docName).join(', ') + (expired.length > 1 ? ' are' : ' is') + ' past the expiry date you set. Attach anyway?')) return;
          go.textContent = 'Merging…';
          const out = await buildMergedPdf(chosen, (i, n, name) => say('Adding ' + name + ' (' + i + ' of ' + n + ')…'), extras);
          download(out, slug(o.title) + '-with-documents.pdf');
          try { localStorage.setItem(memKey, JSON.stringify({ mode: 'attach', ids })); } catch (_) {}
          dlg.remove(); if (global.MWBilling) MWBilling.celebrate();
        } catch (err) { say(err.message || 'Could not prepare the PDF.', 'err'); }
        finally { go.disabled = false; sync(); }
      });
    }


    // ------------------------------------------------------------ company stamp dialog
    function stampDefaults() {
      const p = state.profile || {};
      let saved = null;
      try { saved = JSON.parse(localStorage.getItem('mwstamp:' + (state.user ? state.user.id : 'anon')) || 'null'); } catch (_) {}
      const base = { shape: 'rect', color: 'blue', name: p.registered_name || p.trading_name || '', use: { reg: true, vat: false, addr: false, tel: false, date: true, sig: false } };
      return Object.assign(base, saved || {}, { use: Object.assign(base.use, (saved && saved.use) || {}) });
    }
    function stampDetails(p, use) {
      const out = [];
      if (use.reg && p.cipc_number) out.push('Reg No: ' + p.cipc_number);
      if (use.vat && p.vat_number) out.push('VAT No: ' + p.vat_number);
      if (use.addr) { const a = [p.address_line1, p.city, p.postal_code].filter(Boolean).join(', '); if (a) out.push(a); }
      if (use.tel && p.contact_phone) out.push('Tel: ' + p.contact_phone);
      return out;
    }
    const stampDate = () => new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

    function openStamp() {
      const p = state.profile || {};
      const cfg = stampDefaults();
      const dlg = document.createElement('div');
      dlg.className = 'dv-email dv-stampdlg';
      const curSig = state.sig || state.lastSig;
      const has = { reg: !!p.cipc_number, vat: !!p.vat_number, addr: !!(p.address_line1 || p.city), tel: !!p.contact_phone, sig: !!curSig };
      const opt = (k, label, hint) => `<label class="dv-check ${has[k] ? '' : 'off'}"><input type="checkbox" data-use="${k}" ${cfg.use[k] && has[k] ? 'checked' : ''} ${has[k] ? '' : 'disabled'}> ${label}${has[k] ? '' : ' <em>(' + (hint || 'add in your profile') + ')</em>'}</label>`;
      dlg.innerHTML = `<form class="dv-email-card dv-stamp-card" novalidate>
        <h3>Company stamp</h3>
        <div class="dv-stamp-prev"><img alt="Stamp preview"></div>
        <div class="dv-seg" role="group" aria-label="Shape"><button type="button" data-shape="rect">Rectangle</button><button type="button" data-shape="round">Round</button></div>
        <label>Company name <input type="text" name="name" maxlength="80" value="${esc(cfg.name)}" placeholder="Your company name"></label>
        <div class="dv-stamp-opts">
          ${opt('reg', 'Registration no.')}${opt('vat', 'VAT no.')}${opt('addr', 'Address')}${opt('tel', 'Phone')}${opt('sig', 'My signature', 'tap ✎ Sign first')}
          <label class="dv-check"><input type="checkbox" data-use="date" ${cfg.use.date ? 'checked' : ''}> Date <input type="text" name="date" class="dv-date" value="${esc(stampDate())}" maxlength="20" aria-label="Stamp date"></label>
        </div>
        <div class="dv-swatches" role="group" aria-label="Ink colour">
          <button type="button" data-color="blue" style="background:${STAMP_COLORS.blue}" aria-label="Blue ink"></button>
          <button type="button" data-color="black" style="background:${STAMP_COLORS.black}" aria-label="Black ink"></button>
          <button type="button" data-color="red" style="background:${STAMP_COLORS.red}" aria-label="Red ink"></button>
        </div>
        <div class="dv-email-actions"><button type="button" class="dv-btn" data-s="cancel">Cancel</button><button type="submit" class="dv-btn dv-primary">Place stamp on page</button></div>
      </form>`;
      root.appendChild(dlg);
      const form = dlg.querySelector('form'), img = dlg.querySelector('.dv-stamp-prev img');
      const spec = () => {
        const use = {}; dlg.querySelectorAll('[data-use]').forEach((c) => { use[c.dataset.use] = c.checked; });
        return { use, spec: { shape: cfg.shape, color: cfg.color, name: form.name.value, date: use.date ? form.date.value : '', details: stampDetails(p, use), sigKey: use.sig && curSig ? curSig.key : '' } };
      };
      const paint = () => {
        dlg.querySelectorAll('[data-shape]').forEach((b) => b.classList.toggle('on', b.dataset.shape === cfg.shape));
        dlg.querySelectorAll('[data-color]').forEach((b) => b.classList.toggle('on', b.dataset.color === cfg.color));
        img.src = renderStamp(spec().spec).toDataURL('image/png');
      };
      dlg.addEventListener('click', (e) => {
        if (e.target === dlg || e.target.closest('[data-s=cancel]')) { dlg.remove(); return; }
        const sh = e.target.closest('[data-shape]'); if (sh) { cfg.shape = sh.dataset.shape; paint(); }
        const co = e.target.closest('[data-color]'); if (co) { cfg.color = co.dataset.color; paint(); }
      });
      form.addEventListener('input', paint);
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const { use, spec: sp } = spec();
        if (!sp.name.trim()) { form.name.focus(); return; }
        try { localStorage.setItem('mwstamp:' + (state.user ? state.user.id : 'anon'), JSON.stringify({ shape: cfg.shape, color: cfg.color, name: sp.name, use })); } catch (_) {}
        if (sp.sigKey && curSig) state.sigs[sp.sigKey] = { url: curSig.url, w: curSig.w, h: curSig.h };
        state.stampSpec = sp;
        dlg.remove();
        setTool({ stamp: sp });
      });
      paint();
      form.name.focus();
    }

    // ------------------------------------------------------------ signature
    function openSign() {
      const ex = state.sig || null;
      openSigDialog({
        host: root, existing: ex, saveToggle: true,
        onDone: async (sig, saved) => {
          const key = await registerSig(sig.url, sig.w, sig.h);
          if (!key) return;
          const rec = { key, url: sig.url, w: sig.w, h: sig.h };
          state.sigs[key] = { url: sig.url, w: sig.w, h: sig.h };
          state.lastSig = rec; if (saved) state.sig = rec;
          setTool({ sign: key });
        },
      });
    }

    // ------------------------------------------------------------ email dialog
    const emailEl = $('.dv-email');
    function openEmail() {
      if (!emailEl) return;
      const f = emailEl.querySelector('form');
      f.subject.value = f.subject.value || ('Tender document: ' + (o.tenderTitle || o.title || ''));
      if (!f.to.value && state.user && state.user.email) f.to.value = '';
      emailEl.hidden = false;
      emailEl.querySelector('.dv-own').hidden = true;
      state.shareFile = null; prepareShare();
      f.to.focus();
    }
    function emailMsg(text, cls) {
      const m = emailEl.querySelector('.dv-email-msg');
      m.hidden = !text; m.textContent = text || ''; m.className = 'dv-email-msg ' + (cls || '');
    }
    if (emailEl) {
      const form = emailEl.querySelector('form');
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const to = form.to.value.trim();
        if (!to) { emailMsg('Enter an email address to send to.', 'err'); form.to.focus(); return; }
        if (global.MWBilling && !(await MWBilling.confirmEmailUse(o.ocid, o.url))) return; // free plan: sending counts as the one free download
        const send = form.querySelector('[type=submit]');
        send.disabled = true; send.textContent = 'Sending…'; emailMsg('Preparing your document…');
        try {
          const out = await buildFilledPdf();
          if (out.length > 12 * 1024 * 1024) throw new Error('The document is over 12 MB, too large to email. Download it and send it yourself.');
          emailMsg('Sending…');
          await saveNow();
          const r = await MWAuth.api('/api/account/docs/email', {
            method: 'POST',
            body: JSON.stringify({
              to, subject: form.subject.value, message: form.message.value, cc_me: form.cc_me.checked,
              filename: slug(o.title) + '-filled.pdf', pdf_base64: bytesToBase64(out), ocid: o.ocid, doc_url: o.url,
            }),
          });
          emailMsg('Sent to ' + (r.sent_to || [to]).join(', ') + ' ✓', 'ok');
          send.textContent = 'Send again';
          if (global.MWBilling) MWBilling.celebrate();
        } catch (err) {
          if (err && err.status === 402 && global.MWBilling) { emailEl.hidden = true; MWBilling.openPaywall({ reason: (err.data && err.data.reason) || 'doc' }); }
          else emailMsg(err.message || 'Could not send the email.', 'err');
          send.textContent = 'Send email';
        } finally { send.disabled = false; }
      });
      emailEl.addEventListener('click', (e) => { if (e.target === emailEl) emailEl.hidden = true; });
      form.addEventListener('input', () => { if (!emailEl.querySelector('.dv-own').hidden) ownLinks(); });
    }
    // Phones: the share sheet attaches the PDF straight into Gmail / Mail. Computers: open a ready-made message.
    async function prepareShare() {
      if (!(navigator.canShare && global.File)) return;
      const rev = state.rev || 0;
      try {
        const out = await buildFilledPdf();
        const file = new File([out], slug(o.title) + '-filled.pdf', { type: 'application/pdf' });
        if (navigator.canShare({ files: [file] })) state.shareFile = { file, rev };
      } catch (_) { /* fall back to the Gmail / Outlook links */ }
    }
    function ownLinks() {
      const f = emailEl.querySelector('form');
      const to = f.to.value.trim(), su = f.subject.value;
      const body = (f.message.value ? f.message.value + '\n\n' : '') + '(Attached: ' + slug(o.title) + '-filled.pdf)';
      const q = (k, v) => k + '=' + encodeURIComponent(v);
      const set = (id, href) => { const a = emailEl.querySelector('[data-own="' + id + '"]'); if (a) a.href = href; };
      set('gmail', 'https://mail.google.com/mail/?view=cm&fs=1&' + [q('to', to), q('su', su), q('body', body)].join('&'));
      set('outlook', 'https://outlook.live.com/mail/0/deeplink/compose?' + [q('to', to), q('subject', su), q('body', body)].join('&'));
      set('mailto', 'mailto:' + to.replace(/\s+/g, '') + '?' + [q('subject', su), q('body', body)].join('&').replace(/\+/g, '%20'));
    }
    async function emailOwnApp(btn) {
      const f = emailEl.querySelector('form');
      const sf = state.shareFile;
      if (sf && sf.rev === (state.rev || 0)) {
        try {
          await navigator.share({ files: [sf.file], title: f.subject.value, text: f.message.value || '' });
          emailMsg('Shared ✓', 'ok');
          return;
        } catch (err) { if (err && err.name === 'AbortError') return; /* otherwise show the links */ }
      }
      ownLinks();
      emailEl.querySelector('.dv-own').hidden = false;
    }
    async function ownDownload(btn) {
      if (!(await exportOk())) return;
      await withBusy(btn, 'Preparing…', async () => {
        try { download(await buildFilledPdf(), slug(o.title) + '-filled.pdf'); } catch (err) { emailMsg(err.message, 'err'); }
      });
    }

    // ------------------------------------------------------------ drop-down menu: tick / cross / circle
    const menuEl = (n) => root.querySelector('.dv-menu[data-menu="' + n + '"]');
    function markBtn() { return root.querySelector('[data-tool="tick"]'); }
    function syncMarkBtn() {
      const b = markBtn(); if (!b) return;
      b.textContent = MARK_LABEL[state.mark] + ' ▾';
      root.querySelectorAll('[data-mark]').forEach((m) => m.classList.toggle('cur', m.dataset.mark === state.mark));
    }
    function closeMenus() { root.querySelectorAll('.dv-menu').forEach((m) => { m.hidden = true; }); const b = markBtn(); if (b) b.setAttribute('aria-expanded', 'false'); }
    function toggleMenu(name, btn) {
      const m = menuEl(name); if (!m) return;
      const wasOpen = !m.hidden; closeMenus();
      if (wasOpen) return;
      m.hidden = false; if (btn) btn.setAttribute('aria-expanded', 'true');
      if (btn) { const r = btn.getBoundingClientRect(); m.style.top = Math.round(r.bottom + 4) + 'px'; m.style.left = Math.max(8, Math.min(Math.round(r.left), innerWidth - 176)) + 'px'; }
      const cur = m.querySelector('.cur') || m.firstElementChild; if (cur) cur.focus();
    }
    function chooseMark(kind) {
      state.mark = kind === 'cross' || kind === 'circle' ? kind : 'tick';
      try { localStorage.setItem('mw:mark', state.mark); } catch (_) {}
      syncMarkBtn(); closeMenus(); setTool('tick'); // ready to place: tap on the page
    }
    root.addEventListener('keydown', (e) => { if (e.key === 'Escape' && root.querySelector('.dv-menu:not([hidden])')) { e.stopPropagation(); closeMenus(); } }, true);
    if (editable) syncMarkBtn();

    // ------------------------------------------------------------ text formatting bar: shows only while a text box is selected
    const INK_CHOICES = [['#0a0a20', 'Black'], ['#1b3fa0', 'Blue'], ['#c0261a', 'Red'], ['#157347', 'Green']];
    let fmtEl = null;
    function selText() { const it = state.selected && state.items.find((x) => x.id === state.selected); return it && it.type === 'text' ? it : null; }
    function buildFmt() {
      if (fmtEl || !editable) return;
      fmtEl = document.createElement('div');
      fmtEl.className = 'dv-fmt'; fmtEl.setAttribute('role', 'toolbar'); fmtEl.setAttribute('aria-label', 'Text formatting');
      fmtEl.innerHTML = '<div class="dv-fmt-row"><select class="dv-fmt-font" aria-label="Font">' + ['hand2', 'hand1', 'normal'].map((k) => '<option value="' + k + '">' + FONTS[k].label + '</option>').join('') + '</select>' +
        '<span class="dv-fmt-size"><button type="button" data-fmt="size-" aria-label="Smaller text">&minus;</button><input class="dv-fmt-sz" type="number" min="6" max="72" step="1" inputmode="numeric" aria-label="Font size" /><button type="button" data-fmt="size+" aria-label="Bigger text">+</button></span>' +
        '<button type="button" class="dv-fmt-b" data-fmt="bold" aria-pressed="false" aria-label="Bold" title="Bold (Ctrl+B)"><b>B</b></button>' +
        '<button type="button" class="dv-fmt-i" data-fmt="italic" aria-pressed="false" aria-label="Italic" title="Italic (Ctrl+I)"><i>I</i></button>' +
        '<button type="button" class="dv-fmt-u" data-fmt="underline" aria-pressed="false" aria-label="Underline" title="Underline (Ctrl+U)"><u>U</u></button>' +
        '<span class="dv-fmt-colors" role="group" aria-label="Text colour">' + INK_CHOICES.map(([h, n]) => '<button type="button" data-color="' + h + '" aria-label="' + n + '" title="' + n + '" style="background:' + h + '"></button>').join('') + '</span></div>';
      const wrap = document.createElement('div'); wrap.className = 'dv-fmtwrap'; wrap.setAttribute('aria-hidden', 'true'); wrap.appendChild(fmtEl);
      const tools = root.querySelector('.dv-tools');
      if (tools) tools.insertAdjacentElement('afterend', wrap); else root.appendChild(wrap);
      // keep the cursor in the text box while using the buttons (the drop-down and the number box need their own focus)
      fmtEl.addEventListener('pointerdown', (e) => { if (!e.target.closest('select, input')) e.preventDefault(); });
      fmtEl.addEventListener('click', (e) => {
        const it = selText(); if (!it) return;
        const b = e.target.closest('[data-fmt],[data-color]'); if (!b) return;
        if (b.dataset.color) { it.color = b.dataset.color; restyle(it); return; }
        const k = b.dataset.fmt;
        if (k === 'size-' || k === 'size+') { setTextSize(it, it.size + (k === 'size+' ? 1 : -1)); return; }
        toggleFmt(it, k);
      });
      fmtEl.querySelector('.dv-fmt-font').addEventListener('change', (e) => { const it = selText(); if (it) chooseFont(e.target.value); });
      fmtEl.querySelector('.dv-fmt-sz').addEventListener('change', (e) => { const it = selText(); if (it) setTextSize(it, parseFloat(e.target.value) || it.size); });
    }
    function restyle(it) {
      const el = root.querySelector('.dv-item[data-id="' + it.id + '"]'), ta = el && el._ta;
      if (ta) { applyTextStyle(it, ta, state.scale); ta.dispatchEvent(new Event('input', { bubbles: true })); }
      touch(); syncFmt();
    }
    function toggleFmt(it, k) { it[k] = !it[k]; restyle(it); }
    function setTextSize(it, v) { it.size = Math.max(6, Math.min(72, Math.round(v))); restyle(it); }
    function chooseFont(key) {
      if (!FONTS[key]) return;
      state.font = key; // new text boxes use it from now on
      try { localStorage.setItem('mw:font', key); } catch (_) {}
      const it = selText(); if (it) { it.font = key; restyle(it); }
    }
    function syncFmt() {
      if (!editable) return;
      buildFmt(); if (!fmtEl) return;
      const wrap = fmtEl.parentElement, it = selText();
      wrap.classList.toggle('open', !!it); wrap.setAttribute('aria-hidden', String(!it));
      if ('inert' in wrap) wrap.inert = !it;
      if (!it) return;
      fmtEl.querySelector('.dv-fmt-font').value = it.font || 'hand2';
      const sz = fmtEl.querySelector('.dv-fmt-sz'); if (document.activeElement !== sz) sz.value = it.size;
      [['bold', '.dv-fmt-b'], ['italic', '.dv-fmt-i'], ['underline', '.dv-fmt-u']].forEach(([k, sel]) => { const b = fmtEl.querySelector(sel); b.setAttribute('aria-pressed', String(!!it[k])); b.classList.toggle('on', !!it[k]); });
      fmtEl.querySelectorAll('[data-color]').forEach((b) => b.classList.toggle('on', b.dataset.color.toLowerCase() === inkOf(it).toLowerCase()));
    }

    // ------------------------------------------------------------ first-use tour (optional, skippable, shown once) and the review list
    function dialogShell(cls, label, html) {
      const opener = document.activeElement;
      const d = document.createElement('div'); d.className = 'dv-email ' + cls + ' dv-modal-fixed';
      d.innerHTML = '<div class="dv-email-card" role="dialog" aria-modal="true" aria-label="' + esc(label) + '">' + html + '</div>';
      root.appendChild(d);
      const onEsc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); done(); } else trapTab(e, d); };
      function done() { document.removeEventListener('keydown', onEsc, true); d.remove(); if (opener && opener.isConnected && opener.focus) { try { opener.focus(); } catch (_) {} } if (d._onDone) d._onDone(); }
      document.addEventListener('keydown', onEsc, true);
      d._close = done; return d;
    }
    const TOUR = [
      ['Add text', 'Tap <b>+ Text</b>, then tap the page where the words should go. Type, then drag the box to move it. Tap a value in <b>Company details</b> to fill it in without typing.'],
      ['Ticks, crosses and dates', 'Use <b>Tick</b> to choose a tick, cross or circle, then tap a box on the page. <b>Date</b> puts today&rsquo;s date where you tap.'],
      ['Stamp and signature', '<b>Stamp</b> adds your company stamp from your profile. <b>Sign</b> lets you draw your signature with a finger or mouse. Drag the round corner handle to resize them, or tap the × to remove them.'],
      ['Saving', 'Your work saves by itself. The words at the top tell you where it is: saved to your account, or only on this device. If something cannot be saved we say so, and <b>Undo</b> and <b>Redo</b> are always in the toolbar.'],
      ['Download', 'When you are done, press <b>Download PDF</b>. Always check the document against the official bid requirements before you submit it.'],
    ];
    function openTutorial(force) {
      if (!force) { try { if (localStorage.getItem('mw:pdf-tutorial')) return; } catch (_) { return; } }
      if (root.querySelector('.dv-tut')) return;
      let i = 0;
      const d = dialogShell('dv-tut', 'Quick tour of the document editor', '<h3 id="dv-tut-h"></h3><p class="dv-tut-p"></p><p class="dv-tut-n fine"></p><div class="dv-email-actions"><button type="button" class="dv-btn" data-t="skip">Skip tour</button><button type="button" class="dv-btn" data-t="back">Back</button><button type="button" class="dv-btn dv-primary" data-t="next">Next</button></div>');
      const mark = (completed) => { try { localStorage.setItem('mw:pdf-tutorial', '1'); } catch (_) {} if (completed) track('tutorial_completed'); };
      let completed = false; d._onDone = () => mark(completed);
      const draw = () => {
        d.querySelector('#dv-tut-h').textContent = TOUR[i][0]; d.querySelector('.dv-tut-p').innerHTML = TOUR[i][1];
        d.querySelector('.dv-tut-n').textContent = 'Step ' + (i + 1) + ' of ' + TOUR.length;
        d.querySelector('[data-t=back]').hidden = i === 0; d.querySelector('[data-t=next]').textContent = i === TOUR.length - 1 ? 'Done' : 'Next'; d.querySelector('[data-t=skip]').hidden = i === TOUR.length - 1;
      };
      d.addEventListener('click', (e) => { const t = e.target.closest('[data-t]'); if (!t) return; if (t.dataset.t === 'skip') d._close(); else if (t.dataset.t === 'back') { i = Math.max(0, i - 1); draw(); } else if (i === TOUR.length - 1) { completed = true; d._close(); } else { i++; draw(); } });
      draw(); d.querySelector('[data-t=next]').focus();
    }
    function reviewRows() {
      const it = state.items, rows = [];
      const emptyFields = [];
      state.pages.forEach((p) => (p.widgets || []).forEach((w) => { if (w.kind === 'text') { const v = state.fields[w.name] != null ? state.fields[w.name] : w.value; if (!String(v || '').trim()) emptyFields.push(w); } }));
      rows.push([emptyFields.length === 0, 'Fillable fields', emptyFields.length ? emptyFields.length + ' fillable text field' + (emptyFields.length === 1 ? ' is' : 's are') + ' still empty. Some may not apply to you.' : 'No empty fillable text fields.']);
      const empties = it.filter((x) => x.type === 'text' && !String(x.text || '').trim()).length;
      if (empties) rows.push([false, 'Empty text boxes', empties + ' text box' + (empties === 1 ? ' has' : 'es have') + ' nothing typed in.']);
      const co = state.profile && String(state.profile.registered_name || '').trim().toLowerCase();
      const hay = it.map((x) => String(x.text || '') + ' ' + JSON.stringify(x.spec || '')).join(' ').toLowerCase() + ' ' + Object.values(state.fields).join(' ').toLowerCase();
      rows.push([co ? hay.includes(co) : null, 'Company details', co ? (hay.includes(co) ? 'Your company name appears on the document.' : 'Your company name does not appear anywhere yet. Use Company details to add it if the form asks for it.') : 'Add your company profile on the dashboard so it can be filled in for you.']);
      const sigs = it.filter((x) => x.type === 'signature').length, stamps = it.filter((x) => x.type === 'stamp').length, marks = it.filter((x) => x.type === 'tick').length;
      rows.push([sigs > 0, 'Signature', sigs ? sigs + ' signature' + (sigs === 1 ? '' : 's') + ' added.' : 'No signature added. Many bid forms must be signed.']);
      rows.push([stamps > 0 ? true : null, 'Company stamp', stamps ? stamps + ' stamp' + (stamps === 1 ? '' : 's') + ' added.' : 'No stamp added. Only needed if the tender asks for one.']);
      rows.push([marks > 0 ? true : null, 'Ticks and marks', marks ? marks + ' mark' + (marks === 1 ? '' : 's') + ' placed.' : 'No ticks, crosses or circles placed.']);
      return rows;
    }
    function openReview() {
      if (root.querySelector('.dv-review')) return;
      const rv = state.review || (state.review = { supporting: false, official: false });
      const ic = (v) => (v === true ? '<span class="dv-ok" aria-label="Looks fine">&#10003;</span>' : v === false ? '<span class="dv-warn" aria-label="Needs a look">!</span>' : '<span class="dv-na" aria-label="For your information">i</span>');
      const html = '<h3>Review before you send</h3><p class="fine">A quick check of what is on this document. It is a personal aid: it does <b>not</b> check your bid against the official requirements, and it does not guarantee your bid is compliant.</p><ul class="dv-rv">' +
        reviewRows().map((r) => '<li>' + ic(r[0]) + '<span><b>' + esc(r[1]) + '</b><br>' + esc(r[2]) + '</span></li>').join('') + '</ul>' +
        '<p class="dv-rv-h"><b>Things only you can confirm</b></p><label class="dv-check"><input type="checkbox" data-rv="supporting" ' + (rv.supporting ? 'checked' : '') + '> I have attached or gathered all the supporting documents the tender asks for</label><label class="dv-check"><input type="checkbox" data-rv="official" ' + (rv.official ? 'checked' : '') + '> I have checked the official submission requirements and the closing time</label>' +
        '<div class="dv-email-actions"><button type="button" class="dv-btn" data-r="back">Back to editing</button><button type="button" class="dv-btn dv-primary" data-r="go">Download PDF anyway</button></div>';
      const d = dialogShell('dv-review', 'Review before you send', html);
      d.addEventListener('change', (e) => { const c = e.target.closest('[data-rv]'); if (!c) return; rv[c.dataset.rv] = c.checked; touch(true); });
      d.addEventListener('click', (e) => { const b = e.target.closest('[data-r]'); if (!b) return; d._close(); if (b.dataset.r === 'go') doDownload(btnDownload); });
      d.querySelector('[data-r=back]').focus();
    }

    // ------------------------------------------------------------ events
    root.addEventListener('click', (e) => {
      const mk = e.target.closest('[data-mark]');
      if (mk && root.contains(mk)) { chooseMark(mk.dataset.mark); return; }
      if (!e.target.closest('.dv-markwrap')) closeMenus();
      const t = e.target.closest('[data-act],[data-tool]');
      if (!t || !root.contains(t)) return;
      if (t.dataset.tool === 'tick') { toggleMenu('mark', t); return; }
      if (t.dataset.tool === 'stamp') { openStamp(); return; }
      if (t.dataset.tool === 'sign') { openSign(); return; }
      if (t.dataset.tool) { setTool(state.tool === t.dataset.tool ? null : t.dataset.tool); return; }
      switch (t.dataset.act) {
        case 'zoom-in': state.zoom = Math.min(3, state.zoom + 0.25); relayout(); break;
        case 'zoom-out': state.zoom = Math.max(0.5, state.zoom - 0.25); relayout(); break;
        case 'zoom-fit': state.zoom = 1; relayout(); scrollEl.scrollLeft = 0; break;
        case 'download': doDownload(t); break;
        case 'fill': if (o.onFill) o.onFill(t); break;
        case 'email': saveNow().then(openEmail); break;
        case 'email-cancel': emailEl.hidden = true; break;
        case 'email-own': emailOwnApp(t); break;
        case 'own-download': ownDownload(t); break;
        case 'profile-toggle': { const pr = $('.dv-profile'); pr.hidden = !pr.hidden; if (state.pdf) setTimeout(() => { if (Math.abs(fitScale() - state.scale) > 0.01) relayout(); }, 0); break; }
        case 'size-up': case 'size-down': {
          const d = t.dataset.act === 'size-up' ? 1 : -1;
          const it = state.items.find((i) => i.id === state.selected && i.type !== 'tick' && i.type !== 'stamp' && i.type !== 'signature') || null;
          const tick = state.items.find((i) => i.id === state.selected && i.type === 'tick') || null;
          if (it) { it.size = Math.max(6, Math.min(28, it.size + d)); state.defaultSize = it.size; const el = root.querySelector('.dv-item[data-id="' + it.id + '"] textarea'); if (el) el.style.fontSize = it.size * fontOf(it).scale * state.scale + 'px'; touch(); syncFmt(); }
          else if (state.items.find((i) => i.id === state.selected && (i.type === 'stamp' || i.type === 'signature'))) {
            const st = state.items.find((i) => i.id === state.selected); const k = d > 0 ? 1.12 : 1 / 1.12;
            const nw = Math.max(50, Math.min(420, st.w * k)); st.h = st.h * (nw / st.w); st.w = nw;
            root.querySelector('.dv-item[data-id="' + st.id + '"]')._place(); touch();
          }
          else if (tick) { const was = tick.size; tick.size = Math.max(6, Math.min(28, tick.size + d)); if (tick.mark === 'circle') { const k = tick.size / was; tick.w = Math.max(20, tick.w * k); tick.h = Math.max(14, tick.h * k); } else { tick.w = tick.h = tick.size * 1.5; } const te = root.querySelector('.dv-item[data-id="' + tick.id + '"]'); te._place(); drawMark(te, tick); touch(); }
          else { state.defaultSize = Math.max(6, Math.min(28, state.defaultSize + d)); setStatus('New text size: ' + state.defaultSize + ' pt'); }
          break;
        }
        case 'delete': if (state.selected) removeItem(state.selected); break;
        case 'undo': histGo(-1); break;
        case 'redo': histGo(1); break;
        case 'retry-save': retryN = 0; state.dirty = true; saveNow(); break;
        case 'help': openTutorial(true); break;
        case 'review': openReview(); break;
        default:
      }
    });
    scrollEl.addEventListener('pointerdown', (e) => {
      if (!state.tool && state.selected && (e.target === scrollEl || e.target === pagesEl)) deselect();
    });
    $('.dv-close').addEventListener('click', close);
    const onKey = (e) => {
      if (editable && (e.ctrlKey || e.metaKey) && !e.altKey && !root.querySelector('.dv-stampdlg, .dv-sigdlg, .dv-dldlg, .dv-tut, .dv-review')) {
        const k = String(e.key).toLowerCase(), inBox = document.activeElement && document.activeElement.matches && document.activeElement.matches('textarea, input, select') && root.contains(document.activeElement);
        if (!inBox && k === 'z' && !e.shiftKey) { e.preventDefault(); histGo(-1); return; }
        if (!inBox && (k === 'y' || (k === 'z' && e.shiftKey))) { e.preventDefault(); histGo(1); return; }
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && String(e.key).toLowerCase() === 'd' && editable && state.selected && !root.querySelector('.dv-stampdlg, .dv-sigdlg, .dv-dldlg')) { e.preventDefault(); duplicateItem(state.selected); return; }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && editable && ['b', 'i', 'u'].includes(String(e.key).toLowerCase()) && selText()) { e.preventDefault(); toggleFmt(selText(), { b: 'bold', i: 'italic', u: 'underline' }[String(e.key).toLowerCase()]); return; }
      if (e.key !== 'Escape') return;
      const sd = root.querySelector('.dv-stampdlg, .dv-sigdlg, .dv-dldlg'); if (sd) { sd.remove(); return; }
      if (emailEl && !emailEl.hidden) { emailEl.hidden = true; return; }
      if (state.tool) { setTool(null); return; }
      close();
    };
    document.addEventListener('keydown', onKey);
    // coming back online: send what is only on this device. Leaving with unsent changes: the browser asks first.
    const onOnline = () => { if (state.dirty && !state.closed) { retryN = 0; saveNow(); } };
    const onBeforeUnload = (e) => { if (editable && state.dirty && !state.closed) { e.preventDefault(); e.returnValue = ''; return ''; } };
    global.addEventListener('online', onOnline); global.addEventListener('beforeunload', onBeforeUnload);
    let rzT = null;
    const onResize = () => { clearTimeout(rzT); rzT = setTimeout(() => { if (state.pdf && Math.abs(fitScale() - state.scale) > 0.01) relayout(); }, 200); };
    global.addEventListener('resize', onResize);

    // ------------------------------------------------------------ phones: pinch to zoom, double-tap, steady toolbar
    let pinch = null, tapStart = null, lastTap = null;
    const tdist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    function zoomAt(cx, cy, target) {
      // change the zoom but keep the spot under the fingers where it is
      const sr = scrollEl.getBoundingClientRect();
      const p0x = scrollEl.scrollLeft + cx - sr.left, p0y = scrollEl.scrollTop + cy - sr.top;
      const r = target / state.zoom;
      state.zoom = target; layoutPages();
      scrollEl.scrollLeft = p0x * r - (cx - sr.left); scrollEl.scrollTop = p0y * r - (cy - sr.top);
    }
    scrollEl.addEventListener('touchstart', (e) => {
      if (e.touches.length === 2 && state.pdf) {
        const t = e.touches, pr = pagesEl.getBoundingClientRect();
        const cx = (t[0].clientX + t[1].clientX) / 2, cy = (t[0].clientY + t[1].clientY) / 2;
        pinch = { d0: tdist(t), z0: state.zoom, cx, cy, scale: 1 };
        pagesEl.style.transformOrigin = (cx - pr.left) + 'px ' + (cy - pr.top) + 'px';
        pagesEl.style.willChange = 'transform';
        tapStart = null;
      } else if (e.touches.length === 1) tapStart = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    }, { passive: true });
    scrollEl.addEventListener('touchmove', (e) => {
      if (!pinch || e.touches.length !== 2) return;
      if (e.cancelable) e.preventDefault();
      const z = Math.max(0.5, Math.min(4, pinch.z0 * tdist(e.touches) / pinch.d0));
      pinch.scale = z / pinch.z0;
      pagesEl.style.transform = 'scale(' + pinch.scale + ')';
    }, { passive: false });
    const endTouch = (e) => {
      if (pinch) {
        if (e.touches.length >= 2) return;
        const pz = pinch; pinch = null;
        pagesEl.style.transform = ''; pagesEl.style.transformOrigin = ''; pagesEl.style.willChange = '';
        if (Math.abs(pz.scale - 1) >= 0.03) {
          // pz.z0 is what the layout is at; zoomAt works from state.zoom, which is unchanged
          zoomAt(pz.cx, pz.cy, Math.max(0.5, Math.min(4, pz.z0 * pz.scale)));
        }
        return;
      }
      // double-tap on empty page: zoom in, or back to fit
      if (e.type !== 'touchend' || e.touches.length || e.changedTouches.length !== 1 || state.tool || !tapStart) return;
      const t = e.changedTouches[0];
      if (Math.hypot(t.clientX - tapStart.x, t.clientY - tapStart.y) > 10) { lastTap = null; return; }
      if (e.target.closest && e.target.closest('.dv-item, .dv-w, button, a, textarea, input, select')) { lastTap = null; return; }
      const now = Date.now();
      if (lastTap && now - lastTap.t < 320 && Math.hypot(t.clientX - lastTap.x, t.clientY - lastTap.y) < 40) {
        lastTap = null; zoomAt(t.clientX, t.clientY, state.zoom > 1.3 ? 1 : 2.2);
      } else lastTap = { t: now, x: t.clientX, y: t.clientY };
    };
    scrollEl.addEventListener('touchend', endTouch); scrollEl.addEventListener('touchcancel', endTouch);

    // Phones: no browser zoom (we do our own), and the screen follows the on-screen keyboard and the address bar,
    // so the toolbar stays exactly where it is.
    const metaVp = document.querySelector('meta[name=viewport]');
    const metaOrig = metaVp ? metaVp.getAttribute('content') : null;
    let vvCleanup = null;
    if (isPhone()) {
      if (metaVp) metaVp.setAttribute('content', 'width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover');
      const vv = global.visualViewport;
      if (vv) {
        const sync = () => { root.style.bottom = 'auto'; root.style.top = vv.offsetTop + 'px'; root.style.height = vv.height + 'px'; };
        vv.addEventListener('resize', sync); vv.addEventListener('scroll', sync); sync();
        vvCleanup = () => { vv.removeEventListener('resize', sync); vv.removeEventListener('scroll', sync); };
      }
      if (editable && statusEl) { const tt = $('.dv-title'); if (tt) tt.appendChild(statusEl); } // save status sits under the title
    }

    function relayout() {
      const top = scrollEl.scrollTop, h = scrollEl.scrollHeight;
      layoutPages();
      scrollEl.scrollTop = h ? top * (scrollEl.scrollHeight / h) : 0;
    }

    async function close() {
      if (state.closed) return;
      state.closed = true;
      global.removeEventListener('popstate', onHistPop);
      global.__mwDvOpen = Math.max(0, (global.__mwDvOpen || 1) - 1);
      if (histPushed) { histPushed = false; global.__mwDvClosing = true; try { history.back(); } catch (_) {} setTimeout(() => { global.__mwDvClosing = false; }, 400); }
      if (editable && state.dirty) { try { await saveNow(); } catch (_) {} }
      document.removeEventListener('keydown', onKey);
      clearTimeout(retryTimer); clearTimeout(hist.timer);
      global.removeEventListener('online', onOnline); global.removeEventListener('beforeunload', onBeforeUnload);
      clearInterval(watchdog);
      global.removeEventListener('resize', onResize);
      if (vvCleanup) vvCleanup();
      if (metaVp && metaOrig != null) metaVp.setAttribute('content', metaOrig);
      if (observer) observer.disconnect();
      try { state.pdf && state.pdf.destroy(); } catch (_) {}
      root.remove();
      document.body.style.overflow = prevOverflow;
      if (o.onClose) o.onClose();
    }

    // ------------------------------------------------------------ boot
    function fail(msg, showDownload) {
      pagesEl.innerHTML = `<div class="dv-fail"><p>${esc(msg)}</p>${showDownload && o.url ? `<p><a class="dv-btn dv-primary" href="${esc(o.url)}" target="_blank" rel="noopener">Download the original file</a></p>` : ''}</div>`;
    }

    (async function boot() {
      try {
        if (editable) {
          state.user = global.MWAuth ? await MWAuth.getUser() : null;
          if (!state.user) { fail('Please sign in to fill in documents.'); return; }
        }
        const [pdfjs] = await Promise.all([loadLibs(editable)]);
        let buf;
        try {
          const res = await fetch(proxied(o.url));
          if (!res.ok) {
            const j = await res.json().catch(() => ({}));
            throw new Error(j.error || 'The document could not be loaded.');
          }
          buf = await res.arrayBuffer();
        } catch (err) {
          fail(err.message || 'The document could not be loaded.', true); return;
        }
        if (!isPdfBytes(buf)) { fail('This file isn’t a PDF, so it can’t be previewed here. You can download it instead.', true); return; }
        state.bytes = new Uint8Array(buf);
        // Normal: the fast path. Phones also draw text as shapes (fonts Safari refuses to load otherwise leave text pages blank).
        // Compatibility mode (used automatically only if a page still comes out blank): no OffscreenCanvas / ImageDecoder / GPU paths. Slower, but works everywhere.
        state.openPdf = (compat) => pdfjs.getDocument(Object.assign({
          data: state.bytes.slice(0),
          standardFontDataUrl: BASE + 'vendor/pdfjs/standard_fonts/',
          iccUrl: BASE + 'vendor/pdfjs/iccs/',
          wasmUrl: BASE + 'vendor/pdfjs/wasm/',
        }, (isPhone() || !modernBrowser()) ? { disableFontFace: true } : {},
        compat ? { disableFontFace: true, isOffscreenCanvasSupported: false, isImageDecoderSupported: false, enableHWA: false } : {},
        global.MW_PDF_OPTS || {})).promise;
        state.pdf = await state.openPdf(false);

        // page sizes up-front so scrolling is stable
        const n = state.pdf.numPages;
        const infos = new Array(n);
        const widgetsByPage = new Array(n).fill(null);
        const batch = 12;
        for (let i = 1; i <= n; i += batch) {
          await Promise.all(Array.from({ length: Math.min(batch, n - i + 1) }, async (_, k) => {
            const pn = i + k;
            const page = await state.pdf.getPage(pn);
            const vp1 = page.getViewport({ scale: 1 });
            infos[pn - 1] = { n: pn, w: vp1.width, h: vp1.height, vp1, rotation: page.rotate || 0 };
            if (editable) {
              try {
                const anns = await page.getAnnotations({ intent: 'display' });
                infos[pn - 1].widgets = anns.filter((a) => a.subtype === 'Widget' && !a.readOnly && a.fieldName).map((a) => {
                  const kind = a.fieldType === 'Tx' ? 'text' : a.fieldType === 'Btn' ? (a.checkBox ? 'check' : a.radioButton ? 'radio' : null) : a.fieldType === 'Ch' ? 'choice' : null;
                  if (!kind) return null;
                  return {
                    kind, name: a.fieldName, vp: viewportRect(vp1, a.rect),
                    multi: !!a.multiLine, value: Array.isArray(a.fieldValue) ? a.fieldValue[0] : a.fieldValue,
                    exportValue: a.buttonValue || a.exportValue || 'Yes', options: a.options, label: a.alternativeText || a.fieldName,
                  };
                }).filter(Boolean);
              } catch (err) { console.warn('[docviewer] annotations', err); infos[pn - 1].widgets = []; }
            }
          }));
        }
        state.pages = infos;
        if (editable) await Promise.all([loadAccountSig(), loadSaved()]);
        btnDownload.disabled = false; if (btnEmail) btnEmail.disabled = false; if (btnReview) btnReview.disabled = false;
        pagesEl.innerHTML = '';
        // open the quick-fill side panel first (desktop) so pages are sized to the space that is left
        if (editable && global.matchMedia && matchMedia('(min-width: 1000px)').matches) $('.dv-profile').hidden = false;
        layoutPages();
        if (editable) {
          const nFields = infos.reduce((a, p) => a + (p.widgets || []).length, 0);
          hintEl.textContent = nFields ? 'This PDF has ' + nFields + ' fillable fields (highlighted). You can also add text, ticks and dates anywhere.' : defaultHint();
          if (state.saveMode === 'local') setStatus('Saved on this device only', 'warn'); else setStatus(state.items.length || Object.keys(state.fields).length ? 'Loaded your saved copy ✓' : '', 'ok');
          loadProfileChips();
          histReset(); setTimeout(() => { if (!state.closed) openTutorial(false); }, 700);
        }
      } catch (err) {
        console.error('[docviewer]', err);
        fail('Sorry, this document could not be opened (' + (err.message || 'unknown error') + ').', true);
      }
    })();

    return { close };
  }

  // Word / Excel / zip files can't be shown in the browser
  function canPreview(d) {
    const s = ((d.format || '') + ' ' + (d.url || '') + ' ' + (d.title || '')).toLowerCase();
    if (/\.(docx?|xlsx?|pptx?|zip|rar|7z|csv|txt|rtf)(\b|$|\?)/.test(s)) return false;
    if (/(msword|wordprocessing|spreadsheet|ms-excel|powerpoint|zip|rar)/.test(s)) return false;
    return !!d.url;
  }

  global.MWDocViewer = { open, canPreview, signaturePad: (opt) => openSigDialog(Object.assign({ host: document.body }, opt || {})) };
})(window);
