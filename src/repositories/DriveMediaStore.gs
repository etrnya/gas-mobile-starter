/**
 * Google Drive Media Storage Adapter (Reusable Photo Upload & Safe Preview Building Block).
 *
 * Key Design:
 * - Validates MIME whitelist (JPEG/PNG/WEBP) & byte size limit before touching DriveApp.
 * - Auto-creates & caches MEDIA_FOLDER_ID in Settings if not configured.
 * - Returns Base64 Data URL via getImageDataUrl(fileId) so mobile Web Apps can display
 *   private Drive photos reliably without third-party cookie or public-sharing pitfalls.
 */

var _cfgMedia = typeof require === 'function' ? require('../Config.gs') : null;
var _resMedia = typeof require === 'function' ? require('../utils/Response.gs') : null;
var _CFG_MEDIA = _cfgMedia ? _cfgMedia.STARTER_CONFIG : STARTER_CONFIG;
var _AppErrorMedia = _resMedia ? _resMedia.AppError : AppError;

var SAFE_FILE_ID_REGEX_ = /^[A-Za-z0-9_-]{8,128}$/;

function sanitizeFileName_(name, mimeType) {
  var extMap = {
    'image/jpeg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp',
  };
  var ext = extMap[mimeType] || '.jpg';
  var base = String(name || 'photo')
    .replace(/\.[^.]+$/, '')
    .replace(/[^A-Za-z0-9_\u4e00-\u9fff-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60);
  if (!base) base = 'photo';
  return base + '_' + Date.now() + ext;
}

function validateImagePayload(payload) {
  if (!payload || typeof payload !== 'object') {
    throw new _AppErrorMedia('INVALID_MEDIA', '缺少照片上傳內容。');
  }
  var mimeType = String(payload.mimeType || '').trim().toLowerCase();
  if (_CFG_MEDIA.ALLOWED_MEDIA_MIMES.indexOf(mimeType) === -1) {
    throw new _AppErrorMedia(
      'INVALID_MEDIA',
      '僅支援 JPG / PNG / WEBP 圖片格式。'
    );
  }
  var raw = String(payload.base64Data || '').trim();
  // Strip optional data URL prefix (data:image/jpeg;base64,...)
  var commaIdx = raw.indexOf(',');
  if (raw.indexOf('data:') === 0 && commaIdx > 0) {
    raw = raw.slice(commaIdx + 1);
  }
  raw = raw.replace(/\s+/g, '');
  if (!raw || !/^[A-Za-z0-9+/=]+$/.test(raw)) {
    throw new _AppErrorMedia('INVALID_MEDIA', '圖片編碼格式無效。');
  }
  var padding = raw.endsWith('==') ? 2 : raw.endsWith('=') ? 1 : 0;
  var approxBytes = Math.floor((raw.length * 3) / 4) - padding;
  if (approxBytes <= 0) {
    throw new _AppErrorMedia('INVALID_MEDIA', '圖片檔案為空。');
  }
  if (approxBytes > _CFG_MEDIA.MAX_MEDIA_BYTES) {
    throw new _AppErrorMedia(
      'INVALID_MEDIA',
      '圖片大小超過上限（最大 ' + Math.round(_CFG_MEDIA.MAX_MEDIA_BYTES / (1024 * 1024)) + ' MB）。'
    );
  }
  return {
    mimeType: mimeType,
    cleanBase64: raw,
    sizeBytes: approxBytes,
    safeFileName: sanitizeFileName_(payload.fileName, mimeType),
  };
}

function DriveMediaStore(store) {
  this.store = store;
}

DriveMediaStore.prototype._getOrCreateFolder = function () {
  var folderId = String(this.store.getSetting('MEDIA_FOLDER_ID', '') || '').trim();
  if (folderId) {
    try {
      return DriveApp.getFolderById(folderId);
    } catch (e) {
      // Fall through to auto-create if configured folder was deleted or inaccessible
    }
  }
  var folderName = _CFG_MEDIA.DEFAULT_MEDIA_FOLDER_NAME;
  var it = DriveApp.getFoldersByName(folderName);
  var folder = it.hasNext() ? it.next() : DriveApp.createFolder(folderName);
  this.store.setSetting(
    'MEDIA_FOLDER_ID',
    folder.getId(),
    'Google Drive 照片資料夾 ID（自動建立）'
  );
  return folder;
};

function sanitizeMediaNameWithReq_(name, mimeType, requestId) {
  var extMap = {
    'image/jpeg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp',
  };
  var ext = extMap[mimeType] || '.jpg';
  var base = String(name || 'photo')
    .replace(/\.[^.]+$/, '')
    .replace(/[^A-Za-z0-9_\u4e00-\u9fff-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  if (!base) base = 'photo';
  var reqTag = requestId
    ? '_req_' + String(requestId).replace(/[^A-Za-z0-9_-]+/g, '')
    : '';
  return base + reqTag + '_' + Date.now() + ext;
}

DriveMediaStore.prototype.saveBase64Image = function (payload) {
  var validated = validateImagePayload(payload);
  var reqId = String((payload && payload.requestId) || '').trim();
  var finalName = reqId
    ? sanitizeMediaNameWithReq_(payload.fileName, validated.mimeType, reqId)
    : validated.safeFileName;
  var bytes = Utilities.base64Decode(validated.cleanBase64);
  var blob = Utilities.newBlob(bytes, validated.mimeType, finalName);
  var folder = this._getOrCreateFolder();
  var file = folder.createFile(blob);
  // REL-001: Tag full Request_ID in description (note: createFile + setDescription is non-atomic)
  if (reqId && file.setDescription) {
    file.setDescription('gas_starter_req:' + reqId);
  }
  return {
    fileId: file.getId(),
    fileName: file.getName(),
    mimeType: validated.mimeType,
    sizeBytes: validated.sizeBytes,
    webViewLink: file.getUrl(),
  };
};

DriveMediaStore.prototype.findFilesByRequestId = function (requestId) {
  var reqId = String(requestId || '').trim();
  var expectedFolderId = String(this.store.getSetting('MEDIA_FOLDER_ID', '') || '').trim();
  if (!reqId || !expectedFolderId) return [];
  var folder = DriveApp.getFolderById(expectedFolderId);
  var it = folder.getFiles();
  var marker = 'gas_starter_req:' + reqId;
  var nameTag = '_req_' + reqId.replace(/[^A-Za-z0-9_-]+/g, '');
  var matches = [];
  while (it.hasNext()) {
    var f = it.next();
    if (f.isTrashed && f.isTrashed()) continue;
    var desc = String((f.getDescription && f.getDescription()) || '');
    var fname = String(f.getName() || '');
    if (desc === marker || fname.indexOf(nameTag) !== -1) {
      matches.push({
        fileId: f.getId(),
        fileName: fname,
        webViewLink: f.getUrl(),
      });
    }
  }
  return matches;
};

DriveMediaStore.prototype.trashFile = function (fileId) {
  var id = String(fileId || '').trim();
  var expectedFolderId = String(this.store.getSetting('MEDIA_FOLDER_ID', '') || '').trim();
  if (!expectedFolderId || !SAFE_FILE_ID_REGEX_.test(id)) {
    throw new _AppErrorMedia('MEDIA_NOT_FOUND', '無法清理指定照片。');
  }
  var file = DriveApp.getFileById(id);
  if (!this._isFileInMediaFolder(file, expectedFolderId)) {
    throw new _AppErrorMedia('ACCESS_DENIED', '拒絕刪除媒體資料夾以外之檔案。');
  }
  file.setTrashed(true);
  return { fileId: id, trashed: true };
};

DriveMediaStore.prototype.listMediaFolderFiles = function () {
  var expectedFolderId = String(this.store.getSetting('MEDIA_FOLDER_ID', '') || '').trim();
  if (!expectedFolderId) return [];
  var folder = DriveApp.getFolderById(expectedFolderId);
  var it = folder.getFiles();
  var out = [];
  while (it.hasNext()) {
    var f = it.next();
    if (f.isTrashed && f.isTrashed()) continue;
    out.push({
      fileId: f.getId(),
      fileName: f.getName(),
      createdAtMs: f.getDateCreated ? f.getDateCreated().getTime() : 0,
      description: String((f.getDescription && f.getDescription()) || ''),
    });
  }
  return out;
};

DriveMediaStore.prototype._isFileInMediaFolder = function (file, expectedFolderId) {
  if (!expectedFolderId || !file || !file.getParents) return false;
  var parents = file.getParents();
  while (parents.hasNext()) {
    if (String(parents.next().getId()) === String(expectedFolderId)) {
      return true;
    }
  }
  return false;
};

DriveMediaStore.prototype.getImageDataUrl = function (fileId) {
  var id = String(fileId || '').trim();
  var expectedFolderId = String(this.store.getSetting('MEDIA_FOLDER_ID', '') || '').trim();
  // Fail-closed: require configured MEDIA_FOLDER_ID & valid fileId format
  if (!expectedFolderId || !SAFE_FILE_ID_REGEX_.test(id)) {
    throw new _AppErrorMedia('MEDIA_NOT_FOUND', '無法讀取指定照片。');
  }
  try {
    var file = DriveApp.getFileById(id);
    if (file.isTrashed && file.isTrashed()) {
      throw new _AppErrorMedia('MEDIA_NOT_FOUND', '無法讀取指定照片。');
    }
    // SEC-002: Enforce parent folder ownership to prevent arbitrary Drive IDOR
    if (!this._isFileInMediaFolder(file, expectedFolderId)) {
      throw new _AppErrorMedia('MEDIA_NOT_FOUND', '無法讀取指定照片。');
    }
    var blob = file.getBlob();
    var mime = blob.getContentType() || 'image/jpeg';
    var b64 = Utilities.base64Encode(blob.getBytes());
    return {
      fileId: id,
      fileName: file.getName(),
      mimeType: mime,
      dataUrl: 'data:' + mime + ';base64,' + b64,
    };
  } catch (e) {
    if (e && e.name === 'AppError') throw e;
    throw new _AppErrorMedia('MEDIA_NOT_FOUND', '無法讀取指定照片。');
  }
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    DriveMediaStore: DriveMediaStore,
    validateImagePayload: validateImagePayload,
  };
}
