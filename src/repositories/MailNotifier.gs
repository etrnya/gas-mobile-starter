/**
 * Mail Notification Adapter (Infrastructure Layer).
 * Wraps GAS MailApp so AlertService can be unit-tested offline with MockMailAdapter.
 */

var _resMail = typeof require === 'function' ? require('../utils/Response.gs') : null;
var _AppErrorMail = _resMail ? _resMail.AppError : AppError;

function GasMailNotifier() {}

GasMailNotifier.prototype.sendEmail = function (options) {
  if (!options || !options.to || !options.subject) {
    throw new _AppErrorMail('INVALID_INPUT', '寄信參數缺少收件人或主旨。');
  }
  if (typeof MailApp === 'undefined' || !MailApp.sendEmail) {
    throw new _AppErrorMail('WRITE_FAILED', '非 GAS 環境，無法呼叫 MailApp。');
  }
  MailApp.sendEmail({
    to: String(options.to),
    subject: String(options.subject),
    body: String(options.body || ''),
    htmlBody: options.htmlBody ? String(options.htmlBody) : undefined,
  });
  return { sent: true, to: String(options.to), subject: String(options.subject) };
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { GasMailNotifier: GasMailNotifier };
}
