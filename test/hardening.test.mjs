import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createCalcomApp,
  parseAllowedOrigins,
  sanitizeBookingRequest,
  validateBookingId,
} from '../calComServer.mjs';

const TEST_CRYPTO_CONFIG = {
  currentVersion: 'v1',
  keys: { v1: Buffer.alloc(32, 7) },
};

function makeMocks(overrides = {}) {
  const fetchCalls = [];
  const tokenDocs = overrides.tokenDocs ?? {
    u1: { apiKey: 'cal_secret_123', calComUsername: 'mentor-alice' },
  };
  const firestore = {
    collection: (name) => ({
      doc: (id) => ({
        get: async () => {
          if (name === 'calcomTokensSecure' && tokenDocs[id]) {
            return { exists: true, data: () => tokenDocs[id] };
          }
          if (name === 'users') {
            return { exists: false, data: () => ({}) };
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
      if (token === 'valid-u1') return { uid: 'u1', email: 'u1@bgr8.uk' };
      throw new Error('bad token');
    },
  };
  const fetchImpl =
    overrides.fetchImpl ??
    (async (url, opts) => {
      fetchCalls.push({ url, opts });
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

  return { firestore, auth, fetchImpl, fetchCalls, cryptoConfig: TEST_CRYPTO_CONFIG };
}

async function withServer(app, fn) {
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('CORS rejects non-listed origins and allows listed origins', async () => {
  const mocks = makeMocks();
  const app = createCalcomApp({
    ...mocks,
    allowedOrigins: ['https://bgr8.uk'],
  });

  await withServer(app, async (baseUrl) => {
    const bad = await fetch(`${baseUrl}/`, {
      headers: { Origin: 'https://evil.example' },
    });
    assert.equal(bad.status, 403);
    assert.equal(bad.headers.get('access-control-allow-origin'), null);

    const good = await fetch(`${baseUrl}/`, {
      headers: { Origin: 'https://bgr8.uk' },
    });
    assert.equal(good.status, 200);
    assert.equal(good.headers.get('access-control-allow-origin'), 'https://bgr8.uk');
  });
});

test('parseAllowedOrigins falls back to defaults when unset', () => {
  assert.ok(parseAllowedOrigins('').includes('https://bgr8.uk'));
  assert.deepEqual(parseAllowedOrigins('https://a.uk, https://b.uk '), ['https://a.uk', 'https://b.uk']);
});

test('bookingId containing / or .. returns 400 and valid id is URL-encoded', async () => {
  assert.equal(validateBookingId('../users').ok, false);
  assert.equal(validateBookingId('123/456').ok, false);
  assert.equal(validateBookingId('bk_123-abc').ok, true);

  const mocks = makeMocks();
  const app = createCalcomApp(mocks);

  await withServer(app, async (baseUrl) => {
    for (const badId of ['../secret', '123/cancel', 'a b']) {
      const res = await fetch(`${baseUrl}/calcom/bookings/cancel`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer valid-u1',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ bookingId: badId }),
      });
      assert.equal(res.status, 400, `expected 400 for ${badId}`);
    }

    const okRes = await fetch(`${baseUrl}/calcom/bookings/cancel`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer valid-u1',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ bookingId: 'bk_42-ok' }),
    });
    assert.equal(okRes.status, 200);
    assert.equal(mocks.fetchCalls.length, 1);
    assert.ok(mocks.fetchCalls[0].url.endsWith('/bookings/bk_42-ok'));
  });
});

test('unknown fields in bookingRequest are dropped and server username wins', async () => {
  const clean = sanitizeBookingRequest({
    eventTypeId: 7,
    startTime: '2026-12-20T10:00:00Z',
    username: 'spoofed',
    evilExtra: 'drop-me',
  });
  assert.deepEqual(clean, { eventTypeId: 7, startTime: '2026-12-20T10:00:00Z' });

  const mocks = makeMocks();
  const app = createCalcomApp(mocks);

  await withServer(app, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/calcom/bookings`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer valid-u1',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        bookingRequest: {
          eventTypeId: 99,
          startTime: '2026-12-20T10:00:00Z',
          endTime: '2026-12-20T10:30:00Z',
          username: 'hijacked',
          adminOverride: true,
        },
      }),
    });
    assert.equal(res.status, 200);
    const forwardedBody = JSON.parse(mocks.fetchCalls[0].opts.body);
    assert.equal(forwardedBody.username, 'mentor-alice');
    assert.equal(forwardedBody.adminOverride, undefined);
    assert.equal(forwardedBody.eventTypeId, 99);
  });
});

test('500 responses do not leak internal error.message', async () => {
  const mocks = makeMocks({
    fetchImpl: async () => {
      throw new Error('ECONNREFUSED internal-secret-host:8443');
    },
  });
  const app = createCalcomApp(mocks);

  await withServer(app, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/calcom/event-types`, {
      method: 'POST',
      headers: { Authorization: 'Bearer valid-u1' },
    });
    assert.equal(res.status, 500);
    const body = await res.json();
    assert.equal(body.error, 'Proxy error');
    assert.equal(JSON.stringify(body).includes('internal-secret-host'), false);
  });
});

test('rate limit returns 429 after configured burst per user', async () => {
  const mocks = makeMocks();
  const app = createCalcomApp({
    ...mocks,
    rateLimitWindowMs: 60_000,
    rateLimitIpMax: 100,
    rateLimitUserMax: 2,
  });

  await withServer(app, async (baseUrl) => {
    const hit = () =>
      fetch(`${baseUrl}/tokens/status`, {
        headers: { Authorization: 'Bearer valid-u1' },
      });

    assert.equal((await hit()).status, 200);
    assert.equal((await hit()).status, 200);
    const limited = await hit();
    assert.equal(limited.status, 429);
    const body = await limited.json();
    assert.equal(body.error, 'Too many requests');
  });
});
