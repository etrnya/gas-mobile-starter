/**
 * Google Apps Script Web App Entry Point, Public API & Daily Trigger Installer.
 */

function doGet() {
  return HtmlService.createTemplateFromFile('frontend/Index')
    .evaluate()
    .setTitle(STARTER_CONFIG.SYSTEM_NAME)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, maximum-scale=1');
}

function include_(filename) {
  return HtmlService.createHtmlOutputFromFile(filename).getContent();
}

function _ctx_() {
  var store = new GasSheetStore();
  var media = new DriveMediaStore(store);
  var notifier = new GasMailNotifier();
  return {
    store: store,
    auth: new AuthService(store),
    media: media,
    records: new RecordService(store, media),
    alerts: new AlertService(store, notifier),
  };
}

function getAppConfig() {
  try {
    var c = _ctx_();
    return okResponse({
      systemName: c.store.getSetting('SYSTEM_NAME', STARTER_CONFIG.SYSTEM_NAME),
      orgName: c.store.getSetting('ORG_NAME', ''),
      siteTitle: c.store.getSetting('SITE_TITLE', '行動輕量管理系統'),
      version: c.store.getSetting('SYSTEM_VERSION', STARTER_CONFIG.SYSTEM_VERSION),
      timezone: c.store.getSetting('TIMEZONE', STARTER_CONFIG.TIMEZONE),
      maintenanceMode: c.store.getSetting('MAINTENANCE_MODE', 'FALSE') === 'TRUE',
      alertDaysBefore: parseInt(c.store.getSetting('ALERT_DAYS_BEFORE', '30'), 10) || 30,
    });
  } catch (e) {
    return handleApiError(e);
  }
}

function loginWithCredential(payload) {
  try {
    var c = _ctx_();
    return okResponse(c.auth.loginWithCredential(payload || {}));
  } catch (e) {
    return handleApiError(e);
  }
}

function registerSelfUser(payload) {
  try {
    var c = _ctx_();
    return okResponse(c.auth.registerSelfUser(payload || {}));
  } catch (e) {
    return handleApiError(e);
  }
}

function getCurrentUser(payload) {
  try {
    var c = _ctx_();
    var p = payload || {};
    return okResponse(c.auth.requireUser('USER', { sessionToken: p._sessionToken }));
  } catch (e) {
    return handleApiError(e);
  }
}

function verifyAdminPin(payload) {
  try {
    var c = _ctx_();
    var p = payload || {};
    return okResponse(c.auth.verifyAdminPin({ sessionToken: p._sessionToken }));
  } catch (e) {
    return handleApiError(e);
  }
}

function listRecords(query) {
  try {
    var c = _ctx_();
    var q = query || {};
    var user = c.auth.requireUser('USER', { sessionToken: q._sessionToken });
    return okResponse(c.records.listRecords(q, user));
  } catch (e) {
    return handleApiError(e);
  }
}

function getRecordDetail(payload) {
  try {
    var c = _ctx_();
    var p = payload || {};
    var user = c.auth.requireUser('USER', { sessionToken: p._sessionToken });
    return okResponse(c.records.getRecordDetail(p.recordId, user));
  } catch (e) {
    return handleApiError(e);
  }
}

function createRecord(payload) {
  try {
    var c = _ctx_();
    var p = payload || {};
    var user = c.auth.requireUser('USER', { sessionToken: p._sessionToken });
    return okResponse(c.records.createRecord(p, user));
  } catch (e) {
    return handleApiError(e);
  }
}

function getMediaDataUrl(payload) {
  try {
    var c = _ctx_();
    var p = payload || {};
    var user = c.auth.requireUser('USER', { sessionToken: p._sessionToken });
    // SEC-002: Strictly accept recordId only (ignore any client-supplied fileId)
    return okResponse(c.records.getRecordPhotoDataUrl(p.recordId, user));
  } catch (e) {
    return handleApiError(e);
  }
}

function listAuditLogs(payload) {
  try {
    var c = _ctx_();
    var p = payload || {};
    c.auth.requireUser('USER', { sessionToken: p._sessionToken });
    return okResponse(c.records.listAuditLogs(p.limit));
  } catch (e) {
    return handleApiError(e);
  }
}

// --- ADMIN-only APIs ---

function updateRecordStatus(payload) {
  try {
    var c = _ctx_();
    var p = payload || {};
    var admin = c.auth.requireUser('ADMIN', { sessionToken: p._sessionToken });
    return okResponse(c.records.updateRecordStatus(p, admin));
  } catch (e) {
    return handleApiError(e);
  }
}

function runAlertCheckNow(payload) {
  try {
    var c = _ctx_();
    var p = payload || {};
    var admin = c.auth.requireUser('ADMIN', { sessionToken: p._sessionToken });
    return okResponse(c.alerts.runDailyAlertCheck({ dryRun: Boolean(p.dryRun) }, admin));
  } catch (e) {
    return handleApiError(e);
  }
}

// --- Private Time-driven Trigger Functions (underscore suffix blocks google.script.run) ---

function scheduledDailyAlertCheck_() {
  var c = _ctx_();
  return c.alerts.runDailyAlertCheck({ dryRun: false });
}

function installDailyAlertTrigger_(hour) {
  removeDailyAlertTrigger_();
  var targetHour = typeof hour === 'number' && hour >= 0 && hour <= 23 ? hour : 8;
  ScriptApp.newTrigger('scheduledDailyAlertCheck_')
    .timeBased()
    .everyDays(1)
    .atHour(targetHour)
    .create();
  return { success: true, handler: 'scheduledDailyAlertCheck_', hour: targetHour };
}

function removeDailyAlertTrigger_() {
  var triggers = ScriptApp.getProjectTriggers();
  var removed = 0;
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === 'scheduledDailyAlertCheck_') {
      ScriptApp.deleteTrigger(triggers[i]);
      removed++;
    }
  }
  return { success: true, removed: removed };
}

// --- Private Trusted-Editor Credential Management Functions (SEC-003) ---

function setUserAccessCode_(email, csprngAccessCode, csprngSalt) {
  var c = _ctx_();
  var salt = csprngSalt || Utilities.getUuid().replace(/-/g, '');
  return c.auth.setUserAccessCode(email, csprngAccessCode, salt);
}

function unlockAccount_(email) {
  var c = _ctx_();
  return c.auth.unlockAccount(email, 'script-editor');
}

function reconcileOrphanMedia_(options) {
  var c = _ctx_();
  return c.records.reconcileOrphanMedia(options || { dryRun: true, minAgeHours: 24 });
}
