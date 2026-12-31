/**
 * Collision-Free Type-Tagged Canonical Serializer & Payload Hash (REL-002, v1.3.5).
 *
 * All top-level functions end with "_" so they are never exposed to google.script.run (SEC-004).
 *
 * Guarantees:
 * - Every value (including plain objects and arrays) is encoded as [typeTag, encodedValue],
 *   physically separating special types (undefined, Date) from business objects.
 * - Plain objects include ONLY own enumerable string keys sorted by locale-independent UTF-16
 *   code unit order; inherited properties ignored; Symbol keys & Getter/Setter accessors rejected.
 * - Arrays preserve order; sparse arrays (holes) & custom non-index array properties rejected.
 * - Unsupported types (NaN, Infinity, BigInt, Function, Symbol, Invalid Date, lone surrogates,
 *   circular references, non-plain objects like RegExp/Map/Set) throw AppError('INVALID_INPUT').
 * - Independent serializer outputs compact UTF-8 bytes without relying on default JSON.stringify().
 */

var _resCan = typeof require === 'function' ? require('./Response.gs') : null;
var _nodeCryptoCan = typeof require === 'function' ? require('node:crypto') : null;
var _AppErrorCan = _resCan ? _resCan.AppError : AppError;

var TRANSPORT_CONTROL_KEYS_ = {
  requestId: true,
  sessionToken: true,
  _sessionToken: true,
  _clientEmail: true,
  _adminPin: true,
};

