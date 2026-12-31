/**
 * Server-side Authentication Providers (Workspace + Credential) & Shared Authorization Layer (SEC-001).
 *
 * Security Invariants (v1.3.5):
 * - NEVER trust client-supplied _clientEmail for any protected API.
 * - Both WorkspaceAuthProvider and CredentialAuthProvider feed into a single shared server-side
 *   Authorization check that always reads live Users.Status, Users.Role, and Users.Token_Version.
 * - Token role vs DB role mismatch (both USER->ADMIN and ADMIN->USER) ALWAYS rejects the old token
 *   and requires re-authentication.
 * - sid is for audit/correlation only and does not claim standalone replay protection.
 * - sessionStorage reduces persistence risk only and does not prevent same-origin XSS.
 */

var _resAuth = typeof require === 'function' ? require('../utils/Response.gs') : null;
var _idAuth = typeof require === 'function' ? require('../utils/IDGenerator.gs') : null;
var _nodeCryptoAuth = typeof require === 'function' ? require('node:crypto') : null;
var _AppErrorAuth = _resAuth ? _resAuth.AppError : AppError;
var _formatIsoAuth = _idAuth ? _idAuth.formatTaipeiIso : formatTaipeiIso;
var _genAudIdAuth = _idAuth ? _idAuth.generateAuditId : generateAuditId;

var EMAIL_REGEX_ = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
var DEFAULT_SESSION_TTL_MIN_ = 480; // 8 hours, no sliding renewal
var MIN_HIGH_ENTROPY_CHARS_ = 32; // >= 24 bytes in Base64URL (192 bits)
var DEFAULT_MAX_FAILS_ = 5;
var LOCKOUT_SCHEDULE_MS_ = [5 * 60 * 1000, 15 * 60 * 1000, 60 * 60 * 1000];
var DEFAULT_GLOBAL_MAX_PER_MIN_ = 60;
var DEFAULT_REG_MAX_PER_MIN_ = 10;

/**
 * Validates that a credential meets CSPRNG high-entropy format requirements (SEC-003).
 * Production credentials MUST be generated on a trusted admin machine using a verified CSPRNG
 * (e.g., `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`).
 * Rejects short PINs, numeric-only strings, timestamps, sequential/repeated characters.
 */
function validateHighEntropyCredential_(rawCode) {
  var code = String(rawCode || '');
  if (code.length < MIN_HIGH_ENTROPY_CHARS_) {
    throw new _AppErrorAuth(
      'INVALID_INPUT',
      '憑證長度不足（須由 CSPRNG 產生至少 24 bytes / 32 字元以上高熵隨機字串）。'
    );
  }
  if (/^\d+$/.test(code)) {
    throw new _AppErrorAuth('INVALID_INPUT', '禁止使用純數字或時間戳作為高熵憑證。');
  }
  if (/^(20\d{6}|1[678]\d{8})/.test(code)) {
    throw new _AppErrorAuth('INVALID_INPUT', '禁止使用時間戳前綴作為高熵憑證。');
  }
  var uniqueChars = {};
  for (var i = 0; i < code.length; i++) {
    uniqueChars[code.charAt(i)] = true;
  }
  if (Object.keys(uniqueChars).length < 10) {
    throw new _AppErrorAuth('INVALID_INPUT', '憑證字元熵值不足，請使用 CSPRNG 產生隨機密鑰。');
  }
}

function CredentialGuard_(store, secretStore, clockFn, options) {
  this.store = store;
  this.secretStore = secretStore;
  this.clockFn = clockFn || function () { return Date.now(); };
  var opts = options || {};
  this.maxFails = opts.maxFails || DEFAULT_MAX_FAILS_;
  this.globalMaxPerMin = opts.globalMaxPerMin || DEFAULT_GLOBAL_MAX_PER_MIN_;
}

CredentialGuard_.prototype._lockKey = function (email) {
  var norm = String(email || '').trim().toLowerCase();
  return 'AUTH_LOCKOUT_' + sha256Hex_(norm).slice(0, 24);
};

