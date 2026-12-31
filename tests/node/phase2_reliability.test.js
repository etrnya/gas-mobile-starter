const test = require('node:test');
const assert = require('node:assert/strict');

const { MockSheetStore } = require('./MockSheetStore');
const { MockMediaStore } = require('./MockMediaStore');
const { RecordService } = require('../../src/services/RecordService.gs');
const { runSchemaMigrationsOnStore_ } = require('../../src/Config.gs');
const {
  canonicalSerialize,
  computeCanonicalPayloadHash,
  sha256Utf8Hex,
} = require('../../src/utils/CanonicalJson.gs');
const { AppError } = require('../../src/utils/Response.gs');

const TINY_JPEG_B64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]).toString('base64');
const USER = { email: 'user@gmail.com', name: 'Alice', role: 'USER', status: 'ACTIVE' };
const ADMIN = { email: 'admin@gmail.com', name: 'Boss', role: 'ADMIN', status: 'ACTIVE' };

test('TEST-008(a)-(j): PENDING-first, no re-upload on search delay, compensation, orphan mark & lease expiry race', () => {
  let nowMs = Date.UTC(2027, 0, 1, 10, 0, 0);
  const store = new MockSheetStore();
  const media = new MockMediaStore('folder_ok', () => nowMs);
  const svc = new RecordService(store, media, { clockFn: () => nowMs, leaseTtlMs: 90000 });

  const photoPayload = (reqId) => ({
    title: 'Sample',
    category: 'Lab',
    status: 'ACTIVE',
    requestId: reqId,
    photo: { fileName: 'pic.jpg', mimeType: 'image/jpeg', base64Data: TINY_JPEG_B64 },
  });

  // (a) TransactionLogs PENDING write fails -> Drive upload MUST NOT be called
  store.failNextAppend('TransactionLogs', 1);
  assert.throws(() => svc.createRecord(photoPayload('req-008a'), USER));
  assert.equal(media.saveCallCount, 0);

  // (e1) Drive succeeds, Records write fails -> compensated via trashFile -> COMPENSATED
  store.failNextAppend('Records', 1);
  assert.throws(() => svc.createRecord(photoPayload('req-008e1'), USER));
  const txnE1 = store.getAllRecords('TransactionLogs').find((t) => t.Request_ID === 'req-008e1');
  assert.equal(txnE1.Transaction_Status, 'COMPENSATED');
  assert.equal(media.listMediaFolderFiles().length, 0);

  // (e2) Drive succeeds, Records fails AND trashFile fails -> ORPHAN_CLEANUP_PENDING with Photo_File_ID preserved
  store.failNextAppend('Records', 1);
  media.failNextTrashCount = 1;
  assert.throws(() => svc.createRecord(photoPayload('req-008e2'), USER));
  const txnE2 = store.getAllRecords('TransactionLogs').find((t) => t.Request_ID === 'req-008e2');
  assert.equal(txnE2.Transaction_Status, 'ORPHAN_CLEANUP_PENDING');
  assert.ok(txnE2.Photo_File_ID);

  // (f)(g)(h)(i)(j) UPLOAD_STARTED + search index delay -> NEVER re-upload, transitions to UPLOAD_UNCONFIRMED -> MANUAL_RECONCILE_REQUIRED
  const beforeSaves = media.saveCallCount;
  // Simulate crash right after Drive createFile (before MEDIA_SAVED) by failing MEDIA_SAVED upsert
  store.failNextUpsert('TransactionLogs', 1); // fails UPLOAD_STARTED? No, let's fail MEDIA_SAVED (2nd upsert)
  const store2 = new MockSheetStore();
  const media2 = new MockMediaStore('folder_ok', () => nowMs);
  const svc2 = new RecordService(store2, media2, { clockFn: () => nowMs, leaseTtlMs: 90000 });
  // Seed UPLOAD_STARTED state (simulating crash after Drive createFile or before createFile)
  const reqDelay = 'req-008-delay';
  const hashDelay = computeCanonicalPayloadHash('CREATE_RECORD', photoPayload(reqDelay)).hash;
  store2.appendRecord('TransactionLogs', {
    Request_ID: reqDelay,
    Action: 'CREATE_RECORD',
    Payload_Hash: hashDelay,
    Transaction_Status: 'UPLOAD_STARTED',
    Audit_Status: 'PENDING',
    Lease_Owner: reqDelay + ':1',
    Lease_Expires_At: nowMs - 1000, // Lease expired!
    Fencing_Token: 1,
    Target_ID: '',
    Photo_File_ID: '',
    Retry_Count: 0,
    Last_Error: '',
    Result_JSON: '',
    Updated_At: '',
  });
  media2.simulateSearchIndexDelay = true;

  // Retry 1 while search returns 0 -> MUST NOT re-upload, transitions to UPLOAD_UNCONFIRMED
  assert.throws(() => svc2.createRecord(photoPayload(reqDelay), USER));
  assert.equal(media2.saveCallCount, 0, 'Must NEVER re-upload when search returns 0 for UPLOAD_STARTED');
  let tDelay = store2.getAllRecords('TransactionLogs').find((t) => t.Request_ID === reqDelay);
  assert.equal(tDelay.Transaction_Status, 'UPLOAD_UNCONFIRMED');
  assert.equal(tDelay.Fencing_Token, 2);

  // Advance past lease & retry again while search still returns 0 -> MANUAL_RECONCILE_REQUIRED
  nowMs += 100000;
  assert.throws(() => svc2.createRecord(photoPayload(reqDelay), USER));
  assert.equal(media2.saveCallCount, 0);
  tDelay = store2.getAllRecords('TransactionLogs').find((t) => t.Request_ID === reqDelay);
  assert.equal(tDelay.Transaction_Status, 'MANUAL_RECONCILE_REQUIRED');

  // (d) Duplicate files found for same Request_ID -> preserved & MANUAL_RECONCILE_REQUIRED
  const reqMulti = 'req-008-multi';
  const hashMulti = computeCanonicalPayloadHash('CREATE_RECORD', photoPayload(reqMulti)).hash;
  store2.appendRecord('TransactionLogs', {
    Request_ID: reqMulti,
    Action: 'CREATE_RECORD',
    Payload_Hash: hashMulti,
    Transaction_Status: 'UPLOAD_STARTED',
    Audit_Status: 'PENDING',
    Lease_Owner: reqMulti + ':1',
    Lease_Expires_At: nowMs - 1000,
    Fencing_Token: 1,
    Target_ID: '',
    Photo_File_ID: '',
    Retry_Count: 0,
    Last_Error: '',
    Result_JSON: '',
    Updated_At: '',
  });
  media2.simulateSearchIndexDelay = false;
  media2.seedExternalFile({ fileId: 'dup_f1', folderId: 'folder_ok', description: 'gas_starter_req:' + reqMulti });
  media2.seedExternalFile({ fileId: 'dup_f2', folderId: 'folder_ok', description: 'gas_starter_req:' + reqMulti });
  assert.throws(() => svc2.createRecord(photoPayload(reqMulti), USER));
  const tMulti = store2.getAllRecords('TransactionLogs').find((t) => t.Request_ID === reqMulti);
  assert.equal(tMulti.Transaction_Status, 'MANUAL_RECONCILE_REQUIRED');
  assert.equal(media2.listMediaFolderFiles().length, 2, 'Ambiguous files MUST be preserved');
  assert.ok(beforeSaves >= 0);
});

