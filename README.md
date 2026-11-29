<div align="center">

<img src="./public/icons/icon-128.png" alt="MarkVault X" width="96" />

# MarkVault X

**X（旧Twitter）のブックマークを完全ローカルで整理・検索・保存できるブラウザ拡張機能**

**日本語** | [English](./README.en.md)

<!-- ストアURL
[![Microsoft Edge Add-ons](https://img.shields.io/badge/Edge%20Add--ons-Install-0078D7)](https://microsoftedge.microsoft.com/addons/)
[![Chrome Web Store](https://img.shields.io/badge/Chrome%20Web%20Store-Install-4285F4)](https://chromewebstore.google.com/)
-->

</div>

<!-- スクリーンショット用枠：画像を準備したらコメントアウトを外してください
![MarkVault X ダッシュボード](./docs/screenshot-dashboard.png)
-->

## 概要

**MarkVault X** は、溜まりがちな X（Twitter）のブックマークを「あとで見返せるライブラリ」として整理・検索・アーカイブするための Chromium 系ブラウザ向け拡張機能（Manifest V3）です。

ブックマーク本文・メモ・サムネイル・保存した画像や動画はすべてブラウザ内（`IndexedDB` / `OPFS`）にのみ保存され、外部サーバーへの送信は一切行いません。

## 主な機能

- **完全ローカル＆プライバシー重視**：外部サーバー・トラッキング・テレメトリ一切なし。すべてのデータを手元の環境だけで管理できます。
- **ブックマーク同期＆マルチアカウント分離**：X からブックマークをスムーズに取り込み、複数アカウントのライブラリを混ぜずに切り替えられます。
- **自由な整理＆自動分類**：フォルダ・タグ・メモによる管理に加え、特定タグから対象フォルダへ自動で振り分ける**自動分類ルール**に対応しています。
- **未整理トリアージ＆スワイプ仕分け**：新しく取り込んだポストを Inbox からサクサク仕分けでき、`Ctrl+Z` でのやり直しにも対応します。
- **X 画面上のクイック整理**：X でブックマークした直後に、タブを切り替えずその場でフォルダ・タグ付けができます。
- **高機能検索（Power Search）**：本文・投稿者・メモ・フォルダ・タグを横断検索でき、`AND` / `OR` やグループ指定、かな・ローマ字揺れ検索に対応しています。
- **Media Vault ＆ ライトボックス表示**：サムネイルのキャッシュや画像・動画のローカル保存、ライトボックスでの拡大閲覧ができます。
- **エクスポート・バックアップ・ローカル同期**：
  - 「全体」「絞り込み結果」「選択中のみ」を対象とした **CSV / JSON / 画像同梱 ZIP** エクスポート。
  - 完全バックアップ ZIP の書き出し・復元およびローカルフォルダ自動同期。
  - 任意のローカル HTTP API 連携（`localhost` / `127.0.0.1`、設定画面で有効化したときのみ動作）。

## インストール方法

### Releases から導入する（ビルド済み ZIP）

1. [Releases](https://github.com/Asei0101/MarkVaultX/releases) ページから最新の `markvault-x-v*.zip` をダウンロードします。
2. ダウンロードした ZIP ファイルを任意のフォルダに展開します。
3. ブラウザで `chrome://extensions`（Chrome）または `edge://extensions`（Edge）を開き、**デベロッパーモード**をオンにします。
4. **「パッケージ化されていない拡張機能を読み込む」**（または「展開して読み込み」）から展開したフォルダを選択します。

### ソースコードからビルドする

Node.js（LTS）および npm が必要です。

```bash
git clone https://github.com/Asei0101/MarkVaultX.git
cd MarkVaultX
npm install
npm run typecheck
npm run test
npm run build
```

ビルド後に生成される `dist/` フォルダを、ブラウザの拡張機能画面から読み込んでください。

## プライバシー

MarkVault X はユーザーデータの収集・外部送信・第三者提供を一切行いません。すべての処理はお使いのブラウザ内で完結します。  
詳細は [PRIVACY.md](./PRIVACY.md) をご確認ください。

## 免責事項

MarkVault X は非公式のサードパーティ製拡張機能であり、X Corp. とは一切関係ありません。X の利用規約を遵守のうえ、自己責任でご利用ください。

## ライセンス

[MIT License](./LICENSE) のもとで公開しています。
