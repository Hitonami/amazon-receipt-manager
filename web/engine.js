// PDFの本文書き換えエンジン。画面には依存しない（Nodeでもブラウザでも動く）。
// 座標はすべて「表示座標」（左上原点、pt）。PDFに書くときだけ逆変換する。
let M; // MuPDF
export function init(mupdf) { M = mupdf; }

const mul = (a, b) => [a[0]*b[0]+a[1]*b[2], a[0]*b[1]+a[1]*b[3], a[2]*b[0]+a[3]*b[2], a[2]*b[1]+a[3]*b[3], a[4]*b[0]+a[5]*b[2]+b[4], a[4]*b[1]+a[5]*b[3]+b[5]];
const inv = m => { const d = m[0]*m[3]-m[1]*m[2]; return [m[3]/d, -m[1]/d, -m[2]/d, m[0]/d, (m[2]*m[5]-m[3]*m[4])/d, (m[1]*m[4]-m[0]*m[5])/d]; };
const n4 = v => { const s = v.toFixed(4); return +s === 0 ? '0' : s.replace(/\.?0+$/, ''); };
const median = a => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
const hex = (v, n) => v.toString(16).padStart(n * 2, '0');
export const isCJK = c => /[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF\u{20000}-\u{3FFFF}]/u.test(c);
const isWord = c => c && !isCJK(c) && !/\s/.test(c);
const NO_START = new Set('、。，．・：；？！゛゜ヽヾゝゞ々ー’”）〕］｝〉》」』】°′″℃％ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮヵヶ,.:;?!)]}%');
const NO_END = new Set('‘“（〔［｛〈《「『【([{');
// 部首・互換漢字の符号（⼤ など）は、見た目が同じ通常の漢字に直す
const norm = c => /[\u2E80-\u2FDF\uF900-\uFAFF]/.test(c) ? c.normalize('NFKC') : c;
// 「同じ書体」とみなす名前。サブセット記号や表記のゆれ、TeX書体のデザインサイズ（CMR10 と CMR12 など）を無視する
const family = s => { s = s.replace(/^[A-Z]{6}\+/, '').replace(/-(Identity|UniJIS|90ms|RKSJ).*$/i, ''); return (/^(CM|SF|LM|EC|TC|CMB)[A-Z]*\d+/i.test(s) ? s.replace(/\d+/g, '') : s).toLowerCase().replace(/[-_, ]/g, '').replace(/(ps)?mt$/, ''); };
const isLatin = c => /[\u0021-\u024F\u2010-\u2026]/.test(c), isDigit = c => /[0-9]/.test(c);
const script = c => isLatin(c) ? 'L' : isCJK(c) ? 'J' : 'O';
const baseName = s => s.replace(/^[A-Z]{6}\+/, '');

// 元の書体に無い文字を補う書体
export const FALLBACK = {
  'serif-jp':   { label: '明朝（Noto Serif JP）', file: 'fonts/NotoSerifJP-Regular.ttf', bold: 'fonts/NotoSerifJP-Bold.ttf' },
  'sans-jp':    { label: 'ゴシック（Noto Sans JP）', file: 'fonts/NotoSansJP-Regular.ttf', bold: 'fonts/NotoSansJP-Bold.ttf' },
  'times':      { label: 'Times', std: ['Times-Roman', 'Times-Bold', 'Times-Italic', 'Times-BoldItalic'] },
  'helvetica':  { label: 'Helvetica', std: ['Helvetica', 'Helvetica-Bold', 'Helvetica-Oblique', 'Helvetica-BoldOblique'] },
  'courier':    { label: 'Courier', std: ['Courier', 'Courier-Bold', 'Courier-Oblique', 'Courier-BoldOblique'] },
};

/* ---------- 書体 ---------- */
class DocFont { // PDFに元から入っている書体。文字コードを総当たりして「文字→コード」の表を作る
  constructor(ed, num, name) { this.ed = ed; this.num = num; this.name = name; this.base = baseName(name); this.map = null; }
  get ref() { return this.ed.doc.newIndirect(this.num); }
  probe() {
    if (this.map) return;
    this.map = new Map(); this.gids = new Map(); this.codes = new Map();
    const doc = this.ed.scratch(), f = doc.newIndirect(this.num);
    const type0 = f.get('Subtype').asName() === 'Type0', nb = type0 ? 2 : 1, max = type0 ? 65536 : 256;
    const S = 1000;
    let s = 'BT\n';
    for (let c = 0; c < max; c++) s += `/F ${S} Tf 1 0 0 1 0 ${c} Tm <${hex(c, nb)}${hex(c, nb)}> Tj\n`;
    s = s.replaceAll(`/F ${S} Tf `, '').replace('BT\n', `BT /F ${S} Tf\n`) + 'ET';
    const pg = doc.addPage([0, 0, 1000, max], 0, { Font: { F: f } }, s);
    doc.insertPage(0, pg);
    const page = doc.loadPage(0), hits = new Map();
    const dev = new M.Device({ fillText: (t, ctm) => t.walk({ showGlyph: (font, trm, gid, uni) => {
      const m = mul(trm, ctm), code = Math.round(max - m[5]);
      let h = hits.get(code); if (!h) hits.set(code, h = []);
      h.push([m[4], gid, uni]);
    } }), ignoreText() {} });
    try { page.run(dev, M.Matrix.identity); } catch { }
    dev.close(); page.destroy(); doc.deletePage(0);
    // Type 3 では、欠けた字形に「豆腐」（g0 / .notdef）が割り当てられていることがある
    const bad = new Set();
    if (f.get('Subtype').asName() === 'Type3') {
      const df = f.get('Encoding', 'Differences'), cp = f.get('CharProcs'), good = new Set(); let n = 0;
      if (df.isArray()) df.forEach(o => { if (o.isNumber()) n = o.asNumber(); else { const nm = o.asName(); if (!/^(g0|\.notdef)$/.test(nm) && !cp.get(nm).isNull()) good.add(n); n++; } });
      if (good.size) for (let c = 0; c < 256; c++) if (!good.has(c)) bad.add(c);
    }
    for (const [code, all] of hits) {
      // 1文字のコードが複数の文字を表す場合（合字）、2文字目以降は字形番号が -1 で届く
      const h = all.filter(g => g[1] >= 0), n = all.length / 2;
      if (h.length !== 2) continue;
      const [[x0, gid, uni], [x1]] = h, e = { code, nb, gid, w: (x1 - x0) / S, uni };
      if (n > 1) e.text = all.slice(0, n).map(g => String.fromCodePoint(Math.max(g[2], 1))).join('');
      else if (LIGU[uni]) e.text = LIGU[uni];
      this.codes.set(code, e);
      if (!this.gids.has(gid)) this.gids.set(gid, []);
      this.gids.get(gid).push(e);
      if (uni > 0 && uni !== 0xFFFD && !bad.has(code) && (gid > 0 || bad.size) && !e.text) { for (const c of new Set([String.fromCodePoint(uni), norm(String.fromCodePoint(uni))])) if (!this.map.has(c)) this.map.set(c, e); }
    }
  }
  byGid(gid, uni) { this.probe(); const l = this.gids.get(gid); return l && (l.find(e => e.uni === uni) || l[0]); }
  enc(c) {
    const s = this.seen?.get(c); if (s) return s; // 本文で実際に使われている文字は、そのコードをそのまま使う
    this.probe(); const e = this.map.get(c); if (!e) return null;
    if (e.ok === undefined) e.ok = c === ' ' || c === '\u3000' || this.visible(e);
    return e.ok ? e : null;
  }
  // サブセット化で字形だけ抜けていることがあるので、実際に描いて確かめる
  visible(e) {
    const doc = this.ed.scratch();
    try {
      doc.insertPage(0, doc.addPage([0, 0, 120, 120], 0, { Font: { F: doc.newIndirect(this.num) } }, `BT /F 60 Tf 30 36 Td <${hex(e.code, e.nb)}> Tj ET`));
      const page = doc.loadPage(0), px = page.toPixmap(M.Matrix.identity, M.ColorSpace.DeviceGray, false), ok = px.getPixels().some(v => v < 245);
      px.destroy(); page.destroy(); doc.deletePage(0); return ok;
    } catch { return false; }
  }
}
class AddedFont { // こちらで追加する書体
  constructor(ed, id, font, bold, italic) { Object.assign(this, { ed, id, font, bold, italic, name: font.getName(), added: true }); this.base = this.name; this.cache = new Map(); this.used = new Map(); }
  get ref() {
    if (!this._ref) { // 元に戻した結果、書体が消えていたら入れ直す
      const d = new M.PDFDocument();
      this._ref = this.ed.doc.graftObject(d.addFont(this.font));
      this._op = this.ed.at + 1;
    }
    return this._ref;
  }
  enc(c) {
    if (this.cache.has(c)) return this.cache.get(c);
    const gid = this.font.encodeCharacter(c.codePointAt(0));
    const e = gid ? { code: gid, nb: 2, gid, w: this.font.advanceGlyph(gid), uni: c.codePointAt(0) } : null;
    this.cache.set(c, e); return e;
  }
  byGid(gid) { return { code: gid, nb: 2, gid, w: this.font.advanceGlyph(gid) }; }
}

