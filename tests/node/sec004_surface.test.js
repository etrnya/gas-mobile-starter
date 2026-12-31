const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SRC_DIR = path.join(__dirname, '..', '..', 'src');

const PUBLIC_UNAUTH_ALLOWLIST = new Set([
  'doGet',
  'getAppConfig',
  'loginWithCredential',
  'registerSelfUser', // Will be restricted by default in Phase 1 Step 5 (SEC-005)
]);

const PUBLIC_AUTH_API_ALLOWLIST = new Set([
  'getCurrentUser',
  'verifyAdminPin',
  'listRecords',
  'getRecordDetail',
  'createRecord',
  'getMediaDataUrl',
  'listAuditLogs',
  'updateRecordStatus',
  'runAlertCheckNow',
]);

const PUBLIC_API_ALLOWLIST = new Set([...PUBLIC_UNAUTH_ALLOWLIST, ...PUBLIC_AUTH_API_ALLOWLIST]);

// Pure constructors & stateless helpers in submodules (non-API, zero direct admin/trigger side effects)
const INTERNAL_CLASS_AND_HELPER_ALLOWLIST = new Set([
  'AuthService',
  'DriveMediaStore',
  'validateImagePayload',
  'GasMailNotifier',
  'GasSheetStore',
  'AlertService',
  'RecordService',
  'formatTaipeiIso',
  'formatTaipeiYmd',
  'generateRecordId',
  'generateAuditId',
  'AppError',
  'okResponse',
  'errorResponse',
  'handleApiError',
]);

const FORBIDDEN_PUBLIC_INTERNAL_FUNCTIONS = [
  'include',
  'setupStarterDatabase',
  'migrateStarterSchema',
  'applySheetDropdowns',
  'scheduledDailyAlertCheck',
  'installDailyAlertTrigger',
  'removeDailyAlertTrigger',
];

const PRIVATE_ADMIN_AND_TRIGGER_FUNCTIONS = [
  'setupStarterDatabase_',
  'migrateStarterSchema_',
  'applySheetDropdowns_',
  'scheduledDailyAlertCheck_',
  'installDailyAlertTrigger_',
  'removeDailyAlertTrigger_',
];

function walkGsFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkGsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.gs')) {
      results.push(full);
    }
  }
  return results;
}

function extractTopLevelFunctions(source) {
  const matches = [];
  const regex = /^function\s+([A-Za-z0-9_$]+)\s*\(/gm;
  let m;
  while ((m = regex.exec(source)) !== null) {
    matches.push({ name: m[1], index: m.index });
  }
  return matches;
}

function extractFunctionBody(source, fnName) {
  const re = new RegExp(`^function\\s+${fnName}\\s*\\([^)]*\\)\\s*\\{`, 'm');
  const m = re.exec(source);
  if (!m) return null;
  let depth = 1;
  let i = m.index + m[0].length;
  while (i < source.length && depth > 0) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') depth--;
    i++;
  }
  return source.slice(m.index, i);
}

