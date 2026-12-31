/**
 * Demo Domain Service: Mobile Records + Segmented ScriptLock Reliability Engine (REL-001/002/003).
 *
 * Reliability Invariants (v1.3.5):
 * - Terminal states (COMPLETED / COMPENSATED / MANUAL_RECONCILE_REQUIRED) are NEVER re-leased.
 * - Strict 4-condition lease validation on state transitions:
 *   (1) expected prior status, (2) Lease_Owner === "${Request_ID}:${Fencing_Token}",
 *   (3) latest Fencing_Token, (4) now <= Lease_Expires_At (otherwise STALE_LEASE).
 * - Drive I/O runs OUTSIDE ScriptLock; UPLOAD_STARTED retries finding 0 files NEVER re-upload.
 * - AuditLogs deduplicated inside ScriptLock #3 via Audit_Event_ID = "${Request_ID}:${Action}".
 * - Fail-closed reconcileOrphanMedia() re-checks references before trashing and preserves ambiguous files.
 */

var _resRec = typeof require === 'function' ? require('../utils/Response.gs') : null;
var _idRec = typeof require === 'function' ? require('../utils/IDGenerator.gs') : null;
var _canRec = typeof require === 'function' ? require('../utils/CanonicalJson.gs') : null;
var _cfgRec = typeof require === 'function' ? require('../Config.gs') : null;

var _AppErrorRec = _resRec ? _resRec.AppError : AppError;
var _formatIsoRec = _idRec ? _idRec.formatTaipeiIso : formatTaipeiIso;
var _genRecId = _idRec ? _idRec.generateRecordId : generateRecordId;
var _genAudId = _idRec ? _idRec.generateAuditId : generateAuditId;
var _computeHashRec = _canRec ? _canRec.computeCanonicalPayloadHash : computeCanonicalPayloadHash_;
var _CFG_REC = _cfgRec ? _cfgRec.STARTER_CONFIG : STARTER_CONFIG;

var YMD_REGEX_ = /^\d{4}-\d{2}-\d{2}$/;
var VALID_STATUSES_ = ['ACTIVE', 'ALERT', 'ARCHIVED'];
var LEASE_TTL_MS_ = (_CFG_REC && _CFG_REC.LEASE_TTL_MS) || 90000;
var UNCONFIRMED_COOLDOWN_MS_ = 30000;

function RecordService(store, mediaStore, options) {
  this.store = store;
  this.mediaStore = mediaStore || null;
  var opts = options || {};
  this.clockFn = opts.clockFn || function () { return Date.now(); };
  this.leaseTtlMs = opts.leaseTtlMs || LEASE_TTL_MS_;
  this.unconfirmedCooldownMs = opts.unconfirmedCooldownMs || UNCONFIRMED_COOLDOWN_MS_;
}

RecordService.prototype._nowIso = function () {
  return _formatIsoRec(new Date(this.clockFn()));
};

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

RecordService.prototype._findTxnLog = function (requestId) {
  var rows = this.store.getAllRecords('TransactionLogs');
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i].Request_ID || '') === requestId) {
      return rows[i];
    }
  }
  return null;
};

RecordService.prototype._findRecordById = function (recordId) {
  var rows = this.store.getAllRecords('Records');
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i].Record_ID || '') === recordId) {
      return rows[i];
    }
  }
  return null;
};

RecordService.prototype._findRecordByRequestId = function (requestId) {
  var rows = this.store.getAllRecords('Records');
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i].Request_ID || '') === requestId) {
      return rows[i];
    }
  }
  return null;
};

RecordService.prototype._hasAuditEvent = function (auditEventId) {
  var logs = this.store.getAllRecords('AuditLogs');
  for (var i = 0; i < logs.length; i++) {
    if (String(logs[i].Audit_Event_ID || '') === auditEventId) {
      return true;
    }
  }
  return false;
};

/**
 * Strict 4-condition lease & fencing token verification (v1.3.5).
 */