/* ---------- 編集対象の文書 ---------- */
export class Editor {
  constructor(bytes, { password, loadFont } = {}) {
    this.loadFont = loadFont; this.password = password;
    this.doc = M.Document.openDocument(bytes, 'application/pdf');
    if (!this.doc.isPDF()) throw new Error('NOT_PDF');
    if (this.doc.needsPassword() && !this.doc.authenticatePassword(password || '')) throw new Error('PASSWORD');
    if (!this.doc.hasPermission('edit')) throw new Error('NO_EDIT');
    this.bytes = bytes; this.fonts = []; this.byPtr = new Map(); this.keep = []; this.added = new Map(); this.pages = new Map();
    this.identifyFonts();
    this.doc.enableJournal();
  }
  get count() { return this.doc.countPages(); }
  pos() { return this.doc.getJournal().position; }
  scratch() {
    if (!this._s) { this._s = M.Document.openDocument(this.bytes, 'application/pdf'); if (this._s.needsPassword()) this._s.authenticatePassword(this.password || ''); }
    return this._s;
  }
  // MuPDF内部の書体とPDFの書体オブジェクトを対応づける
  identifyFonts() {
    const doc = this.doc, list = [];
    for (let i = 1; i < doc.countObjects(); i++) {
      try {
        const o = doc.newIndirect(i).resolve();
        if (!o.isDictionary() || o.isStream()) continue;
        const t = o.get('Type'), s = o.get('Subtype');
        if (!t.isName() || t.asName() !== 'Font' || !s.isName() || /^CIDFont/.test(s.asName())) continue;
        const b = o.get('BaseFont');
        let nm = b.isName() ? b.asName() : '';
        if (!nm) { const d = o.get('FontDescriptor', 'FontName'), n = o.get('Name'); nm = d.isName() ? d.asName() : n.isName() ? n.asName() : 'F' + i; }
        list.push(new DocFont(this, i, nm));
      } catch { }
    }
    this.fonts = list;
    if (!list.length) return;
    const res = {}; let s = 'BT\n';
    list.forEach((f, i) => { res['F' + i] = f.ref; const o = f.ref.get('FirstChar'), c = o.isNumber() ? o.asNumber() : 33; s += `/F${i} 1 Tf 1 0 0 1 0 ${i} Tm <${f.ref.get('Subtype').asName() === 'Type0' ? '00210021' : hex(c & 255, 1)}> Tj\n`; });
    const n = doc.countPages();
    doc.insertPage(n, doc.addPage([0, 0, 100, list.length], 0, { Font: res }, s + 'ET'));
    const page = doc.loadPage(n);
    const see = (t, ctm) => t.walk({ showGlyph: (font, trm) => {
      const m = mul(trm, ctm), f = list[Math.round(list.length - m[5])];
      if (f && !this.byPtr.has(font.pointer)) { this.byPtr.set(font.pointer, f); this.keep.push(font); f.info(font); }
    } });
    DocFont.prototype.info = function (font) { this.serif = /sans|goth|ゴシック|arial|helvet|meiryo|calibri|^CMSS/i.test(this.base) ? false : font.isSerif() || /serif|mincho|ming|roman|times|^CM(?!TT)|明朝/i.test(this.base); this.bold = font.isBold() || /bold|^CMBX/i.test(this.base); this.italic = font.isItalic() || /ital|obli|^CM(TI|MI|SL)/i.test(this.base); this.mono = font.isMono(); };
    try { page.run(new M.Device({ fillText: see, ignoreText: see }), M.Matrix.identity); } catch { }
    page.destroy(); doc.deletePage(n);
  }
  fontFor(font) {
    let f = this.byPtr.get(font.pointer);
    if (!f) {
      const nm = font.getName();
      f = [...this.added.values()].find(a => a.name === nm || baseName(nm) === a.name) || this.fonts.find(a => a.name === nm) || this.fonts.find(a => a.base === baseName(nm));
      if (f) { this.byPtr.set(font.pointer, f); this.keep.push(font); }
    }
    return f;
  }
  async fallback(id, bold, italic) {
    const d = FALLBACK[id]; if (d.std === undefined) italic = false;
    const key = id + (bold ? 'B' : '') + (italic ? 'I' : '');
    if (this.added.has(key)) return this.added.get(key);
    let font;
    if (d.std) font = new M.Font(d.std[(bold ? 1 : 0) + (italic ? 2 : 0)]);
    else { const nm = (bold ? d.bold : d.file).match(/([^/]+)\.ttf/)[1]; font = new M.Font(nm, await this.loadFont(bold ? d.bold : d.file)); }
    const f = new AddedFont(this, id, font, !!bold, !!italic);
    if (!d.std) f.serif = id === 'serif-jp'; else f.serif = id === 'times';
    this.added.set(key, f); return f;
  }

