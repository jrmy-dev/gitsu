// Keeps every manifest on the same version. Called by semantic-release
// (prepare step) so the git tag, the app's About version and installer names agree.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const version = process.argv[2];
if (!/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(version ?? '')) {
  console.error('Usage: node scripts/set-version.mjs <semver>');
  process.exit(1);
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = (p) => path.join(root, p);

const pkg = JSON.parse(fs.readFileSync(file('package.json'), 'utf8'));
pkg.version = version;
fs.writeFileSync(file('package.json'), JSON.stringify(pkg, null, 2) + '\n');

const conf = JSON.parse(fs.readFileSync(file('src-tauri/tauri.conf.json'), 'utf8'));
conf.version = version;
fs.writeFileSync(file('src-tauri/tauri.conf.json'), JSON.stringify(conf, null, 2) + '\n');

// Only the [package] version — dependency versions must stay untouched.
const cargoPath = file('src-tauri/Cargo.toml');
const cargo = fs.readFileSync(cargoPath, 'utf8')
  .replace(/(\[package\][^[]*?\nversion\s*=\s*")[^"]+(")/, `$1${version}$2`);
fs.writeFileSync(cargoPath, cargo);

const lockPath = file('src-tauri/Cargo.lock');
if (fs.existsSync(lockPath)) {
  const lock = fs.readFileSync(lockPath, 'utf8')
    .replace(/(\[\[package\]\]\nname = "gitsu-app"\nversion = ")[^"]+(")/, `$1${version}$2`);
  fs.writeFileSync(lockPath, lock);
}

console.log(`Version set to ${version}`);
