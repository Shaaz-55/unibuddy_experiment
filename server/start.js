import { storage } from './storage.js';
import nodemailer from 'nodemailer';
import Redis from 'ioredis';
import { connect, restrictLocal } from './db.js';
import { appFor } from './app.js';
process.umask(0o077);
const {
  DATABASE_URL,
  APP_ORIGIN = 'http://127.0.0.1:5174',
  SMTP_USER,
  SMTP_PASS,
  SESSION_SECRET,
  REDIS_URL,
  NODE_ENV,
} = process.env;
if (
  NODE_ENV === 'production' &&
  (!APP_ORIGIN.startsWith('https://') || !SMTP_USER || !SMTP_PASS)
)
  throw Error('Configure HTTPS and SMTP');
const smtp = nodemailer.createTransport({
  host: 'smtp.gmail.com',
  port: 465,
  secure: true,
  auth: { user: SMTP_USER, pass: SMTP_PASS },
  connectionTimeout: 10000,
  disableFileAccess: true,
  disableUrlAccess: true,
});
async function mail(to, pin) {
  if (!SMTP_USER || !SMTP_PASS)
    throw Object.assign(Error('Email delivery is not configured.'), {
      publicStatus: 503,
    });
  await smtp.sendMail({
    from: SMTP_USER,
    to: { address: to, name: '' },
    subject: 'Your UniBuddy verification code',
    text: 'Your code is ' + pin + '. It expires in 10 minutes. Never share it.',
  });
}
if (!SESSION_SECRET || SESSION_SECRET.length < 32)
  throw Error('Missing server secret');
const store = storage(process.env);
const db = await connect(DATABASE_URL);
if (!DATABASE_URL) await restrictLocal(db);
const redis = REDIS_URL ? new Redis(REDIS_URL) : null;
const app = appFor(db, {
  origin: APP_ORIGIN,
  secret: SESSION_SECRET,
  mail,
  redis,
  store,
});
const server = app.listen(4100, '127.0.0.1');
server.once('listening', () => console.log('UniBuddy API on 127.0.0.1:4100'));
const timer = setInterval(async () => {
  try {
    for (const table of ['sessions', 'limits', 'codes'])
      await db.query('delete from ' + table + ' where expires<now()');
  } catch {
    console.error('Cleanup failed');
  }
}, 600000);
async function stop() {
  clearInterval(timer);
  server.close();
  server.closeAllConnections();
  await db.close();
  process.exit();
}
server.on('error', async (e) => {
  console.error(e.code);
  await db.close();
  process.exit(1);
});
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
