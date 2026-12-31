# 📖 gas-mobile-starter 領域術語字典 (GLOSSARY)

> **專案名稱**：`gas-mobile-starter`（Google Apps Script + Google Sheets Mobile-First Starter Kit）  
> **版本基線**：`v1.0.0`（字典先行 SSOT）  
> **作者代號**：`etrnya`  
> **授權**：`Apache-2.0`  
> **時區**：`Asia/Taipei`

---

## 1. 核心工作表與欄位識別碼 (Google Sheets)

所有工作表第一列為欄位名稱，資料從第二列開始；所有主鍵一律採字串 ID，不依賴列號。

### 1.1 `Records`（通用示範主檔 — 派生新專案時可替換為標準品、設備、報銷單等）
| 中文術語 | 英文標準術語 | 試算表欄位名 | 程式碼變數名 | 型態／規則 |
| :--- | :--- | :--- | :--- | :--- |
| 紀錄編號 | Record ID | `Record_ID` | `recordId` | STRING，唯一（如 `REC-YYYYMMDD-<8Hex>`） |
| 標題名稱 | Title | `Title` | `title` | STRING，必填非空（1～120 字） |
| 分類組別 | Category | `Category` | `category` | STRING，必填非空 |
| 紀錄狀態 | Status | `Status` | `status` | `ACTIVE` \| `ALERT` \| `ARCHIVED` |
| 到期／提醒日 | Due Date | `Due_Date` | `dueDate` | `YYYY-MM-DD`（選填，供排程告警掃描） |
| 備註說明 | Note | `Note` | `note` | STRING，選填 |
| 照片檔案 ID | Photo File ID | `Photo_File_ID` | `photoFileId` | STRING（Google Drive File ID，選填） |
| 照片檢視連結 | Photo URL | `Photo_URL` | `photoUrl` | STRING（Drive `webViewLink`，選填） |
| 冪等識別碼 | Request ID | `Request_ID` | `requestId` | UUID，防重複提交 |
| 建立人帳號 | Created By | `Created_By` | `createdBy` | STRING（Email） |
| 建立人姓名 | Created By Name | `Created_By_Name` | `createdByName` | STRING |
| 建立時間 | Created At | `Created_At` | `createdAt` | ISO-8601 (`Asia/Taipei`) |
| 更新時間 | Updated At | `Updated_At` | `updatedAt` | ISO-8601 (`Asia/Taipei`) |

### 1.2 `AuditLogs`（稽核異動日誌 — Append-Only 不可變軌跡）
| 中文術語 | 試算表欄位名 | 程式碼變數名 | 型態／規則 |
| :--- | :--- | :--- | :--- |
| 日誌編號 | `Audit_ID` | `auditId` | `AUD-YYYYMMDD-<8Hex>` |
| 發生時間 | `Timestamp` | `timestamp` | ISO-8601 (`Asia/Taipei`) |
| 動作類型 | `Action` | `action` | `CREATE_RECORD` \| `UPDATE_STATUS` \| `RUN_ALERT` \| `AUTH_SUCCESS` \| `AUTH_FAILED` \| `AUTH_LOCKOUT` \| `AUTH_UNLOCK` \| `CREDENTIAL_RESET` \| `REGISTER_SUCCESS` \| `REGISTER_REJECTED` |
| 目標編號 | `Target_ID` | `targetId` | STRING（對應 `Record_ID` 或 `SYSTEM`） |
| 操作人帳號 | `Operator_Email` | `operatorEmail` | 伺服器端驗證身分 |
| 操作人姓名 | `Operator_Name` | `operatorName` | 對應 `Users.Name` |
| 摘要說明 | `Summary` | `summary` | STRING |
| 冪等識別碼 | `Request_ID` | `requestId` | UUID（選填） |

### 1.3 `Users`（使用者與權限）
`Email` (`email`)、`Name` (`name`)、`Role` (`USER` \| `ADMIN`)、`Status` (`ACTIVE` \| `DISABLED`)、`Access_Code_Hash` (`accessCodeHash`，格式 `v1$<salt>$<sha256>`)、`Token_Version` (`tokenVersion`，正整數，角色變更／重設存取碼／強制登出時遞增)、`Created_At` (`createdAt`)、`Updated_At` (`updatedAt`)。

### 1.4 `Settings`（動態系統設定）
`SYSTEM_NAME`、`ORG_NAME`、`SITE_TITLE`、`SYSTEM_VERSION`、`TIMEZONE`、`MAINTENANCE_MODE`、`ALLOW_SELF_REGISTRATION`（預設 `FALSE`）、`SESSION_TTL_MINUTES`、`ALLOWED_DOMAIN`、`MEDIA_FOLDER_ID`、`ALERT_RECIPIENTS`、`ALERT_DAYS_BEFORE`。（機敏密鑰與鎖定狀態一律存於 GAS `PropertiesService`，不存於試算表。）

---

## 2. 標準錯誤碼 (`ErrorCode`)

| Error Code | 觸發情境 |
| :--- | :--- |
| `AUTH_REQUIRED` | 無法取得有效登入或已登記身分 |
| `ACCESS_DENIED` | 角色權限不足、帳號已停用或 `ADMIN_PIN` 錯誤 |
| `INVALID_INPUT` | 必填欄位缺漏、格式不符或字數超限 |
| `RECORD_NOT_FOUND` | 查無指定 `Record_ID` |
| `DUPLICATE_REQUEST` | 偵測到相同 `Request_ID`（冪等防護） |
| 鎖定逾時 | `LOCK_TIMEOUT` | `LockService` 取得互斥鎖逾時 |
| 租約過期 | `STALE_LEASE` | 交易租約已過期或 `Fencing_Token` 不符，舊執行者禁止推進狀態 |
| `INVALID_MEDIA` | 上傳檔案非允許之圖片 MIME 或超過大小上限 |
| `MEDIA_NOT_FOUND` | 查無指定 Google Drive 照片或無存取權限 |
| `WRITE_FAILED` | 工作表／Drive 寫入或寄信失敗 |
| `SYSTEM_MAINTENANCE` | `Settings.MAINTENANCE_MODE = TRUE` |
