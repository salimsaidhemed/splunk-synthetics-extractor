'use strict';
// Validates a release tag (vMAJOR.MINOR.PATCH[-prerelease][+build]) and prints the version.
// Usage: node scripts/release-version.js v1.2.3-rc.1  [--github-output]
const SEMVER = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

function parseTag(tag) {
  const m = SEMVER.exec(String(tag || '').trim());
  if (!m) throw new Error(`"${tag}" is not a valid release tag. Use vMAJOR.MINOR.PATCH, optionally with a pre-release suffix, e.g. v1.2.3 or v1.2.3-rc.1.`);
  const version = m[0].slice(1);
  return { version, prerelease: !!m[4], major: +m[1], minor: +m[2], patch: +m[3] };
}

module.exports = { parseTag };

if (require.main === module) {
  try {
    const r = parseTag(process.argv[2]);
    if (process.argv.includes('--github-output')) {
      require('fs').appendFileSync(process.env.GITHUB_OUTPUT, `version=${r.version}\nprerelease=${r.prerelease}\n`);
    }
    console.log(JSON.stringify(r));
  } catch (e) {
    console.error(`::error::${e.message}`);
    process.exit(1);
  }
}
