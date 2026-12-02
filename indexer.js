/* Depo Word Index core.
 * 1. pagesFromPdf(pdfjsDoc)  -> [{page, lines:[{n, text}]}]   (reads line numbers 1-25 from the margin)
 * 2. pagesFromText(text)     -> same shape, for .txt transcripts (form feeds or numbered lines)
 * 3. buildIndex(pages, opts) -> [{word, count, refs:[[page,line],...]}] sorted A-Z
 * 4. buildPdf(index, opts)   -> Uint8Array: optional 4-up condensed transcript + word index
 * Works in the browser (globals PDFLib) and in Node (require). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('pdf-lib'));
  else root.DepoIndex = factory(root.PDFLib);
})(this, function (PDFLib) {
  // Noise words a reporter's index leaves out. Numbers, names and terms stay in.
  const STOP = new Set(('a about above after again against all am an and any are as at be because been before being ' +
    'below between both but by can could did do does doing down during each few for from further had has have having he ' +
    'her here hers herself him himself his how i if in into is it its itself just me more most my myself no nor not now of ' +
    'off on once only or other our ours ourselves out over own same she should so some such than that the their theirs them ' +
    'themselves then there these they this those through to too under until up very was we were what when where which while ' +
    'who whom why will with would you your yours yourself yourselves q okay ok uh um yeah yes mr mrs ms let\'s i\'m it\'s ' +
    'that\'s don\'t didn\'t i\'ve i\'d you\'re we\'re they\'re wasn\'t isn\'t can\'t won\'t there\'s what\'s').split(/\s+/));

  const MAXLINE = 28; // most transcripts use 25 numbered lines; allow a few more

  /** Group pdf.js text items into visual rows, then read the margin line number. */
  async function pagesFromPdf(doc, { firstPage = null } = {}) {
    const pages = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const pg = await doc.getPage(p);
      const tc = await pg.getTextContent();
      const pageW = pg.getViewport({ scale: 1 }).width;
      const rows = [];
      for (const it of tc.items) {
        if (!it.str || !it.str.trim()) continue;
        const x = it.transform[4], y = it.transform[5];
        let row = rows.find(r => Math.abs(r.y - y) < 2.5);
        if (!row) { row = { y, items: [] }; rows.push(row); }
        row.items.push({ x, s: it.str });
      }
      rows.sort((a, b) => b.y - a.y);
      const lines = [];
      let printedPage = null;
      for (const r of rows) {
        r.items.sort((a, b) => a.x - b.x);
        const text = r.items.map(i => i.s).join(' ').replace(/\s+/g, ' ').trim();
        const m = text.match(/^(\d{1,2})\s+(.*)$/) || (r.items.length === 1 && /^\d{1,2}$/.test(text) ? [text, text, ''] : null);
        // a line number sits in the LEFT margin; a lone number at the top right is the page number
        const leftMargin = r.items[0].x < pageW * 0.3;
        if (m && leftMargin && +m[1] >= 1 && +m[1] <= MAXLINE && (!lines.length || +m[1] > lines[lines.length - 1].n)) {
          lines.push({ n: +m[1], text: m[2] });
        } else if (!lines.length && printedPage === null) {
          const pm = text.match(/(?:^|\bpage\s+)(\d{1,4})\s*$/i);
          if (pm) printedPage = +pm[1];
        }
      }
      pages.push({ page: firstPage != null ? firstPage + p - 1 : (printedPage ?? p), pdfPage: p, lines });
    }
    return pages;
  }

  /** Plain-text transcripts: pages split by form feed, or a line number restarting at 1. */
  function pagesFromText(text, { firstPage = 1 } = {}) {
    const pages = []; let cur = null;
    const push = () => { if (cur && cur.lines.length) pages.push(cur); };
    for (const chunk of text.split('\f')) {
      let last = 0;
      for (const raw of chunk.split(/\r?\n/)) {
        const m = raw.match(/^\s*(\d{1,2})\s+(.*)$/) || raw.match(/^\s*(\d{1,2})\s*$/);
        if (!m) continue;
        const n = +m[1];
        if (n < 1 || n > MAXLINE) continue;
        if (!cur || n <= last) { push(); cur = { page: firstPage + pages.length, lines: [] }; }
        cur.lines.push({ n, text: m[2] || '' });
        last = n;
      }
      push(); cur = null;
    }
    return pages;
  }

  function tokens(line) {
    const out = [];
    const re = /\d{1,2}:\d{2}|\$?\d[\d,]*(?:\.\d+)?%?|[A-Za-z][A-Za-z'’-]*[A-Za-z]|[A-Za-z]/g;
    let m;
    while ((m = re.exec(line))) {
      let w = m[0].replace(/’/g, "'").toLowerCase();
      if (/^[a-z]/.test(w)) w = w.replace(/'s$/, '').replace(/^-+|-+$/g, '');
      w = w.replace(/,$/, '');
      if (w) out.push(w);
    }
    return out;
  }

  /** Word -> sorted unique page:line references. */
  function buildIndex(pages, { stopWords = true, minLength = 1, extraStop = [] } = {}) {
    const stop = new Set([...(stopWords ? STOP : []), ...extraStop.map(s => s.toLowerCase())]);
    const map = new Map();
    for (const pg of pages) for (const ln of pg.lines) {
      for (const w of tokens(ln.text)) {
        if (stop.has(w) || w.length < minLength) continue;
        if (/^[a-z]$/.test(w)) continue; // stray single letters (A., Q. handled by stop list)
        let e = map.get(w); if (!e) map.set(w, e = { word: w, count: 0, refs: [], seen: new Set() });
        e.count++;
        const key = pg.page + ':' + ln.n;
        if (!e.seen.has(key)) { e.seen.add(key); e.refs.push([pg.page, ln.n]); }
      }
    }
    const isNum = w => /^[$\d]/.test(w);
    return [...map.values()].map(({ seen, ...e }) => e).sort((a, b) =>
      (isNum(b.word) - isNum(a.word)) || a.word.localeCompare(b.word, 'en', { numeric: true }));
  }

  /** "7:3,9,14; 9:22" style references, grouped by page. */
  function formatRefs(refs) {
    const byPage = [];
    for (const [p, l] of refs) {
      const last = byPage[byPage.length - 1];
      if (last && last[0] === p) last[1].push(l); else byPage.push([p, [l]]);
    }
    return byPage.map(([p, ls]) => `${p}:${ls.join(',')}`).join('; ');
  }

  /**
   * @param index   output of buildIndex
   * @param o.srcPdf     original transcript bytes (adds the 4-up condensed section)
   * @param o.title      case caption for headers, e.g. "Rivera v. Coastline Freight"
   * @param o.witness    e.g. "Deposition of Dana Whitfield"
   */
  async function buildPdf(index, o = {}) {
    const { PDFDocument, StandardFonts, rgb } = PDFLib;
    const out = await PDFDocument.create();
    out.setTitle(`${o.witness || 'Transcript'} - condensed transcript and word index`);
    out.setProducer('Depo Word Index');
    const font = await out.embedFont(StandardFonts.Helvetica);
    const bold = await out.embedFont(StandardFonts.HelveticaBold);
    const W = 612, H = 792, M = 36;
    const grey = rgb(0.4, 0.4, 0.4), ink = rgb(0, 0, 0);
    const header = (p, label) => {
      p.drawText(o.title || '', { x: M, y: H - 26, size: 8, font: bold, color: ink });
      const t = `${o.witness || ''}${o.witness ? '  |  ' : ''}${label}`;
      p.drawText(t, { x: W - M - font.widthOfTextAtSize(t, 8), y: H - 26, size: 8, font, color: grey });
      p.drawLine({ start: { x: M, y: H - 31 }, end: { x: W - M, y: H - 31 }, thickness: 0.5, color: grey });
    };

    // ---- condensed transcript: 4 pages per sheet (Min-U-Script layout) ----
    let condensedSheets = 0;
    if (o.srcPdf) {
      const src = await PDFDocument.load(o.srcPdf);
      const n = src.getPageCount();
      const emb = await out.embedPages(src.getPages());
      const pageNos = o.pageNumbers || emb.map((_, i) => i + 1);
      const cw = (W - 2 * M - 12) / 2, ch = (H - 2 * M - 20 - 12) / 2;
      for (let i = 0; i < n; i += 4) {
        const p = out.addPage([W, H]); condensedSheets++;
        header(p, `Condensed transcript, pages ${pageNos[i]}-${pageNos[Math.min(i + 3, n - 1)]}`);
        for (let k = 0; k < 4 && i + k < n; k++) {
          const e = emb[i + k], s = Math.min(cw / e.width, (ch - 12) / e.height);
          const col = k < 2 ? 0 : 1, row = k % 2; // column-major, like printed mini-scripts
          const bx = M + col * (cw + 12), by = H - M - 20 - (row + 1) * ch - row * 12;
          p.drawRectangle({ x: bx, y: by, width: cw, height: ch, borderColor: grey, borderWidth: 0.5 });
          p.drawPage(e, { x: bx + (cw - e.width * s) / 2, y: by + 12, xScale: s, yScale: s });
          const lab = `Page ${pageNos[i + k]}`;
          p.drawText(lab, { x: bx + cw - 6 - bold.widthOfTextAtSize(lab, 8), y: by + 3, size: 8, font: bold, color: ink });
        }
      }
    }

    // ---- word index: 3 columns ----
    const cols = 3, gap = 14, colW = (W - 2 * M - gap * (cols - 1)) / cols, fs = 7.5, lh = 9.2;
    const top = H - M - 14, bottom = M + 10;
    let p = null, col = 0, y = 0, sheet = 0;
    const newPage = () => { p = out.addPage([W, H]); sheet++; header(p, `Word Index ${sheet}`); col = 0; y = top; };
    const advance = (need) => { if (y - need < bottom) { col++; y = top; if (col >= cols) newPage(); } };
    const wrap = (text, f, size, width) => {
      const words = text.split(' '); const lines = []; let cur = '';
      for (const w of words) {
        const t = cur ? cur + ' ' + w : w;
        if (f.widthOfTextAtSize(t, size) > width && cur) { lines.push(cur); cur = w; } else cur = t;
      }
      if (cur) lines.push(cur); return lines;
    };
    newPage();
    let letter = '';
    for (const e of index) {
      const L = /^[a-z]/.test(e.word) ? e.word[0].toUpperCase() : '#';
      const refLines = wrap(formatRefs(e.refs), font, fs, colW - 8);
      if (L !== letter) {
        advance(lh * 2.4 + lh * (1 + refLines.length));
        letter = L; y -= lh * 0.6;
        const x = M + col * (colW + gap);
        p.drawRectangle({ x, y: y - 2, width: colW, height: lh + 3, color: rgb(0.92, 0.92, 0.92) });
        p.drawText(L === '#' ? 'Numbers' : L, { x: x + 3, y: y + 0.5, size: 8.5, font: bold, color: ink });
        y -= lh * 1.8;
      }
      advance(lh * (1 + refLines.length));
      const x = M + col * (colW + gap);
      p.drawText(e.word, { x, y, size: fs, font: bold, color: ink });
      const c = `(${e.count})`;
      p.drawText(c, { x: x + bold.widthOfTextAtSize(e.word, fs) + 3, y, size: fs - 1, font, color: grey });
      y -= lh;
      for (const rl of refLines) { p.drawText(rl, { x: x + 8, y, size: fs, font, color: ink }); y -= lh; }
    }
    return { bytes: await out.save(), condensedSheets, indexSheets: sheet };
  }

  return { pagesFromPdf, pagesFromText, buildIndex, buildPdf, formatRefs, tokens, STOP };
});
