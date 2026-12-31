# 🛡️ gas-mobile-starter 專案專規與防坑指南 (Project-Level AGENTS.md)

> **專案名稱**：`gas-mobile-starter`（GAS + Google Sheets + Drive 手機優先通用開源骨架）  
> **作者代號**：`etrnya`（嚴禁填入真實本名）  
> **術語對齊**：所有欄位、變數與錯誤碼嚴格對齊 [GLOSSARY.md](../GLOSSARY.md)。

---

## 一、核心工程不變量 (Core Invariants)

1. **DDD 分層與雙模可測性（GAS V8 + Node.js）**：
   - `src/services/` 僅含純商業邏輯，透過建構子注入 `store`、`mediaStore`、`notifier`，**嚴禁直接呼叫 `SpreadsheetApp`、`DriveApp` 或 `MailApp`**。
   - 所有可測試 `.gs` 模組須於檔頭使用 `typeof require === 'function'` 條件載入相依模組，並於檔尾匯出 `module.exports`，確保本機 `npm test` 免連網 100% 執行。
2. **併發鎖與冪等防重（Lock + Idempotency）**：
   - 所有寫入操作必須包在 `store.withLock(...)` 內，並檢核前端產生之 UUID `Request_ID`；若已存在則直接回傳原紀錄，防止手機網路重試造成重複寫入。
3. **個人 `@gmail.com` 雙層身分驗證（Zero-Trust Admin）**：
   - 絕不信任前端傳入的 `role`；`USER` 操作允許已登記且 `ACTIVE` 的 `clientEmail`（不可重啟 `DISABLED` 帳號）；`ADMIN` 操作必須通過伺服器端 Session 驗證，或同時滿足 `Users.Role = ADMIN` ＋ `Settings.ADMIN_PIN`（前端僅存於 `sessionStorage`）。
4. **GAS `google.script.run` `Date` 序列化防坑**：
   - Google Sheets 會自動將 `YYYY-MM-DD` 轉為 JS `Date` 物件；只要回傳 payload 含任何 `Date` 實例，`google.script.run` 會靜默回傳 `null`。必須在 `SheetStore.getAllRecords()` 與 `Response.okResponse()` 雙層強制格式化為 `Asia/Taipei` 字串。
5. **Drive 照片安全載入與壓縮原則**：
   - 手機端照片上傳前必須先以 `<canvas>` 壓縮（預設最長邊 1200px JPEG），後端 `DriveMediaStore` 嚴格驗證 MIME 白名單與大小上限（預設 3 MB）。
   - 前端顯示 Drive 圖片時，優先透過 `getMediaDataUrl(fileId)` 由後端安全轉成 Data URL，避免 Google Drive 權限或第三方 Cookie 封鎖造成手機 `<img>` 破圖。
6. **前端零 `innerHTML` 安全門禁**：
   - 嚴禁使用 `innerHTML`、`outerHTML` 或 `document.write` 拼接動態資料，一律使用 `el()` / `textContent` / DOM API，並由 `tests/node/frontend_security.test.js` 靜態把關。
7. **憑證衛生與原地升級部署**：
   - 嚴禁提交 `.clasp.json`、`SPREADSHEET_ID` 或任何真實 ID 進 Git；線上更新請使用 `clasp deploy -i <deploymentId>` 維持固定 Web App 網址不破壞 QR Code。
