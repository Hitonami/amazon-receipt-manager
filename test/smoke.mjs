// 作ったアプリを実際に起動し、登録・保存・再起動・復元まで確かめる
import assert from 'node:assert/strict'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { createHash } from 'node:crypto';
import { _electron } from 'playwright-core'; import { files, NUMBER } from './fixtures.mjs';
const name = JSON.parse(fs.readFileSync('package.json', 'utf8')).productName, plat = process.platform;
const base = fs.readdirSync('dist').find(d => d.includes(plat === 'darwin' ? 'darwin-' + process.arch : plat + '-' + process.arch)), exe = plat === 'darwin' ? `dist/${base}/${name}.app/Contents/MacOS/${name}` : `dist/${base}/${name}${plat === 'win32' ? '.exe' : ''}`;
const pdfs = Object.entries(files).map(([n, f]) => [n, Buffer.from(f())]), sha = b => createHash('sha256').update(b).digest('hex'), want = pdfs.map(([, b]) => sha(b)).sort();
const temp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'receipt-')); fs.mkdirSync(d + '/out'); return d; };
const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
async function start(dir) {
  const app = await _electron.launch({ executablePath: path.resolve(exe), args: plat === 'linux' ? ['--no-sandbox'] : [], env: { ...process.env, RECEIPT_TEST_DIR: dir } }), w = await app.firstWindow(); w.on('pageerror', e => { console.error(e); process.exitCode = 1; });
  await w.waitForFunction(() => !document.querySelector('#sumv').textContent.includes('…')); return { app, w };
}
const drop = async (w, l) => { await w.evaluate(l => { const d = new DataTransfer(); for (const [n, b] of l) d.items.add(new File([Uint8Array.from(atob(b), c => c.charCodeAt(0))], n)); document.querySelector('#dz').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: d })); }, l.map(([n, b]) => [n, b.toString('base64')])); await w.waitForFunction(() => document.querySelector('#prog b')?.textContent.includes('登録しました'), null, { timeout: 60000 }); await w.waitForTimeout(2000); };
const check = async (w, dir) => { assert.match(await w.innerText('#sum'), /10,000/); assert.equal(await w.locator('.r:not(.h)').count(), 1); assert.equal(await w.locator('.ic.ok').count(), 2); const l = walk(dir + '/lib/PDF'); assert.deepEqual(l.map(p => sha(fs.readFileSync(p))).sort(), want); assert.deepEqual(l.map(p => path.basename(p).normalize('NFC')).sort(), [`invoice - 注文番号 ${NUMBER}-1.pdf`, `invoice - 注文番号 ${NUMBER}-2.pdf`, `注文の詳細 - 注文番号 ${NUMBER}.pdf`].sort()); };
const A = temp(); let { app, w } = await start(A); fs.mkdirSync('shots', { recursive: true });
await drop(w, pdfs); await check(w, A); console.log('登録: OK');
await w.locator('.r .k button').first().click(); await w.waitForTimeout(1000); await w.click('#bak'); await w.waitForTimeout(1500); const out = fs.readdirSync(A + '/out'); assert.equal(out.filter(n => n.endsWith('.pdf')).length, 3); await w.screenshot({ path: `shots/${plat}-list.png` });
await w.locator('.t').first().click(); await w.waitForSelector('#pv canvas'); await w.screenshot({ path: `shots/${plat}-detail.png` }); console.log('表示・保存・バックアップ: OK');
await app.close(); ({ app, w } = await start(A)); await check(w, A); await app.close(); console.log('再起動: OK');
const B = temp(), z = out.find(n => n.endsWith('.zip')); ({ app, w } = await start(B)); await drop(w, [[z, fs.readFileSync(path.join(A, 'out', z))]]); await check(w, B); await app.close(); console.log('復元: OK');
