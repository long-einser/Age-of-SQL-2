const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

test('every local style and script in index.html carries the same ?v= asset version', () => {
  const refs = [...html.matchAll(/(?:href|src)="((?:css|js)\/[^"]+)"/g)].map((m) => m[1]);
  assert.ok(refs.length > 10);
  const versions = new Set(refs.map((ref) => (ref.match(/\?v=(\w+)$/) || [])[1]));
  assert.deepStrictEqual([...versions].length, 1, 'mixed or missing versions: ' + refs.filter((r) => !r.includes('?v=')).join(', '));
  assert.ok(!versions.has(undefined), 'a file has no ?v=');
});
