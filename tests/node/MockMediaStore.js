const { validateImagePayload } = require('../../src/repositories/DriveMediaStore.gs');
const { AppError } = require('../../src/utils/Response.gs');

class MockMediaStore {
  constructor(expectedFolderId = 'mock_media_folder_001') {
    this.files = new Map();
    this.seq = 1;
    this.expectedFolderId = expectedFolderId;
  }

  saveBase64Image(payload) {
    const validated = validateImagePayload(payload);
    const fileId = 'mock_drive_file_' + String(this.seq++).padStart(4, '0');
    const saved = {
      fileId,
      fileName: validated.safeFileName,
      mimeType: validated.mimeType,
      sizeBytes: validated.sizeBytes,
      base64: validated.cleanBase64,
      folderId: this.expectedFolderId,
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

  seedExternalFile({ fileId, folderId = 'other_private_folder', mimeType = 'image/jpeg', base64 = 'AAAA' }) {
    this.files.set(fileId, {
      fileId,
      fileName: 'secret.jpg',
      mimeType,
      sizeBytes: 3,
      base64,
      folderId,
      webViewLink: 'https://drive.google.com/file/d/' + fileId + '/view',
    });
  }

  getImageDataUrl(fileId) {
    const found = this.files.get(String(fileId || ''));
    if (!found || !this.expectedFolderId || found.folderId !== this.expectedFolderId) {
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
