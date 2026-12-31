/**
 * Google Sheets & LockService Repository Adapter (Infrastructure Layer).
 * Replaceable with MockSheetStore in Node.js offline tests.
 */

var _cfgRepo = typeof require === 'function' ? require('../Config.gs') : null;
var _resRepo = typeof require === 'function' ? require('../utils/Response.gs') : null;
var _idRepo = typeof require === 'function' ? require('../utils/IDGenerator.gs') : null;
var _CFG_REPO = _cfgRepo ? _cfgRepo.STARTER_CONFIG : STARTER_CONFIG;
var _AppErrorRepo = _resRepo ? _resRepo.AppError : AppError;
var _formatIsoRepo = _idRepo ? _idRepo.formatTaipeiIso : formatTaipeiIso;

var DATE_ONLY_COLUMNS_ = { Due_Date: true };

function GasSheetStore(spreadsheet) {
  this.ss = spreadsheet || getStarterSpreadsheet_();
}

GasSheetStore.prototype._getSheet = function (sheetName) {
  var sheet = this.ss.getSheetByName(sheetName);
  if (!sheet) {
    throw new _AppErrorRepo(
      'WRITE_FAILED',
      '找不到必要工作表：' + sheetName + '，請先執行 setupStarterDatabase()。'
    );
  }
  return sheet;
};

GasSheetStore.prototype.getAllRecords = function (sheetName) {
  var sheet = this._getSheet(sheetName);
  var lastRow = sheet.getLastRow();
  var headers = _CFG_REPO.HEADERS[sheetName];
  if (lastRow <= 1) return [];

  var values = sheet.getRange(2, 1, lastRow - 1, headers.length).getValues();
  var out = [];
  for (var r = 0; r < values.length; r++) {
    var row = values[r];
    var obj = {};
    var hasData = false;
    for (var c = 0; c < headers.length; c++) {
      var v = row[c];
      if (v instanceof Date) {
        var iso = _formatIsoRepo(v);
        v = DATE_ONLY_COLUMNS_[headers[c]] ? iso.slice(0, 10) : iso;
      }
      if (v !== '' && v !== null && v !== undefined) {
        hasData = true;
      }
      obj[headers[c]] = v;
    }
    if (hasData) out.push(obj);
  }
  return out;
};

GasSheetStore.prototype.appendRecord = function (sheetName, record) {
  var sheet = this._getSheet(sheetName);
  var headers = _CFG_REPO.HEADERS[sheetName];
  var row = [];
  for (var i = 0; i < headers.length; i++) {
    var val = record[headers[i]];
    row.push(val === undefined || val === null ? '' : val);
  }
  sheet.appendRow(row);
  if (typeof SpreadsheetApp !== 'undefined' && SpreadsheetApp.flush) {
    SpreadsheetApp.flush();
  }
};

GasSheetStore.prototype.upsertByKey = function (sheetName, keyColumn, record) {
  var sheet = this._getSheet(sheetName);
  var headers = _CFG_REPO.HEADERS[sheetName];
  var keyIdx = headers.indexOf(keyColumn);
  if (keyIdx < 0) {
    throw new _AppErrorRepo('WRITE_FAILED', '無效的主鍵欄位：' + keyColumn);
  }
  var keyVal = String(record[keyColumn]);
  var rowData = [];
  for (var i = 0; i < headers.length; i++) {
    var val = record[headers[i]];
    rowData.push(val === undefined || val === null ? '' : val);
  }

  var lastRow = sheet.getLastRow();
  if (lastRow > 1) {
    var keys = sheet.getRange(2, keyIdx + 1, lastRow - 1, 1).getValues();
    for (var r = 0; r < keys.length; r++) {
      if (String(keys[r][0]) === keyVal) {
        sheet.getRange(r + 2, 1, 1, headers.length).setValues([rowData]);
        if (typeof SpreadsheetApp !== 'undefined' && SpreadsheetApp.flush) {
          SpreadsheetApp.flush();
        }
        return;
      }
    }
  }
  sheet.appendRow(rowData);
  if (typeof SpreadsheetApp !== 'undefined' && SpreadsheetApp.flush) {
    SpreadsheetApp.flush();
  }
};

GasSheetStore.prototype.getSetting = function (key, defaultVal) {
  var rows = this.getAllRecords('Settings');
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i].Key) === String(key)) {
      return String(rows[i].Value);
    }
  }
  return defaultVal;
};

GasSheetStore.prototype.setSetting = function (key, value, description) {
  this.upsertByKey('Settings', 'Key', {
    Key: String(key),
    Value: String(value),
    Description: description || '',
  });
};

GasSheetStore.prototype.withLock = function (fn) {
  var lock = LockService.getScriptLock();
  var acquired = lock.tryLock(_CFG_REPO.LOCK_TIMEOUT_MS);
  if (!acquired) {
    throw new _AppErrorRepo('LOCK_TIMEOUT', '系統忙碌中，無法取得鎖定，請稍後重試。');
  }
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { GasSheetStore: GasSheetStore };
}