  /* ---------- 本文の読み取り ---------- */
  page(i) {
    if (this.pages.has(i)) return this.pages.get(i);
    const page = this.doc.loadPage(i), glyphs = new Map();
    const see = (t, ctm, cs, color) => t.walk({ showGlyph: (font, trm, gid, uni) => {
      if (gid < 0) return;
      const m = mul(trm, ctm), k = Math.round(m[4] * 10) + ',' + Math.round(m[5] * 10);
      const f = this.fontFor(font);
      if (!glyphs.has(k)) glyphs.set(k, []);
      glyphs.get(k).push({ m, gid, uni, f });
    } });
    // 表の罫線。セルをまたいで文字をつなげないために使う
    const vr = [], hr = [], NOSTROKE = new M.StrokeState({ lineWidth: 0, lineCap: 'Butt', lineJoin: 'Miter', miterLimit: 10 });
    const rule = b => {
      if (vr.length > 4000 || hr.length > 4000) return;
      if (b[3] - b[1] > 5) vr.push([b[0], b[1], b[3]], [b[2], b[1], b[3]]);
      if (b[2] - b[0] > 10) hr.push([b[1], b[0], b[2]], [b[3], b[0], b[2]]);
    };
    const dev = new M.Device({ fillText: see, strokeText: (t, s, ctm) => see(t, ctm), ignoreText: see, clipText: see, fillPath: (p, eo, ctm) => rule(p.getBounds(NOSTROKE, ctm)), strokePath: (p, st, ctm) => rule(p.getBounds(st, ctm)), clipStrokeText: (t, s, ctm) => see(t, ctm) });
    page.run(dev, M.Matrix.identity); dev.close();
    const at = (x, y, c) => {
      let best = null, bd = 0.12, X = Math.round(x * 10), Y = Math.round(y * 10);
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const g of glyphs.get((X + a) + ',' + (Y + b)) || []) {
        const d = Math.hypot(g.m[4] - x, g.m[5] - y) - (g.uni === c.charCodeAt(0) ? 0.05 : 0);
        if (d < bd) { bd = d; best = g; }
      }
      return best;
    };
    const lines = []; let line, block = 0, skipped = 0;
    const st = page.toStructuredText('preserve-whitespace');
    st.walk({
      beginTextBlock: () => { block++; },
      beginLine: (bbox, wmode, dir) => { line = { block, chars: [], ok: wmode === 0 && dir[0] > 0.999 }; },
      onChar: (c, o, font, size, q, color) => {
        const g = c === ' ' ? null : at(o[0], o[1], c);
        if (g && g.uni > 0xFFFF) c = String.fromCodePoint(g.uni);
        c = norm(c);
        line.chars.push({ c, x: o[0], y: o[1], x1: q[2], size, color: toRGB(color), g, f: g?.f || this.fontFor(font) });
      },
      endLine: () => { if (line.ok && line.chars.some(c => c.c.trim())) lines.push(line); else if (!line.ok) skipped++; },
    });
    st.destroy();
    const b = page.getBounds();
    const pg = { index: i, w: b[2] - b[0], h: b[3] - b[1], x0: b[0], y0: b[1], units: this.group(lines, vr, hr), skipped };
    page.destroy(); this.pages.set(i, pg); return pg;
  }
  group(raw, vr = [], hr = []) {
    const wall = (a, b, y) => vr.some(v => v[0] > a - 0.5 && v[0] < b + 0.5 && v[1] < y && v[2] > y - 1);
    if (vr.length) raw = raw.flatMap(r => {
      const out = [{ ...r, chars: [] }]; let p = null;
      for (const c of r.chars) { if (p && c.c.trim() && c.x - p.x1 > c.size * 0.08 && wall(p.x1 - p.size * 0.1, c.x, c.y - c.size * 0.3)) out.push({ ...r, chars: [] }); out[out.length - 1].chars.push(c); if (c.c.trim()) p = c; }
      return out.filter(o => o.chars.some(c => c.c.trim()));
    });
    // 1) 行を整える
    const lines = [];
    for (const r of raw) {
      let ch = r.chars;
      while (ch.length && !ch[ch.length - 1].c.trim()) ch.pop();
      while (ch.length && !ch[0].c.trim()) ch.shift();
      const big = Math.max(...ch.map(c => c.size));
      const main = ch.filter(c => c.size > big * 0.8);
      const y = median(main.map(c => Math.round(c.y * 100) / 100));
      const size = median(ch.map(c => c.size));
      for (let i = 0; i < ch.length; i++) {
        const c = ch[i], nx = ch[i + 1];
        c.rise = c.y - y;
        if (c.g && c.f) { const e = c.f.byGid(c.g.gid, c.g.uni); if (e) { c.code = e.code; c.nb = e.nb; c.w = e.w; if (!e.text && c.f.codes) (c.f.seen ||= new Map()).set(c.c, e); } c.m = c.g.m.slice(0, 4); }
        else if (c.f && c.c !== ' ') { const e = c.f.enc(c.c); if (e) { c.code = e.code; c.nb = e.nb; c.w = e.w; } }
        if (c.c !== ' ' && c.g && !(c.code >= 0)) c.stuck = true;
        if (!c.m) c.m = ch[i - 1]?.m && ch[i - 1].size === c.size ? ch[i - 1].m : [c.size, 0, 0, -c.size];
        c.nat = c.w !== undefined ? c.w * c.m[0] : c.x1 - c.x;
        c.adv = nx ? nx.x - c.x : c.nat;
        delete c.g;
      }
      // 合字（fi など）: 位置の一致しない後続文字を、先頭の文字にまとめる
      for (let i = 0; i < ch.length; i++) if (ch[i].code >= 0 && !ch[i].lig) {
        const e = ch[i].f?.codes?.get(ch[i].code), full = e?.text;
        if (full && ch.slice(i, i + full.length).map(c => c.c).join('') === full) {
          const id = {}, parts = ch.slice(i, i + full.length);
          parts.forEach((p, k) => { p.lig = id; p.ligAt = k; p.ligN = full.length; p.f = ch[i].f; p.m = ch[i].m; });
        }
      }
      const last = ch[ch.length - 1], x0 = ch[0].x, x1 = Math.max(last.x + last.nat, last.lig ? last.x1 : 0);
      const L = { block: r.block, chars: ch, y, size, x0, x1 };
      const p = lines[lines.length - 1];
      if (p && (p.block === L.block || x0 - p.x1 < size * 0.3) && !wall(p.x1 - 0.5, x0, y - size * 0.3) && Math.abs(p.y - y) < size * 0.15 && x0 - p.x1 > -size * 0.3 && x0 - p.x1 < size * 1.0) {
        const l = p.chars[p.chars.length - 1]; l.adv = l.nat;
        if (x0 - p.x1 > size * 0.12 && !(isCJK(l.c) && isCJK(ch[0].c))) p.chars.push({ ...l, c: ' ', code: undefined, w: undefined, lig: null, x: p.x1, adv: x0 - p.x1, nat: x0 - p.x1, x1: x0 });
        else l.adv = x0 - l.x;
        p.chars.push(...ch); p.x1 = x1;
      } else lines.push(L);
    }
    // 2) 段落にまとめる
    const units = []; let u = null;
    lines.forEach((L, i) => {
      let join = false;
      if (u) {
        const p = u.lines[u.lines.length - 1], d = L.y - p.y, s = Math.max(L.size, p.size);
        const row = (a) => lines.some(o => o !== a && Math.abs(o.y - a.y) < s * 0.2 && Math.abs(o.x0 - a.x1) < s * 6 && o.block === a.block);
        join = d > s * 0.7 && d < s * 2.3 && Math.abs(L.size - p.size) < s * 0.15 && L.x0 < p.x1 && L.x1 > p.x0 && !row(L) && !row(p);
        if (join && u.lines.length > 1) join = Math.abs(d - u.pitch) < Math.max(s * 0.25, u.pitch * 0.12);
        if (join && domFont(p)?.bold !== domFont(L)?.bold && domFont(p)?.base !== domFont(L)?.base) join = false;
        if (join) join = !hr.some(h => h[0] > p.y && h[0] < L.y - L.size * 0.5 && h[1] < Math.min(p.x0, L.x0) - 0.5 && h[2] > Math.max(p.x1, L.x1) + 0.5);
        if (join) {
          const right = Math.max(...u.lines.map(l => l.x1), L.x1), left = Math.min(...u.lines.map(l => l.x0));
          const centred = Math.abs((L.x0 + L.x1) - (p.x0 + p.x1)) < s * 0.6;
          const ind = L.x0 - (u.lines.length > 1 ? Math.min(...u.lines.slice(1).map(l => l.x0)) : p.x0);
          const hang = u.lines.length === 1 ? p.chars.some((c, z) => z > 0 && z < 6 && c.c !== ' ' && p.chars[z - 1].c === ' ' && Math.abs(c.x - L.x0) < s * 0.25) : false; // 箇条書きのぶら下げ
          if (!centred && ind > s * 0.7 && !hang) join = false;                       // 字下げ → 新しい段落
          const first = L.chars.findIndex(c => c.c === ' '), fw = first < 0 ? L.x1 - L.x0 : L.chars[first].x - L.x0;
          const need = isCJK(L.chars[0].c) ? s * 3 : fw + s * 0.5;
          if (!centred && right - p.x1 > need && right - p.x1 > s * 2) join = false; // 前行が短く終わっている → 段落の終わり
          if (/^([•‣◦●○■□◆・※]|\(?\d{1,2}[.)）]|[①-⑳]|\[\d+\])/.test(L.chars.slice(0, 4).map(c => c.c).join('')) && !centred && L.x0 <= left + s * 0.3) join = false;
        }
        if (join && u.lines.length === 1) u.pitch = d;
      }
      if (join) u.lines.push(L); else units.push(u = { lines: [L], pitch: 0 });
    });
    return units.map(finishUnit);
  }
}
const LIGU = { 0xFB00: 'ff', 0xFB01: 'fi', 0xFB02: 'fl', 0xFB03: 'ffi', 0xFB04: 'ffl' };
const toRGB = c => { c = c || [0]; return c.length === 1 ? [c[0], c[0], c[0]] : [...c].slice(0, 3); };
const domFont = L => { const n = new Map(); for (const c of L.chars) if (c.f) n.set(c.f, (n.get(c.f) || 0) + 1); return [...n].sort((a, b) => b[1] - a[1])[0]?.[0]; };

