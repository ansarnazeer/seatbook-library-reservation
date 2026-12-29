# SeatBook — Library Seat Reservation

Reserve a library seat before you walk in: pick a date and time window, see which of the 24 seats (Silent / Group / Window zones) are free, and book one. The interesting part is not the UI — it is that two students can never book the same seat for overlapping times, and only the owner (or an admin) can cancel a booking.

Built as a weekly portfolio project. It is the first of my projects with real authentication: password hashing, JWT sessions, protected routes and role checks, on top of a SQL database.

## Features

- **Auth** — register/login, passwords hashed with scrypt + per-user salt, HS256 JWT (12h expiry), timing-safe comparisons
- **Overlap-safe booking** — a booking is rejected with `409` if it overlaps an active booking for that seat; back-to-back bookings (10–12, then 12–13) are allowed
- **Race-safe** — the overlap check and insert run in one `BEGIN IMMEDIATE` transaction, so two simultaneous requests for the same seat cannot both succeed
- **Rules** — max 4 hours per booking, no booking in the past, cancel only your own bookings
- **Roles** — the email set in `ADMIN_EMAIL` registers as admin and can list/cancel all bookings
- **Stats** — total seats, bookings today, active bookings and most-booked zone, aggregated in SQL (`GROUP BY`, joins, conditional counts)
- **Zero dependencies** — Node's built-in HTTP server, `node:sqlite` and `node:crypto` only. Nothing to install.

## Tech

| Layer | Choice |
|---|---|
| Runtime | Node.js ≥ 22.5 (uses the built-in `node:sqlite`) |
| Database | SQLite — `users`, `seats`, `bookings` with foreign keys, check constraints and a partial index on active bookings |
| Auth | scrypt password hashing, hand-rolled HS256 JWT (see Limits) |
| Frontend | Vanilla HTML/CSS/JS served by the same server |
| Tests | `node:test` — 6 tests over real HTTP against an in-memory database |

## Run it

```bash
# no npm install needed — there are no dependencies
SEED_DEMO=1 JWT_SECRET=change-me npm start
# open http://localhost:3000
# demo login: demo@seatbook.local / demo1234
```

Environment variables are documented in `.env.example` (`PORT`, `JWT_SECRET`, `DB_PATH`, `ADMIN_EMAIL`, `SEED_DEMO`).

## Test it

```bash
npm test
```

Covers: register/login/wrong password, duplicate email, protected routes without a token, overlap rejection, adjacent-slot acceptance, cancel ownership, cancel freeing the seat, invalid bookings (too long / in the past / unknown seat), seat availability, SQL stats, and the admin-only route.

## API

| Method | Route | Auth | What it does |
|---|---|---|---|
| POST | `/api/auth/register` | — | Create account, returns JWT |
| POST | `/api/auth/login` | — | Log in, returns JWT |
| GET | `/api/me` | user | Current user |
| GET | `/api/seats?startsAt=&endsAt=` | user | Seats with availability for the window |
| POST | `/api/bookings` | user | Book a seat (`409` on overlap) |
| GET | `/api/bookings/mine` | user | My bookings |
| POST | `/api/bookings/:id/cancel` | owner/admin | Cancel a booking |
| GET | `/api/stats` | user | Aggregate stats |
| GET | `/api/admin/bookings` | admin | All bookings |

## How the overlap check works

Two time windows overlap when `existing.starts_at < new.ends_at AND existing.ends_at > new.starts_at`. That one condition handles partial overlaps, full containment, and correctly allows a booking that starts exactly when another ends. It runs inside a transaction with the insert, so the check cannot go stale between reading and writing.

## Limits (honest)

- The JWT implementation is hand-rolled with `node:crypto` to keep zero dependencies and to learn how JWTs work. In production I would use a vetted library (e.g. `jsonwebtoken`) and add refresh tokens / revocation — right now a token is valid until it expires.
- SQLite suits a single library instance; a multi-branch deployment would move to PostgreSQL (the schema and queries port directly) and the overlap rule could become a Postgres exclusion constraint.
- No email verification, password reset, or rate limiting on login yet — those are the next additions before real users.
- The demo account is only seeded when `SEED_DEMO=1`; never enable it in production.
- Not deployed yet — runs locally with the command above.
