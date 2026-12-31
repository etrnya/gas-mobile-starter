const { STARTER_CONFIG } = require('../../src/Config.gs');
const { AppError } = require('../../src/utils/Response.gs');

class MockSheetStore {
  constructor() {
    this.tables = {
      Records: [],
      AuditLogs: [],
      Users: [],
      Settings: STARTER_CONFIG.DEFAULT_SETTINGS.map(([Key, Value, Description]) => ({
        Key,
        Value,
        Description,
      })),
    };
    this.forceLockTimeout = false;
  }

  getAllRecords(sheetName) {
    if (!this.tables[sheetName]) {
      throw new AppError('WRITE_FAILED', 'Unknown sheet: ' + sheetName);
    }
    return this.tables[sheetName].map((row) => ({ ...row }));
  }

  appendRecord(sheetName, record) {
    if (!this.tables[sheetName]) {
      throw new AppError('WRITE_FAILED', 'Unknown sheet: ' + sheetName);
    }
    this.tables[sheetName].push({ ...record });
  }

  upsertByKey(sheetName, keyColumn, record) {
    const rows = this.tables[sheetName];
    const keyVal = String(record[keyColumn]);
    const idx = rows.findIndex((r) => String(r[keyColumn]) === keyVal);
    if (idx >= 0) {
      rows[idx] = { ...record };
    } else {
      rows.push({ ...record });
    }
  }

  getSetting(key, defaultVal) {
    const found = this.tables.Settings.find((s) => String(s.Key) === String(key));
    return found ? String(found.Value) : defaultVal;
  }

  setSetting(key, value, description = '') {
    this.upsertByKey('Settings', 'Key', {
      Key: String(key),
      Value: String(value),
      Description: description,
    });
  }

  withLock(fn) {
    if (this.forceLockTimeout) {
      throw new AppError('LOCK_TIMEOUT', 'Simulated lock contention timeout');
    }
    return fn();
  }
}

module.exports = { MockSheetStore };
