/* eslint-env node */
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { connect, migrate } from '../server/db.js';
import { service, one, emailSchema } from '../server/service.js';
import * as content from '../server/content.js';
import { rm, readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { execFileSync } from 'node:child_process';
import { storage } from '../server/storage.js';
import { appFor } from '../server/app.js';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Duplex } from 'node:stream';

const secret = 'test'.repeat(10);
const origin = 'http://127.0.0.1:5174';
async function request(app, path, body, headers = {}) {
  const socket = new Duplex({
    read() {},
    write(chunk, encoding, done) {
      done();
    },
  });
  const req = new IncomingMessage(socket);
  req.method = body ? 'POST' : 'GET';
  req.url = '/api/' + path;
  const data = body ? JSON.stringify(body) : undefined;
  req.headers = {
    origin,
    'content-type': 'application/json',
    'content-length': String(data?.length || 0),
    ...headers,
  };
  const res = new ServerResponse(req);
  res.assignSocket(socket);
  const result = new Promise((resolve) => {
    const end = res.end.bind(res);
    res.end = (data, ...rest) => {
      resolve({
        status: res.statusCode,
        body: JSON.parse(data.toString()),
        cookie: res.getHeader('set-cookie'),
      });
      return end(data, ...rest);
    };
  });
  app(req, res);
  if (data) req.push(Buffer.from(data));
  req.push(null);
  return result;
}

test('student domains', () => {
  for (const bad of [
    'x@gmail.com',
    'a@edu.in',
    'x@a.edu.in.evil',
    'a@.edu.in',
    'x@a..edu.in',
    'x@-x.edu.in',
    'x@a.edu.in\ny@a.edu.in',
  ])
    assert.equal(emailSchema.safeParse(bad).success, false);
  assert.equal(
    emailSchema.parse(' A@CS.College.EDU.IN '),
    'a@cs.college.edu.in',
  );
});
test('database and API flows', async (t) => {
  const db = await connect(null, true);
  t.after(() => db.close());
  await migrate(db);
  let code;
  const mail = async (_, pin) => {
    code = pin;
  };
  const api = service(db, secret, mail);
  const profile = {
    name: 'Test student',
    role: 'junior',
    college: 'IIT Bombay',
    year: '1st yr',
    interests: ['DSA', 'DSA'],
  };
  async function student(email, role = 'junior', college = profile.college) {
    await api.code({ email }, 'local');
    return api.session(
      await api.verify({ email, code, profile: { ...profile, role, college } }),
    );
  }
  const app = appFor(db, { origin, secret, mail });
  const email = 'one@campus.edu.in';
  await t.test('origin, cookie, one-time verification and logout', async () => {
    assert.equal(
      (
        await request(
          app,
          'code',
          { email },
          { origin: 'https://other.example' },
        )
      ).status,
      403,
    );
    assert.equal((await request(app, 'me')).status, 401);
    assert.equal((await request(app, 'code', { email })).status, 200);
    const login = await request(app, 'verify', { email, code, profile });
    assert.equal(login.status, 200);
    assert.match(login.cookie, /HttpOnly/);
    assert.match(login.cookie, /SameSite=Strict/);
    const headers = { cookie: login.cookie.split(';')[0] };
    assert.equal((await request(app, 'me', null, headers)).body.email, email);
    assert.equal(
      (await request(app, 'profile', { name: 'changed' }, headers)).status,
      401,
    );
    assert.equal(
      (await request(app, 'verify', { email, code, profile })).status,
      401,
    );
    await request(app, 'logout', {}, headers);
    assert.equal((await request(app, 'me', null, headers)).status, 401);
  });
  await t.test('failed guesses commit, expiry and throttling', async () => {
    await api.code({ email }, 'local');
    for (let i = 0; i < 5; i++)
      await assert.rejects(api.verify({ email, code: '00000000' }));
    await assert.rejects(api.verify({ email, code }));
    await api.code({ email }, 'local');
    await db.query("update codes set expires=now()-interval '1 minute'");
    await assert.rejects(api.verify({ email, code }));
    await assert.rejects(api.code({ email }, 'local'), /Too many/);
  });
  const a = await student('a@campus.edu.in');
  const b = await student('b@campus.edu.in', 'senior');
  const c = await student('c@other.edu.in');
  const d = await student('d@campus.edu.in', 'junior', 'IIT Madras');
  await t.test(
    'roles, consent, retries, read permissions, removal',
    async () => {
      assert.deepEqual(a.interests, ['DSA']);
      await api.update(a, { role: 'admin', email: 'fake' });
      assert.equal(
        (await one(db, 'select role from users where id=$1', [a.id])).role,
        'junior',
      );
      await assert.rejects(api.update(a, { college: 'other' }));
      const ask = (peerId) => api.action(a, { type: 'request', peerId });
      await assert.rejects(ask(c.id));
      await api.update(b, { available: false });
      await assert.rejects(ask(b.id));
      await api.update(b, { available: true });
      await ask(b.id);
      await assert.rejects(api.action(b, { type: 'request', peerId: a.id }));
      const state = await api.network(a);
      assert.ok(state.profiles.every((p) => !p.email));
      const connectionId = state.connections[0].id;
      const act = (user, type, extra = {}) =>
        api.action(user, { type, connectionId, ...extra });
      const msg = { client: randomUUID(), text: ' hello ' };
      await assert.rejects(act(a, 'send', msg));
      await assert.rejects(act(a, 'accept'));
      await act(b, 'accept');
      await assert.rejects(act(c, 'send', msg));
      await assert.rejects(act(a, 'send', { ...msg, text: ' ' }));
      await act(a, 'send', msg);
      await act(a, 'send', msg);
      await act(a, 'read');
      assert.equal((await api.network(c)).messages.length, 0);
      const history = (await api.network(b)).messages;
      assert.equal(history.length, 1);
      assert.equal(history[0].readAt, null);
      await act(b, 'read');
      assert.ok((await api.network(a)).messages[0].readAt);
      await assert.rejects(act(c, 'remove'));
      await act(a, 'remove');
      assert.equal(
        (await one(db, 'select count(*)::int n from messages')).n,
        0,
      );
      await assert.rejects(act(b, 'send', msg));
    },
  );
  await t.test(
    'private media, feed scope, interaction and moderation',
    async () => {
      const { id } = await content.authorize(db, a);
      t.after(async () => {
        for (const ext of ['', '.jpg'])
          await rm(content.dir + id + ext, { force: true });
      });
      const bytes = await sharp({
        create: { width: 10, height: 10, channels: 3, background: 'red' },
      })
        .png()
        .toBuffer();
      await assert.rejects(content.upload(db, b, id, bytes));
      await content.upload(db, a, id, bytes);
      await assert.rejects(content.upload(db, a, id, bytes));
      await assert.rejects(content.publish(db, b, { id, caption: '' }));
      await content.publish(db, a, { id, caption: 'hi' });
      for (const other of [c, d])
        assert.equal((await content.feed(db, other, id)).length, 0);
      for (const type of ['like', 'like', 'report', 'comment'])
        await content.interact(db, b, { id, type, text: 'Hi', liked: true });
      const [story] = await content.feed(db, b);
      assert.equal(story.likes, 1);
      assert.equal(story.comments[0].text, 'Hi');
      await content.interact(db, b, { id, type: 'mute' });
      assert.equal((await content.feed(db, b)).length, 0);
      await db.query('update stories set hidden=true');
      assert.equal((await content.feed(db, a)).length, 0);
    },
  );
  await t.test('invalid bytes and video worker', async () => {
    const bad = await content.authorize(db, a);
    await assert.rejects(
      content.upload(db, a, bad.id, Buffer.from('plain text')),
    );
    await assert.rejects(content.publish(db, a, { id: bad.id, caption: '' }));
    const { id } = await content.authorize(db, a);
    t.after(async () => {
      for (const ext of ['', '.jpg'])
        await rm(content.dir + id + ext, { force: true });
    });
    const video = execFileSync('ffmpeg', [
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=size=64x64:duration=0.25',
      '-c:v',
      'libx264',
      '-movflags',
      'frag_keyframe+empty_moov',
      '-f',
      'mp4',
      'pipe:1',
    ]);
    await content.upload(db, a, id, video);
    assert.equal(
      (await content.publish(db, a, { id, caption: 'test' })).type,
      'video',
    );
  });
  await t.test('campus place review', async () => {
    const { id } = await one(
      db,
      "insert into places(college,name,lat,lng,category) values('IIT Bombay','Test',1,2,'food') returning id",
    );
    await content.review(db, a, { id, rating: 5, text: 'good' });
    assert.equal((await content.places(db, a))[0].rating, 5);
    await assert.rejects(
      content.review(db, d, { id, rating: 4, text: 'good' }),
    );
  });
});

