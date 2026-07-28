# Waypoint Backend

Express + PostgreSQL API for the Waypoint job board: auth, job search,
applications, and consent-based pickup location tracking.

## What's here

- `server.js` — Express app + Socket.io (for live admin location updates)
- `db/schema.sql` — tables: `users`, `jobs`, `applications`
- `db/migrate.js` — run this once to create the tables
- `routes/auth.js` — signup / login (bcrypt-hashed passwords, JWT sessions)
- `routes/jobs.js` — job search with keyword + city + distance sorting
- `routes/applications.js` — apply to jobs, candidate-controlled location sharing
- `routes/admin.js` — admin-only applicant list + "mark picked up"

## How the location tracking works

This is the one part worth understanding before you wire up the frontend:

- Location sharing is **off by default** on every application. A candidate
  turns it on themselves via `POST /api/applications/:id/location-sharing`.
- Only the candidate's own token can toggle their own sharing — there's no
  admin endpoint that can turn it on for them.
- While it's on, the candidate's client periodically sends
  `POST /api/applications/:id/location` and that gets pushed live to admins
  over Socket.io.
- Either side can end it: the candidate by toggling sharing off, or the
  admin by hitting "mark picked up" (`POST /api/admin/applications/:id/picked-up`),
  which also flips sharing off server-side so a stray client can't keep pinging.

This mirrors how Uber/Ola-style pickup flows work and keeps you clear of the
"tracked with no way to stop it" pattern that gets apps pulled from stores.

## Setup

1. **Database**: create a free Postgres instance on
   [Supabase](https://supabase.com), [Neon](https://neon.tech), or
   [Railway](https://railway.app). Copy the connection string.
2. Copy `.env.example` to `.env` and fill in `DATABASE_URL` and a random
   `JWT_SECRET` (e.g. `openssl rand -hex 32`).
3. `npm install`
4. `npm run migrate` — creates tables and seeds the 5 sample jobs.
5. `npm run dev` (or `npm start`) — API listens on `PORT` (default 4000).

## Creating your first admin user

Signup always creates a `candidate`. To make one an admin, run this once
against your database (via the Supabase/Neon SQL editor, or `psql`):

```sql
UPDATE users SET role = 'admin' WHERE email = 'you@example.com';
```

## Deploying

- **API**: Render or Railway (needs to stay running for the DB connection
  and Socket.io — Vercel/Netlify serverless functions aren't a good fit for
  this). Set the same env vars as `.env` there.
- **Frontend**: Vercel or Netlify, pointed at the deployed API's URL.
- Set `CORS_ORIGIN` on the API to your deployed frontend's URL(s).

## Endpoints

| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | `/api/auth/signup` | — | Create a candidate account |
| POST | `/api/auth/login` | — | Get a JWT |
| GET | `/api/jobs?keyword=&city=&lat=&lng=&remoteOnly=` | — | Search jobs, sorted by distance if lat/lng given |
| GET | `/api/jobs/:id` | — | Job detail |
| POST | `/api/applications` | candidate | Apply to a job |
| GET | `/api/applications/mine` | candidate | My applications |
| POST | `/api/applications/:id/location-sharing` | candidate (own app only) | Turn pickup tracking on/off |
| POST | `/api/applications/:id/location` | candidate (own app only) | Push a location update |
| GET | `/api/admin/applications` | admin | Full applicant list + live locations |
| POST | `/api/admin/applications/:id/picked-up` | admin | Mark picked up, ends tracking |

## Note on passwords

Passwords are hashed with bcrypt (12 rounds) before they ever touch the
database — there is no plaintext path, including in this test build. If the
database is ever exposed, no one's actual password is recoverable from it.
