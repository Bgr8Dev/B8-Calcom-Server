// Cal.com proxy server with secure token storage
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import { rateLimit, ipKeyGenerator } from 'express-rate-limit';
import dotenv from 'dotenv';
import admin from 'firebase-admin';
import { serverLogger } from './logger.mjs';
import {
  assertFirebasePrivateKeyLooksValid,
  normalizeFirebasePrivateKey,
} from './normalizeFirebasePrivateKey.mjs';
import {
  decryptApiKey,
  encryptApiKey,
  loadTokenCryptoConfig,
} from './tokenCrypto.mjs';

dotenv.config();

const CALCOM_API_BASE = 'https://api.cal.com/v2';
const TOKEN_COLLECTION = 'calcomTokensSecure';
const LEGACY_TOKEN_COLLECTION = 'calcomTokens';

export const DEFAULT_CORS_ORIGINS = [
  'https://bgr8.uk',
  'https://www.bgr8.uk',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
];

export const BOOKING_REQUEST_FIELDS = [
  'eventTypeId',
  'startTime',
  'endTime',
  'start',
  'end',
  'attendeeName',
  'attendeeEmail',
  'attendee',
  'timeZone',
  'language',
  'metadata',
  'location',
];

const BOOKING_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

class HttpError extends Error {
  constructor(statusCode, clientMessage, internalMessage) {
    super(internalMessage || clientMessage);
    this.statusCode = statusCode;
    this.clientMessage = clientMessage;
  }
}

class CorsForbiddenError extends Error {
  constructor() {
    super('Origin not allowed by CORS');
    this.statusCode = 403;
  }
}

export function parseAllowedOrigins(raw = process.env.CORS_ALLOWED_ORIGINS) {
  if (!raw || typeof raw !== 'string') {
    return [...DEFAULT_CORS_ORIGINS];
  }
  const parsed = raw
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  return parsed.length > 0 ? parsed : [...DEFAULT_CORS_ORIGINS];
}

export function validateBookingId(bookingId) {
  if (bookingId === undefined || bookingId === null || bookingId === '') {
    return { ok: false, error: 'bookingId is required' };
  }
  if (typeof bookingId === 'number') {
    if (!Number.isInteger(bookingId) || bookingId <= 0) {
      return { ok: false, error: 'Invalid bookingId' };
    }
    return { ok: true, id: String(bookingId) };
  }
  if (typeof bookingId !== 'string') {
    return { ok: false, error: 'Invalid bookingId' };
  }
  const trimmed = bookingId.trim();
  if (!BOOKING_ID_RE.test(trimmed)) {
    return { ok: false, error: 'Invalid bookingId' };
  }
  return { ok: true, id: trimmed };
}

export function sanitizeBookingRequest(bookingRequest) {
  if (
    !bookingRequest ||
    typeof bookingRequest !== 'object' ||
    Array.isArray(bookingRequest)
  ) {
    return null;
  }
  const clean = {};
  for (const field of BOOKING_REQUEST_FIELDS) {
    if (Object.hasOwn(bookingRequest, field) && bookingRequest[field] !== undefined) {
      clean[field] = bookingRequest[field];
    }
  }
  return clean;
}

function parsePositiveInt(raw, fallback) {
  const num = Number(raw);
  return Number.isInteger(num) && num > 0 ? num : fallback;
}

const hasFirebaseConfig = () =>
  !!process.env.FIREBASE_PROJECT_ID &&
  !!process.env.FIREBASE_CLIENT_EMAIL &&
  !!process.env.FIREBASE_PRIVATE_KEY;

function initFirebaseAdmin() {
  if (admin.apps.length) {
    return;
  }
  if (!hasFirebaseConfig()) {
    serverLogger.error('Missing Firebase Admin configuration for Cal.com server.');
    process.exit(1);
  }
  try {
    const privateKey = normalizeFirebasePrivateKey(process.env.FIREBASE_PRIVATE_KEY);
    assertFirebasePrivateKeyLooksValid(privateKey);
    admin.initializeApp({
      credential: admin.credential.cert({
        projectId: process.env.FIREBASE_PROJECT_ID,
        clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
        privateKey,
      }),
    });
  } catch (error) {
    serverLogger.error(
      'Invalid FIREBASE_PRIVATE_KEY for Cal.com server:',
      error instanceof Error ? error.message : error
    );
    serverLogger.error(
      'Fix .env: set FIREBASE_PRIVATE_KEY from the service account JSON private_key field (quoted, with \\n). See .env.example.'
    );
    process.exit(1);
  }
}

