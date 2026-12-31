/**
 * Demo Domain Service: Generic Mobile Records + Append-Only AuditLogs + Optional Drive Photo.
 * Replace or extend this service when deriving a new app from gas-mobile-starter.
 */

var _resRec = typeof require === 'function' ? require('../utils/Response.gs') : null;
var _idRec = typeof require === 'function' ? require('../utils/IDGenerator.gs') : null;
var _AppErrorRec = _resRec ? _resRec.AppError : AppError;
var _formatIsoRec = _idRec ? _idRec.formatTaipeiIso : formatTaipeiIso;
var _genRecId = _idRec ? _idRec.generateRecordId : generateRecordId;
var _genAudId = _idRec ? _idRec.generateAuditId : generateAuditId;

var YMD_REGEX_ = /^\d{4}-\d{2}-\d{2}$/;
var VALID_STATUSES_ = ['ACTIVE', 'ALERT', 'ARCHIVED'];

function RecordService(store, mediaStore) {
  this.store = store;
  this.mediaStore = mediaStore || null;
}

RecordService.prototype._ensureNotMaintenance = function () {
  if (this.store.getSetting('MAINTENANCE_MODE', 'FALSE') === 'TRUE') {
    throw new _AppErrorRec('SYSTEM_MAINTENANCE', '系統維護中，暫停寫入操作。');
  }
};

RecordService.prototype._mapRow = function (r) {
  return {
    recordId: String(r.Record_ID || ''),
    title: String(r.Title || ''),
    category: String(r.Category || '未分類'),
    status: String(r.Status || 'ACTIVE'),
    dueDate: String(r.Due_Date || ''),
    note: String(r.Note || ''),
    photoFileId: String(r.Photo_File_ID || ''),
    photoUrl: String(r.Photo_URL || ''),
    requestId: String(r.Request_ID || ''),
    createdBy: String(r.Created_By || ''),
    createdByName: String(r.Created_By_Name || ''),
    createdAt: String(r.Created_At || ''),
    updatedAt: String(r.Updated_At || ''),
  };
};

RecordService.prototype.canReadRecord = function (user, record) {
  // Strict Deny-by-default record read authorization (SEC-002, v1.3.5)
  if (!user || typeof user !== 'object' || !record || typeof record !== 'object') {
    return false;
  }
  var userStatus = String(user.status || '').trim().toUpperCase();
  var userRole = String(user.role || '').trim().toUpperCase();
  var userEmail = String(user.email || '').trim().toLowerCase();
  if (userStatus !== 'ACTIVE' || !userEmail) {
    return false;
  }
  if (userRole !== 'USER' && userRole !== 'ADMIN') {
    return false;
  }

  var recStatus = String(record.Status !== undefined ? record.Status : record.status || '')
    .trim()
    .toUpperCase();
  if (recStatus === 'ACTIVE' || recStatus === 'ALERT') {
    return true;
  }
  if (recStatus === 'ARCHIVED') {
    if (userRole === 'ADMIN') return true;
    var createdBy = String(
      record.Created_By !== undefined ? record.Created_By : record.createdBy || ''
    )
      .trim()
      .toLowerCase();
    return Boolean(createdBy) && createdBy === userEmail;
  }
  // Any unknown or blank status is strictly denied
  return false;
};

RecordService.prototype.listRecords = function (query, user) {
  var q = query || {};
  var keyword = String(q.keyword || '').trim().toLowerCase();
  var category = String(q.category || 'ALL').trim();
  var status = String(q.status || 'ALL').trim().toUpperCase();

  var rows = this.store.getAllRecords('Records');
  var mapped = [];
  for (var i = rows.length - 1; i >= 0; i--) {
    var item = this._mapRow(rows[i]);
    if (user && !this.canReadRecord(user, item)) continue;
    if (category && category !== 'ALL' && item.category !== category) continue;
    if (status && status !== 'ALL' && item.status !== status) continue;
    if (keyword) {
      var hay = (item.recordId + ' ' + item.title + ' ' + item.category + ' ' + item.note).toLowerCase();
      if (hay.indexOf(keyword) === -1) continue;
    }
    mapped.push(item);
  }

  var page = Math.max(1, parseInt(q.page, 10) || 1);
  var pageSize = Math.min(200, Math.max(1, parseInt(q.pageSize, 10) || 50));
  var start = (page - 1) * pageSize;

  return {
    items: mapped.slice(start, start + pageSize),
    total: mapped.length,
    page: page,
    pageSize: pageSize,
  };
};

