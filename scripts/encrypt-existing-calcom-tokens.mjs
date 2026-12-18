#!/usr/bin/env node
/**
 * One-off migration to encrypt existing plaintext Cal.com API keys in Firestore
 * (and re-encrypt documents on older key versions to CALCOM_TOKEN_KEY_VERSION).
 *
 * Usage:
 *   node scripts/encrypt-existing-calcom-tokens.mjs            # dry-run (default)
 *   node scripts/encrypt-existing-calcom-tokens.mjs --apply    # write encrypted docs
 *
 * Rollback note:
 *   1. Key rotation rollback: keep the previous key in CALCOM_TOKEN_PREVIOUS_KEYS
 *      (e.g. "v1:<oldKey>") and set CALCOM_TOKEN_KEY_VERSION back to the old version;
 *      getTokenDoc decrypts by each document's recorded keyVersion without downtime.
 *   2. Emergency plaintext rollback: restore from a pre-migration Firestore export,
 *      or run a one-off script calling decryptApiKey(doc, config) in a secure admin
 *      environment (the decrypt fallback in getTokenDoc still reads plaintext apiKey
 *      fields if needed). Never print or log decrypted keys.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import admin from 'firebase-admin';
import {
  decryptApiKey,
  encryptApiKey,
  isDocEncryptedAtVersion,
  loadTokenCryptoConfig,
} from '../tokenCrypto.mjs';

export const TOKEN_COLLECTION = 'calcomTokensSecure';
export const LEGACY_TOKEN_COLLECTION = 'calcomTokens';

export async function migrateExistingTokens({
  firestore,
  cryptoConfig,
  fieldValue = admin.firestore.FieldValue,
  apply = false,
  includeLegacyCollection = true,
}) {
  const stats = {
    apply,
    targetKeyVersion: cryptoConfig.currentVersion,
    scanned: 0,
    migrated: 0,
    migratedFromLegacy: 0,
    skippedAlreadyEncrypted: 0,
    skippedEmpty: 0,
  };

  const secureSnap = await firestore.collection(TOKEN_COLLECTION).get();
  for (const docSnap of secureSnap.docs) {
    stats.scanned += 1;
    const data = docSnap.data() || {};
    if (isDocEncryptedAtVersion(data, cryptoConfig.currentVersion)) {
      stats.skippedAlreadyEncrypted += 1;
      continue;
    }
    const plain = decryptApiKey(data, cryptoConfig);
    if (!plain) {
      stats.skippedEmpty += 1;
      continue;
    }
    if (apply) {
      const encrypted = encryptApiKey(plain, cryptoConfig);
      const update = {
        ...encrypted,
        updatedAt: fieldValue.serverTimestamp(),
      };
      if (typeof fieldValue.delete === 'function') {
        update.apiKey = fieldValue.delete();
      }
      await docSnap.ref.set(update, { merge: true });
    }
    stats.migrated += 1;
  }

  if (includeLegacyCollection) {
    const legacySnap = await firestore.collection(LEGACY_TOKEN_COLLECTION).get();
    for (const docSnap of legacySnap.docs) {
      stats.scanned += 1;
      const data = docSnap.data() || {};
      const plain = decryptApiKey(data, cryptoConfig);
      if (!plain || !data.calComUsername) {
        stats.skippedEmpty += 1;
        continue;
      }
      if (apply) {
        const encrypted = encryptApiKey(plain, cryptoConfig);
        await firestore.collection(TOKEN_COLLECTION).doc(docSnap.id).set(
          {
            mentorUid: docSnap.id,
            ...encrypted,
            calComUsername: data.calComUsername,
            updatedAt: fieldValue.serverTimestamp(),
            createdAt: fieldValue.serverTimestamp(),
            migratedFromLegacy: true,
          },
          { merge: true }
        );
        await docSnap.ref.delete();
      }
      stats.migratedFromLegacy += 1;
    }
  }

  return stats;
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  dotenv.config();
  const apply = process.argv.includes('--apply');
  if (!admin.apps.length) {
    admin.initializeApp({
      credential: admin.credential.cert({
        projectId: process.env.FIREBASE_PROJECT_ID,
        clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
        privateKey: (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n'),
      }),
    });
  }
  const cryptoConfig = loadTokenCryptoConfig(process.env);
  const stats = await migrateExistingTokens({
    firestore: admin.firestore(),
    cryptoConfig,
    apply,
  });
  console.log(JSON.stringify(stats));
}
