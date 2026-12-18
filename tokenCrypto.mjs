import crypto from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;
const KEY_BYTES = 32;

export function parseEncryptionKey(raw) {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new Error('CALCOM_TOKEN_ENCRYPTION_KEY is missing');
  }
  const trimmed = raw.trim();
  let buf;
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    buf = Buffer.from(trimmed, 'hex');
  } else {
    buf = Buffer.from(trimmed, 'base64');
  }
  if (buf.length !== KEY_BYTES) {
    throw new Error(
      'CALCOM_TOKEN_ENCRYPTION_KEY must decode to 32 bytes (base64 or 64-char hex)'
    );
  }
  return buf;
}

function parsePreviousKeys(raw) {
  const map = new Map();
  if (typeof raw !== 'string' || !raw.trim()) return map;
  const trimmed = raw.trim();
  if (trimmed.startsWith('{')) {
    const parsed = JSON.parse(trimmed);
    for (const [ver, keyStr] of Object.entries(parsed)) {
      if (ver && typeof keyStr === 'string' && keyStr.trim()) {
        map.set(ver.trim(), parseEncryptionKey(keyStr));
      }
    }
    return map;
  }
  for (const entry of trimmed.split(',')) {
    const idx = entry.indexOf(':');
    if (idx <= 0) continue;
    const ver = entry.slice(0, idx).trim();
    const keyStr = entry.slice(idx + 1).trim();
    if (ver && keyStr) {
      map.set(ver, parseEncryptionKey(keyStr));
    }
  }
  return map;
}

export function loadTokenCryptoConfig(env = process.env) {
  const currentVersion = (env.CALCOM_TOKEN_KEY_VERSION || 'v1').trim() || 'v1';
  const keys = parsePreviousKeys(env.CALCOM_TOKEN_PREVIOUS_KEYS);
  keys.set(currentVersion, parseEncryptionKey(env.CALCOM_TOKEN_ENCRYPTION_KEY));
  return { currentVersion, keys };
}

export function encryptApiKey(plainApiKey, config) {
  if (typeof plainApiKey !== 'string' || !plainApiKey) {
    throw new Error('Cannot encrypt empty Cal.com API key');
  }
  const key = config?.keys?.get(config.currentVersion);
  if (!key) {
    throw new Error(`Missing encryption key for version ${config?.currentVersion}`);
  }
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  cipher.setAAD(Buffer.from(`calcom-token:${config.currentVersion}`, 'utf8'));
  const encrypted = Buffer.concat([cipher.update(plainApiKey, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    apiKeyEncrypted: encrypted.toString('base64'),
    apiKeyIv: iv.toString('base64'),
    apiKeyTag: tag.toString('base64'),
    keyVersion: config.currentVersion,
  };
}

export function decryptApiKey(doc, config) {
  if (!doc || typeof doc !== 'object') return null;
  if (doc.apiKeyEncrypted) {
    if (!doc.apiKeyIv || !doc.apiKeyTag || !doc.keyVersion) {
      throw new Error('Encrypted Cal.com token document is missing IV, tag, or keyVersion');
    }
    const key = config?.keys?.get(doc.keyVersion);
    if (!key) {
      throw new Error(`No decryption key configured for keyVersion ${doc.keyVersion}`);
    }
    const decipher = crypto.createDecipheriv(
      ALGORITHM,
      key,
      Buffer.from(doc.apiKeyIv, 'base64')
    );
    decipher.setAAD(Buffer.from(`calcom-token:${doc.keyVersion}`, 'utf8'));
    decipher.setAuthTag(Buffer.from(doc.apiKeyTag, 'base64'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(doc.apiKeyEncrypted, 'base64')),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  }
  if (typeof doc.apiKey === 'string' && doc.apiKey) {
    return doc.apiKey;
  }
  return null;
}

export function isDocEncryptedAtVersion(doc, targetVersion) {
  return Boolean(
    doc &&
      typeof doc.apiKeyEncrypted === 'string' &&
      typeof doc.apiKeyIv === 'string' &&
      typeof doc.apiKeyTag === 'string' &&
      doc.keyVersion === targetVersion &&
      !doc.apiKey
  );
}
