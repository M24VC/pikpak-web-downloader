import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifestPath = path.join(root, 'manifest.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const errors = [];

function requireFile(relativePath) {
  if (!relativePath) return '';
  const fullPath = path.join(root, relativePath);
  if (!fs.existsSync(fullPath)) errors.push(`Missing file: ${relativePath}`);
  return fullPath;
}

if (manifest.manifest_version !== 3) errors.push('manifest_version must be 3');
if (!manifest.permissions?.includes('downloads')) errors.push('downloads permission is required');
if (!manifest.permissions?.includes('storage')) errors.push('storage permission is required');
if (!manifest.permissions?.includes('alarms')) errors.push('alarms permission is required for Motrix polling');
if (!manifest.host_permissions?.includes('https://api-drive.mypikpak.com/*')) errors.push('Missing api-drive host permission');
if (!manifest.host_permissions?.includes('https://user.mypikpak.com/*')) errors.push('Missing user API host permission');
if (!manifest.host_permissions?.includes('http://127.0.0.1/*')) errors.push('Missing Motrix RPC host permission');

requireFile(manifest.background?.service_worker);
requireFile('lib/motrix.js');
for (const [size, iconPath] of Object.entries(manifest.icons || {})) {
  const fullPath = requireFile(iconPath);
  if (fs.existsSync(fullPath)) {
    const buffer = fs.readFileSync(fullPath);
    const isPng = buffer.length > 24 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    if (!isPng) errors.push(`Icon is not a PNG: ${iconPath}`);
    else {
      const width = buffer.readUInt32BE(16);
      const height = buffer.readUInt32BE(20);
      if (width !== Number(size) || height !== Number(size)) errors.push(`Icon ${iconPath} is ${width}x${height}, expected ${size}x${size}`);
    }
  }
}

for (const script of manifest.content_scripts || []) {
  for (const jsPath of script.js || []) requireFile(jsPath);
}

if (errors.length) {
  console.error('Extension validation failed:');
  for (const error of errors) console.error(` - ${error}`);
  process.exit(1);
}

console.log('Extension validation passed: manifest, content scripts, service worker and icons are present.');
