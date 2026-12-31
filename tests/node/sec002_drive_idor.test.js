const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { MockSheetStore } = require('./MockSheetStore');
const { MockMediaStore } = require('./MockMediaStore');
const { RecordService } = require('../../src/services/RecordService.gs');
const { AppError } = require('../../src/utils/Response.gs');

const TINY_JPEG_B64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]).toString('base64');

test('TEST-003: Deny-by-default canReadRecord & getRecordPhotoDataUrl enforcement', () => {
  const store = new MockSheetStore();
  const media = new MockMediaStore('media_folder_ok');
  const svc = new RecordService(store, media);

  const creator = { email: 'creator@gmail.com', name: 'Creator', role: 'USER', status: 'ACTIVE' };
  const peerUser = { email: 'peer@gmail.com', name: 'Peer', role: 'USER', status: 'ACTIVE' };
  const admin = { email: 'admin@gmail.com', name: 'Admin', role: 'ADMIN', status: 'ACTIVE' };
  const disabledUser = { email: 'off@gmail.com', name: 'Off', role: 'USER', status: 'DISABLED' };

  const savedPhoto = media.saveBase64Image({
    fileName: 'ok.jpg',
    mimeType: 'image/jpeg',
    base64Data: TINY_JPEG_B64,
  });

  store.appendRecord('Records', {
    Record_ID: 'REC-ACTIVE',
    Title: 'Active Item',
    Category: 'Cat',
    Status: 'ACTIVE',
    Photo_File_ID: savedPhoto.fileId,
    Created_By: 'creator@gmail.com',
  });
  store.appendRecord('Records', {
    Record_ID: 'REC-ARCHIVED',
    Title: 'Archived Item',
    Category: 'Cat',
    Status: 'ARCHIVED',
    Photo_File_ID: savedPhoto.fileId,
    Created_By: 'creator@gmail.com',
  });
  store.appendRecord('Records', {
    Record_ID: 'REC-ARCHIVED-NO-OWNER',
    Title: 'Archived No Owner',
    Category: 'Cat',
    Status: 'ARCHIVED',
    Photo_File_ID: savedPhoto.fileId,
    Created_By: '',
  });
  store.appendRecord('Records', {
    Record_ID: 'REC-UNKNOWN',
    Title: 'Unknown Status Item',
    Category: 'Cat',
    Status: 'DRAFT',
    Photo_File_ID: savedPhoto.fileId,
    Created_By: 'creator@gmail.com',
  });

  // 1) ACTIVE record readable by ACTIVE peer USER
  const okActive = svc.getRecordPhotoDataUrl('REC-ACTIVE', peerUser);
  assert.ok(okActive.dataUrl.startsWith('data:image/jpeg;base64,'));

  // 2) ARCHIVED record: allowed for creator & ADMIN, DENIED for peer USER
  assert.ok(svc.getRecordPhotoDataUrl('REC-ARCHIVED', creator).dataUrl);
  assert.ok(svc.getRecordPhotoDataUrl('REC-ARCHIVED', admin).dataUrl);
  assert.throws(
    () => svc.getRecordPhotoDataUrl('REC-ARCHIVED', peerUser),
    (err) => err instanceof AppError && err.code === 'ACCESS_DENIED'
  );

  // 3) ARCHIVED with missing Created_By: DENIED for USER (ADMIN still allowed)
  assert.throws(
    () => svc.getRecordPhotoDataUrl('REC-ARCHIVED-NO-OWNER', creator),
    (err) => err instanceof AppError && err.code === 'ACCESS_DENIED'
  );
  assert.ok(svc.getRecordPhotoDataUrl('REC-ARCHIVED-NO-OWNER', admin).dataUrl);

  // 4) Unknown status ("DRAFT") -> strictly DENIED even for creator and ADMIN (Deny-by-default)
  assert.throws(
    () => svc.getRecordPhotoDataUrl('REC-UNKNOWN', creator),
    (err) => err instanceof AppError && err.code === 'ACCESS_DENIED'
  );
  assert.throws(
    () => svc.getRecordPhotoDataUrl('REC-UNKNOWN', admin),
    (err) => err instanceof AppError && err.code === 'ACCESS_DENIED'
  );

  // 5) Non-ACTIVE user & null user & non-existent record -> strictly DENIED
  assert.throws(
    () => svc.getRecordPhotoDataUrl('REC-ACTIVE', disabledUser),
    (err) => err instanceof AppError && err.code === 'ACCESS_DENIED'
  );
  assert.throws(
    () => svc.getRecordPhotoDataUrl('REC-ACTIVE', null),
    (err) => err instanceof AppError && err.code === 'ACCESS_DENIED'
  );
  assert.throws(
    () => svc.getRecordPhotoDataUrl('REC-DOES-NOT-EXIST', admin),
    (err) => err instanceof AppError && err.code === 'ACCESS_DENIED'
  );
});

test('TEST-004: Record-only getMediaDataUrl contract & Drive MEDIA_FOLDER_ID ownership blocks IDOR', () => {
  const store = new MockSheetStore();
  const media = new MockMediaStore('media_folder_ok');
  const svc = new RecordService(store, media);
  const admin = { email: 'admin@gmail.com', name: 'Admin', role: 'ADMIN', status: 'ACTIVE' };

  // Seed a private file outside MEDIA_FOLDER_ID
  media.seedExternalFile({
    fileId: 'private_ceo_salary_photo_9999',
    folderId: 'unrelated_private_drive_folder',
  });

  // Even if a tampered row references an external Drive fileId, MEDIA_FOLDER_ID check MUST block it
  store.appendRecord('Records', {
    Record_ID: 'REC-TAMPERED',
    Title: 'Tampered Ref',
    Category: 'Cat',
    Status: 'ACTIVE',
    Photo_File_ID: 'private_ceo_salary_photo_9999',
    Created_By: 'admin@gmail.com',
  });

  let externalErr;
  let missingErr;
  try {
    svc.getRecordPhotoDataUrl('REC-TAMPERED', admin);
  } catch (e) {
    externalErr = e;
  }

  store.appendRecord('Records', {
    Record_ID: 'REC-MISSING-FILE',
    Title: 'Missing File',
    Category: 'Cat',
    Status: 'ACTIVE',
    Photo_File_ID: 'nonexistent_file_0000',
    Created_By: 'admin@gmail.com',
  });
  try {
    svc.getRecordPhotoDataUrl('REC-MISSING-FILE', admin);
  } catch (e) {
    missingErr = e;
  }

  // Must fail closed with identical non-leaky error code & message
  assert.equal(externalErr.code, 'MEDIA_NOT_FOUND');
  assert.equal(missingErr.code, 'MEDIA_NOT_FOUND');
  assert.equal(externalErr.message, missingErr.message);

  // Static contract check: Code.gs getMediaDataUrl MUST only pass p.recordId (never p.fileId)
  const codeSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'Code.gs'), 'utf8');
  const fnMatch = codeSrc.match(/function\s+getMediaDataUrl\s*\([^)]*\)\s*\{[\s\S]*?\n\}/);
  assert.ok(fnMatch, 'getMediaDataUrl must exist in src/Code.gs');
  assert.doesNotMatch(fnMatch[0], /p\.fileId/, 'getMediaDataUrl must NOT read client-supplied p.fileId');
  assert.match(fnMatch[0], /getRecordPhotoDataUrl\(\s*p\.recordId\s*,\s*user\s*\)/);
});
