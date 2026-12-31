const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const { MockSheetStore } = require('./MockSheetStore');
const { AuthService } = require('../../src/auth/AuthService.gs');
const { AppError } = require('../../src/utils/Response.gs');

function createMockSecretStore() {
  const map = new Map([
    ['SESSION_HMAC_SECRET', 'sec003-test-hmac-secret-0001'],
    ['AUTH_PEPPER', 'sec003-test-pepper-0001'],
  ]);
  return {
    get: (k) => map.get(k) || '',
    set: (k, v) => map.set(k, String(v)),
  };
}

function seedUser(store, auth, { email, name, role = 'USER', accessCode }) {
  store.appendRecord('Users', {
    Email: email,
    Name: name,
    Role: role,
    Status: 'ACTIVE',
    Access_Code_Hash: '',
    Token_Version: 1,
    Created_At: '',
    Updated_At: '',
  });
  auth.setUserAccessCode(email, accessCode, crypto.randomBytes(16).toString('hex'));
}

test('TEST-005: Progressive lockout (5m->15m->60m->manual), anti-DoS no-extension while locked, reset on success & audit logs', () => {
  let nowMs = Date.UTC(2027, 0, 1, 8, 0, 0);
  const store = new MockSheetStore();
  const secretStore = createMockSecretStore();
  const auth = new AuthService(store, {
    getActiveEmailFn: () => '',
    secretStore,
    clockFn: () => nowMs,
  });

  const adminCode = crypto.randomBytes(32).toString('base64url');
  const adminCode2 = crypto.randomBytes(32).toString('base64url');
  seedUser(store, auth, { email: 'admin@gmail.com', name: 'Admin', role: 'ADMIN', accessCode: adminCode });

  // 1) 4 failures followed by 1 success -> failure counter resets to 0
  for (let i = 0; i < 4; i++) {
    assert.throws(
      () => auth.loginWithCredential({ email: 'admin@gmail.com', accessCode: 'wrong-code' }),
      (err) => err instanceof AppError && err.code === 'AUTH_REQUIRED'
    );
  }
  const okBeforeLock = auth.loginWithCredential({ email: 'admin@gmail.com', accessCode: adminCode });
  assert.ok(okBeforeLock.sessionToken);

  // 2) 5 consecutive failures trigger Level 1 lockout (5 minutes)
  for (let i = 0; i < 5; i++) {
    assert.throws(
      () => auth.loginWithCredential({ email: 'admin@gmail.com', accessCode: 'wrong-code' }),
      (err) => err instanceof AppError && err.code === 'AUTH_REQUIRED'
    );
  }

  // 6th attempt even with CORRECT credential MUST be rejected during lockout
  let lockedErr1;
  try {
    auth.loginWithCredential({ email: 'admin@gmail.com', accessCode: adminCode });
  } catch (e) {
    lockedErr1 = e;
  }
  assert.equal(lockedErr1.code, 'ACCESS_DENIED');
  assert.equal(lockedErr1.details.locked, true);
  const firstLockedUntil = lockedErr1.details.lockedUntil;
  assert.equal(firstLockedUntil, nowMs + 5 * 60 * 1000);

  // Anti-DoS: repeated bad attempts during lockout MUST NOT extend lockedUntil or bump lockLevel
  nowMs += 2 * 60 * 1000;
  for (let j = 0; j < 5; j++) {
    let dupLockErr;
    try {
      auth.loginWithCredential({ email: 'admin@gmail.com', accessCode: 'attacker-spam' });
    } catch (e) {
      dupLockErr = e;
    }
    assert.equal(dupLockErr.code, 'ACCESS_DENIED');
    assert.equal(dupLockErr.details.lockedUntil, firstLockedUntil);
  }

  // 3) Advance past 5m -> Level 2 (15m) -> Level 3 (60m) -> Level 4 (manualUnlockRequired)
  nowMs = firstLockedUntil + 1000;
  for (let i = 0; i < 5; i++) {
    assert.throws(() => auth.loginWithCredential({ email: 'admin@gmail.com', accessCode: 'bad' }));
  }
  let l2Err;
  try {
    auth.loginWithCredential({ email: 'admin@gmail.com', accessCode: adminCode });
  } catch (e) {
    l2Err = e;
  }
  assert.equal(l2Err.details.lockedUntil, nowMs + 15 * 60 * 1000);

  nowMs = l2Err.details.lockedUntil + 1000;
  for (let i = 0; i < 5; i++) {
    assert.throws(() => auth.loginWithCredential({ email: 'admin@gmail.com', accessCode: 'bad' }));
  }
  let l3Err;
  try {
    auth.loginWithCredential({ email: 'admin@gmail.com', accessCode: adminCode });
  } catch (e) {
    l3Err = e;
  }
  assert.equal(l3Err.details.lockedUntil, nowMs + 60 * 60 * 1000);

  nowMs = l3Err.details.lockedUntil + 1000;
  for (let i = 0; i < 5; i++) {
    assert.throws(() => auth.loginWithCredential({ email: 'admin@gmail.com', accessCode: 'bad' }));
  }
  let l4Err;
  try {
    auth.loginWithCredential({ email: 'admin@gmail.com', accessCode: adminCode });
  } catch (e) {
    l4Err = e;
  }
  assert.equal(l4Err.code, 'ACCESS_DENIED');
  assert.equal(l4Err.details.manualUnlockRequired, true);

  // 4) Trusted admin unlock clears manual lockout
  auth.unlockAccount('admin@gmail.com', 'script-editor');
  const afterUnlock = auth.loginWithCredential({ email: 'admin@gmail.com', accessCode: adminCode });
  assert.ok(afterUnlock.sessionToken);

  // 5) Resetting credential immediately invalidates old credential & writes audit logs without leaking plaintext
  auth.setUserAccessCode('admin@gmail.com', adminCode2, crypto.randomBytes(16).toString('hex'));
  assert.throws(
    () => auth.loginWithCredential({ email: 'admin@gmail.com', accessCode: adminCode }),
    (err) => err instanceof AppError && err.code === 'AUTH_REQUIRED'
  );
  const audits = store.getAllRecords('AuditLogs');
  assert.ok(audits.some((a) => a.Action === 'AUTH_LOCKOUT'));
  assert.ok(audits.some((a) => a.Action === 'AUTH_UNLOCK'));
  assert.ok(audits.some((a) => a.Action === 'AUTH_SUCCESS'));
  assert.ok(audits.some((a) => a.Action === 'CREDENTIAL_RESET'));
  for (const a of audits) {
    assert.equal(String(a.Summary).includes(adminCode), false, 'AuditLogs must never leak plaintext credentials');
    assert.equal(String(a.Summary).includes(adminCode2), false, 'AuditLogs must never leak plaintext credentials');
  }
});