RecordService.prototype._assertLeaseValid = function (txnRow, lease, allowedPriorStatuses) {
  if (!txnRow) {
    throw new _AppErrorRec('STALE_LEASE', '找不到交易租約紀錄。');
  }
  var curStatus = String(txnRow.Transaction_Status || '');
  if (allowedPriorStatuses && allowedPriorStatuses.indexOf(curStatus) === -1) {
    throw new _AppErrorRec('STALE_LEASE', '交易狀態已變更，拒絕舊執行者覆寫：' + curStatus);
  }
  var curOwner = String(txnRow.Lease_Owner || '');
  var curFencing = Number(txnRow.Fencing_Token || 0);
  var expiresAt = Number(txnRow.Lease_Expires_At || 0);
  var nowMs = this.clockFn();
  if (curOwner !== lease.owner || curFencing !== lease.fencingToken || nowMs > expiresAt) {
    throw new _AppErrorRec('STALE_LEASE', '交易租約已過期或已被新執行者重新認領，禁止推進狀態。');
  }
};

/**
 * ScriptLock #1: Acquire or resume a transaction lease; strictly enforces terminal states & Payload_Hash.
 */
RecordService.prototype._acquireTransactionLease = function (requestId, action, payloadHash, hasPhoto) {
  var self = this;
  return this.store.withLock(function () {
    var nowMs = self.clockFn();
    var existing = self._findTxnLog(requestId);
    if (existing) {
      // Cross-operation or payload mismatch -> immediate DUPLICATE_REQUEST
      if (String(existing.Payload_Hash || '') !== payloadHash || String(existing.Action || '') !== action) {
        throw new _AppErrorRec(
          'DUPLICATE_REQUEST',
          '相同 Request_ID 不可搭配不同操作或不同內容重複提交。'
        );
      }

      var st = String(existing.Transaction_Status || '');
      // Terminal states: NEVER re-lease, NEVER bump Fencing_Token
      if (st === 'COMPLETED') {
        var parsedResult = null;
        try { parsedResult = existing.Result_JSON ? JSON.parse(existing.Result_JSON) : null; } catch (e) {}
        return { terminal: true, status: 'COMPLETED', cachedResult: parsedResult, txn: existing };
      }
      if (st === 'COMPENSATED') {
        return { terminal: true, status: 'COMPENSATED', txn: existing };
      }
      if (st === 'MANUAL_RECONCILE_REQUIRED' || st === 'ORPHAN_CLEANUP_PENDING') {
        throw new _AppErrorRec(
          'WRITE_FAILED',
          '此筆交易處於人工對帳狀態（' + st + '），禁止自動重複執行。',
          { transactionStatus: st, requestId: requestId }
        );
      }

      // Non-terminal: check active lease
      var expiresAt = Number(existing.Lease_Expires_At || 0);
      if (nowMs <= expiresAt) {
        throw new _AppErrorRec('LOCK_TIMEOUT', '相同請求仍在處理中，請稍候再試。', {
          inProgress: true,
          requestId: requestId,
        });
      }

      // Expired lease -> re-claim with monotonically increasing Fencing_Token & deterministic Lease_Owner
      var nextFencing = Number(existing.Fencing_Token || 0) + 1;
      var nextOwner = requestId + ':' + nextFencing;
      var nextExpires = nowMs + self.leaseTtlMs;
      existing.Fencing_Token = nextFencing;
      existing.Lease_Owner = nextOwner;
      existing.Lease_Expires_At = nextExpires;
      existing.Retry_Count = Number(existing.Retry_Count || 0) + 1;
      existing.Updated_At = self._nowIso();
      self.store.upsertByKey('TransactionLogs', 'Request_ID', existing);
      return {
        terminal: false,
        resumed: true,
        txn: existing,
        lease: { owner: nextOwner, fencingToken: nextFencing, expiresAt: nextExpires },
      };
    }

    // Fresh transaction: MUST persist PENDING + Audit_Status=PENDING before any Drive side effect
    var initialOwner = requestId + ':1';
    var initialExpires = nowMs + self.leaseTtlMs;
    var fresh = {
      Request_ID: requestId,
      Action: action,
      Payload_Hash: payloadHash,
      Transaction_Status: 'PENDING',
      Audit_Status: 'PENDING',
      Lease_Owner: initialOwner,
      Lease_Expires_At: initialExpires,
      Fencing_Token: 1,
      Target_ID: '',
      Photo_File_ID: '',
      Retry_Count: 0,
      Last_Error: '',
      Result_JSON: '',
      Updated_At: self._nowIso(),
    };
    self.store.appendRecord('TransactionLogs', fresh);

    if (hasPhoto) {
      fresh.Transaction_Status = 'UPLOAD_STARTED';
      fresh.Updated_At = self._nowIso();
      self.store.upsertByKey('TransactionLogs', 'Request_ID', fresh);
    }

    return {
      terminal: false,
      resumed: false,
      txn: fresh,
      lease: { owner: initialOwner, fencingToken: 1, expiresAt: initialExpires },
    };
  });
};

