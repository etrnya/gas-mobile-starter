# 📱 gas-mobile-starter

🌐 **語言切換 / Languages**: **繁體中文** | [English](README_EN.md) | [日本語](README_JA.md) | [简体中文](README_ZH-CN.md)

> **\$0 伺服器費用、永不休眠、手機掃 QR Code 即用、可本機離線自動化測試的 Google Apps Script + Google Sheets + Google Drive 開源通用骨架。**

[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)
[![Tests](https://img.shields.io/badge/Tests-Node.js_Zero--Dependency-brightgreen.svg)](#本地離線測試)
[![Reference App](https://img.shields.io/badge/Reference_App-LabStock--WMS-0f766e.svg)](https://github.com/etrnya/LabStock-WMS)

---

## 🌱 開發緣由 (Why This Project?)

本專案源自作者在開發實戰倉儲系統 **[LabStock-WMS](https://github.com/etrnya/LabStock-WMS)**（實驗室／機關倉庫耗材管理系統）後的架構提煉。

在實際把 `LabStock-WMS` 導入現場運作後，我們發現「**Google Sheets 當資料庫 ＋ Google Apps Script 當無伺服器後端 ＋ Mobile-First 零建置網頁介面**」這個組合具備極高的實戰價值：
* **零主機費且永不休眠**：無須租用雲端主機，也沒有部分免費雲端資料庫（如免費方案）閒置一段時間就自動暫停專案（Pause）導致同仁打不開的困擾。
* **手機掃碼免裝 App**：一張貼在牆上的 QR Code 就能讓現場人員打開手機操作，主管與行政人員則直接透過熟悉的 Google Sheets 查帳、篩選與匯出報表。

然而，在調研 GitHub 上眾多 GAS 範例專案時，我們發現絕大多數範例都把邏輯塞在單一 `Code.gs` 裡，缺乏併發鎖、重複提交防呆、個人 `@gmail.com` 部署權限防線、XSS 防護與自動化測試，也常踩中 `google.script.run` 回傳 `Date` 靜默變成 `null` 的經典地雷。

因此，我們將 **[LabStock-WMS](https://github.com/etrnya/LabStock-WMS)** 中經過實機驗證的核心骨架完整抽離出來，並進一步補齊實務上最常用的兩大積木——**Google Drive 手機拍照上傳／安全檢視**（啟發自開源報銷專案 [smileham/Google-Apps-Script-Expenses](https://github.com/smileham/Google-Apps-Script-Expenses)）與 **每日定時排程寄信告警（Trigger + MailApp）**，打造出這套可於 **30 分鐘內快速派生新行動系統** 的開源範本。

---

## 🏗️ 系統架構總覽

```text
📱 手機瀏覽器 (掃 QR Code 開啟，零 CDN / 零 innerHTML SPA)
   └─ Index.html + CSS.html + Components.html + JavaScript.html (含 <canvas> 自動壓縮拍照)
        │  callApi()：Promise 化 google.script.run，自動夾帶身分與 UUID Request_ID
        ▼
⚙️ GAS 後端層 (嚴格 DDD 分層，同時相容 GAS V8 與本機 Node.js 離線測試)
   ├─ Presentation: src/Code.gs (doGet 路由、統一 okResponse / handleApiError、排程安裝)
   ├─ Auth:         src/auth/AuthService.gs (自助登記 + ADMIN_PIN 雙重驗證)
   ├─ Services:     src/services/RecordService.gs & AlertService.gs (純商業邏輯)
   └─ Repositories: src/repositories/SheetStore.gs / DriveMediaStore.gs / MailNotifier.gs
        │                                                    ▲
        ▼                                                    │ (本機 npm test 注入 Mock)
📊 Google Sheets + Google Drive + MailApp             🧪 Node.js (node --test 零依賴測試)
```

---

## 🧱 內建 5 大核心積木

1. **Google Sheets DDD 儲存與防錯層 ([SheetStore.gs](src/repositories/SheetStore.gs) / [Response.gs](src/utils/Response.gs))**
   - `LockService` 併發互斥鎖、`Request_ID` UUID 冪等防重、Append-only `AuditLogs` 稽核軌跡。
   - **雙層 `Date` 序列化淨化**：自動將 Sheets 轉出的 JS `Date` 格式化為 `Asia/Taipei` 字串，徹底根治 `google.script.run` 靜默回傳 `null` 陷阱。
   - 一鍵初始化 `setupStarterDatabase()`、無損補欄 `migrateStarterSchema()` 與自動下拉選單 `applySheetDropdowns()`。
2. **個人 `@gmail.com` 雙層身分驗證 ([AuthService.gs](src/auth/AuthService.gs))**
   - 克服個人免費 Gmail 部署時 `Session.getActiveUser().getEmail()` 對非部署者回傳空字串的 GAS 限制。
   - 一般同仁 (`USER`) 首次掃碼自助登記（綁定 `localStorage`，不可重啟已停用帳號）；管理者 (`ADMIN`) 須通過伺服器 Session 或「`Users.Role=ADMIN` ＋ `Settings.ADMIN_PIN`」雙重驗證（`sessionStorage` 關頁即上鎖）。
3. **Google Drive 手機拍照上傳與安全檢視 ([DriveMediaStore.gs](src/repositories/DriveMediaStore.gs))**
   - 前端 `<canvas>` 自動將手機照片等比壓縮（最長邊 1200px JPEG），後端嚴格檢核 MIME 白名單（JPG/PNG/WEBP）與大小上限（3 MB）後存入指定 Drive 資料夾。
   - 透過 `getMediaDataUrl(fileId)` 安全回傳 Data URL 給前端渲染，徹底避開 Google Drive 權限／第三方 Cookie 導致手機 `<img>` 破圖的問題。
4. **定時排程告警積木 ([AlertService.gs](src/services/AlertService.gs) / [MailNotifier.gs](src/repositories/MailNotifier.gs))**
   - 自動分類「已逾期」、「N 天內即將到期」與 `ALERT` 異常項目；無異常時不寄垃圾信。
   - 支援手機管理後台「試跑預覽 (`dryRun`)」與一鍵安裝每日 `ScriptApp` 排程 (`installDailyAlertTrigger`)。
5. **零建置 Mobile-First SPA ＋ 零依賴 Node.js 離線測試**
   - 前端零 Webpack/Vite、零外部 CDN、零 `innerHTML`（全 DOM API 防 XSS）。
   - 所有 Service 與 GAS 原生物件解耦，不連網即可於本機執行完整回歸與安全測試。

---

## 🎯 適合派生哪些應用？

* **實戰參考實作**：[LabStock-WMS](https://github.com/etrnya/LabStock-WMS)（實驗室／機關倉庫耗材掃碼進出庫系統）
* **實驗室合規**：標準品／試劑批號與效期管理系統（到期前 30 天自動寄信）、儀器預約與每日點檢表
* **設備維運與工務**：QR Code 空調／機電／消防設備巡檢打卡與拍照報修工單、施工日誌
* **行政與資產管理**：公物／鑰匙／測試機掃碼借還、手機拍收據零用金報銷簽核

---

## 🚀 快速開始

### 本地離線測試
需要 Node.js v20+（零第三方依賴）：
```bash
npm test
```

### 5 分鐘部署到 Google Apps Script
詳細步驟與「30 分鐘派生新系統」指南請參閱 [DEVELOPMENT_GUIDE.md](DEVELOPMENT_GUIDE.md) 與領域字典 [GLOSSARY.md](GLOSSARY.md)。

---

## 📄 著作權與授權 (Copyright & License)

* **Copyright © 2026 `etrnya`**
* 本專案採用 **[Apache License 2.0](LICENSE)** 開源授權，詳見 [LICENSE](LICENSE) 與 [NOTICE](NOTICE) 文件。
