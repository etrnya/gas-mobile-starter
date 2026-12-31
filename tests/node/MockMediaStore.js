const { validateImagePayload } = require('../../src/repositories/DriveMediaStore.gs');
const { AppError } = require('../../src/utils/Response.gs');

class MockMediaStore {
  constructor() {
    this.files = new Map();
    this.seq = 1;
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

  getImageDataUrl(fileId) {
    const found = this.files.get(String(fileId || ''));
    if (!found) {
      throw new AppError('MEDIA_NOT_FOUND', 'Mock file not found: ' + fileId);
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
