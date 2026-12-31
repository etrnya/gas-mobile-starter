# 📱 gas-mobile-starter

🌐 **言語切替 / Languages**: [繁體中文](README.md) | [English](README_EN.md) | **日本語** | [简体中文](README_ZH-CN.md)

> **サーバー費用 \$0・スリープなし・スマホQRコード即利用・ローカルオフラインテスト対応の Google Apps Script + Google Sheets + Google Drive 汎用スターターキット。**

[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)
[![Tests](https://img.shields.io/badge/Tests-Node.js_Zero--Dependency-brightgreen.svg)](#ローカルオフラインテスト)
[![Reference App](https://img.shields.io/badge/Reference_App-LabStock--WMS-0f766e.svg)](https://github.com/etrnya/LabStock-WMS)

---

## 🌱 開発の背景 (Why This Project?)

本プロジェクトは、実運用中の倉庫管理システム **[LabStock-WMS](https://github.com/etrnya/LabStock-WMS)**（実験室・施設向け消耗品QRコード管理システム）の開発・運用経験からコア骨格を抽出したオープンソーステンプレートです。

現場への導入を通じて、「**Google Sheets（DB）＋ Google Apps Script（サーバーレス）＋ ビルド不要のモバイルSPA**」という構成の圧倒的な実用性を実感しました：
* **インフラ費用 \$0・常時稼働**：VPSの保守も不要で、無料枠クラウドDBのように一定期間の非稼働で自動休止（Pause）して現場が開けなくなるトラブルも起きません。
* **アプリインストール不要**：壁のQRコードをスマホで読み取るだけで即座に入力でき、管理者は使い慣れた Google Sheets でそのまま集計・出力できます。

一方で、GitHub上の多くのGASサンプルは単一ファイルに処理が集中しており、排他制御（`LockService`）、二重送信防止（冪等性）、個人 `@gmail.com` 環境での権限保護、XSS対策、自動テスト、`google.script.run` が `Date` 型で静かに `null` を返す罠への対策が不足しています。

そこで **[LabStock-WMS](https://github.com/etrnya/LabStock-WMS)** の堅牢なDDD設計をベースに、現場ニーズの高い **Google Drive へのスマホ写真アップロード＆安全プレビュー**（[smileham/Google-Apps-Script-Expenses](https://github.com/smileham/Google-Apps-Script-Expenses) より着想）と **日次スケジュールメール通知（Trigger + MailApp）** を標準組み込みし、**30分で新しい現場アプリを派生開発できる基盤** として公開しました。

---

## 🧱 5つの標準組み込みモジュール

1. **Google Sheets DDD ストレージ＆防御層 ([SheetStore.gs](src/repositories/SheetStore.gs) / [Response.gs](src/utils/Response.gs))**
   - `LockService` 排他ロック、UUID `Request_ID` による冪等性保証、追記専用の `AuditLogs` 監査ログ。
   - **二層 `Date` サニタイズ**：Sheets の `Date` オブジェクトを自動でISO文字列へ変換し、`google.script.run` の `null` 返却バグを防止。
   - ワンクリック初期化 `setupStarterDatabase()`、安全なカラム追加 `migrateStarterSchema()`、プルダウン自動設定 `applySheetDropdowns()`。
2. **個人 `@gmail.com` 対応の二要素管理者認証 ([AuthService.gs](src/auth/AuthService.gs))**
   - 一般ユーザー (`USER`) は初回セルフ登録（`localStorage` 保存、無効化アカウントの再有効化不可）。
   - 管理者 (`ADMIN`) はサーバー側セッション、または `Users.Role=ADMIN` ＋ `Settings.ADMIN_PIN` の二要素認証（`sessionStorage` でタブ終了時に自動ロック）。
3. **Google Drive 写真アップロード＆安全表示 ([DriveMediaStore.gs](src/repositories/DriveMediaStore.gs))**
   - ブラウザ側 `<canvas>` でスマホ写真を自動リサイズ圧縮（最大辺1200px JPEG）し、サーバー側でMIMEホワイトリストと容量上限（3MB）を検証してDriveへ保存。
   - `getMediaDataUrl(fileId)` でData URLとして安全に返すため、Drive権限やサードパーティCookie制限による画像リンク切れを完全に回避。
4. **日次期限・異常アラート通知 ([AlertService.gs](src/services/AlertService.gs) / [MailNotifier.gs](src/repositories/MailNotifier.gs))**
   - 期限切れ・期限間近（`ALERT_DAYS_BEFORE` 日以内）・`ALERT` 異常項目を自動分類し、該当なしの場合は送信をスキップ。
   - スマホ管理画面からのドライランプレビュー（`dryRun`）と、`installDailyAlertTrigger()` による日次トリガー登録に対応。
5. **ビルド不要のモバイルSPA ＋ 依存ゼロのNode.jsテスト**
   - 外部CDN不使用・`innerHTML` 完全禁止（DOM API によるXSS防御）。
   - GAS固有APIと分離されており、ネット接続なしで `npm test` による回帰・セキュリティテストを実行可能。

---

## 🎯 派生開発のユースケース

* **リファレンス実装**：[LabStock-WMS](https://github.com/etrnya/LabStock-WMS)（実験室・倉庫向けQR消耗品管理システム）
* **実験室コンプライアンス**：標準品・試薬ロット有効期限管理（30日前メール通知）、機器予約・日常点検表
* **設備保全（CMMS Lite）**：空調・配電盤・消防設備のQR巡回点検＆写真付き修理依頼チケット
* **総務・資産管理**：備品・鍵・テスト機のQR貸出返却管理、領収書写真付き経費精算承認

---

## 🚀 クイックスタート

### ローカルオフラインテスト
Node.js v20+ があれば外部パッケージ不要で実行できます：
```bash
npm test
```

デプロイ手順と新規アプリ派生ガイドは [DEVELOPMENT_GUIDE.md](DEVELOPMENT_GUIDE.md) および [GLOSSARY.md](GLOSSARY.md) を参照してください。

---

## 📄 著作権とライセンス (Copyright & License)

* **Copyright © 2026 `etrnya`**
* 本プロジェクトは **[Apache License 2.0](LICENSE)** の下で公開されています。詳細は [LICENSE](LICENSE) および [NOTICE](NOTICE) をご確認ください。