function finishUnit(u) {
  const { lines } = u, chars = [];
  u.size = median(lines.flatMap(l => l.chars.map(c => c.size)));
  const sp = lines.flatMap(l => l.chars.filter(c => c.c === ' ').map(c => c.adv / c.size));
  u.space = sp.length ? Math.min(0.42, Math.max(0.2, median(sp))) : 0.28;
  lines.forEach((l, i) => {
    l.start = chars.length;
    const p = chars[chars.length - 1], c0 = l.chars[0];
    if (p) {
      if (p.c === '-' && chars.length > 1 && /[a-z]/.test(chars[chars.length - 2].c) && /[a-z]/.test(c0.c)) { chars.pop(); chars[chars.length - 1].soft = p; }
      else if (!(isCJK(p.c) || isCJK(c0.c)) && p.c !== ' ') chars.push({ ...p, c: ' ', code: undefined, w: undefined, lig: null, soft: null, rise: 0, brk: true, adv: 0, nat: u.space * p.size });
      l.start = chars.length;
    }
    for (const c of l.chars) { c.line = i; chars.push(c); }
    l.end = chars.length;
  });
  chars.forEach((c, i) => { c.id = i; });
  u.chars = chars; u.text = chars.map(c => c.c).join('');
  u.x0 = Math.min(...lines.map(l => l.x0)); u.x1 = Math.max(...lines.map(l => l.x1));
  u.top = lines[0].y - lines[0].size * 0.95; u.bottom = lines[lines.length - 1].y + lines[lines.length - 1].size * 0.3;
  u.cjk = chars.filter(c => isCJK(c.c)).length > chars.length * 0.3;
  if (!u.pitch) u.pitch = u.size * (u.cjk ? 1.6 : 1.25);
  // 揃え方の推定
  const s = u.size, sprd = a => Math.max(...a) - Math.min(...a);
  u.align = 'left';
  if (lines.length > 1) {
    const L = lines.slice(1).map(l => l.x0), R = lines.slice(0, -1).map(l => l.x1), C = lines.map(l => (l.x0 + l.x1) / 2);
    if (lines.length > 2 || R[0] >= u.x1 - s * 0.1) { if (sprd(R) < s * 0.25 && sprd(L) < s * 0.25 && u.x1 - Math.max(...R) < s * 0.25) u.align = lines.length > 2 ? 'justify' : 'left'; }
    if (u.align === 'left' && sprd(lines.map(l => l.x0)) > s * 0.4) { if (sprd(C) < s * 0.3) u.align = 'center'; else if (sprd(lines.map(l => l.x1)) < s * 0.15) u.align = 'right'; }
  }
  return u;
}

