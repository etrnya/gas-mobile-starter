/**
 * gas-mobile-starter — Database Schema, Constants, and One-Click Initializer.
 * Strictly aligned with GLOSSARY.md v1.0.0.
 */

var STARTER_CONFIG = {
  SYSTEM_NAME: 'gas-mobile-starter',
  SYSTEM_VERSION: '1.1.0',
  SCHEMA_VERSION: '2.0.0',
  TIMEZONE: 'Asia/Taipei',
  LOCK_TIMEOUT_MS: 30000,
  LEASE_TTL_MS: 90000,
  MAX_MEDIA_BYTES: 3 * 1024 * 1024, // 3 MB
  ALLOWED_MEDIA_MIMES: ['image/jpeg', 'image/png', 'image/webp'],
  DEFAULT_MEDIA_FOLDER_NAME: 'GAS_Mobile_Starter_Media',
  SHEETS: {
    RECORDS: 'Records',
    AUDIT_LOGS: 'AuditLogs',
    TRANSACTION_LOGS: 'TransactionLogs',
    USERS: 'Users',
    SETTINGS: 'Settings',
  },
  HEADERS: {
    Records: [
      'Record_ID',
      'Title',
      'Category',
      'Status',
      'Due_Date',
      'Note',
      'Photo_File_ID',
      'Photo_URL',
      'Request_ID',
      'Created_By',
      'Created_By_Name',
      'Created_At',
      'Updated_At',
    ],
    AuditLogs: [
      'Audit_ID',
      'Audit_Event_ID',
      'Timestamp',
      'Action',
      'Target_ID',
      'Operator_Email',
      'Operator_Name',
      'Summary',
      'Before_Summary',
      'After_Summary',
      'Result',
      'Error_Code',
      'Request_ID',
    ],
    TransactionLogs: [
      'Request_ID',
      'Action',
      'Payload_Hash',
      'Transaction_Status',
      'Audit_Status',
      'Lease_Owner',
      'Lease_Expires_At',
      'Fencing_Token',
      'Target_ID',
      'Photo_File_ID',
      'Retry_Count',
      'Last_Error',
      'Result_JSON',
      'Updated_At',
    ],
    Users: [
      'Email',
      'Name',
      'Role',
      'Status',
      'Access_Code_Hash',
      'Token_Version',
      'Created_At',
      'Updated_At',
    ],
    Settings: ['Key', 'Value', 'Description'],
  },
  DEFAULT_SETTINGS: [
    ['SYSTEM_NAME', 'gas-mobile-starter', '系統名稱'],
    ['ORG_NAME', '', '機關或團隊名稱（選填，顯示於首頁橫幅上方）'],
    ['SITE_TITLE', '行動輕量管理系統', '首頁主標題'],
    ['SYSTEM_VERSION', '1.1.0', '版本號'],
    ['SCHEMA_VERSION', '2.0.0', '資料庫 Schema 版本號'],
    ['APPLIED_MIGRATIONS', '[]', '已套用之 Migration 清單 (JSON)'],
    ['MIGRATION_HISTORY', '[]', 'Migration 執行歷史紀錄 (JSON)'],
    ['TIMEZONE', 'Asia/Taipei', '系統時區'],
    ['MAINTENANCE_MODE', 'FALSE', '維護模式 (TRUE/FALSE)'],
    ['ALLOW_SELF_REGISTRATION', 'FALSE', '是否開放自助註冊 (TRUE/FALSE，預設 FALSE 關閉)'],
    ['SESSION_TTL_MINUTES', '480', 'Session Token 有效期限（分鐘，預設 8 小時，不自動無限續期）'],
    ['ALLOWED_DOMAIN', '', 'Google Workspace 模式允許之網域白名單（選填，例如 example.com）'],
    ['MEDIA_FOLDER_ID', '', 'Google Drive 照片資料夾 ID（留空將於首次上傳自動建立）'],
    ['ALERT_RECIPIENTS', '', '到期／異常告警收件人 Email（多筆請用半形逗號分隔）'],
    ['ALERT_DAYS_BEFORE', '30', '到期前幾天觸發告警通知（正整數）'],
  ],
  ERROR_CODES: {
    AUTH_REQUIRED: 'AUTH_REQUIRED',
    ACCESS_DENIED: 'ACCESS_DENIED',
    INVALID_INPUT: 'INVALID_INPUT',
    RECORD_NOT_FOUND: 'RECORD_NOT_FOUND',
    DUPLICATE_REQUEST: 'DUPLICATE_REQUEST',
    LOCK_TIMEOUT: 'LOCK_TIMEOUT',
    STALE_LEASE: 'STALE_LEASE',
    INVALID_MEDIA: 'INVALID_MEDIA',
    MEDIA_NOT_FOUND: 'MEDIA_NOT_FOUND',
    WRITE_FAILED: 'WRITE_FAILED',
    SYSTEM_MAINTENANCE: 'SYSTEM_MAINTENANCE',
  },
};

