# 🛠️ gas-mobile-starter 開發與派生新專案指南 (DEVELOPMENT_GUIDE)

## 1. 本地離線測試（零依賴）
本專案使用 Node.js v20+ 內建的 `node --test`，無須安裝任何第三方 npm 套件即可驗證所有商業邏輯、併發鎖、照片驗證、到期告警與前端 XSS 防線：

```bash
npm test
```

## 2. 5 分鐘部署到 Google Apps Script
1. 建立一份新的 Google 試算表，點選「擴充功能 ➔ Apps Script」，從「專案設定」複製 **指令碼 ID**。
2. 複製 `.clasp.example.json` 為 `.clasp.json`（已列入 `.gitignore`），填入您的 `scriptId`。
3. 推送程式碼：
   ```bash
   npx @google/clasp login
   npx @google/clasp push
   ```
4. 回到 Apps Script 編輯器，執行一次 `setupStarterDatabase_()` 自動建立 4 張工作表（`Records`、`AuditLogs`、`Users`、`Settings`）與下拉式選單。
5. 於 `Settings` 工作表填寫 `ORG_NAME`、`SITE_TITLE`、`ADMIN_PIN`（管理者驗證碼）與 `ALERT_RECIPIENTS`（告警收件人 Email，多筆以逗號分隔）。
6. 如需每日自動寄送到期告警信，於編輯器執行一次 `installDailyAlertTrigger_()`（預設每日上午 8 點）。
7. 點選「部署 ➔ 新增部署作業 ➔ 網頁應用程式」（執行身分：`我`、誰可以存取：`所有人`）。未來更新程式碼時，請使用 `clasp deploy -i <部署ID>` 原地升級，即可永久保留同一個網址與 QR Code！

## 3. 如何 30 分鐘基於此骨架派生新專案？
派生新系統（例如：標準品效期管理、空調設備巡檢報修、公物借還）只需改 3 個地方：
1. **資料表定義 (`src/Config.gs` & `GLOSSARY.md`)**：將 `Records` 改為您的領域主表（如 `Standard_Lots` 或 `Equipments`）並調整欄位清單。
2. **商業規則 (`src/services/`)**：修改 `RecordService.gs` 與 `AlertService.gs` 的欄位檢核與告警條件；核心基礎設施（`SheetStore`、`DriveMediaStore`、`MailNotifier`、`AuthService`、`Response`）**完全免改**。
3. **手機表單 (`src/frontend/Components.html` & `JavaScript.html`)**：調整表單輸入欄位與卡片顯示內容，沿用既有的 `callApi()`、Canvas 照片壓縮、Bottom Nav 與 Modal 機制。