/**
 * ScriptLock #3: Atomic Audit_Event_ID deduplication + COMPLETED transition.
 */
RecordService.prototype._commitAuditAndComplete = function (requestId, lease, auditEntry, resultObj) {
  var self = this;
  return this.store.withLock(function () {
    var txn = self._findTxnLog(requestId);
    self._assertLeaseValid(txn, lease, ['RECORD_WRITTEN']);

    var eventId = requestId + ':' + auditEntry.Action;
    if (!self._hasAuditEvent(eventId)) {
      self.store.appendRecord('AuditLogs', {
        Audit_ID: _genAudId(new Date(self.clockFn())),
        Audit_Event_ID: eventId,
        Timestamp: self._nowIso(),
        Action: auditEntry.Action,
        Target_ID: auditEntry.Target_ID,
        Operator_Email: auditEntry.Operator_Email,
        Operator_Name: auditEntry.Operator_Name,
        Summary: auditEntry.Summary,
        Before_Summary: auditEntry.Before_Summary || '',
        After_Summary: auditEntry.After_Summary || '',
        Result: auditEntry.Result || 'SUCCESS',
        Error_Code: auditEntry.Error_Code || '',
        Request_ID: requestId,
      });
    }

    txn.Transaction_Status = 'COMPLETED';
    txn.Audit_Status = 'COMPLETED';
    txn.Last_Error = '';
    txn.Result_JSON = JSON.stringify(resultObj);
    txn.Updated_At = self._nowIso();
    self.store.upsertByKey('TransactionLogs', 'Request_ID', txn);
    return resultObj;
  });
};

RecordService.prototype.canReadRecord = function (user, record) {
  if (!user || typeof user !== 'object' || !record || typeof record !== 'object') {
    return false;
  }
  var userStatus = String(user.status || '').trim().toUpperCase();
  var userRole = String(user.role || '').trim().toUpperCase();
  var userEmail = String(user.email || '').trim().toLowerCase();
  if (userStatus !== 'ACTIVE' || !userEmail) return false;
  if (userRole !== 'USER' && userRole !== 'ADMIN') return false;

  var recStatus = String(record.Status !== undefined ? record.Status : record.status || '')
    .trim()
    .toUpperCase();
  if (recStatus === 'ACTIVE' || recStatus === 'ALERT') return true;
  if (recStatus === 'ARCHIVED') {
    if (userRole === 'ADMIN') return true;
    var createdBy = String(
      record.Created_By !== undefined ? record.Created_By : record.createdBy || ''
    )
      .trim()
      .toLowerCase();
    return Boolean(createdBy) && createdBy === userEmail;
  }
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
  if (!id) throw new _AppErrorRec('INVALID_INPUT', '請提供紀錄編號。');
  var foundRow = this._findRecordById(id);
  var found = foundRow ? this._mapRow(foundRow) : null;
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
  return { record: found, auditLogs: related };
};

