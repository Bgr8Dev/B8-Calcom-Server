import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertFirebasePrivateKeyLooksValid,
  normalizeFirebasePrivateKey,
} from '../normalizeFirebasePrivateKey.mjs';

const VALID_ESCAPED =
  '"-----BEGIN PRIVATE KEY-----\\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSj\\n-----END PRIVATE KEY-----\\n"';

test('normalizeFirebasePrivateKey strips outer quotes and expands escaped newlines', () => {
  const normalized = normalizeFirebasePrivateKey(VALID_ESCAPED);
  assert.ok(normalized.startsWith('-----BEGIN PRIVATE KEY-----\n'));
  assert.ok(normalized.endsWith('\n-----END PRIVATE KEY-----'));
  assert.equal(normalized.includes('\\n'), false);
});

test('normalizeFirebasePrivateKey handles double-escaped newlines and CRLF', () => {
  const doubleEscaped =
    "'-----BEGIN PRIVATE KEY-----\\\\nLINE1\\r\\nLINE2\\\\n-----END PRIVATE KEY-----'";
  const normalized = normalizeFirebasePrivateKey(doubleEscaped);
  assert.equal(
    normalized,
    '-----BEGIN PRIVATE KEY-----\nLINE1\nLINE2\n-----END PRIVATE KEY-----'
  );
});

test('normalizeFirebasePrivateKey returns empty string for null or undefined', () => {
  assert.equal(normalizeFirebasePrivateKey(null), '');
  assert.equal(normalizeFirebasePrivateKey(undefined), '');
});

test('assertFirebasePrivateKeyLooksValid accepts a normalized PEM key', () => {
  const normalized = normalizeFirebasePrivateKey(VALID_ESCAPED);
  assert.equal(assertFirebasePrivateKeyLooksValid(normalized), true);
});

test('assertFirebasePrivateKeyLooksValid rejects empty, missing markers, or single-line keys', () => {
  assert.throws(() => assertFirebasePrivateKeyLooksValid(''), /empty/i);
  assert.throws(() => assertFirebasePrivateKeyLooksValid('not-a-pem'), /PEM markers/i);
  assert.throws(
    () =>
      assertFirebasePrivateKeyLooksValid(
        '-----BEGIN PRIVATE KEY----- single-line -----END PRIVATE KEY-----'
      ),
    /header, key body, and footer/i
  );
});