function hasLoneSurrogate_(str) {
  for (var i = 0; i < str.length; i++) {
    var code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 >= str.length) return true;
      var next = str.charCodeAt(i + 1);
      if (next < 0xdc00 || next > 0xdfff) return true;
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function escapeCanonicalString_(str) {
  if (hasLoneSurrogate_(str)) {
    throw new _AppErrorCan('INVALID_INPUT', '字串包含不合法之孤立代理對（Lone Surrogate）。');
  }
  var out = '"';
  for (var i = 0; i < str.length; i++) {
    var ch = str.charAt(i);
    var code = str.charCodeAt(i);
    if (ch === '"') out += '\\"';
    else if (ch === '\\') out += '\\\\';
    else if (code === 0x08) out += '\\b';
    else if (code === 0x0c) out += '\\f';
    else if (code === 0x0a) out += '\\n';
    else if (code === 0x0d) out += '\\r';
    else if (code === 0x09) out += '\\t';
    else if (code < 0x20) {
      var hex = code.toString(16);
      out += '\\u' + '0000'.slice(hex.length) + hex;
    } else {
      out += ch;
    }
  }
  return out + '"';
}

function compareUtf16CodeUnits_(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function isPlainObject_(val) {
  if (typeof val !== 'object' || val === null) return false;
  var proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function canonicalTypeEncode_(val, seen) {
  var visited = seen || [];

  if (val === null) return ['null', null];
  if (val === undefined) return ['undef', null];

  var t = typeof val;
  if (t === 'boolean') return ['bool', val];
  if (t === 'string') {
    if (hasLoneSurrogate_(val)) {
      throw new _AppErrorCan('INVALID_INPUT', '字串包含不合法之孤立代理對（Lone Surrogate）。');
    }
    return ['str', val];
  }
  if (t === 'number') {
    if (!Number.isFinite(val)) {
      throw new _AppErrorCan('INVALID_INPUT', '不支援非有限數字（NaN / Infinity）進行 Hash 計算。');
    }
    return ['num', val === 0 ? 0 : val];
  }
  if (t === 'bigint' || t === 'function' || t === 'symbol') {
    throw new _AppErrorCan('INVALID_INPUT', '不支援的資料型別：' + t);
  }

  if (val instanceof Date) {
    if (isNaN(val.getTime())) {
      throw new _AppErrorCan('INVALID_INPUT', '不支援無效日期（Invalid Date）。');
    }
    return ['date', val.toISOString()];
  }

  if (visited.indexOf(val) !== -1) {
    throw new _AppErrorCan('INVALID_INPUT', '偵測到循環參照（Circular Reference），拒絕計算 Hash。');
  }

  if (Array.isArray(val)) {
    // Reject Symbol keys on arrays
    if (Object.getOwnPropertySymbols && Object.getOwnPropertySymbols(val).length > 0) {
      throw new _AppErrorCan('INVALID_INPUT', '陣列不得包含 Symbol 屬性。');
    }
    // Reject custom non-index own properties on arrays
    var ownNames = Object.getOwnPropertyNames(val);
    for (var p = 0; p < ownNames.length; p++) {
      var prop = ownNames[p];
      if (prop === 'length') continue;
      if (!/^(0|[1-9]\d*)$/.test(prop) || Number(prop) >= val.length) {
        throw new _AppErrorCan('INVALID_INPUT', '陣列不得包含自訂非索引屬性：' + prop);
      }
      var descArr = Object.getOwnPropertyDescriptor(val, prop);
      if (descArr && (descArr.get || descArr.set)) {
        throw new _AppErrorCan('INVALID_INPUT', '陣列元素不得使用 Getter/Setter。');
      }
    }
    visited.push(val);
    var encodedItems = [];
    for (var i = 0; i < val.length; i++) {
      if (!(i in val)) {
        visited.pop();
        throw new _AppErrorCan('INVALID_INPUT', '不支援稀疏陣列（Sparse Array）。');
      }
      encodedItems.push(canonicalTypeEncode_(val[i], visited));
    }
    visited.pop();
    return ['arr', encodedItems];
  }

  if (!isPlainObject_(val)) {
    throw new _AppErrorCan('INVALID_INPUT', '不支援非純物件實例（僅允許 Plain Object 與 Date）。');
  }

  // Reject Symbol keys on plain objects
  if (Object.getOwnPropertySymbols && Object.getOwnPropertySymbols(val).length > 0) {
    throw new _AppErrorCan('INVALID_INPUT', '物件不得包含 Symbol 鍵名。');
  }

  // Only own enumerable string keys (inherited properties are ignored; getters/setters rejected)
  var ownKeys = Object.keys(val);
  ownKeys.sort(compareUtf16CodeUnits_);

  visited.push(val);
  var pairs = [];
  for (var k = 0; k < ownKeys.length; k++) {
    var key = ownKeys[k];
    var desc = Object.getOwnPropertyDescriptor(val, key);
    if (desc && (desc.get || desc.set)) {
      visited.pop();
      throw new _AppErrorCan('INVALID_INPUT', '物件屬性不得包含 Getter/Setter：' + key);
    }
    pairs.push([key, canonicalTypeEncode_(val[key], visited)]);
  }
  visited.pop();
  return ['obj', pairs];
}

function serializeTaggedNode_(node) {
  var tag = node[0];
  var v = node[1];
  if (tag === 'null') return '["null",null]';
  if (tag === 'undef') return '["undef",null]';
  if (tag === 'bool') return '["bool",' + (v ? 'true' : 'false') + ']';
  if (tag === 'num') return '["num",' + String(v) + ']';
  if (tag === 'str') return '["str",' + escapeCanonicalString_(v) + ']';
  if (tag === 'date') return '["date",' + escapeCanonicalString_(v) + ']';
  if (tag === 'arr') {
    var parts = [];
    for (var i = 0; i < v.length; i++) {
      parts.push(serializeTaggedNode_(v[i]));
    }
    return '["arr",[' + parts.join(',') + ']]';
  }
  if (tag === 'obj') {
    var entries = [];
    for (var j = 0; j < v.length; j++) {
      entries.push('[' + escapeCanonicalString_(v[j][0]) + ',' + serializeTaggedNode_(v[j][1]) + ']');
    }
    return '["obj",[' + entries.join(',') + ']]';
  }
  throw new _AppErrorCan('INVALID_INPUT', '未知的型別標籤：' + tag);
}

function canonicalSerialize_(val) {
  return serializeTaggedNode_(canonicalTypeEncode_(val));
}

function sha256Utf8Hex_(str) {
  if (_nodeCryptoCan) {
    return _nodeCryptoCan.createHash('sha256').update(Buffer.from(str, 'utf8')).digest('hex');
  }
  var bytes = Utilities.newBlob(str, 'text/plain; charset=utf-8').getBytes();
  var digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, bytes);
  var out = '';
  for (var i = 0; i < digest.length; i++) {
    var b = digest[i] < 0 ? digest[i] + 256 : digest[i];
    out += (b < 16 ? '0' : '') + b.toString(16);
  }
  return out;
}

function stripBase64Prefix_(raw) {
  var s = String(raw || '');
  var commaIdx = s.indexOf(',');
  if (s.indexOf('data:') === 0 && commaIdx > 0) {
    s = s.slice(commaIdx + 1);
  }
  return s.replace(/\s+/g, '');
}

function computeCanonicalPayloadHash_(operation, payload) {
  var op = String(operation || '').trim();
  if (!op) {
    throw new _AppErrorCan('INVALID_INPUT', '計算 Payload Hash 必須提供 operation 名稱。');
  }
  if (payload !== null && payload !== undefined && !isPlainObject_(payload)) {
    throw new _AppErrorCan('INVALID_INPUT', 'Payload 必須為一般純物件。');
  }

  var business = {};
  if (payload) {
    var keys = Object.keys(payload);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (TRANSPORT_CONTROL_KEYS_[k]) continue;
      if (k === 'photo' && payload.photo && isPlainObject_(payload.photo) && typeof payload.photo.base64Data === 'string') {
        business.photo = {
          mimeType: payload.photo.mimeType,
          fileName: payload.photo.fileName,
          sha256: sha256Utf8Hex_(stripBase64Prefix_(payload.photo.base64Data)),
        };
      } else {
        business[k] = payload[k];
      }
    }
  }

  var canonical = canonicalSerialize_({
    operation: op,
    business_payload: business,
  });
  return {
    canonical: canonical,
    hash: sha256Utf8Hex_(canonical),
  };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    canonicalTypeEncode: canonicalTypeEncode_,
    canonicalSerialize: canonicalSerialize_,
    computeCanonicalPayloadHash: computeCanonicalPayloadHash_,
    sha256Utf8Hex: sha256Utf8Hex_,
  };
}