const getBearerToken = (req) => {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) return null;
  return header.slice('Bearer '.length);
};

export function createCalcomApp(deps = {}) {
  const firestore = deps.firestore ?? admin.firestore();
  const auth = deps.auth ?? admin.auth();
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  const fieldValue = deps.fieldValue ?? admin.firestore.FieldValue;
  const cryptoConfig = deps.cryptoConfig ?? loadTokenCryptoConfig(process.env);
  const isFirebaseReady = deps.isFirebaseReady ?? (() => admin.apps.length > 0);

  const allowedOrigins = new Set(deps.allowedOrigins ?? parseAllowedOrigins());
  const windowMs = deps.rateLimitWindowMs ?? parsePositiveInt(process.env.RATE_LIMIT_WINDOW_MS, 60_000);
  const ipMax = deps.rateLimitIpMax ?? parsePositiveInt(process.env.RATE_LIMIT_IP_MAX, 120);
  const userMax = deps.rateLimitUserMax ?? parsePositiveInt(process.env.RATE_LIMIT_USER_MAX, 60);

  const app = express();
  app.set('trust proxy', 1);

  app.use(
    cors({
      origin(origin, callback) {
        if (!origin || allowedOrigins.has(origin)) {
          return callback(null, true);
        }
        return callback(new CorsForbiddenError());
      },
    })
  );
  app.use(express.json({ limit: '100kb' }));

  const ipLimiter = rateLimit({
    windowMs,
    limit: ipMax,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'Too many requests' },
  });

  const userLimiter = rateLimit({
    windowMs,
    limit: userMax,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => req.auth?.uid || ipKeyGenerator(req.ip || '127.0.0.1'),
    message: { error: 'Too many requests' },
  });

  const authenticateRequest = async (req, res, next) => {
    try {
      const token = getBearerToken(req);
      if (!token) {
        return res.status(401).json({ error: 'Missing auth token' });
      }
      const decodedToken = await auth.verifyIdToken(token);
      req.auth = { uid: decodedToken.uid, email: decodedToken.email };
      return next();
    } catch (error) {
      serverLogger.warn('Auth token verification failed.', error);
      return res.status(401).json({ error: 'Invalid auth token' });
    }
  };

  const isAdminUser = async (uid) => {
    const userDoc = await firestore.collection('users').doc(uid).get();
    if (!userDoc.exists) return false;
    const data = userDoc.data() || {};
    const roles = data.roles || {};
    return roles.admin === true || data.admin === true;
  };

  const resolveTargetUid = async (req) => {
    const requestedUid = req.body?.mentorUid || req.query?.mentorUid;
    if (!requestedUid || requestedUid === req.auth.uid) {
      return req.auth.uid;
    }
    const isAdmin = await isAdminUser(req.auth.uid);
    if (!isAdmin) {
      throw new HttpError(403, 'Unauthorized', 'Not authorized to access this mentor');
    }
    return requestedUid;
  };

  const getTokenDoc = async (uid) => {
    const tokenDoc = await firestore.collection(TOKEN_COLLECTION).doc(uid).get();
    if (tokenDoc.exists) {
      const data = tokenDoc.data() || {};
      const apiKey = decryptApiKey(data, cryptoConfig);
      if (!apiKey) return null;
      return { ...data, apiKey };
    }

    const legacyDoc = await firestore.collection(LEGACY_TOKEN_COLLECTION).doc(uid).get();
    if (!legacyDoc.exists) {
      return null;
    }

    const legacyData = legacyDoc.data() || {};
    const legacyApiKey = decryptApiKey(legacyData, cryptoConfig);
    if (!legacyApiKey || !legacyData.calComUsername) {
      return null;
    }

    const encrypted = encryptApiKey(legacyApiKey, cryptoConfig);
    await firestore.collection(TOKEN_COLLECTION).doc(uid).set(
      {
        mentorUid: uid,
        ...encrypted,
        calComUsername: legacyData.calComUsername,
        updatedAt: fieldValue.serverTimestamp(),
        createdAt: fieldValue.serverTimestamp(),
        migratedFromLegacy: true,
      },
      { merge: true }
    );
    await firestore.collection(LEGACY_TOKEN_COLLECTION).doc(uid).delete();
    serverLogger.info('Migrated legacy Cal.com token for mentor:', uid);
    return {
      mentorUid: uid,
      calComUsername: legacyData.calComUsername,
      keyVersion: encrypted.keyVersion,
      apiKey: legacyApiKey,
      migratedFromLegacy: true,
    };
  };

  const getTokenOrThrow = async (uid) => {
    const tokenDoc = await getTokenDoc(uid);
    if (!tokenDoc || !tokenDoc.apiKey || !tokenDoc.calComUsername) {
      throw new HttpError(400, 'Cal.com token not configured');
    }
    return tokenDoc;
  };

  const callCalcomApi = async ({ endpoint, apiKey, query, method = 'GET', body }) => {
    const url = new URL(`${CALCOM_API_BASE}${endpoint}`);
    if (query) {
      Object.entries(query).forEach(([key, value]) => {
        if (value !== undefined && value !== null && value !== '') {
          url.searchParams.append(key, String(value));
        }
      });
    }
    const response = await fetchImpl(url.toString(), {
      method,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await response.json().catch(() => ({}));
    return { response, data };
  };

  const handleRouteError = (res, error, logLabel, fallbackStatus = 500, fallbackMessage = 'Proxy error') => {
    serverLogger.error(logLabel, error);
    if (error instanceof HttpError) {
      return res.status(error.statusCode).json({ error: error.clientMessage });
    }
    return res.status(fallbackStatus).json({ error: fallbackMessage });
  };

  app.get('/', (_req, res) => {
    res.send('Cal.com Proxy Server is running');
  });

  app.get('/health', (_req, res) => {
    const firebaseReady = Boolean(isFirebaseReady());
    return res.status(firebaseReady ? 200 : 503).json({
      status: firebaseReady ? 'ok' : 'degraded',
      firebaseReady,
    });
  });

  app.use('/tokens', ipLimiter, authenticateRequest, userLimiter);
  app.use('/calcom', ipLimiter, authenticateRequest, userLimiter);

  app.post('/tokens', async (req, res) => {
    try {
      const { apiKey, calComUsername } = req.body || {};
      if (!apiKey || !calComUsername) {
        return res.status(400).json({ error: 'apiKey and calComUsername are required' });
      }
      const encrypted = encryptApiKey(String(apiKey), cryptoConfig);
      const docPayload = {
        mentorUid: req.auth.uid,
        ...encrypted,
        calComUsername,
        updatedAt: fieldValue.serverTimestamp(),
        createdAt: fieldValue.serverTimestamp(),
      };
      if (typeof fieldValue.delete === 'function') {
        docPayload.apiKey = fieldValue.delete();
      }
      await firestore.collection(TOKEN_COLLECTION).doc(req.auth.uid).set(docPayload, { merge: true });
      serverLogger.info('Cal.com API key stored (encrypted) for mentor:', req.auth.uid);
      return res.json({ success: true, calComUsername, keyVersion: encrypted.keyVersion });
    } catch (error) {
      return handleRouteError(res, error, 'Error storing Cal.com API key:', 500, 'Failed to store Cal.com API key');
    }
  });

  app.get('/tokens/status', async (req, res) => {
    try {
      const uid = await resolveTargetUid(req);
      const tokenDoc = await getTokenDoc(uid);
      if (!tokenDoc) {
        return res.json({ connected: false });
      }
      return res.json({ connected: true, calComUsername: tokenDoc.calComUsername || '' });
    } catch (error) {
      return handleRouteError(res, error, 'Error fetching Cal.com token status:', 500, 'Proxy error');
    }
  });

  app.delete('/tokens', async (req, res) => {
    try {
      const uid = await resolveTargetUid(req);
      await firestore.collection(TOKEN_COLLECTION).doc(uid).delete();
      serverLogger.info('Cal.com API key removed for mentor:', uid);
      return res.json({ success: true });
    } catch (error) {
      return handleRouteError(res, error, 'Error removing Cal.com API key:', 500, 'Proxy error');
    }
  });

  app.post('/calcom/event-types', async (req, res) => {
    try {
      const uid = await resolveTargetUid(req);
      const tokenDoc = await getTokenOrThrow(uid);
      serverLogger.debug('Fetching Cal.com event types for:', uid);
      const { response, data } = await callCalcomApi({
        endpoint: '/event-types',
        apiKey: tokenDoc.apiKey,
        query: { username: tokenDoc.calComUsername },
      });
      return res.status(response.status).json(data);
    } catch (error) {
      return handleRouteError(res, error, 'Cal.com event types proxy error:');
    }
  });

  app.post('/calcom/bookings/list', async (req, res) => {
    try {
      const { startTime, endTime } = req.body || {};
      const uid = await resolveTargetUid(req);
      const tokenDoc = await getTokenOrThrow(uid);
      serverLogger.debug('Fetching Cal.com bookings for:', uid);
      const { response, data } = await callCalcomApi({
        endpoint: '/bookings',
        apiKey: tokenDoc.apiKey,
        query: {
          username: tokenDoc.calComUsername,
          startTime,
          endTime,
          start: startTime,
          end: endTime,
        },
      });
      return res.status(response.status).json(data);
    } catch (error) {
      return handleRouteError(res, error, 'Cal.com bookings proxy error:');
    }
  });

  app.post('/calcom/bookings', async (req, res) => {
    try {
      const { bookingRequest } = req.body || {};
      if (!bookingRequest) {
        return res.status(400).json({ error: 'bookingRequest is required' });
      }
      const cleanBooking = sanitizeBookingRequest(bookingRequest);
      if (!cleanBooking) {
        return res.status(400).json({ error: 'bookingRequest must be an object' });
      }
      const uid = await resolveTargetUid(req);
      const tokenDoc = await getTokenOrThrow(uid);
      serverLogger.info('Creating Cal.com booking for:', uid);
      const { response, data } = await callCalcomApi({
        endpoint: '/bookings',
        apiKey: tokenDoc.apiKey,
        method: 'POST',
        body: {
          ...cleanBooking,
          username: tokenDoc.calComUsername,
        },
      });
      return res.status(response.status).json(data);
    } catch (error) {
      return handleRouteError(res, error, 'Cal.com booking proxy error:');
    }
  });

  app.post('/calcom/bookings/cancel', async (req, res) => {
    try {
      const { bookingId, reason } = req.body || {};
      const check = validateBookingId(bookingId);
      if (!check.ok) {
        return res.status(400).json({ error: check.error });
      }
      const uid = await resolveTargetUid(req);
      const tokenDoc = await getTokenOrThrow(uid);
      serverLogger.info('Canceling Cal.com booking for:', uid);
      const { response, data } = await callCalcomApi({
        endpoint: `/bookings/${encodeURIComponent(check.id)}`,
        apiKey: tokenDoc.apiKey,
        method: 'DELETE',
        body: typeof reason === 'string' && reason ? { reason } : undefined,
      });
      return res.status(response.status).json(data);
    } catch (error) {
      return handleRouteError(res, error, 'Cal.com booking cancellation error:');
    }
  });

  app.post('/calcom/availability', async (req, res) => {
    try {
      const { dateFrom, dateTo, eventTypeId } = req.body || {};
      if (!dateFrom || !dateTo) {
        return res.status(400).json({ error: 'dateFrom and dateTo are required' });
      }
      const uid = await resolveTargetUid(req);
      const tokenDoc = await getTokenOrThrow(uid);
      serverLogger.debug('Fetching Cal.com availability for:', uid);
      const { response, data } = await callCalcomApi({
        endpoint: '/availability',
        apiKey: tokenDoc.apiKey,
        query: {
          username: tokenDoc.calComUsername,
          dateFrom,
          dateTo,
          eventTypeId,
        },
      });
      return res.status(response.status).json(data);
    } catch (error) {
      return handleRouteError(res, error, 'Cal.com availability proxy error:');
    }
  });

  app.post('/calcom/schedules', async (req, res) => {
    try {
      const uid = await resolveTargetUid(req);
      const tokenDoc = await getTokenOrThrow(uid);
      serverLogger.debug('Fetching Cal.com schedules for:', uid);
      const { response, data } = await callCalcomApi({
        endpoint: '/schedules',
        apiKey: tokenDoc.apiKey,
        query: { username: tokenDoc.calComUsername },
      });
      return res.status(response.status).json(data);
    } catch (error) {
      return handleRouteError(res, error, 'Cal.com schedules proxy error:');
    }
  });

  app.use((error, _req, res, next) => {
    if (error instanceof CorsForbiddenError) {
      return res.status(403).json({ error: 'Origin not allowed' });
    }
    return next(error);
  });

  return app;
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  initFirebaseAdmin();
  const cryptoConfig = loadTokenCryptoConfig(process.env);
  const PORT = process.env.PORT || 4000;
  const app = createCalcomApp({ cryptoConfig });
  app.listen(PORT, () => {
    serverLogger.info(`Cal.com proxy server running on http://localhost:${PORT}`);
  });
}
