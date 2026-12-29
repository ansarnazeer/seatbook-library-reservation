'use strict';
const { DatabaseSync } = require('node:sqlite');
const { hashPassword } = require('./auth');

const ZONES = [
  { zone: 'Silent Zone', prefix: 'S', count: 8 },
  { zone: 'Group Zone', prefix: 'G', count: 8 },
  { zone: 'Window Zone', prefix: 'W', count: 8 },
];

function createDb(path = ':memory:') {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'student' CHECK (role IN ('student','admin')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS seats (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      zone TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS bookings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      seat_id INTEGER NOT NULL REFERENCES seats(id),
      starts_at TEXT NOT NULL,
      ends_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','cancelled')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_bookings_seat_time
      ON bookings (seat_id, starts_at, ends_at) WHERE status = 'active';
  `);

  const seatCount = db.prepare('SELECT COUNT(*) AS n FROM seats').get().n;
  if (seatCount === 0) {
    const insert = db.prepare('INSERT INTO seats (code, zone) VALUES (?, ?)');
    for (const { zone, prefix, count } of ZONES) {
      for (let i = 1; i <= count; i++) insert.run(`${prefix}${i}`, zone);
    }
  }

  if (process.env.SEED_DEMO === '1') {
    db.prepare(
      `INSERT OR IGNORE INTO users (name, email, password_hash, role) VALUES (?, ?, ?, 'student')`
    ).run('Demo Student', 'demo@seatbook.local', hashPassword('demo1234'));
  }

  return db;
}

module.exports = { createDb };
