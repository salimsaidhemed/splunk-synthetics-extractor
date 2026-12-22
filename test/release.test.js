'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseTag } = require('../scripts/release-version');

test('accepts stable and pre-release semver tags', () => {
  assert.deepEqual(parseTag('v1.2.3'), { version: '1.2.3', prerelease: false, major: 1, minor: 2, patch: 3 });
  assert.equal(parseTag('v1.2.3-rc.1').prerelease, true);
  assert.equal(parseTag('v0.1.0-beta').version, '0.1.0-beta');
  assert.equal(parseTag('v1.0.0+build.5').prerelease, false);
});

test('rejects tags that are not strict semver', () => {
  for (const t of ['1.2.3', 'v1.2', 'v01.2.3', 'v1.2.3-', 'v1.2.3-01', 'release-1', '', undefined]) assert.throws(() => parseTag(t), /not a valid release tag/, String(t));
});
