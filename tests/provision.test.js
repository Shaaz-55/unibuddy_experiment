import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import {
  credentials,
  decide,
  schemaReady,
  saveOnce,
} from '../server/provision.js';
import { connect, migrate } from '../server/db.js';
test('retry reuses pending credentials and preserves conflicting files', async (t) => {
  const dir = await mkdtemp(tmpdir() + '/ub-retry-');
  t.after(() => rm(dir, { recursive: true, force: true }));
  const first = await credentials(dir);
  assert.equal(first.retry, false);
  assert.deepEqual(await credentials(dir), { ...first, retry: true });
  await assert.rejects(saveOnce(dir + '/new.env', 'other'));
  await writeFile(dir + '/new.env', 'broken');
  await assert.rejects(credentials(dir), /Unexpected/);
});
test('retry distinguishes missing, partial, ready and unrelated databases', () => {
  const owner = { login: 'unibuddy_owner', owner: null };
  const runtime = { login: 'unibuddy_runtime', owner: null };
  assert.equal(decide(null, null), 'fresh');
  assert.throws(() => decide(owner, null));
  assert.equal(decide(owner, runtime), 'roles');
  owner.owner = runtime.owner = 'unibuddy_owner';
  assert.equal(decide(owner, runtime), 'database');
  owner.owner = runtime.owner = 'postgres';
  assert.throws(() => decide(owner, runtime));
});
test('resume recognizes initialized schema and refuses unknown tables', async (t) => {
  const db = await connect(null, true);
  t.after(() => db.close());
  assert.equal(await schemaReady(db), false);
  await migrate(db);
  assert.equal(await schemaReady(db), true);
  await db.exec('create table unrelated(id int)');
  await assert.rejects(schemaReady(db), /Unrecognized/);
});
test('name collision uses a stable isolated database and roles', async (t) => {
  const { installation, namespace } = await import('../server/provision.js');
  const dir = await mkdtemp(tmpdir() + '/ub-names-');
  t.after(() => rm(dir, { recursive: true, force: true }));
  await credentials(dir);
  const pending = await credentials(dir);
  const missing = async () => ({
    query: async () => {
      throw Object.assign(Error(), { code: '28P01' });
    },
    close: async () => {},
  });
  const first = await installation(dir, pending, missing);
  assert.match(first.name, /^unibuddy_experiment_[a-f0-9]{10}$/);
  assert.deepEqual(await installation(dir, pending, missing), first);
  assert.equal(new URL(first.root).username, first.name + '_owner');
  assert.equal(new URL(first.app).pathname, '/' + first.name);
  assert.equal(
    namespace(
      first.name,
      'grant connect on database unibuddy to unibuddy_runtime',
    ),
    'grant connect on database ' +
      first.name +
      ' to ' +
      first.name +
      '_runtime',
  );
  assert.throws(() => namespace('bad name', 'select 1'));
  const existing = async (url) => ({
    query: async (sql, args) => {
      assert.deepEqual(args, [first.name]);
      const login = new URL(url).username;
      return {
        rows: [
          {
            login,
            identity: 'scram-sha-256:' + login,
            owner: first.name + '_owner',
          },
        ],
      };
    },
    close: async () => {},
  });
  assert.equal((await installation(dir, pending, existing)).stage, 'database');
});
