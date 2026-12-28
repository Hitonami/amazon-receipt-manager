// 読み取りと集計の確認
import assert from 'node:assert/strict';
import * as M from '../web/mupdf.js'; import * as R from '../web/rename.js'; import * as L from '../web/ledger.js'; import { files, NUMBER, NUMBER2, combined } from './fixtures.mjs';
R.init(M); const docs = [];
for (const [name, make] of Object.entries(files)) { const r = await R.readOrder(make(), { image: false }); assert.deepEqual(r.list, [NUMBER], name); docs.push({ ...L.parse(r.lines, r.list[0]), file: name }); }
const [c, b, o] = docs;
assert.equal(L.total(b), 6000); assert.equal(L.total(c), 4000); assert.equal(L.total(o), 10000);
assert.deepEqual(b.items.map(i => [i.name, i.asin, i.qty, i.amount]), [['見本モニター 24インチ白', 'B000000001', 1, 4000], ['見本ケーブル 1m黒', 'B000000003', 2, 2000]]);
assert.deepEqual(o.items.map(i => [i.qty, i.amount]), [[2, 8000], [2, 2000]]);
assert.equal(L.grand(docs), 10000); // 請求書と注文の詳細を二重に数えない
assert.equal(L.orders([b, o])[0].inv, 'part'); assert.equal(L.orders(docs)[0].inv, 'ok');
// 1つのPDFに複数の請求書
const cr = await R.readOrder(combined(), { image: false }), cd = { ...L.parse(cr.lines, cr.list[0]), file: 'invoice.pdf', at: 1 }, od = { no: NUMBER2, kind: 'order', inv: '', items: [{ name: 'x', qty: 1, amount: 1337 }], adj: 0 };
assert.deepEqual(cd.invs, ['JPTEST000000A', 'JPTEST000000B']); assert.deepEqual(cd.items.map(i => [i.inv, i.amount]), [['JPTEST000000A', 538], ['JPTEST000000B', 500], ['JPTEST000000B', 299]]);
assert.equal(L.total(cd), 1337); assert.equal(cd.adj, 0); assert.ok(!cd.warn); assert.equal(L.orders([cd, od])[0].inv, 'ok');
assert.equal(L.grand([cd, { ...od, kind: 'invoice', inv: 'JPTEST000000A', items: [{ amount: 538 }], at: 2 }]), 1337); // 同じ請求書が単独のPDFでもあっても二重に数えない
const l = docs.map(d => ({ name: d.file, no: d.no })); R.assign(l);
assert.deepEqual(l.map(x => x.to), [`invoice - 注文番号 ${NUMBER}-2.pdf`, `invoice - 注文番号 ${NUMBER}-1.pdf`, `注文の詳細 - 注文番号 ${NUMBER}.pdf`]);
const z = await R.unzip(new Uint8Array(await R.zip([{ name: 'あ.pdf', data: new Uint8Array([1, 2, 3]) }]).arrayBuffer())); assert.deepEqual([z[0].name, ...z[0].data], ['あ.pdf', 1, 2, 3]);
console.log('読み取り・集計: OK');
