// Copies the version from package.json to the places that repeat it:
// the README badge and status line, and a new CHANGELOG heading.
// Run by `npm run version:patch|minor|major` after `npm version`. Safe to run again.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => readFileSync(join(root, file), 'utf8');
const write = (file, text) => writeFileSync(join(root, file), text);

const { version } = JSON.parse(read('package.json'));
const semver = String.raw`\d+\.\d+\.\d+`;
const problems = [];

// README: badge and status line.
let readme = read('README.md');
const badge = new RegExp(String.raw`(alt="version )${semver}(" src="https://img\.shields\.io/badge/version-)${semver}(-)`);
if (badge.test(readme)) readme = readme.replace(badge, `$1${version}$2${version}$3`);
else problems.push('README.md: version badge not found');

const status = new RegExp(String.raw`(\*\*Status:\*\* )(${semver})(, the first Marketplace release)?`);
const statusMatch = readme.match(status);
if (statusMatch) {
  const [, label, oldVersion, firstRelease] = statusMatch;
  // Once the version moves past the first release, that wording no longer fits.
  const suffix = firstRelease && oldVersion !== version ? ', on the Visual Studio Marketplace' : (firstRelease ?? '');
  readme = readme.replace(status, `${label}${version}${suffix}`);
} else problems.push('README.md: "**Status:** X.Y.Z" line not found');
write('README.md', readme);

// CHANGELOG: add a heading for the new version unless it already has one.
let changelog = read('CHANGELOG.md');
const heading = new RegExp(String.raw`^## ${version.replace(/\./g, '\\.')}\b`, 'm');
if (!heading.test(changelog)) {
  if (changelog.startsWith('# Changelog')) {
    changelog = changelog.replace(/^# Changelog\r?\n+/, `# Changelog\n\n## ${version} (unreleased)\n\n- \n\n`);
    write('CHANGELOG.md', changelog);
  } else problems.push('CHANGELOG.md: does not start with "# Changelog"');
}

if (problems.length) {
  console.error(problems.map((p) => `sync-version: ${p}`).join('\n'));
  process.exit(1);
}
console.log(`sync-version: README and CHANGELOG set to ${version}. Fill in the CHANGELOG entry before packaging.`);
