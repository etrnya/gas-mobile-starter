/**
 * Scheduled Expiry & Anomaly Alert Service (Reusable Trigger + MailApp Building Block).
 *
 * Scans Records for:
 * 1) Overdue items (Due_Date < today, Status != ARCHIVED)
 * 2) Expiring soon items (0 <= Due_Date - today <= ALERT_DAYS_BEFORE, Status != ARCHIVED)
 * 3) Explicitly flagged ALERT items (Status == ALERT)
 */

var _resAlert = typeof require === 'function' ? require('../utils/Response.gs') : null;
var _idAlert = typeof require === 'function' ? require('../utils/IDGenerator.gs') : null;
var _AppErrorAlert = _resAlert ? _resAlert.AppError : AppError;
var _formatIsoAlert = _idAlert ? _idAlert.formatTaipeiIso : formatTaipeiIso;
var _formatYmdAlert = _idAlert ? _idAlert.formatTaipeiYmd : formatTaipeiYmd;
var _genAudIdAlert = _idAlert ? _idAlert.generateAuditId : generateAuditId;

function parseYmdToUtcDay_(ymd) {
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || '').trim());
  if (!m) return null;
  return Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86400000);
}

function escapeHtml_(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function AlertService(store, notifier) {
  this.store = store;
  this.notifier = notifier;
}

AlertService.prototype.evaluateAlerts = function (referenceYmd) {
  var todayYmd = referenceYmd || _formatYmdAlert();
  var todayDay = parseYmdToUtcDay_(todayYmd);
  if (todayDay === null) {
    throw new _AppErrorAlert('INVALID_INPUT', '無效的基準日期：' + todayYmd);
  }

  var daysBefore = parseInt(this.store.getSetting('ALERT_DAYS_BEFORE', '30'), 10);
  if (isNaN(daysBefore) || daysBefore < 0) daysBefore = 30;

  var rows = this.store.getAllRecords('Records');
  var overdue = [];
  var expiringSoon = [];
  var flaggedAlert = [];

  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    var status = String(r.Status || 'ACTIVE').toUpperCase();
    if (status === 'ARCHIVED') continue;

    var itemSummary = {
      recordId: String(r.Record_ID || ''),
      title: String(r.Title || ''),
      category: String(r.Category || '未分類'),
      status: status,
      dueDate: String(r.Due_Date || ''),
      daysLeft: null,
    };

    if (status === 'ALERT') {
      flaggedAlert.push(itemSummary);
    }

    var dueDay = parseYmdToUtcDay_(itemSummary.dueDate);
    if (dueDay !== null) {
      var diff = dueDay - todayDay;
      itemSummary.daysLeft = diff;
      if (diff < 0) {
        overdue.push(itemSummary);
      } else if (diff <= daysBefore) {
        expiringSoon.push(itemSummary);
      }
    }
  }

  return {
    referenceDate: todayYmd,
    daysBefore: daysBefore,
    overdue: overdue,
    expiringSoon: expiringSoon,
    flaggedAlert: flaggedAlert,
    totalFindings: overdue.length + expiringSoon.length + flaggedAlert.length,
  };
};

AlertService.prototype.runDailyAlertCheck = function (options, operator) {
  var opts = options || {};
  var dryRun = Boolean(opts.dryRun);
  var report = this.evaluateAlerts(opts.referenceDate);
  var siteTitle = this.store.getSetting('SITE_TITLE', '行動輕量管理系統');
  var recipientsRaw = String(this.store.getSetting('ALERT_RECIPIENTS', '') || '').trim();

  if (report.totalFindings === 0) {
    return {
      sent: false,
      dryRun: dryRun,
      reason: 'NO_ALERTS',
      report: report,
      subject: '',
      recipients: recipientsRaw,
    };
  }

  var subject =
    '[' +
    siteTitle +
    '] 每日告警摘要：逾期 ' +
    report.overdue.length +
    ' / 即將到期 ' +
    report.expiringSoon.length +
    ' / 異常 ' +
    report.flaggedAlert.length;

  var lines = [
    siteTitle + ' 每日自動檢查報告（基準日：' + report.referenceDate + '）',
    '========================================',
  ];

  var appendSection = function (label, list) {
    if (list.length === 0) return;
    lines.push('');
    lines.push('【' + label + ' (' + list.length + ')】');
    for (var i = 0; i < list.length; i++) {
      var it = list[i];
      var dueInfo = it.dueDate
        ? '｜到期日 ' + it.dueDate + (it.daysLeft !== null ? ' (' + it.daysLeft + '天)' : '')
        : '';
      lines.push('- ' + it.recordId + '｜[' + it.category + '] ' + it.title + dueInfo);
    }
  };

  appendSection('已逾期項目', report.overdue);
  appendSection(report.daysBefore + ' 天內即將到期', report.expiringSoon);
  appendSection('標記為 ALERT 異常', report.flaggedAlert);

  var bodyText = lines.join('\n');
  var htmlBody =
    '<div style="font-family:sans-serif;line-height:1.6">' +
    '<h3>' +
    escapeHtml_(subject) +
    '</h3>' +
    '<pre style="background:#f8fafc;padding:12px;border-radius:8px;border:1px solid #e2e8f0">' +
    escapeHtml_(bodyText) +
    '</pre>' +
    '</div>';

  if (dryRun) {
    return {
      sent: false,
      dryRun: true,
      reason: 'DRY_RUN',
      report: report,
      subject: subject,
      recipients: recipientsRaw,
      previewBody: bodyText,
    };
  }

  if (!recipientsRaw) {
    throw new _AppErrorAlert(
      'INVALID_INPUT',
      '尚未在 Settings 設定 ALERT_RECIPIENTS 收件人 Email。'
    );
  }
  if (!this.notifier) {
    throw new _AppErrorAlert('WRITE_FAILED', '系統未掛載寄信通知模組。');
  }

  this.notifier.sendEmail({
    to: recipientsRaw,
    subject: subject,
    body: bodyText,
    htmlBody: htmlBody,
  });

  var opEmail = (operator && operator.email) || 'system-trigger';
  var opName = (operator && operator.name) || 'DailyTrigger';
  this.store.appendRecord('AuditLogs', {
    Audit_ID: _genAudIdAlert(),
    Timestamp: _formatIsoAlert(),
    Action: 'RUN_ALERT',
    Target_ID: 'SYSTEM',
    Operator_Email: opEmail,
    Operator_Name: opName,
    Summary: subject + ' -> ' + recipientsRaw,
    Request_ID: '',
  });

  return {
    sent: true,
    dryRun: false,
    reason: 'SENT',
    report: report,
    subject: subject,
    recipients: recipientsRaw,
  };
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { AlertService: AlertService };
}
