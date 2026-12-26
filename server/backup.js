import { home, connect } from './db.js';
import { mkdtemp, cp, access } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { one } from './service.js';
process.umask(0o077);
const folder = await mkdtemp(home + '/backup-');
const url = process.env.OWNER_DATABASE_URL;
const snapshot = (db) =>
  one(
    db,
    'select (select count(*) from colleges) colleges,(select count(*) from users) students,(select count(*) from messages) messages,(select count(*) from stories) stories',
  );
const compare = (src, dest) => {
  if (JSON.stringify(src) !== JSON.stringify(dest))
    throw Error('Restore counts differ');
};
if (url) {
  const parsed = new URL(url);
  const env = {
    ...process.env,
    PGHOST: parsed.hostname,
    PGPORT: parsed.port || '5432',
    PGUSER: decodeURIComponent(parsed.username),
    PGPASSWORD: decodeURIComponent(parsed.password),
  };
  const run = (cmd, args) =>
    execFileSync('/Library/PostgreSQL/18/bin/' + cmd, args, {
      env,
      stdio: 'inherit',
    });
  const file = folder + '/db.dump';
  run('pg_dump', ['-Fc', '-f', file, parsed.pathname.slice(1)]);
  run('pg_restore', ['--list', file, '-f', folder + '/contents.txt']);
  console.log(
    'Dump archive listed. Test restore to a new database separately.',
  );
} else {
  const db = await connect();
  try {
    const before = await snapshot(db);
    const blob = await db.dumpDataDir('gzip');
    const { writeFile } = await import('node:fs/promises');
    await writeFile(
      folder + '/pg.tar.gz',
      Buffer.from(await blob.arrayBuffer()),
    );
    const { PGlite } = await import('@electric-sql/pglite');
    const restored = await PGlite.create({ loadDataDir: blob });
    try {
      compare(before, await snapshot(restored));
    } finally {
      await restored.close();
    }
    console.log(
      'Restored embedded snapshot in memory and checked four table counts.',
    );
  } finally {
    await db.close();
  }
}
if (
  await access(home + '/media').then(
    () => true,
    () => false,
  )
)
  await cp(home + '/media', folder + '/media', { recursive: true });
console.log(folder);