function getStarterSpreadsheet_() {
  if (typeof PropertiesService !== 'undefined') {
    var propId = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
    if (propId) {
      return SpreadsheetApp.openById(propId);
    }
  }
  return SpreadsheetApp.getActiveSpreadsheet();
}

/**
 * Private initializer (underscore suffix blocks google.script.run).
 * Run once in GAS Editor to initialize all 4 sheets, default settings, and dropdown validations.
 */
function setupStarterDatabase_() {
  var ss = getStarterSpreadsheet_();
  var sheetNames = Object.keys(STARTER_CONFIG.HEADERS);
  for (var i = 0; i < sheetNames.length; i++) {
    var name = sheetNames[i];
    var headers = STARTER_CONFIG.HEADERS[name];
    var sheet = ss.getSheetByName(name);
    if (!sheet) {
      sheet = ss.insertSheet(name);
    }
    if (sheet.getLastRow() === 0) {
      sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
      sheet.setFrozenRows(1);
    }
  }

  var settingsSheet = ss.getSheetByName(STARTER_CONFIG.SHEETS.SETTINGS);
  if (settingsSheet && settingsSheet.getLastRow() <= 1) {
    var defaults = STARTER_CONFIG.DEFAULT_SETTINGS;
    settingsSheet.getRange(2, 1, defaults.length, 3).setValues(defaults);
  }

  var defaultNames = ['Sheet1', '工作表1'];
  for (var j = 0; j < defaultNames.length; j++) {
    var dSheet = ss.getSheetByName(defaultNames[j]);
    if (dSheet && dSheet.getLastRow() === 0 && ss.getSheets().length > 1) {
      ss.deleteSheet(dSheet);
    }
  }

  migrateStarterSchema_();
  applySheetDropdowns_();
  return { success: true, sheets: sheetNames };
}

/**
 * Private migration helper (underscore suffix blocks google.script.run).
 * Safely appends any missing columns or default Settings keys without altering existing data.
 */
function migrateStarterSchema_() {
  var ss = getStarterSpreadsheet_();
  var sheetNames = Object.keys(STARTER_CONFIG.HEADERS);
  var added = [];
  for (var i = 0; i < sheetNames.length; i++) {
    var name = sheetNames[i];
    var expected = STARTER_CONFIG.HEADERS[name];
    var sheet = ss.getSheetByName(name);
    if (!sheet || sheet.getLastRow() === 0) continue;
    var lastCol = Math.max(1, sheet.getLastColumn());
    var current = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(function (v) {
      return String(v || '').trim();
    });
    for (var c = 0; c < expected.length; c++) {
      if (current.indexOf(expected[c]) === -1) {
        sheet.getRange(1, current.length + 1).setValue(expected[c]);
        current.push(expected[c]);
        added.push(name + '.' + expected[c]);
      }
    }
  }

  var settingsSheet = ss.getSheetByName(STARTER_CONFIG.SHEETS.SETTINGS);
  if (settingsSheet && settingsSheet.getLastRow() >= 1) {
    var sRows = settingsSheet.getRange(1, 1, settingsSheet.getLastRow(), 1).getValues();
    var existingKeys = {};
    for (var s = 1; s < sRows.length; s++) {
      var k = String(sRows[s][0] || '').trim();
      if (k) existingKeys[k] = true;
    }
    var defaults = STARTER_CONFIG.DEFAULT_SETTINGS;
    for (var r = 0; r < defaults.length; r++) {
      if (!existingKeys[defaults[r][0]]) {
        settingsSheet.appendRow(defaults[r]);
        added.push('Settings.' + defaults[r][0]);
      }
    }
  }

  return { success: true, added: added };
}

/**
 * Private validation helper (underscore suffix blocks google.script.run).
 * Applies Google Sheets Data Validation dropdowns to all enum columns.
 */
