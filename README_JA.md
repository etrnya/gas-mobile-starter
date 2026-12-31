# 📱 gas-mobile-starter

🌐 **言語切替 / Languages**: [繁體中文](README.md) | [English](README_EN.md) | **日本語** | [简体中文](README_ZH-CN.md)

> **サーバー費用 \$0・スリープなし・スマホQRコード即利用・セキュリティ強化＆信頼性検証済み（25 / 25 Node.js テスト PASS）の Google Apps Script + Google Sheets + Google Drive 汎用スターターキット。**

[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)
[![Tests](https://img.shields.io/badge/Node.js_Tests-25%2F25_PASS-brightgreen.svg)](#ローカルオフラインテスト)
[![Reference App](https://img.shields.io/badge/Reference_App-LabStock--WMS-0f766e.svg)](https://github.com/etrnya/LabStock-WMS)

---

## 🌱 開発の背景 (Why This Project?)

本プロジェクトは実運用中の倉庫管理システム **[LabStock-WMS](https://github.com/etrnya/LabStock-WMS)** からコア骨格を抽出し、**Google Drive 写真アップロード＆安全プレビュー**（[smileham/Google-Apps-Script-Expenses](https://github.com/smileham/Google-Apps-Script-Expenses) より着想）と **日次メールアラート（Trigger + MailApp）** を統合したオープンソース基盤です。

複数回のセキュリティ・信頼性エンジニアリングレビューを経て、`v1.1.0` では GAS プロジェクト特有の脆弱性やデータ不整合リスクを体系的に封じ込めました。

---

## 🛡️ `v1.1.0` セキュリティ＆信頼性強化（Phase 1 & Phase 2 完了）

1. **GAS プライベート関数隔離 (`SEC-004`)**：初期化・マイグレーション・トリガー・解除関数をすべてアンダースコア末尾 `*_()` 化し、公開ホワイトリストを静的テストで固定。
2. **二方式認証＋共通サーバー認可 (`SEC-001`)**：`_clientEmail` / `localStorage` 依存を撤廃。`WorkspaceAuthProvider` と `CredentialAuthProvider`（CSPRNG 高エントロピーアクセスコード ➔ 8時間有効 HMAC-SHA256 `SessionToken`、`sessionStorage` 保存）を実装し、Token Role と DB Role の不一致時は即時再認証を要求。
3. **Drive IDOR 防御＆Deny-by-default 認可 (`SEC-002`)**：`getMediaDataUrl` は `{ recordId }` のみ受付、`canReadRecord()` 検証後に `MEDIA_FOLDER_ID` 所属を確認。
4. **CSPRNG 資格情報・段階ロック・DoS 防御 (`SEC-003` & `SEC-005`)**：平文秘密鍵をシートから排除し `PropertiesService` へ隔離。5回連続失敗で段階ロック（5分➔15分➔60分➔手動解除、ロック中の再送で延長しない）、セルフ登録はデフォルト無効（`ALLOW_SELF_REGISTRATION=FALSE`）。
5. **分割 `ScriptLock`・`Fencing_Token`・衝突ゼロ Canonical Serializer (`REL-001`..`REL-004`)**：Drive I/O をグローバルロック外で実行、終端状態保護、4条件リース検証、`Audit_Event_ID` 重複排除、型タグ付き UTF-8 SHA-256 `Payload_Hash`、バージョン管理マイグレーション、Fail-Closed 孤児ファイル照合 `reconcileOrphanMedia_()` を実装。

> ⚠️ **検証状態の明記**：現在 **25 / 25 ローカル Node.js テスト PASS**。本番運用前には独立した GAS Staging 環境での実機確認（`Session`、トリガー、`DriveApp`、実機カメラ送信）を行ってください。

---

## 🚀 クイックスタート

```bash
npm test
```

詳細なデプロイ手順と CSPRNG 資格情報発行手順は [DEVELOPMENT_GUIDE.md](DEVELOPMENT_GUIDE.md) および [GLOSSARY.md](GLOSSARY.md) を参照してください。

---

## 📄 著作権とライセンス

* **Copyright © 2026 `etrnya`** — **[Apache License 2.0](LICENSE)**（詳細は [LICENSE](LICENSE)・[NOTICE](NOTICE)）