RecordService.prototype.getRecordPhotoDataUrl = function (recordId, user) {
  var id = String(recordId || '').trim();
  if (!id) throw new _AppErrorRec('INVALID_INPUT', '請提供紀錄編號。');
  if (!this.mediaStore) throw new _AppErrorRec('WRITE_FAILED', '系統未掛載 Drive 媒體儲存模組。');
  var foundRow = this._findRecordById(id);
  var found = foundRow ? this._mapRow(foundRow) : null;
  if (!found || !this.canReadRecord(user, found)) {
    throw new _AppErrorRec('ACCESS_DENIED', '無權限讀取此照片或紀錄不存在。');
  }
  if (!found.photoFileId) throw new _AppErrorRec('MEDIA_NOT_FOUND', '此紀錄未附帶照片。');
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
  var hasPhoto = Boolean(p.photo && p.photo.base64Data);

  if (!title || title.length > 120) throw new _AppErrorRec('INVALID_INPUT', '標題為必填（1～120 字）。');
  if (!category || category.length > 60) throw new _AppErrorRec('INVALID_INPUT', '分類組別為必填（1～60 字）。');
  if (VALID_STATUSES_.indexOf(status) === -1) throw new _AppErrorRec('INVALID_INPUT', '無效的狀態值：' + status);
  if (dueDate && !YMD_REGEX_.test(dueDate)) throw new _AppErrorRec('INVALID_INPUT', '到期日格式須為 YYYY-MM-DD。');
  if (!requestId) throw new _AppErrorRec('INVALID_INPUT', '缺少冪等識別碼 Request_ID。');
  if (hasPhoto && !this.mediaStore) throw new _AppErrorRec('WRITE_FAILED', '系統未掛載 Drive 媒體儲存模組。');

  var hashInfo = _computeHashRec('CREATE_RECORD', p);

  // ScriptLock #1: Check terminal state / payload hash / acquire or recover lease
  var acquired = this._acquireTransactionLease(requestId, 'CREATE_RECORD', hashInfo.hash, hasPhoto);
  if (acquired.terminal) {
    if (acquired.status === 'COMPLETED') {
      var rec = (acquired.cachedResult && acquired.cachedResult.record) ||
        (this._findRecordByRequestId(requestId) ? this._mapRow(this._findRecordByRequestId(requestId)) : null);
      return { record: rec, idempotentHit: true };
    }
    throw new _AppErrorRec('WRITE_FAILED', '此筆交易先前已失敗並完成補償，請使用新 Request_ID 重新送出。', {
      compensated: true,
    });
  }

  var lease = acquired.lease;
  var txn = acquired.txn;
  var curStatus = String(txn.Transaction_Status || '');
  var photoFileId = String(txn.Photo_File_ID || '');
  var photoUrl = '';

  // Lock-free Zone: Drive I/O (NEVER runs inside ScriptLock)
  if (hasPhoto && (curStatus === 'UPLOAD_STARTED' || curStatus === 'UPLOAD_UNCONFIRMED')) {
    if (!acquired.resumed) {
      // Fresh upload: only allowed when transitioning from PENDING -> UPLOAD_STARTED on initial claim
      var savedMedia = this.mediaStore.saveBase64Image({
        base64Data: p.photo.base64Data,
        mimeType: p.photo.mimeType,
        fileName: p.photo.fileName || title,
        requestId: requestId,
      });
      photoFileId = savedMedia.fileId;
      photoUrl = savedMedia.webViewLink;
    } else {
      // Resumed UPLOAD_STARTED / UPLOAD_UNCONFIRMED: search by full Request_ID, NEVER auto-reupload on 0 results
      var matches = this.mediaStore.findFilesByRequestId
        ? this.mediaStore.findFilesByRequestId(requestId)
        : [];
      if (matches.length === 1) {
        photoFileId = matches[0].fileId;
        photoUrl = matches[0].webViewLink || '';
      } else if (matches.length === 0) {
        var nextStatus = curStatus === 'UPLOAD_UNCONFIRMED' && Number(txn.Retry_Count || 0) >= 2
          ? 'MANUAL_RECONCILE_REQUIRED'
          : 'UPLOAD_UNCONFIRMED';
        this.store.withLock(function () {
          var liveTxn = self._findTxnLog(requestId);
          self._assertLeaseValid(liveTxn, lease, ['UPLOAD_STARTED', 'UPLOAD_UNCONFIRMED']);
          liveTxn.Transaction_Status = nextStatus;
          liveTxn.Last_Error = 'Drive 搜尋尚未找到對應檔案，禁止自動重複上傳';
          liveTxn.Updated_At = self._nowIso();
          self.store.upsertByKey('TransactionLogs', 'Request_ID', liveTxn);
        });
        throw new _AppErrorRec(
          'WRITE_FAILED',
          nextStatus === 'MANUAL_RECONCILE_REQUIRED'
            ? '無法確認照片上傳狀態，已轉人工對帳（禁止重複上傳）。'
            : '照片上傳狀態待確認中，請稍候重試（不重複上傳）。',
          { transactionStatus: nextStatus }
        );
      } else {
        this.store.withLock(function () {
          var liveTxn = self._findTxnLog(requestId);
          self._assertLeaseValid(liveTxn, lease, ['UPLOAD_STARTED', 'UPLOAD_UNCONFIRMED']);
          liveTxn.Transaction_Status = 'MANUAL_RECONCILE_REQUIRED';
          liveTxn.Last_Error = '同一 Request_ID 搜尋到多筆 Drive 檔案（' + matches.length + ' 筆），保留檔案交人工對帳';
          liveTxn.Updated_At = self._nowIso();
          self.store.upsertByKey('TransactionLogs', 'Request_ID', liveTxn);
        });
        throw new _AppErrorRec('WRITE_FAILED', '偵測到多筆同 Request_ID 檔案，已保留檔案並轉人工對帳。', {
          transactionStatus: 'MANUAL_RECONCILE_REQUIRED',
        });
      }
    }
  }

  // ScriptLock #2: Advance MEDIA_SAVED -> write Records -> advance RECORD_WRITTEN
  var recordObj = null;
  if (curStatus !== 'RECORD_WRITTEN') {
    try {
      recordObj = this.store.withLock(function () {
        var liveTxn = self._findTxnLog(requestId);
        self._assertLeaseValid(liveTxn, lease, ['PENDING', 'UPLOAD_STARTED', 'UPLOAD_UNCONFIRMED', 'MEDIA_SAVED']);

        if (photoFileId && liveTxn.Transaction_Status !== 'MEDIA_SAVED') {
          liveTxn.Transaction_Status = 'MEDIA_SAVED';
          liveTxn.Photo_File_ID = photoFileId;
          liveTxn.Updated_At = self._nowIso();
          self.store.upsertByKey('TransactionLogs', 'Request_ID', liveTxn);
        }

        // Guard against duplicate Records row on partial retry
        var existingRec = self._findRecordByRequestId(requestId);
        var mappedRec;
        if (existingRec) {
          mappedRec = self._mapRow(existingRec);
        } else {
          var now = self._nowIso();
          var recordId = _genRecId(new Date(self.clockFn()));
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
          mappedRec = self._mapRow(rowObj);
        }

        liveTxn.Transaction_Status = 'RECORD_WRITTEN';
        liveTxn.Target_ID = mappedRec.recordId;
        liveTxn.Photo_File_ID = photoFileId;
        liveTxn.Updated_At = self._nowIso();
        self.store.upsertByKey('TransactionLogs', 'Request_ID', liveTxn);
        return mappedRec;
      });
    } catch (writeErr) {
      // Compensate Drive photo inside isolated try/catch; NEVER mask original writeErr
      if (photoFileId && !(writeErr && writeErr.code === 'STALE_LEASE')) {
        var compStatus = 'COMPENSATED';
        var compNote = String((writeErr && writeErr.message) || 'Records 寫入失敗');
        try {
          if (this.mediaStore && this.mediaStore.trashFile) {
            this.mediaStore.trashFile(photoFileId);
          } else {
            compStatus = 'ORPHAN_CLEANUP_PENDING';
          }
        } catch (trashErr) {
          compStatus = 'ORPHAN_CLEANUP_PENDING';
          compNote += '；補償刪除失敗：' + String((trashErr && trashErr.message) || '');
        }
        try {
          this.store.withLock(function () {
            var liveTxn = self._findTxnLog(requestId);
            if (liveTxn && liveTxn.Lease_Owner === lease.owner && Number(liveTxn.Fencing_Token) === lease.fencingToken) {
              liveTxn.Transaction_Status = compStatus;
              liveTxn.Photo_File_ID = photoFileId;
              liveTxn.Last_Error = compNote;
              liveTxn.Updated_At = self._nowIso();
              self.store.upsertByKey('TransactionLogs', 'Request_ID', liveTxn);
            }
          });
        } catch (e) {}
      }
      throw writeErr;
    }
  } else {
    var existingRow = this._findRecordByRequestId(requestId);
    recordObj = existingRow ? this._mapRow(existingRow) : null;
  }

  // ScriptLock #3: Atomic Audit_Event_ID deduplication + COMPLETED
  var finalRes = { record: recordObj, idempotentHit: false };
  this._commitAuditAndComplete(
    requestId,
    lease,
    {
      Action: 'CREATE_RECORD',
      Target_ID: recordObj ? recordObj.recordId : '',
      Operator_Email: user.email,
      Operator_Name: user.name,
      Summary: '新增紀錄：' + title + (photoFileId ? '（含照片）' : ''),
      Before_Summary: '',
      After_Summary: 'Status=' + status + (photoFileId ? ',Photo=' + photoFileId : ''),
      Result: 'SUCCESS',
      Error_Code: '',
    },
    finalRes
  );
  return finalRes;
};

