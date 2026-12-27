const { contextBridge, ipcRenderer: i } = require('electron');
const call = n => (...a) => i.invoke(n, ...a);
const mac = process.platform === 'darwin', api = { mac, dir: (mac ? '書類' : 'ドキュメント') + '/Amazon領収書管理' };
for (const n of ['loadDocs', 'saveDocs', 'putFile', 'getFile', 'delFile', 'tidy', 'saveOne', 'saveMany', 'reveal', 'openFile']) api[n] = call(n);
api.on = f => { i.on('cmd', (_, k, v) => f(k, v)); i.send('ready'); };
contextBridge.exposeInMainWorld('nativeStore', api);
addEventListener('DOMContentLoaded', () => document.body.classList.add(mac ? 'mac' : 'win'));
