# 📱 gas-mobile-starter

🌐 **語言切換 / Languages**: **繁體中文** | [English](README_EN.md) | [日本語](README_JA.md) | [简体中文](README_ZH-CN.md)

> **\$0 伺服器費用、永不休眠、手機掃 QR Code 即用、通過安全強化與可靠性工程驗證（25 / 25 離線測試 PASS）的 Google Apps Script + Google Sheets + Google Drive 開源通用骨架。**

[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)
[![Tests](https://img.shields.io/badge/Node.js_Tests-25%2F25_PASS-brightgreen.svg)](#本地離線測試)
[![Reference App](https://img.shields.io/badge/Reference_App-LabStock--WMS-0f766e.svg)](https://github.com/etrnya/LabStock-WMS)

---

## 🌱 開發緣由 (Why This Project?)

本專案源自作者在開發實戰倉儲系統 **[LabStock-WMS](https://github.com/etrnya/LabStock-WMS)**（實驗室／機關倉庫耗材管理系統）後的架構提煉。

在將 `LabStock-WMS` 導入現場運作後，我們發現「**Google Sheets 當資料庫 ＋ Google Apps Script 當無伺服器後端 ＋ Mobile-First 零建置網頁介面**」具備極高的實戰價值：**\$0 主機費、永不休眠**（不會像免費雲端資料庫閒置幾天就自動 Pause 導致同仁打不開）、手機掃 QR Code 免裝 App。

我們將 `LabStock-WMS` 核心骨架抽離出來，補齊 **Google Drive 手機拍照上傳／安全檢視**（啟發自 [smileham/Google-Apps-Script-Expenses](https://github.com/smileham/Google-Apps-Script-Expenses)）與 **每日定時排程寄信告警（Trigger + MailApp）**，並經過多輪嚴格的外部安全與可靠性工程覆審（完成 Phase 1 安全強化與 Phase 2 跨服務可靠性修補），打造出這套可安心複用的開源底座。

---

## 🛡️ `v1.1.0` 安全與可靠性防線（Phase 1 & Phase 2 完成）

1. **全倉 GAS 私有函式隔離 (`SEC-004`)**：所有初始化、遷移、排程、解鎖與模板輔助函式一律採底線結尾 `*_()`，由靜態測試鎖死公開白名單，杜絕前端透過 `google.script.run` 越權呼叫。
2. **雙模式可信任認證 ＋ 共用伺服器端授權 (`SEC-001`)**：
   - 徹底移除對前端 `_clientEmail` 與 `localStorage` 的信任；支援 `WorkspaceAuthProvider`（伺服器 Session + 網域白名單）與 `CredentialAuthProvider`（高熵隨機存取碼 ➔ `PropertiesService` 密鑰簽發 8 小時 HMAC-SHA256 `SessionToken`，僅存 `sessionStorage`）。
   - 每次受保護 API 即時讀取 `Users.Status`/`Role`/`Token_Version`；**Token 角色與 DB 角色不一致時（含 `ADMIN -> USER` 降權與 `USER -> ADMIN` 升權）一律拒絕舊 Token 要求重新認證**。
3. **Drive 媒體紀錄綁定與 Deny-by-default 權限 (`SEC-002`)**：
   - `getMediaDataUrl` 固定只接受 `{ recordId }`（不接受前端傳入 `fileId`）；先經 Deny-by-default `canReadRecord()` 授權，再由伺服器查出 `Photo_File_ID` 並驗證檔案父資料夾歸屬於 `Settings.MEDIA_FOLDER_ID`，徹底阻斷 Drive IDOR。
4. **CSPRNG 高熵憑證、遞增鎖定與防 Account Lockout DoS (`SEC-003` & `SEC-005`)**：
   - 移出試算表明文 `ADMIN_PIN`，雜湊、Pepper 與鎖定狀態全存於 `PropertiesService`；強制 ≥ 24 bytes CSPRNG 高熵憑證；單帳號連續 5 次失敗遞增鎖定（5m ➔ 15m ➔ 60m ➔ 人工解鎖），**鎖定期間重送絕不延長鎖定且不消耗全域正常配額**；自助註冊預設關閉 (`ALLOW_SELF_REGISTRATION=FALSE`)。
5. **跨服務可靠性狀態機與無碰撞 Canonical Serializer (`REL-001`～`REL-004`)**：
   - 分段短持鎖 `ScriptLock`（禁止持全域鎖執行 Drive 上傳）、終態不可重認領、嚴格 4 條件租約＋單調遞增 `Fencing_Token`、`UPLOAD_STARTED` 搜尋延遲禁止重複上傳、`Audit_Event_ID` 去重、獨立型別封裝 `[typeTag, val]` UTF-8 SHA-256 `Payload_Hash`、版本化冪等 Schema Migration，以及 Fail-Closed `reconcileOrphanMedia_()` 對帳。

> ⚠️ **信任邊界與驗證狀態誠實聲明**：
> * `PropertiesService` 並非 HSM，擁有 Google Apps Script 編輯權限或底層試算表擁有者權限者屬於信任邊界內；`sessionStorage` 僅降低持久化風險，不宣稱防同源 XSS（已配合全前端 DOM XSS sink 靜態掃描）。
> * 目前 **25 / 25 Node.js 離線測試全數 PASS**；部署至正式環境前，仍須於獨立 GAS Staging 環境完成實機整合驗收（`Session`、私有 Trigger、`DriveApp` 權限與手機拍照實傳）。

---

## 🚀 快速開始

### 本地離線測試
需要 Node.js v20+（零第三方依賴）：
```bash
npm test
```

### 部署與派生指南
完整部署步驟、CSPRNG 憑證核發與「30 分鐘派生新系統」指南請參閱 [DEVELOPMENT_GUIDE.md](DEVELOPMENT_GUIDE.md) 與 [GLOSSARY.md](GLOSSARY.md)。

---

## 📄 著作權與授權 (Copyright & License)

* **Copyright © 2026 `etrnya`**
* 本專案採用 **[Apache License 2.0](LICENSE)** 開源授權，詳見 [LICENSE](LICENSE) 與 [NOTICE](NOTICE) 文件。