test('signed upload size and expiry', async () => {
  const store = storage({
    S3_BUCKET_URL: 'https://example.test',
    S3_REGION: 'auto',
    S3_KEY: 'fake',
    S3_SECRET: 'test',
  });
  const id = randomUUID();
  const url = new URL(await store.upload(id, 100));
  assert.equal(
    url.searchParams.get('X-Amz-SignedHeaders'),
    'content-length;host',
  );
  assert.equal(url.searchParams.get('X-Amz-Expires'), '300');
  assert.equal(
    new URL(await store.view(id, true)).searchParams.get('X-Amz-Expires'),
    '120',
  );
  await assert.rejects(store.upload(id, 20971521));
});

test('runtime role can operate but cannot grant itself owner control', async (t) => {
  const db = await connect(null, true);
  t.after(() => db.close());
  await migrate(db);
  await db.exec('create role unibuddy_runtime');
  await db.exec(
    await readFile(new URL('../server/grants.sql', import.meta.url), 'utf8'),
  );
  await db.exec(
    "insert into places(college,name,lat,lng,category) values('IIT Bombay','Test',1,2,'study')",
  );
  await db.exec('set role unibuddy_runtime');
  let code;
  const api = service(db, secret, async (_, pin) => {
    code = pin;
  });
  async function account(role) {
    const email = role + '@example.edu.in';
    await api.code({ email }, '127.0.0.1');
    const token = await api.verify({
      email,
      code,
      profile: {
        name: 'Student',
        role,
        year: '1st yr',
        college: 'IIT Bombay',
        interests: ['Math'],
      },
    });
    return api.session(token);
  }
  const a = await account('junior'),
    b = await account('senior');
  await api.action(a, { type: 'request', peerId: b.id });
  const connectionId = (await api.network(b)).connections[0].id;
  await api.action(b, { type: 'accept', connectionId });
  await api.action(a, {
    type: 'send',
    connectionId,
    client: randomUUID(),
    text: 'hello',
  });
  await api.action(b, { type: 'read', connectionId });
  await api.action(b, { type: 'remove', connectionId });
  await content.review(db, a, {
    id: (await content.places(db, a))[0].id,
    rating: 4,
    text: 'Good',
  });
  await assert.rejects(db.query("update users set role='senior'"));
  await assert.rejects(db.query('delete from users'));
  await assert.rejects(db.query('drop table profiles'));
});