test('TEST-019B: CSPRNG entropy rejection, per-account isolation & global rate limit anti-DoS', () => {
  let nowMs = Date.UTC(2027, 0, 1, 9, 0, 0);
  const store = new MockSheetStore();
  const secretStore = createMockSecretStore();
  const auth = new AuthService(store, {
    getActiveEmailFn: () => '',
    secretStore,
    clockFn: () => nowMs,
    globalMaxPerMin: 12,
  });

  const codeA = crypto.randomBytes(32).toString('base64url');
  const codeB = crypto.randomBytes(32).toString('base64url');
  seedUser(store, auth, { email: 'userA@gmail.com', name: 'A', role: 'USER', accessCode: codeA });
  seedUser(store, auth, { email: 'userB@gmail.com', name: 'B', role: 'USER', accessCode: codeB });

  // 1) Reject low-entropy / predictable credentials
  const weakCandidates = [
    '123456',
    '12345678901234567890123456789012', // numeric-only 32 chars
    'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', // repeated char
    '20270101_predictable_timestamp_key_xxxx', // timestamp prefix
  ];
  for (const weak of weakCandidates) {
    assert.throws(
      () => auth.setUserAccessCode('userA@gmail.com', weak, crypto.randomBytes(16).toString('hex')),
      (err) => err instanceof AppError && err.code === 'INVALID_INPUT',
      `Weak credential "${weak}" must be rejected`
    );
  }

  // 2) Locking userA MUST NOT lock userB, and locked userA spamming MUST NOT exhaust global quota for userB
  for (let i = 0; i < 5; i++) {
    assert.throws(() => auth.loginWithCredential({ email: 'userA@gmail.com', accessCode: 'bad' }));
  }
  // userA is now locked; spam 20 more requests (exceeding globalMaxPerMin=12)
  for (let j = 0; j < 20; j++) {
    assert.throws(
      () => auth.loginWithCredential({ email: 'userA@gmail.com', accessCode: 'bad' }),
      (err) => err instanceof AppError && err.code === 'ACCESS_DENIED'
    );
  }
  // userB MUST still be able to log in cleanly!
  const bLogin = auth.loginWithCredential({ email: 'userB@gmail.com', accessCode: codeB });
  assert.ok(bLogin.sessionToken);

  // 3) Global rate limit triggers when many distinct non-locked accounts flood within 1 minute
  for (let k = 0; k < 6; k++) {
    assert.throws(() => auth.loginWithCredential({ email: `flood${k}@gmail.com`, accessCode: 'bad' }));
  }
  assert.throws(
    () => auth.loginWithCredential({ email: 'flood_over@gmail.com', accessCode: 'bad' }),
    (err) => err instanceof AppError && err.code === 'LOCK_TIMEOUT' && err.details.globalRateLimited === true
  );
});
