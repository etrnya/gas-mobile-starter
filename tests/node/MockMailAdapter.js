class MockMailAdapter {
  constructor() {
    this.sentMessages = [];
  }

  sendEmail(options) {
    this.sentMessages.push({ ...options });
    return { sent: true, to: options.to, subject: options.subject };
  }
}

module.exports = { MockMailAdapter };
