// 使っているOS向けのアプリを dist/ に作る（PLATFORM / ARCH で変更できる）
import { packager } from '@electron/packager';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
const platform = process.env.PLATFORM || process.platform, arch = process.env.ARCH || process.arch, pkg = JSON.parse(fs.readFileSync('package.json', 'utf8')), name = pkg.productName;
const [dir] = await packager({
  dir: 'build/app', out: 'dist', overwrite: true, platform, arch, electronVersion: pkg.devDependencies.electron, asar: true, prune: false, name, appVersion: pkg.version, icon: platform === 'darwin' ? 'desktop/icon.icns' : 'desktop/icon.ico', appCopyright: pkg.license,
  appBundleId: 'local.receipt-manager', appCategoryType: 'public.app-category.finance', darwinDarkModeSupport: true, win32metadata: { CompanyName: 'receipt-manager', FileDescription: name, ProductName: name },
  extendInfo: { CFBundleDisplayName: name, CFBundleDevelopmentRegion: 'ja', CFBundleLocalizations: ['ja', 'en'], NSDocumentsFolderUsageDescription: '登録したPDFと購入データを「書類」フォルダに保存します。', CFBundleDocumentTypes: [{ CFBundleTypeName: 'PDF', CFBundleTypeRole: 'Viewer', LSHandlerRank: 'Alternate', LSItemContentTypes: ['com.adobe.pdf'] }] },
});
if (platform === 'darwin' && process.platform === 'darwin') { // Apple Developer IDが無いので、このMacだけで完結する簡易署名を付ける
  const app = `${dir}/${name}.app`; execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' }); execFileSync('codesign', ['--verify', '--deep', '--strict', '--verbose=2', app], { stdio: 'inherit' });
}
console.log(dir);
