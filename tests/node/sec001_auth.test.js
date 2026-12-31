const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const { MockSheetStore } = require('./MockSheetStore');
const { AuthService } = require('../../src/auth/AuthService.gs');
const { AppError } = require('../../src/utils/Response.gs');

function createMockSecretStore(initial = {}) {
  const map = new Map(
    Object.entries({
      SESSION_HMAC_SECRET: 'test-hmac-secret-32-bytes-minimum-entropy-0001',
      AUTH_PEPPER: 'test-server-pepper-0001',
      ...initial,
    })
  );
  return {
    get: (k) => map.get(k) || '',
    set: (k, v) => map.set(k, String(v)),
  };
}

function seedUser(store, auth, { email, name, role = 'USER', status = 'ACTIVE', accessCode }) {
  store.appendRecord('Users', {
    Email: email,
    Name: name,
    Role: role,
    Status: status,
    Access_Code_Hash: '',
    Token_Version: 1,
    Created_At: '',
    Updated_At: '',
  });
  if (accessCode) {
    const salt = crypto.randomBytes(16).toString('hex');
    auth.setUserAccessCode(email, accessCode, salt);
  }
}

test('TEST-001: Forged _clientEmail without valid server-signed token is rejected by requireUser', () => {
  const store = new MockSheetStore();
  const secretStore = createMockSecretStore();
  const auth = new AuthService(store, { getActiveEmailFn: () => '', secretStore });

  seedUser(store, auth, {
    email: 'victim@gmail.com',
    name: 'Victim',
    role: 'ADMIN',
    accessCode: crypto.randomBytes(24).toString('base64url'),
  });

  // Attempting to pass _clientEmail without sessionToken MUST fail-closed
  assert.throws(
    () => auth.requireUser('USER', { _clientEmail: 'victim@gmail.com' }),
    (err) => err instanceof AppError && err.code === 'AUTH_REQUIRED'
  );
  assert.throws(
    () => auth.requireUser('ADMIN', { _clientEmail: 'victim@gmail.com' }),
    (err) => err instanceof AppError && err.code === 'AUTH_REQUIRED'
  );
});

test('TEST-002: Disabled user holding a previously valid SessionToken is immediately rejected', () => {
  const store = new MockSheetStore();
  const secretStore = createMockSecretStore();
  const auth = new AuthService(store, { getActiveEmailFn: () => '', secretStore });
  const code = crypto.randomBytes(24).toString('base64url');

  seedUser(store, auth, { email: 'alice@gmail.com', name: 'Alice', role: 'USER', accessCode: code });
  const login = auth.loginWithCredential({ email: 'alice@gmail.com', accessCode: code });

  // Works while ACTIVE
  const okUser = auth.requireUser('USER', { sessionToken: login.sessionToken });
  assert.equal(okUser.email, 'alice@gmail.com');

  // Admin disables user -> existing unexpired token MUST be rejected immediately
  const row = store.getAllRecords('Users').find((u) => u.Email === 'alice@gmail.com');
  row.Status = 'DISABLED';
  store.upsertByKey('Users', 'Email', row);

  assert.throws(
    () => auth.requireUser('USER', { sessionToken: login.sessionToken }),
    (err) => err instanceof AppError && err.code === 'ACCESS_DENIED'
  );
});

