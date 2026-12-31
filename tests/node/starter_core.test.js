const test = require('node:test');
const assert = require('node:assert/strict');

const { MockSheetStore } = require('./MockSheetStore');
const { MockMediaStore } = require('./MockMediaStore');
const { MockMailAdapter } = require('./MockMailAdapter');
const { AuthService } = require('../../src/auth/AuthService.gs');
const { RecordService } = require('../../src/services/RecordService.gs');
const { AlertService } = require('../../src/services/AlertService.gs');
const { okResponse, handleApiError, AppError } = require('../../src/utils/Response.gs');

const SAMPLE_TINY_JPEG_B64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]).toString('base64');

test('AuthService: self-registration assigns USER and blocks reactivating DISABLED user', () => {
  const store = new MockSheetStore();
  const auth = new AuthService(store, () => '');

  const reg = auth.registerSelfUser({ email: 'Alice@Example.com', name: 'Alice' });
  assert.equal(reg.email, 'alice@example.com');
  assert.equal(reg.role, 'USER');
  assert.equal(reg.registered, true);

  // Disable user in Users table
  store.upsertByKey('Users', 'Email', {
    Email: 'alice@example.com',
    Name: 'Alice',
    Role: 'USER',
    Status: 'DISABLED',
    Created_At: '',
    Updated_At: '',
  });

  assert.throws(
    () => auth.registerSelfUser({ email: 'alice@example.com', name: 'Alice' }),
    (err) => err instanceof AppError && err.code === 'ACCESS_DENIED'
  );
});

test('AuthService: @gmail.com ADMIN requires BOTH Users.Role=ADMIN and valid Settings.ADMIN_PIN', () => {
  const store = new MockSheetStore();
  store.setSetting('ADMIN_PIN', '8899');
  store.appendRecord('Users', {
    Email: 'lead@gmail.com',
    Name: '組長',
    Role: 'ADMIN',
    Status: 'ACTIVE',
    Created_At: '',
    Updated_At: '',
  });

  const auth = new AuthService(store, () => '');

  // Without PIN -> USER role with canUnlockAdmin=true
  const asUser = auth.requireUser('USER', 'lead@gmail.com', '');
  assert.equal(asUser.role, 'USER');
  assert.equal(asUser.canUnlockAdmin, true);

  // Wrong PIN -> ACCESS_DENIED
  assert.throws(
    () => auth.requireUser('ADMIN', 'lead@gmail.com', '0000'),
    (err) => err instanceof AppError && err.code === 'ACCESS_DENIED'
  );

  // Correct PIN -> ADMIN unlocked
  const asAdmin = auth.requireUser('ADMIN', 'lead@gmail.com', '8899');
  assert.equal(asAdmin.role, 'ADMIN');
  assert.equal(asAdmin.unlockedByPin, true);
});

test('RecordService: createRecord with Drive photo, idempotency guard & audit log', () => {
  const store = new MockSheetStore();
  const media = new MockMediaStore();
  const svc = new RecordService(store, media);
  const user = { email: 'user@example.com', name: '王小明', role: 'USER' };

  const payload = {
    title: '標準品甲醇 Lot-2026A',
    category: '標準品',
    status: 'ACTIVE',
    dueDate: '2027-01-15',
    note: '4°C 冷藏保存',
    requestId: 'req-uuid-001',
    photo: {
      fileName: 'bottle.jpg',
      mimeType: 'image/jpeg',
      base64Data: 'data:image/jpeg;base64,' + SAMPLE_TINY_JPEG_B64,
    },
  };

  const first = svc.createRecord(payload, user);
  assert.equal(first.idempotentHit, false);
  assert.match(first.record.recordId, /^REC-\d{8}-[0-9A-F]{8}$/);
  assert.ok(first.record.photoFileId.startsWith('mock_drive_file_'));

  // Retry same requestId -> idempotent hit, no duplicate row or photo
  const second = svc.createRecord(payload, user);
  assert.equal(second.idempotentHit, true);
  assert.equal(second.record.recordId, first.record.recordId);
  assert.equal(store.getAllRecords('Records').length, 1);
  assert.equal(media.files.size, 1);
  assert.equal(store.getAllRecords('AuditLogs').length, 1);

  // Fetch safe Data URL from media store
  const mediaOut = media.getImageDataUrl(first.record.photoFileId);
  assert.ok(mediaOut.dataUrl.startsWith('data:image/jpeg;base64,'));
});