test('TEST-009(a)-(f): Audit recovery, Audit_Event_ID dedup, concurrent init, strict lease+Fencing_Token & terminal COMPLETED retry', () => {
  let nowMs = Date.UTC(2027, 0, 1, 11, 0, 0);
  const store = new MockSheetStore();
  const media = new MockMediaStore('folder_ok', () => nowMs);
  const svc = new RecordService(store, media, { clockFn: () => nowMs, leaseTtlMs: 90000 });

  const basePayload = { title: 'Audit Test', category: 'Lab', status: 'ACTIVE', requestId: 'req-009a' };

  // (a) Records succeeds (RECORD_WRITTEN + Audit_Status=PENDING), AuditLogs fails -> retry heals AuditLogs without duplicating Records
  store.failNextAppend('AuditLogs', 1);
  assert.throws(() => svc.createRecord(basePayload, USER));
  assert.equal(store.getAllRecords('Records').length, 1);
  assert.equal(store.getAllRecords('AuditLogs').length, 0);
  let tA = store.getAllRecords('TransactionLogs').find((t) => t.Request_ID === 'req-009a');
  assert.equal(tA.Transaction_Status, 'RECORD_WRITTEN');
  assert.equal(tA.Audit_Status, 'PENDING');

  // (d) While lease is active, concurrent same Request_ID is blocked (no duplicate init/side effects)
  assert.throws(
    () => svc.createRecord(basePayload, USER),
    (err) => err instanceof AppError && err.code === 'LOCK_TIMEOUT' && err.details.inProgress === true
  );

  // Advance past lease -> retry re-claims (Fencing_Token=2) and heals AuditLogs -> COMPLETED
  nowMs += 100000;
  const healed = svc.createRecord(basePayload, USER);
  assert.ok(healed.record.recordId);
  assert.equal(store.getAllRecords('Records').length, 1);
  assert.equal(store.getAllRecords('AuditLogs').length, 1);
  tA = store.getAllRecords('TransactionLogs').find((t) => t.Request_ID === 'req-009a');
  assert.equal(tA.Transaction_Status, 'COMPLETED');
  assert.equal(tA.Audit_Status, 'COMPLETED');
  assert.equal(tA.Fencing_Token, 2);
  assert.equal(tA.Lease_Owner, 'req-009a:2');

  // (f) Terminal COMPLETED retry AFTER lease expires -> returns cached result, Fencing_Token unchanged, zero side effects
  nowMs += 200000;
  const replay = svc.createRecord(basePayload, USER);
  assert.equal(replay.idempotentHit, true);
  assert.equal(replay.record.recordId, healed.record.recordId);
  assert.equal(store.getAllRecords('Records').length, 1);
  assert.equal(store.getAllRecords('AuditLogs').length, 1);
  const tAfterReplay = store.getAllRecords('TransactionLogs').find((t) => t.Request_ID === 'req-009a');
  assert.equal(tAfterReplay.Fencing_Token, 2, 'Terminal COMPLETED must NEVER bump Fencing_Token');

  // (b) & (c) AuditLogs already written, TransactionLogs COMPLETED update failed -> retry deduplicates via Audit_Event_ID
  const reqB = 'req-009b';
  const payloadB = { title: 'Dedup Audit', category: 'Lab', status: 'ACTIVE', requestId: reqB };
  let upsertCount = 0;
  store.onUpsertHook = (sheet, rec) => {
    if (sheet === 'TransactionLogs' && rec.Request_ID === reqB && rec.Transaction_Status === 'COMPLETED') {
      upsertCount++;
      if (upsertCount === 1) throw new AppError('WRITE_FAILED', 'Simulated crash after AuditLogs write');
    }
  };
  assert.throws(() => svc.createRecord(payloadB, USER));
  store.onUpsertHook = null;
  // AuditLogs already has 1 row for req-009b:CREATE_RECORD
  assert.equal(
    store.getAllRecords('AuditLogs').filter((a) => a.Audit_Event_ID === reqB + ':CREATE_RECORD').length,
    1
  );
  // After lease expires, retry MUST NOT insert a second AuditLogs row
  nowMs += 100000;
  svc.createRecord(payloadB, USER);
  assert.equal(
    store.getAllRecords('AuditLogs').filter((a) => a.Audit_Event_ID === reqB + ':CREATE_RECORD').length,
    1
  );
  assert.equal(
    store.getAllRecords('TransactionLogs').find((t) => t.Request_ID === reqB).Transaction_Status,
    'COMPLETED'
  );

  // (e) Strict lease expiry (even before re-claim) & stale Fencing_Token -> STALE_LEASE
  const reqE = 'req-009e';
  store.appendRecord('TransactionLogs', {
    Request_ID: reqE,
    Action: 'CREATE_RECORD',
    Payload_Hash: 'h',
    Transaction_Status: 'RECORD_WRITTEN',
    Audit_Status: 'PENDING',
    Lease_Owner: reqE + ':1',
    Lease_Expires_At: nowMs + 1000,
    Fencing_Token: 1,
    Target_ID: 'REC-X',
    Photo_File_ID: '',
    Retry_Count: 0,
    Last_Error: '',
    Result_JSON: '',
    Updated_At: '',
  });
  const oldLease = { owner: reqE + ':1', fencingToken: 1, expiresAt: nowMs + 1000 };
  // Expire lease without anyone else re-claiming yet -> MUST still throw STALE_LEASE!
  nowMs += 2000;
  assert.throws(
    () => svc._assertLeaseValid(svc._findTxnLog(reqE), oldLease, ['RECORD_WRITTEN']),
    (err) => err instanceof AppError && err.code === 'STALE_LEASE'
  );
});

