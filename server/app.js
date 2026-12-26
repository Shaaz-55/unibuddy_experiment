import express from 'express';
import { z } from 'zod';
import { service, check, uuid } from './service.js';
import * as content from './content.js';
export function appFor(db, { origin, mail, secret, redis, store }) {
  const api = service(db, secret, mail);
  const app = express();
  const secure = origin.startsWith('https://');
  const name = secure ? '__Host-ub' : 'ub';
  const cookie = { secure, httpOnly: true, sameSite: 'strict', path: '/' };
  const streams = new Map();
  function notify(id) {
    for (const res of streams.get(id) || []) res.write('data: refresh\n\n');
  }
  if (redis) {
    const sub = redis.duplicate();
    sub.subscribe('ub:refresh');
    sub.on('message', (_, id) => notify(id));
  }
  app.disable('x-powered-by');
  if (secure) app.set('trust proxy', 'loopback');
  app.use('/api', async (req, res, next) => {
    res.set({
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
    });
    const start = Date.now();
    res.on('finish', () =>
      console.info(
        JSON.stringify({
          method: req.method,
          path: req.route?.path,
          status: res.statusCode,
          ms: Date.now() - start,
        }),
      ),
    );
    if (req.method !== 'GET')
      check(
        req.get('origin') === origin &&
          (req.is('application/json') || req.is('application/octet-stream')),
      );
    check(
      !req.get('sec-fetch-site') ||
        ['none', 'same-origin'].includes(req.get('sec-fetch-site')),
    );
    req.token = req.headers.cookie
      ?.split(/;\s*/)
      .find((x) => x.startsWith(name + '='))
      ?.slice(name.length + 1);
    await api.limit('ip:' + req.ip, 300, 60);
    next();
  });
  app.use(express.json({ limit: '16kb' }));
  app.use('/api', (req, res, next) => {
    if (req.method === 'POST' && !req.path.startsWith('/upload/'))
      check(
        req.is('application/json') &&
          req.body &&
          typeof req.body === 'object' &&
          !Array.isArray(req.body),
        'Expected JSON',
        400,
      );
    next();
  });
  app.get('/api/health', async (req, res) => {
    await db.query('select 1 from users limit 1');
    res.json({ ok: true });
  });
  app.post('/api/code', async (req, res) => {
    await api.code(req.body, req.ip);
    res.json({ ok: true });
  });
  app.post('/api/verify', async (req, res) => {
    const token = await api.verify(req.body);
    res
      .cookie(name, token, { ...cookie, maxAge: 43200000 })
      .json(await api.session(token));
  });
  app.post('/api/logout', async (req, res) => {
    if (req.token) await api.logout(req.token);
    res.clearCookie(name, cookie).json({ ok: true });
  });
  app.use('/api', async (req, res, next) => {
    req.user = await api.session(req.token);
    if (req.method !== 'GET' || req.get('X-Student'))
      check(
        req.get('X-Student') === req.user.id,
        'Your account changed. Reload the page.',
        401,
      );
    next();
  });
  app.get('/api/me', (req, res) => res.json(req.user));
  app.post('/api/profile', async (req, res) => {
    await api.update(req.user, req.body);
    res.json(await api.session(req.token));
  });
  app.get('/api/network', async (req, res) =>
    res.json(await api.network(req.user)),
  );
  app.get('/api/mentors', async (req, res) =>
    res.json(
      await api.mentors(
        z
          .object({
            query: z.string().optional(),
            category: z.string().optional(),
            skill: z.string().optional(),
            college: z.string().optional(),
            year: z.string().optional(),
            available: z
              .enum(['true', 'false'])
              .optional()
              .transform((x) => x === 'true'),
          })
          .parse(req.query),
      ),
    ),
  );
  app.post('/api/action', async (req, res) => {
    await api.limit('act:' + req.user.id, 90, 60);
    const ids = await api.action(req.user, req.body);
    res.json({ ok: true });
    for (const id of ids)
      redis
        ? redis.publish('ub:refresh', id).catch(() => notify(id))
        : notify(id);
  });
  app.get('/api/events', (req, res) => {
    const id = req.user.id;
    const set = streams.get(id) || new Set();
    check(set.size < 6, 'Too many tabs', 429);
    streams.set(id, set);
    set.add(res);
    res.set({ 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' });
    res.write('data: refresh\n\n');
    const timer = setInterval(async () => {
      try {
        await api.session(req.token);
        res.write(': heartbeat\n\n');
      } catch {
        res.end();
      }
    }, 20000);
    res.on('close', () => {
      clearInterval(timer);
      set.delete(res);
      if (!set.size) streams.delete(id);
    });
  });
  app.get('/api/stories', async (req, res) =>
    res.json(
      await content.feed(
        db,
        req.user,
        req.query.id ? uuid.parse(req.query.id) : undefined,
      ),
    ),
  );
  app.post('/api/interact', async (req, res) => {
    await content.interact(db, req.user, req.body);
    res.json({ ok: true });
  });
  app.post('/api/authorize', async (req, res) => {
    await api.limit('uploads:' + req.user.id, 12, 3600);
    const { id } = await content.authorize(db, req.user);
    res.json({ id, url: store ? await store.upload(id, req.body.size) : null });
  });
  app.post(
    '/api/upload/:id',
    express.raw({ type: 'application/octet-stream', limit: '20mb' }),
    async (req, res) => {
      const id = uuid.parse(req.params.id);
      if (store) {
        const valid = await db.query(
          "select id from media where owner=$1 and id=$2 and status='pending' and created>now()-interval '5 minutes'",
          [req.user.id, id],
        );
        check(valid.rows.length);
      }
      await content.upload(
        db,
        req.user,
        id,
        store ? await store.download(id) : req.body,
        store,
      );
      res.json({ ok: true });
    },
  );
  app.post('/api/publish', async (req, res) =>
    res.json(await content.publish(db, req.user, req.body)),
  );
  app.get(['/api/media/:id', '/api/media/:id/preview'], async (req, res) => {
    const [story] = await content.feed(db, req.user, uuid.parse(req.params.id));
    check(story);
    const preview = req.path.endsWith('/preview');
    if (store)
      return res.redirect(302, await store.view(story.id, preview, story.type));
    res
      .type(preview || story.type === 'image' ? 'image/jpeg' : 'video/mp4')
      .sendFile(story.id + (preview ? '.jpg' : ''), {
        root: content.dir,
        dotfiles: 'deny',
        cacheControl: false,
      });
  });
  app.get('/api/places', async (req, res) =>
    res.json(await content.places(db, req.user)),
  );
  app.post('/api/review', async (req, res) => {
    await content.review(db, req.user, req.body);
    res.json(await content.places(db, req.user));
  });
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const status =
      err.publicStatus ||
      (err instanceof z.ZodError || err.status === 400
        ? 400
        : err.status === 413
          ? 413
          : 500);
    if (status === 500)
      console.error(JSON.stringify({ error: err.name, code: err.code }));
    res
      .status(status)
      .json({
        error: err.publicStatus
          ? err.message
          : status === 400
            ? 'Check your details and use a valid .edu.in student email.'
            : 'Request failed. Try again later.',
      });
  });
  return app;
}