test('DriveMediaStore validation rejects disallowed MIME types and oversized payloads', () => {
  const store = new MockSheetStore();
  const media = new MockMediaStore();
  const svc = new RecordService(store, media);
  const user = { email: 'user@example.com', name: '王小明', role: 'USER' };

  // Disallowed MIME (SVG / HTML)
  assert.throws(
    () =>
      svc.createRecord(
        {
          title: 'Bad MIME',
          category: '測試',
          requestId: 'req-bad-mime',
          photo: { fileName: 'x.svg', mimeType: 'image/svg+xml', base64Data: SAMPLE_TINY_JPEG_B64 },
        },
        user
      ),
    (err) => err instanceof AppError && err.code === 'INVALID_MEDIA'
  );

  // Oversized (> 3 MB)
  const hugeBase64 = Buffer.alloc(3 * 1024 * 1024 + 64, 1).toString('base64');
  assert.throws(
    () =>
      svc.createRecord(
        {
          title: 'Too Big',
          category: '測試',
          requestId: 'req-too-big',
          photo: { fileName: 'big.jpg', mimeType: 'image/jpeg', base64Data: hugeBase64 },
        },
        user
      ),
    (err) => err instanceof AppError && err.code === 'INVALID_MEDIA'
  );
});

test('RecordService: lock contention surfaces LOCK_TIMEOUT cleanly', () => {
  const store = new MockSheetStore();
  store.forceLockTimeout = true;
  const svc = new RecordService(store, new MockMediaStore());

  assert.throws(
    () =>
      svc.createRecord(
        { title: 'Lock Test', category: '測試', requestId: 'req-lock-1' },
        { email: 'a@b.com', name: 'A' }
      ),
    (err) => err instanceof AppError && err.code === 'LOCK_TIMEOUT'
  );
});

test('AlertService: classifies overdue, expiringSoon, flaggedAlert, supports dryRun & skips archived', () => {
  const store = new MockSheetStore();
  store.setSetting('ALERT_RECIPIENTS', 'qa@example.com,lead@example.com');
  store.setSetting('ALERT_DAYS_BEFORE', '30');

  const records = [
    { Record_ID: 'REC-1', Title: '已過期標準品', Category: '標準品', Status: 'ACTIVE', Due_Date: '2026-12-20' },
    { Record_ID: 'REC-2', Title: '即將到期濾心', Category: '耗材', Status: 'ACTIVE', Due_Date: '2027-01-15' },
    { Record_ID: 'REC-3', Title: '安全效期試劑', Category: '試劑', Status: 'ACTIVE', Due_Date: '2027-06-01' },
    { Record_ID: 'REC-4', Title: '壓縮機異音', Category: '空調', Status: 'ALERT', Due_Date: '' },
    { Record_ID: 'REC-5', Title: '已報廢封存', Category: '標準品', Status: 'ARCHIVED', Due_Date: '2025-01-01' },
  ];
  records.forEach((r) => store.appendRecord('Records', r));

  const mail = new MockMailAdapter();
  const alertSvc = new AlertService(store, mail);

  // Dry run -> preview without sending email
  const preview = alertSvc.runDailyAlertCheck({ dryRun: true, referenceDate: '2026-12-31' });
  assert.equal(preview.sent, false);
  assert.equal(preview.reason, 'DRY_RUN');
  assert.equal(preview.report.overdue.length, 1);
  assert.equal(preview.report.expiringSoon.length, 1);
  assert.equal(preview.report.flaggedAlert.length, 1);
  assert.equal(mail.sentMessages.length, 0);

  // Live run -> sends 1 summary email & writes AuditLog
  const sent = alertSvc.runDailyAlertCheck(
    { dryRun: false, referenceDate: '2026-12-31' },
    { email: 'lead@example.com', name: '組長' }
  );
  assert.equal(sent.sent, true);
  assert.equal(mail.sentMessages.length, 1);
  assert.equal(mail.sentMessages[0].to, 'qa@example.com,lead@example.com');
  assert.match(mail.sentMessages[0].body, /已過期標準品/);
  assert.match(mail.sentMessages[0].body, /即將到期濾心/);
  assert.match(mail.sentMessages[0].body, /壓縮機異音/);
  assert.doesNotMatch(mail.sentMessages[0].body, /已報廢封存/);
  assert.equal(store.getAllRecords('AuditLogs').length, 1);
});

test('Response.okResponse sanitizes nested Date instances to prevent GAS google.script.run null bug', () => {
  const res = okResponse({
    nested: { created: new Date('2026-12-31T12:00:00Z') },
    list: [new Date('2026-12-31T00:00:00Z')],
  });
  assert.equal(res.success, true);
  assert.equal(typeof res.data.nested.created, 'string');
  assert.equal(typeof res.data.list[0], 'string');
  assert.match(res.data.nested.created, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00$/);

  const rawErr = handleApiError(new Error('sensitive spreadsheet id xyz'));
  assert.equal(rawErr.success, false);
  assert.doesNotMatch(rawErr.error.message, /xyz/);
});
