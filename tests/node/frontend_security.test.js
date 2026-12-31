const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const FRONTEND_DIR = path.join(__dirname, '..', '..', 'src', 'frontend');
const FRONTEND_FILES = ['Index.html', 'CSS.html', 'Components.html', 'JavaScript.html'];

test('Frontend Security Gate: zero innerHTML / outerHTML / document.write and zero external CDNs', () => {
  for (const fname of FRONTEND_FILES) {
    const content = fs.readFileSync(path.join(FRONTEND_DIR, fname), 'utf8');
    assert.doesNotMatch(content, /\.innerHTML\s*=/, `${fname} must not assign innerHTML`);
    assert.doesNotMatch(content, /\.outerHTML\s*=/, `${fname} must not assign outerHTML`);
    assert.doesNotMatch(content, /document\.write\s*\(/, `${fname} must not call document.write`);
    assert.doesNotMatch(
      content,
      /<script[^>]+src=["']https?:\/\//i,
      `${fname} must not load external script CDNs`
    );
  }
});