CredentialGuard_.prototype._readAccountState = function (email) {
  var raw = this.secretStore.get(this._lockKey(email));
  if (!raw) {
    return { failCount: 0, lockLevel: 0, lockedUntil: 0, manualUnlockRequired: false };
  }
  try {
    var parsed = JSON.parse(raw);
    return {
      failCount: Number(parsed.failCount || 0),
      lockLevel: Number(parsed.lockLevel || 0),
      lockedUntil: Number(parsed.lockedUntil || 0),
      manualUnlockRequired: Boolean(parsed.manualUnlockRequired),
    };
  } catch (e) {
    return { failCount: 0, lockLevel: 0, lockedUntil: 0, manualUnlockRequired: false };
  }
};

CredentialGuard_.prototype._writeAccountState = function (email, st) {
  this.secretStore.set(this._lockKey(email), JSON.stringify(st));
};

CredentialGuard_.prototype._isLocked = function (st, nowMs) {
  return Boolean(st.manualUnlockRequired) || (st.lockedUntil > 0 && nowMs < st.lockedUntil);
};

CredentialGuard_.prototype._appendAuthAudit = function (action, targetEmail, summary) {
  this.store.appendRecord('AuditLogs', {
    Audit_ID: _genAudIdAuth(),
    Timestamp: _formatIsoAuth(new Date(this.clockFn())),
    Action: action,
    Target_ID: targetEmail || 'SYSTEM',
    Operator_Email: targetEmail || 'anonymous',
    Operator_Name: targetEmail || 'anonymous',
    Summary: summary,
    Request_ID: '',
  });
};

/**
 * Checks per-account lockout first (anti-DoS: locked accounts do NOT extend lockout
 * and do NOT consume global normal-user rate quota), then checks global rate limit.
 */
CredentialGuard_.prototype.assertAllowedBeforeVerify = function (email) {
  var self = this;
  var nowMs = this.clockFn();
  return this.store.withLock(function () {
    var st = self._readAccountState(email);
    if (self._isLocked(st, nowMs)) {
      // Anti-DoS invariant: NEVER extend lockedUntil or increment lockLevel while locked
      throw new _AppErrorAuth(
        'ACCESS_DENIED',
        st.manualUnlockRequired
          ? '此帳號因多次驗證失敗已鎖定，請聯絡系統管理者進行人工解鎖。'
          : '驗證失敗次數過多，帳號暫時鎖定中，請稍後再試。',
        { locked: true, lockedUntil: st.lockedUntil, manualUnlockRequired: st.manualUnlockRequired }
      );
    }

    // Separate global rate limit (protects GAS quota without letting one locked account DoS everyone)
    var minuteBucket = Math.floor(nowMs / 60000);
    var globalRaw = self.secretStore.get('AUTH_RATE_GLOBAL');
    var gState = { bucket: minuteBucket, count: 0 };
    if (globalRaw) {
      try {
        var gp = JSON.parse(globalRaw);
        if (Number(gp.bucket) === minuteBucket) {
          gState.count = Number(gp.count || 0);
        }
      } catch (e) {}
    }
    if (gState.count >= self.globalMaxPerMin) {
      throw new _AppErrorAuth('LOCK_TIMEOUT', '系統驗證請求過於頻繁，請於 1 分鐘後重試。', {
        globalRateLimited: true,
      });
    }
    gState.count += 1;
    self.secretStore.set('AUTH_RATE_GLOBAL', JSON.stringify(gState));
  });
};

CredentialGuard_.prototype.recordFailure = function (email) {
  var self = this;
  var nowMs = this.clockFn();
  return this.store.withLock(function () {
    var st = self._readAccountState(email);
    if (self._isLocked(st, nowMs)) {
      return st;
    }
    st.failCount += 1;
    if (st.failCount >= self.maxFails) {
      st.failCount = 0;
      st.lockLevel += 1;
      if (st.lockLevel > LOCKOUT_SCHEDULE_MS_.length) {
        st.manualUnlockRequired = true;
        st.lockedUntil = 0;
      } else {
        st.lockedUntil = nowMs + LOCKOUT_SCHEDULE_MS_[st.lockLevel - 1];
      }
      self._writeAccountState(email, st);
      self._appendAuthAudit(
        'AUTH_LOCKOUT',
        email,
        '帳號連續驗證失敗達上限，觸發第 ' +
          st.lockLevel +
          ' 級鎖定' +
          (st.manualUnlockRequired ? '（須人工解鎖）' : '')
      );
      return st;
    }
    self._writeAccountState(email, st);
    self._appendAuthAudit('AUTH_FAILED', email, '憑證驗證失敗（累計 ' + st.failCount + ' 次）');
    return st;
  });
};

