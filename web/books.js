// Amazonの領収書・請求書を登録し、検索・集計・取り出しをする画面
import * as R from './rename.js';
import * as L from './ledger.js';

export function books({ $, put, toast, run, ready, mupdf }) {
  const h = (t, c, ...x) => { const e = document.createElement(t); if (c) e.className = c; e.append(...x.filter(v => v !== undefined && v !== null)); return e; };
  const pdf = b => new Blob([b], { type: 'application/pdf' }), copy = d => JSON.parse(JSON.stringify(d)), p2 = v => String(v).padStart(2, '0');
  const today = () => { const d = new Date(); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`; };
  let names = new Map(), groups = [], shown = [], limit = 200, tick = 0;
  const sel = new Set();
  const mac = globalThis.nativeStore, S = L.store(() => { if (!tick) tick = requestAnimationFrame(() => { tick = 0; draw(); }); });

  /* 保存名: 登録済みの書類全体から決めるので、別々に登録しても同じ注文なら連番になる */
  function rename() {
    const l = [...S.docs].map(([k, d]) => ({ k, name: d.file || 'invoice.pdf', no: d.no, to: d.title, manual: !!d.title, s: (d.issued || d.date || '') + (d.inv || '') })).sort((a, b) => a.s < b.s ? -1 : a.s > b.s ? 1 : 0);
    R.assign(l); const seen = new Set(); names = new Map();
    for (const i of l) { const s = (i.to || '').trim().replace(/\.pdf$/i, '').replace(/[\\/:*?"<>|]/g, '_') || '名称未設定'; let n = s + '.pdf'; for (let q = 2; seen.has(n.toLowerCase()); q++) n = `${s} (${q}).pdf`; seen.add(n.toLowerCase()); names.set(i.k, n); }
  }

  /* 登録 */
  let job = { all: 0, n: 0, now: '', log: [], add: 0, dup: 0 };
  function prog() {
    const b = $('prog'), busy = job.n < job.all; b.hidden = !job.all; if (!job.all) return;
    const x = h('button', '', '閉じる'); x.onclick = () => { job = { all: 0, n: 0, now: '', log: [], add: 0, dup: 0 }; prog(); };
    const line = h('div', 'row2', h('b', '', busy ? `読み取り中 ${job.n + 1} / ${job.all}　${job.now}` : `${job.add}件を登録しました${job.dup ? `。${job.dup}件は登録済みでした` : ''}`)); if (!busy) line.append(x);
    b.replaceChildren(line); if (job.log.length) b.append(h('ul', '', ...job.log.map(t => h('li', '', t))));
  }
  function add(files) {
    const l = files.filter(f => /\.(pdf|zip)$/i.test(f.name)), bad = files.length - l.length; if (bad) toast(`PDF以外の${bad}件は読み込みませんでした`);
    if (job.n >= job.all) job = { all: 0, n: 0, now: '', log: [], add: 0, dup: 0 };
    job.all += l.length; prog();
    for (const f of l) run(async () => {
      job.now = f.name; prog();
      try { await (/\.zip$/i.test(f.name) ? restore(f) : one(f)); } catch (e) { job.log.push(`${f.name}: ${e.message === 'PASSWORD' ? 'パスワード付きのため読み込めません' : e.message || '読み込めませんでした'}`); }
      job.n++; prog();
    });
  }
  async function one(f) {
    await ready; await S.loaded; if (S.error) throw new Error(S.error);
    const b = new Uint8Array(await f.arrayBuffer()), sha = await S.sha(b), log = t => job.log.push(`${f.name}: ${t}`);
    if ([...S.docs.values()].some(d => d.pdf?.sha === sha)) { job.dup++; return; }
    const r = await R.readOrder(b, { note: m => { job.now = `${f.name}　${m}`; prog(); } }), d = L.parse(r.lines, r.list[0] || '');
    if (!d.no) { d.warn = true; d.note = '注文番号が見つかりません。' + (d.note || '必要なら入力してください'); } else if (r.ocr) { d.warn = true; d.note = '注文番号は画像から読み取りました。' + d.note; }
    let k = L.keyOf(d, sha.slice(0, 16)); if (!S.docs.has(k)) k = [...S.docs].find(([q, o]) => d.kind === 'other' ? q === L.keyOf(d, f.name) : d.inv && o.kind === 'invoice' && o.no === d.no && L.invs(o).join() === L.invs(d).join())?.[0] || k; const old = S.docs.get(k);
    if (old && old.pdf) {
      if (L.total(old) === L.total(d) || old.edited) { job.dup++; log('同じ書類が登録済みのため、追加しませんでした'); return; }
      k = (k + '~' + sha.slice(0, 8)).slice(0, 190); log('同じ注文の書類ですが金額が違うため、新しい版として追加しました');
    }
    const meta = await S.putFile(k, b);
    // 金額だけ先に記録してあった書類には、PDFを付け足す
    const mate = d.no && [...S.docs.values()].find(o => o.no === d.no && (o.budget || o.memo || o.done)); // 同じ注文に付けた予算やメモを引き継ぐ
    if (mate) Object.assign(d, { budget: mate.budget || '', memo: mate.memo || '', done: !!mate.done });
    const doc = old && !old.pdf ? { ...copy(old), issued: old.issued || d.issued, seller: old.seller || d.seller } : { ...d, file: f.name };
    S.set(k, { ...doc, pdf: meta, at: Date.now() }); job.add++; if (d.warn && !old) log(d.note);
  }
  // 登録済みの書類を、保存してあるPDFから読み直す。予算・メモ・保存名などは残す
  async function reread(k, force) {
    const o = S.docs.get(k); if (!o?.pdf) return; await ready; const r = await R.readOrder(await S.getFile(k), { image: !!force }), d = L.parse(r.lines, o.no || r.list[0] || ''), now = S.docs.get(k); if (!now || now.edited && !force) return;
    if (d.kind === 'other' && !force) d.items = null; // 読み取れなかったら、版だけ進めて中身は変えない
    const n = copy(d.items ? { ...now, ...d, date: d.date || now.date, edited: false } : { ...now, v: L.VERSION }); for (const q of ['invs', 'warn', 'edited']) if (!n[q] || d.items && q !== 'edited' && !d[q]) delete n[q];
    S.set(k, n); return L.total(n) !== L.total(now);
  }
  let going = false;
  async function refresh() { // 古い読み取り方で登録した請求書を直す。手で直したものには触らない
    if (going || S.error) return; going = true; let n = 0;
    try { for (const [k, d] of [...S.docs]) if (d.kind === 'invoice' && d.pdf && !d.edited && (d.v || 1) < L.VERSION) try { if (await reread(k)) n++; } catch (e) { console.warn(e); } } finally { going = false; }
    if (n) toast(`登録済みの請求書${n}件をPDFから読み直し、金額を直しました`, 8000);
  }
  // バックアップのZIPから、予算やメモも含めて戻す。ただのPDFのZIPなら、中のPDFを登録する
  async function restore(f) {
    await ready; await S.loaded; if (S.error) throw new Error(S.error);
    const l = await R.unzip(new Uint8Array(await f.arrayBuffer())), m = l.find(x => x.name === 'データ.json');
    if (!m) { for (const x of l.filter(x => /\.pdf$/i.test(x.name))) { job.now = x.name; prog(); await one(new File([x.data], x.name)); } return; }
    const by = new Map(); for (const x of l) if (/\.pdf$/i.test(x.name)) by.set(await S.sha(x.data), x.data);
    let n = 0; const all = JSON.parse(new TextDecoder().decode(m.data)).docs;
    for (const [k, d] of all) {
      job.now = `${f.name}　${++n} / ${all.length}`; prog(); const old = S.docs.get(k), b = d.pdf && by.get(d.pdf.sha);
      if (old && (old.pdf || !b) || d.pdf && [...S.docs.values()].some(o => o.pdf?.sha === d.pdf.sha)) { job.dup++; continue; }
      const c = old ? copy(old) : copy(d); delete c.pdf; if (b) c.pdf = await S.putFile(k, b); S.set(k, c); job.add++;
    }
    await refresh();
  }
  async function drop(dt) { // フォルダの中もたどる
    const es = [...dt.items].map(i => i.webkitGetAsEntry?.()).filter(Boolean), out = [], flat = [...dt.files];
    if (!es.some(e => e.isDirectory)) return add(flat);
    const walk = async e => { if (e.isFile) out.push(await new Promise((a, b) => e.file(a, b))); else { const rd = e.createReader(); for (;;) { const l = await new Promise((a, b) => rd.readEntries(a, b)); if (!l.length) break; for (const x of l) await walk(x); } } };
    try { for (const e of es) await walk(e); } catch { toast('フォルダの一部を読み込めませんでした'); }
    add(out.filter(f => /\.(pdf|zip)$/i.test(f.name)));
  }
  $('dz').onclick = () => $('bfile').click(); $('bfile').onchange = e => { add([...e.target.files]); e.target.value = ''; };

  /* デスクトップ版: 保存フォルダの中のPDFを、年度ごとのフォルダと保存名に合わせる */
  let tidyT; const tidy = () => { if (!mac || S.where !== 'mac' || S.error) return; clearTimeout(tidyT); tidyT = setTimeout(() => mac.tidy([...S.docs].filter(([, d]) => d.pdf).map(([k, d]) => { const g = groups.find(g => g.ks.includes(k)), y = L.fiscal(d.date || g?.date); return [k, y ? y + '年度' : '日付なし', names.get(k)]; })).catch(e => console.warn(e)), 800); };

  /* 検索 */
  const norm = s => (s || '').normalize('NFKC').toLowerCase();
  function range() {
    const v = $('fp').value, t = today(), y = +L.fiscal(t), [Y, m] = t.split('-').map(Number);
    if (v === 'fy') return [`${y}-04-01`, `${y + 1}-03-31`]; if (v === 'py') return [`${y - 1}-04-01`, `${y}-03-31`];
    if (v === 'm') return [`${Y}-${p2(m)}-01`, `${Y}-${p2(m)}-31`]; if (v === 'pm') { const q = m === 1 ? [Y - 1, 12] : [Y, m - 1]; return [`${q[0]}-${p2(q[1])}-01`, `${q[0]}-${p2(q[1])}-31`]; }
    return v === 'c' ? [$('ff').value, $('ft').value] : ['', ''];
  }
  /* 請求書と注文の詳細を、注文ごとに1件へまとめる */
  function group() {
    const key = new Map([...S.docs].map(([k, d]) => [d, k])), rank = { invoice: 0, order: 1, other: 2 }, first = (l, f) => l.map(f).find(Boolean) || '';
    groups = L.orders([...S.docs.values()]).map(o => {
      const l = o.docs.sort((a, b) => rank[a.kind] - rank[b.kind] || names.get(key.get(a)).localeCompare(names.get(key.get(b)), 'ja', { numeric: true })), u = l.filter(d => o.use.has(d));
      return { ...o, id: o.no || 'k:' + key.get(l[0]), docs: l, used: u, ks: l.map(d => key.get(d)), key, items: u.flatMap(d => d.items), date: first(u, d => d.date) || first(l, d => d.date), seller: first(u, d => d.seller), budget: first(l, d => d.budget), memo: first(l, d => d.memo), done: l.some(d => d.done), at: Math.max(...l.map(d => d.at || 0)), warn: o.inv === 'part' || u.some(d => d.warn && !d.edited), files: l.filter(d => d.pdf).length };
    });
  }
  function filter() {
    const w = norm($('fq').value).split(/\s+/).filter(Boolean), [from, to] = range(), lo = $('fa').value, hi = $('fb').value, b = $('fg').value, st = $('fs').value, o = $('fo').value;
    const ok = { '': () => true, n: g => !g.done, d: g => g.done, w: g => g.warn, i: g => g.inv !== 'ok', o: g => g.ord !== 'ok', x: g => g.files < g.docs.length }[st];
    const l = groups.filter(g => {
      if (from && !(g.date >= from) || to && !(g.date && g.date <= to) || lo !== '' && g.total < +lo || hi !== '' && g.total > +hi || !ok(g)) return false;
      if (b && (b === '-' ? g.budget : g.budget !== b.slice(1))) return false;
      if (!w.length) return true; const t = norm(g.docs.flatMap((d, i) => [d.no, d.inv, d.date, d.seller, d.budget, d.memo, d.file, names.get(g.ks[i]), L.KIND[d.kind], ...d.items.flatMap(i => [i.name, i.asin, i.seller])]).join(' ')); return w.every(x => t.includes(x));
    });
    const by = { date: (a, b) => b.date.localeCompare(a.date), old: (a, b) => (a.date || '9').localeCompare(b.date || '9'), high: (a, b) => b.total - a.total, low: (a, b) => a.total - b.total, at: (a, b) => b.at - a.at }[o];
    return l.sort((a, b) => by(a, b) || a.id.localeCompare(b.id));
  }
  const amt = l => l.reduce((s, g) => s + g.total, 0), picked = () => groups.filter(g => sel.has(g.id));

  function draw() {
    const all = [...S.docs.values()], wait = S.where === 'wait' || !S.ok && !all.length; rename(); group(); tidy();
    $('sumv').textContent = wait && !all.length ? '…' : L.fmt(amt(groups));
    const bs = [...new Set(all.map(d => d.budget).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ja')), cur = $('fg').value, sig = bs.join('\n');
    if ($('fg').dataset.s !== sig) { $('fg').dataset.s = sig; $('fg').replaceChildren(new Option('すべて', ''), new Option('（予算なし）', '-'), ...bs.map(b => new Option(b, '=' + b))); $('fg').value = cur; if ($('fg').selectedIndex < 0) $('fg').value = ''; $('bl').replaceChildren(...bs.map(b => new Option(b))); }
    for (const k of sel) if (!groups.some(g => g.id === k)) sel.delete(k);
    shown = filter(); const sum = amt(shown), some = shown.length !== groups.length;
    $('rv').textContent = L.fmt(sum); $('rn').textContent = `${some ? '検索結果' : '登録済み'} ${shown.length}件の注文${some ? `（全${groups.length}件）` : `（PDF ${all.filter(d => d.pdf).length}件）`}の合計`; $('clr').hidden = !some; $('csv').disabled = $('zipv').disabled = !shown.length;
    bars($('ag'), shown, d => d.budget || '（予算なし）'); bars($('am'), shown, d => d.date ? d.date.slice(0, 7).replace('-', '年') + '月' : '日付なし', true); $('agg').hidden = !shown.length;
    const act = document.activeElement?.dataset?.k, rows = shown.slice(0, limit).map(row);
    if (rows.length) { const c = h('input'), t = shown.map(g => g.id); c.type = 'checkbox'; c.checked = t.every(k => sel.has(k)); c.setAttribute('aria-label', '表示中をすべて選択'); c.onchange = () => { t.forEach(k => c.checked ? sel.add(k) : sel.delete(k)); draw(); }; rows.unshift(h('div', 'r h', c, h('span', '', '注文日'), h('span', '', '品名'), h('span', '', '金額（税込）'), h('span', '', ''))); }
    if (shown.length > limit) { const b = h('button', '', `さらに表示（残り${shown.length - limit}件）`); b.onclick = () => { limit += 200; draw(); }; rows.push(b); }
    if (!rows.length) { const e = h('div', '', wait ? '保存先に接続しています' : all.length ? '条件に合う書類がありません' : 'まだ書類がありません。上の枠にPDFを落とすと、ここに一覧ができます。'); e.id = 'emp'; rows.push(e); }
    $('list').replaceChildren(...rows); if (act) $('list').querySelector(`[data-k="${CSS.escape(act)}"]`)?.focus({ preventScroll: true });
    const s = picked(); $('bar').hidden = !s.length; $('bn').textContent = `${s.length}件の注文を選択　${L.fmt(amt(s))}`; $('bdone').textContent = s.length && s.every(g => g.done) ? '未処理に戻す' : '処理済みにする';
    const mb = all.reduce((a, d) => a + (d.pdf?.stored || 0), 0) / 1048576;
    $('fw').textContent = S.error || { claude: 'PDFと読み取った内容は、claude.ai上のあなただけが読める領域に保存しています。この画面を共有しても、ほかの人には見えません。', browser: 'PDFと読み取った内容は、このブラウザの中だけに保存しています。', mac: `PDFと読み取った内容は、この${mac?.mac ? 'Mac' : 'パソコン'}の「${mac?.dir}」に保存しています。外部には送りません。`, wait: '保存先に接続しています。', none: '保存できない環境です。' }[S.where];
    $('fw').className = S.error ? 'wn' : ''; $('fu').textContent = S.where === 'claude' ? `使用量 約${mb.toFixed(1)} MB（上限100 MB。この画面を使う全員の合計）` : `使用量 約${mb.toFixed(1)} MB`; $('bak').disabled = !all.length; $('dz').classList.toggle('has', all.length > 0);
  }
  function bars(el, l, key, time) {
    const m = new Map(); for (const g of l) m.set(key(g), (m.get(key(g)) || 0) + g.total);
    let a = [...m].sort((x, y) => time ? y[0].localeCompare(x[0]) : y[1] - x[1]); const more = a.length - 12; a = a.slice(0, 12); const top = Math.max(1, ...a.map(x => x[1]));
    el.replaceChildren(...a.map(([n, v]) => { const i = h('i'); i.style.width = Math.max(0, v / top * 100) + '%'; return h('div', 'br', h('span', '', n), h('div', '', i), h('span', '', L.fmt(v))); }), ...(more > 0 ? [h('p', 'hint', `ほか${more}件は、期間を絞ると表示されます`)] : []));
  }
  // 請求書・注文の詳細がそろっているかを示すアイコン
  const ICON = { ok: '<path d="M4 1.5h7l4 4v11H4z" fill="currentColor"/><path d="m6.4 10.6 2.2 2.2 4-4.4" fill="none" stroke="var(--bar)" stroke-width="1.8"/>', part: '<path d="M4 1.5h7l4 4v11H4z" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M9.5 6.5v4.6M9.5 12.8v1.7" stroke="currentColor" stroke-width="1.8"/>', none: '<path d="M4 1.5h7l4 4v11H4z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-dasharray="2.4 2"/>' };
  function mark(kind, state, g) {
    const l = g.docs.filter(d => d.kind === kind), no = l.length && l.some(d => !d.pdf), st = state === 'ok' && no ? 'part' : state, e = h('span', 'ic ' + st), v = document.createElement('span'); v.innerHTML = `<svg viewBox="0 0 19 18" width="19" height="18" aria-hidden="true">${ICON[st]}</svg>`;
    e.append(v.firstChild, L.KIND[kind] + (c => kind === 'invoice' && c > 1 ? ` ${c}件` : '')(new Set(l.flatMap((d, i) => L.invs(d).length ? L.invs(d) : [i])).size) + (st === 'none' ? ' なし' : no ? ' PDFなし' : st === 'part' ? ' 不足？' : '')); return e;
  }
  const marks = g => h('div', 'ms', mark('invoice', g.inv, g), mark('order', g.ord, g));
  function row(g) {
    const c = h('input'), t = h('button', 't', h('b', '', g.items[0]?.name || '（品名なし）')), nm = g.no || g.docs[0].file; c.type = 'checkbox'; c.checked = sel.has(g.id); c.dataset.k = 'c' + g.id; c.setAttribute('aria-label', '選択: ' + nm); c.onchange = () => { c.checked ? sel.add(g.id) : sel.delete(g.id); draw(); };
    t.dataset.k = 't' + g.id; t.onclick = () => detail(g.id); const b = h('button', '', g.files > 1 ? `保存（${g.files}件）` : '保存'); b.dataset.k = 'g' + g.id; b.disabled = !g.files; b.title = g.files ? g.ks.filter(k => S.docs.get(k).pdf).map(k => names.get(k)).join('\n') : 'PDFが登録されていません'; b.setAttribute('aria-label', `この注文のPDFをまとめて保存: ${nm}`); b.onclick = () => save([g]);
    const m = h('div', 'm', h('span', '', g.no || '注文番号なし'), g.items.length > 1 ? h('span', '', `ほか${g.items.length - 1}品目`) : null, g.budget ? h('strong', '', g.budget) : null, g.done ? h('span', '', '処理済み') : null, g.warn ? h('em', '', '要確認') : null);
    return h('div', 'r', c, h('span', 'd', (g.date || '日付なし').replaceAll('-', '/')), h('div', 'p', t, m, marks(g)), h('span', 'a', L.fmt(g.total)), h('span', 'k', b));
  }

  /* 取り出し */
  let busy = false;
  async function guard(f) { if (busy) return; busy = true; try { await f(); } catch (e) { toast(e.message || '処理できませんでした', 7000); } finally { busy = false; } }
  const keys = l => l.flatMap(g => g.ks).filter(k => S.docs.get(k)?.pdf);
  // 注文に付いたPDFを続けて保存する。1件ずつ確認が出るので、終わってから次へ進む
  const save = l => guard(async () => {
    const all = keys(l), ok = new Set(); if (!all.length) return toast('選んだ注文にはPDFが登録されていません');
    if (mac && all.length > 1) { // デスクトップ版では保存先のフォルダを一度だけ選ぶ
      const fs = []; for (const k of all) fs.push({ name: names.get(k), data: await S.getFile(k) });
      const to = await mac.saveMany(fs); if (!to) return; if (l.length > 1) sel.clear(); toast(`${fs.length}件のPDFを「${to}」に保存しました`, 5000); return draw();
    }
    for (const k of all) {
      if (all.length > 1) toast(`保存中 ${ok.size + 1} / ${all.length}`, 0);
      if (!await put(names.get(k), pdf(await S.getFile(k)))) { if (ok.size) toast(`${all.length}件中${ok.size}件を保存しました`, 7000); break; }
      ok.add(k); if (all.length > 1) await new Promise(r => setTimeout(r, 400));
    }
    if (l.length > 1) for (const g of l) if (keys([g]).every(k => ok.has(k))) sel.delete(g.id);
    if (ok.size === all.length) toast(all.length > 1 ? `${ok.size}件のPDFを保存しました` : '保存しました: ' + names.get(all[0])); draw();
  });
  const pack = (gs, file, extra = []) => guard(async () => {
    const l = keys(gs), out = [], bad = []; if (!l.length && !extra.length) return toast('PDFが登録された書類がありません');
    for (const k of l) { toast(`PDFを集めています ${out.length + 1} / ${l.length}`, 0); try { out.push({ name: names.get(k), data: await S.getFile(k) }); } catch { bad.push(names.get(k)); } }
    if (await put(file, R.zip([...out, ...extra]))) toast(`${out.length}件をZIPで保存しました${bad.length ? `。読み出せなかったもの: ${bad.join('、')}` : ''}`, bad.length ? 9000 : 3500);
  });
  const table = l => L.csv(l.flatMap(g => g.used.map(d => ({ d: { ...d, date: d.date || g.date, budget: g.budget, memo: g.memo, done: g.done }, name: names.get(g.key.get(d)), inv: g.inv, ord: g.ord }))));
  $('csv').onclick = () => guard(async () => { if (await put(`Amazon購入データ_${today()}.csv`, new Blob([table(shown)], { type: 'text/csv' }))) toast('CSVを保存しました'); });
  $('zipv').onclick = () => pack(shown, `Amazon領収書_${today()}.zip`);
  $('bak').onclick = () => pack(groups, `Amazon領収書バックアップ_${today()}.zip`, [{ name: '購入データ.csv', data: new TextEncoder().encode(table(groups)) }, { name: 'データ.json', data: new TextEncoder().encode(JSON.stringify({ v: 1, docs: [...S.docs] })) }]);
  $('bone').onclick = () => save(picked()); $('bzip').onclick = () => pack(picked(), `Amazon領収書_${today()}.zip`);
  $('bno').onclick = () => { sel.clear(); draw(); };
  const each = f => { for (const k of picked().flatMap(g => g.ks)) { const d = copy(S.docs.get(k)); f(d); S.set(k, d); } };
  $('bgo').onclick = () => { const v = $('bset').value.trim(), n = picked().length; each(d => { d.budget = v; }); toast(v ? `${n}件に「${v}」を付けました` : `${n}件の予算を外しました`); };
  $('bset').onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) $('bgo').click(); };
  $('bdone').onclick = () => { const on = !picked().every(g => g.done); each(d => { d.done = on; }); };
  // 取り消せない削除は、2回押してもらう
  const twice = (b, f, ask = '本当に削除（元に戻せません）') => { const t = b.textContent; b.onclick = () => { if (b.dataset.sure) { delete b.dataset.sure; b.textContent = t; f(); } else { b.dataset.sure = 1; b.textContent = ask; setTimeout(() => { delete b.dataset.sure; b.textContent = t; }, 4000); } }; };
  twice($('bdel'), () => { const l = picked(); sel.clear(); run(async () => { for (const k of l.flatMap(g => g.ks)) await S.remove(k); toast(`${l.length}件の注文を削除しました`); }); });
  for (const i of ['fq', 'ff', 'ft', 'fa', 'fb']) $(i).oninput = () => { limit = 200; draw(); };
  for (const i of ['fp', 'fg', 'fs', 'fo']) $(i).onchange = () => { document.querySelectorAll('.fc').forEach(e => e.hidden = $('fp').value !== 'c'); limit = 200; draw(); };
  $('more').onclick = () => $('more').setAttribute('aria-expanded', $('flt').classList.toggle('on'));
  $('clr').onclick = () => { for (const i of ['fq', 'ff', 'ft', 'fa', 'fb', 'fp', 'fg', 'fs']) $(i).value = ''; $('fp').onchange(); };

  /* 1件の注文の内容 */
  let open = '', view = '';
  function detail(id) {
    const g = groups.find(x => x.id === id); if (!g) return $('dt').close(); const F = $('fm'), fresh = !$('dt').open; open = id;
    const upd = (k, f, edit) => { const d = S.docs.get(k) && copy(S.docs.get(k)); if (!d) return; f(d); if (edit) d.edited = true; S.set(k, d); };
    const now = () => { rename(); group(); const n = groups.find(x => x.ks.includes(g.ks[0])); if (n) { open = n.id; $('dta').textContent = L.fmt(n.total); } return n; };
    // 予算・日付などは、この注文の書類すべてに書き込む
    const field = (label, key, type = 'text', list) => { const i = h(type === 'area' ? 'textarea' : 'input'); if (type === 'area') i.rows = 2; else i.type = type; i.value = g[key] || ''; if (list) i.setAttribute('list', list); i.onchange = () => { const v = i.value.trim(); g.ks.forEach(k => upd(k, d => { d[key] = v; })); const n = now(); if (key === 'no' && n) detail(n.id); }; return h('label', '', label, i); };
    const dn = h('input'); dn.type = 'checkbox'; dn.checked = g.done; dn.onchange = () => { g.ks.forEach(k => upd(k, d => { d.done = dn.checked; })); now(); };
    const items = h('div'); for (const d0 of g.used) {
      const k = g.key.get(d0), d = copy(d0), box = h('div'), keep = () => { upd(k, x => { x.items = copy(d.items); }, true); const n = now(); if (n && n.used.map(q => n.key.get(q)).join() !== g.used.map(q => g.key.get(q)).join()) detail(n.id); }; // 集計に使う書類が替わったら表示し直す
      const lines = () => box.replaceChildren(...(g.used.length > 1 ? [h('p', 'hint', `${L.KIND[d.kind]} ${d.inv}　${L.fmt(L.total(d))}`)] : []), ...d.items.map((i, z) => {
        const n = h('textarea'), q = h('input'), a = h('input'), x = h('button', '', '×'); n.rows = 1; n.value = i.name; q.type = a.type = 'number'; q.value = i.qty; a.value = i.amount; n.setAttribute('aria-label', '品名'); q.setAttribute('aria-label', '数量'); a.setAttribute('aria-label', '金額（税込）'); x.setAttribute('aria-label', 'この品目を消す');
        n.onchange = () => { i.name = n.value.trim(); keep(); }; q.onchange = () => { i.qty = +q.value || 0; keep(); }; a.onchange = () => { i.amount = Math.round(+a.value) || 0; keep(); }; x.onclick = () => { d.items.splice(z, 1); keep(); lines(); }; return h('div', 'it', n, q, a, x);
      }), ...(d.adj ? [h('div', 'it', h('span', 'nm', '送料・割引など'), h('span'), h('span', 'e', L.fmt(d.adj)))] : []), plus);
      const plus = h('button', '', '品目を追加'); plus.onclick = () => { d.items.push({ name: '', asin: '', qty: 1, amount: 0 }); lines(); box.querySelectorAll('textarea')[d.items.length - 1].focus(); };
      lines(); items.append(box);
    }
    const docs = g.docs.map((d, z) => { // 書類ごとの表示・名前・削除
      const k = g.ks[z], v = h('button', '', '表示'), n = h('input'), one = h('button', '', '保存'), x = h('button', '', '削除'); n.value = names.get(k); n.setAttribute('aria-label', '保存するときの名前'); n.onchange = () => { upd(k, q => { q.title = n.value.trim(); }); now(); n.value = names.get(k); };
      v.disabled = one.disabled = !d.pdf; v.onclick = () => show(k); v.dataset.v = k; one.onclick = () => guard(async () => { if (await put(names.get(k), pdf(await S.getFile(k)))) toast('保存しました: ' + names.get(k)); });
      twice(x, () => run(async () => { await S.remove(k); rename(); group(); const n = groups.find(q => g.ks.some(w => w !== k && q.ks.includes(w))); if (n) detail(n.id); else $('dt').close(); toast('書類を削除しました'); }));
      if (mac && d.pdf) { const o = h('button', '', mac.mac ? 'Finderで表示' : 'フォルダーを開く'), pv = h('button', '', mac.mac ? 'プレビューで開く' : 'PDFを開く'), fail = e => toast(e.message.replace(/^.*Error: /, ''), 6000); o.onclick = () => mac.reveal(k, d.pdf.sha).catch(fail); pv.onclick = () => mac.openFile(k, d.pdf.sha).catch(fail); return h('div', 'dc', h('span', 'hint', `${L.KIND[d.kind]} ${d.inv}`), n, v, one, x, h('div', 'row2 mr', pv, o)); }
      return h('div', 'dc', h('span', 'hint', `${L.KIND[d.kind]} ${d.inv}${d.pdf ? '' : '　PDFなし'}`), n, v, one, x);
    });
    const again = h('button', '', 'PDFから読み直す'); again.onclick = () => run(async () => { try { for (const k of g.ks) await reread(k, true); rename(); group(); const n = groups.find(q => q.ks.includes(g.ks[0])); if (n && $('dt').open) detail(n.id); toast('PDFから読み直しました'); } catch (e) { toast(e.message, 6000); } }); if (g.docs.some(d => d.edited)) twice(again, again.onclick, '手直しを消して読み直す');
    const tot = h('b', '', L.fmt(g.total)); tot.id = 'dta'; const H = h('h2', '', '注文 ', g.no || '（番号なし）', '　', tot); H.id = 'dth';
    const sv = h('button', 'go', g.files > 1 ? `${g.files}件のPDFをまとめて保存` : 'PDFを保存'), cl = h('button', '', '閉じる'), rm = h('button', '', '注文ごと削除'); sv.disabled = !g.files; sv.onclick = () => save([groups.find(x => x.id === open) || g]); cl.onclick = () => $('dt').close(); rm.style.marginLeft = 'auto'; twice(rm, () => { $('dt').close(); run(async () => { for (const k of g.ks) await S.remove(k); toast('削除しました'); }); });
    const bad = g.used.filter(d => d.warn && !d.edited), notes = [...bad.map(d => h('p', 'wn', d.note)), ...g.used.filter(d => d.note && !bad.includes(d)).map(d => h('p', 'hint', d.note)), ...(g.note ? [h('p', g.inv === 'part' ? 'wn' : 'hint', g.note)] : [])];
    if (bad.length) { const c = h('button', '', '確認済みにする'); c.onclick = () => { bad.forEach(d => upd(g.key.get(d), () => {}, true)); now(); detail(open); }; notes.push(c); }
    F.replaceChildren(H, marks(g), ...notes, h('div', 'g', field('予算', 'budget', 'text', 'bl'), field('注文日', 'date', 'date')), h('label', 'c', dn, '処理済み'), field('メモ', 'memo', 'area'), h('div', '', h('span', 'hint', '品目（品名・数量・税込金額）'), items), h('div', '', h('span', 'hint', '書類'), ...docs, g.files ? again : ''), h('div', 'g', field('注文番号', 'no'), field('発行者・販売元', 'seller')), h('div', 'row2', sv, cl, rm));
    if (fresh) { $('dt').showModal(); F.scrollTop = 0; cl.focus({ preventScroll: true }); view = ''; }
    if (!g.ks.includes(view)) { const k = g.ks.find(k => S.docs.get(k)?.pdf); if (k) show(k); else { view = ''; $('pv').replaceChildren(h('p', '', 'この注文にはPDFが登録されていません。同じPDFを一覧の画面に落とすと、ここに付きます。')); } } else press();
  }
  const press = () => $('fm').querySelectorAll('[data-v]').forEach(b => b.setAttribute('aria-pressed', b.dataset.v === view));
  function show(k) {
    view = k; press(); $('pv').replaceChildren(h('p', '', 'PDFを読み込んでいます')); $('pv').scrollTop = 0;
    run(async () => {
      try {
        const b = await S.getFile(k); await ready; if (view !== k) return; const M = mupdf(), doc = M.Document.openDocument(b, 'application/pdf'), out = [];
        for (let i = 0; i < Math.min(doc.countPages(), 10); i++) { const p = doc.loadPage(i), q = p.getBounds(), z = Math.min(3, 1200 / (q[2] - q[0])), x = p.toPixmap([z, 0, 0, z, 0, 0], M.ColorSpace.DeviceRGB, false), src = x.getPixels(), W = x.getWidth(), Hh = x.getHeight(), im = new ImageData(W, Hh); for (let a = 0, c = 0; a < src.length; a += 3, c += 4) { im.data[c] = src[a]; im.data[c + 1] = src[a + 1]; im.data[c + 2] = src[a + 2]; im.data[c + 3] = 255; } const cv = h('canvas'); cv.width = W; cv.height = Hh; cv.setAttribute('role', 'img'); cv.setAttribute('aria-label', `${i + 1}ページ目`); cv.getContext('2d').putImageData(im, 0, 0); out.push(cv); x.destroy(); p.destroy(); }
        doc.destroy(); $('pv').replaceChildren(...out);
      } catch (e) { if (view === k) $('pv').replaceChildren(h('p', 'wn', e.message || 'PDFを表示できませんでした')); }
    });
  }
  $('dt').onclose = () => { open = view = ''; $('pv').replaceChildren(); };
  S.loaded.then(() => { S.ok = true; draw(); run(refresh); }); draw();
  return { drop, add, S };
}