RecordService.prototype.updateRecordStatus = function (payload, admin) {
  this._ensureNotMaintenance();
  var self = this;
  var p = payload || {};
  var recordId = String(p.recordId || '').trim();
  var nextStatus = String(p.status || '').trim().toUpperCase();
  var note = String(p.note || '').trim();
  var requestId = String(p.requestId || '').trim();

  if (!recordId) throw new _AppErrorRec('INVALID_INPUT', '請提供紀錄編號。');
  if (VALID_STATUSES_.indexOf(nextStatus) === -1) throw new _AppErrorRec('INVALID_INPUT', '無效的目標狀態：' + nextStatus);
  if (!requestId) throw new _AppErrorRec('INVALID_INPUT', '缺少冪等識別碼 Request_ID。');

  var hashInfo = _computeHashRec('UPDATE_STATUS', p);
  var acquired = this._acquireTransactionLease(requestId, 'UPDATE_STATUS', hashInfo.hash, false);
  if (acquired.terminal && acquired.status === 'COMPLETED') {
    var cachedRec = acquired.cachedResult || (this._findRecordById(recordId) ? this._mapRow(this._findRecordById(recordId)) : null);
    return cachedRec;
  }

  var lease = acquired.lease;
  var prevStatus = '';
  var updatedMapped = this.store.withLock(function () {
    var liveTxn = self._findTxnLog(requestId);
    self._assertLeaseValid(liveTxn, lease, ['PENDING', 'RECORD_WRITTEN']);
    var target = self._findRecordById(recordId);
    if (!target) throw new _AppErrorRec('RECORD_NOT_FOUND', '找不到指定紀錄：' + recordId);

    prevStatus = String(target.Status || '');
    if (liveTxn.Transaction_Status !== 'RECORD_WRITTEN') {
      target.Status = nextStatus;
      target.Updated_At = self._nowIso();
      if (note) target.Note = note;
      self.store.upsertByKey('Records', 'Record_ID', target);

      liveTxn.Transaction_Status = 'RECORD_WRITTEN';
      liveTxn.Target_ID = recordId;
      liveTxn.Updated_At = self._nowIso();
      self.store.upsertByKey('TransactionLogs', 'Request_ID', liveTxn);
    }
    return self._mapRow(target);
  });

  this._commitAuditAndComplete(
    requestId,
    lease,
    {
      Action: 'UPDATE_STATUS',
      Target_ID: recordId,
      Operator_Email: admin.email,
      Operator_Name: admin.name,
      Summary: '狀態變更：' + prevStatus + ' -> ' + nextStatus + (note ? '（' + note + '）' : ''),
      Before_Summary: 'Status=' + prevStatus,
      After_Summary: 'Status=' + nextStatus,
      Result: 'SUCCESS',
      Error_Code: '',
    },
    updatedMapped
  );
  return updatedMapped;
};