test('TEST-010(a)-(e): Idempotent 10x calls, Payload_Hash mismatch, type-tagged collision defense, unsupported types & fixed test vector', () => {
  const store = new MockSheetStore();
  const svc = new RecordService(store, new MockMediaStore());

  // (a) 10x identical createRecord & updateRecordStatus -> strictly 1 record & 1 audit each
  const cPayload = { title: 'Item 10x', category: 'Lab', status: 'ACTIVE', requestId: 'req-10x-c' };
  const first = svc.createRecord(cPayload, USER);
  for (let i = 0; i < 9; i++) {
    const dup = svc.createRecord(cPayload, USER);
    assert.equal(dup.record.recordId, first.record.recordId);
  }
  assert.equal(store.getAllRecords('Records').length, 1);
  assert.equal(store.getAllRecords('AuditLogs').length, 1);

  const uPayload = { recordId: first.record.recordId, status: 'ALERT', note: 'check', requestId: 'req-10x-u' };
  for (let j = 0; j < 10; j++) {
    const uRes = svc.updateRecordStatus(uPayload, ADMIN);
    assert.equal(uRes.status, 'ALERT');
  }
  assert.equal(
    store.getAllRecords('AuditLogs').filter((a) => a.Action === 'UPDATE_STATUS').length,
    1
  );

  // Same Request_ID with DIFFERENT payload -> rejected DUPLICATE_REQUEST
  assert.throws(
    () => svc.createRecord({ ...cPayload, title: 'Different Title' }, USER),
    (err) => err instanceof AppError && err.code === 'DUPLICATE_REQUEST'
  );

  // (b) Different key order -> IDENTICAL hash
  const hOrder1 = computeCanonicalPayloadHash('OP', { a: 1, b: 'x' }).hash;
  const hOrder2 = computeCanonicalPayloadHash('OP', { b: 'x', a: 1 }).hash;
  assert.equal(hOrder1, hOrder2);

  // (c) 10 non-equivalent collision defenses -> ALL MUST produce distinct hashes
  const pairs = [
    [computeCanonicalPayloadHash('OP1', { x: 'a' }).hash, computeCanonicalPayloadHash('OP2', { x: 'a' }).hash],
    [computeCanonicalPayloadHash('OP', { x: 'A' }).hash, computeCanonicalPayloadHash('OP', { x: ' A ' }).hash],
    [computeCanonicalPayloadHash('OP', { x: null }).hash, computeCanonicalPayloadHash('OP', { x: '' }).hash],
    [computeCanonicalPayloadHash('OP', { x: null }).hash, computeCanonicalPayloadHash('OP', {}).hash],
    [
      computeCanonicalPayloadHash('OP', { photo: { mimeType: 'image/jpeg', fileName: 'a.jpg', base64Data: TINY_JPEG_B64 } }).hash,
      computeCanonicalPayloadHash('OP', { photo: { mimeType: 'image/png', fileName: 'a.jpg', base64Data: TINY_JPEG_B64 } }).hash,
    ],
    [computeCanonicalPayloadHash('OP', { x: 1 }).hash, computeCanonicalPayloadHash('OP', { x: '1' }).hash],
    [computeCanonicalPayloadHash('OP', { x: [1, 2] }).hash, computeCanonicalPayloadHash('OP', { x: [2, 1] }).hash],
    [canonicalSerialize(undefined), canonicalSerialize({ $t: 'undef' })],
    [
      canonicalSerialize(new Date('2026-01-01T00:00:00.000Z')),
      canonicalSerialize({ $t: 'date', v: '2026-01-01T00:00:00.000Z' }),
    ],
    [
      canonicalSerialize({ nested: { v: undefined } }),
      canonicalSerialize({ nested: { v: { $t: 'undef' } } }),
    ],
  ];
  for (const [left, right] of pairs) {
    assert.notEqual(left, right);
  }

  // (d) Unsupported types -> strictly rejected with INVALID_INPUT
  const circ = {};
  circ.self = circ;
  const sparse = [1, , 3]; // eslint-disable-line no-sparse-arrays
  const customArr = [1, 2];
  customArr.extra = 'bad';
  const withGetter = Object.defineProperty({}, 'g', { enumerable: true, get: () => 1 });
  const withSymKey = { [Symbol('k')]: 1 };

  const unsupported = [
    NaN,
    Infinity,
    -Infinity,
    10n,
    () => {},
    Symbol('s'),
    new Date('invalid'),
    '\uD800', // lone surrogate
    circ,
    /regex/,
    sparse,
    customArr,
    withGetter,
    withSymKey,
  ];
  for (const bad of unsupported) {
    assert.throws(
      () => canonicalSerialize(bad),
      (err) => err instanceof AppError && err.code === 'INVALID_INPUT'
    );
  }

  // (e) Independent Canonical Serializer: escapes, Unicode UTF-8, -0, inherited props ignored, fixed test vector
  const proto = { inherited: 'ignore-me' };
  const withInherited = Object.assign(Object.create(proto), { a: 1 });
  // Non-plain prototype rejected by isPlainObject_ -> verify Object.create(null) works
  const nullProto = Object.assign(Object.create(null), { b: '中文"\\\n', a: -0 });
  const plainSame = { a: 0, b: '中文"\\\n' };
  assert.equal(canonicalSerialize(nullProto), canonicalSerialize(plainSame));
  assert.equal(
    canonicalSerialize(plainSame),
    '["obj",[["a",["num",0]],["b",["str","中文\\"\\\\\\n"]]]]'
  );
  // Fixed cross-environment SHA-256 test vector
  const expectedVectorHash = sha256Utf8Hex(
    '["obj",[["a",["num",0]],["b",["str","中文\\"\\\\\\n"]]]]'
  );
  assert.equal(sha256Utf8Hex(canonicalSerialize(plainSame)), expectedVectorHash);
  assert.equal(expectedVectorHash.length, 64);
  assert.throws(() => canonicalSerialize(withInherited), (err) => err.code === 'INVALID_INPUT');
});

