import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const siblingDir = path.resolve(root, '..', 'Bgr8Legacy', 'calcom-server');
const requireSibling = process.argv.includes('--require-sibling');

const SYNCED_FILES = ['calComServer.mjs', 'normalizeFirebasePrivateKey.mjs'];

function normalizeEol(text) {
  return text.replace(/\r\n/g, '\n');
}

if (!fs.existsSync(siblingDir)) {
  if (requireSibling) {
    console.error(`Missing sibling Bgr8Legacy/calcom-server at ${siblingDir}`);
    process.exit(1);
  }
  console.log('check:drift skipped (no sibling ../Bgr8Legacy/calcom-server checkout)');
  process.exit(0);
}

const drifted = [];
for (const file of SYNCED_FILES) {
  const localPath = path.join(root, file);
  const siblingPath = path.join(siblingDir, file);
  if (!fs.existsSync(siblingPath)) {
    drifted.push(`${file}: missing in ../Bgr8Legacy/calcom-server`);
    continue;
  }
  const localContent = normalizeEol(fs.readFileSync(localPath, 'utf8'));
  const siblingContent = normalizeEol(fs.readFileSync(siblingPath, 'utf8'));
  if (localContent !== siblingContent) {
    drifted.push(`${file}: differs from ../Bgr8Legacy/calcom-server/${file}`);
  }
}

if (drifted.length > 0) {
  console.error('Drift detected between B8-Calcom-Server (authoritative) and Bgr8Legacy/calcom-server:');
  for (const item of drifted) console.error(`  - ${item}`);
  process.exit(1);
}

console.log(`check:drift ok (${SYNCED_FILES.join(', ')} match Bgr8Legacy/calcom-server)`);
