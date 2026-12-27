// web/ と desktop/ から、デスクトップ版の中身を build/app に組み立てる
import fs from 'node:fs';
const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8')), out = 'build/app';
fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(out, { recursive: true });
fs.cpSync('web', out + '/web', { recursive: true });
for (const f of ['main.js', 'preload.js']) fs.copyFileSync('desktop/' + f, `${out}/${f}`);
const { name, productName, version, description, license } = pkg;
fs.writeFileSync(out + '/package.json', JSON.stringify({ name, productName, version, description, license, main: 'main.js' }, null, 2));
let s = fs.readFileSync(out + '/web/index.html', 'utf8');
const swap = (a, b) => { const t = s.replace(a, () => b); if (t === s) throw new Error('index.html に見つかりません: ' + a); s = t; };
swap(/<link rel="stylesheet" href="https:\/\/fonts\.googleapis[^>]*>\n/, ''); // 外部と通信しない
swap('<claude-share></claude-share>\n', '');
swap('</style></head><body>', `.mac header{padding-left:88px;-webkit-app-region:drag}.mac header :is(button,select,input){-webkit-app-region:no-drag}button,h1,h2,summary,.br,#sum{-webkit-user-select:none}
body{font-family:-apple-system,"Hiragino Sans","Yu Gothic UI","Meiryo",sans-serif!important}
</style></head><body>`);
fs.writeFileSync(out + '/web/index.html', s);
console.log('build/app', version);