CredentialGuard_.prototype.recordSuccess = function (email, sid) {
  var self = this;
  return this.store.withLock(function () {
    self._writeAccountState(email, {
      failCount: 0,
      lockLevel: 0,
      lockedUntil: 0,
      manualUnlockRequired: false,
    });
    self._appendAuthAudit('AUTH_SUCCESS', email, '憑證驗證成功（sid: ' + (sid || '-') + '）');
  });
};

CredentialGuard_.prototype.unlockAccount = function (email, operatorEmail) {
  var self = this;
  var norm = String(email || '').trim().toLowerCase();
  if (!norm) {
    throw new _AppErrorAuth('INVALID_INPUT', '請提供欲解鎖之帳號 Email。');
  }
  return this.store.withLock(function () {
    self._writeAccountState(norm, {
      failCount: 0,
      lockLevel: 0,
      lockedUntil: 0,
      manualUnlockRequired: false,
    });
    self._appendAuthAudit(
      'AUTH_UNLOCK',
      norm,
      '管理者人工解除帳號鎖定（執行者：' + (operatorEmail || 'script-editor') + '）'
    );
    return { email: norm, unlocked: true };
  });
};

function bytesToHex_(bytes) {
  var out = '';
  for (var i = 0; i < bytes.length; i++) {
    var b = bytes[i] < 0 ? bytes[i] + 256 : bytes[i];
    out += (b < 16 ? '0' : '') + b.toString(16);
  }
  return out;
}

function sha256Hex_(inputStr) {
  var s = String(inputStr || '');
  if (_nodeCryptoAuth) {
    return _nodeCryptoAuth.createHash('sha256').update(s, 'utf8').digest('hex');
  }
  var digest = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    s,
    Utilities.Charset.UTF_8
  );
  return bytesToHex_(digest);
}

function base64UrlEncodeUtf8_(str) {
  var s = String(str || '');
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(s, 'utf8').toString('base64url');
  }
  return Utilities.base64EncodeWebSafe(s, Utilities.Charset.UTF_8).replace(/=+$/, '');
}

function base64UrlDecodeUtf8_(b64url) {
  var s = String(b64url || '');
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(s, 'base64url').toString('utf8');
  }
  var pad = s.length % 4;
  var padded = pad === 0 ? s : s + '===='.slice(pad);
  var bytes = Utilities.base64DecodeWebSafe(padded);
  return Utilities.newBlob(bytes).getDataAsString('UTF-8');
}

function hmacSha256B64Url_(message, secret) {
  var msg = String(message || '');
  var key = String(secret || '');
  if (_nodeCryptoAuth) {
    return _nodeCryptoAuth.createHmac('sha256', key).update(msg, 'utf8').digest('base64url');
  }
  var sigBytes = Utilities.computeHmacSha256Signature(msg, key, Utilities.Charset.UTF_8);
  return Utilities.base64EncodeWebSafe(sigBytes).replace(/=+$/, '');
}

function constantTimeEqual_(a, b) {
  var sa = String(a || '');
  var sb = String(b || '');
  if (sa.length !== sb.length) return false;
  var diff = 0;
  for (var i = 0; i < sa.length; i++) {
    diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  }
  return diff === 0;
}

function createDefaultSecretStore_() {
  var mem = {};
  return {
    get: function (key) {
      if (typeof PropertiesService !== 'undefined' && PropertiesService.getScriptProperties) {
        return PropertiesService.getScriptProperties().getProperty(key) || '';
      }
      return mem[key] || '';
    },
    set: function (key, val) {
      if (typeof PropertiesService !== 'undefined' && PropertiesService.getScriptProperties) {
        PropertiesService.getScriptProperties().setProperty(key, String(val));
        return;
      }
      mem[key] = String(val);
    },
  };
}

function newSessionId_() {
  if (_nodeCryptoAuth) {
    return 'sid_' + _nodeCryptoAuth.randomBytes(12).toString('hex');
  }
  return 'sid_' + Utilities.getUuid().replace(/-/g, '').slice(0, 24);
}

