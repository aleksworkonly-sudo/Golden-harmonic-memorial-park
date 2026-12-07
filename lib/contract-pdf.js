// Turns the contract HTML (built by contract-forms.js, the same text that is printed) into a real, text-based A4 PDF.
// Only the small set of tags that contract-forms.js produces is understood. Uses the vendored pdf-lib (no install step).
'use strict';
const { PDFDocument, StandardFonts, rgb } = require('./vendor/pdf-lib/pdf-lib.min.js');

const K = 0.8; // CSS px -> PDF points (12.5px body text becomes 10pt)
const ent = (s) => s.replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
const VOID = new Set(['br', 'hr', 'img', 'meta', 'link', 'input']);

function parse(html) {
  const bm = /<body[^>]*>([\s\S]*)<\/body\s*>/i.exec(html);
  const body = (bm ? bm[1] : html).replace(/<style[\s\S]*?<\/style\s*>/gi, '');
  const root = { tag: 'root', attrs: {}, kids: [] };
  const stack = [root];
  const re = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)([^>]*)>|([^<]+)/g;
  let m;
  while ((m = re.exec(body))) {
    if (m[4] !== undefined) { stack[stack.length - 1].kids.push({ text: ent(m[4]) }); continue; }
    const tag = m[2].toLowerCase();
    if (m[1] === '/') { for (let i = stack.length - 1; i > 0; i--) if (stack[i].tag === tag) { stack.length = i; break; } continue; }
    const attrs = {};
    m[3].replace(/([a-zA-Z-]+)\s*=\s*"([^"]*)"/g, (_, k, v) => { attrs[k.toLowerCase()] = v; return ''; });
    const node = { tag, attrs, kids: [] };
    stack[stack.length - 1].kids.push(node);
    if (!VOID.has(tag)) stack.push(node);
  }
  return root;
}
const cls = (n) => new Set((n.attrs && n.attrs.class || '').split(/\s+/).filter(Boolean));
const css = (n, prop) => { const m = new RegExp('(?:^|;)\\s*' + prop + '\\s*:\\s*([^;]+)', 'i').exec(n.attrs && n.attrs.style || ''); return m ? m[1].trim() : ''; };
const pxOf = (n, prop) => { const v = css(n, prop); const m = /^(-?[\d.]+)px$/.exec(v); return m ? parseFloat(m[1]) : 0; };
const textOf = (n) => n.text !== undefined ? n.text : n.kids.map(textOf).join('');

