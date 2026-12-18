import test from 'node:test';
import assert from 'node:assert/strict';
import { createCalcomApp } from '../calComServer.mjs';

const TEST_CRYPTO_CONFIG = {
  currentVersion: 'v1',
  keys: { v1: Buffer.alloc(32, 9) },
};

function makeDeps(overrides = {}) {
  const fetchCalls = [];
  const tokenDocs = overrides.tokenDocs ?? {
    mentor1: { apiKey: 'cal_key_m1', calComUsername: 'mentor-one' },
    mentor2: { apiKey: 'cal_key_m2', calComUsername: 'mentor-two' },
  };
  const users = overrides.users ?? {
    admin1: { roles: { admin: true } },
    mentor1: { roles: { admin: false } },
  };

  const firestore = {
    collection: (name) => ({
      doc: (id) => ({
        get: async () => {
          if (name === 'calcomTokensSecure' && tokenDocs[id]) {
            return { exists: true, data: () => tokenDocs[id] };
          }
          if (name === 'users' && users[id]) {
            return { exists: true, data: () => users[id] };
          }
          return { exists: false };
        },
        set: async () => undefined,
        delete: async () => undefined,
      }),
    }),
  };

  const auth = {
    verifyIdToken: async (token) => {
      if (token === 'token-mentor1') return { uid: 'mentor1', email: 'm1@bgr8.uk' };
      if (token === 'token-admin1') return { uid: 'admin1', email: 'admin@bgr8.uk' };
      throw new Error('invalid token');
    },
  };

  const fetchImpl = async (url, opts) => {
    fetchCalls.push({ url, opts });
    return new Response(JSON.stringify({ status: 'success', data: [] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  return {
    firestore,
    auth,
    fetchImpl,
    fetchCalls,
    cryptoConfig: TEST_CRYPTO_CONFIG,
    isFirebaseReady: overrides.isFirebaseReady ?? (() => true),
  };
}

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

test('GET /health reports Firebase readiness (200 ready, 503 not ready)', async () => {
  const readyApp = createCalcomApp(makeDeps({ isFirebaseReady: () => true }));
  await withServer(readyApp, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/health`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { status: 'ok', firebaseReady: true });
  });

  const unreadyApp = createCalcomApp(makeDeps({ isFirebaseReady: () => false }));
  await withServer(unreadyApp, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/health`);
    assert.equal(res.status, 503);
    assert.deepEqual(await res.json(), { status: 'degraded', firebaseReady: false });
  });
});

test('authenticateRequest rejects missing and invalid bearer tokens', async () => {
  const app = createCalcomApp(makeDeps());
  await withServer(app, async (baseUrl) => {
    const missing = await fetch(`${baseUrl}/tokens/status`);
    assert.equal(missing.status, 401);

    const invalid = await fetch(`${baseUrl}/tokens/status`, {
      headers: { Authorization: 'Bearer nope' },
    });
    assert.equal(invalid.status, 401);
  });
});

test('resolveTargetUid blocks non-admin access to another mentor and allows admins', async () => {
  const app = createCalcomApp(makeDeps());
  await withServer(app, async (baseUrl) => {
    const forbidden = await fetch(`${baseUrl}/tokens/status?mentorUid=mentor2`, {
      headers: { Authorization: 'Bearer token-mentor1' },
    });
    assert.equal(forbidden.status, 403);

    const allowed = await fetch(`${baseUrl}/tokens/status?mentorUid=mentor2`, {
      headers: { Authorization: 'Bearer token-admin1' },
    });
    assert.equal(allowed.status, 200);
    assert.deepEqual(await allowed.json(), {
      connected: true,
      calComUsername: 'mentor-two',
    });
  });
});

test('callCalcomApi forwards bearer apiKey and query params to Cal.com v2', async () => {
  const deps = makeDeps();
  const app = createCalcomApp(deps);
  await withServer(app, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/calcom/availability`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer token-mentor1',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        dateFrom: '2026-12-20',
        dateTo: '2026-12-21',
        eventTypeId: 42,
      }),
    });
    assert.equal(res.status, 200);
    assert.equal(deps.fetchCalls.length, 1);
    const call = deps.fetchCalls[0];
    const url = new URL(call.url);
    assert.equal(url.origin, 'https://api.cal.com');
    assert.equal(url.pathname, '/v2/availability');
    assert.equal(url.searchParams.get('username'), 'mentor-one');
    assert.equal(url.searchParams.get('dateFrom'), '2026-12-20');
    assert.equal(url.searchParams.get('dateTo'), '2026-12-21');
    assert.equal(url.searchParams.get('eventTypeId'), '42');
    assert.equal(call.opts.headers.Authorization, 'Bearer cal_key_m1');
  });
});