RecordService.prototype.listAuditLogs = function (limit) {
  var max = Math.min(200, Math.max(1, parseInt(limit, 10) || 50));
  var rows = this.store.getAllRecords('AuditLogs');
  var out = [];
  for (var i = rows.length - 1; i >= 0 && out.length < max; i--) {
    out.push({
      auditId: String(rows[i].Audit_ID || ''),
      auditEventId: String(rows[i].Audit_Event_ID || ''),
      timestamp: String(rows[i].Timestamp || ''),
      action: String(rows[i].Action || ''),
      targetId: String(rows[i].Target_ID || ''),
      operatorEmail: String(rows[i].Operator_Email || ''),
      operatorName: String(rows[i].Operator_Name || ''),
      summary: String(rows[i].Summary || ''),
      result: String(rows[i].Result || 'SUCCESS'),
    });
  }
  return out;
};

/**
 * Fail-closed orphan media reconciliation (REL-001, v1.3.5):
 * 1) Never modifies Drive in dryRun mode.
 * 2) Never flags files referenced by Records or active/non-terminal TransactionLogs.
 * 3) Re-checks references immediately before trashing to avoid TOCTOU races.
 * 4) Preserves any file with uncertain age/ownership (fail-closed).
 */
RecordService.prototype.reconcileOrphanMedia = function (options) {
  var opts = options || {};
  var dryRun = opts.dryRun !== false; // Default safe dryRun=true
  var minAgeHours = typeof opts.minAgeHours === 'number' && opts.minAgeHours >= 0 ? opts.minAgeHours : 24;
  var cutoffMs = this.clockFn() - minAgeHours * 3600 * 1000;

  if (!this.mediaStore || !this.mediaStore.listMediaFolderFiles) {
    throw new _AppErrorRec('WRITE_FAILED', '媒體模組不支援資料夾清單掃描。');
  }

  var buildReferencedSets = function (store) {
    var recIds = {};
    var recs = store.getAllRecords('Records');
    for (var i = 0; i < recs.length; i++) {
      var fid = String(recs[i].Photo_File_ID || '').trim();
      if (fid) recIds[fid] = true;
    }
    var activeTxnIds = {};
    var txns = store.getAllRecords('TransactionLogs');
    for (var j = 0; j < txns.length; j++) {
      var st = String(txns[j].Transaction_Status || '');
      var tfid = String(txns[j].Photo_File_ID || '').trim();
      if (tfid && st !== 'COMPENSATED' && st !== 'ORPHAN_CLEANUP_PENDING') {
        activeTxnIds[tfid] = true;
      }
    }
    return { recIds: recIds, activeTxnIds: activeTxnIds };
  };

  var files = this.mediaStore.listMediaFolderFiles();
  var refs = buildReferencedSets(this.store);
  var candidates = [];
  var preserved = [];
  var cleaned = [];
  var failed = [];

  for (var i = 0; i < files.length; i++) {
    var f = files[i];
    if (!f || !f.fileId || !f.createdAtMs || f.createdAtMs > cutoffMs) {
      // Fail-closed: missing timestamp or younger than minAgeHours -> preserve
      preserved.push({ fileId: f && f.fileId, reason: 'TOO_NEW_OR_UNKNOWN_AGE' });
      continue;
    }
    if (refs.recIds[f.fileId] || refs.activeTxnIds[f.fileId]) {
      preserved.push({ fileId: f.fileId, reason: 'REFERENCED' });
      continue;
    }
    candidates.push(f);
  }

  if (!dryRun) {
    for (var c = 0; c < candidates.length; c++) {
      var cand = candidates[c];
      // Mandatory second reference re-check immediately prior to trashing (anti-TOCTOU)
      var latestRefs = buildReferencedSets(this.store);
      if (latestRefs.recIds[cand.fileId] || latestRefs.activeTxnIds[cand.fileId]) {
        preserved.push({ fileId: cand.fileId, reason: 'BOUND_DURING_RECHECK' });
        continue;
      }
      try {
        this.mediaStore.trashFile(cand.fileId);
        cleaned.push(cand.fileId);
      } catch (e) {
        failed.push({ fileId: cand.fileId, error: String((e && e.message) || 'TRASH_FAILED') });
      }
    }
  }

  return {
    dryRun: dryRun,
    scannedCount: files.length,
    candidateCount: candidates.length,
    candidates: candidates.map(function (x) { return x.fileId; }),
    cleaned: cleaned,
    failed: failed,
    preservedCount: preserved.length,
  };
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { RecordService: RecordService };
}