async function renderPdf(html, { title = 'Contract', ref = '', logo = null } = {}) {
  const doc = await PDFDocument.create();
  doc.setTitle(title); doc.setAuthor('Golden Harmonic Memorial Park'); doc.setCreator('Golden Harmonic Memorial Park');
  const F = { r: await doc.embedFont(StandardFonts.TimesRoman), b: await doc.embedFont(StandardFonts.TimesRomanBold),
    i: await doc.embedFont(StandardFonts.TimesRomanItalic), bi: await doc.embedFont(StandardFonts.TimesRomanBoldItalic) };
  const okChars = new Set(F.r.getCharacterSet());
  const safe = (s) => Array.from(String(s).replace(/₱/g, 'PHP ').replace(/[–—]/g, '-').replace(/ /g, ' ')).map((ch) => (okChars.has(ch.codePointAt(0)) ? ch : '?')).join('');
  const PW = 595.28, PH = 841.89, ML = 45.4, MT = 51, MB = 60, W = PW - 2 * ML;
  const BASE = 12.5 * K, LH = 1.45;
  let page, y, dry = false;
  const GREEN = rgb(0.184, 0.365, 0.298), GOLD = rgb(0.788, 0.635, 0.294);
  let logoImg = null; if (logo) { try { logoImg = await doc.embedPng(logo); } catch (e) { logoImg = null; } }
  let first = true;
  const newPage = () => {
    page = doc.addPage([PW, PH]); y = PH - MT;
    page.drawRectangle({ x: 0, y: PH - 9, width: PW, height: 9, color: GREEN });
    page.drawRectangle({ x: 0, y: PH - 12, width: PW, height: 2, color: GOLD });
    if (first) {
      first = false;
      if (logoImg) { const s = 54; page.drawImage(logoImg, { x: PW / 2 - s / 2, y: y - s + 12, width: s, height: s }); y -= s + 6; }
    }
  };
  const ensure = (h) => { if (!dry && y - h < MB) newPage(); };
  // pdf-lib measures with kerning but draws without it, so add up single characters to match what is drawn.
  const cw1 = {};
  const width = (font, size, t) => { let s = 0; for (const ch of t) { const k = font + ch; if (cw1[k] === undefined) cw1[k] = F[font].widthOfTextAtSize(ch, 1000); s += cw1[k]; } return s * size / 1000; };
  const black = rgb(0, 0, 0);
  const line = (x1, y1, x2, y2, th = 0.6) => { if (!dry) page.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness: th, color: black }); };
  const text = (t, x, by, font, size, color = black) => { if (!dry && t) page.drawText(t, { x, y: by, size, font: F[font], color }); };

  function tokens(nodes, st, out) {
    for (const n of nodes) {
      if (n.text !== undefined) {
        for (const p of n.text.split(/(\s+)/)) { if (!p) continue; out.push(/^\s+$/.test(p) ? { gap: true, st } : { word: safe(p), st }); }
      } else if (n.tag === 'br') out.push({ br: true });
      else if (n.tag === 'b' || n.tag === 'strong') tokens(n.kids, { ...st, font: st.font === 'i' ? 'bi' : 'b' }, out);
      else if (n.tag === 'i' || n.tag === 'em') tokens(n.kids, { ...st, font: st.font === 'b' ? 'bi' : 'i' }, out);
      else if (n.tag === 'span' && cls(n).has('b')) out.push({ field: true, word: safe(textOf(n)).trim(), min: (pxOf(n, 'min-width') || 90) * K, st: { ...st, font: 'b' } });
      else tokens(n.kids, st, out);
    }
  }
  const atomW = (a) => a.items.reduce((s, t) => s + t.w, 0);
  // Wraps tokens into lines of atoms (words glued together stay together) and returns the lines.
  function layoutLines(nodes, st, avail) {
    const toks = []; tokens(nodes, st, toks);
    const lines = []; let cur = { atoms: [], gap: false, hard: false }; let atom = null;
    const gapW = () => width(st.font === 'bi' ? 'b' : st.font, st.size, ' ');
    const flushAtom = () => {
      if (!atom) return;
      const w = atomW(atom), used = cur.atoms.reduce((s, a) => s + a.w, 0) + gapW() * Math.max(0, cur.atoms.length - 1);
      if (cur.atoms.length && used + gapW() + w > avail) { lines.push(cur); cur = { atoms: [], gap: false, hard: false }; }
      cur.atoms.push({ ...atom, w }); atom = null;
    };
    for (const t of toks) {
      if (t.br) { flushAtom(); cur.hard = true; lines.push(cur); cur = { atoms: [], gap: false, hard: false }; continue; }
      if (t.gap) { flushAtom(); cur.gap = true; continue; }
      const w = t.field ? Math.max(width('b', t.st.size, t.word), t.min) + 6 * K : width(t.st.font, t.st.size, t.word);
      if (!atom) atom = { items: [] };
      atom.items.push({ ...t, w });
    }
    flushAtom();
    if (cur.atoms.length || cur.gap) { cur.last = true; lines.push(cur); } else if (lines.length) lines[lines.length - 1].last = true;
    return lines;
  }
  function drawLine(l, x, avail, st, justify) {
    const gw = width(st.font === 'bi' ? 'b' : st.font, st.size, ' ');
    const n = l.atoms.length, used = l.atoms.reduce((s, a) => s + a.w, 0) + gw * Math.max(0, n - 1);
    let extra = 0, cx = x;
    if (st.align === 'center') cx = x + Math.max(0, (avail - used) / 2);
    else if (justify && !l.last && !l.hard && n > 1) extra = (avail - used) / (n - 1);
    const by = y - st.size;
    for (const a of l.atoms) {
      let ax = cx;
      for (const t of a.items) {
        if (t.field) {
          text(t.word, ax + 3 * K, by, 'b', t.st.size);
          line(ax, by - 2.2, ax + t.w, by - 2.2, 0.6);
        } else text(t.word, ax, by, t.st.font, t.st.size, st.color);
        ax += t.w;
      }
      cx += a.w + gw + extra;
    }
  }
  // A paragraph of inline content. o: {x,w,size,font,align,justify,before,after,color}
  function para(nodes, o) {
    const st = { font: o.font || 'r', size: o.size || BASE, align: o.align || 'left', color: o.color || black };
    y -= (o.before || 0);
    const lh = st.size * LH;
    for (const l of layoutLines(nodes, st, o.w)) { ensure(lh); drawLine(l, o.x, o.w, st, o.justify); y -= lh; }
    y -= (o.after || 0);
  }
  function listBlock(n, x, w) {
    const ordered = n.tag === 'ol'; let i = 0;
    for (const li of n.kids.filter((k) => k.tag === 'li')) {
      i++; const ix = x + 34 * K, st = { font: 'r', size: BASE }; const lh = BASE * LH;
      ensure(lh); text(ordered ? i + '.' : '•', ix - 14 * K - (ordered ? 2 : 0), y - BASE, 'r', BASE);
      para(li.kids, { x: ix, w: w - 34 * K, after: 2 * K }); void st;
    }
    y -= 3 * K;
  }
  function tableBlock(n, x, w) {
    const rows = [];
    const walk = (nd) => { for (const k of nd.kids || []) { if (k.tag === 'tr') rows.push(k.kids.filter((c) => c.tag === 'td' || c.tag === 'th')); else walk(k); } };
    walk(n);
    const cols = Math.max(...rows.map((r) => r.length), 1), cw = w / cols, pad = 6 * K;
    y -= 8 * K;
    for (const r of rows) {
      const cells = r.map((c) => { const st = { font: c.tag === 'th' ? 'b' : 'r', size: BASE, align: 'left', color: black }; return { st, lines: layoutLines(c.kids, st, cw - 2 * pad) }; });
      const rh = Math.max(26 * K + 2 * pad, ...cells.map((c) => c.lines.length * BASE * LH + 2 * pad));
      ensure(rh);
      if (!dry) {
        r.forEach((_, i) => page.drawRectangle({ x: x + i * cw, y: y - rh, width: cw, height: rh, borderColor: black, borderWidth: 0.7 }));
        const saveY = y;
        cells.forEach((c, i) => { y = saveY - pad; for (const l of c.lines) { drawLine(l, x + i * cw + pad, cw - 2 * pad, c.st, false); y -= BASE * LH; } });
        y = saveY;
      }
      y -= rh;
    }
    y -= 8 * K;
  }
  // A column inside the signature block: inline text with <br>, and .sl signature lines.
  function columnBlock(n, x, w) {
    let buf = [];
    const flush = () => { if (buf.some((b) => b.text === undefined || b.text.trim() || b.text.length)) para(buf, { x, w }); buf = []; };
    for (const k of n.kids) {
      if (k.tag === 'div' && cls(k).has('sl')) {
        flush();
        const label = safe(textOf(k.kids.find((c) => c.tag === 'span') || { text: '' })).trim();
        const lw = width('r', BASE, label), by = y - 17 * K;
        text(label, x, by, 'r', BASE); line(x + lw + 5 * K, by - 1, x + w, by - 1, 0.6); y -= 30 * K;
      } else buf.push(k);
    }
    flush();
  }
  function sigBlock(n, x, w) {
    const cols = n.kids.filter((k) => k.tag === 'div'), gap = 30 * K, cw = (w - gap * (cols.length - 1)) / (cols.length || 1);
    y -= 14 * K; const start = y; let end = y;
    cols.forEach((c, i) => { y = start; columnBlock(c, x + i * (cw + gap), cw); end = Math.min(end, y); });
    y = end;
  }
  function block(n, x, w) {
    if (n.text !== undefined) { if (n.text.trim()) para([n], { x, w, justify: true, before: 4 * K, after: 4 * K }); return; }
    const c = cls(n);
    if (c.has('deco')) return; // screen/print letterhead only; the PDF draws its own
    switch (n.tag) {
      case 'h1': para(n.kids, { x, w, size: 17 * K, font: 'b', align: 'center' }); break;
      case 'h2': para(n.kids, { x, w, size: 14 * K, font: 'b', align: 'center', before: 2 * K, after: 2 * K }); break;
      case 'h3': ensure(BASE * LH * 3); para(n.kids, { x, w, font: 'b', before: 12 * K, after: 3 * K }); break;
      case 'p': { const ml = pxOf(n, 'margin-left') * K, center = /center/i.test(css(n, 'text-align'));
        para(n.kids, { x: x + ml, w: w - ml, align: center ? 'center' : 'left', justify: !center, before: 4 * K, after: 4 * K }); break; }
      case 'ul': case 'ol': listBlock(n, x, w); break;
      case 'table': tableBlock(n, x, w); break;
      case 'div':
        if (c.has('sub')) { para(n.kids, { x, w, font: 'i', align: 'center', after: 12 * K }); break; }
        if (c.has('kv')) { y -= 4 * K; for (const k of n.kids) if (k.tag === 'div') para(k.kids, { x: x + 36 * K, w: w - 36 * K, before: 2 * K, after: 2 * K }); y -= 4 * K; break; }
        if (c.has('sig')) { sigBlock(n, x, w); break; }
        if (c.has('foot')) { para(n.kids, { x, w, size: 10 * K, color: rgb(0.27, 0.27, 0.27), before: 18 * K }); break; }
        if (c.has('keep')) {
          dry = true; const y0 = y; for (const k of n.kids) block(k, x, w); const h = y0 - y; dry = false; y = y0;
          ensure(h);
        }
        if (c.has('pb') && !dry) newPage();
        if (css(n, 'height')) { y -= pxOf(n, 'height') * K; break; }
        for (const k of n.kids) block(k, x, w);
        break;
      default: for (const k of n.kids || []) block(k, x, w);
    }
  }

  newPage();
  for (const k of parse(html).kids) block(k, ML, W);
  const pages = doc.getPages();
  pages.forEach((p, i) => {
    p.drawLine({ start: { x: ML, y: 44 }, end: { x: PW - ML, y: 44 }, thickness: 0.6, color: GOLD });
    const left = 'Golden Harmonic Memorial Park  |  Taytay, Palawan', right = (ref ? ref + '   |   ' : '') + 'Page ' + (i + 1) + ' of ' + pages.length;
    p.drawText(left, { x: ML, y: 30, size: 8, font: F.r, color: rgb(0.4, 0.4, 0.4) });
    p.drawText(right, { x: PW - ML - width('r', 8, right), y: 30, size: 8, font: F.r, color: rgb(0.4, 0.4, 0.4) });
  });
  return Buffer.from(await doc.save());
}

module.exports = { renderPdf };