/* ---------- 入力された文章と元の文字の対応づけ ---------- */
// 残った文字は元の書体・大きさ・色のまま、増えた文字は隣の文字の見た目を引き継ぐ
export function align(cur, text) {
  const t = Array.from(text), n = cur.length, m = t.length;
  let a = 0; while (a < n && a < m && cur[a].c === t[a]) a++;
  let b = 0; while (b < n - a && b < m - a && cur[n - 1 - b].c === t[m - 1 - b]) b++;
  const N = n - a - b, K = m - a - b, mid = [];
  const like = i => cur[i] || cur[cur.length - 1];
  const mk = (c, near) => { const s = near || {}; return { c, f: s.f, m: s.m, size: s.size, color: s.color, rise: s.stuck ? 0 : s.rise || 0, ov: s.ov, isNew: true }; };
  let pairs = [];
  if (N && K && N * K < 4e6) {
    const W = K + 1, T = new Uint16Array((N + 1) * W);
    for (let i = N - 1; i >= 0; i--) for (let j = K - 1; j >= 0; j--) T[i * W + j] = cur[a + i].c === t[a + j] ? T[(i + 1) * W + j + 1] + 1 : Math.max(T[(i + 1) * W + j], T[i * W + j + 1]);
    for (let i = 0, j = 0; i < N && j < K;) if (cur[a + i].c === t[a + j]) pairs.push([i++, j++]); else if (T[(i + 1) * W + j] >= T[i * W + j + 1]) i++; else j++;
  }
  let pi = 0;
  for (let j = 0; j < K; j++) {
    if (pairs[pi]?.[1] === j) { mid.push(cur[a + pairs[pi][0]]); pi++; continue; }
    // 挿入文字: 置き換えられた位置の文字、なければ直前の文字にならう。上付き・下付きの直後では本文側に合わせる
    let near = N ? like(a + (pairs[pi] ? Math.max(0, pairs[pi][0] - 1) : N - 1)) : (a > 0 ? cur[a - 1] : cur[a]);
    if (!N && near && Math.abs(near.rise || 0) > 0.5 && cur[a] && Math.abs(cur[a].rise || 0) < 0.5) near = cur[a];
    if (near?.c === ' ' && near.brk && cur[a]) near = cur[a];
    mid.push(mk(t[a + j], near));
  }
  return [...cur.slice(0, a), ...mid, ...cur.slice(n - b)];
}

/* ---------- 書体の割り当て ---------- */
Editor.prototype.resolve = async function (chars, opt = {}) {
  const miss = new Set(), out = [];
  for (const o of chars) {
    const ov = o.ov || {}, c = { ...o, src: o };
    if (c.c === '\n' || c.c === ' ' || c.c === '\u3000' && !ov.font) { if (c.c === '\u3000') c.gap = 1; }
    const want = { bold: !!(ov.bold ?? c.f?.bold), italic: !!(ov.italic ?? c.f?.italic) };
    const plain = !ov.font && (!c.f || want.bold === !!c.f.bold && want.italic === !!c.f.italic);
    if (ov.scale || opt.scale) { const k = (ov.scale || 1) * (opt.scale || 1); c.m = c.m.map(v => v * k); c.size *= k; c.rise = (c.rise || 0) * k; if (c.nat) c.nat *= k; if (c.adv) c.adv *= k; }
    if (ov.color) c.color = ov.color;
    if (c.c === '\n') { out.push(c); continue; }
    if (c.lig && plain && !o.isNew) { out.push(c); continue; }
    if (!o.isNew && plain && (c.code >= 0 || c.c === ' ')) { out.push(c); continue; }
    if (c.stuck && plain) { out.push(c); continue; }
    delete c.lig; delete c.code;
    let e = null, f = null;
    if (!ov.font && c.f) {
      const hit = this.reuse(c, want, plain, opt);
      if (hit) { f = hit.f; e = hit.e; if (hit.m) c.m = hit.m; if (hit.far) c.reuse = f.base; }
    }
    if (c.c === ' ' && !e && plain) { delete c.adv; c.nat = undefined; out.push(c); continue; }
    if (!e) {
      const bold = ov.bold ?? c.f?.bold ?? false, ital = ov.italic ?? c.f?.italic ?? false, serif = c.f ? c.f.serif : false;
      const latin = /^[\u0020-\u024F\u2010-\u2026]$/.test(c.c), ids = [];
      if (ov.font) ids.push(ov.font); else if (c.f?.id) ids.push(c.f.id);
      c.f?.probe?.(); if (c.f?.map && c.f.cjk === undefined) c.f.cjk = this.fonts.some(g => g.base === c.f.base && (g.probe(), [...g.map.keys()].some(isCJK)));
      if (latin && !(c.f?.cjk || c.f?.id?.endsWith('-jp'))) ids.push(c.f?.mono ? 'courier' : serif ? 'times' : 'helvetica');
      ids.push(serif || ov.font === 'times' ? 'serif-jp' : 'sans-jp', serif ? 'sans-jp' : 'serif-jp');
      for (const id of ids) { const g = await this.fallback(id, bold, ital); if ((e = g.enc(c.c))) { f = g; break; } }
      if (e) { c.sub = !ov.font && family(f.base) !== family(c.f?.base || ''); const s = Math.hypot(c.m[0], c.m[1]), v = Math.hypot(c.m[2], c.m[3]); c.m = [s, 0, 0, -v]; }
    }
    if (!e) { if (c.c !== ' ') miss.add(c.c); if (c.c !== ' ') continue; delete c.adv; c.nat = undefined; out.push(c); continue; }
    c.f = f; c.code = e.code; c.nb = e.nb; c.w = e.w; c.nat = e.w * c.m[0]; c.adv = c.nat; c.fresh = true;
    out.push(c);
  }
  return { chars: out, miss: [...miss] };
};

// PDFの中にある書体から、文字 c に使うものを選ぶ
Editor.prototype.reuse = function (c, want, plain, { unit, pg }) {
  const sc = script(c.c), near = c.f, tried = new Set();
  const get = (f, ref, far) => { const e = f.enc(c.c); if (!e) return null; const k = ref ? c.size / ref.size : 0; return { f, e, far, m: ref ? ref.m.map(v => v * k) : f === near ? null : [c.size, 0, 0, -c.size] }; };
  // 同じ種類の文字（数字・欧文、または和文）に使われている書体を、多い順に並べる
  const used = (list, strict) => {
    const n = new Map();
    for (const o of list) {
      if (!o.f || !(o.code >= 0) || o.lig || o.ov || script(o.c) !== sc || Math.abs(o.rise || 0) > o.size * 0.1 || !o.m) continue;
      if (!!o.f.bold !== want.bold || !!o.f.italic !== want.italic || strict && Math.abs(o.size / c.size - 1) > 0.2) continue;
      const q = n.get(o.f) || { ref: o, n: 0 }; q.n += isDigit(o.c) === isDigit(c.c) ? 3 : 1; n.set(o.f, q);
    }
    return [...n].sort((a, b) => b[1].n - a[1].n);
  };
  const here = sc === 'O' ? [] : used(unit?.chars || [], true), page = sc === 'O' || !pg ? [] : used(pg.units.flatMap(u => u.chars), true);
  // 和文の書体の直後に打った数字などは、段落（なければページ）の数字と同じ書体にする
  const pool = here.length ? here : page, mixed = pool.length && !pool.some(([f]) => f === near);
  let r;
  if (plain && !mixed && (r = get(near))) return r;
  const sib = g => family(g.base) === family(near.base);
  if (plain && !mixed) for (const g of this.fonts) if (g !== near && sib(g) && (r = get(g))) return r;
  for (const [f, q] of [...here, ...page]) if (!tried.has(f)) {
    tried.add(f); if (f !== near && (r = get(f, q.ref, !mixed))) return r;
    for (const g of this.fonts) if (g !== f && family(g.base) === family(f.base) && !tried.has(g)) { if ((r = get(g, null, !mixed))) return r; }
  }
  if (plain && (r = get(near))) return r;
  if (plain) for (const g of this.fonts) if (g !== near && sib(g) && (r = get(g))) return r;
  // 最後に、文書全体から見た目の近い書体を探す（記号用の書体は除く）
  if (sc !== 'O') for (const g of this.fonts) {
    if (g.serif === undefined || g.serif !== near.serif || !!g.bold !== want.bold || !!g.italic !== want.italic || !!g.mono !== !!near.mono) continue;
    g.probe(); const ks = [...g.map.keys()];
    if (ks.filter(k => script(k) === sc).length >= 5 && (r = get(g, null, true))) return r;
  }
  return null;
};

