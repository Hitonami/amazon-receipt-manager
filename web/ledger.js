// 会計書類の行データから品名と金額を読み取り、注文番号ごとにまとめる。画面には依存しない。
const n0 = s => s.normalize('NFKC').replace(/[−–—]/g, '-').trim();
const yen = s => { const m = n0(s).match(/^(-?)\s*¥\s*(-?)\s*([\d,]+)$/); return m ? (m[1] || m[2] ? -1 : 1) * +m[3].replace(/,/g, '') : null; };
const sum = a => a.reduce((x, y) => x + y, 0);
const wide = c => /[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/.test(c || '');
const join = l => l.reduce((a, b) => { b = b.trim(); return !a ? b : a + (wide(a.at(-1)) || wide(b[0]) ? '' : ' ') + b; }, '');
const day = s => { const m = n0(s || '').match(/(\d{4})\s*[年/.-]\s*(\d{1,2})\s*[月/.-]\s*(\d{1,2})/); return m ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : ''; };
const near = (a, b) => Math.abs(a.y - b.y) < 3;

// lines: [{page, x, x1, y, size, t}]（yはページをまたいで通しの値）
export const VERSION = 2; // 読み取り方の版。上げると、登録済みの請求書を保存したPDFから読み直す
export const invs = d => d.invs || (d.inv ? [d.inv] : []);
// 1つのPDFに複数の請求書が入っていることがある（出品者が違う場合など）。請求書番号が変わるページで区切り、すべて合算する
export function parse(lines, no) {
  const pages = new Map(); for (const l of lines) { if (!pages.has(l.page)) pages.set(l.page, []); pages.get(l.page).push(l); }
  const parts = new Map(); let cur = '';
  for (const p of pages.values()) {
    const h = p.find(l => /^請求書番号/.test(n0(l.t))), v = h && (n0(h.t).match(/^請求書番号\s*([A-Z0-9][A-Z0-9-]{4,})$/)?.[1] || p.filter(o => o !== h && near(o, h) && o.x > h.x).sort((a, b) => a.x - b.x).map(o => n0(o.t))[0]);
    if (v && /^[A-Z0-9-]{5,}$/.test(v)) cur = v; if (!parts.has(cur)) parts.set(cur, []); parts.get(cur).push(...p); // 番号のないページは前の請求書の続き
  }
  if (parts.size > 1 && parts.has('')) { const [first] = [...parts.keys()].filter(Boolean); parts.get(first).unshift(...parts.get('')); parts.delete(''); }
  if (parts.size < 2) return { ...parseOne(lines, no), v: VERSION };
  const l = [...parts.values()].map(p => parseOne(p, no)), uniq = f => [...new Set(l.map(f).filter(Boolean))].join('、'), other = l.some(d => d.other);
  return { ...l[0], v: VERSION, invs: l.map(d => d.inv), inv: l.map(d => d.inv).join('、'), seller: uniq(d => d.seller), items: l.flatMap(d => d.items.map(i => ({ ...i, inv: d.inv, issued: d.issued, seller: i.seller || d.seller }))), adj: sum(l.map(d => d.adj)), warn: l.some(d => d.warn) || other,
    note: [`このPDFには請求書が${l.length}件入っています（${l.map(d => fmt(total(d))).join(' + ')}）`, ...new Set(l.map(d => d.note).filter(Boolean)), other ? '別の注文番号の請求書が混ざっています。確認してください' : ''].filter(Boolean).join('。') };
}
function parseOne(lines, no) {
  const L = lines.filter(l => l.t.trim()).map(l => ({ ...l, n: n0(l.t), yen: yen(l.t) })), all = L.map(l => l.n).join('\n');
  // 見出しと同じ高さで、その右にある値
  const value = re => { const hits = L.filter(l => re.test(l.n)).sort((a, b) => b.size - a.size); for (const h of hits) { const v = L.filter(o => o !== h && near(o, h) && o.x > h.x).sort((a, b) => a.x - b.x)[0]; if (v) return v; } };
  const amount = re => { for (const h of L.filter(l => re.test(l.n)).sort((a, b) => b.size - a.size)) { const v = L.filter(o => o.yen !== null && near(o, h) && o.x > h.x).sort((a, b) => b.x - a.x)[0]; if (v) return v.yen; } return null; };
  const d = { no, kind: 'other', inv: '', date: '', issued: '', seller: '', items: [], adj: 0, note: '' };
  let total = null, check = null;
  if (/請求書番号/.test(all)) {
    d.kind = 'invoice'; d.inv = (value(/^請求書番号$/)?.n || all.match(/請求書番号\s*([A-Z0-9-]+)/)?.[1] || '').replace(/[^\w-]/g, '');
    const own = value(/^注文番号$/)?.n; d.other = !!(own && no && /^[\dD][\d-]+$/.test(own) && own !== no);
    d.date = day(value(/^注文日$/)?.n); d.issued = day(value(/^請求書発行日$/)?.n); d.seller = (all.match(/^発行者\s+(.+)$/m)?.[1] || value(/^発行者$/)?.n || '').trim(); total = amount(/^合計$/);
    // 明細: 数量と金額が同じ高さに並ぶ行。品名はその左側に数行にわたって続く
    const q = L.filter(l => /^\d{1,4}$/.test(l.n) && L.some(o => o.yen !== null && near(o, l) && o.x > l.x)).sort((a, b) => a.y - b.y);
    q.forEach((r, i) => {
      const end = Math.min(q[i + 1]?.y ?? 1e9, L.filter(l => /^合計$/.test(l.n) && l.y > r.y).map(l => l.y).sort((a, b) => a - b)[0] ?? 1e9) - 3;
      const name = []; let last = r.y;
      for (const l of L.filter(l => l.x1 < r.x + 2 && l.y > r.y - 3 && l.y < end && l.page === r.page && Math.abs(l.size - r.size) < 0.6).sort((a, b) => a.y - b.y || a.x - b.x)) { if (l.y - last > r.size * 2.6) break; name.push(l.t); last = l.y; }
      const m = join(name).match(/^(.*?)\s*\|\s*([A-Z0-9]{10})\s*$/s);
      d.items.push({ name: m ? m[1] : join(name), asin: m ? m[2] : '', qty: +r.n, amount: L.filter(o => o.yen !== null && near(o, r)).sort((a, b) => b.x - a.x)[0].yen });
    });
    if (/返還請求書/.test(all)) { d.items.forEach(i => i.amount = -Math.abs(i.amount)); if (total !== null) total = -Math.abs(total); d.note = '返金の書類として差し引きました'; }
  } else if (/注文概要|商品の小計|ご請求額/.test(all)) {
    d.kind = 'order'; d.date = day(all.match(/注文日[:\s]*([^\n]{8,14})/)?.[1]);
    total = amount(/^ご?請求額\s*:?$/) ?? amount(/^(注文合計|総計)\s*:?$/); check = amount(/^商品の小計\s*:?$/);
    const S = L.filter(l => /^販売\s*:/.test(l.n)), X = S[0]?.x;
    if (S.length) {
      let from = -1;
      for (const p of L.filter(l => l.yen !== null && Math.abs(l.x - X) < 3).sort((a, b) => a.y - b.y)) {
        const blk = L.filter(l => l.y > from && l.y < p.y - 2), sold = blk.filter(l => /^販売\s*:/.test(l.n)).at(-1); from = p.y;
        if (!sold) continue; // 取り消し線の参考価格など
        const name = blk.filter(l => Math.abs(l.x - X) < 3 && l.y < sold.y && l.yen === null && l.size > sold.size + 0.3).sort((a, b) => a.y - b.y).map(l => l.t);
        const qty = +(blk.find(l => l.x1 < X && /^\d{1,3}$/.test(l.n))?.n || 1); // 個数は商品写真の上に小さく出る
        d.items.push({ name: join(name), asin: '', qty, amount: p.yen * qty, seller: sold.n.replace(/^販売\s*:\s*/, '') });
      }
    }
  }
  if (!d.seller) d.seller = [...new Set(d.items.map(i => i.seller).filter(Boolean))].join('、');
  const got = sum(d.items.map(i => i.amount));
  if (!d.items.length) { d.items.push({ name: '', asin: '', qty: 1, amount: total ?? 0 }); d.note = total === null ? '品名と金額を読み取れませんでした。入力してください' : '品名を読み取れませんでした。入力してください'; d.warn = true; }
  else if (total === null) { d.note = '合計金額が見つからないため、品目の金額を足しました'; d.warn = true; }
  else {
    d.adj = total - got; // 送料・割引・ポイントなど
    if (check !== null && check !== got) { d.note = `品目の合計（${fmt(got)}）が書類の小計（${fmt(check)}）と合いません。個数や金額を確認してください`; d.warn = true; }
    else if (d.items.some(i => !i.name)) { d.note = '品名を読み取れない品目があります'; d.warn = true; }
  }
  return d;
}
export const fmt = v => (v < 0 ? '-' : '') + '￥' + Math.abs(v).toLocaleString('ja-JP');
export const total = d => sum(d.items.map(i => i.amount || 0)) + (d.adj || 0);
export const keyOf = (d, id) => [d.kind, d.no, d.kind === 'invoice' ? d.inv || id : d.kind === 'other' || !d.no ? id : ''].join('~').replace(/[^\w~-]/g, c => c.codePointAt(0).toString(36)).slice(0, 180);
export const KIND = { invoice: '請求書', order: '注文の詳細', other: 'その他' };

// 注文ごとにまとめ、集計に使う書類を決める。同じ注文の「注文の詳細」と請求書が両方あっても、二重に数えない
export function orders(docs) {
  const m = new Map(); for (const d of docs) { const k = d.no || d; if (!m.has(k)) m.set(k, []); m.get(k).push(d); }
  return [...m.values()].map(l => {
    // 同じ書類を取り直したものは、最後に登録したものだけを数える
    const last = kind => [...l.filter(d => d.kind === kind).sort((x, y) => (x.at || 0) - (y.at || 0)).reduce((q, d) => q.set(d.inv || (kind === 'order' ? '' : d), d), new Map()).values()];
    const seen = new Set(), inv = last('invoice').sort((x, y) => invs(y).length - invs(x).length || (y.at || 0) - (x.at || 0)).filter(d => { const n = invs(d), dup = n.length && n.every(v => seen.has(v)); n.forEach(v => seen.add(v)); return !dup; }), ord = last('order'), a = sum(inv.map(total)), b = sum(ord.map(total));
    let use = inv.length ? inv : ord.length ? ord : l, note = '';
    if (inv.length && ord.length && a !== b) { use = ord; note = `請求書の合計（${fmt(a)}）が注文の詳細（${fmt(b)}）${a < b ? 'より少ないため、請求書が足りない可能性があります。' : 'と違います。割引やポイントの利用が考えられます。'}注文の詳細の金額で集計しています`; }
    // 請求書のそろい具合: 注文の詳細より合計が少なければ、まだ足りない請求書がありそう
    return { no: l[0].no, inv: !inv.length ? 'none' : ord.length && a < b ? 'part' : 'ok', ord: ord.length ? 'ok' : 'none', docs: l, use: new Set(use), note, total: sum(use.map(total)) };
  });
}
export const counted = docs => new Set(orders(docs).flatMap(o => [...o.use]));
export const grand = docs => sum([...counted(docs)].map(total));
// 日本の会計年度（4月始まり）
export const fiscal = d => d ? String(+d.slice(0, 4) - (+d.slice(5, 7) < 4 ? 1 : 0)) : '';

// list: [{d, name, inv, ord}] 集計に含める書類、その保存名、同じ注文の書類がそろっているか
export function csv(list) {
  const q = v => { let s = String(v ?? ''); if (typeof v === 'string' && /^[=+\-@\t]/.test(s)) s = "'" + s; return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const rows = [['注文番号', '注文日', '請求書発行日', '発行者・販売元', '品名', 'ASIN', '数量', '金額（税込）', '予算', '処理状況', 'メモ', '書類', '請求書番号', '請求書の有無', '注文の詳細の有無', '保存名']];
  for (const { d, name, inv, ord } of list) {
    const row = (n, asin, qty, amt, seller, i = {}) => rows.push([d.no, d.date, i.issued || d.issued || '', seller || d.seller || '', n, asin, qty, amt, d.budget || '', d.done ? '処理済み' : '未処理', d.memo || '', KIND[d.kind], i.inv || d.inv, { ok: 'あり', part: '不足の可能性', none: 'なし' }[inv], ord === 'ok' ? 'あり' : 'なし', name]);
    for (const i of d.items) row(i.name, i.asin, i.qty, i.amount, i.seller, i);
    if (d.adj) row('送料・割引など', '', 1, d.adj);
  }
  return '\ufeff' + rows.map(r => r.map(q).join(',')).join('\r\n') + '\r\n';
}

/* ---------- 保存先 ---------- */
// claude.ai では本人だけが読める領域、それ以外ではこのブラウザに保存する
export function store(change) {
  const mac = globalThis.nativeStore, S = { docs: new Map(), where: 'wait', error: '' }, KEY = 'pdf-ledger-v1', wait = new Map(); let col = null;
  const local = () => { if (mac) { S.where = 'mac'; mac.saveDocs(JSON.stringify([...S.docs])).then(() => { S.error = ''; }, e => { S.error = '保存できませんでした: ' + e.message; change(); }); return; } try { localStorage.setItem(KEY, JSON.stringify([...S.docs])); S.where = 'browser'; } catch { S.where = 'none'; } };
  // 書き込みが終わるまで pend に控え、途中で届いた古い内容で上書きされないようにする（null は削除）
  const pend = wait, clean = d => JSON.parse(JSON.stringify(d));
  const push = async (id, v) => { try { await (v ? col.doc(id).set(clean(v)) : col.doc(id).delete()); S.error = ''; } catch (e) { S.error = e.code === 'quota_exceeded' ? '保存領域がいっぱいです。バックアップを取ってから、不要な書類を削除してください。' : '変更を保存できませんでした。バックアップを取ってから、画面を開き直してください。'; } if (pend.get(id) === v) pend.delete(id); change(); };
  const line = new Map(), queue = (id, v) => { const p = (line.get(id) || Promise.resolve()).then(() => push(id, v)); line.set(id, p); return p; };
  const write = id => { const v = S.docs.get(id) || null; let p; if (S.where === 'wait' || col) { pend.set(id, v); if (col) p = queue(id, v); } else local(); change(); return p; };
  S.set = (id, d) => { S.docs.set(id, d); write(id); }; S.del = id => { S.docs.delete(id); return write(id); };
  /* PDFの本体。claude.ai では1つの記録に入る大きさに分け、本人だけが読める領域に置く */
  const CH = 240000, again = async f => { for (let i = 0; ; i++) try { return await f(); } catch (e) { if (i > 3 || !/unavailable|resource_exhausted/.test(e.code)) throw e; await new Promise(r => setTimeout(r, 500 * 2 ** i + Math.random() * 300)); } };
  const idb = (mode, f) => new Promise((ok, ng) => { const o = indexedDB.open('pdf-ledger', 1); o.onupgradeneeded = () => o.result.createObjectStore('files'); o.onerror = () => ng(o.error); o.onsuccess = () => { const t = o.result.transaction('files', mode), q = f(t.objectStore('files')); t.oncomplete = () => { ok(q.result); o.result.close(); }; t.onerror = t.onabort = () => ng(t.error); }; });
  const pipe = async (b, T) => new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(T)).arrayBuffer());
  const part = (id, i) => col.doc(id).collection('parts').doc(String(i));
  S.sha = async b => [...new Uint8Array(await crypto.subtle.digest('SHA-256', b))].map(v => v.toString(16).padStart(2, '0')).join('');
  S.putFile = async (id, bytes) => {
    const meta = { size: bytes.length, sha: await S.sha(bytes) };
    if (mac) { await mac.putFile(id, bytes); return { ...meta, n: 0, stored: bytes.length }; }
    if (!col) { await idb('readwrite', o => o.put(new Blob([bytes]), id)); return { ...meta, n: 0, stored: bytes.length }; }
    const z = await pipe(bytes, new CompressionStream('gzip')), gz = z.length < bytes.length * 0.97, b = gz ? z : bytes;
    let t = ''; for (let i = 0; i < b.length; i += 32766) t += btoa(String.fromCharCode(...b.subarray(i, i + 32766)));
    const n = Math.ceil(t.length / CH); let i = 0;
    try { for (; i < n; i++) await again(() => part(id, i).set({ t: t.slice(i * CH, (i + 1) * CH) })); }
    catch (e) { for (let k = 0; k <= i && k < n; k++) part(id, k).delete().catch(() => {}); throw new Error(e.code === 'quota_exceeded' ? '保存領域がいっぱいです。バックアップを取ってから、不要な書類を削除してください' : e.code === 'invalid_argument' ? 'この共有権限では保存できません' : 'PDFを保存できませんでした（通信エラー）'); }
    return { ...meta, n, gz, stored: t.length };
  };
  S.getFile = async id => {
    const m = S.docs.get(id)?.pdf; if (!m) throw new Error('PDFが保存されていません'); let b;
    if (mac) b = await mac.getFile(id, m.sha); else if (!m.n) { const f = await idb('readonly', o => o.get(id)); if (!f) throw new Error('PDFはこのブラウザには保存されていません'); b = new Uint8Array(await f.arrayBuffer()); }
    else {
      const t = []; for (let i = 0; i < m.n; i += 4) t.push(...await Promise.all([0, 1, 2, 3].filter(k => i + k < m.n).map(k => again(async () => { const s = await part(id, i + k).get(); if (!s.exists) throw new Error('PDFの一部が見つかりません'); return s.data().t; }))));
      b = Uint8Array.from(atob(t.join('')), c => c.charCodeAt(0)); if (m.gz) b = await pipe(b, new DecompressionStream('gzip'));
    }
    if (await S.sha(b) !== m.sha) throw new Error('保存したPDFが登録時の内容と一致しません'); return b;
  };
  S.remove = async id => { const m = S.docs.get(id)?.pdf; await S.del(id); if (m) try { if (mac) await mac.delFile(id, m.sha); else if (m.n) for (let i = 0; i < m.n; i++) await again(() => part(id, i).delete()); else await idb('readwrite', o => o.delete(id)); } catch (e) { console.warn(e); } };
  let done; S.loaded = new Promise(r => done = r);
  const fallback = () => { if (S.where !== 'wait') return; try { for (const [k, v] of JSON.parse(localStorage.getItem(KEY) || '[]')) if (!S.docs.has(k) && !wait.has(k)) S.docs.set(k, v); } catch { } local(); done(); change(); };
  (async () => {
    if (mac) { for (const [k, v] of JSON.parse(await mac.loadDocs() || '[]')) S.docs.set(k, v); S.where = 'mac'; done(); return change(); }
    if (!globalThis.claude?.use) return fallback();
    const [db, user] = await Promise.all([claude.use('db'), claude.use('user')]), id = db && user && await user.id();
    if (!id) return fallback();
    col = db.collection('data/users/' + id); S.where = 'claude'; for (const [k, v] of [...pend]) queue(k, v);
    col.onSnapshot(s => {
      const now = new Map(s.docs.map(d => [d.id, JSON.parse(JSON.stringify(d.data()))]));
      for (const [k, v] of pend) if (v) now.set(k, v); else now.delete(k);
      S.docs = now; if (!s.metadata.fromCache) done(); change();
    }, () => { S.error = '購入データに接続できません。ページを開き直してください。'; done(); change(); });
  })().catch(e => { if (!mac) return fallback(); S.where = 'mac'; S.error = '保存フォルダを読み込めませんでした: ' + e.message; done(); change(); });
  setTimeout(() => done(), 10000);
  return S;
}