function WorkspaceAuthProvider_(store, getActiveEmailFn) {
  this.store = store;
  this.getActiveEmailFn =
    getActiveEmailFn ||
    function () {
      if (typeof Session !== 'undefined' && Session.getActiveUser) {
        return Session.getActiveUser().getEmail() || '';
      }
      return '';
    };
}

WorkspaceAuthProvider_.prototype.authenticate = function () {
  var sessionEmail = String(this.getActiveEmailFn() || '').trim().toLowerCase();
  if (!sessionEmail) return null;
  var allowedDomain = String(this.store.getSetting('ALLOWED_DOMAIN', '') || '')
    .trim()
    .toLowerCase();
  if (allowedDomain) {
    var parts = sessionEmail.split('@');
    var domain = parts.length === 2 ? parts[1] : '';
    if (domain !== allowedDomain) {
      throw new _AppErrorAuth('ACCESS_DENIED', '您的網域不在系統允許清單內。');
    }
  }
  return { provider: 'WORKSPACE', email: sessionEmail, tokenPayload: null };
};

function CredentialAuthProvider_(store, secretStore, clockFn) {
  this.store = store;
  this.secretStore = secretStore;
  this.clockFn = clockFn || function () { return Date.now(); };
}

CredentialAuthProvider_.prototype._getSigningSecret = function () {
  var secret = String(this.secretStore.get('SESSION_HMAC_SECRET') || '').trim();
  if (!secret) {
    throw new _AppErrorAuth(
      'AUTH_REQUIRED',
      '系統尚未設定 SESSION_HMAC_SECRET，無法簽發或驗證 Session Token。'
    );
  }
  return secret;
};

CredentialAuthProvider_.prototype._getPepper = function () {
  return String(this.secretStore.get('AUTH_PEPPER') || '');
};

CredentialAuthProvider_.prototype.hashAccessCode = function (salt, rawCode) {
  var cleanSalt = String(salt || '').trim();
  var code = String(rawCode || '');
  if (!cleanSalt || !code) {
    throw new _AppErrorAuth('INVALID_INPUT', '缺少憑證 Salt 或存取碼。');
  }
  var pepper = this._getPepper();
  var digest = sha256Hex_(cleanSalt + ':' + pepper + ':' + code);
  return 'v1$' + cleanSalt + '$' + digest;
};

CredentialAuthProvider_.prototype.verifyAccessCodeHash = function (storedHash, rawCode) {
  var stored = String(storedHash || '').trim();
  var parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'v1' || !parts[1] || !parts[2]) {
    return false;
  }
  var expected = this.hashAccessCode(parts[1], rawCode);
  return constantTimeEqual_(stored, expected);
};

CredentialAuthProvider_.prototype.issueSessionToken = function (userRow) {
  var secret = this._getSigningSecret();
  var ttlMin = parseInt(this.store.getSetting('SESSION_TTL_MINUTES', String(DEFAULT_SESSION_TTL_MIN_)), 10);
  if (isNaN(ttlMin) || ttlMin <= 0) ttlMin = DEFAULT_SESSION_TTL_MIN_;

  var nowMs = this.clockFn();
  var payload = {
    sid: newSessionId_(),
    sub: String(userRow.Email || '').trim().toLowerCase(),
    role: String(userRow.Role || 'USER').trim().toUpperCase(),
    ver: Math.max(1, parseInt(userRow.Token_Version, 10) || 1),
    iat: nowMs,
    exp: nowMs + ttlMin * 60 * 1000,
  };
  var encodedPayload = base64UrlEncodeUtf8_(JSON.stringify(payload));
  var sig = hmacSha256B64Url_(encodedPayload, secret);
  return {
    token: encodedPayload + '.' + sig,
    payload: payload,
  };
};