/* ---------- 行の組み直し ---------- */
function layout(u, chars, { limit, align: al, whole, pk = 1 }) {
  const s = u.size, o = u.lines, k = whole || 1, lines = [];
  const adv = i => {
    const c = chars[i], n = chars[i + 1];
    if (c.c === ' ') return c.code >= 0 && c.fresh ? c.nat : u.space * c.size;
    if (c.lig) return c.adv;
    // 元から隣どうしだった文字は、元の字間（カーニング・約物の詰め）を使う
    if (!c.fresh && n && !n.fresh && n.id === c.id + 1 && n.line === c.line && n.c !== ' ') { const d = c.adv - c.nat; if (d < c.size * 0.3 && d > -c.size * 0.62) return c.adv; }
    return c.nat ?? c.size;
  };
  const orig = i => chars[i] && !chars[i].isNew && chars[i].line !== undefined;
  const contig = (i, j) => orig(i) && orig(j) && chars[j].id === chars[i].id + 1;
  // 変更のない先頭の行はそのまま残す
  let i = 0, keep = 0;
  if (!whole) while (keep < o.length) {
    const L = o[keep], len = L.end - L.start; let ok = true;
    const st = L.start; // 段落先頭からの位置は、ここまで変更がなければ一致する
    for (let q = 0; q < len && ok; q++) ok = orig(st + q) && chars[st + q].id === st + q && !chars[st + q].src.ov;
    const nx = o[keep + 1];
    if (ok && nx) { for (let q = L.end; q <= nx.start && ok; q++) ok = orig(q) && chars[q].id === q; }
    else if (ok && !nx) ok = chars.length === L.end;
    if (!ok) break;
    keep++; i = nx ? nx.start : chars.length;
  }
  // 折り返しは直前の行から見直す（単語が前の行に収まる場合のため、段落末尾の追記では不要）
  let li = keep, stop = o.length;
  const first = o[0] ? o[0].x0 - (o[1] ? o[1].x0 : o[0].x0) : 0;
  const left = o[1] ? Math.min(...o.slice(1).map(l => l.x0)) : u.x0;
  while (i < chars.length) {
    const x0 = li === 0 && (al === 'left' || al === 'justify') ? left + first : left, W = limit - x0;
    let x = 0, j = i, brk = -1, brkX = 0, sp = 0, hard = false;
    for (; j < chars.length; j++) {
      const c = chars[j];
      if (c.c === '\n') { hard = true; break; }
      const w = adv(j), p = chars[j - 1];
      if (j > i && p.c !== ' ' || j > i && c.c !== ' ') {
        const can = p.c === ' ' || (p.soft && contig(j - 1, j)) || ((isCJK(p.c) || isCJK(c.c)) && c.c !== ' ' && !NO_START.has(c.c) && !NO_END.has(p.c)) || (/[-–—/]/.test(p.c) && isWord(c.c) && /[a-z]/i.test(c.c) && j - i > 3);
        if (can) {
          brk = j; brkX = x;
          // 元の改行位置がほぼ行末なら、そこで改行する（後ろの行を動かさないため）
          if (contig(j - 1, j) && chars[j].line !== undefined && (chars[j].line !== chars[j - 1].line || p.brk) && x > W * 0.93 && !whole) break;
        }
      }
      const slack = al === 'justify' ? sp * s * 0.07 + (u.cjk ? s * 0.25 : 0) : 0.02 * s;
      if (c.c !== ' ' && x + w > W + slack + 0.01) { if (NO_START.has(c.c) && isCJK(c.c) && x + w * 0.5 <= W + slack && al === 'justify') { x += w; continue; } if (brk > i) j = brk; else if (j === i) j = i + 1; break; }
      if (c.c === ' ') sp++;
      x += w;
    }
    let e = j; while (e > i && chars[e - 1].c === ' ') e--;
    const seg = []; let xx = 0;
    for (let q = i; q < e; q++) { const a = q === e - 1 ? (chars[q].nat ?? 0) : adv(q); seg.push({ ch: chars[q], x: xx, a }); xx += a; }
    const endc = chars[e - 1];
    if (e < chars.length && endc?.soft && contig(e - 1, e)) { const h = endc.soft; seg.push({ ch: { ...h, src: h, line: undefined }, x: xx, a: h.nat * k }); xx += h.nat * k; }
    const last = j >= chars.length || hard;
    lines.push({ seg, w: xx, x0, W, last, n: li });
    i = hard ? j + 1 : j; while (!hard && i < chars.length && chars[i].c === ' ') i++;
    if (hard && i === chars.length) lines.push({ seg: [], w: 0, x0: left, W: limit - left, last: true, n: li + 1 });
    li++;
    // 残りが元の行とそのまま一致したら打ち切る
    if (!whole && i < chars.length && orig(i) && o[chars[i].line].start === chars[i].id && chars[i].line === li) {
      let same = chars.length - i === u.chars.length - chars[i].id;
      for (let q = i; q < chars.length && same; q++) same = orig(q) && chars[q].id - chars[i].id === q - i && !chars[q].src.ov;
      if (same) { stop = li; break; }
    }
  }
  const pitch = u.pitch * k * pk;
  for (const L of lines) {
    let dx = 0; const sl = L.W - L.w;
    if (al === 'center') { const c = o.length ? (u.x0 + u.x1) / 2 : (left + limit) / 2; L.x0 = c - L.w / 2; }
    else if (al === 'right') L.x0 = (o.length ? u.x1 : limit) - L.w;
    else if (al === 'justify' && !L.last && L.seg.length > 1 && sl < L.W * 0.3) {
      const g = L.seg.slice(0, -1).map((q, z) => q.ch.c === ' ' ? 3 : isCJK(q.ch.c) || isCJK(L.seg[z + 1].ch.c) ? 1 : 0), t = g.reduce((a, b) => a + b, 0);
      if (t) L.seg.forEach((q, z) => { q.x += dx; dx += sl * (g[z] || 0) / t; });
    }
    L.y = L.n < o.length && !whole ? o[L.n].y : (o.length ? o[0].y : u.y) + (whole || !o.length ? L.n * pitch : (o[o.length - 1].y - o[0].y) + (L.n - o.length + 1) * pitch);
    L.x1 = L.x0 + L.w + dx;
  }
  return { keep, stop, lines, total: stop < o.length ? o.length : Math.max(li, lines.length ? lines[lines.length - 1].n + 1 : 0) };
}

