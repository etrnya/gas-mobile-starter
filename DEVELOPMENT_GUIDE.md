# 🛠️ gas-mobile-starter 開發與部署指南 (DEVELOPMENT_GUIDE)

## 1. 本地離線測試（零依賴，25 / 25 自動化測試）
本專案使用 Node.js v20+ 內建的 `node --test`，無須安裝任何第三方 npm 套件即可驗證所有安全邊界、認證生命週期、Drive IDOR 防護、線上限流、分段鎖狀態機、Canonical Serializer 與前端 DOM XSS 防線：

```bash
npm test
```

*(誠實聲明：本機 `npm test` 驗證模擬環境下之商業與安全邏輯；正式上線前仍須於獨立 GAS Staging 環境實測 `GAS-001`～`GAS-007`。)*

---

## 2. 5 分鐘部署到 Google Apps Script（`v1.1.0` 安全基準）
1. 建立一份新的 Google 試算表，點選「擴充功能 ➔ Apps Script」，從「專案設定」複製 **指令碼 ID**。
2. 複製 `.clasp.example.json` 為 `.clasp.json`（已列入 `.gitignore`），填入您的 `scriptId`。
3. 推送程式碼：
   ```bash
   npx @google/clasp login
   npx @google/clasp push
   ```
4. **設定 `PropertiesService` 機敏密鑰（絕不寫進試算表）**：
   於 Apps Script 編輯器「專案設定 ➔ 指令碼屬性（Script Properties）」新增以下兩組由本機 **CSPRNG** 產生的高熵隨機密鑰：
   ```bash
   # 在本機終端執行（產生兩組 32 bytes 高熵隨機密鑰）
   node -e "console.log('SESSION_HMAC_SECRET:', require('crypto').randomBytes(32).toString('base64url'))"
   node -e "console.log('AUTH_PEPPER:', require('crypto').randomBytes(32).toString('base64url'))"
   ```
5. **初始化資料庫**：回到 Apps Script 編輯器，執行一次私有函式 **`setupStarterDatabase_()`** 自動建立 5 張工作表（`Records`、`AuditLogs`、`TransactionLogs`、`Users`、`Settings`）與下拉式選單。
6. **設定團隊參數**：於 `Settings` 工作表填寫 `ORG_NAME`、`SITE_TITLE`、`ALERT_RECIPIENTS`（告警收件人 Email，多筆以逗號分隔），以及 Workspace 模式選填 `ALLOWED_DOMAIN`。*(註：`ALLOW_SELF_REGISTRATION` 預設為 `FALSE`，維持安全關閉。)*
7. **核發個人高熵存取碼（個人 `@gmail.com` 模式）**：
   * 先於 `Users` 表建立同仁資料（`Email`、`Name`、`Role`=`USER`/`ADMIN`、`Status`=`ACTIVE`、`Token_Version`=`1`）。
   * 於本機終端以 CSPRNG 為該同仁產生專屬存取碼（≥ 24 bytes / 32 字元，**嚴禁使用短 PIN 或 `Math.random()`**）：
     ```bash
     node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
     ```
   * 於 GAS 編輯器透過私有函式 `setUserAccessCode_('user@gmail.com', '<CSPRNG存取碼>')` 寫入雜湊並自動遞增 `Token_Version`。
8. **安裝每日告警排程（選配）**：於編輯器執行一次私有函式 **`installDailyAlertTrigger_()`**（預設每日上午 8 點執行 `scheduledDailyAlertCheck_()`）。
9. **部署 Web App**：點選「部署 ➔ 新增部署作業 ➔ 網頁應用程式」（個人 Gmail 團隊：執行身分 `我`、誰可以存取 `所有人`；Google Workspace：建議設為 `網域內所有人`）。未來更新程式碼請用 `clasp deploy -i <部署ID>` 原地升級，永久保留同一個網址與 QR Code！

---

## 3. 日常維運私有函式（僅限 GAS 編輯器，不對前端暴露）
* `setupStarterDatabase_()`：首次建表與下拉式選單。
* `migrateStarterSchema_()`：無損補齊新欄位與設定鍵。
* `setUserAccessCode_(email, csprngCode)`：重設同仁高熵存取碼並立即撤銷舊 Token。
* `unlockAccount_(email)`：解除多次輸入錯誤觸發之人工鎖定。
* `reconcileOrphanMedia_({ dryRun: true, minAgeHours: 24 })`：Fail-Closed 掃描 Google Drive 媒體資料夾孤兒檔案（先 `dryRun: true` 人工檢視，確認無誤後才改 `dryRun: false` 移至垃圾桶）。

---

## 4. 如何 30 分鐘基於此骨架派生新專案？
1. **資料表定義 (`src/Config.gs` & `GLOSSARY.md`)**：將 `Records` 改為您的領域主表（如 `Standard_Lots` 或 `Equipments`）並調整欄位清單。
2. **商業規則 (`src/services/`)**：調整 `RecordService.gs`（含 `canReadRecord()` 權限規則）與 `AlertService.gs` 的告警條件；核心基礎設施（`AuthService`、`CanonicalJson`、`SheetStore`、`DriveMediaStore`、`MailNotifier`、`Response`）**完全免改**。
3. **手機表單 (`src/frontend/Components.html` & `JavaScript.html`)**：調整表單輸入欄位與卡片顯示內容，沿用既有的 `callApi()`、`sessionStorage` 登入流、Canvas 照片壓縮與 Modal 機制。