RecordService.prototype.getRecordDetail = function (recordId, user) {
  var id = String(recordId || '').trim();
  if (!id) {
    throw new _AppErrorRec('INVALID_INPUT', '請提供紀錄編號。');
  }
  var rows = this.store.getAllRecords('Records');
  var found = null;
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i].Record_ID) === id) {
      found = this._mapRow(rows[i]);
      break;
    }
  }
  if (!found || (user && !this.canReadRecord(user, found))) {
    throw new _AppErrorRec('ACCESS_DENIED', '無權限存取此紀錄或紀錄不存在。');
  }

  var logs = this.store.getAllRecords('AuditLogs');
  var related = [];
  for (var j = logs.length - 1; j >= 0; j--) {
    if (String(logs[j].Target_ID) === id) {
      related.push({
        auditId: String(logs[j].Audit_ID || ''),
        timestamp: String(logs[j].Timestamp || ''),
        action: String(logs[j].Action || ''),
        operatorName: String(logs[j].Operator_Name || ''),
        summary: String(logs[j].Summary || ''),
      });
    }
    if (related.length >= 20) break;
  }

  return {
    record: found,
    auditLogs: related,
  };
};

/**
 * Record-bound media fetch (SEC-002):
 * Accepts ONLY recordId (never client-supplied fileId), verifies canReadRecord(),
 * looks up Records.Photo_File_ID, and delegates to mediaStore with folder ownership check.
 */
RecordService.prototype.getRecordPhotoDataUrl = function (recordId, user) {
  var id = String(recordId || '').trim();
  if (!id) {
    throw new _AppErrorRec('INVALID_INPUT', '請提供紀錄編號。');
  }
  if (!this.mediaStore) {
    throw new _AppErrorRec('WRITE_FAILED', '系統未掛載 Drive 媒體儲存模組。');
  }
  var rows = this.store.getAllRecords('Records');
  var found = null;
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i].Record_ID) === id) {
      found = this._mapRow(rows[i]);
      break;
    }
  }
  if (!found || !this.canReadRecord(user, found)) {
    throw new _AppErrorRec('ACCESS_DENIED', '無權限讀取此照片或紀錄不存在。');
  }
  if (!found.photoFileId) {
    throw new _AppErrorRec('MEDIA_NOT_FOUND', '此紀錄未附帶照片。');
  }
  return this.mediaStore.getImageDataUrl(found.photoFileId);
};