test('TEST-007B: Shared server-side authorization blocks USER and unauthenticated callers from ADMIN actions', () => {
  const store = new MockSheetStore();
  const secretStore = createMockSecretStore();
  const credAuth = new AuthService(store, { getActiveEmailFn: () => '', secretStore });
  const wsAuth = new AuthService(store, {
    getActiveEmailFn: () => 'ws-user@corp.example',
    secretStore,
  });

  const userCode = crypto.randomBytes(24).toString('base64url');
  seedUser(store, credAuth, {
    email: 'staff@gmail.com',
    name: 'Staff',
    role: 'USER',
    accessCode: userCode,
  });
  seedUser(store, wsAuth, {
    email: 'ws-user@corp.example',
    name: 'WS User',
    role: 'USER',
  });

  // Unauthenticated -> AUTH_REQUIRED
  assert.throws(
    () => credAuth.requireUser('ADMIN', {}),
    (err) => err instanceof AppError && err.code === 'AUTH_REQUIRED'
  );

  // Credential USER -> ACCESS_DENIED on ADMIN
  const login = credAuth.loginWithCredential({ email: 'staff@gmail.com', accessCode: userCode });
  assert.throws(
    () => credAuth.requireUser('ADMIN', { sessionToken: login.sessionToken }),
    (err) => err instanceof AppError && err.code === 'ACCESS_DENIED'
  );

  // Workspace USER -> ACCESS_DENIED on ADMIN (same shared authorization logic)
  assert.throws(
    () => wsAuth.requireUser('ADMIN', {}),
    (err) => err instanceof AppError && err.code === 'ACCESS_DENIED'
  );
});

test('TEST-018: Token lifecycle — expiry, tamper, version bump, secret rotation, and 2x2 role mismatch (ADMIN->USER & USER->ADMIN)', () => {
  let nowMs = Date.UTC(2027, 0, 1, 0, 0, 0);
  const store = new MockSheetStore();
  const secretStore = createMockSecretStore();
  const auth = new AuthService(store, {
    getActiveEmailFn: () => '',
    secretStore,
    clockFn: () => nowMs,
  });

  const adminCode = crypto.randomBytes(24).toString('base64url');
  const userCode = crypto.randomBytes(24).toString('base64url');
  seedUser(store, auth, { email: 'boss@gmail.com', name: 'Boss', role: 'ADMIN', accessCode: adminCode });
  seedUser(store, auth, { email: 'dev@gmail.com', name: 'Dev', role: 'USER', accessCode: userCode });

  const adminLogin = auth.loginWithCredential({ email: 'boss@gmail.com', accessCode: adminCode });
  const userLogin = auth.loginWithCredential({ email: 'dev@gmail.com', accessCode: userCode });

  // 1) Tampered signature rejected
  const tampered = adminLogin.sessionToken.slice(0, -3) + 'AAA';
  assert.throws(
    () => auth.requireUser('ADMIN', { sessionToken: tampered }),
    (err) => err instanceof AppError && err.code === 'AUTH_REQUIRED'
  );

  // 2) ADMIN demoted to USER WITHOUT bumping Token_Version -> old token MUST still be blocked!
  const bossRow = store.getAllRecords('Users').find((u) => u.Email === 'boss@gmail.com');
  bossRow.Role = 'USER';
  store.upsertByKey('Users', 'Email', bossRow);
  assert.throws(
    () => auth.requireUser('ADMIN', { sessionToken: adminLogin.sessionToken }),
    (err) => err instanceof AppError && err.code === 'ACCESS_DENIED'
  );
  assert.throws(
    () => auth.requireUser('USER', { sessionToken: adminLogin.sessionToken }),
    (err) => err instanceof AppError && err.code === 'AUTH_REQUIRED'
  );

  // 3) USER promoted to ADMIN WITHOUT bumping Token_Version -> old USER token MUST NOT gain ADMIN rights!
  const devRow = store.getAllRecords('Users').find((u) => u.Email === 'dev@gmail.com');
  devRow.Role = 'ADMIN';
  store.upsertByKey('Users', 'Email', devRow);
  assert.throws(
    () => auth.requireUser('ADMIN', { sessionToken: userLogin.sessionToken }),
    (err) => err instanceof AppError && err.code === 'AUTH_REQUIRED'
  );

  // Re-authenticating after promotion issues fresh ADMIN token
  const devAdminLogin = auth.loginWithCredential({ email: 'dev@gmail.com', accessCode: userCode });
  const authedAdmin = auth.requireUser('ADMIN', { sessionToken: devAdminLogin.sessionToken });
  assert.equal(authedAdmin.role, 'ADMIN');

  // 4) Token_Version bump revokes current token immediately
  auth.bumpTokenVersion('dev@gmail.com');
  assert.throws(
    () => auth.requireUser('ADMIN', { sessionToken: devAdminLogin.sessionToken }),
    (err) => err instanceof AppError && err.code === 'AUTH_REQUIRED'
  );

  // 5) Secret rotation invalidates all tokens immediately
  const freshLogin = auth.loginWithCredential({ email: 'dev@gmail.com', accessCode: userCode });
  secretStore.set('SESSION_HMAC_SECRET', 'rotated-new-secret-0002');
  assert.throws(
    () => auth.requireUser('ADMIN', { sessionToken: freshLogin.sessionToken }),
    (err) => err instanceof AppError && err.code === 'AUTH_REQUIRED'
  );

  // 6) Expiry after 8 hours (480 min) rejects token
  const expLogin = auth.loginWithCredential({ email: 'dev@gmail.com', accessCode: userCode });
  nowMs += 480 * 60 * 1000 + 1;
  assert.throws(
    () => auth.requireUser('ADMIN', { sessionToken: expLogin.sessionToken }),
    (err) => err instanceof AppError && err.code === 'AUTH_REQUIRED'
  );
});