CredentialAuthProvider_.prototype.verifySessionToken = function (rawToken) {
  var token = String(rawToken || '').trim();
  if (!token) return null;
  var dotIdx = token.indexOf('.');
  if (dotIdx <= 0 || dotIdx !== token.lastIndexOf('.')) {
    throw new _AppErrorAuth('AUTH_REQUIRED', '無效的登入憑證，請重新登入。', { loginRequired: true });
  }
  var encodedPayload = token.slice(0, dotIdx);
  var providedSig = token.slice(dotIdx + 1);
  var secret = this._getSigningSecret();
  var expectedSig = hmacSha256B64Url_(encodedPayload, secret);
  if (!constantTimeEqual_(providedSig, expectedSig)) {
    throw new _AppErrorAuth('AUTH_REQUIRED', '登入憑證簽章無效或已撤銷，請重新登入。', {
      loginRequired: true,
    });
  }

  var parsed;
  try {
    parsed = JSON.parse(base64UrlDecodeUtf8_(encodedPayload));
  } catch (e) {
    throw new _AppErrorAuth('AUTH_REQUIRED', '登入憑證格式損毀，請重新登入。', { loginRequired: true });
  }

  if (!parsed || !parsed.sub || !parsed.exp || !parsed.sid) {
    throw new _AppErrorAuth('AUTH_REQUIRED', '登入憑證內容不完整，請重新登入。', {
      loginRequired: true,
    });
  }
  if (this.clockFn() >= Number(parsed.exp)) {
    throw new _AppErrorAuth('AUTH_REQUIRED', '登入憑證已過期，請重新登入。', { loginRequired: true });
  }

  return {
    provider: 'CREDENTIAL',
    email: String(parsed.sub).trim().toLowerCase(),
    tokenPayload: parsed,
  };
};

function AuthService(store, optionsOrEmailFn) {
  this.store = store;
  var opts =
    typeof optionsOrEmailFn === 'function'
      ? { getActiveEmailFn: optionsOrEmailFn }
      : optionsOrEmailFn || {};
  this.secretStore = opts.secretStore || createDefaultSecretStore_();
  this.clockFn = opts.clockFn || function () { return Date.now(); };
  this.workspaceProvider = new WorkspaceAuthProvider_(store, opts.getActiveEmailFn);
  this.credentialProvider = new CredentialAuthProvider_(store, this.secretStore, this.clockFn);
  this.credentialGuard = new CredentialGuard_(store, this.secretStore, this.clockFn, {
    maxFails: opts.maxFails,
    globalMaxPerMin: opts.globalMaxPerMin,
  });
  this.regMaxPerMin = opts.regMaxPerMin || DEFAULT_REG_MAX_PER_MIN_;
}

AuthService.prototype._findUsersByEmail = function (email) {
  var norm = String(email || '').trim().toLowerCase();
  if (!norm) return [];
  var users = this.store.getAllRecords('Users');
  var matches = [];
  for (var i = 0; i < users.length; i++) {
    if (String(users[i].Email || '').trim().toLowerCase() === norm) {
      matches.push(users[i]);
    }
  }
  return matches;
};

AuthService.prototype._findUniqueUserByEmail = function (email) {
  var matches = this._findUsersByEmail(email);
  if (matches.length === 0) return null;
  if (matches.length > 1) {
    throw new _AppErrorAuth('ACCESS_DENIED', '帳號資料異常（重複帳號），請聯絡系統管理者。');
  }
  return matches[0];
};

AuthService.prototype.setUserAccessCode = function (email, rawAccessCode, salt) {
  var self = this;
  var normEmail = String(email || '').trim().toLowerCase();
  if (!normEmail || !EMAIL_REGEX_.test(normEmail)) {
    throw new _AppErrorAuth('INVALID_INPUT', '無效的使用者 Email。');
  }
  validateHighEntropyCredential_(rawAccessCode);
  var hash = this.credentialProvider.hashAccessCode(salt, rawAccessCode);
  return this.store.withLock(function () {
    var existing = self._findUniqueUserByEmail(normEmail);
    if (!existing) {
      throw new _AppErrorAuth('INVALID_INPUT', '找不到指定使用者：' + normEmail);
    }
    var nextVer = (parseInt(existing.Token_Version, 10) || 1) + 1;
    var updated = {
      Email: existing.Email,
      Name: existing.Name,
      Role: existing.Role,
      Status: existing.Status,
      Access_Code_Hash: hash,
      Token_Version: nextVer,
      Created_At: existing.Created_At || '',
      Updated_At: _formatIsoAuth(new Date(self.clockFn())),
    };
    self.store.upsertByKey('Users', 'Email', updated);
    self.store.appendRecord('AuditLogs', {
      Audit_ID: _genAudIdAuth(),
      Timestamp: _formatIsoAuth(new Date(self.clockFn())),
      Action: 'CREDENTIAL_RESET',
      Target_ID: normEmail,
      Operator_Email: 'system-admin',
      Operator_Name: 'system-admin',
      Summary: '已重設高熵存取碼並遞增 Token_Version 至 ' + nextVer,
      Request_ID: '',
    });
    return { email: normEmail, tokenVersion: nextVer };
  });
};