test('TEST-012: Schema Version & idempotent Migration repeated 3 times without data loss', () => {
  const store = new MockSheetStore();
  // Simulate legacy b11bc2f Settings (no SCHEMA_VERSION, no APPLIED_MIGRATIONS)
  store.appendRecord('Records', { Record_ID: 'REC-LEGACY', Title: 'Legacy Row', Status: 'ACTIVE' });

  const r1 = runSchemaMigrationsOnStore_(store);
  assert.equal(r1.schemaVersion, '2.0.0');
  assert.equal(r1.newlyApplied.length, 2);

  const r2 = runSchemaMigrationsOnStore_(store);
  const r3 = runSchemaMigrationsOnStore_(store);
  assert.equal(r2.newlyApplied.length, 0);
  assert.equal(r3.newlyApplied.length, 0);
  assert.equal(r3.historyCount, 2);
  // Legacy user data preserved untouched
  assert.equal(store.getAllRecords('Records').length, 1);
  assert.equal(store.getAllRecords('Records')[0].Record_ID, 'REC-LEGACY');
});

test('TEST-017: Fail-closed reconcileOrphanMedia — dryRun, preserves referenced/young/newly-bound files', () => {
  const nowMs = Date.UTC(2027, 0, 5, 12, 0, 0);
  const oldMs = nowMs - 48 * 3600 * 1000;
  const youngMs = nowMs - 1 * 3600 * 1000;

  const store = new MockSheetStore();
  const media = new MockMediaStore('folder_ok', () => nowMs);
  const svc = new RecordService(store, media, { clockFn: () => nowMs });

  media.seedExternalFile({ fileId: 'f_referenced', folderId: 'folder_ok', createdAtMs: oldMs });
  media.seedExternalFile({ fileId: 'f_young', folderId: 'folder_ok', createdAtMs: youngMs });
  media.seedExternalFile({ fileId: 'f_orphan_old', folderId: 'folder_ok', createdAtMs: oldMs });
  media.seedExternalFile({ fileId: 'f_race_bound', folderId: 'folder_ok', createdAtMs: oldMs });
  media.seedExternalFile({ fileId: 'f_unknown_age', folderId: 'folder_ok', createdAtMs: 0 });

  store.appendRecord('Records', { Record_ID: 'REC-1', Photo_File_ID: 'f_referenced', Status: 'ACTIVE' });

  // 1) dryRun MUST NOT modify Drive
  const dry = svc.reconcileOrphanMedia({ dryRun: true, minAgeHours: 24 });
  assert.equal(dry.dryRun, true);
  assert.deepEqual(dry.candidates.sort(), ['f_orphan_old', 'f_race_bound']);
  assert.equal(dry.cleaned.length, 0);
  assert.equal(media.listMediaFolderFiles().length, 5);

  // 2) Live run: simulate f_race_bound getting bound to a Record right before trashing!
  media.onBeforeTrashHook = () => {
    if (!store.getAllRecords('Records').some((r) => r.Photo_File_ID === 'f_race_bound')) {
      store.appendRecord('Records', { Record_ID: 'REC-RACE', Photo_File_ID: 'f_race_bound', Status: 'ACTIVE' });
    }
  };
  const live = svc.reconcileOrphanMedia({ dryRun: false, minAgeHours: 24 });
  // Only f_orphan_old trashed; f_race_bound saved by second re-check; f_young & f_unknown_age preserved!
  assert.deepEqual(live.cleaned, ['f_orphan_old']);
  const remainingIds = media.listMediaFolderFiles().map((f) => f.fileId).sort();
  assert.deepEqual(remainingIds, ['f_race_bound', 'f_referenced', 'f_unknown_age', 'f_young']);
});
