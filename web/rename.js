// PDFから注文番号を読み取り、保存名を決める。文字データが無いPDFは、ページを画像にして文字認識する。
let M; export const init = m => { M = m; };

export function findOrder(text) {
  const t = text.normalize('NFKC').replace(/[‐‑‒–—―−ー]/g, '-').replace(/(\d) ?- ?(?=\d)/g, '$1-');
  const count = new Map(), add = v => count.set(v, (count.get(v) || 0) + 1);
  for (const m of t.matchAll(/(?<![\w-])(?:\d{3}|D\d{2})-\d{7}-\d{7}(?![\w-])/g)) add(m[0]);            // Amazon の形式
  if (!count.size) for (const m of t.matchAll(/(?:注文\s*(?:番号|No\.?|ID|#)|オーダー\s*(?:番号|ID)|Order\s*(?:#|No\.?|Number|ID))\s*[:#]?\s*([A-Z0-9][A-Z0-9-]{4,29})/gi)) if ((m[1].match(/\d/g) || []).length >= 4) add(m[1].replace(/-+$/, ''));
  return [...count].sort((a, b) => b[1] - a[1]).map(e => e[0]);
}
// 「invoice-3」「注文の詳細 (1)」のような末尾の番号を、名前と番号に分ける
export function split(name) {
  let base = name.replace(/\.pdf$/i, '').trim(), m, dup = 0, num = 0;
  if ((m = base.match(/^(.+?)\s*[(（](\d{1,3})[)）]$/))) { base = m[1]; dup = +m[2]; }
  if ((m = base.match(/^(.*[^\d\s_-])[\s_-]+(\d{1,3})$/))) { base = m[1]; num = +m[2]; }
  return { base, num, dup };
}
export function newName(name, no, seq) {
  name = name.replace(/\s+/g, ' ');
  const stem = name.replace(/\.pdf$/i, '');
  if (!no || stem.includes(no)) return stem + '.pdf';
  return `${split(name).base} - 注文番号 ${no}${seq ? '-' + seq : ''}`.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_') + '.pdf';
}
// 元の名前と注文番号が同じものが複数あれば、末尾の番号が小さい順に -1, -2 … を付ける
export function assign(items) {
  const groups = new Map();
  for (const it of items) {
    it.seq = 0; it.of = 1; if (!it.no || it.name.includes(it.no)) continue;
    const k = split(it.name).base.toLowerCase() + '\n' + it.no; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(it);
  }
  for (const g of groups.values()) if (g.length > 1) {
    const key = it => { const s = split(it.name); return s.num * 1000 + s.dup; };
    g.sort((a, b) => key(a) - key(b)).forEach((it, i) => { it.seq = i + 1; it.of = g.length; });
  }
  for (const it of items) if (!it.manual) it.to = newName(it.name, it.no, it.seq);
}

let ocr;
const engine = () => ocr ||= (async () => {
  if (!self.Tesseract) await new Promise((ok, ng) => { const s = document.createElement('script'); s.src = './ocr/tesseract.min.js'; s.onload = ok; s.onerror = () => ng(new Error('文字認識を読み込めません')); document.head.append(s); });
  const b64 = atob((await import('./ocr/eng.js')).default);
  const data = Uint8Array.from(b64, c => c.charCodeAt(0)), u = p => new URL(p, location.href).href;
  // worker.min.js は tesseract.js 6.0.1 の1か所だけ修正（言語データを直接渡すと言語名の代わりに中身を使う不具合）
  return await new Promise((ok, ng) => Tesseract.createWorker([{ code: 'eng', data }], 1, { workerPath: u('ocr/worker.min.js'), corePath: u('ocr/core.js'), workerBlobURL: false, cacheMethod: 'none', errorHandler: e => ng(new Error('文字認識に失敗しました (' + e + ')')) }).then(ok, ng));
})().catch(e => { ocr = null; throw e; });

// 戻り値: { list: 注文番号の候補, ocr: 画像から読んだか, lines: 行ごとの文字と位置 }
export async function readOrder(bytes, { image = true, note } = {}) {
  const doc = M.Document.openDocument(bytes, 'application/pdf');
  try {
    if (doc.needsPassword()) throw new Error('PASSWORD');
    const n = Math.min(doc.countPages(), 20), lines = []; let text = '', top = 0;
    for (let i = 0; i < n; i++) { const p = doc.loadPage(i), s = p.toStructuredText(); text += s.asText() + '\n';
      let l; s.walk({ beginLine: b => { l = { page: i, x: b[0], x1: b[2], y: b[1] + top, size: 0, t: '' }; }, onChar: (c, o, f, z) => { l.t += /[\u2E80-\u2FDF\uF900-\uFAFF]/.test(c) ? c.normalize('NFKC') : c; /* 「⽩」のような部首の符号を普通の漢字に直す */ l.size = z; }, endLine: () => lines.push(l) });
      const b = p.getBounds(); top += b[3] - b[1]; s.destroy(); p.destroy(); }
    let list = findOrder(text); if (list.length || !image) return { list, ocr: false, lines };
    for (let i = 0; i < Math.min(n, 3); i++) {
      note?.(`画像から読み取り中（${i + 1}ページ目）`);
      const w = await engine(), p = doc.loadPage(i), b = p.getBounds(), k = Math.min(3, 3600 / Math.max(b[2] - b[0], b[3] - b[1]));
      const px = p.toPixmap([k, 0, 0, k, 0, 0], M.ColorSpace.DeviceGray, false), png = px.asPNG().slice(); px.destroy(); p.destroy();
      const { data } = await w.recognize(new Blob([png], { type: 'image/png' }));
      list = findOrder(data.text); if (list.length) return { list, ocr: true, lines: [] };
    }
    return { list: [], ocr: true, lines: [] };
  } finally { doc.destroy(); }
}

// ZIPを開く。Finderなどで圧縮し直したものも読める
export async function unzip(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.length), out = []; let e = b.length - 22; while (e >= 0 && v.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error('ZIPとして読み込めません');
  for (let n = v.getUint16(e + 10, true), p = v.getUint32(e + 16, true); n--;) {
    const how = v.getUint16(p + 10, true), size = v.getUint32(p + 20, true), nl = v.getUint16(p + 28, true), at = v.getUint32(p + 42, true), name = new TextDecoder().decode(b.subarray(p + 46, p + 46 + nl));
    p += 46 + nl + v.getUint16(p + 30, true) + v.getUint16(p + 32, true); if (name.endsWith('/') || name.startsWith('__MACOSX')) continue;
    const s = at + 30 + v.getUint16(at + 26, true) + v.getUint16(at + 28, true), raw = b.slice(s, s + size); if (how && how !== 8) continue;
    out.push({ name: name.split('/').pop(), data: how ? new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer()) : raw });
  }
  return out;
}

// 無圧縮のZIP（PDFは圧縮済みなのでまとめるだけ）
export function zip(files) {
  const T = zip.t ||= Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? n >>> 1 ^ 0xEDB88320 : n >>> 1; return n; });
  const parts = [], dir = []; let at = 0; const d = new Date(), tm = d.getHours() << 11 | d.getMinutes() << 5 | d.getSeconds() >> 1, dt = d.getFullYear() - 1980 << 9 | d.getMonth() + 1 << 5 | d.getDate();
  for (const { name, data } of files) {
    let c = -1; for (const v of data) c = T[(c ^ v) & 255] ^ c >>> 8; c = ~c >>> 0;
    const nm = new TextEncoder().encode(name), body = [[2, 20], [2, 0x800], [2, 0], [2, tm], [2, dt], [4, c], [4, data.length], [4, data.length], [2, nm.length], [2, 0]];
    const pack = l => { const b = new DataView(new ArrayBuffer(l.reduce((a, [s]) => a + s, 0))); let o = 0; for (const [s, v] of l) { s === 2 ? b.setUint16(o, v, true) : b.setUint32(o, v, true); o += s; } return new Uint8Array(b.buffer); };
    const h = pack([[4, 0x04034b50], ...body]); parts.push(h, nm, data);
    dir.push(pack([[4, 0x02014b50], [2, 20], ...body, [2, 0], [2, 0], [2, 0], [4, 0], [4, at]]), nm); at += h.length + nm.length + data.length; zip.pack = pack;
  }
  const size = dir.reduce((a, b) => a + b.length, 0);
  return new Blob([...parts, ...dir, zip.pack([[4, 0x06054b50], [2, 0], [2, 0], [2, files.length], [2, files.length], [4, size], [4, at], [2, 0]])], { type: 'application/zip' });
}
