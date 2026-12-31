const { validateImagePayload } = require('../../src/repositories/DriveMediaStore.gs');
const { AppError } = require('../../src/utils/Response.gs');

class MockMediaStore {
  constructor(expectedFolderId = 'mock_media_folder_001', clockFn = () => Date.now()) {
    this.files = new Map();
    this.seq = 1;
    this.expectedFolderId = expectedFolderId;
    this.clockFn = clockFn;
    this.failNextSaveCount = 0;
    this.failNextTrashCount = 0;
    this.simulateSearchIndexDelay = false;
    this.saveCallCount = 0;
    this.onBeforeTrashHook = null;
  }

  saveBase64Image(payload) {
    this.saveCallCount += 1;
    if (this.failNextSaveCount > 0) {
      this.failNextSaveCount--;
      throw new AppError('WRITE_FAILED', 'Injected Drive save failure');
    }
    const validated = validateImagePayload(payload);
    const fileId = 'mock_drive_file_' + String(this.seq++).padStart(4, '0');
    const reqId = String((payload && payload.requestId) || '').trim();
    const saved = {
      fileId,
      fileName: reqId ? `${validated.safeFileName}_req_${reqId}` : validated.safeFileName,
      mimeType: validated.mimeType,
      sizeBytes: validated.sizeBytes,
      base64: validated.cleanBase64,
      folderId: this.expectedFolderId,
      description: reqId ? 'gas_starter_req:' + reqId : '',
      createdAtMs: this.clockFn(),
      trashed: false,
      webViewLink: 'https://drive.google.com/file/d/' + fileId + '/view',
    };
    this.files.set(fileId, saved);
    return {
      fileId: saved.fileId,
      fileName: saved.fileName,
      mimeType: saved.mimeType,
      sizeBytes: saved.sizeBytes,
      webViewLink: saved.webViewLink,
    };
  }

  seedExternalFile({
    fileId,
    folderId = 'other_private_folder',
    mimeType = 'image/jpeg',
    base64 = 'AAAA',
    description = '',
    createdAtMs = 0,
    fileName = 'secret.jpg',
  }) {
    this.files.set(fileId, {
      fileId,
      fileName,
      mimeType,
      sizeBytes: 3,
      base64,
      folderId,
      description,
      createdAtMs,
      trashed: false,
      webViewLink: 'https://drive.google.com/file/d/' + fileId + '/view',
    });
  }

  findFilesByRequestId(requestId) {
    if (this.simulateSearchIndexDelay) return [];
    const reqId = String(requestId || '').trim();
    const marker = 'gas_starter_req:' + reqId;
    const nameTag = '_req_' + reqId;
    const out = [];
    for (const f of this.files.values()) {
      if (f.trashed || f.folderId !== this.expectedFolderId) continue;
      if (f.description === marker || String(f.fileName).includes(nameTag)) {
        out.push({ fileId: f.fileId, fileName: f.fileName, webViewLink: f.webViewLink });
      }
    }
    return out;
  }

  trashFile(fileId) {
    if (this.onBeforeTrashHook) {
      this.onBeforeTrashHook(fileId);
    }
    if (this.failNextTrashCount > 0) {
      this.failNextTrashCount--;
      throw new AppError('WRITE_FAILED', 'Injected Drive trash failure');
    }
    const found = this.files.get(String(fileId || ''));
    if (!found || found.folderId !== this.expectedFolderId) {
      throw new AppError('MEDIA_NOT_FOUND', 'Cannot trash file');
    }
    found.trashed = true;
    return { fileId: found.fileId, trashed: true };
  }

  listMediaFolderFiles() {
    const out = [];
    for (const f of this.files.values()) {
      if (f.trashed || f.folderId !== this.expectedFolderId) continue;
      out.push({
        fileId: f.fileId,
        fileName: f.fileName,
        createdAtMs: f.createdAtMs,
        description: f.description,
      });
    }
    return out;
  }

  getImageDataUrl(fileId) {
    const found = this.files.get(String(fileId || ''));
    if (!found || found.trashed || !this.expectedFolderId || found.folderId !== this.expectedFolderId) {
      throw new AppError('MEDIA_NOT_FOUND', '無法讀取指定照片。');
    }
    return {
      fileId: found.fileId,
      fileName: found.fileName,
      mimeType: found.mimeType,
      dataUrl: 'data:' + found.mimeType + ';base64,' + found.base64,
    };
  }
}

module.exports = { MockMediaStore };
