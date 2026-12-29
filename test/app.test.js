'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');

let server;
let base;

before(async () => {
  server = createApp({ jwtSecret: 'test-secret' });
  await new Promise((resolve) => server.listen(0, resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

async function call(method, path, { token, body } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

const tomorrow = (hour) => {
  const d = new Date(Date.now() + 24 * 60 * 60 * 1000);
  d.setHours(hour, 0, 0, 0);
  return d.toISOString();
};

async function register(email) {
  const { status, data } = await call('POST', '/api/auth/register', {
    body: { name: 'Test User', email, password: 'password123' },
  });
  assert.equal(status, 201);
  return data.token;
}

test('register, login, and wrong password is rejected', async () => {
  await register('a@example.com');
  const ok = await call('POST', '/api/auth/login', { body: { email: 'a@example.com', password: 'password123' } });
  assert.equal(ok.status, 200);
  assert.ok(ok.data.token);
  const bad = await call('POST', '/api/auth/login', { body: { email: 'a@example.com', password: 'wrong-password' } });
  assert.equal(bad.status, 401);
  const dup = await call('POST', '/api/auth/register', { body: { name: 'X', email: 'a@example.com', password: 'password123' } });
  assert.equal(dup.status, 409);
});

test('protected routes need a token', async () => {
  assert.equal((await call('GET', '/api/seats')).status, 401);
  assert.equal((await call('GET', '/api/seats', { token: 'not.a.token' })).status, 401);
});

test('booking blocks overlaps but allows the next slot, cancel frees the seat', async () => {
  const tokenA = await register('b@example.com');
  const tokenB = await register('c@example.com');
  const { data } = await call('GET', '/api/seats', { token: tokenA });
  const seatId = data.seats[0].id;

  const first = await call('POST', '/api/bookings', {
    token: tokenA, body: { seatId, startsAt: tomorrow(10), endsAt: tomorrow(12) },
  });
  assert.equal(first.status, 201);

  const overlap = await call('POST', '/api/bookings', {
    token: tokenB, body: { seatId, startsAt: tomorrow(11), endsAt: tomorrow(13) },
  });
  assert.equal(overlap.status, 409);

  // Starts exactly when the first booking ends: allowed.
  const adjacent = await call('POST', '/api/bookings', {
    token: tokenB, body: { seatId, startsAt: tomorrow(12), endsAt: tomorrow(13) },
  });
  assert.equal(adjacent.status, 201);

  // Another user cannot cancel A's booking; A can, and then the slot frees up.
  const bookingId = first.data.booking.id;
  assert.equal((await call('POST', `/api/bookings/${bookingId}/cancel`, { token: tokenB })).status, 403);
  assert.equal((await call('POST', `/api/bookings/${bookingId}/cancel`, { token: tokenA })).status, 200);
  const rebook = await call('POST', '/api/bookings', {
    token: tokenB, body: { seatId, startsAt: tomorrow(10), endsAt: tomorrow(11) },
  });
  assert.equal(rebook.status, 201);
});

test('invalid bookings are rejected', async () => {
  const token = await register('d@example.com');
  const { data } = await call('GET', '/api/seats', { token });
  const seatId = data.seats[1].id;
  // longer than 4 hours
  assert.equal((await call('POST', '/api/bookings', {
    token, body: { seatId, startsAt: tomorrow(9), endsAt: tomorrow(14) },
  })).status, 400);
  // in the past
  const past = new Date(Date.now() - 3600_000).toISOString();
  const pastEnd = new Date(Date.now() - 1800_000).toISOString();
  assert.equal((await call('POST', '/api/bookings', {
    token, body: { seatId, startsAt: past, endsAt: pastEnd },
  })).status, 400);
  // unknown seat
  assert.equal((await call('POST', '/api/bookings', {
    token, body: { seatId: 9999, startsAt: tomorrow(10), endsAt: tomorrow(11) },
  })).status, 404);
});

test('seats report availability and stats aggregate in SQL', async () => {
  const token = await register('e@example.com');
  const { data } = await call('GET',
    `/api/seats?startsAt=${encodeURIComponent(tomorrow(10))}&endsAt=${encodeURIComponent(tomorrow(12))}`,
    { token });
  assert.equal(data.seats.length, 24);
  assert.ok(data.seats.some((s) => s.available === false)); // booked in the earlier test
  const stats = await call('GET', '/api/stats', { token });
  assert.equal(stats.data.seats, 24);
  assert.ok(stats.data.active_bookings >= 2);
  assert.equal(stats.data.byZone.length, 3);
});

test('admin route is closed to students', async () => {
  const token = await register('f@example.com');
  assert.equal((await call('GET', '/api/admin/bookings', { token })).status, 403);
});
