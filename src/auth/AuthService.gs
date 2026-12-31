/**
 * Server-side Authentication, Self-Service USER Registration & Dual-Factor ADMIN Unlock.
 *
 * Security Invariants:
 * - Self-registration always assigns Role='USER', Status='ACTIVE' and never reactivates DISABLED users.
 * - ADMIN actions require either trusted server Session email (Role=ADMIN)
 *   OR consumer @gmail.com fallback satisfying BOTH Users.Role=ADMIN (ACTIVE) AND Settings.ADMIN_PIN.
 */

var _resAuth = typeof require === 'function' ? require('../utils/Response.gs') : null;
var _idAuth = typeof require === 'function' ? require('../utils/IDGenerator.gs') : null;
var _AppErrorAuth = _resAuth ? _resAuth.AppError : AppError;
var _formatIsoAuth = _idAuth ? _idAuth.formatTaipeiIso : formatTaipeiIso;

var EMAIL_REGEX_ = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function AuthService(store, getActiveEmailFn) {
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

AuthService.prototype._findUserByEmail = function (email) {
  var norm = String(email || '').trim().toLowerCase();
  if (!norm) return null;
  var users = this.store.getAllRecords('Users');
  for (var i = 0; i < users.length; i++) {
    if (String(users[i].Email || '').trim().toLowerCase() === norm) {
      return users[i];
    }
  }
  return null;
};

AuthService.prototype._verifyAdminPin = function (adminPin) {
  var configuredPin = String(this.store.getSetting('ADMIN_PIN', '') || '').trim();
  var providedPin = String(adminPin || '').trim();
  if (!configuredPin || !providedPin) return false;
  return providedPin === configuredPin;
};

AuthService.prototype.registerSelfUser = function (payload) {
  var self = this;
  var sessionEmail = String(this.getActiveEmailFn() || '').trim().toLowerCase();
  var submittedEmail = String((payload && payload.email) || '').trim().toLowerCase();
  var email = sessionEmail || submittedEmail;
  var name = String((payload && payload.name) || '').trim();

  if (!email || !EMAIL_REGEX_.test(email)) {
    throw new _AppErrorAuth('INVALID_INPUT', '請輸入有效的 Email 帳號。');
  }
  if (!name || name.length > 60) {
    throw new _AppErrorAuth('INVALID_INPUT', '請輸入您的姓名（1～60 字）。');
  }

  return this.store.withLock(function () {
    var existing = self._findUserByEmail(email);
    if (existing) {
      if (String(existing.Status || '').toUpperCase() !== 'ACTIVE') {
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

    var now = _formatIsoAuth();
    self.store.appendRecord('Users', {
      Email: email,
      Name: name,
      Role: 'USER',
      Status: 'ACTIVE',
      Created_At: now,
      Updated_At: now,
    });
    return {
      email: email,
      name: name,
      role: 'USER',
      status: 'ACTIVE',
      registered: true,
    };
  });
};

AuthService.prototype.verifyAdminPin = function (clientEmail, adminPin) {
  return this.requireUser('ADMIN', clientEmail, adminPin);
};

AuthService.prototype.requireUser = function (requiredRole, clientEmail, adminPin) {
  var sessionEmail = String(this.getActiveEmailFn() || '').trim().toLowerCase();
  var fallbackEmail = String(clientEmail || '').trim().toLowerCase();

  if (requiredRole === 'ADMIN') {
    if (sessionEmail) {
      var sessionAdmin = this._findUserByEmail(sessionEmail);
      if (!sessionAdmin || String(sessionAdmin.Status || '').toUpperCase() !== 'ACTIVE') {
        throw new _AppErrorAuth('ACCESS_DENIED', '您的帳號尚未開通或已停用。');
      }
      if (String(sessionAdmin.Role || '').toUpperCase() !== 'ADMIN') {
        throw new _AppErrorAuth('ACCESS_DENIED', '此操作僅限管理者 (ADMIN) 執行。');
      }
      return {
        email: sessionEmail,
        name: String(sessionAdmin.Name || sessionEmail),
        role: 'ADMIN',
        status: 'ACTIVE',
        unlockedByPin: false,
      };
    }

    if (!fallbackEmail) {
      throw new _AppErrorAuth('AUTH_REQUIRED', '管理者操作必須先完成基本資料登記。');
    }
    var fallbackAdmin = this._findUserByEmail(fallbackEmail);
    if (!fallbackAdmin || String(fallbackAdmin.Status || '').toUpperCase() !== 'ACTIVE') {
      throw new _AppErrorAuth('ACCESS_DENIED', '您的帳號尚未開通或已停用。');
    }
    if (String(fallbackAdmin.Role || '').toUpperCase() !== 'ADMIN') {
      throw new _AppErrorAuth('ACCESS_DENIED', '此操作僅限管理者 (ADMIN) 執行。');
    }
    var configuredPin = String(this.store.getSetting('ADMIN_PIN', '') || '').trim();
    if (!configuredPin) {
      throw new _AppErrorAuth(
        'ACCESS_DENIED',
        '系統尚未在 Settings 設定 ADMIN_PIN，目前僅限部署者進入管理後台。'
      );
    }
    if (!this._verifyAdminPin(adminPin)) {
      throw new _AppErrorAuth('ACCESS_DENIED', '管理者驗證碼 (PIN) 錯誤或尚未解鎖。', {
        adminPinRequired: true,
      });
    }
    return {
      email: fallbackEmail,
      name: String(fallbackAdmin.Name || fallbackEmail),
      role: 'ADMIN',
      status: 'ACTIVE',
      unlockedByPin: true,
    };
  }

  var effectiveEmail = sessionEmail || fallbackEmail;
  if (!effectiveEmail) {
    throw new _AppErrorAuth('AUTH_REQUIRED', '首次使用請先完成基本資料登記。', {
      registrationRequired: true,
      sessionEmail: '',
    });
  }

  var found = this._findUserByEmail(effectiveEmail);
  if (!found) {
    throw new _AppErrorAuth('AUTH_REQUIRED', '首次使用請先填寫您的 Email 與姓名完成登記。', {
      registrationRequired: true,
      sessionEmail: sessionEmail,
    });
  }
  if (String(found.Status || '').toUpperCase() !== 'ACTIVE') {
    throw new _AppErrorAuth('ACCESS_DENIED', '您的帳號已停用，請聯絡系統管理者。');
  }

  var storedRole = String(found.Role || '').toUpperCase();
  if (storedRole !== 'USER' && storedRole !== 'ADMIN') {
    throw new _AppErrorAuth('ACCESS_DENIED', '無效的使用者角色設定。');
  }

  var pinVerified = !sessionEmail && storedRole === 'ADMIN' && this._verifyAdminPin(adminPin);
  var effectiveRole = (sessionEmail && storedRole === 'ADMIN') || pinVerified ? 'ADMIN' : 'USER';
  var canUnlockAdmin = !sessionEmail && storedRole === 'ADMIN' && !pinVerified;

  return {
    email: effectiveEmail,
    name: String(found.Name || effectiveEmail),
    role: effectiveRole,
    status: 'ACTIVE',
    canUnlockAdmin: canUnlockAdmin,
    unlockedByPin: pinVerified,
  };
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { AuthService: AuthService };
}
