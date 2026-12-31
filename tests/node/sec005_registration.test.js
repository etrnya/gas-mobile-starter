const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const { MockSheetStore } = require('./MockSheetStore');
const { AuthService } = require('../../src/auth/AuthService.gs');
const { AppError } = require('../../src/utils/Response.gs');

function createMockSecretStore() {
  const map = new Map([
    ['SESSION_HMAC_SECRET', 'sec005-hmac-secret-0001'],
    ['AUTH_PEPPER', 'sec005-pepper-0001'],
  ]);
  return {
    get: (k) => map.get(k) || '',
    set: (k, v) => map.set(k, String(v)),
  };
}

test('TEST-013: Self-registration defaults to closed, blocks role spoofing, enforces invite code & rate limit, and logs rejections', () => {
  const store = new MockSheetStore();
  const secretStore = createMockSecretStore();
  const auth = new AuthService(store, {
    getActiveEmailFn: () => '',
    secretStore,
    regMaxPerMin: 2,
  });

  // 1) Default ALLOW_SELF_REGISTRATION=FALSE -> strictly rejected + audit logged
  assert.equal(store.getSetting('ALLOW_SELF_REGISTRATION'), 'FALSE');
  assert.throws(
    () => auth.registerSelfUser({ email: 'new@gmail.com', name: 'Newbie' }),
    (err) => err instanceof AppError && err.code === 'ACCESS_DENIED'
  );
  assert.equal(store.getAllRecords('Users').length, 0);
  assert.ok(store.getAllRecords('AuditLogs').some((a) => a.Action === 'REGISTER_REJECTED'));

  // 2) Enable self-registration + require invite code
  store.setSetting('ALLOW_SELF_REGISTRATION', 'TRUE');
  const inviteCode = crypto.randomBytes(24).toString('base64url');
  const inviteHash = auth.credentialProvider.hashAccessCode(
    crypto.randomBytes(16).toString('hex'),
    inviteCode
  );
  secretStore.set('SELF_REG_INVITE_HASH', inviteHash);

  // Role spoofing (role='ADMIN') rejected
  assert.throws(
    () => auth.registerSelfUser({ email: 'spoof@gmail.com', name: 'Spoof', role: 'ADMIN', inviteCode }),
    (err) => err instanceof AppError && err.code === 'ACCESS_DENIED'
  );

  // Missing / wrong invite code rejected
  assert.throws(
    () => auth.registerSelfUser({ email: 'badinv@gmail.com', name: 'BadInv', inviteCode: 'wrong' }),
    (err) => err instanceof AppError && err.code === 'ACCESS_DENIED'
  );

  // Valid invite code succeeds (up to regMaxPerMin=2)
  const r1 = auth.registerSelfUser({ email: 'u1@gmail.com', name: 'U1', inviteCode });
  assert.equal(r1.role, 'USER');
  assert.equal(r1.registered, true);

  // Duplicate email does not create second user row
  const r1Dup = auth.registerSelfUser({ email: 'u1@gmail.com', name: 'U1', inviteCode });
  assert.equal(r1Dup.registered, false);
  assert.equal(store.getAllRecords('Users').length, 1);

  // 3rd call in same minute hits rate limit (regMaxPerMin=2)
  assert.throws(
    () => auth.registerSelfUser({ email: 'u3@gmail.com', name: 'U3', inviteCode }),
    (err) => err instanceof AppError && err.code === 'LOCK_TIMEOUT'
  );
});