AuthService.prototype.unlockAccount = function (email, operatorEmail) {
  return this.credentialGuard.unlockAccount(email, operatorEmail);
};

AuthService.prototype.updateUserRole = function (email, nextRole) {
  var self = this;
  var normEmail = String(email || '').trim().toLowerCase();
  var role = String(nextRole || '').trim().toUpperCase();
  if (role !== 'USER' && role !== 'ADMIN') {
    throw new _AppErrorAuth('INVALID_INPUT', '無效的角色：' + role);
  }
  return this.store.withLock(function () {
    var existing = self._findUniqueUserByEmail(normEmail);
    if (!existing) {
      throw new _AppErrorAuth('INVALID_INPUT', '找不到指定使用者：' + normEmail);
    }
    var nextVer = (parseInt(existing.Token_Version, 10) || 1) + 1;
    var updated = {
      Email: existing.Email,
      Name: existing.Name,
      Role: role,
      Status: existing.Status,
      Access_Code_Hash: existing.Access_Code_Hash || '',
      Token_Version: nextVer,
      Created_At: existing.Created_At || '',
      Updated_At: _formatIsoAuth(),
    };
    self.store.upsertByKey('Users', 'Email', updated);
    return { email: normEmail, role: role, tokenVersion: nextVer };
  });
};

AuthService.prototype.bumpTokenVersion = function (email) {
  var self = this;
  var normEmail = String(email || '').trim().toLowerCase();
  return this.store.withLock(function () {
    var existing = self._findUniqueUserByEmail(normEmail);
    if (!existing) {
      throw new _AppErrorAuth('INVALID_INPUT', '找不到指定使用者：' + normEmail);
    }
    var nextVer = (parseInt(existing.Token_Version, 10) || 1) + 1;
    var updated = {
      Email: existing.Email,
      Name: existing.Name,
      Role: existing.Role,
      Status: existing.Status,
      Access_Code_Hash: existing.Access_Code_Hash || '',
      Token_Version: nextVer,
      Created_At: existing.Created_At || '',
      Updated_At: _formatIsoAuth(),
    };
    self.store.upsertByKey('Users', 'Email', updated);
    return { email: normEmail, tokenVersion: nextVer };
  });
};

/**
 * CredentialAuthProvider login entry (SEC-001 + SEC-003):
 * Enforces per-account lockout (anti-DoS: no extension while locked), separate global rate limit,
 * identical external error messages for non-existent email and wrong code, and audit logging.
 */
AuthService.prototype.loginWithCredential = function (payload) {
  var p = payload || {};
  var email = String(p.email || '').trim().toLowerCase();
  var accessCode = String(p.accessCode || '');
  var GENERIC_CRED_ERR = '帳號或存取碼錯誤。';

  if (!email || !EMAIL_REGEX_.test(email) || !accessCode) {
    throw new _AppErrorAuth('AUTH_REQUIRED', GENERIC_CRED_ERR, { loginRequired: true });
  }

  this.credentialGuard.assertAllowedBeforeVerify(email);

  var found = this._findUniqueUserByEmail(email);
  if (!found || !found.Access_Code_Hash) {
    this.credentialGuard.recordFailure(email);
    throw new _AppErrorAuth('AUTH_REQUIRED', GENERIC_CRED_ERR, { loginRequired: true });
  }
  if (String(found.Status || '').toUpperCase() !== 'ACTIVE') {
    this.credentialGuard.recordFailure(email);
    throw new _AppErrorAuth('ACCESS_DENIED', '您的帳號已停用，請聯絡系統管理者。');
  }
  if (!this.credentialProvider.verifyAccessCodeHash(found.Access_Code_Hash, accessCode)) {
    this.credentialGuard.recordFailure(email);
    throw new _AppErrorAuth('AUTH_REQUIRED', GENERIC_CRED_ERR, { loginRequired: true });
  }

  var issued = this.credentialProvider.issueSessionToken(found);
  this.credentialGuard.recordSuccess(email, issued.payload.sid);
  return {
    sessionToken: issued.token,
    sid: issued.payload.sid,
    expiresAt: issued.payload.exp,
    user: {
      email: email,
      name: String(found.Name || email),
      role: String(found.Role || 'USER').toUpperCase(),
      status: 'ACTIVE',
      authProvider: 'CREDENTIAL',
    },
  };
};

