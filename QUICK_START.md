# Cal.com server — quick start

Standalone Express proxy for the Bgr8 legacy website. Cal.com tokens stay on the server. All non-health routes require `Authorization: Bearer <Firebase ID token>`.

> [!NOTE]
> Clone from [`Bgr8Dev/B8-Calcom-Server`](https://github.com/Bgr8Dev/B8-Calcom-Server). The default branch is `master` (never `main`). For a full local website stack, use `npm run dev:stack` inside [Bgr8Legacy](https://github.com/Bgr8Dev/Bgr8Legacy) instead.

## Run this repo on its own

```bash
git clone https://github.com/Bgr8Dev/B8-Calcom-Server.git
cd B8-Calcom-Server
git checkout master
npm run setup
npm start        # or: npm run dev (auto-restarts on file changes)
```

- Port: `4000` (or `PORT`)
- Health: `http://localhost:4000/health` (or `http://localhost:4000/`)

## Run it with the legacy website

```bash
# from Bgr8Legacy
npm run dev:stack          # Vite + this proxy + email + Firebase servers
# or, in a second terminal:
npm run calcom:server
```

## Environment variables

`npm run setup` copies `.env.example` to a gitignored `.env` if you do not already have one (required in any deployed environment):

```bash
PORT=4000
FIREBASE_PROJECT_ID=
FIREBASE_CLIENT_EMAIL=
FIREBASE_PRIVATE_KEY=
```

Never commit those values. `npm run setup -- --force` overwrites after writing a `.bak` copy.

## Endpoints

See the [README](README.md#endpoints) for the full list (`/tokens`, `/calcom/bookings`, `/calcom/availability`, and so on).

## Troubleshooting

If the website logs `ERR_CONNECTION_REFUSED`:

1. Confirm this server is running on port 4000.
2. Check that port 4000 is not already in use.
3. Verify the site CSP allows `http://localhost:4000`.
4. Ensure the Firebase Admin variables above are set.
