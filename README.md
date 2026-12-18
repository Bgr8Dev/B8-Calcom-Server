<div align="center">

<img src="docs/assets/favicon.svg" alt="Bgr8" width="96" height="96">

# B8-Calcom-Server

Express proxy between the Bgr8 legacy website and Cal.com's API. Cal.com tokens stay on the server; every non-health request requires a Firebase ID token.

[![Lint](https://github.com/Bgr8Dev/B8-Calcom-Server/actions/workflows/lint.yml/badge.svg?branch=master)](https://github.com/Bgr8Dev/B8-Calcom-Server/actions/workflows/lint.yml)
[![Code quality](https://github.com/Bgr8Dev/B8-Calcom-Server/actions/workflows/code_quality.yml/badge.svg?branch=master)](https://github.com/Bgr8Dev/B8-Calcom-Server/actions/workflows/code_quality.yml)
[![Version](https://img.shields.io/badge/version-1.0.1-brightgreen)](package.json)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-Express-339933?logo=node.js&logoColor=white)](https://expressjs.com)
[![Firebase](https://img.shields.io/badge/Firebase-Admin-FFCA28?logo=firebase&logoColor=black)](https://firebase.google.com)
[![repo](https://img.shields.io/badge/org-Bgr8Dev-1d4f91)](https://github.com/Bgr8Dev/B8-Calcom-Server)

[Overview](#overview) · [Quick start](#quick-start) · [Scripts](#scripts) · [Environments](#environments--urls) · [Contributing](#contributing)

</div>

> [!NOTE]
> **Authoritative source:** `Bgr8Dev/B8-Calcom-Server` is the single authoritative source of truth for the Cal.com proxy server. [Bgr8Legacy](https://github.com/Bgr8Dev/Bgr8Legacy) keeps a mirrored copy in `calcom-server/` (for `npm run calcom:server` / `npm run dev:stack`) checked by `npm run check:drift` — edit this repo first and sync to Legacy, rather than editing `Bgr8Legacy/calcom-server/` independently (pending Humza's decision on Option A git-dependency removal vs Option B archival). This is a small standalone Node server, not a Cloudflare Worker, and has **no `develop` branch** — use `master`, never `main`.

## Table of contents

- [Overview](#overview)
- [Architecture](#architecture)
- [Environments & URLs](#environments--urls)
- [Quick start](#quick-start)
- [Scripts](#scripts)
- [Endpoints](#endpoints)
- [Environment variables](#environment-variables)
- [Related repos](#related-repos)
- [Contributing](#contributing)
- [License](#license)

## Overview

The legacy website never holds a Cal.com API token in the browser. This server stores those tokens server-side and forwards booking, availability, and event-type calls after verifying `Authorization: Bearer <Firebase ID token>`.

**Stack:** Node >=22 (built-in `fetch`), Express 5, `firebase-admin`, `cors`, `express-rate-limit`, `dotenv`.

## Architecture

```mermaid
flowchart LR
  spa["Bgr8Legacy SPA"] -->|"Bearer Firebase ID token"| proxy["B8-Calcom-Server :4000"]
  proxy --> firebase["Firebase Admin — verify token"]
  proxy --> cal["Cal.com API"]
  proxy --> store["Server-side Cal.com token store"]
```

## Environments & URLs

| Environment | How it runs | URL | Access |
| ----------- | ----------- | --- | ------ |
| Local | `npm start` (or `npm run dev`) | `http://localhost:4000` | Firebase bearer on all routes except `/` and `/health` |
| Legacy local stack | From Bgr8Legacy: `npm run dev:stack` or `npm run calcom:server` | `http://localhost:4000` | Same |
| Production website | The website Worker / SPA talks to the deployed proxy used by Bgr8Legacy, not a `*.bgr8.uk` Worker in this repo | — | Not a public marketing host |

There is no Cloudflare Access app in this repository. Do not expose the proxy without Firebase auth.

## Quick start

```bash
git clone https://github.com/Bgr8Dev/B8-Calcom-Server.git
cd B8-Calcom-Server
git checkout master
npm run setup
npm start
```

`npm run setup` copies `.env.example` → `.env` if you do not already have one, then installs dependencies. It never overwrites an existing file unless you pass `--force`, which writes a `.bak` copy first. Fill the Firebase Admin keys listed at the end of the command (names only).

Health check: `http://localhost:4000/` (plain text) or `http://localhost:4000/health` (JSON with Firebase readiness).

To run the proxy next to the legacy website, prefer the Bgr8Legacy stack:

```bash
cd ../Bgr8Legacy
npm run dev:stack
```

A longer walkthrough is in [QUICK_START.md](QUICK_START.md).

## Scripts

| Script | What it does |
| ------ | ------------ |
| `npm run setup` | Create `.env` from `.env.example` if missing, then `npm install` |
| `npm start` | Start the proxy (`node calComServer.mjs`, default port 4000 or `PORT`) |
| `npm run dev` | Start the proxy with auto-restart on file changes (`node --watch calComServer.mjs`) |
| `npm run lint` | Run ESLint across all ESM Node source files |
| `npm test` | Run all unit & proxy tests (`node --test test/*.test.mjs`) |
| `npm run check:drift` | Verify `calComServer.mjs` and `normalizeFirebasePrivateKey.mjs` match `../Bgr8Legacy/calcom-server` |

## Endpoints

All of these except `/` and `/health` require `Authorization: Bearer <Firebase_ID_Token>`:

| Method | Path | Purpose |
| ------ | ---- | ------- |
| `GET` | `/` | Liveness banner |
| `GET` | `/health` | JSON health check with Firebase Admin readiness (`200` / `503`) |
| `POST` | `/tokens` | Store a Cal.com token |
| `GET` | `/tokens/status` | Status + username (`mentorUid` query) |
| `DELETE` | `/tokens` | Remove a stored token |
| `POST` | `/calcom/event-types` | Event types |
| `POST` | `/calcom/bookings/list` | List bookings |
| `POST` | `/calcom/bookings` | Create a booking |
| `POST` | `/calcom/bookings/cancel` | Cancel a booking |
| `POST` | `/calcom/availability` | Availability |
| `POST` | `/calcom/schedules` | Schedules |

## Environment variables

Create a `.env` in the repo root with `npm run setup` (never commit it). Names only:

| Name | Purpose |
| ---- | ------- |
| `PORT` | Listen port (default `4000`) |
| `CORS_ALLOWED_ORIGINS` | Comma-separated allowed CORS origins (defaults to `bgr8.uk` + `localhost:5173`) |
| `RATE_LIMIT_WINDOW_MS` | Rate limit window in ms (default `60000`) |
| `RATE_LIMIT_IP_MAX` | Max requests per IP per window (default `120`) |
| `RATE_LIMIT_USER_MAX` | Max requests per authenticated `uid` per window (default `60`) |
| `FIREBASE_PROJECT_ID` | Firebase project |
| `FIREBASE_CLIENT_EMAIL` | Service account email |
| `FIREBASE_PRIVATE_KEY` | Service account private key |
| `CALCOM_TOKEN_ENCRYPTION_KEY` | 32-byte AES-256-GCM key (base64 or 64-char hex) for encrypting stored Cal.com API keys |
| `CALCOM_TOKEN_KEY_VERSION` | Active encryption key version label stored on each token doc (default `v1`) |
| `CALCOM_TOKEN_PREVIOUS_KEYS` | Optional `v0:<key>,...` map of retired keys kept readable during rotation |

### Encrypting existing tokens and rollback

Run `node scripts/encrypt-existing-calcom-tokens.mjs` for a dry run, then `--apply` to encrypt any remaining plaintext `calcomTokensSecure` / `calcomTokens` documents in Firestore. To roll back a key rotation, set `CALCOM_TOKEN_KEY_VERSION` back to the prior version while keeping the newer key in `CALCOM_TOKEN_PREVIOUS_KEYS`. Emergency plaintext rollback requires restoring from a pre-migration Firestore export.

> [!CAUTION]
> Never commit Firebase private keys or Cal.com tokens, and never paste them into a pull request.

If you see `ERR_CONNECTION_REFUSED` from the website: confirm this server is running on port 4000, that the port is free, that the site's CSP allows `http://localhost:4000`, and that the Firebase Admin variables are set.

## Related repos

| Repo | Role |
| ---- | ---- |
| [Bgr8Legacy](https://github.com/Bgr8Dev/Bgr8Legacy) | Production website and vendored `calcom-server/` |
| [Bgr8Api](https://github.com/Bgr8Dev/Bgr8Api) | Next-generation bookings live here, not in this proxy |
| [Bgr8App](https://github.com/Bgr8Dev/Bgr8App) | Next-generation client |

## Contributing

Please read [CONTRIBUTING.md](CONTRIBUTING.md). Open pull requests against **`master`**. Do not use `main`.

## License

[MIT](LICENSE).

---

<div align="center">

[Back to top](#b8-calcom-server)

</div>