test('TEST-019A: CredentialAuthProvider login — valid code, identical error on wrong/missing email, disabled block, multi-login sid, reset invalidation', () => {
  const store = new MockSheetStore();
  const secretStore = createMockSecretStore();
  const auth = new AuthService(store, { getActiveEmailFn: () => '', secretStore });

  const code1 = crypto.randomBytes(24).toString('base64url');
  const code2 = crypto.randomBytes(24).toString('base64url');
  seedUser(store, auth, { email: 'member@gmail.com', name: 'Member', role: 'USER', accessCode: code1 });
  seedUser(store, auth, {
    email: 'disabled@gmail.com',
    name: 'Disabled',
    role: 'USER',
    status: 'DISABLED',
    accessCode: code1,
  });

  // 1) Valid login issues token; repeated login issues distinct sid
  const l1 = auth.loginWithCredential({ email: 'member@gmail.com', accessCode: code1 });
  const l2 = auth.loginWithCredential({ email: 'member@gmail.com', accessCode: code1 });
  assert.ok(l1.sessionToken);
  assert.notEqual(l1.sid, l2.sid);

  // 2) Wrong code and non-existent email MUST return identical external error message
  let wrongCodeErr;
  let missingUserErr;
  try {
    auth.loginWithCredential({ email: 'member@gmail.com', accessCode: 'wrong-code' });
  } catch (e) {
    wrongCodeErr = e;
  }
  try {
    auth.loginWithCredential({ email: 'ghost@gmail.com', accessCode: code1 });
  } catch (e) {
    missingUserErr = e;
  }
  assert.equal(wrongCodeErr.code, 'AUTH_REQUIRED');
  assert.equal(missingUserErr.code, 'AUTH_REQUIRED');
  assert.equal(wrongCodeErr.message, missingUserErr.message);

  // 3) Disabled user blocked from logging in
  assert.throws(
    () => auth.loginWithCredential({ email: 'disabled@gmail.com', accessCode: code1 }),
    (err) => err instanceof AppError && err.code === 'ACCESS_DENIED'
  );

  // 4) Resetting access code invalidates BOTH old access code AND previously issued SessionToken
  auth.setUserAccessCode('member@gmail.com', code2, crypto.randomBytes(16).toString('hex'));
  assert.throws(
    () => auth.loginWithCredential({ email: 'member@gmail.com', accessCode: code1 }),
    (err) => err instanceof AppError && err.code === 'AUTH_REQUIRED'
  );
  assert.throws(
    () => auth.requireUser('USER', { sessionToken: l1.sessionToken }),
    (err) => err instanceof AppError && err.code === 'AUTH_REQUIRED'
  );
  const l3 = auth.loginWithCredential({ email: 'member@gmail.com', accessCode: code2 });
  assert.equal(auth.requireUser('USER', { sessionToken: l3.sessionToken }).email, 'member@gmail.com');
});
