'use strict';
const { createApp } = require('./app');

const port = Number(process.env.PORT || 3000);
const jwtSecret = process.env.JWT_SECRET;
if (!jwtSecret) {
  console.warn('WARNING: JWT_SECRET is not set, using a dev-only secret. Set it before deploying.');
}

createApp({ dbPath: process.env.DB_PATH || 'seatbook.db', jwtSecret: jwtSecret || 'dev-only-secret' })
  .listen(port, () => console.log(`SeatBook running at http://localhost:${port}`));
