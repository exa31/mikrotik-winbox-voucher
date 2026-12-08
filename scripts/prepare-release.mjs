#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const version = process.argv[2];
if (!version) {
  console.error('Usage: node scripts/prepare-release.mjs <version>');
  process.exit(1);
}

const rootDir = process.cwd();

// 1. Update voucher-app/src-tauri/Cargo.toml version
const cargoPath = path.join(rootDir, 'voucher-app', 'src-tauri', 'Cargo.toml');
const cargoContent = fs.readFileSync(cargoPath, 'utf8');
const updatedCargo = cargoContent.replace(
  /^version\s*=\s*"[^"]+"/m,
  `version = "${version}"`
);
if (cargoContent === updatedCargo && !cargoContent.includes(`version = "${version}"`)) {
  throw new Error('Failed to update version in Cargo.toml');
}
fs.writeFileSync(cargoPath, updatedCargo, 'utf8');
console.log(`Updated ${cargoPath} -> ${version}`);

// 2. Update voucher-app/src-tauri/tauri.conf.json version
const tauriConfPath = path.join(rootDir, 'voucher-app', 'src-tauri', 'tauri.conf.json');
const tauriConf = JSON.parse(fs.readFileSync(tauriConfPath, 'utf8'));
tauriConf.version = version;
fs.writeFileSync(tauriConfPath, JSON.stringify(tauriConf, null, 2) + '\n', 'utf8');
console.log(`Updated ${tauriConfPath} -> ${version}`);

// 3. Package hotspot-theme/ into dist/mikrotik-hotspot-theme-v<version>.zip
const distDir = path.join(rootDir, 'dist');
fs.mkdirSync(distDir, { recursive: true });
const zipName = `mikrotik-hotspot-theme-v${version}.zip`;
const zipPath = path.join(distDir, zipName);
if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath);

execFileSync(
  'zip',
  ['-r', zipPath, 'hotspot-theme', '-x', '*.DS_Store', '*__MACOSX*'],
  { cwd: rootDir, stdio: 'inherit' }
);
console.log(`Packaged MikroTik Hotspot Theme -> ${zipPath}`);