AuthService.prototype._checkSelfRegRateLimit = function () {
  var nowMs = this.clockFn();
  var minuteBucket = Math.floor(nowMs / 60000);
  var raw = this.secretStore.get('AUTH_REG_RATE');
  var st = { bucket: minuteBucket, count: 0 };
  if (raw) {
    try {
      var parsed = JSON.parse(raw);
      if (Number(parsed.bucket) === minuteBucket) {
        st.count = Number(parsed.count || 0);
      }
    } catch (e) {}
  }
  if (st.count >= this.regMaxPerMin) {
    return false;
  }
  st.count += 1;
  this.secretStore.set('AUTH_REG_RATE', JSON.stringify(st));
  return true;
};

AuthService.prototype.registerSelfUser = function (payload) {
  var self = this;
  var p = payload || {};
  var wsIdentity = this.workspaceProvider.authenticate();
  var sessionEmail = wsIdentity ? wsIdentity.email : '';
  var submittedEmail = String(p.email || '').trim().toLowerCase();
  var email = sessionEmail || submittedEmail;
  var name = String(p.name || '').trim();

  // SEC-005: Default-closed self-registration toggle
  if (this.store.getSetting('ALLOW_SELF_REGISTRATION', 'FALSE') !== 'TRUE') {
    this.credentialGuard._appendAuthAudit(
      'REGISTER_REJECTED',
      email || 'anonymous',
      '自助註冊已關閉（ALLOW_SELF_REGISTRATION=FALSE）'
    );
    throw new _AppErrorAuth('ACCESS_DENIED', '系統目前未開放自助註冊，請聯絡系統管理者建立帳號。');
  }

  // SEC-005: Reject any attempt to self-assign ADMIN or non-USER role
  if (p.role !== undefined && String(p.role || '').trim().toUpperCase() !== 'USER') {
    this.credentialGuard._appendAuthAudit(
      'REGISTER_REJECTED',
      email || 'anonymous',
      '自助註冊拒絕：禁止自行指定非 USER 角色'
    );
    throw new _AppErrorAuth('ACCESS_DENIED', '自助註冊禁止自行指定管理權限角色。');
  }

  if (!email || !EMAIL_REGEX_.test(email)) {
    throw new _AppErrorAuth('INVALID_INPUT', '請輸入有效的 Email 帳號。');
  }
  if (!name || name.length > 60) {
    throw new _AppErrorAuth('INVALID_INPUT', '請輸入您的姓名（1～60 字）。');
  }

  // SEC-005: Optional invite code hash verification (stored in PropertiesService)
  var inviteHash = String(this.secretStore.get('SELF_REG_INVITE_HASH') || '').trim();
  if (inviteHash) {
    if (!this.credentialProvider.verifyAccessCodeHash(inviteHash, String(p.inviteCode || ''))) {
      this.credentialGuard._appendAuthAudit(
        'REGISTER_REJECTED',
        email,
        '自助註冊拒絕：邀請碼無效或缺少邀請碼'
      );
      throw new _AppErrorAuth('ACCESS_DENIED', '自助註冊邀請碼錯誤或未提供。');
    }
  }

  return this.store.withLock(function () {
    if (!self._checkSelfRegRateLimit()) {
      self.credentialGuard._appendAuthAudit(
        'REGISTER_REJECTED',
        email,
        '自助註冊拒絕：超過每分鐘頻率上限'
      );
      throw new _AppErrorAuth('LOCK_TIMEOUT', '自助註冊請求過於頻繁，請於 1 分鐘後重試。');
    }

    var existing = self._findUniqueUserByEmail(email);
    if (existing) {
      if (String(existing.Status || '').toUpperCase() !== 'ACTIVE') {
        self.credentialGuard._appendAuthAudit(
          'REGISTER_REJECTED',
          email,
          '自助註冊拒絕：帳號已停用，禁止重新啟用'
        );
        throw new _AppErrorAuth('ACCESS_DENIED', '此帳號已被管理者停用，無法重新啟用。');
      }
      var existingRole = String(existing.Role || 'USER').toUpperCase();
      var effectiveRole = sessionEmail && existingRole === 'ADMIN' ? 'ADMIN' : 'USER';
      return {
        email: email,
        name: String(existing.Name || name),
        role: effectiveRole,
        status: 'ACTIVE',
        registered: false,
      };
    }

    var now = _formatIsoAuth(new Date(self.clockFn()));
    self.store.appendRecord('Users', {
      Email: email,
      Name: name,
      Role: 'USER',
      Status: 'ACTIVE',
      Access_Code_Hash: '',
      Token_Version: 1,
      Created_At: now,
      Updated_At: now,
    });
    self.credentialGuard._appendAuthAudit('REGISTER_SUCCESS', email, '完成自助註冊（Role=USER）');
    return {
      email: email,
      name: name,
      role: 'USER',
      status: 'ACTIVE',
      registered: true,
    };
  });
};

