// One-time local provisioning. The cluster administrator password stays in psql.
import { spawnSync } from 'node:child_process';
import { readFile, rename, unlink } from 'node:fs/promises';
import { connect, home, migrate } from './db.js';
import {
  optional,
  saveOnce,
  credentials,
  installation,
  namespace,
  schemaReady,
} from './provision.js';
process.umask(0o077);
async function setup() {
  const config = await readFile(home + '/api.env', 'utf8');
  if (/^DATABASE_URL=/m.test(config)) {
    console.log('Database already configured.');
    return;
  }
  if ((await optional(home + '/busy')) !== null)
    throw Error('Stop the local API first.');
  if (
    (await optional(home + '/new.env')) === null &&
    ((await optional(home + '/owner.env')) !== null ||
      (await optional(home + '/api.new')) !== null)
  )
    throw Error(
      'Existing configuration preserved. Check owner.env and api.new.',
    );
  const { root, app, name, stage } = await installation(
    home,
    await credentials(home),
    connect,
  );
  console.log('Setting up database ' + name + ' (owner ' + name + '_owner)');
  const scoped = (sql) => namespace(name, sql);
  const owner = new URL(root).password,
    runtime = new URL(app).password;
  const psql = '/Library/PostgreSQL/18/bin/psql';
  const host = '127.0.0.1';
  const args = [
    '-X',
    '-h',
    host,
    '-p',
    '5432',
    '-U',
    'postgres',
    '-d',
    'postgres',
    '-v',
    'ON_ERROR_STOP=1',
  ];

  if (stage !== 'database') {
    const roles =
      stage === 'fresh'
        ? `do $$ begin
if exists(select from pg_database where datname='unibuddy') or exists(select from pg_roles where rolname in ('unibuddy_owner','unibuddy_runtime')) then raise exception 'Generated installation name already exists. Existing objects preserved.'; end if;
end $$;
set password_encryption='scram-sha-256';
begin;
create role unibuddy_owner login password '${owner}';
create role unibuddy_runtime login password '${runtime}';
commit;
`
        : '';
    const sql =
      roles +
      `create database unibuddy owner unibuddy_owner;
revoke all on database unibuddy from public;
grant connect on database unibuddy to unibuddy_runtime;
`;
    const result = spawnSync(psql, args, {
      input:
        `select 'Existing database' as kind,datname as name from pg_database where datname='unibuddy'
union all select 'Existing role',rolname from pg_roles where rolname in ('unibuddy_owner','unibuddy_runtime');\n` +
        scoped(sql),
      stdio: ['pipe', 'inherit', 'inherit'],
    });
    if (result.status !== 0)
      throw Error(
        'Setup stopped. Check roles and ~/.unibuddy/new.env before retrying.',
      );
  }
  const db = await connect(root);
  try {
    if (!(await schemaReady(db))) await migrate(db);
    await db.transaction(async (tx) => {
      await tx.query(scoped('revoke all on database unibuddy from public'));
      await tx.query(
        scoped('grant connect on database unibuddy to unibuddy_runtime'),
      );
      await tx.query(
        scoped(await readFile(new URL('grants.sql', import.meta.url), 'utf8')),
      );
    });
  } finally {
    await db.close();
  }
  const limited = await connect(app);
  try {
    await limited.query('select count(*) from colleges');
    const perm = await limited.query(
      "select has_table_privilege(current_user,'users','delete') as dangerous",
    );
    if (perm.rows[0].dangerous) throw Error('Unexpected privileges');
  } finally {
    await limited.close();
  }

  await saveOnce(home + '/owner.env', 'OWNER_DATABASE_URL=' + root + '\n');
  await saveOnce(home + '/api.new', config + '\nDATABASE_URL=' + app + '\n');
  await rename(home + '/api.new', home + '/api.env');
  await unlink(home + '/new.env');
  console.log(
    'PostgreSQL configured. Existing embedded data remains separate.',
  );
}
setup().catch((err) => {
  console.error('Setup paused. Saved credentials are preserved for retry.');
  console.error(
    ['EPERM', 'ECONNREFUSED', 'ETIMEDOUT'].includes(err.code)
      ? 'Cannot reach PostgreSQL at 127.0.0.1:5432 (' +
          err.code +
          '). Check the service and local network permissions.'
      : err.message.replace(/[a-f0-9]{72}/gi, '[redacted]'),
  );
  process.exitCode = 1;
});
