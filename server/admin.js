import { connect, migrate } from './db.js';
import { readFile } from 'node:fs/promises';
const url = process.env.OWNER_DATABASE_URL;
if (process.env.DATABASE_URL && !url)
  throw Error('Set OWNER_DATABASE_URL for the same database');
const db = await connect(url);
try {
  if (process.argv[2] === 'init') await migrate(db);
  else {
    const sql =
      process.argv.slice(2).join(' ') || (await readFile('/dev/stdin', 'utf8'));
    for (const result of [await db.exec(sql)].flat())
      console.table(result.rows);
  }
} finally {
  await db.close();
}
