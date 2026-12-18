export function normalizeFirebasePrivateKey(raw) {
  if (raw == null) return '';
  let key = String(raw).trim();
  if (
    (key.startsWith('"') && key.endsWith('"')) ||
    (key.startsWith("'") && key.endsWith("'"))
  ) {
    key = key.slice(1, -1).trim();
  }
  while (/\\+n/.test(key)) {
    key = key.replace(/\\+n/g, '\n');
  }
  key = key.replace(/\\r/g, '\r').replace(/\r\n/g, '\n');
  return key.trim();
}

export function assertFirebasePrivateKeyLooksValid(privateKey) {
  if (typeof privateKey !== 'string' || !privateKey.trim()) {
    throw new Error('FIREBASE_PRIVATE_KEY is empty.');
  }
  if (
    !privateKey.includes('-----BEGIN') ||
    !privateKey.includes('PRIVATE KEY-----') ||
    !privateKey.includes('-----END')
  ) {
    throw new Error(
      'FIREBASE_PRIVATE_KEY is missing PEM markers (expected -----BEGIN ... PRIVATE KEY----- and -----END ... PRIVATE KEY-----).'
    );
  }
  if (privateKey.includes('\\n')) {
    throw new Error('FIREBASE_PRIVATE_KEY still contains literal \\n sequences.');
  }
  const lines = privateKey
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length < 3) {
    throw new Error(
      'FIREBASE_PRIVATE_KEY must include header, key body, and footer lines.'
    );
  }
  return true;
}
