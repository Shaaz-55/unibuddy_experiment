import { parseEnv } from 'node:util';
import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

export async function optional(path) {
  try {
    return await readFile(path, 'utf8');
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    return null;
  }
}
export async function saveOnce(path, value) {
  const old = await optional(path);
  if (old === null) await writeFile(path, value, { flag: 'wx', mode: 0o600 });
  else if (old !== value)
    throw Error('Existing configuration differs. Preserved ' + path);
}
export async function credentials(home) {
  const path = home + '/new.env';
  const pending = await optional(path);
  const make = (role) =>
    'postgresql://unibuddy_' +
    role +
    ':' +
    randomBytes(36).toString('hex') +
    '@127.0.0.1:5432/unibuddy';
  const data =
    pending ??
    'OWNER_DATABASE_URL=' +
      make('owner') +
      '\nDATABASE_URL=' +
      make('runtime') +
      '\n';
  const { OWNER_DATABASE_URL: root, DATABASE_URL: app } = parseEnv(data);
  if (
    !/^postgresql:\/\/unibuddy_owner:[a-f0-9]{72}@127\.0\.0\.1:5432\/unibuddy$/.test(
      root,
    ) ||
    !/^postgresql:\/\/unibuddy_runtime:[a-f0-9]{72}@127\.0\.0\.1:5432\/unibuddy$/.test(
      app,
    )
  )
    throw Error('Unexpected new.env format. File preserved.');
  if (pending === null) await saveOnce(path, data);
  return { root, app, retry: pending !== null };
}
export function namespace(name, sql) {
  if (!/^unibuddy(?:_experiment_[0-9a-f]{10})?$/.test(name))
    throw Error('Invalid installation name');
  return sql.replaceAll('unibuddy', name);
}
export async function installation(home, pending, connect) {
  const marker = home + '/installation';
  let name = await optional(marker);
  if (name === null && pending.retry) {
    const stage = decide(
      await inspect(pending.root, connect),
      await inspect(pending.app, connect),
    );
    if (stage !== 'fresh') return { ...pending, name: 'unibuddy', stage };
  }
  const resume = name !== null;
  if (!resume) {
    name = 'unibuddy_experiment_' + randomBytes(5).toString('hex');
    await saveOnce(marker, name);
  }
  const root = namespace(name, pending.root),
    app = namespace(name, pending.app);
  const stage = resume
    ? decide(await inspect(root, connect), await inspect(app, connect), name)
    : 'fresh';
  return { root, app, name, stage };
}
export async function inspect(url, connect) {
  const db = await connect(new URL('/postgres', url).href);
  try {
    const {
      rows: [state],
    } = await db.query(
      `select system_user as identity, current_user as login,
rolsuper or rolcreatedb or rolcreaterole or rolreplication or rolbypassrls as privileged,
(select pg_get_userbyid(datdba) from pg_database where datname=$1) as owner
from pg_roles where rolname=current_user`,
      [new URL(url).pathname.slice(1)],
    );
    if (state.privileged || state.identity !== 'scram-sha-256:' + state.login)
      throw Error(
        'Could not confirm a restricted role with SCRAM authentication. No changes made.',
      );
    return state;
  } catch (e) {
    if (['28P01', '28000'].includes(e.code)) return null;
    throw e;
  } finally {
    await db.close();
  }
}
export function decide(owner, runtime, name = 'unibuddy') {
  if (!owner && !runtime) return 'fresh';
  if (
    owner?.login !== name + '_owner' ||
    runtime?.login !== name + '_runtime' ||
    owner.owner !== runtime.owner ||
    (owner.owner !== null && owner.owner !== owner.login)
  )
    throw Error(
      'Existing database or roles do not match the pending setup. Nothing overwritten.',
    );
  return owner.owner === null ? 'roles' : 'database';
}
export async function schemaReady(db) {
  const sql = await readFile(new URL('schema.sql', import.meta.url), 'utf8');
  const expected = [...sql.matchAll(/create table (\w+)/gi)].map((m) => m[1]);
  const { rows } = await db.query(
    "select tablename,tableowner=current_user as owned from pg_tables where schemaname='public'",
  );
  if (!rows.length) return false;
  if (
    rows.length !== expected.length ||
    rows.some((r) => !r.owned || !expected.includes(r.tablename))
  )
    throw Error('Unrecognized public schema. Existing tables preserved.');
  return true;
}
