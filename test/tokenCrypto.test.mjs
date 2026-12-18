import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  decryptApiKey,
  encryptApiKey,
  loadTokenCryptoConfig,
} from '../tokenCrypto.mjs';
import { createCalcomApp } from '../calComServer.mjs';
import { migrateExistingTokens } from '../scripts/encrypt-existing-calcom-tokens.mjs';

const KEY_V1 = crypto.randomBytes(32).toString('base64');
const KEY_V2 = crypto.randomBytes(32).toString('base64');
const DELETE_SENTINEL = Symbol('DELETE');

function makeFakeFirestore(initial = {}) {
  const store = {
    calcomTokensSecure: { ...(initial.calcomTokensSecure || {}) },
    calcomTokens: { ...(initial.calcomTokens || {}) },
    users: { ...(initial.users || {}) },
  };

  function makeDocRef(col, id) {
    return {
      id,
      get: async () => {
        const data = store[col]?.[id];
        return data ? { exists: true, id, data: () => ({ ...data }), ref: makeDocRef(col, id) } : { exists: false, id, ref: makeDocRef(col, id) };
      },
      set: async (payload, opts = {}) => {
        const prev = opts.merge && store[col][id] ? { ...store[col][id] } : {};
        const next = { ...prev, ...payload };
        for (const [k, v] of Object.entries(next)) {
          if (v === DELETE_SENTINEL) delete next[k];
        }
        store[col][id] = next;
      },
      delete: async () => {
        delete store[col][id];
      },
    };
  }

  return {
    store,
    collection: (col) => ({
      doc: (id) => makeDocRef(col, id),
      get: async () => ({
        docs: Object.entries(store[col] || {}).map(([id, data]) => ({
          id,
          data: () => ({ ...data }),
          ref: makeDocRef(col, id),
        })),
      }),
    }),
  };
}

const fieldValue = {
  serverTimestamp: () => 'SERVER_TS',
  delete: () => DELETE_SENTINEL,
};

async function withServer(app, fn) {
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('encryptApiKey and decryptApiKey roundtrip and detect tampering', () => {
  const config = loadTokenCryptoConfig({
    CALCOM_TOKEN_ENCRYPTION_KEY: KEY_V1,
    CALCOM_TOKEN_KEY_VERSION: 'v1',
  });
  const encrypted = encryptApiKey('cal_live_super_secret_key', config);
  assert.equal(encrypted.keyVersion, 'v1');
  assert.equal(JSON.stringify(encrypted).includes('cal_live_super_secret_key'), false);
  assert.equal(decryptApiKey(encrypted, config), 'cal_live_super_secret_key');

  const tampered = { ...encrypted, apiKeyEncrypted: Buffer.from('tampered').toString('base64') };
  assert.throws(() => decryptApiKey(tampered, config));
});

test('POST /tokens stores encrypted doc with keyVersion and never plain key; proxy decrypts in memory', async () => {
  const cryptoConfig = loadTokenCryptoConfig({
    CALCOM_TOKEN_ENCRYPTION_KEY: KEY_V1,
    CALCOM_TOKEN_KEY_VERSION: 'v1',
  });
  const firestore = makeFakeFirestore();
  const seenAuthHeaders = [];
  const app = createCalcomApp({
    firestore,
    fieldValue,
    cryptoConfig,
    auth: {
      verifyIdToken: async () => ({ uid: 'mentor-1', email: 'm1@bgr8.uk' }),
    },
    fetchImpl: async (_url, opts) => {
      seenAuthHeaders.push(opts.headers.Authorization);
      return new Response(JSON.stringify({ event_types: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  });

  const plainKey = 'cal_live_plaintext_never_in_firestore';
  await withServer(app, async (baseUrl) => {
    const saveRes = await fetch(`${baseUrl}/tokens`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ok',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ apiKey: plainKey, calComUsername: 'alice' }),
    });
    assert.equal(saveRes.status, 200);

    const stored = firestore.store.calcomTokensSecure['mentor-1'];
    assert.ok(stored);
    assert.equal(stored.apiKey, undefined);
    assert.equal(stored.keyVersion, 'v1');
    assert.ok(stored.apiKeyEncrypted);
    assert.equal(JSON.stringify(stored).includes(plainKey), false);

    const proxyRes = await fetch(`${baseUrl}/calcom/event-types`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ok' },
    });
    assert.equal(proxyRes.status, 200);
    assert.equal(seenAuthHeaders[0], `Bearer ${plainKey}`);
  });
});

test('key rotation decrypts v1 documents under v2 config and migration script encrypts plaintext docs', async () => {
  const firestore = makeFakeFirestore({
    calcomTokensSecure: {
      'm-plain': { mentorUid: 'm-plain', apiKey: 'cal_old_plain_1', calComUsername: 'bob' },
    },
    calcomTokens: {
      'm-legacy': { apiKey: 'cal_legacy_plain_2', calComUsername: 'carol' },
    },
  });

  const v1Config = loadTokenCryptoConfig({
    CALCOM_TOKEN_ENCRYPTION_KEY: KEY_V1,
    CALCOM_TOKEN_KEY_VERSION: 'v1',
  });
  const v2Config = loadTokenCryptoConfig({
    CALCOM_TOKEN_ENCRYPTION_KEY: KEY_V2,
    CALCOM_TOKEN_KEY_VERSION: 'v2',
    CALCOM_TOKEN_PREVIOUS_KEYS: `v1:${KEY_V1}`,
  });

  // Dry-run does not mutate Firestore
  const dryStats = await migrateExistingTokens({
    firestore,
    cryptoConfig: v1Config,
    fieldValue,
    apply: false,
  });
  assert.equal(dryStats.migrated, 1);
  assert.equal(dryStats.migratedFromLegacy, 1);
  assert.equal(firestore.store.calcomTokensSecure['m-plain'].apiKey, 'cal_old_plain_1');

  // Apply encrypts both docs under v1 and deletes plaintext apiKey + legacy doc
  const applyStats = await migrateExistingTokens({
    firestore,
    cryptoConfig: v1Config,
    fieldValue,
    apply: true,
  });
  assert.equal(applyStats.migrated, 1);
  assert.equal(applyStats.migratedFromLegacy, 1);
  assert.equal(firestore.store.calcomTokensSecure['m-plain'].apiKey, undefined);
  assert.equal(firestore.store.calcomTokensSecure['m-plain'].keyVersion, 'v1');
  assert.equal(firestore.store.calcomTokens['m-legacy'], undefined);
  assert.equal(decryptApiKey(firestore.store.calcomTokensSecure['m-plain'], v2Config), 'cal_old_plain_1');
  assert.equal(decryptApiKey(firestore.store.calcomTokensSecure['m-legacy'], v2Config), 'cal_legacy_plain_2');

  // Running migration under v2 rotates v1 docs to v2
  const rotateStats = await migrateExistingTokens({
    firestore,
    cryptoConfig: v2Config,
    fieldValue,
    apply: true,
  });
  assert.equal(rotateStats.migrated, 2);
  assert.equal(firestore.store.calcomTokensSecure['m-plain'].keyVersion, 'v2');
  assert.equal(decryptApiKey(firestore.store.calcomTokensSecure['m-plain'], v2Config), 'cal_old_plain_1');
});