/**
 * Shared server-side Authorization gate (SEC-001).
 * NEVER trusts client-supplied _clientEmail.
 */
AuthService.prototype.requireUser = function (requiredRole, authContext) {
  var ctx = authContext && typeof authContext === 'object' ? authContext : {};
  var identity = this.workspaceProvider.authenticate();
  if (!identity && ctx.sessionToken) {
    identity = this.credentialProvider.verifySessionToken(ctx.sessionToken);
  }
  if (!identity) {
    throw new _AppErrorAuth('AUTH_REQUIRED', '請先登入驗證身分後再操作。', {
      loginRequired: true,
    });
  }

  var found = this._findUniqueUserByEmail(identity.email);
  if (!found) {
    throw new _AppErrorAuth('AUTH_REQUIRED', '您的帳號尚未開通，請聯絡系統管理者。', {
      loginRequired: true,
    });
  }
  if (String(found.Status || '').toUpperCase() !== 'ACTIVE') {
    throw new _AppErrorAuth('ACCESS_DENIED', '您的帳號已停用，請聯絡系統管理者。');
  }

  var dbRole = String(found.Role || '').toUpperCase();
  if (dbRole !== 'USER' && dbRole !== 'ADMIN') {
    throw new _AppErrorAuth('ACCESS_DENIED', '無效的使用者角色設定。');
  }

  // Credential Token strict lifecycle & role consistency checks (v1.3.5)
  if (identity.provider === 'CREDENTIAL' && identity.tokenPayload) {
    var dbTokenVer = Math.max(1, parseInt(found.Token_Version, 10) || 1);
    if (Number(identity.tokenPayload.ver) !== dbTokenVer) {
      throw new _AppErrorAuth('AUTH_REQUIRED', '您的登入憑證已撤銷或失效，請重新登入。', {
        loginRequired: true,
      });
    }
    var tokenRole = String(identity.tokenPayload.role || '').toUpperCase();
    // 2x2 Role Mismatch Matrix: both USER->ADMIN and ADMIN->USER MUST reject old token
    if (tokenRole !== dbRole) {
      var code = requiredRole === 'ADMIN' && dbRole !== 'ADMIN' ? 'ACCESS_DENIED' : 'AUTH_REQUIRED';
      throw new _AppErrorAuth(code, '您的權限角色已變更，請重新登入以取得最新憑證。', {
        loginRequired: true,
        roleChanged: true,
      });
    }
  }

  if (requiredRole === 'ADMIN' && dbRole !== 'ADMIN') {
    throw new _AppErrorAuth('ACCESS_DENIED', '此操作僅限管理者 (ADMIN) 執行。');
  }

  return {
    email: identity.email,
    name: String(found.Name || identity.email),
    role: dbRole,
    status: 'ACTIVE',
    authProvider: identity.provider,
    sid: identity.tokenPayload ? identity.tokenPayload.sid : '',
  };
};

// Retained temporarily for compatibility until Phase 1 Step 4 (SEC-003) replaces shared PIN
AuthService.prototype.verifyAdminPin = function (authContext) {
  return this.requireUser('ADMIN', authContext);
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    AuthService: AuthService,
    WorkspaceAuthProvider_: WorkspaceAuthProvider_,
    CredentialAuthProvider_: CredentialAuthProvider_,
  };
}
