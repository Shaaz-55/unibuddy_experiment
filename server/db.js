import pg from 'pg';
import { readFile, mkdir, open, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { COLLEGES } from '../src/data/colleges.js';
export const home = homedir() + '/.unibuddy';
export async function connect(url, memory = false) {
  if (url) {
    const pool = new pg.Pool({
      connectionString: url,
      max: 8,
      connectionTimeoutMillis: 5000,
      statement_timeout: 10000,
    });
    return {
      query: pool.query.bind(pool),
      exec: (sql) => pool.query(sql),
      close: () => pool.end(),
      async transaction(fn) {
        const client = await pool.connect();
        try {
          await client.query('begin');
          const value = await fn(client);
          await client.query('commit');
          return value;
        } catch (e) {
          await client.query('rollback');
          throw e;
        } finally {
          client.release();
        }
      },
    };
  }
  if (process.env.NODE_ENV === 'production' && !memory)
    throw Error('DATABASE_URL required');
  const { PGlite } = await import('@electric-sql/pglite');
  if (memory) return new PGlite();
  await mkdir(home, { recursive: true, mode: 0o700 });
  const lock = home + '/busy';
  const file = await open(lock, 'wx', 0o600);
  await file.writeFile(String(process.pid));
  await file.close();
  const db = new PGlite(home + '/pg');
  const close = db.close.bind(db);
  db.close = async () => {
    await close();
    await unlink(lock);
  };
  return db;
}
export async function migrate(db) {
  await db.transaction(async (tx) => {
    if (
      (await tx.query("select to_regclass('public.users') as existing")).rows[0]
        .existing
    )
      throw Error('Use a new empty UniBuddy database');
    await (tx.exec ?? tx.query).call(
      tx,
      await readFile(new URL('schema.sql', import.meta.url), 'utf8'),
    );
    for (const c of COLLEGES)
      await tx.query(
        'insert into colleges values($1,$2,$3,$4) on conflict do nothing',
        [c.name, c.lat, c.lng, c.aliases || []],
      );
  });
}
export async function restrictLocal(db) {
  if (
    !(await db.query("select 1 from pg_roles where rolname='unibuddy_runtime'"))
      .rows.length
  )
    await db.exec('create role unibuddy_runtime');
  await db.exec(await readFile(new URL('grants.sql', import.meta.url), 'utf8'));
  await db.exec('set role unibuddy_runtime');
}
