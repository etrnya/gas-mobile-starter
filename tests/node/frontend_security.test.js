const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const FRONTEND_DIR = path.join(__dirname, '..', '..', 'src', 'frontend');
const FRONTEND_FILES = ['Index.html', 'CSS.html', 'Components.html', 'JavaScript.html'];

test('TEST-016: Frontend Security Gate — full DOM XSS sinks, zero CDNs, no localStorage tokens or _clientEmail', () => {
  for (const fname of FRONTEND_FILES) {
    const content = fs.readFileSync(path.join(FRONTEND_DIR, fname), 'utf8');
    assert.doesNotMatch(content, /\.innerHTML\s*=/, `${fname} must not assign innerHTML`);
    assert.doesNotMatch(content, /\.outerHTML\s*=/, `${fname} must not assign outerHTML`);
    assert.doesNotMatch(
      content,
      /\.insertAdjacentHTML\s*\(/,
      `${fname} must not call insertAdjacentHTML`
    );
    assert.doesNotMatch(content, /document\.write\s*\(/, `${fname} must not call document.write`);
    assert.doesNotMatch(content, /javascript\s*:/i, `${fname} must not contain javascript: URLs`);
    assert.doesNotMatch(content, /\beval\s*\(/, `${fname} must not call eval()`);
    assert.doesNotMatch(content, /new\s+Function\s*\(/, `${fname} must not call new Function()`);
    assert.doesNotMatch(
      content,
      /<script[^>]+src=["']https?:\/\//i,
      `${fname} must not load external script CDNs`
    );
    assert.doesNotMatch(
      content,
      /\blocalStorage\b/,
      `${fname} must not store session tokens or untrusted identity in localStorage`
    );
    assert.doesNotMatch(
      content,
      /_clientEmail/,
      `${fname} must not transmit untrusted _clientEmail`
    );
  }
});