test('TEST-006: Full .gs top-level function whitelist, auth mapping & frontend callApi contract', () => {
  const gsFiles = walkGsFiles(SRC_DIR);
  const allNonPrivateTopLevel = [];
  const entryNonPrivateTopLevel = [];

  for (const file of gsFiles) {
    const rel = path.relative(SRC_DIR, file).replace(/\\/g, '/');
    const src = fs.readFileSync(file, 'utf8');
    const fns = extractTopLevelFunctions(src);
    for (const fn of fns) {
      if (!fn.name.endsWith('_')) {
        allNonPrivateTopLevel.push({ file: rel, name: fn.name });
        if (rel === 'Code.gs' || rel === 'Config.gs') {
          entryNonPrivateTopLevel.push(fn.name);
        }
      }
    }
  }

  // 1) Forbidden internal functions must NEVER be exposed without trailing underscore
  const exposedNames = new Set(allNonPrivateTopLevel.map((x) => x.name));
  for (const forbidden of FORBIDDEN_PUBLIC_INTERNAL_FUNCTIONS) {
    assert.equal(
      exposedNames.has(forbidden),
      false,
      `Internal function "${forbidden}" must be private (trailing underscore)`
    );
  }

  // 2) Code.gs + Config.gs non-private functions must strictly match PUBLIC_API_ALLOWLIST
  assert.deepEqual(
    [...new Set(entryNonPrivateTopLevel)].sort(),
    [...PUBLIC_API_ALLOWLIST].sort(),
    'Code.gs and Config.gs non-private top-level functions must strictly match PUBLIC_API_ALLOWLIST'
  );

  // 3) Every non-private top-level function across ALL .gs files must be accounted for
  for (const item of allNonPrivateTopLevel) {
    const allowed =
      PUBLIC_API_ALLOWLIST.has(item.name) || INTERNAL_CLASS_AND_HELPER_ALLOWLIST.has(item.name);
    assert.equal(
      allowed,
      true,
      `Unclassified non-private top-level function "${item.name}" in ${item.file}`
    );
  }

  // 4) Every PUBLIC_AUTH_API_ALLOWLIST function in Code.gs must explicitly invoke auth verification
  const codeSrc = fs.readFileSync(path.join(SRC_DIR, 'Code.gs'), 'utf8');
  for (const apiName of PUBLIC_AUTH_API_ALLOWLIST) {
    const body = extractFunctionBody(codeSrc, apiName);
    assert.ok(body, `Missing expected public API "${apiName}" in src/Code.gs`);
    assert.match(
      body,
      /c\.auth\.(requireUser|verifyAdminPin)\(/,
      `Public API "${apiName}" must explicitly call c.auth.requireUser() or c.auth.verifyAdminPin()`
    );
  }

  // 5) Every frontend callApi('...') target must exist in PUBLIC_API_ALLOWLIST
  const jsSrc = fs.readFileSync(path.join(SRC_DIR, 'frontend', 'JavaScript.html'), 'utf8');
  const callApiRegex = /callApi\(\s*['"]([A-Za-z0-9_$]+)['"]/g;
  let cm;
  const calledApis = new Set();
  while ((cm = callApiRegex.exec(jsSrc)) !== null) {
    calledApis.add(cm[1]);
  }
  assert.ok(calledApis.size > 0, 'Frontend must contain callApi() invocations');
  for (const fnName of calledApis) {
    assert.equal(
      PUBLIC_API_ALLOWLIST.has(fnName),
      true,
      `Frontend calls "${fnName}" which is not in PUBLIC_API_ALLOWLIST`
    );
  }
});

test('TEST-007A: Private admin/trigger functions cannot be indirectly reached via any public API', () => {
  const codeSrc = fs.readFileSync(path.join(SRC_DIR, 'Code.gs'), 'utf8');

  // Verify all 6 internal admin/trigger functions exist as private underscore-suffixed functions
  const configSrc = fs.readFileSync(path.join(SRC_DIR, 'Config.gs'), 'utf8');
  const combined = codeSrc + '\n' + configSrc;
  for (const privFn of PRIVATE_ADMIN_AND_TRIGGER_FUNCTIONS) {
    assert.ok(
      extractFunctionBody(combined, privFn),
      `Expected private internal function "${privFn}" to exist`
    );
  }

  // Verify NO public API function body indirectly calls any private admin/trigger function
  for (const pubFn of PUBLIC_API_ALLOWLIST) {
    const body = extractFunctionBody(codeSrc, pubFn);
    assert.ok(body, `Missing public function "${pubFn}"`);
    for (const privFn of PRIVATE_ADMIN_AND_TRIGGER_FUNCTIONS) {
      assert.equal(
        body.includes(privFn + '('),
        false,
        `Public API "${pubFn}" must not indirectly invoke private internal function "${privFn}"`
      );
    }
  }

  // Verify Index.html uses include_() instead of exposed include()
  const indexHtml = fs.readFileSync(path.join(SRC_DIR, 'frontend', 'Index.html'), 'utf8');
  assert.doesNotMatch(indexHtml, /include\s*\(/, 'Index.html must not call public include()');
  assert.match(indexHtml, /include_\s*\(/, 'Index.html must use private include_()');
});