RecordService.prototype.createRecord = function (payload, user) {
  this._ensureNotMaintenance();
  var self = this;
  var p = payload || {};
  var title = String(p.title || '').trim();
  var category = String(p.category || '').trim();
  var status = String(p.status || 'ACTIVE').trim().toUpperCase();
  var dueDate = String(p.dueDate || '').trim();
  var note = String(p.note || '').trim();
  var requestId = String(p.requestId || '').trim();

  if (!title || title.length > 120) {
    throw new _AppErrorRec('INVALID_INPUT', '標題為必填（1～120 字）。');
  }
  if (!category || category.length > 60) {
    throw new _AppErrorRec('INVALID_INPUT', '分類組別為必填（1～60 字）。');
  }
  if (VALID_STATUSES_.indexOf(status) === -1) {
    throw new _AppErrorRec('INVALID_INPUT', '無效的狀態值：' + status);
  }
  if (dueDate && !YMD_REGEX_.test(dueDate)) {
    throw new _AppErrorRec('INVALID_INPUT', '到期日格式須為 YYYY-MM-DD。');
  }
  if (!requestId) {
    throw new _AppErrorRec('INVALID_INPUT', '缺少冪等識別碼 Request_ID。');
  }

  return this.store.withLock(function () {
    // Idempotency guard: if Request_ID already exists, return the existing record safely
    var existingRows = self.store.getAllRecords('Records');
    for (var i = 0; i < existingRows.length; i++) {
      if (String(existingRows[i].Request_ID || '') === requestId) {
        return {
          record: self._mapRow(existingRows[i]),
          idempotentHit: true,
        };
      }
    }

    var photoFileId = '';
    var photoUrl = '';
    if (p.photo && p.photo.base64Data) {
      if (!self.mediaStore) {
        throw new _AppErrorRec('WRITE_FAILED', '系統未掛載 Drive 媒體儲存模組。');
      }
      var savedMedia = self.mediaStore.saveBase64Image({
        base64Data: p.photo.base64Data,
        mimeType: p.photo.mimeType,
        fileName: p.photo.fileName || title,
      });
      photoFileId = savedMedia.fileId;
      photoUrl = savedMedia.webViewLink;
    }

    var now = _formatIsoRec();
    var recordId = _genRecId();
    var rowObj = {
      Record_ID: recordId,
      Title: title,
      Category: category,
      Status: status,
      Due_Date: dueDate,
      Note: note,
      Photo_File_ID: photoFileId,
      Photo_URL: photoUrl,
      Request_ID: requestId,
      Created_By: user.email,
      Created_By_Name: user.name,
      Created_At: now,
      Updated_At: now,
    };

    self.store.appendRecord('Records', rowObj);
    self.store.appendRecord('AuditLogs', {
      Audit_ID: _genAudId(),
      Timestamp: now,
      Action: 'CREATE_RECORD',
      Target_ID: recordId,
      Operator_Email: user.email,
      Operator_Name: user.name,
      Summary: '新增紀錄：' + title + (photoFileId ? '（含照片）' : ''),
      Request_ID: requestId,
    });

    return {
      record: self._mapRow(rowObj),
      idempotentHit: false,
    };
  });
};

RecordService.prototype.updateRecordStatus = function (payload, admin) {
  this._ensureNotMaintenance();
  var self = this;
  var p = payload || {};
  var recordId = String(p.recordId || '').trim();
  var nextStatus = String(p.status || '').trim().toUpperCase();
  var note = String(p.note || '').trim();

  if (!recordId) {
    throw new _AppErrorRec('INVALID_INPUT', '請提供紀錄編號。');
  }
  if (VALID_STATUSES_.indexOf(nextStatus) === -1) {
    throw new _AppErrorRec('INVALID_INPUT', '無效的目標狀態：' + nextStatus);
  }

  return this.store.withLock(function () {
    var rows = self.store.getAllRecords('Records');
    var target = null;
    for (var i = 0; i < rows.length; i++) {
      if (String(rows[i].Record_ID) === recordId) {
        target = rows[i];
        break;
      }
    }
    if (!target) {
      throw new _AppErrorRec('RECORD_NOT_FOUND', '找不到指定紀錄：' + recordId);
    }

    var prevStatus = String(target.Status || '');
    var now = _formatIsoRec();
    target.Status = nextStatus;
    target.Updated_At = now;
    if (note) {
      target.Note = note;
    }

    self.store.upsertByKey('Records', 'Record_ID', target);
    self.store.appendRecord('AuditLogs', {
      Audit_ID: _genAudId(),
      Timestamp: now,
      Action: 'UPDATE_STATUS',
      Target_ID: recordId,
      Operator_Email: admin.email,
      Operator_Name: admin.name,
      Summary: '狀態變更：' + prevStatus + ' -> ' + nextStatus + (note ? '（' + note + '）' : ''),
      Request_ID: String(p.requestId || ''),
    });

    return self._mapRow(target);
  });
};

RecordService.prototype.listAuditLogs = function (limit) {
  var max = Math.min(200, Math.max(1, parseInt(limit, 10) || 50));
  var rows = this.store.getAllRecords('AuditLogs');
  var out = [];
  for (var i = rows.length - 1; i >= 0 && out.length < max; i--) {
    out.push({
      auditId: String(rows[i].Audit_ID || ''),
      timestamp: String(rows[i].Timestamp || ''),
      action: String(rows[i].Action || ''),
      targetId: String(rows[i].Target_ID || ''),
      operatorEmail: String(rows[i].Operator_Email || ''),
      operatorName: String(rows[i].Operator_Name || ''),
      summary: String(rows[i].Summary || ''),
    });
  }
  return out;
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { RecordService: RecordService };
}
