// Amazon領収書管理 デスクトップ版（macOS / Windows）。画面はWeb版と共通で、保存先だけをこのパソコンの「書類（ドキュメント）」フォルダにする
const { app, BrowserWindow, Menu, dialog, ipcMain, protocol, shell } = require('electron');
const fs = require('fs'), fsp = fs.promises, path = require('path'), crypto = require('crypto');

const MAC = process.platform === 'darwin';
const TEST = process.env.RECEIPT_TEST_DIR; // 自動テスト用
app.setName('Amazon領収書管理');
if (TEST) app.setPath('userData', path.join(TEST, 'user'));
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true } }]);
if (!app.requestSingleInstanceLock()) app.exit();

/* ---------- 保存フォルダ ---------- */
let LIB, broken = '', index = {}, chain = Promise.resolve();
const F = (...a) => path.join(LIB, ...a), exists = p => fsp.access(p).then(() => true, () => false);
const serial = f => { const p = chain.then(f); chain = p.catch(() => {}); return p; }; // 書き込みは必ず1つずつ行う
async function write(p, data) { const t = p + '.tmp', h = await fsp.open(t, 'w'); try { await h.writeFile(data); await h.sync(); } finally { await h.close(); } await fsp.rename(t, p); }
const part = s => String(s).normalize('NFC').replace(/[\/\\:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '_').slice(0, 180).replace(/[. ]+$/, '') || '_';
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const saveIndex = () => write(F('索引.json'), JSON.stringify(index));

async function prepare() {
  LIB = TEST ? path.join(TEST, 'lib') : path.join(app.getPath('documents'), 'Amazon領収書管理');
  await fsp.mkdir(F('PDF'), { recursive: true }); await fsp.mkdir(F('自動バックアップ'), { recursive: true });
  try { index = JSON.parse(await fsp.readFile(F('索引.json'), 'utf8')); } catch { index = {}; }
}
async function walk(d, out = []) { for (const e of await fsp.readdir(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) await walk(p, out); else if (/\.pdf$/i.test(e.name)) out.push(p); } return out; }
async function locate(k, h) { // Finderで移動や改名をされていても、中身で探し直す
  const p = index[k] && F(index[k].rel); if (p && await exists(p)) return p;
  for (const q of await walk(F('PDF'))) if (sha(await fsp.readFile(q)) === h) { index[k] = { rel: path.relative(LIB, q), want: index[k]?.want }; await saveIndex(); return q; }
  throw new Error('PDFが見つかりません。保存フォルダから移動または削除された可能性があります');
}
async function free(p) { const e = path.extname(p), b = p.slice(0, -e.length); let q = p; for (let n = 2; await exists(q); n++) q = `${b} (${n})${e}`; return q; }

const api = {
  async loadDocs() {
    let t; try { t = await fsp.readFile(F('データ.json'), 'utf8'); } catch (e) { if (e.code === 'ENOENT') return '[]'; broken = e.message; throw e; }
    try { JSON.parse(t); } catch { broken = 'データ.json が壊れています。「自動バックアップ」フォルダの新しいファイルと置き換えてください'; throw new Error(broken); } return t;
  },
  saveDocs: t => serial(async () => {
    if (broken) throw new Error(broken);
    const d = new Date(), day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`, b = F('自動バックアップ', `データ_${day}.json`);
    if (await exists(F('データ.json')) && !await exists(b)) { await fsp.copyFile(F('データ.json'), b); const l = (await fsp.readdir(F('自動バックアップ'))).filter(n => /^データ_.*\.json$/.test(n.normalize('NFC'))).sort(); for (const n of l.slice(0, -30)) await fsp.unlink(F('自動バックアップ', n)); }
    await write(F('データ.json'), t);
  }),
  putFile: (k, b) => serial(async () => { const p = await free(F('PDF', `読み込み中 ${sha(b).slice(0, 12)}.pdf`)); await write(p, b); index[k] = { rel: path.relative(LIB, p) }; await saveIndex(); }),
  getFile: (k, h) => serial(async () => new Uint8Array(await fsp.readFile(await locate(k, h)))),
  delFile: (k, h) => serial(async () => { const p = await locate(k, h).catch(() => null); if (p) await shell.trashItem(p).catch(e => { if (!TEST) throw e; return fsp.unlink(p); }); delete index[k]; await saveIndex(); }), // ゴミ箱へ移すので、間違えても戻せる
  tidy: list => serial(async () => {
    const todo = []; for (const [k, dir, name] of list) { const want = path.join('PDF', part(dir), part(name)); if (index[k] && index[k].want !== want && await exists(F(index[k].rel))) todo.push([k, want]); }
    if (!todo.length) return;
    for (const [k] of todo) { const t = F('PDF', `整理中 ${crypto.randomUUID()}.pdf`); await fsp.rename(F(index[k].rel), t); index[k].rel = path.relative(LIB, t); } // 名前の入れ替えでぶつからないよう、いったん退避する
    await saveIndex();
    for (const [k, want] of todo) { await fsp.mkdir(path.dirname(F(want)), { recursive: true }); const p = await free(F(want)); await fsp.rename(F(index[k].rel), p); index[k] = { rel: path.relative(LIB, p), want }; }
    await saveIndex(); for (const e of await fsp.readdir(F('PDF'), { withFileTypes: true })) if (e.isDirectory()) await fsp.rmdir(F('PDF', e.name)).catch(() => {}); // 空のフォルダだけ消える
  }),
  async saveOne(name, b) {
    let p = TEST ? path.join(TEST, 'out', part(name)) : null;
    if (!p) { const r = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('downloads'), part(name)) }); if (r.canceled) return false; p = r.filePath; }
    await fsp.writeFile(p, b); return true;
  },
  async saveMany(list) {
    let d = TEST ? path.join(TEST, 'out') : null;
    if (!d) { const r = await dialog.showOpenDialog(win, { title: '保存先のフォルダ', message: `${list.length}件のPDFを保存するフォルダを選んでください`, buttonLabel: 'ここに保存', defaultPath: app.getPath('downloads'), properties: ['openDirectory', 'createDirectory'] }); if (r.canceled) return ''; d = r.filePaths[0]; }
    for (const f of list) await fsp.writeFile(await free(path.join(d, part(f.name))), f.data); return path.basename(d);
  },
  async reveal(k, h) { shell.showItemInFolder(await serial(() => locate(k, h))); },
  async openFile(k, h) { const e = await shell.openPath(await serial(() => locate(k, h))); if (e) throw new Error(e); },
};

/* ---------- 画面 ---------- */
let win, ready = false, waiting = [];
const cmd = (k, v) => win?.webContents.send('cmd', k, v);
async function give(ps) { const l = []; for (const p of ps) if (/\.(pdf|zip)$/i.test(p)) try { l.push({ name: path.basename(p).normalize('NFC'), data: new Uint8Array(await fsp.readFile(p)) }); } catch { } if (l.length) cmd('files', l); }
app.on('open-file', (e, p) => { e.preventDefault(); waiting.push(p); clearTimeout(give.t); give.t = setTimeout(() => { if (ready) give(waiting.splice(0)); else if (app.isReady() && !win) create(); }, 300); });
ipcMain.on('ready', () => { ready = true; give(waiting.splice(0)); });

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm', '.ttf': 'font/ttf' };
const CSP = "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' data: blob:";
function create() {
  ready = false;
  win = new BrowserWindow({ width: 1240, height: 860, minWidth: 420, minHeight: 480, title: 'Amazon領収書管理', ...(MAC ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 19 } } : {}), show: false, webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false } });
  win.once('ready-to-show', () => win.show()); win.on('closed', () => { win = null; ready = false; });
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('app://main/')) { e.preventDefault(); if (/^https:/.test(url)) shell.openExternal(url); } });
  win.loadURL('app://main/index.html');
}
const click = k => () => { if (!win) create(); else win.webContents.executeJavaScript('0', true).then(() => cmd(k)); };
function menu() {
  const n = app.name;
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    MAC && { label: n, submenu: [{ role: 'about', label: `${n}について` }, { type: 'separator' }, { role: 'services', label: 'サービス' }, { type: 'separator' }, { role: 'hide', label: `${n}を隠す` }, { role: 'hideOthers', label: 'ほかを隠す' }, { role: 'unhide', label: 'すべてを表示' }, { type: 'separator' }, { role: 'quit', label: `${n}を終了` }] },
    { label: 'ファイル', submenu: [{ label: 'PDFを読み込む…', accelerator: 'CmdOrCtrl+O', click: () => pick() }, { type: 'separator' }, { label: '全件をバックアップ…', click: click('backup') }, { label: MAC ? '保存フォルダをFinderで開く' : '保存フォルダを開く', click: () => shell.openPath(LIB) }, { type: 'separator' }, MAC ? { role: 'close', label: 'ウインドウを閉じる' } : { role: 'quit', label: '終了' }] },
    { label: '編集', submenu: [{ role: 'undo', label: '取り消す' }, { role: 'redo', label: 'やり直す' }, { type: 'separator' }, { role: 'cut', label: 'カット' }, { role: 'copy', label: 'コピー' }, { role: 'paste', label: 'ペースト' }, { role: 'selectAll', label: 'すべてを選択' }, { type: 'separator' }, { label: '検索', accelerator: 'CmdOrCtrl+F', click: click('find') }] },
    { label: '表示', submenu: [{ role: 'resetZoom', label: '実際のサイズ' }, { role: 'zoomIn', label: '拡大', accelerator: 'CmdOrCtrl+Plus' }, { role: 'zoomOut', label: '縮小' }, { type: 'separator' }, { role: 'togglefullscreen', label: 'フルスクリーンにする' }] },
    MAC && { role: 'windowMenu', label: 'ウインドウ', submenu: [{ role: 'minimize', label: 'しまう' }, { role: 'zoom', label: '拡大/縮小' }, { type: 'separator' }, { role: 'front', label: 'すべてを手前に移動' }] },
    !MAC && { label: 'ヘルプ', submenu: [{ role: 'about', label: `${n}について` }] },
  ].filter(Boolean)));
}
async function pick() {
  if (!win) { create(); return; }
  if (await win.webContents.executeJavaScript("!document.getElementById('edit').hidden")) return win.webContents.executeJavaScript("document.getElementById('file').click()", true);
  const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'], filters: [{ name: 'PDF・バックアップ', extensions: ['pdf', 'zip'] }] }); if (!r.canceled) give(r.filePaths);
}
// Windowsでは「プログラムから開く」のファイルが起動時の引数で届く
const args = a => a.slice(1).filter(p => /\.(pdf|zip)$/i.test(p) && fs.existsSync(p));
if (!MAC) waiting.push(...args(process.argv));
app.on('second-instance', (e, a) => { const l = args(a); if (l.length && ready) give(l); if (win) { win.restore(); win.focus(); } });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('activate', () => { if (!win && app.isReady()) create(); });
let bye = false; app.on('before-quit', e => { if (bye) return; e.preventDefault(); bye = true; chain.finally(() => app.quit()); }); // 書き込みが終わってから終了する

app.whenReady().then(async () => {
  app.setAboutPanelOptions({ applicationName: app.name, applicationVersion: app.getVersion(), version: '', credits: 'PDF処理: MuPDF（AGPL-3.0）\n文字認識: Tesseract（Apache-2.0）\n書体: Noto Sans JP / Noto Serif JP（OFL）' });
  const root = path.join(__dirname, 'web');
  protocol.handle('app', async r => {
    const p = path.normalize(path.join(root, decodeURIComponent(new URL(r.url).pathname))); if (!p.startsWith(root + path.sep)) return new Response('', { status: 403 });
    try { return new Response(await fsp.readFile(p), { headers: { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'content-security-policy': CSP } }); } catch { return new Response('', { status: 404 }); }
  });
  try { await prepare(); } catch (e) { broken = e.message; dialog.showErrorBox('保存フォルダを使えません', `「書類」フォルダに保存できませんでした。\n${MAC ? 'システム設定 > プライバシーとセキュリティ > ファイルとフォルダ で、このアプリに「書類」フォルダを許可してください。' : 'ウイルス対策ソフトの「ランサムウェア防止（フォルダーアクセスの制御）」で、このアプリを許可してください。'}\n\n${e.message}`); }
  for (const [n, f] of Object.entries(api)) ipcMain.handle(n, (e, ...a) => { if (!e.senderFrame?.url.startsWith('app://main/')) throw new Error('denied'); return f(...a); });
  menu(); create();
});