/* ---------- 書き換えの適用 ---------- */
// edits: [{unit, chars, align?, fit?}]。戻り値に代替書体・縮小・はみ出しの情報を返す
Editor.prototype.apply = async function (pi, edits, name = '編集') {
  const pg = this.page(pi), report = { subs: new Set(), miss: new Set(), reuse: new Map(), scale: 1, overlap: false }, plans = [];
  const right = Math.max(...pg.units.map(u => u.x1), pg.x0 + pg.w * 0.6);
  const wide = pg.units.filter(u => u.lines.length > 1), colMid = wide.length ? (Math.min(...wide.map(u => u.x0)) + Math.max(...wide.map(u => u.x1))) / 2 : -1e9;
  for (const { unit: u, chars, align: al0, fit = true } of edits) {
    const others = pg.units.filter(v => v !== u && !(Math.abs(v.x0 - u.x0) < 0.1 && Math.abs(v.top - u.top) < 0.1 && u.lines.length));
    let limit = u.x1;
    if (u.lines.length < 2) { // 1行だけの項目は、右どなりの文字か本文の右端まで伸ばせる
      const near = others.filter(v => v.x0 > u.x1 - 1 && v.top < u.bottom - 1 && v.bottom > u.top + 1).map(v => v.x0 - u.size * 0.6);
      limit = Math.max(u.x1, Math.min(right, ...near));
    }
    let al = al0 || u.align;
    if (!al0 && u.lines.length === 1 && [pg.x0 * 2 + pg.w, colMid * 2].some(m => Math.abs(u.x0 + u.x1 - m) < 6) && u.x1 - u.x0 < pg.w * 0.6) al = 'center';
    const pk = chars.length ? median(chars.map(c => c.ov?.scale || 1)) : 1, force = al0 && al0 !== u.align || pk !== 1;
    const run = async k => {
      const r = await this.resolve(chars, { scale: k === 1 ? 0 : k, unit: u, pg });
      const lay = layout(u, r.chars, { limit: limit + 0.02, align: al, whole: k !== 1 || force ? k : 0, pk });
      const bot = lay.lines.length ? Math.max(...lay.lines.map(l => l.y)) + u.size * 0.2 * k : u.top;
      const wmax = lay.lines.length ? Math.max(...lay.lines.map(l => l.x1)) : 0;
      const hit = lay.total > u.lines.length && (bot > pg.y0 + pg.h - 8 || others.some(v => v.top > u.bottom - u.size * 0.5 && v.top + v.size * 0.2 < bot && v.x0 < u.x1 && v.x1 > u.x0)) || wmax > Math.max(limit, u.x1) + u.size;
      return { ...r, lay, hit };
    };
    let k = 1, r = await run(1);
    if (r.hit && fit && u.lines.length) for (k = 0.98; k >= 0.6; k -= 0.02) { const t = await run(k); if (!t.hit || k < 0.61) { r = t; break; } }
    if (r.hit) { report.overlap = true; } if (k < 1) report.scale = Math.min(report.scale, Math.max(k, 0.6));
    r.miss.forEach(c => report.miss.add(c)); r.chars.forEach(c => c.reuse && c.src.isNew && report.reuse.set(c.reuse, new Set([...report.reuse.get(c.reuse) || [], c.c])));
    r.chars.forEach(c => c.sub && c.src.isNew && report.subs.add(c.c));
    plans.push({ u, lay: r.lay });
  }
  // 埋め込みが要る書体は操作の前に用意する
  this.at = this.pos();
  this.doc.beginOperation(name);
  try {
    let page = this.doc.loadPage(pi);
    const old = plans.flatMap(p => p.u.lines.slice(p.lay.keep, p.lay.stop).flatMap(l => l.chars.concat()).concat());
    const links = this.linksUnder(page, old);
    if (old.length) this.erase(page, old);
    page.destroy(); page = this.doc.loadPage(pi);
    this.draw(page, plans);
    this.moveLinks(page, links, plans);
    page.destroy();
    this.doc.endOperation();
  } catch (e) { this.doc.abandonOperation(); this.pages.delete(pi); this.dropFonts(); throw e; }
  this.pages.delete(pi);
  return { reuse: [...report.reuse].map(([n, c]) => [n, [...c].join('')]), subs: [...report.subs], miss: [...report.miss], scale: report.scale, overlap: report.overlap };
};
Editor.prototype.erase = function (page, chars) {
  // 隣の行や図に触れないよう、文字の中心を通る細い帯だけを墨消し範囲にする。文字データごと削除される
  const quads = []; let r = null;
  for (const c of chars) {
    if (c.c === ' ' && !c.m) continue;
    const w = Math.max(c.nat || 0, (c.x1 - c.x) || 0, 0.5), x0 = c.x + w * 0.2, x1 = c.x + w * 0.8, y1 = c.y - c.size * 0.18, y0 = c.y - c.size * 0.32;
    if (r && Math.abs(r[3] - y1) < 0.05 && x0 > r[0] && x0 - r[2] < c.size) r[2] = x1; else quads.push(r = [x0, y0, x1, y1]);
  }
  const a = page.createAnnotation('Redact');
  a.setQuadPoints(quads.map(q => [q[0], q[1], q[2], q[1], q[0], q[3], q[2], q[3]]));
  a.update();
  page.applyRedactions(false, 0, 0, 0);
};
Editor.prototype.draw = function (page, plans) {
  const doc = this.doc, po = page.getObject(), I = inv(page.getTransform()), names = new Map();
  let s = '';
  for (const { lay } of plans) for (const L of lay.lines) {
    let run = null;
    const flush = () => {
      if (!run) return;
      const m = mul([...run.m.slice(0, 4), run.x, run.y], I), col = run.color.map(v => n4(v));
      s += `${col[0] === col[1] && col[1] === col[2] ? col[0] + ' g' : col.join(' ') + ' rg'} BT /${run.fn} 1 Tf ${m.map(n4).join(' ')} Tm [${run.tj}] TJ ET\n`; run = null;
    };
    for (let q = 0; q < L.seg.length; q++) {
      const { ch: c, x, a } = L.seg[q];
      let code = c.code, w = c.w, n = 1;
      if (c.lig) {
        const parts = L.seg.slice(q, q + c.ligN);
        if (c.ligAt === 0 && parts.length === c.ligN && parts.every((p, z) => p.ch.lig === c.lig && p.ch.ligAt === z)) n = c.ligN;
        else { const e = c.f.enc(c.c); if (!e) continue; code = e.code; w = e.w; }
      }
      if (!(code >= 0) || !c.f) { continue; }
      const px = L.x0 + x, py = L.y + (c.rise || 0), key = c.f.num ?? c.f.name;
      let fn = names.get(key); if (!fn) { fn = 'Ed' + names.size; names.set(key, fn); (this._use ||= new Map()).set(fn, c.f.ref); }
      if (c.f.used) c.f.used.set(code, c.c);
      const same = run && run.fn === fn && Math.abs(run.y - py) < 0.01 && run.m.every((v, z) => Math.abs(v - c.m[z]) < 1e-3) && run.color.every((v, z) => Math.abs(v - c.color[z]) < 1e-3);
      if (!same) { flush(); run = { fn, m: c.m, x: px, y: py, color: c.color, tj: '', pen: px, nb: 0 }; }
      const adj = -(px - run.pen) / c.m[0] * 1000;
      if (Math.abs(adj) > 0.5) { run.tj += n4(adj); run.pen = px; }
      run.tj += `<${hex(code, c.nb || c.f.codes?.get(code)?.nb || 1)}>`; run.pen += (w || 0) * c.m[0];
      q += n - 1;
    }
    flush();
  }
  if (!s) { this._use = null; return; }
  // 書体の名前をページの資源に登録（既存の名前と重ならないようにする）
  let res = po.get('Resources');
  if (!res.isDictionary()) { const inh = po.getInheritable('Resources'); po.put('Resources', inh.isDictionary() ? inh : {}); res = po.get('Resources'); }
  let fd = res.get('Font'); if (!fd.isDictionary()) { res.put('Font', {}); fd = res.get('Font'); }
  let tag = 0; while (!fd.get(`X${tag}Ed0`).isNull()) tag++;
  for (const [fn, ref] of this._use) fd.put(`X${tag}${fn}`, ref);
  s = s.replace(/ BT \/Ed/g, ` BT /X${tag}Ed`); this._use = null;
  const old = po.get('Contents'), arr = doc.newArray();
  arr.push(doc.addStream('q\n', {}));
  if (old.isArray()) old.forEach(o => arr.push(o)); else if (!old.isNull()) arr.push(old);
  arr.push(doc.addStream('\nQ\nq\n' + s + 'Q\n', {}));
  po.put('Contents', arr);
};
// 文字に付いたリンクは、文字と一緒に動かす
Editor.prototype.linksUnder = function (page, chars) {
  const an = page.getObject().get('Annots'), T = page.getTransform(), out = [];
  if (an.isArray()) an.forEach(a => {
    if (a.get('Subtype').asName?.() !== 'Link') return;
    const r = a.get('Rect'), p = [0, 1, 2, 3].map(i => r.get(i).asNumber()), A = mul([1, 0, 0, 1, p[0], p[1]], T), B = mul([1, 0, 0, 1, p[2], p[3]], T);
    const b = [Math.min(A[4], B[4]), Math.min(A[5], B[5]), Math.max(A[4], B[4]), Math.max(A[5], B[5])];
    const hit = new Set(chars.filter(c => c.c !== ' ' && c.x + (c.nat || 0) / 2 > b[0] && c.x + (c.nat || 0) / 2 < b[2] && c.y - c.size * 0.25 > b[1] && c.y - c.size * 0.25 < b[3]));
    if (hit.size) out.push({ a, hit, b });
  });
  return out;
};
Editor.prototype.moveLinks = function (page, links, plans) {
  if (!links.length) return;
  const po = page.getObject(), I = inv(page.getTransform());
  let an = po.get('Annots'); if (!an.isArray()) { po.put('Annots', []); an = po.get('Annots'); }
  const have = new Set(); an.forEach(a => have.add(a.asIndirect()));
  for (const { a, hit, b } of links) {
    let bx = null;
    for (const { lay } of plans) for (const L of lay.lines) { if (bx) break; for (const q of L.seg) if (hit.has(q.ch.src) || hit.has(q.ch.src.root)) { const x = L.x0 + q.x; bx = bx ? [bx[0], bx[1], x + q.a, bx[3]] : [x, L.y - q.ch.size * 0.85, x + q.a, L.y + q.ch.size * 0.25]; } }
    if (!bx) continue;
    const A = mul([1, 0, 0, 1, bx[0], bx[1]], I), B = mul([1, 0, 0, 1, bx[2], bx[3]], I);
    a.put('Rect', [Math.min(A[4], B[4]), Math.min(A[5], B[5]), Math.max(A[4], B[4]), Math.max(A[5], B[5])]); a.delete('QuadPoints');
    if (a.isIndirect() && !have.has(a.asIndirect())) an.push(a);
  }
};
Editor.prototype.undo = function () { if (this.doc.canUndo()) { this.doc.undo(); this.pages.clear(); this.dropFonts(); return true; } };
Editor.prototype.dropFonts = function () { const p = this.pos(); for (const f of this.added.values()) if (f._ref && f._op > p) f._ref = null; };
Editor.prototype.redo = function () { if (this.doc.canRedo()) { this.doc.redo(); this.pages.clear(); return true; } };
// 新しい文字を置くための空の項目
Editor.prototype.blank = async function (pi, x, y) {
  const f = await this.fallback('sans-jp', false, false), pg = this.page(pi), near = pg.units.map(u => u.size);
  const size = near.length ? Math.round(median(near) * 10) / 10 : 11;
  const u = { lines: [], chars: [], text: '', size, space: 0.28, pitch: size * 1.6, x0: x, x1: Math.max(x + size * 4, pg.x0 + pg.w - 36), y, top: y - size, bottom: y + size * 0.3, align: 'left', cjk: true };
  u.seed = { f, m: [size, 0, 0, -size], size, color: [0, 0, 0], rise: 0 };
  return u;
};
Editor.prototype.render = function (pi, scale) {
  const page = this.doc.loadPage(pi), px = page.toPixmap([scale, 0, 0, scale, 0, 0], M.ColorSpace.DeviceRGB, true, true);
  const w = px.getWidth(), h = px.getHeight(), data = new Uint8ClampedArray(px.getPixels()); // 透明部分は白に
  for (let i = 0; i < data.length; i += 4) { const k = 255 - data[i + 3]; if (k) { data[i] += k; data[i + 1] += k; data[i + 2] += k; data[i + 3] = 255; } }
  px.destroy(); page.destroy(); return { w, h, data };
};
Editor.prototype.save = function () {
  // 編集中の文書は「元に戻す」の履歴を持つので、整理は写しに対して行う
  const d = M.Document.openDocument(this.doc.saveToBuffer('').asUint8Array().slice(), 'application/pdf');
  if (d.needsPassword()) d.authenticatePassword(this.password || '');
  for (const f of this.added.values()) if (!FALLBACK[f.id].std && f._ref && f.used.size) try { // 追加した和文書体は、使った文字だけに絞る
    const t = new M.PDFDocument(), font = t.addFont(f.font), codes = [...f.used.keys()].map(c => hex(c, 2)).join('');
    t.insertPage(0, t.addPage([0, 0, 100, 100], 0, { Font: { F: font } }, `BT /F 1 Tf <${codes}> Tj ET`));
    t.subsetFonts();
    const small = d.graftObject(font), big = d.newIndirect(f._ref.asIndirect());
    small.forEach((v, k) => big.put(k, v));
    const u16 = c => [...Array(c.length).keys()].map(i => hex(c.charCodeAt(i), 2)).join(''), all = [...f.used];
    let cm = '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n';
    for (let i = 0; i < all.length; i += 100) { const b = all.slice(i, i + 100); cm += `${b.length} beginbfchar\n${b.map(([g, c]) => `<${hex(g, 2)}> <${u16(c)}>`).join('\n')}\nendbfchar\n`; }
    big.put('ToUnicode', d.addStream(cm + 'endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend', {}));
  } catch (e) { console.warn('subset', e); }
  return d.saveToBuffer('garbage=compact,compress=yes').asUint8Array().slice();
};
