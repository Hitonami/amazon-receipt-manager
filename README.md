# Amazon領収書管理

Amazonの請求書（invoice）と「注文の詳細」PDFを、注文番号ごとに整理・検索・集計するアプリです。macOS（Appleシリコン / Intel）とWindows（x64）で動きます。

- `web/` 画面と処理の本体。Web版とデスクトップ版で共通
- `desktop/` デスクトップ版の外枠（Electron）とアイコン
- `scripts/` 組み立て、`test/` 架空の書類を使った自動テスト

```
npm ci          # 準備
npm start       # 手元で起動
npm test        # 読み取りのテスト
npm run package # アプリを dist/ に作る
npm run smoke   # 作ったアプリを起動してテスト
```

`main` に送るたびに、GitHub ActionsがMacとWindowsでビルドと起動テストを行います。Appleシリコン版の起動テスト（`test-mac-arm64`）は、GitHubの機械が混雑すると実行されないことがありますが、アプリは `build` でできています。`v1.0.1` のようなタグを付けると、Releasesに配布用ZIPが載ります（`package.json` の `version` も合わせてください）。

**実在の領収書は住所などを含むため、リポジトリに入れないでください。**

ライセンス: AGPL-3.0-or-later。使用: MuPDF（AGPL-3.0）、Tesseract / tesseract.js（Apache-2.0）、Noto Sans JP / Noto Serif JP（OFL-1.1）、Electron（MIT）。
