'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { createDb } = require('./db');
const { hashPassword, verifyPassword, signToken, verifyToken } = require('./auth');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript' };
const MAX_BOOKING_MS = 4 * 60 * 60 * 1000; // a seat can be booked for at most 4 hours

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
  });
  res.end(body);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 100_000) reject(new Error('body too large'));
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch { reject(new Error('invalid JSON')); }
    });
    req.on('error', reject);
  });
}

const isEmail = (v) => typeof v === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);

function createApp({ dbPath = ':memory:', jwtSecret = 'dev-only-secret' } = {}) {
  const db = createDb(dbPath);

  function currentUser(req) {
    const header = req.headers.authorization || '';
    if (!header.startsWith('Bearer ')) return null;
    const payload = verifyToken(header.slice(7), jwtSecret);
    if (!payload) return null;
    return db.prepare('SELECT id, name, email, role FROM users WHERE id = ?').get(payload.sub) || null;
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const route = `${req.method} ${url.pathname}`;

    // ---- static frontend ----
    if (req.method === 'GET' && !url.pathname.startsWith('/api/')) {
      const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      const full = path.join(PUBLIC_DIR, path.basename(file));
      if (MIME[path.extname(full)] && fs.existsSync(full)) {
        res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] });
        return res.end(fs.readFileSync(full));
      }
      return sendJson(res, 404, { error: 'not found' });
    }

    if (route === 'GET /api/health') return sendJson(res, 200, { ok: true });

    // ---- auth ----
    if (route === 'POST /api/auth/register') {
      const { name, email, password } = await readJson(req);
      if (!name || !isEmail(email) || typeof password !== 'string' || password.length < 8) {
        return sendJson(res, 400, { error: 'name, a valid email and a password of 8+ characters are required' });
      }
      const role = process.env.ADMIN_EMAIL && email.toLowerCase() === process.env.ADMIN_EMAIL.toLowerCase()
        ? 'admin' : 'student';
      try {
        const info = db.prepare('INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, ?)')
          .run(name.trim(), email.toLowerCase(), hashPassword(password), role);
        const user = { id: Number(info.lastInsertRowid), name: name.trim(), email: email.toLowerCase(), role };
        return sendJson(res, 201, { user, token: signToken({ sub: user.id }, jwtSecret) });
      } catch (err) {
        if (String(err.message).includes('UNIQUE')) return sendJson(res, 409, { error: 'email already registered' });
        throw err;
      }
    }

    if (route === 'POST /api/auth/login') {
      const { email, password } = await readJson(req);
      const row = isEmail(email)
        ? db.prepare('SELECT * FROM users WHERE email = ?').get(email.toLowerCase())
        : null;
      if (!row || typeof password !== 'string' || !verifyPassword(password, row.password_hash)) {
        return sendJson(res, 401, { error: 'invalid email or password' });
      }
      const user = { id: row.id, name: row.name, email: row.email, role: row.role };
      return sendJson(res, 200, { user, token: signToken({ sub: user.id }, jwtSecret) });
    }

    // Everything below needs a valid token.
    const user = currentUser(req);
    if (!user) return sendJson(res, 401, { error: 'login required' });

    if (route === 'GET /api/me') return sendJson(res, 200, { user });

    // Seats, with availability for the requested window if one is given.
    if (route === 'GET /api/seats') {
      const startsAt = url.searchParams.get('startsAt');
      const endsAt = url.searchParams.get('endsAt');
      const seats = db.prepare('SELECT id, code, zone FROM seats ORDER BY zone, code').all();
      if (!startsAt || !endsAt) return sendJson(res, 200, { seats });
      const taken = new Set(
        db.prepare(
          `SELECT seat_id FROM bookings
           WHERE status = 'active' AND starts_at < ? AND ends_at > ?`
        ).all(endsAt, startsAt).map((r) => r.seat_id)
      );
      return sendJson(res, 200, { seats: seats.map((s) => ({ ...s, available: !taken.has(s.id) })) });
    }

    // ---- bookings ----
    if (route === 'POST /api/bookings') {
      const { seatId, startsAt, endsAt } = await readJson(req);
      const start = new Date(startsAt);
      const end = new Date(endsAt);
      if (!Number.isInteger(seatId) || Number.isNaN(start) || Number.isNaN(end)) {
        return sendJson(res, 400, { error: 'seatId, startsAt and endsAt are required' });
      }
      if (end <= start) return sendJson(res, 400, { error: 'endsAt must be after startsAt' });
      if (end - start > MAX_BOOKING_MS) return sendJson(res, 400, { error: 'a booking can be at most 4 hours' });
      if (start < new Date(Date.now() - 60_000)) return sendJson(res, 400, { error: 'cannot book in the past' });
      if (!db.prepare('SELECT id FROM seats WHERE id = ?').get(seatId)) {
        return sendJson(res, 404, { error: 'seat not found' });
      }

      // Overlap check + insert run in one transaction, so two requests
      // racing for the same seat cannot both succeed.
      // Two windows overlap when: existing.start < new.end AND existing.end > new.start
      // (so a booking ending at 11:00 and one starting at 11:00 are both fine).
      db.exec('BEGIN IMMEDIATE');
      try {
        const clash = db.prepare(
          `SELECT id FROM bookings
           WHERE seat_id = ? AND status = 'active' AND starts_at < ? AND ends_at > ?`
        ).get(seatId, end.toISOString(), start.toISOString());
        if (clash) {
          db.exec('ROLLBACK');
          return sendJson(res, 409, { error: 'that seat is already booked for part of this time' });
        }
        const info = db.prepare(
          'INSERT INTO bookings (user_id, seat_id, starts_at, ends_at) VALUES (?, ?, ?, ?)'
        ).run(user.id, seatId, start.toISOString(), end.toISOString());
        db.exec('COMMIT');
        const booking = db.prepare(
          `SELECT b.id, b.starts_at, b.ends_at, b.status, s.code AS seat_code, s.zone
           FROM bookings b JOIN seats s ON s.id = b.seat_id WHERE b.id = ?`
        ).get(Number(info.lastInsertRowid));
        return sendJson(res, 201, { booking });
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
        throw err;
      }
    }

    if (route === 'GET /api/bookings/mine') {
      const bookings = db.prepare(
        `SELECT b.id, b.starts_at, b.ends_at, b.status, s.code AS seat_code, s.zone
         FROM bookings b JOIN seats s ON s.id = b.seat_id
         WHERE b.user_id = ? ORDER BY b.starts_at DESC`
      ).all(user.id);
      return sendJson(res, 200, { bookings });
    }

    const cancelMatch = url.pathname.match(/^\/api\/bookings\/(\d+)\/cancel$/);
    if (req.method === 'POST' && cancelMatch) {
      const booking = db.prepare('SELECT * FROM bookings WHERE id = ?').get(Number(cancelMatch[1]));
      if (!booking) return sendJson(res, 404, { error: 'booking not found' });
      if (booking.user_id !== user.id && user.role !== 'admin') {
        return sendJson(res, 403, { error: 'you can only cancel your own bookings' });
      }
      db.prepare(`UPDATE bookings SET status = 'cancelled' WHERE id = ?`).run(booking.id);
      return sendJson(res, 200, { ok: true });
    }

    // Aggregate stats, computed in SQL. Any logged-in user can see totals;
    // the per-booking list below is admin-only.
    if (route === 'GET /api/stats') {
      const totals = db.prepare(
        `SELECT (SELECT COUNT(*) FROM seats) AS seats,
                (SELECT COUNT(*) FROM bookings WHERE status = 'active'
                   AND date(starts_at) = date('now')) AS bookings_today,
                (SELECT COUNT(*) FROM bookings WHERE status = 'active') AS active_bookings`
      ).get();
      const byZone = db.prepare(
        `SELECT s.zone, COUNT(b.id) AS bookings
         FROM seats s LEFT JOIN bookings b ON b.seat_id = s.id AND b.status = 'active'
         GROUP BY s.zone ORDER BY bookings DESC`
      ).all();
      return sendJson(res, 200, { ...totals, byZone });
    }

    if (route === 'GET /api/admin/bookings') {
      if (user.role !== 'admin') return sendJson(res, 403, { error: 'admin only' });
      const bookings = db.prepare(
        `SELECT b.id, b.starts_at, b.ends_at, b.status, s.code AS seat_code, u.name AS user_name, u.email
         FROM bookings b JOIN seats s ON s.id = b.seat_id JOIN users u ON u.id = b.user_id
         ORDER BY b.starts_at DESC LIMIT 100`
      ).all();
      return sendJson(res, 200, { bookings });
    }

    return sendJson(res, 404, { error: 'not found' });
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      console.error(err);
      if (!res.headersSent) sendJson(res, 500, { error: 'server error' });
    });
  });
  server.db = db;
  return server;
}

module.exports = { createApp };
