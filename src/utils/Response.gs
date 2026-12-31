/**
 * Unified API Response, Fail-Closed Domain Error & GAS Date Sanitizer.
 * Prevents google.script.run from silently returning null when nested Date objects exist.
 */

var _idRes = typeof require === 'function' ? require('./IDGenerator.gs') : null;
var _formatIsoRes = _idRes ? _idRes.formatTaipeiIso : typeof formatTaipeiIso === 'function' ? formatTaipeiIso : null;

function AppError(code, message, details) {
  this.name = 'AppError';
  this.code = code || 'WRITE_FAILED';
  this.message = message || '系統發生錯誤，請稍後再試。';
  this.details = details || null;
}
AppError.prototype = Object.create(Error.prototype);
AppError.prototype.constructor = AppError;

function sanitizeForGas_(value) {
  if (value === null || value === undefined) return value;
  if (value instanceof Date) {
    return _formatIsoRes ? _formatIsoRes(value) : value.toISOString();
  }
  if (Array.isArray(value)) {
    return value.map(sanitizeForGas_);
  }
  if (typeof value === 'object') {
    var out = {};
    var keys = Object.keys(value);
    for (var i = 0; i < keys.length; i++) {
      out[keys[i]] = sanitizeForGas_(value[keys[i]]);
    }
    return out;
  }
  return value;
}

function okResponse(data) {
  return {
    success: true,
    data: data !== undefined ? sanitizeForGas_(data) : {},
    error: null,
  };
}

function errorResponse(code, message, details) {
  var errObj = {
    code: String(code || 'WRITE_FAILED'),
    message: String(message || '系統發生錯誤，請稍後再試。'),
  };
  if (details && typeof details === 'object') {
    errObj.details = sanitizeForGas_(details);
  }
  return {
    success: false,
    data: null,
    error: errObj,
  };
}

function handleApiError(err) {
  if (err && err.name === 'AppError') {
    return errorResponse(err.code, err.message, err.details);
  }
  return errorResponse('WRITE_FAILED', '系統處理發生異常，請聯絡管理者檢查。');
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    AppError: AppError,
    sanitizeForGas_: sanitizeForGas_,
    okResponse: okResponse,
    errorResponse: errorResponse,
    handleApiError: handleApiError,
  };
}