function applySheetDropdowns_() {
  var ss = getStarterSpreadsheet_();
  var columnRules = [
    { sheet: STARTER_CONFIG.SHEETS.USERS, header: 'Role', values: ['USER', 'ADMIN'] },
    { sheet: STARTER_CONFIG.SHEETS.USERS, header: 'Status', values: ['ACTIVE', 'DISABLED'] },
    { sheet: STARTER_CONFIG.SHEETS.RECORDS, header: 'Status', values: ['ACTIVE', 'ALERT', 'ARCHIVED'] },
    {
      sheet: STARTER_CONFIG.SHEETS.AUDIT_LOGS,
      header: 'Action',
      values: [
        'CREATE_RECORD',
        'UPDATE_STATUS',
        'RUN_ALERT',
        'AUTH_SUCCESS',
        'AUTH_FAILED',
        'AUTH_LOCKOUT',
        'AUTH_UNLOCK',
        'CREDENTIAL_RESET',
        'REGISTER_SUCCESS',
        'REGISTER_REJECTED',
      ],
    },
  ];

  var applied = [];
  for (var i = 0; i < columnRules.length; i++) {
    var r = columnRules[i];
    var sheet = ss.getSheetByName(r.sheet);
    if (!sheet || sheet.getLastRow() === 0) continue;
    var headers = sheet
      .getRange(1, 1, 1, Math.max(1, sheet.getLastColumn()))
      .getValues()[0]
      .map(function (v) {
        return String(v || '').trim();
      });
    var colIdx = headers.indexOf(r.header) + 1;
    if (colIdx <= 0) continue;
    var rule = SpreadsheetApp.newDataValidation()
      .requireValueInList(r.values, true)
      .setAllowInvalid(false)
      .build();
    sheet.getRange(2, colIdx, Math.max(2, sheet.getMaxRows()) - 1, 1).setDataValidation(rule);
    applied.push(r.sheet + '.' + r.header);
  }

  var settingsSheet = ss.getSheetByName(STARTER_CONFIG.SHEETS.SETTINGS);
  if (settingsSheet && settingsSheet.getLastRow() >= 2) {
    var sKeys = settingsSheet.getRange(2, 1, settingsSheet.getLastRow() - 1, 1).getValues();
    for (var s = 0; s < sKeys.length; s++) {
      var keyName = String(sKeys[s][0] || '').trim();
      if (keyName === 'MAINTENANCE_MODE' || keyName === 'ALLOW_SELF_REGISTRATION') {
        var boolRule = SpreadsheetApp.newDataValidation()
          .requireValueInList(['TRUE', 'FALSE'], true)
          .setAllowInvalid(false)
          .build();
        settingsSheet.getRange(s + 2, 2).setDataValidation(boolRule);
        applied.push('Settings.' + keyName);
      }
    }
  }

  return { success: true, applied: applied };
}

/**
 * Versioned idempotent Schema Migration Registry (REL-004).
 * Dual-compatible with both GAS SpreadsheetApp and Node.js MockSheetStore tests.
 */
var SCHEMA_MIGRATIONS_ = [
  { id: '001_v1_0_0_baseline', targetVersion: '1.0.0', description: 'Baseline 4 sheets (b11bc2f)' },
  {
    id: '002_v2_0_0_auth_and_reliability',
    targetVersion: '2.0.0',
    description: 'Add Users.Access_Code_Hash/Token_Version, AuditLogs detail columns, and TransactionLogs sheet',
  },
];

function runSchemaMigrationsOnStore_(store, clockFn) {
  var nowFn = clockFn || function () { return new Date().toISOString(); };
  var appliedRaw = store.getSetting('APPLIED_MIGRATIONS', '[]');
  var historyRaw = store.getSetting('MIGRATION_HISTORY', '[]');
  var applied = [];
  var history = [];
  try { applied = JSON.parse(appliedRaw); } catch (e) { applied = []; }
  try { history = JSON.parse(historyRaw); } catch (e) { history = []; }
  if (!Array.isArray(applied)) applied = [];
  if (!Array.isArray(history)) history = [];

  var newlyApplied = [];
  for (var i = 0; i < SCHEMA_MIGRATIONS_.length; i++) {
    var m = SCHEMA_MIGRATIONS_[i];
    if (applied.indexOf(m.id) !== -1) continue;
    applied.push(m.id);
    newlyApplied.push(m.id);
    history.push({
      id: m.id,
      targetVersion: m.targetVersion,
      status: 'SUCCESS',
      appliedAt: nowFn(),
    });
  }

  store.setSetting('SCHEMA_VERSION', STARTER_CONFIG.SCHEMA_VERSION, '資料庫 Schema 版本號');
  store.setSetting('APPLIED_MIGRATIONS', JSON.stringify(applied), '已套用之 Migration 清單 (JSON)');
  store.setSetting('MIGRATION_HISTORY', JSON.stringify(history), 'Migration 執行歷史紀錄 (JSON)');
  return {
    schemaVersion: STARTER_CONFIG.SCHEMA_VERSION,
    appliedMigrations: applied,
    newlyApplied: newlyApplied,
    historyCount: history.length,
  };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    STARTER_CONFIG: STARTER_CONFIG,
    SCHEMA_MIGRATIONS_: SCHEMA_MIGRATIONS_,
    runSchemaMigrationsOnStore_: runSchemaMigrationsOnStore_,
  };
}
