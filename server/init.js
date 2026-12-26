import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { home } from './db.js';
await mkdir(home, { mode: 0o700, recursive: true });
try {
  await writeFile(
    home + '/api.env',
    'SESSION_SECRET=' +
      randomBytes(48).toString('hex') +
      '\nSMTP_USER=\nSMTP_PASS=\n',
    { mode: 0o600, flag: 'wx' },
  );
} catch (err) {
  if (err.code !== 'EEXIST') throw err;
}
